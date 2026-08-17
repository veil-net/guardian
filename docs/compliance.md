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
| AC-6 | Separate DB roles per service, `NOSUPERUSER NOCREATEDB NOCREATEROLE`; API not published to host; internal-only network for Postgres | `01-init-databases.sh`, `docker-compose.yml` |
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

### 6. VeilNet: NATS signing is outside the validated provider — accepted

Applies only when the deployment has been enrolled and the `veilnet` profile is
running. NATS fixes Ed25519 for its user JWTs and `@nats-io/nkeys` implements it
in JavaScript, so the algorithm is approved under FIPS 186-5 but the
implementation is not the validated module. See
[fips.md](fips.md#what-veilnet-adds-to-that-surface).

**Accepted, not open.** The algorithm is mandated by the NATS protocol and the
implementation is the official NATS.io client library and server image.
Replacing it to route signatures through OpenSSL would swap a supported upstream
component for a bespoke one, against the mechanism the whole fabric's
authentication rests on — a worse position on every axis but this one.

**Contained by:** the signatures authenticate NATS connections and protect
nothing at rest; the transport underneath remains TLS through the validated
provider; the surface exists only under the `veilnet` profile.
**Evidence for the package:** the pinned versions of `@nats-io/*` and the
`nats:2.14-alpine` digest, showing the components are upstream releases rather
than local forks.

### 7. VeilNet: no audit of conflux node admissions

Issuing and revoking a conflux, and enrolling and revoking a node, are each
recorded with the Keycloak subject that did it. An *admission* — the callout
answering when a machine connects — writes one timestamp and no record of which
address, which server, or from where. So there is a trail of who was authorised to connect and none of
who actually did. See [veilnet.md](veilnet.md#known-rough-edges).

**Against:** AU-3 for the connection event specifically.
**To close:** write an admission record from `TransmatService`, accepting one
insert per connection per auth TTL.

## Evidence to collect

`./scripts/e2e-auth-test.sh` produces a signed-off transcript for the access
control claims above — 24 assertions covering deny-by-default, role enforcement,
audience binding, algorithm confusion, and signature tampering, run against a
live stack rather than mocks. Capture its output for the package.

Where the deployment joins VeilNet, two more scripts do the same for its half.
`./scripts/e2e-veilnet-test.sh` runs 20 assertions against a real nats-server:
which account an admitted client lands in, that its connection is named from the
record rather than from anything it asserted, that a revoked, wrong, malformed
or absent token is refused, and that the boundary the design relies on is the
one that holds — every admitted node lands in the guardian's own account, the
realm and node subjects route as documented, two machines sharing an address
keep distinct subjects, and cross-realm visibility is asserted as *permitted*
so that a later change to it fails a test rather than surprising a customer.

`./scripts/e2e-realm-test.sh` runs 46 against a real PostgreSQL, covering
address allocation and reuse, non-overlapping ranges, the conflux/node split,
and that revoking an address revokes every machine holding it.

The rest an assessor will ask for:

1. `docker compose exec api node -e "console.log(require('crypto').getFips())"` → `1`
2. `openssl list -providers` inside each Node container → FIPS provider present
3. Keycloak startup log showing strict FIPS mode
4. `SHOW ssl;` in Postgres → `on`; a plaintext connection attempt → rejected
5. Realm export showing the active password policy and session timeouts
6. pgaudit output for a privileged action
7. SBOM per image, with digests matching what is deployed
8. Clean start on a FIPS-mode host — see [fips.md](fips.md#containers-do-not-inherit-host-crypto)
