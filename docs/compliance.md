# Compliance

Control mapping for US DoD/FedRAMP, Australian ISM/PSPF, and UK NCSC/MOD
simultaneously, plus an honest register of what is *not* covered.

## One system, three profiles

The three frameworks converge on the same controls and differ mainly in
configuration values. FIPS 140-3 is the strictest of the three cryptographic
bars and satisfies ASD-approved algorithms (ISM) and NCSC expectations in
practice. So this is **one system built to the FIPS bar with three config
profiles**, not three systems.

Everything jurisdiction-specific lives in `profiles/*.env`:

| Value | us-dod | au-ism | uk-mod | Control |
|---|---|---|---|---|
| Session idle timeout | 900s | 1800s | 1800s | AC-11 |
| Session max lifespan | 39600s | 43200s | 43200s | AC-12 |
| Password min length | 15 | 14 | 14 | IA-5 |
| Password history | 5 | 8 | 8 | IA-5 |
| Password max age | 60d | 365d | **0 (disabled)** | IA-5 |
| Lockout threshold | 3 | 5 | 5 | AC-7 |
| Audit retention (hot) | 90d | 90d | 90d | AU-11 |

Two of those are worth explaining rather than just tabulating:

- **UK max age is 0 by design.** NCSC guidance is explicitly *against* forced
  periodic expiry, holding that it drives predictable user behaviour and weakens
  security. MFA and monitoring carry the load instead. If a local assessor
  overrides this, change the profile — not the realm templates.
- **AU favours length over churn.** ACSC guidance prefers longer passphrases to
  frequent rotation, hence the longer maximum age with a higher history depth.

The architecture, images, and control implementations are identical across all
three. Switching jurisdiction is one `setup.sh --profile` run and a realm
re-import.

## Control mapping

### Identification and authentication

| Control | Implementation | Where |
|---|---|---|
| IA-2 | Keycloak as OIDC issuer; brokered to agency IdP where one exists | `keycloak/realms/*.json` |
| IA-2(1)(2) | MFA — x509 smartcard (CAC/PIV/MOD), or TOTP-SHA256 / WebAuthn standalone | `configure-x509.sh`, realm `otpPolicy` |
| IA-5 | PBKDF2-HMAC-SHA512 @ 210k iterations; policy from profile | realm `passwordPolicy` |
| IA-5(1) | Complexity, history, expiry per profile | `profiles/*.env` |

### Access control

| Control | Implementation | Where |
|---|---|---|
| AC-2 | Account lifecycle in Keycloak; brokered mode propagates upstream changes on every login (`syncMode=FORCE`), so an upstream revocation takes effect here | `brokered.json` |
| AC-3 | `JwtAuthGuard` (global, deny-by-default with explicit `@Public()`) + `RolesGuard` reading the `guardian_roles` claim | `api/src/auth/` |
| AC-3 | Token binding: asymmetric-only algorithm list (no HS256), issuer and audience both enforced | `api/src/auth/jwt.strategy.ts` |
| AC-6 | Separate DB roles per service, `NOSUPERUSER NOCREATEDB NOCREATEROLE`; internal-only network for Postgres and Prometheus. **The API is now published — see gap 6** | `01-init-databases.sh`, `docker-compose.yml` |
| AC-6 | Machine callers hold one capability and no more: a node's bearer renews that node's own credential and nothing else, checked against the path id and the AnchorID in the body | `api/src/conflux-node/conflux-node.machine.controller.ts` |
| AC-3 | Overlay authorisation is anchor's, enforced per frame rather than by this API: same-realm-and-nothing-else for data, same-or-above for relaying and telemetry | `anchor/internal/realm/policy.go` |
| AC-7 | Brute-force lockout with escalating backoff | realm `bruteForceProtected` |
| AC-8 | Login banner (jurisdiction-specific text) | `profiles/*.env` |
| AC-11 / AC-12 | Session idle and max lifespans | `profiles/*.env` |

### Audit and accountability

| Control | Implementation | Where |
|---|---|---|
| AU-2 / AU-12 | Keycloak login + admin events with details; pgaudit `write, ddl, role, function` | realm `eventsEnabled`, `postgresql.conf` |
| AU-3 | `log_line_prefix` captures time, pid, user, database, application, client host | `postgresql.conf` |
| AU-9 | Audit output on a separate volume from data; `log_file_mode = 0600`; shipped off-host | `docker-compose.yml` (`pgaudit` volume) |
| AU-11 | Retention per profile; long-term retention is the deployer's SIEM | `profiles/*.env` |

`pgaudit.log` deliberately omits `read` in the default. On a control plane, read
auditing produces enormous volume with little forensic value. The Keycloak
database is audited more aggressively than the API's, because reads of the
identity store *are* forensically interesting. Enable per-database with
`ALTER DATABASE ... SET pgaudit.log` if a baseline requires it.

### System and communications protection

| Control | Implementation | Where |
|---|---|---|
| SC-8 | TLS to Keycloak (BCFKS keystore); Postgres `hostssl` only, plaintext explicitly rejected; `verify-full` from clients | `pg_hba.conf`, compose |
| SC-13 | OpenSSL FIPS Provider 3.1.2 (cert #4985) + BC-FIPS; PBKDF2 for credentials | [fips.md](fips.md) |
| SC-23 | httpOnly cookies, PKCE S256, `revokeRefreshToken` with `refreshTokenMaxReuse: 0` | realm, BFF |
| SC-28 | **Host-provided** volume encryption; `pgcrypto` for column-level | [deployment.md](deployment.md) |

### Configuration management and integrity

| Control | Implementation |
|---|---|
| CM-6 | Crunchy Data PostgreSQL STIG applies (stock Postgres, not a fork); host STIG is the deployer's |
| CM-7 | `cap_drop: ALL`, `no-new-privileges`, `read_only` on API and BFF, non-root users, no shell utilities in runtime layers |
| CM-14 | All base images pinned by **digest**, not tag; BC-FIPS jars verified against published SHA-1 from Maven Central; OpenSSL and Node tarballs verified by SHA-256 |
| SI-2 | Upstream CVE feeds; offline patch bundle; SBOM per image |

## Known gaps

Recorded deliberately. An accreditation package that hides these is worse than
one that states them.

### 1. `app → api` runs over plaintext HTTP

The BFF reaches the API over HTTP on the internal Docker network. Full mTLS
between the Node services needs application code changes — HTTPS server config
and client certificate presentation in both NestJS and Next.js — which is not
implemented.

**Contained by:** internal-only bridge network, no host publication of the API.
**Against:** a strict reading of SC-8.
**To close:** terminate both ends with mTLS, or place a FIPS-capable sidecar
proxy in the path.

### 2. OS-layer FIPS validation is not claimed

Application crypto uses validated modules. A validated *kernel* is the
deployer's procurement decision, and the free option (Rocky Linux) is
Modules-in-Process rather than validated. See [fips.md](fips.md#open-item).

### 3. Encryption at rest is asserted, not enforced

The stack cannot verify that its volumes sit on encrypted storage. This is a
prerequisite in [deployment.md](deployment.md), not a control the stack
implements.

### 4. Revocation checking may fail closed in an air-gapped site

`configure-x509.sh` enables CRL, CRLDP, and OCSP checking. In an air-gapped
deployment none of those responders are reachable, and a silently-failing
revocation check is itself a finding. A locally staged CRL is required.

### 5. Audit shipping is not implemented

Audit records are written to a dedicated volume with restrictive modes. Shipping
them to a SIEM, and the tamper-evidence that implies, is the deployer's
integration.

### 6. The API and the collector are published to the network

The API used to be reachable only by the BFF over the internal network, and this
register claimed that as an AC-6 control. It is no longer true and the claim is
withdrawn rather than left standing.

Both listeners are published because **provisioning, renewal and telemetry are
inbound calls from machines in the field**. A node whose credential has already
expired has no other route in: it cannot come over the overlay, because every
peer it can still reach is equally stale. A control plane its own fleet cannot
reach is not one.

**Contained by:** the API's unauthenticated surface is two health probes and
exactly one machine route, which is `@Public()` to the session guard and
authenticated in its service by constant-time comparison against a sealed
per-node secret. Every other route needs a Keycloak token with an audience and a
role. The collector accepts only OTLP/gRPC behind a per-node credential and
exports to Prometheus, which is not published at all.
**Against:** a strict reading of SC-7 — the surface reachable from an untrusted
network went from one service to three.
**To close:** terminate both at a reverse proxy with an allow-list of the
deployment's own node addresses, where the fleet is static enough for that to be
maintainable. It usually is not, which is why it is not the default.

### 7. `anchord` signs outside the validated provider — accepted

**This replaces two entries that went with NATS**, and it is larger than either.

`anchord` is a Go binary. It signs realm and anchor credentials with ML-DSA, and
the validated OpenSSL this image links is Node's — a Go binary does not use it.
ML-DSA is approved as an algorithm under FIPS 204; anchor's implementation of it
is not a validated module and does not run inside one.

The entry it replaces could be contained by pointing at the transport underneath:
NATS signatures authenticated a connection and protected nothing at rest, and TLS
through the validated provider still carried it. **That containment is not
available here.** These signatures *are* the control: they are what admits a
machine to a realm, and anchor checks them at every handshake.

**Accepted, not open**, for the same reason the entry it replaces was:
re-implementing ML-DSA to route through OpenSSL would swap a reviewed
implementation for a bespoke one, against the mechanism the whole overlay's
authentication rests on. That is a worse position on every axis but this one.

**Contained by:** the algorithm is FIPS 204; the implementation is an upstream
release rather than a local fork; the key material it signs with is sealed at
rest with AES-256-GCM **through** the validated provider; the daemon is spawned
with `-allow-observability=false` and never hosts an anchor, so its surface is a
`0600` Unix socket behind a token regenerated on every spawn.
**Evidence for the package:** the pinned `anchord` and `anchorctl` digests, the
build-time proof in `api/Dockerfile` that the shipped `anchorctl` is the lockdown
build and not the unrestricted `anchoradmin`, and the sealed-at-rest path in
`api/src/crypto/seal.ts`.

> **Ask an accreditor about this early.** It is the one item in the stack where
> the answer might genuinely be no, and it is not something a configuration
> change can move.

### 8. Collector credentials are stored unhashed — by design

The collector authenticates each node against an htpasswd file guardian writes.
The secrets in it are not hashed.

`basicauthextension` understands bcrypt, md5crypt and SHA-1, and **all three are
worse than no hash at all here**: none is an approved password-storage function,
so each would add an exception to this register in exchange for defending a
threshold nothing else in the design assumes. What is stored is not a password —
it is 256 bits of CSPRNG output, so there is no dictionary to run and nothing to
guess.

**Contained by:** `0600` in a volume exactly two containers see; the same value
exists in plaintext in the node's own manifest and in the `conflux.json` on its
disk; an attacker who can read the volume already has the collector, which is
what these credentials authenticate to. Revoking a node removes its line
immediately.
**Recorded as a design position rather than a gap**, because it is one. See
[observability.md](observability.md#per-node-credentials-and-why-they-are-not-hashed).

### 9. Revocation latency is a credential window

Removing a machine is this guardian refusing to renew it. Nothing is pushed and
there is no list to distribute, so the machine keeps working until its credential
lapses — 30 days by default, capped at 90 by anchor.

The collector half is immediate: the node's line is removed and it stops being
able to report. The overlay half is not.

**Contained by:** the window is the only dial and it is configuration
(`GUARDIAN_NODE_CREDENTIAL_DAYS`); a deployment that needs faster sets it
shorter, at the cost of more renewal traffic.
**Not closed by** anchor's stop orders, deliberately. `anchorctl kill` makes an
anchor a realm-wide target every member enforces within minutes — and it
**cannot be taken back**: no member may cancel another's, the lifetime is signed
in, and a mistyped AnchorID is unwelcome for the full term with no remedy.
Guardian issues no credential carrying the capability it needs. An operator who
accepts that trade can issue one with the realm root they hold.

### 10. Upgrading the schema drops the database

Guardian ships one bootstrap migration and rewrites it in place rather than
accumulating history. drizzle records a hash per migration file, so a rewritten
`0000` has a new hash, is applied over tables that already exist, and fails.

**This is a destructive reset, and it is stated in
[deployment.md](deployment.md#upgrades) rather than left to be discovered.**
Guardian is pre-release; the position changes at 1.0.

### 11. A renewal is one overwritten timestamp, not a record

Commissioning and revocation each write the Keycloak subject that did it, which
is a real audit trail. **A renewal does not.** `nodes.last_renewed_at` is
overwritten on every successful renewal, so what survives is when a machine last
came back and nothing else — not how often, not from which address, not the
failures in between.

That is the same shape as the gap this register used to carry about NATS
admissions, and the Phase 1 evaluation predicted it would close. It did not, and
saying so here is better than leaving it off the list.

**Contained by:** every renewal is authenticated against a per-node secret and
bound to that node's AnchorID, so the authorisation trail — who was allowed to
connect — is complete and durable. What is missing is the record of who actually
did.
**Against:** AU-3 for the machine surface. The operator surface is unaffected.
**To close:** an append-only table written on each renewal, carrying the node,
the time and the source address, with a retention policy of its own. It is a
table and a write, not a redesign.

### 12. The machine route is not rate limited

`POST /nodes/:id/credential` is `@Public()` to the session guard, internet-facing,
and has no throttling in front of it.

**Contained by:** the secret it checks is 256 bits of CSPRNG output compared in
constant time, so there is nothing to guess — a brute force is not the threat.
What is left is the cost of being asked: an unauthenticated caller can make this
deployment do a database read per request.
**Against:** SC-5. It is a resource-exhaustion exposure rather than an access one.
**To close:** a throttle in front of that one route, or a rate limit at whatever
terminates TLS — which most deployments will have anyway, and which is the right
layer for it.

## Evidence to collect

`pnpm run test:e2e` in `api/` produces a transcript for the access control
claims above — deny-by-default, role enforcement, audience binding and signature
tampering, asserted against the deployed API with tokens a live Keycloak signed,
rather than against mocks. Capture its output for the package.

`pnpm run test:e2e` in `api/` brings up the deployment's own images -- Postgres,
Keycloak in strict FIPS, and the API with a real `anchord` inside it -- from an
empty database, mints a realm credential with a real `anchord`, and drives the
whole surface **over the HTTP routes through the real `RolesGuard`**: credential
ingestion, sub-realm minting, node commissioning, manifest issuance, machine
renewal without a session, and revocation. It publishes nothing and labels
everything, so a killed run leaves nothing behind.

The rest an assessor will ask for:

1. `docker compose exec api node -e "console.log(require('crypto').getFips())"` → `1`
2. `openssl list -providers` inside each Node container → FIPS provider present
3. Keycloak startup log showing strict FIPS mode
4. `SHOW ssl;` in Postgres → `on`; a plaintext connection attempt → rejected
5. Realm export showing the active password policy and session timeouts
6. pgaudit output for a privileged action
7. SBOM per image, with digests matching what is deployed
8. Clean start on a FIPS-mode host — see [fips.md](fips.md#containers-do-not-inherit-host-crypto)
