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
| Login banner | USG consent to monitoring | authorised use, consent to monitoring | authorised use, Computer Misuse Act | AC-8 |
| Readiness report marking | CUI | OFFICIAL: Sensitive | OFFICIAL-SENSITIVE | MP-3 |
| Post-quantum deadlines | OMB M-26-15, EO 14412 (CNSA 2.0 under that policy) | ASD ISM: end of 2030 | NCSC: 2028, 2031, 2035 | SC-13 |

The last two are the API's, not `profiles/*.env`: nothing outside it reads them
(`api/src/config/profiles.ts`, `deadlines.ts`). `GUARDIAN_REPORT_MARKING` in
`secrets/.env` overrides the marking, for a deployment whose own handling
instructions differ.

Two of those are worth explaining rather than just tabulating:

- **UK max age is 0 by design.** NCSC guidance is explicitly *against* forced
  periodic expiry, holding that it drives predictable user behaviour and weakens
  security. MFA and monitoring carry the load instead. If a local assessor
  overrides this, change the profile — not the realm templates.
  `setup.sh` renders 0 by **omitting** `forceExpiredPasswordChange` from the
  policy string, which is the only way Keycloak expresses "never": the term with
  a zero argument means every password is already expired, and the realm shipped
  that way until a seeded account could not complete a single login.
- **AU favours length over churn.** ACSC guidance prefers longer passphrases to
  frequent rotation, hence the longer maximum age with a higher history depth.

The architecture, images, and control implementations are identical across all
three. Switching jurisdiction is one line in `secrets/.env` (`GUARDIAN_PROFILE`)
and a `setup.sh` run, which holds both realms, guardian's and master's, to the
new profile's lockout, password, session and event settings and its banner,
with no re-import and so no account lost. It does that signed in as
`bootstrap-admin`; with that account disabled, as it should be once a
break-glass administrator exists, setup names each setting that changed, with
its new value, and a Keycloak administrator sets it in both realms
([deployment](deployment.md#upgrades)).

## Control mapping

### Identification and authentication

| Control | Implementation | Where |
|---|---|---|
| IA-2 | Keycloak as OIDC issuer; brokered to agency IdP where one exists | `keycloak/realms/*.json` |
| IA-2(1)(2) | MFA — TOTP-SHA256, set up at the first sign-in (`CONFIGURE_TOTP`): a default required action in a standalone guardian realm and, from `setup.sh`, in master, so every account made there after setup first ran has one; in brokered mode the agency IdP's, with the one local account, break-glass, created with `CONFIGURE_TOTP` required. `bootstrap-admin`, made before setup ran, has no second factor and is disabled once a break-glass administrator exists, and `--seed-test-users` accounts skip it (never for an accredited deployment); x509 smartcard (CAC/PIV/MOD) is gap 14. The realm carries a WebAuthn policy, but no flow or required action offers it | `configure-x509.sh`, realm `otpPolicy` and `requiredActions`, `setup.sh` (master), [identity](identity.md#break-glass) |
| IA-5 | PBKDF2-HMAC-SHA512 @ 210k iterations; policy from profile | realm `passwordPolicy` |
| IA-5(1) | Complexity, history, expiry per profile; a zero max age drops the expiry term rather than setting it to zero. The master realm takes the same rules less the expiry, since setup signs in there itself with no one to choose a new password. A password set by an admin is temporary, generated to the policy, shown once, never stored or logged, and must be changed at the next sign-in | `profiles/*.env`, `setup.sh`, `api/src/accounts/temporary-password.ts` |

### Access control

| Control | Implementation | Where |
|---|---|---|
| AC-2 | Account lifecycle in Keycloak, managed standalone from the console's People page by admins: create with a role and a forced first-sign-in password change and TOTP enrolment, change role, disable, reset, delete. A change applies at the holder's next request — their earlier tokens are refused — and disabling ends their sessions. Brokered mode propagates upstream changes on every login (`syncMode=FORCE`), so an upstream revocation takes effect here, and the console creates and re-roles nobody. Outside auditors hold `guardian-external-auditor`, a role outside the ladder, which `setup.sh` creates and keeps holding no role and held by none, granted in Keycloak, never by guardian; it opens only the audits an admin admits them to, for those audits' period, and membership is recorded, removal included | `brokered.json`, `api/src/accounts/` |
| AC-2(4) | Every account change made through the console is recorded, before Keycloak is asked, with the admin who made it, the account, the role before and after, the source address and how Keycloak answered (`account_events`); a change that cannot be recorded is not made; Keycloak's admin events record the same changes as the service account's | `api/src/accounts/`, realm `adminEventsEnabled` |
| AC-2(j) | Access review: auditors read every account, its role and status, and the change record, and write nothing. A periodic review is recorded: every account as it stood, each row's decision by whom and when, nobody deciding their own and an admin's row and the closing left to a different admin -- or, with none, closed saying so -- and it goes into the evidence | `api/src/accounts/accounts.controller.ts`, `api/src/audit/reviews/` |
| AC-3 | `JwtAuthGuard` (global, deny-by-default with explicit `@Public()`) + `RolesGuard` reading the `guardian_roles` claim | `api/src/auth/` |
| AC-3 / AC-5 | Four tiers as **Keycloak composite realm roles**, `admin ⊃ manager ⊃ auditor ⊃ user`. A route declares the lowest tier that may reach it; the hierarchy lives in the identity provider rather than being expanded in application code, so there is one description of it | `keycloak/realms/*.json`, `api/src/auth/roles.ts` |
| AC-5 | Separation of duties: `guardian-auditor` reads everything including the renewal record and holds no write anywhere; every overlay realm write is `admin`, as are block, unblock and moving a node's compartments; the node write surface — commissioning, manifests, revocation, what a node serves, a CLI control credential — is `manager`. Certificates follow the same line: issuing and renewing (which lapse on their own) and probing are `manager`; revoking a certificate (final) and everything about an authority are `admin`; auditors read them all and change nothing | `docs/identity.md#where-they-bite`, [certificates.md](certificates.md#who-may-do-what) |
| AC-3 | Token binding: asymmetric-only algorithm list (no HS256), issuer and audience both enforced | `api/src/auth/jwt.strategy.ts` |
| AC-6 | Separate DB roles per service, `NOSUPERUSER NOCREATEDB NOCREATEROLE`; internal-only network for Postgres and Prometheus. One published port, caddy's 443, forwarding the API two routes that act — node renewal, and a phone's collection of its manifest by a single-use link — and four public reads of the certificate authorities' distribution point — see gap 6 | `01-init-databases.sh`, `docker-compose.yml` |
| AC-6 | Node callers hold one capability and no more: a node's bearer renews that node's own credential and nothing else, checked against the path id and the AnchorID in the body; a manifest link's bearer collects that one phone's manifest, once, within ten minutes, and nothing else | `api/src/conflux-node/conflux-node.machine.controller.ts` |
| AC-6 | The API's two Keycloak service accounts hold what each needs and no more: `guardian-accounts` four realm-management roles (`view-users`, `query-users`, `manage-users`, `view-clients`), `guardian-audit` `view-events` alone, which reads Keycloak's records and nothing else; each client one scope, `kc-admin-api`, so its tokens are good for Keycloak's admin API and carry no profile or role claims; all re-asserted by every `setup.sh` run that can sign in as `bootstrap-admin`, which creates `guardian-audit` where a realm imported before it lacks it, and named for an administrator to set when it cannot; it cannot list roles or grant an admin role, the API maps only the four guardian roles, and it refuses accounts holding anything else. No admin changes their own account, and the last enabled admin cannot be removed | `keycloak/realms/*.json`, `setup.sh`, `api/src/accounts/` |
| AC-3 | Overlay authorisation is anchor's, enforced per frame rather than by this API: same-realm-and-nothing-else for data and telemetry, same-or-above for relaying. A telemetry order also needs `CAPABILITY_TELEMETRY` on every link of the asker's chain, and a taint or subnets order — and a block, which is a signed entry of the realm's knowledge rather than an order — the power it names: with console control on, only guardian's own admin nodes hold any — telemetry standing, the others for ten minutes around one operator's action; with it off, only an operator's control anchor holds them — minted by guardian for that one issue, handed over once as a fixed-term conflux manifest and stored nowhere, for at most a day, issued by role (block and taint `guardian-admin`, subnets `guardian-manager`) — and no node holds one | `anchor/internal/realm/policy.go` (connect, relay, data), `anchor/orders.go` and `anchor/block.go` (orders and blocks), `api/src/observability/admin-node.service.ts` |
| AC-7 | Brute-force lockout with escalating backoff, in both realms: master's, where Keycloak's own administrators sign in, is held to the profile's by every `setup.sh` run, or, with `bootstrap-admin` disabled, by an administrator setting what setup names. The console shows which accounts are locked out, and an admin lets one in again, recorded in `account_events` as `unlocked` | realm `bruteForceProtected`, `setup.sh` (`reconcile_keycloak`), `api/src/accounts/` |
| AC-8 | The profile's system-use notice on Keycloak's sign-in page, in both realms — guardian's and master's, where Keycloak's own administrators sign in — before anything is asked. The sign-in form, and in brokered mode the agency's sign-in, appear only once the person ticks that they consent, at every sign-in that reaches the page. Setup refuses a banner turned on with no text and holds both realms to the profile on every run, or, with `bootstrap-admin` disabled, names a changed banner for an administrator to set; the console's own sign-in page names the consent among what Keycloak asks only where the banner is on, told so by setup from the same setting. An open SSO session signs in again without the page, its notice accepted when it began; smartcard sign-in would pass no page at all — see [its gap](#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy) | `keycloak/themes/guardian/`, `profiles/*.env`, `setup.sh`, `app/components/login-form.tsx` |
| AC-11 / AC-12 | Session idle and max lifespans, from the profile. Keycloak enforces both, and the console enforces the idle one too: it polls, a poll can refresh the token, and to Keycloak a refreshed token is a session in use — so the console signs out after the idle period Keycloak gave the sign-in with no key, click, scroll, touch or return to the window in any of its tabs, and warns a minute before with a way to stay (WCAG 2.2.1). The session cookie carries no lifetime of its own; the session behind it ends with its refresh token, a refusal from Keycloak, or that sign-out | `profiles/*.env`, `app/components/console/idle-sign-out.tsx` |

### Audit and accountability

| Control | Implementation | Where |
|---|---|---|
| AU-2 / AU-12 | Keycloak login + admin events with details, in both realms, the guardian realm's read into guardian's own `keycloak_events` every five minutes by `guardian-audit` and kept beyond Keycloak's expiry (gap 19); pgaudit `write, ddl, role, function`; account changes made in the console, by person, in `account_events`; every block, unblock, taint move and subnets change made in the console and every control credential issued for the CLI, by person and with its outcome — refusals included — and every change of a node's owner and every manifest link issued for a phone, by person, once made, in `control_events`; every certificate authority made or changed, list published, certificate issued, renewed or revoked and endpoint watched, by person and with conflux's own words for a refusal, and what the probes found whenever it changed, in `pki_events`; every evidence item downloaded and every readiness report read, by person, period and realm, in `evidence_downloads`, a report under the ID it carries. Reading what a node serves lends its admin node `subnets` for that one read, and is not recorded; nothing it reads changes | realm `eventsEnabled`, `postgresql.conf`, `api/src/accounts/`, `api/src/realm-control/`, `api/src/pki/`, `api/src/audit/evidence/download.ts` |
| AU-3 | `log_line_prefix` captures time, pid, user, database, application, client host | `postgresql.conf` |
| AU-7 | Every record guardian keeps -- account, control and certificate events, every renewal attempt, and Keycloak's sign-ins and admin changes as `keycloak_events` holds them -- is read over any period a page at a time, and saved whole for a period as CSV from one read-only snapshot, auditor and up; a cut-short export fails rather than ending as if whole | `api/src/common/`, [architecture](architecture.md#records-any-period-a-page-at-a-time) |
| AU-9 | Audit output on a separate volume from data; `log_file_mode = 0600`; shipping it off-host is the deployer's (gap 5) | `docker-compose.yml` (`pgaudit` volume) |
| AU-10 | Evidence packs carry a manifest naming every file by SHA-256, signed over its exact bytes with ECDSA P-384 and, where the runtime has it, ML-DSA-87; the pack and the manifest it signed are recorded, and each key's fingerprint is shown to the auditor's own account (gap 20) | `api/src/audit/evidence/` |
| AU-11 | Retention per profile; long-term retention is the deployer's SIEM. Keycloak's own records are kept in guardian's database past the profile's period (gap 19) | `profiles/*.env` |

`pgaudit.log` deliberately omits `read`, in both databases. On a control plane,
read auditing produces enormous volume with little forensic value. The Keycloak
database is audited for `write, ddl, role` — `function` is dropped, since Keycloak
defines none — and the API's for `write, ddl, role, function`. Where a baseline
wants reads of the identity store, which *are* forensically interesting, enable
them per database: `ALTER DATABASE keycloak SET pgaudit.log = 'read, write, ddl, role'`.

The Keycloak database's statements are audited **without the values they bind**
(`pgaudit.log_parameter = off` on that database). Its writes bind client secrets,
which Keycloak keeps in a form it can give back, and password hashes and salts; an
audit log is shipped off-host and must not carry them. That record still says what
was written, to which table, by which role and when, and Keycloak's own admin
events say who changed what. The API's statements are audited with their values,
since what it binds that is secret is sealed first. No statement's values reach the
server log either (`log_parameter_max_length = 0`).

### Media protection

| Control | Implementation | Where |
|---|---|---|
| MP-3 | The readiness report carries its handling marking on every printed page and in its cover's designation block, with who controls it, its point of contact, its date and its ID: the profile's own (CUI under 32 CFR 2002 for US DoD; OFFICIAL: Sensitive, as the PSPF and the ISM mark it, for Australia; OFFICIAL-SENSITIVE under the UK's Government Security Classifications), or `GUARDIAN_REPORT_MARKING` where a deployment's handling instructions differ. Checked at boot. The files guardian hands out otherwise (CBOM, CSV, evidence) carry none | `api/src/config/profiles.ts`, `api/src/inventory/report.ts`, `app/components/console/discover/report/` (`PrintFrame`) |

### System and communications protection

| Control | Implementation | Where |
|---|---|---|
| SC-5 | What anyone can make the console hold without a session is bounded: at most 10,000 sign-ins in progress, the oldest dropped first, and no request body read before its session is checked or past the API's own 100 KB. The API throttles every route before it checks a token: 120 a minute for each operator's token, or each address without one, and 1,200 a minute per address whatever the token, so a flood costs a counter and operators behind one NAT do not lock each other out; the node renewal route, and the route a phone collects its manifest by, are each held to 10 a minute for each node from each address and 100 a minute per address whatever nodes it names, the address counted first, so what one address can make the API count is bounded by its ceiling; an IPv6 address counts as its /64 | `app/lib/server/session.ts`, `app/app/api/guardian/[...path]/route.ts`, `api/src/common/throttle.ts` |
| SC-6 | A memory limit on every container (CIS Docker Benchmark 5.11), so one runaway service cannot starve the identity provider or the signer. Sized well above working sets, so they bound a fault rather than ration normal load | compose `deploy.resources`, [deployment.md](deployment.md#resource-minimums) |
| SC-8 | TLS at caddy for everything that reaches the stack; caddy → Keycloak re-encrypted and verified against the stack's CA (BCFKS keystore); Postgres `hostssl` only, plaintext explicitly rejected; `verify-full` from clients. Internal cleartext hops are gap 1 | `caddy/Caddyfile`, `pg_hba.conf`, compose |
| SC-13 | Keycloak: BC-FIPS in strict mode. Node (the API and the console): the OpenSSL FIPS Provider 3.1.2 (cert #4985) when the deployment opts into the FIPS base. PBKDF2 for credentials. Edge and database TLS run outside a validated module — gap 15 | [fips.md](fips.md) |
| SC-12 / SC-17 | Certificate authorities kept by guardian: every key, certificate, list and check made by `conflux cert` in FIPS 140-3 mode (the Go Cryptographic Module), ML-DSA from the root to the leaf by default; CA keys PBES2-encrypted under a sealed passphrase and laid out only on the API's tmpfs for one command; a key made for an operator handed over once in an approved-profile PKCS#12 and kept nowhere; revocation final, lists published again daily and on every revocation, at a distribution point caddy serves without a session. No OCSP, and ML-DSA outside the validated module's approved services — gap 18 | [certificates.md](certificates.md), `api/src/pki/` |
| SC-23 | httpOnly cookies, PKCE S256, `revokeRefreshToken` with `refreshTokenMaxReuse: 0`; the console is never framed (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), and its sign-in page says only its own sentences, never text from a link | realm, BFF, `app/next.config.ts` |
| SC-28 | **Host-provided** volume encryption; column-level sealing by the API — AES-256-GCM through Node's crypto, with a key Postgres never holds — for each realm's root seed, each admin node's and each node's identity seed, each node's renewal secret, collector secret, compartments and the move it holds, the telemetry secret and this guardian's renewal token, each certificate authority's key passphrase, and the evidence signing keys (each authority's keys are PBES2-encrypted under its passphrase besides). Each value is sealed for its place, its table, column and row as GCM's associated data, so one moved to another row or column does not open. Nothing at rest outside the stack either: every API and BFF answer is `Cache-Control: no-store`, so a manifest — a node's identity seed, or an operator's control credential — is never kept by a browser or a cache between | [deployment.md](deployment.md), `api/src/crypto/seal.ts`, `api/src/main.ts`, `app/app/api/guardian/[...path]/route.ts` |

### Configuration management and integrity

| Control | Implementation |
|---|---|
| CM-6 | Crunchy Data PostgreSQL STIG applies (stock Postgres, not a fork); host STIG is the deployer's |
| CM-7 | `cap_drop: ALL`, `no-new-privileges`, `read_only` on API and BFF, non-root users; runtime layers carry what their slim base does and nothing added |
| CM-8 / CM-8(4) | Every node guardian commissioned, by realm, with its AnchorID, address, credential and **owner**: the account that answers for it, its commissioner until a manager hands it to another enabled person, the change recorded as a control event; listed by owner (`?owner=`) and in the machine-inventory evidence. Owning a node grants nothing. The cryptography each realm's nodes use, per realm and across every realm as one CycloneDX 1.6 CBOM (`GET /inventory/cbom`) |
| CM-14 | Base images pinned by **digest** — Keycloak, Postgres, the collector, Prometheus, Caddy, Debian — except the stock Node base, a tag (`node:26-trixie-slim`) so a stock build takes Node's patch releases; the FIPS base is built from source by SHA-256. BC-FIPS jars verified against SHA-256 values recorded in `keycloak/Dockerfile`, never a checksum fetched beside them; OpenSSL and Node tarballs verified by SHA-256. conflux, which carries the `anchord` and `anchorctl` the API runs: every file held to the digest GitHub's release API gives and to the release's own `SHA256SUMS`, at build and by the updater, `anchorctl` required to be the lockdown build, and `anchord` proven at boot to be pinned to this guardian's genesis |
| SI-2 | Upstream CVE feeds; offline patch bundle; SBOM per image |

## Known gaps

Recorded deliberately. An accreditation package that hides these is worse than
one that states them.

The control catalogue (`api/src/audit/catalogue/gaps.ts`, [audit](audit.md#the-control-catalogue)) holds this register too, each gap against the requirements it falls short of in every framework guardian maps; a spec fails when the two differ, so a gap is added, renamed or closed in both.

### 1. Internal hops behind caddy use plaintext HTTP

TLS ends at caddy. Its hops to the app, the API and the collector, the app's
own hop to the API, and the API's and Prometheus's to Prometheus and the
collector's exporter (`:9090`, `:8889`), run over HTTP on the compose network;
only caddy → Keycloak is re-encrypted. Full mTLS between the services needs application code
changes — HTTPS server config and client certificate presentation in both NestJS
and Next.js — which is not implemented.

**Contained by:** compose bridge networks, and no host publication of anything
but caddy.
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

### 5. Audit log forwarding is not implemented

Audit records are written to a dedicated volume with restrictive modes. Shipping
them to a SIEM, and the tamper-evidence that implies, is the deployer's
integration.

### 6. The node routes, CA distribution point and collector are reachable from the network

The API is reachable from the network, through caddy, on its two node routes, renewal
and a phone's manifest link, and the collector beside it: **renewal and telemetry are
inbound calls from nodes in the field**, and a node whose
credential has already expired has no other route in — anchor will not start on an
expired credential, so the node has no overlay to come over. A phone collecting its
manifest has no overlay yet. A control plane its own fleet cannot reach is not one.

**Contained by:** caddy is the only published port, and forwards exactly two API
routes that act. `POST /nodes/<id>/credential` is `@Public()` to the session guard
and authenticated in its service by constant-time comparison against a sealed
per-node secret. `POST /nodes/<id>/manifest` hands a phone its manifest once, to the
bearer of a link a manager asked for: 32 random bytes kept only as a hash, good for
ten minutes, spent by one statement and ended by a newer link, with who issued it
in the control record and when and where it was collected on the link itself, which
an auditor reads by the id that record gives; a refused collection is counted by the
throttle and recorded nowhere. Both
are throttled per node and per source address, and every refusal of either is one
`403`. Beside them, four reads under `/ca/`:
each certificate authority's revocation lists and CA certificates, which relying
parties fetch and which are public by design (RFC 5280). They are answered from the
database, sign nothing, take no input but an authority's slug, and are throttled at
60 a minute per address ([certificates.md](certificates.md#the-distribution-point)). Every operator route is reached
through the app and nowhere else, with a Keycloak token carrying an audience
and a role. The collector accepts only OTLP/gRPC behind a per-node credential —
metrics, and flow records, nothing else — and exports to Prometheus, which is not
on caddy's network at all, and the observed flows to the API's ingestion route,
which caddy does not forward: the collector reaches it on the compose network,
with a bearer only the two of them are given (`secrets/inventory_token`).
**Against:** a strict reading of SC-7 — nodes on an untrusted network reach
two routes of the API and the collector, rather than nothing.
**To close:** an allow-list of the deployment's own node addresses at caddy,
where the fleet is static enough for that to be maintainable. It usually is not,
which is why it is not the default.

### 7. anchord signs outside the validated provider — accepted

`anchord` is a Go binary. It signs realm and anchor credentials with ML-DSA, and
the validated OpenSSL this image links is Node's — a Go binary does not use it.
ML-DSA is approved as an algorithm under FIPS 204; anchor's implementation of it
is the Go standard library's (`crypto/mldsa`), which this deployment claims as no
validated module and does not run inside one.

A signing exception is usually contained by pointing at the transport
underneath: a signature that authenticates a connection protects nothing at rest,
and TLS through the validated provider still carries it. **That containment is
not available here.** These signatures *are* the control: they are what admits a
node to a realm, and anchor checks them at every handshake.

**Accepted, not open**, because
re-implementing ML-DSA to route through OpenSSL would swap a reviewed
implementation for a bespoke one, against the mechanism the whole overlay's
authentication rests on. That is a worse position on every axis but this one.

**Contained by:** the algorithm is FIPS 204; the implementation is the Go
standard library's, an upstream release rather than a local fork; the key
material it signs with is sealed at rest with AES-256-GCM **through** the
validated provider; the signing daemon is spawned with
`-allow-observability=false` and never hosts an anchor, so its surface is a `0600`
Unix socket behind a token regenerated on every spawn. The admin nodes' daemons do
host one each, and are spawned with `-allow-credentials=false` as well: they hold no
key but their own identity, issue no credential, and sign only their own orders,
blocks and taint records.
**Evidence for the package:** the conflux release the API runs, its builds'
digests and the pin it was proven against (`GET /conflux`), the build-time proof in
`api/Dockerfile` (`api/src/conflux/conflux.release.ts`) that the shipped
`anchorctl` is the lockdown build and not the unrestricted `anchoradmin`, the
boot-time proof that `anchord` is pinned to this guardian's genesis
(`api/src/conflux/conflux.pin.ts`), and the sealed-at-rest path in
`api/src/crypto/seal.ts`.

> **Ask an accreditor about this early.** It is the one item in the stack where
> the answer might genuinely be no, and it is not something a configuration
> change can move.

### 8. Collector credentials are stored unhashed — by design

The collector authenticates each node against a token file guardian writes, one
line per node. The secrets in it are not hashed.

The hashes htpasswd-style authenticators understand are bcrypt, md5crypt and SHA-1,
and **all three are worse than no hash at all here**: none is an approved
password-storage function, so each would add an exception to this register in
exchange for defending a threshold nothing else in the design assumes. What is
stored is not a password — it is 256 bits of CSPRNG output, so there is no
dictionary to run and nothing to guess.

**Contained by:** `0600` in a volume exactly two containers see; the same value
exists in plaintext in the node's own manifest and in the `conflux.json` on its
disk; an attacker who can read the volume already has the collector, which is
what these credentials authenticate to. Revoking a node removes its line
immediately, and the collector re-reads the file as it changes.
**Recorded as a design position rather than a gap**, because it is one. See
[observability.md](observability.md#per-node-credentials-and-why-they-are-not-hashed).

### 9. A revoked node keeps overlay access until its credential expires

Removing a node is this guardian refusing to renew it. Nothing is pushed and
there is no list to distribute, so the node keeps working until its credential
lapses — 90 days by default, and at most 90, a bound that is guardian's own.

The collector half is immediate: the node's line is removed and it stops being
able to report. The overlay half is not.

**Contained by:** the window is the only dial and it is configuration
(`GUARDIAN_NODE_CREDENTIAL_DAYS`); a deployment that needs faster sets it
shorter, at the cost of more renewal traffic.
**Shortened by** a block. A block makes a member an outsider to every other member
of its realm within minutes, from a member that has met the node (the admin node
connects first, and meets every running member as it reads them), and needs a credential
carrying `CAPABILITY_BLOCK`. Guardian holds that power in one place per realm — its
own admin node — and only for ten minutes around the operator's action that asked
for it ([overlay.md](overlay.md#realm-control)); with console control off, in an
operator's control anchor instead, for at most a day and fixed-term, so it lapses
unrenewed. No node is ever issued a power, so a stolen node carries none; a stolen
control manifest can act on its realm until it lapses, which is why it is handed
over once, kept nowhere, and lasts an hour unless asked. A block does not touch the credential: removing a
node for good is still refusing to renew it, and the block is what covers the
window until it lapses. One gap stays open: anchor takes a block only for a node
whose realm a member has proved by meeting it, so a node that is off, and that the
admin node has not met since it last started (an API restart, a new genesis node),
cannot be blocked until it is seen. A phone is the plain case of it: lost or stolen
and switched off, it is revoked, which refuses its next renewal, and can be blocked
only once it has been seen again, by somebody asking again: a refused block is
recorded and not kept to be tried later. Raised with anchor, which could take the chain guardian holds for
the node as that proof.

### Flow records are traffic metadata — by design, and auditor-only

Every machine guardian commissions exports **flow records** unless the operator turns them
off at commissioning, and a phone only where the operator asks for them: conflux's observer, which the console's commands start with the
anchor (`conflux up --observe`), records a flow per minute and as it ends, with the
peer, both overlay addresses and ports, the transport, the relays it took and bytes and
packets each way, and one per minute of each circuit it relays. Of the overlay's the
collector keeps the peer, both addresses, the transport, the **destination** port and
the byte and packet counts — never the source port, the flow id or the relays — as
Prometheus counters for as long as every other series (90 days as shipped).

The observer also records the node's own traffic beyond the overlay, with the
cryptography of each handshake, and **those records are kept too**, as the post-quantum
inventory: a row in Postgres (`inventory_flows`) per node and handshake shape — the
server's name or address and port, the transport and protocol, the process that reached
it and its systemd unit, how the keys were agreed (group, TLS version, cipher, which
side held it back), the server name the client asked for, the certificate's algorithms
where TLS 1.2 shows them, SSH's methods and software banners, flows, bytes and packets
each way, and the first and last sightings — deleted 90 days after the last
([observability.md](observability.md#the-post-quantum-inventory)). Never the client's
address or port, the user, the process id, the flow id or the relays.

**Contained by:** never a payload, and nothing of relayed traffic but two hops and a
byte count; read only at the `guardian-auditor` tier — the flows through `GET …/flows`
and a realm's largest through `GET /realms/:id/flows`,
the inventory through `GET /realms/:id/inventory…` — the class of record a renewal's
source address already is; per-node opt-out, recorded on the node (`nodes.flows`), which
turns both off; Prometheus is internal-only, and the inventory's ingestion route is
reached only by the collector, with its own bearer.
**To review with an accreditor:** whether 90-day retention of who-talks-to-whom — and,
for the inventory, of which process on a node talks to which outside server — suits
the deployment, and whether the default should be off. Both are configuration.

### 10. A schema change resets guardian's database

Guardian is in development and keeps one migration, the initial schema,
regenerated with every schema change. An upgrade that changes the schema starts the
guardian database over: the realm root returns from the mounted credential and
accounts are Keycloak's, but every sub-realm, node, renewal record, account and
control event, the post-quantum inventory, the audit area's records and signing keys,
and the telemetry secret are lost, and the fleet is commissioned again. A pack handed
out before then checks only against the keys saved before the reset. See
[deployment.md](deployment.md#upgrades).

**Against:** CP-10 (recovery and reconstitution) and CM-3 (change control), for a
deployment that must carry its records across a release.
**To close:** data-preserving migrations, once the schema is no longer changing
release to release.

### 11. Renewal history grows without a retention policy

`node_renewals` records every renewal attempt — the node, the time, the source
address as the API observed it, the AnchorID presented, and the reason for a
refusal. So a node renewing normally can be told from one refused every minute for
a week, which one overwritten `last_renewed_at` could not do.

What replaces it is a smaller thing: **the table only grows.** A refusal is
recorded only for a node that exists, and the route is throttled, so the rate is
bounded by the fleet size rather than open — but nothing expires it. The rate is
not small: conflux retries a refused renewal every minute, so a revoked node
left running adds about 1,440 rows a day until it is switched off.

**Contained by:** the bound above, and the same reasoning that already applies
to Keycloak's own audit records.
**Against:** AU-11, which wants a retention period rather than an absence of one.
**To close:** the same integration that ships Keycloak's audit records to a SIEM,
plus a delete. It is deliberately not automatic: an operator who has not yet
shipped these records should not have them quietly deleted, which is the wrong
default for an audit table.

### 12. Source addresses are as observed by caddy — closed

`node_renewals.source_addr` is the node's own address, not caddy's. The API
trusts exactly one proxy hop (`trust proxy` is 1 in `main.ts`), and caddy,
the one hop in front of it, replaces whatever `X-Forwarded-For` a client sent
with the address it saw. So the record is the node's own address as the edge
observed it, never one the client claimed — and the renewal throttle counts by it
too (an IPv6 address by its /64). Behind a Cloudflare tunnel it is the address Cloudflare's edge
observed, from `CF-Connecting-IP`, which caddy believes only on the tunnel's own
listener (8444, published nowhere), never on 443. Nothing derives a decision
from it beyond the throttle; it is read by people.

### 13. Account management uses service accounts from a single API instance

Three things follow from the API changing accounts, and reading Keycloak's
records, itself rather than an operator doing it in Keycloak's console.

- **Guardian's audit records are not append-only at the database.**
  `account_events` and `keycloak_events`, and every other record that only
  grows -- `control_events`, `pki_events`, `node_renewals`, `evidence_packs`,
  `evidence_downloads`, `access_reviews` and `access_review_items`,
  `audit_test_transitions`, `audit_members`, `audit_requests`,
  `audit_request_comments`, and `signing_keys`, retired but never deleted --
  are owned by the API's database role, so the process that writes a record
  could also rewrite one. pgaudit records every write to them, which is what an
  assessor checks.
- **Token revocation is in the API's memory**, seeded from `account_events` at
  start. Two API instances would each refuse only the changes made through
  them — the same single-instance assumption as the throttle.
- **The service accounts' token endpoint is reachable at the edge**, because
  caddy forwards `/auth/*` and Keycloak serves every client there. What stands
  in the way of each is a 256-bit secret held in one file mounted into one
  container; `guardian-audit`'s, taken, reads Keycloak's records and nothing
  else.

**Contained by:** pgaudit on the tables; a single API instance by design; the
secret's entropy and placement.
**Against:** AU-9 (protection of audit information), AC-2(4).
**To close:** a `REVOKE UPDATE, DELETE` on those tables for a separate writer
role, with what a record may still change -- a pack settling, a review's
decisions, a request's answer -- written as rows of its own;
a shared revocation store if the API is ever scaled out; a caddy rule refusing
`/auth/realms/guardian/protocol/openid-connect/token` for `guardian-accounts`
and `guardian-audit` from outside the stack.

### 14. Smartcard sign-in does not reach Keycloak behind caddy

Keycloak's x509 authenticator reads the client certificate from the TLS
handshake, and the handshake now ends at caddy. Forwarding it takes caddy asking
for the certificate, passing it on in a header Keycloak's x509 lookup is built to
trust, and that lookup provider built into the Keycloak image — none of which is
done. It cannot simply be required at caddy either: nodes share the listener and
carry no smartcard, so "required" belongs in Keycloak's authentication flow, not
the handshake.

**Contained by:** the password + TOTP path, which `configure-x509.sh` would have
kept as the fallback in any case.
**Against:** IA-2(12) where PIV/CAC is mandated.
**To close:** caddy `client_auth` in `verify_if_given` mode against the
agency's smartcard CA, `header_up` of the certificate to Keycloak only, and
`--spi-x509cert-lookup-provider` in `kc.sh build` — tested with a real card.
`configure-x509.sh` needs the same: it adds the x509 step disabled and last in
the flow, where it never runs, and turns its confirmation page off. Its
certificate-to-user mapping (`--identity-source`, set by the names Keycloak
26.8.2 gives each source) has never met a card either. A card
holder would then sign in without meeting a page, and so without the AC-8
notice; the confirmation page, `login-x509-info.ftl`, wants the guardian
theme's notice as `login.ftl` has it.

### 15. Edge and database TLS run outside a validated module

The validated modules this stack carries are Keycloak's BC-FIPS and, when the
deployment opts in, the OpenSSL FIPS provider under Node. Everything else
terminates TLS with its own crypto: caddy (every edge connection, and its hop to
Keycloak), the collector and Prometheus are Go binaries using Go's, and Postgres
is the stock image with Debian's OpenSSL and no FIPS provider loaded.

**Contained by:** strong suites throughout (TLS 1.2 and up, AES-GCM, ECDHE), and
the sensitive values — the realm root, every bearer — sealed by the API before they
reach Postgres at all.
**Against:** SC-13 and SC-8(1) where every TLS endpoint must be validated.
**To close:** Go's FIPS 140-3 module (`GODEBUG=fips140=on`) for caddy, the
collector and Prometheus once their builds carry a validated version; Postgres
built against the FIPS provider, as the Node base is.

### 16. Keycloak's administration console is reachable at the edge

caddy forwards `/auth/*`, and Keycloak serves its master realm's administration
console and admin API under it, so the sign-in page where `bootstrap-admin` and
the break-glass administrator sign in is as reachable as the console's.

**Contained by:** the master realm carries the profile's AC-8 notice; the
bootstrap administrator is to be disabled once a break-glass one exists
([identity.md](identity.md#break-glass)); every admin action is in Keycloak's admin
events.
**Against:** a strict reading of AC-17 and SC-7 for privileged interfaces.
**To close:** a caddy rule refusing `/auth/admin*` and `/auth/realms/master/*`
except from a management network the deployment names.

### 17. The sealing key cannot be rotated in place

Every sealed value carries the version of the key that sealed it, but only one key
is ever loaded (`SEAL_KEY_FILE`): a deployment cannot move to a new key without
everything sealed under the old one becoming unreadable.

**Contained by:** the key is 256 bits of CSPRNG output, generated by setup.sh into
`secrets/` and mounted into one container; `setup.sh --force` keeps the key it
replaces beside the new one.
**Against:** SC-12 (key establishment and management), where a rotation period
is set.
**To close:** load the previous key beside the current one, open with whichever a
value names and seal with the current one, and re-seal every row.

### 18. Certificates: no OCSP, revocation lists over HTTPS, ML-DSA outside the validated module

Guardian's certificate authorities ([certificates.md](certificates.md)) are made and
checked by `conflux cert`, and inherit what it does not do.

- **Revocation is by CRL alone.** There is no OCSP responder, so a relying party learns
  of a revocation at its next fetch of the list, at most `crlDays` (7 by default) after
  it was published; the list is published again at once on every revocation and daily
  besides.
- **The distribution point is HTTPS**, on the stack's one published port, where RFC 5280
  suggests plain HTTP: a relying party that cannot verify this stack's own TLS
  certificate cannot fetch a list. Under `GUARDIAN_TLS=internal`, relying parties trust
  the stack's CA for the edge as well.
- **ML-DSA is not yet in a validated module.** `conflux cert` runs the Go Cryptographic
  Module v1.26.0, which has ML-DSA and is in CMVP review; the validated v1.0.0
  (certificate #5247) approves every other service it uses but has no ML-DSA (conflux's
  `docs/security.md`). The same holds for `anchord`'s signatures (gap 7).
- **A probe reaches what the API reaches**: any host on the stack's networks and the
  edge's. It is a TLS handshake with nothing sent after it, a manager's to ask, and
  recorded.

**Against:** SC-17 where an assessor requires OCSP or a validated ML-DSA
implementation. **To close:** an OCSP responder in conflux; the module's certificate;
an HTTP distribution point where a site wants one.

### 19. Keycloak sign-in records are retained past Keycloak's expiry, but not for the master realm

Guardian reads the guardian realm's sign-ins and admin changes into
`keycloak_events` every five minutes and keeps them for as long as its database
lasts ([identity](identity.md#keycloaks-own-records)), so an auditor can be
shown a year of them where Keycloak keeps 90 days.

- **What is kept is personal information.** Each sign-in carries the username
  and the address it came from, and failed ones the username somebody typed.
  Keeping them past the profile's 90 days is a decision about personal
  information as well as about evidence, and nothing here expires them.
- **The `master` realm is not read.** The bootstrap admin and Keycloak's own
  administrators sign in there; their sign-ins are in Keycloak's own record for
  its 90 days, and in pgaudit's view of the Keycloak database, but not in
  guardian's.
- **A record Keycloak expires before guardian reads it is lost.** That takes a
  guardian down for longer than Keycloak's expiry, or a reset after it: the read
  carries on from five minutes before the newest record held, and an empty table
  takes whatever Keycloak still has.

**Contained by:** auditor-only reading; the read-only client; the reset's
pre-reset export ([deployment](deployment.md#upgrades)).
**Against:** AU-11 (a stated retention period rather than none), AU-2 for the
master realm, and the deployer's privacy obligations for sign-in data.
**To close:** a retention setting with a delete that writes its own record; the
master realm read by a client of its own.

### 20. Evidence packs are signed by keys guardian itself holds

A pack's manifest is signed with guardian's own keys, made at its first boot
and sealed in its database ([audit](audit.md#evidence-packs)). The signature
shows a pack is the one guardian built and has not changed since; it does not
show more than guardian's own word.

- **Custody.** Whoever holds the seal key and the database can sign: the same
  people who could rewrite the records the pack is made from. The signature
  protects a pack in transit and at rest with the auditor, not against the
  deployment's own administrators.
- **ML-DSA-87 runs outside a validated module.** It is OpenSSL's default
  provider on the stock base; the FIPS base has no ML-DSA and signs with ECDSA
  P-384 alone.
- **Packs hold personal information**: people, their roles, the addresses they
  signed in from. They are made for an auditor and are the deployer's to keep as
  such; the system suite attaches none to its run.

**Contained by:** auditor-only building, every pack recorded with who built it,
fingerprints shown to the auditor's own account rather than taken from the pack.
**Against:** AU-9 (protection of audit information) and SC-12, where signing keys
must sit in a hardware module or with a separate custodian.
**To close:** signing through an HSM or a key the deployer holds apart from the
stack.

### 21. The readiness report is unsigned

Discover's readiness report is a page the browser prints or saves as a PDF. Nothing
signs it. Its ID names the record of who opened it, when, and over what period and
realm (`evidence_downloads`), but the record does not keep what it said, and nothing
in the PDF shows it is guardian's, unaltered. No digest of the API's answer is given
either: nobody could recompute one from a printed page or a PDF the browser laid out,
and guardian signs exact bytes only, as a pack's manifest.

**Contained by:** auditor-only reading, every read recorded under the ID the report
carries, and the same findings' evidence in signed form: the CBOM, the TLS probes and
the certificate inventory in an evidence pack.
**Against:** CA-7, whose monitoring results reach those who act on them as a document
anyone holding it could have changed.
**To close:** the report's data as an evidence item, signed in a pack beside the CBOM.

## Evidence to collect

`pnpm run test:e2e` in `api/` produces a transcript for the access control
claims above — deny-by-default, role enforcement, audience binding and signature
tampering, asserted against the deployed API with tokens a live Keycloak signed,
rather than against mocks. Capture its output for the package.

`pnpm run test:e2e` in `api/` brings up the deployment's own images -- Postgres,
Keycloak in strict FIPS, and the API with a real `anchord` inside it -- from an
empty database, runs on the CI tree's credential (`ci/tree/`) with an `anchord`
pinned to that tree, and drives the
whole surface **over the HTTP routes through the real `RolesGuard`**: credential
ingestion, sub-realm minting, node commissioning, manifest issuance, node
renewal without a session, and revocation. It publishes nothing and labels
everything, so a killed run leaves nothing behind.

The rest an assessor will ask for:

1. `docker compose exec api node -e "console.log(require('crypto').getFips())"` → `1` on the FIPS base (`0` on stock Node)
2. `/opt/openssl/bin/openssl list -providers` inside each Node container on the FIPS base → FIPS provider present
3. Keycloak startup log showing strict FIPS mode
4. `SHOW ssl;` in Postgres → `on`; a plaintext connection attempt → rejected
5. Realm export showing the active password policy and session timeouts
6. pgaudit output for a privileged action
7. SBOM per image, with digests matching what is deployed
8. Clean start on a FIPS-mode host — see [fips.md](fips.md#containers-do-not-inherit-host-crypto)
