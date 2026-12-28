# Compliance

Control mapping for US DoD/FedRAMP, Australian ISM/PSPF, and UK NCSC/MOD, together with a register of known gaps and design boundaries.

## One system, three profiles

The three frameworks share the same core controls and differ mainly in threshold values. Because FIPS 140-3 is the strictest cryptographic baseline and satisfies ASD ISM and NCSC expectations in practice, Guardian uses a single architecture and image set with three configuration profiles under `profiles/*.env`:

| Setting | `us-dod` | `au-ism` | `uk-mod` | Control |
|---|---|---|---|---|
| Session idle timeout | 900 s | 1800 s | 1800 s | AC-11 |
| Session max lifespan | 39600 s | 43200 s | 43200 s | AC-12 |
| Password min length | 15 | 14 | 14 | IA-5 |
| Password history | 5 | 8 | 8 | IA-5 |
| Password max age | 60 d | 365 d | **0 (disabled)** | IA-5 |
| Lockout threshold | 3 | 5 | 5 | AC-7 |
| Audit retention (hot) | 90 d | 90 d | 90 d | AU-11 |
| Login banner | USG consent to monitoring | Authorised use, consent to monitoring | Authorised use, Computer Misuse Act | AC-8 |
| Readiness report marking | CUI | OFFICIAL: Sensitive | OFFICIAL-SENSITIVE | MP-3 |
| Post-quantum deadlines | OMB M-26-15, EO 14412 (CNSA 2.0) | ASD ISM: end of 2030 | NCSC: 2028, 2031, 2035 | SC-13 |

The last two rows are configured inside the API (`api/src/config/profiles.ts`, `deadlines.ts`) rather than `profiles/*.env`. Set `GUARDIAN_REPORT_MARKING` in `secrets/.env` if your deployment uses a custom handling marking.

Notes on password policy differences:

- **UK max age is `0` by design.** NCSC guidance advises against forced periodic password rotation, relying on MFA and monitoring instead. If a local assessor requires rotation, adjust the profile file rather than editing the realm templates. `setup.sh` represents `0` by omitting `forceExpiredPasswordChange` from the Keycloak policy string (Keycloak treats an explicit `forceExpiredPasswordChange(0)` as immediately expired).
- **Australia prefers length over churn.** ACSC guidance favours longer passphrases and deeper password history over short rotation periods.

Switching profiles requires changing `GUARDIAN_PROFILE` in `secrets/.env` and re-running `./setup.sh`. The script reconciles lockout, password, session, event, and banner settings in both the `guardian` and `master` realms without re-importing or losing existing accounts. If `bootstrap-admin` has already been disabled (as recommended once a break-glass administrator exists), `setup.sh` prints each changed setting and its target value so a Keycloak administrator can apply them manually (see [deployment.md](deployment.md#upgrades)).

## Control mapping

### Identification and authentication

| Control | Implementation | Location |
|---|---|---|
| IA-2 | Keycloak as OIDC issuer; supports brokering to an upstream agency IdP | `keycloak/realms/*.json` |
| IA-2(1)(2) | TOTP-SHA256 enrolled at first sign-in (`CONFIGURE_TOTP`) as a default required action in standalone `guardian` and `master` realms; in brokered mode the upstream IdP enforces MFA, while the local break-glass account requires `CONFIGURE_TOTP`. `bootstrap-admin` has no MFA and should be disabled once a break-glass admin is created; `--seed-test-users` accounts omit MFA and are for testing only. Smartcard (CAC/PIV/MOD) login is tracked in gap 14. The realm includes a WebAuthn policy, though no browser flow currently prompts for it | `configure-x509.sh`, realm `otpPolicy` and `requiredActions`, `setup.sh`, [identity.md](identity.md#break-glass) |
| IA-5 | PBKDF2-HMAC-SHA512 at 210,000 iterations; password policy from the active profile | realm `passwordPolicy` |
| IA-5(1) | Complexity, history, and expiry per profile (`0` max age omits the expiry rule). The `master` realm enforces the same rules without expiry because `setup.sh` authenticates non-interactively. Admin-generated temporary passwords meet the active policy, are displayed once, are never stored or logged, and force a password change on next sign-in | `profiles/*.env`, `setup.sh`, `api/src/accounts/temporary-password.ts` |

### Access control

| Control | Implementation | Location |
|---|---|---|
| AC-2 | Account lifecycle managed in Keycloak (or via the Console **People** page in standalone mode): create with role, temporary password, and required TOTP setup; change role; disable; reset; delete. Role changes invalidate existing tokens on the next request; disabling terminates active sessions. Brokered mode uses `syncMode=FORCE` so upstream revocations propagate on login, and disables local account creation/role edits. External auditors hold `guardian-external-auditor` (assigned in Keycloak only, outside the role hierarchy) and can access only the specific audits and periods to which an admin admits them; membership and removal are recorded | `brokered.json`, `api/src/accounts/` |
| AC-2(4) | Every Console account change is recorded in `account_events` (actor, target, role before/after, source IP, Keycloak outcome) before calling Keycloak; if the audit write fails, the change is aborted. Keycloak admin events also record the action under the service account | `api/src/accounts/`, realm `adminEventsEnabled` |
| AC-2(j) | Periodic access reviews capture every account's state and record per-row decisions (keep/change/remove) with reviewer and timestamp. Reviewers cannot decide their own row; admin rows and closing require a different admin (or record `noIndependentReviewer` if none exists). Auditors have read-only access to accounts and review history | `api/src/accounts/accounts.controller.ts`, `api/src/audit/reviews/` |
| AC-3 | Global deny-by-default `JwtAuthGuard` (opt-out only via `@Public()`) plus `RolesGuard` checking the `guardian_roles` claim | `api/src/auth/` |
| AC-3 / AC-5 | Four human roles in a two-branch Keycloak composite hierarchy (`admin ⊃ manager ⊃ user` and `admin ⊃ auditor`), plus two standalone roles (`guardian-external-auditor`, `guardian-service-account`). `RealmAccessService` enforces per-manager sub-realm scoping (`all` vs `specific`), `user` node-ownership isolation, and service-account scopes | `keycloak/realms/*.json`, `api/src/auth/` |
| AC-5 | Separation of duties: `guardian-auditor` has read-only access to Audit, Discover, Data, and Manage records (including `idp-integrations:read`) with no write routes; `guardian-manager` operates nodes (commissioning, manifests, revocation, subnets, CLI control credentials, owner assignment), policies, JIT grants, data nodes/buckets, and scoped Manage resources (`accounts:write` for users owning a node in their realms, `service-accounts:write` within their privileges/realms, `pki-authorities:write`/`pki-certificates:write` for authorities and certificates they created, `endpoints:write` for endpoints they added), and holds `audit-logs:read`, `compliance:read`, `audit-workspaces:read`, and `data-audit:read` — without Stack, Settings, or `idp-integrations`; `guardian-user` can view and download manifests only for nodes they own (plus owned-node `flow-records:read`, `findings:write`, `jit-grants:read`, and `data-audit:read`); `guardian-admin` owns realm writes, blocks/unblocks, taint moves, role/realm-scope grants, `idp-integrations` configuration, and Stack/Settings administration | [identity.md](identity.md#where-they-bite), [certificates.md](certificates.md#who-may-do-what) |
| AC-3 | Strict JWT verification: asymmetric algorithms only (HS256 rejected), issuer and audience both enforced | `api/src/auth/jwt.strategy.ts` |
| AC-6 | Dedicated least-privilege PostgreSQL roles per service (`NOSUPERUSER NOCREATEDB NOCREATEROLE`); PostgreSQL and Prometheus sit on an internal-only Docker network. Only Caddy publishes port 443; it exposes node renewal, public CA distribution reads, and `/mcp` (see gap 6) | `01-init-databases.sh`, `docker-compose.yml` |
| AC-6 | Node renewal tokens are scoped strictly to a single node: the bearer token ID, URL path `:id`, and request body `anchorId` must all match | `api/src/conflux-node/conflux-node.machine.controller.ts` |
| AC-6 | Three least-privilege Keycloak service accounts: `guardian-accounts` (`view-users`, `query-users`, `manage-users`, `view-clients`), `guardian-audit` (`view-events`), and `guardian-service-accounts` (`manage-clients`, `view-users`, `manage-users`, restricted in code to `guardian-sa-*` clients). Each uses only the `kc-admin-api` scope. Built-in `admin-cli` is explicitly disabled (`directAccessGrantsEnabled: false`) in realm `guardian`. Permissions and `admin-cli` state are reconciled by `setup.sh` (or printed for manual update when `bootstrap-admin` is disabled). Admins cannot modify their own account, and the last enabled admin cannot be removed | `keycloak/realms/*.json`, `setup.sh`, `api/src/accounts/`, `api/src/service-accounts/` |
| AC-3 | Overlay authorisation is enforced per frame by `anchor`: data and telemetry require same-realm membership; relaying permits same-or-ancestor realms. Telemetry orders require `CAPABILITY_TELEMETRY`; block, taint, subnet, policy, data-plane, and active-defense operations require their respective capabilities (`CAPABILITY_BLOCK`, `CAPABILITY_TAINT`, `CAPABILITY_SUBNETS`, `CAPABILITY_POLICY`, `CAPABILITY_DATA`, `CAPABILITY_DEFENSE`). In console-control mode, only Guardian's admin nodes receive cross-node realm control capabilities (telemetry standing; control capabilities for 10 minutes per action). In CLI-control mode, short-lived fixed-term control manifests (max 24 hours, stored nowhere) are issued by role (`guardian-admin` for block/taint/policy/data/defense, `guardian-manager` for subnets). Fleet nodes carry only their commissioned runtime mode bits (`CAPABILITY_PROTECT`, `CAPABILITY_DISCOVERY`, `CAPABILITY_DATA_NODE`), plus `CAPABILITY_DEFENSE` when commissioned with `defense: true` (following `anchor`'s design, where `CAPABILITY_DEFENSE` enables `conflux host-defense` telemetry and the 5 active-defense RPC pairs (10 RPCs: Publish/Delete for canary, tarpit, mirage, freeze-egress, and redirect); DNS canary `PublishDNS`/`DeleteDNS` require both `CAPABILITY_POLICY` and `CAPABILITY_DEFENSE`). Fleet node credentials never receive `TELEMETRY`, `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, or `ALL` | `anchor/internal/realm/policy.go`, `anchor/orders.go`, `anchor/block.go`, `api/src/observability/admin-node.service.ts` |
| AC-7 | Brute-force lockout with escalating backoff in both `guardian` and `master` realms (reconciled by `setup.sh`), backed by per-IP sliding-window rate limiting at Caddy (`caddy-ratelimit`: 20 POSTs/min on `/auth/realms/*/login-actions/authenticate`, 30 POSTs/min on `/auth/realms/*/protocol/openid-connect/token`, IPv6 `/64`) and MCP (`POST /oauth/token`: 20/min per IP, 10/min per credential). Admins can inspect and unlock locked accounts from the Console (`account_events` records `unlocked`) | realm `bruteForceProtected`, `caddy/Caddyfile`, `mcp/src/common/throttle.ts`, `setup.sh`, `api/src/accounts/` |
| AC-8 | Profile system-use notice displayed on Keycloak sign-in pages in both `guardian` and `master` realms before credentials are accepted. Users must check consent before the login form (or brokered IdP redirect) becomes available. `setup.sh` rejects an enabled banner with empty text and reconciles both realms. Existing SSO sessions reuse the original consent; smartcard sign-in does not render a banner (see [gap 14](#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy)) | `keycloak/themes/guardian/`, `profiles/*.env`, `setup.sh`, `app/components/login-form.tsx` |
| AC-11 / AC-12 | Profile idle and maximum session lifespans enforced by Keycloak and mirrored by the Console. Because Console polling can refresh tokens, the browser tracks user activity across tabs, warns 60 seconds before idle timeout (WCAG 2.2.1), and signs out if idle. The session cookie has no independent lifetime | `profiles/*.env`, `app/components/console/idle-sign-out.tsx` |

### Audit and accountability

| Control | Implementation | Location |
|---|---|---|
| AU-2 / AU-12 | Keycloak login and admin events enabled in both realms; `guardian-audit` copies `guardian` realm events into `keycloak_events` every 5 minutes (gap 19). `pgaudit` logs `write, ddl, role, function`. Guardian records Console account changes (`account_events`), service-account changes (`service_account_events`), realm control actions, CLI control credential issuances, data-plane policy/bucket actions, IdP/SIEM actions, and node owner changes (`control_events`), finding lifecycle transitions (`finding_events`), observed data operations (`data_op_records`), PKI operations and endpoint probe changes (`pki_events`), and evidence/readiness report downloads (`evidence_downloads`). Read-only subnet inspection temporarily grants `subnets` to an admin node and is not logged. Optional IdP connectors, SCIM/webhook/workload inbound routes, and SIEM forwarders are disabled by default (`GUARDIAN_IDP_CONNECTORS=off`, returning `503`); Data section access is gated by the guardian credential's capabilities | realm `eventsEnabled`, `postgresql.conf`, `api/src/accounts/`, `api/src/service-accounts/`, `api/src/realm-control/`, `api/src/pki/`, `api/src/audit/evidence/download.ts`, `api/src/idp/`, `api/src/data-nodes/` |
| AU-3 | `log_line_prefix` captures timestamp, PID, user, database, application name, and client host | `postgresql.conf` |
| AU-7 | All audit tables (`account_events`, `control_events`, `pki_events`, `node_renewals`, `keycloak_events`) support arbitrary date-range pagination and full CSV export from a single read-only snapshot (`auditor`/`admin` globally; `manager` for permitted realms' control events and renewals). Truncated exports abort with an error rather than returning partial CSV | `api/src/common/`, [architecture.md](architecture.md#records-any-period-a-page-at-a-time) |
| AU-9 | PostgreSQL audit logs write to a dedicated `pgaudit` volume with `log_file_mode = 0600`; off-host forwarding is the operator's responsibility (gap 5) | `docker-compose.yml` |
| AU-10 | Evidence packs include a SHA-256 manifest signed with ECDSA P-384 and (on stock Node) ML-DSA-87; packs and manifests are logged in the database, and public key fingerprints are exposed to authenticated auditors (gap 20) | `api/src/audit/evidence/` |
| AU-11 | Hot retention follows the active profile; long-term archival belongs in the operator's SIEM. Copied Keycloak events remain in Guardian's database past Keycloak's own expiry (gap 19) | `profiles/*.env` |

`pgaudit.log` intentionally excludes `read` in both databases to avoid high-volume control-plane noise. The `keycloak` database audits `write, ddl, role` (Keycloak defines no SQL functions) and `guardian` audits `write, ddl, role, function`. If your baseline requires auditing reads of the identity store, enable it per database:

```sql
ALTER DATABASE keycloak SET pgaudit.log = 'read, write, ddl, role';
```

Bound parameters are excluded from `keycloak` database audit logs (`pgaudit.log_parameter = off`) because Keycloak writes client secrets and password hashes as query parameters, which must not be shipped to an external SIEM. The log still captures statement type, table, role, and timestamp, while Keycloak admin events record who changed what. The `guardian` database logs bound parameters because sensitive columns are sealed before writing. General server logs never record parameters (`log_parameter_max_length = 0`).

### Media protection

| Control | Implementation | Location |
|---|---|---|
| MP-3 | Readiness reports display the handling marking on every printed page and on the cover designation block (recipient, preparer, date, report ID): CUI (32 CFR 2002) for `us-dod`, OFFICIAL: Sensitive (PSPF/ISM) for `au-ism`, OFFICIAL-SENSITIVE for `uk-mod`, or `GUARDIAN_REPORT_MARKING` if overridden. Validated at API startup. Other exports (CBOM, CSV, evidence packs) do not carry embedded markings | `api/src/config/profiles.ts`, `api/src/inventory/report.ts`, `app/components/console/discover/report/` |

### System and communications protection

| Control | Implementation | Location |
|---|---|---|
| SC-5 | Unauthenticated BFF state is bounded to 10,000 in-flight sign-ins (oldest evicted), and request bodies are not read before session verification or beyond the API's 100 KB cap. The API rate-limits before JWT verification: 120 req/min per token (or per IP if unauthenticated) and 1,200 req/min per IP overall. Node renewal is capped at 10 req/min per node/IP and 100 req/min per IP (evaluated first). IPv6 addresses are bucketed by `/64` | `app/lib/server/session.ts`, `app/app/api/guardian/[...path]/route.ts`, `api/src/common/throttle.ts` |
| SC-6 | Every container has an explicit memory limit (CIS Docker Benchmark 5.11) sized above normal working sets to contain faults | `docker-compose.yml`, [deployment.md](deployment.md#resource-minimums) |
| SC-8 | TLS 1.2–1.3 at Caddy for all external traffic with HSTS (`max-age=31536000; includeSubDomains`) and origin fingerprint headers (`Server`, `Via`, `X-Nextjs-*`) stripped; Caddy → Keycloak re-encrypted and verified against the stack CA (BCFKS keystore); PostgreSQL enforces `hostssl` and rejects plaintext, with `verify-full` on clients. Internal cleartext HTTP hops are tracked in gap 1 | `caddy/Caddyfile`, `pg_hba.conf`, `docker-compose.yml` |
| SC-13 | Keycloak uses BC-FIPS in strict mode. API and Console use OpenSSL FIPS Provider 3.1.2 (CMVP #4985) when built on the opt-in FIPS Node base. Credentials use PBKDF2. Edge and database TLS run outside a validated module (gap 15) | [fips.md](fips.md) |
| SC-12 / SC-17 | Managed PKI runs `conflux cert` in FIPS 140-3 mode (Go Cryptographic Module), defaulting to ML-DSA from root to leaf. CA private keys are PBES2-encrypted under a sealed passphrase and written only to the API's `tmpfs` for the duration of a single command. Server/client keys generated by Guardian are returned once in a FIPS-profile PKCS#12 file and never persisted. Revocations are final; CRLs republish daily and immediately upon revocation at Caddy's unauthenticated `/ca/` distribution point. OCSP and validated ML-DSA status are tracked in gap 18 | [certificates.md](certificates.md), `api/src/pki/` |
| SC-23 | `httpOnly` cookies, PKCE S256, refresh-token rotation (`revokeRefreshToken`, `refreshTokenMaxReuse: 0`), framing disabled (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), and static login error text (no reflected query strings) | realm JSON, BFF, `app/next.config.ts` |
| SC-28 | Host-provided volume encryption plus application-layer AES-256-GCM column sealing (with a key PostgreSQL never sees) for realm root seeds, node/admin identity seeds, renewal secrets, collector secrets, node compartments, telemetry secrets, Guardian's upstream renewal token, CA key passphrases, and evidence signing keys. Each sealed value binds its table, column, and row ID as GCM AAD to prevent ciphertext relocation. Every API and BFF response sets `Cache-Control: no-store` | [deployment.md](deployment.md), `api/src/crypto/seal.ts`, `api/src/main.ts`, `app/app/api/guardian/[...path]/route.ts` |

### Configuration management and integrity

| Control | Implementation |
|---|---|
| CM-6 | Stock PostgreSQL allows applying the Crunchy Data PostgreSQL STIG; host STIG hardening is the deployer's responsibility |
| CM-7 | `cap_drop: ALL`, `no-new-privileges`, `read_only` root filesystems on API and BFF, non-root users, and minimal runtime layers |
| CM-8 / CM-8(4) | Full inventory of commissioned nodes per realm (AnchorID, overlay IP, credential status, and `owner_subject`). Ownership defaults to the commissioning operator and can be reassigned by managers (logged in `control_events`). `guardian-user` accounts can read and download manifests only for nodes they own. CycloneDX 1.6 CBOM available per realm and globally (`GET /inventory/cbom`) |
| CM-14 | Base images pinned by digest (Keycloak, PostgreSQL, OTel Collector, Prometheus, Caddy, Debian); stock Node uses `node:26-trixie-slim` for security patches, while the FIPS Node base builds OpenSSL and Node tarballs verified by SHA-256. BC-FIPS JARs are verified against hardcoded SHA-256 digests in `keycloak/Dockerfile`. `conflux` binaries (`anchord`, `anchorctl`) are verified against GitHub release digests and `SHA256SUMS`; `anchorctl` is verified as the lockdown build, and `anchord` is verified at boot against Guardian's pinned genesis key |
| SI-2 | Upstream CVE tracking, offline image/package bundles, and per-image SBOMs |

## Known gaps

Each gap below is mirrored in the API control catalogue (`api/src/audit/catalogue/gaps.ts`, see [audit.md](audit.md#the-control-catalogue)) and mapped to the affected framework requirements. A unit test verifies that the headings and statuses here match the catalogue.

### 1. Internal hops behind caddy use plaintext HTTP

TLS terminates at Caddy. Traffic from Caddy to the Console, API, and OTel Collector — plus Console → API, API → Prometheus, and Prometheus → Collector (`:9090`, `:8889`) — uses plaintext HTTP on private Docker Compose networks. Only Caddy → Keycloak is re-encrypted. Full internal mTLS requires HTTPS server and client-certificate support in NestJS and Next.js, which is not implemented.

- **Contained by:** Private Docker bridge networks; only Caddy publishes a host port.
- **Against:** Strict SC-8 interpretations requiring encryption on every internal hop.
- **To close:** Enable mTLS between services or insert a FIPS-capable service mesh/sidecar proxy.

### 2. OS-layer FIPS validation is not claimed

Application-layer cryptography uses validated modules where noted, but host kernel FIPS validation depends on the operator's OS procurement (for example, RHEL or Ubuntu Pro vs Rocky Linux Modules-in-Process). See [fips.md](fips.md#host-kernel-fips-note).

### 3. Encryption at rest is asserted, not enforced

Guardian cannot verify from inside its containers that host Docker volumes reside on encrypted storage. Host volume encryption is a deployment prerequisite (see [deployment.md](deployment.md#2-encrypted-volumes-sc-28)).

### 4. Revocation checking may fail closed in an air-gapped site

`configure-x509.sh` enables CRL, CRLDP, and OCSP verification. In an air-gapped environment these external responders are unreachable, and silently bypassing revocation checks is an audit finding. Operators must stage a local CRL.

### 5. Audit log forwarding is not implemented

Audit logs write to a dedicated volume with `0600` permissions. Shipping logs off-host to a SIEM for tamper-evident retention is the operator's responsibility.

### 6. The renewal endpoint, CA distribution point and collector are reachable from the network

Managed nodes must be able to reach Guardian over the network for credential renewal and telemetry export, because an expired node cannot join the overlay to renew in-band.

- **Contained by:** Caddy publishes a single port (443) and exposes only:
  - `POST /nodes/<id>/credential`: `@Public()` to JWT auth, authenticated in constant time against a sealed per-node secret, rate-limited per node and per IP, returning uniform `403` on refusal.
  - Four read-only endpoints under `/ca/` (CA certificates and CRLs per RFC 5280), served from PostgreSQL and rate-limited to 60 req/min per IP ([certificates.md](certificates.md#the-distribution-point)).
  - OTLP/gRPC to the Collector behind per-node credentials. Prometheus is not attached to Caddy's network, and the Collector's flow-ingestion calls to the API stay on the internal network with a shared bearer (`secrets/inventory_token`).
  - `/mcp` forwarded to the `mcp` service (`mcp:3002`), which enforces Keycloak `client_credentials` authentication and per-service-account RBAC/realm limits before calling the API internally ([mcp.md](mcp.md)).
  - All Console/operator API routes are accessible only through the BFF with a validated Keycloak session.
- **Against:** Strict SC-7 readings that prohibit exposing any control-plane endpoint to untrusted networks.
- **To close:** Restrict Caddy ingress with a source IP allow-list where fleet addresses are static.

### 7. anchord signs outside the validated provider — accepted

`anchord` is a Go binary that signs realm and node credentials using ML-DSA from the Go standard library (`crypto/mldsa`). It does not link Node's OpenSSL FIPS provider, and Go's ML-DSA implementation is not currently claimed as a validated module.

Because these signatures directly authorise overlay membership at every handshake, transport-layer TLS validation does not substitute for them.

- **Accepted, not open:** Re-implementing ML-DSA or routing it through bespoke wrappers would introduce greater cryptographic risk than using the reviewed upstream Go standard library implementation.
- **Contained by:** FIPS 204 algorithm; unmodified upstream Go stdlib; key material sealed at rest with AES-256-GCM through the validated OpenSSL provider; signing daemon spawned with `-allow-observability=false` over a `0600` Unix socket guarded by a per-spawn bearer token. Admin-node daemons add `-allow-credentials=false` so they cannot mint credentials and hold only their own identity key.
- **Evidence:** Active `conflux` release digests and genesis pin (`GET /conflux`), build-time verification in `api/Dockerfile` (`api/src/conflux/conflux.release.ts`) that `anchorctl` is the lockdown build, boot-time genesis verification (`api/src/conflux/conflux.pin.ts`), and column sealing (`api/src/crypto/seal.ts`).

> **Note for accreditation:** Raise this exception with your accreditor early; it is architectural and cannot be resolved through configuration.

### 8. Collector credentials are stored unhashed — by design

The OTel Collector authenticates nodes against a token file generated by Guardian (one entry per node) containing plaintext tokens.

Standard `htpasswd`-style authenticators support bcrypt, md5crypt, or SHA-1 — none of which are FIPS-approved password-storage functions. Because each collector credential is 256 bits of CSPRNG output rather than a human-chosen password, hashing with non-approved algorithms would add a FIPS exception without defending against dictionary attacks.

- **Contained by:** File mode `0600` on a volume mounted only into the API and Collector containers; the same secret already resides in plaintext on the node (`conflux.json`); revoking a node removes its line immediately and the Collector reloads the file.
- **Status:** Recorded as a design position; see [observability.md](observability.md#per-node-credentials-and-why-they-are-not-hashed).

### 9. A revoked node keeps overlay access until its credential expires

Revoking a node stops Guardian from renewing its credential. No revocation list is pushed to the overlay, so an active node continues operating until its credential expires (default and maximum 90 days). Collector telemetry access is revoked immediately.

- **Contained by:** Shorter credential lifetimes via `GUARDIAN_NODE_CREDENTIAL_DAYS` (trading shorter revocation latency for higher renewal frequency).
- **Mitigated by blocking:** Issuing a block excludes a member from its realm within minutes via peers that have met it (the admin node connects to running members when reading status). Blocking requires `CAPABILITY_BLOCK`, held only by Guardian's admin node for 10 minutes per operator action (or a short-lived CLI control manifest when console control is disabled; see [overlay.md](overlay.md#realm-control)). Fleet nodes carry only their commissioned runtime mode bits (`CAPABILITY_PROTECT`, `CAPABILITY_DISCOVERY`, `CAPABILITY_DATA_NODE`), plus `CAPABILITY_DEFENSE` when commissioned with `defense: true` (following `anchor`'s design, where `CAPABILITY_DEFENSE` enables `conflux host-defense` telemetry and the 5 active-defense RPC pairs (10 RPCs: Publish/Delete for canary, tarpit, mirage, freeze-egress, and redirect); DNS canary `PublishDNS`/`DeleteDNS` require both `CAPABILITY_POLICY` and `CAPABILITY_DEFENSE`), never cross-node realm control capabilities (`TELEMETRY`, `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, `ALL`). Blocking covers the expiry window while non-renewal makes revocation permanent.
- **Remaining limitation:** `anchor` requires proof that a member has met the target node before accepting a block, so an offline node that the admin node has not encountered since its last restart cannot be blocked until it comes online.

### Flow records are traffic metadata — by design, and role-scoped

By default, commissioned nodes run `conflux up --observe` and export flow metadata (unless disabled at commissioning via `nodes.flows`). For overlay traffic, the Collector retains peer identity, overlay addresses, transport, destination port, and byte/packet counts as Prometheus counters (90-day default retention), dropping source ports, flow IDs, and relay hops.

For non-overlay host traffic, Guardian stores handshake metadata in `inventory_flows` for the post-quantum inventory: destination host/IP and port, transport/protocol, process name and systemd unit, negotiated cryptographic parameters (key exchange, TLS version, cipher, SNI, TLS 1.2 leaf algorithms, SSH methods/banners), volume counters, and first/last seen timestamps, pruned 90 days after last sight (see [observability.md](observability.md#the-post-quantum-inventory)). The inventory keeps no client addresses/ports, UIDs, PIDs, flow IDs, or relay paths.

Guardian also keeps every observed flow record whole, overlay and host traffic alike, in the flow store (`flow_records`) for an AI agent to query: client address and port, process name and PID, user id and name, systemd unit, flow ID, overlay peer and relay path included, and the cipher suites a TLS client offered (its first 64; a longer list is cut), a fingerprint of the client. It is kept `GUARDIAN_RECORD_RETENTION_DAYS` from each record's end (14 days by default, at most 90). A finding copies the records it cites whole into `finding_evidence`, kept 90 days from citing whatever the store's retention (see [observability.md](observability.md#the-flow-store)). Beside it, for the same retention, anchor's probe summaries (who probed whom, the first 16 addresses and 32 ports reached and, for the host's own scans, the process and its PID, the user's id and name, and the unit) and its refusals (what it turned away, with the source address and what it was for) are kept in `probe_records` and `refusal_records` ([observability.md](observability.md#probe-summaries-and-refusals)).

- **Contained by:** No packet payloads; Prometheus `/flows` (via `@DenyUserOnly()`) and the PQC inventory (via `@RequirePermission('inventory:read')`) are excluded from `guardian-user` and restricted to `guardian-auditor`, `guardian-manager` (permitted realms), and `guardian-admin`; the flow store (`flow-records:read`) and findings (`findings:read` for human `guardian-user`, with `findings:write` exercised solely by their `owned-nodes` AI agent) scope `guardian-user` and their agent strictly to nodes they own via `nodeOwnerOf`, while service accounts hold `flow-records:read` only when granted it; per-node opt-out; Prometheus is internal-only; inventory ingestion requires an internal shared bearer token.
- **Leaves the deployment:** An AI agent linked to a hosted AI client (ChatGPT, claude.ai, or any other cloud model) sends the records it queries (flow records, probe summaries and refusals), client and source addresses, PIDs and user names among them, to that client's provider. An offline install's local model keeps them inside.
- **Review with accreditor:** Confirm whether 90-day metadata retention, the flow store's retention (`GUARDIAN_RECORD_RETENTION_DAYS`), 90-day cited evidence, linking an agent to a hosted AI client, and default-on flow collection fit local privacy and security policies; the two retentions and flow collection are configurable, the evidence's 90 days are fixed, and linking an agent is optional.

### 10. A schema change resets guardian's database — closed

Guardian applies additive, incremental Drizzle SQL migrations (`api/drizzle/`) automatically at API startup without resetting the database. Realms, nodes, renewal records, audit logs, signing keys, and secrets persist across schema upgrades. See [deployment.md](deployment.md#upgrades).

### 11. Renewal history grows without a retention policy

`node_renewals` logs every renewal attempt (node, timestamp, observed source IP, presented AnchorID, and refusal reason) so operators can distinguish healthy renewals from repeated refusals.

Because `conflux` retries refused renewals every minute, a revoked node left powered on adds roughly 1,440 rows per day. Refusals are recorded only for existing nodes and the route is rate-limited, bounding growth by fleet size, but Guardian does not automatically purge old rows.

- **Contained by:** Per-node/per-IP rate limits and fleet-size bounds.
- **Against:** AU-11 where an explicit retention/deletion policy is required.
- **To close:** Ship rows to a SIEM alongside Keycloak audit records and schedule archival deletion. Automatic deletion is intentionally omitted so unshipped audit rows are never silently lost.

### 12. Source addresses are as observed by caddy — closed

`node_renewals.source_addr` records the node's real edge IP rather than Caddy's container IP. The API sets `trust proxy = 1` (`main.ts`), and Caddy overwrites incoming `X-Forwarded-For` headers with the remote peer address. Behind a Cloudflare tunnel, Caddy reads `CF-Connecting-IP` strictly on the internal tunnel listener (port 8444), never on port 443. The renewal rate limiter uses the same observed address (bucketed by `/64` for IPv6).

### 13. Account management uses service accounts from a single API instance

Having the API manage Keycloak accounts and sync events introduces three architectural properties:

- **Audit tables are not append-only at the PostgreSQL privilege level.** Tables that only append in application logic (`account_events`, `service_account_events`, `keycloak_events`, `control_events`, `finding_events`, `data_op_records`, `pki_events`, `node_renewals`, `evidence_packs`, `evidence_downloads`, `access_reviews`, `access_review_items`, `audit_test_transitions`, `audit_members`, `audit_requests`, `audit_request_comments`, `signing_keys`) are owned by the API's database role. `pgaudit` records all writes and modifications for independent inspection.
- **Token revocation state lives in API memory** (rehydrated from `account_events` on startup), assuming a single API instance alongside the in-memory rate limiter.
- **Service-account token endpoints are reachable through Caddy's `/auth/*` route.** Protection relies on 256-bit client secrets mounted exclusively into the API container (`guardian-audit` holds read-only event access).

- **Contained by:** `pgaudit` logging on all tables, single-instance deployment model, and 256-bit secret isolation.
- **Against:** AU-9 and AC-2(4).
- **To close:** Separate database writer/owner roles with `REVOKE UPDATE, DELETE` on append-only tables; use a shared store for revocation state if scaling the API horizontally; block external token requests for `guardian-accounts`, `guardian-audit`, and `guardian-service-accounts` at Caddy.

### 14. Smartcard sign-in does not reach Keycloak behind caddy

Keycloak's X.509 authenticator reads client certificates from the TLS handshake, which terminates at Caddy. Passing client certificates through requires configuring Caddy to request optional client certs, forwarding them via a trusted header to Keycloak, and building Keycloak with the matching X.509 lookup provider. Client certificates cannot be required globally at Caddy because managed nodes share port 443 without smartcards.

- **Contained by:** Password + TOTP authentication (retained as fallback regardless).
- **Against:** IA-2(12) where PIV/CAC is mandatory.
- **To close:** Configure Caddy `client_auth` (`verify_if_given`) against the agency CA, forward the certificate header strictly to Keycloak, enable `--spi-x509cert-lookup-provider` in `kc.sh build`, enable and test the X.509 step in `configure-x509.sh` with a physical card, and add the AC-8 consent banner to `login-x509-info.ftl`.

### 15. Edge and database TLS run outside a validated module

Validated modules cover Keycloak (BC-FIPS) and Node when built with the opt-in FIPS base (OpenSSL FIPS provider). Caddy, the OTel Collector, and Prometheus use Go's TLS stack, and PostgreSQL uses the stock Debian image without a FIPS OpenSSL provider.

- **Contained by:** Modern TLS 1.2+ suites (AES-GCM, ECDHE) throughout, plus application-layer AES-256-GCM sealing of sensitive fields before they enter PostgreSQL.
- **Against:** Strict SC-13 and SC-8(1) requirements mandating validated modules on every TLS terminator.
- **To close:** Enable Go's FIPS 140-3 mode (`GODEBUG=fips140=on`) once upstream Caddy/Collector/Prometheus releases ship validated builds, and build PostgreSQL against the OpenSSL FIPS provider.

### 16. Keycloak's administration console is reachable at the edge

Because Caddy forwards `/auth/*`, Keycloak's `master` realm administration console and admin API are exposed on the same host as the Guardian Console.

- **Contained by:** The `master` realm enforces the AC-8 login banner and profile password/lockout policies; `bootstrap-admin` should be disabled once a break-glass admin exists ([identity.md](identity.md#break-glass)); all actions are logged in Keycloak admin events.
- **Against:** Strict AC-17 and SC-7 separation for privileged management interfaces.
- **To close:** Restrict `/auth/admin*` and `/auth/realms/master/*` in Caddy to an internal management CIDR.

### 17. The sealing key cannot be rotated in place

Sealed ciphertexts carry a key-version tag, but the API loads only one key (`SEAL_KEY_FILE`). Replacing the key without re-encrypting makes existing sealed rows unreadable.

- **Contained by:** 256-bit CSPRNG key generated into `secrets/` and mounted only into the API container; `setup.sh --force` preserves the previous key alongside the new one.
- **Against:** SC-12 where periodic key rotation is mandated.
- **To close:** Support loading a previous key alongside the active key, decrypting by version tag, and running a background re-seal migration.

### 18. Certificates: no OCSP, revocation lists over HTTPS, ML-DSA outside the validated module

Guardian's managed PKI wraps `conflux cert` ([certificates.md](certificates.md)) and shares its boundaries:

- **CRL-only revocation:** No OCSP responder is provided. Relying parties learn of revocations on their next CRL fetch (within `crlDays`, default 7 days); CRLs republish daily and immediately upon revocation.
- **HTTPS distribution point:** RFC 5280 recommends plain HTTP for CRLs, whereas Guardian serves them over Caddy's HTTPS port 443. Relying parties must trust the edge TLS certificate (including the stack CA under `GUARDIAN_TLS=internal`).
- **ML-DSA validation status:** `conflux cert` uses Go Cryptographic Module v1.26.0 (in CMVP review) for ML-DSA; the validated v1.0.0 module (CMVP #5247) covers classical algorithms only. This parallels gap 7 for `anchord`.
- **Probe reachability:** TLS endpoint probes run from the API container and can reach addresses routable from the stack's networks. Probes perform a handshake only (no application data sent), require manager/admin privileges, and are logged.

- **Against:** SC-17 where OCSP or CMVP-validated ML-DSA is required.
- **To close:** Add an OCSP responder in `conflux`, await CMVP certification of Go's ML-DSA module, and optionally expose an HTTP CRL mirror.

### 19. Keycloak sign-in records are retained past Keycloak's expiry, but not for the master realm

Guardian polls the `guardian` realm's login and admin events every 5 minutes into `keycloak_events` ([identity.md](identity.md#keycloaks-own-records)) so auditors can inspect periods longer than Keycloak's 90-day retention window.

- **Personal data retention:** Login events contain usernames (including mistyped usernames on failed attempts) and client IP addresses. Guardian does not automatically purge `keycloak_events`.
- **`master` realm excluded:** Sign-ins by `bootstrap-admin` and Keycloak master administrators stay in Keycloak's 90-day store and `pgaudit`, not in `keycloak_events`.
- **Polling gap risk:** If Guardian is offline longer than Keycloak's retention window (or if the database is manually wiped after Keycloak expires older events), events expired before the next poll cannot be recovered.

- **Contained by:** Auditor/admin-only read access, dedicated read-only `guardian-audit` service account, and optional pre-reset export procedures ([deployment.md](deployment.md#upgrades)).
- **Against:** AU-11 (explicit retention period), AU-2 (`master` realm coverage), and data-minimisation obligations.
- **To close:** Add a configurable retention purge (recording deletion events) and a separate read-only collector for the `master` realm.

### 20. Evidence packs are signed by keys guardian itself holds

Evidence pack manifests are signed with keys generated on first boot and sealed in Guardian's database ([audit.md](audit.md#evidence-packs)). Signatures prove a pack has not been altered since Guardian generated it, not that Guardian's own administrators could not alter records beforehand.

- **Key custody:** Anyone with access to both `SEAL_KEY_FILE` and PostgreSQL can generate valid signatures. Signatures protect integrity in transit and at rest with auditors, not against compromised stack administrators.
- **ML-DSA-87 validation:** ML-DSA-87 uses OpenSSL's default provider on the stock Node base; the FIPS Node base omits ML-DSA and signs with ECDSA P-384 only.
- **Personal data:** Packs contain user lists, roles, and login IP addresses and must be handled as sensitive audit evidence.

- **Contained by:** Auditor/admin-only pack generation, audit logging of every build, and out-of-band fingerprint verification through authenticated API endpoints.
- **Against:** AU-9 and SC-12 where external or HSM-backed signing custody is required.
- **To close:** Delegate manifest signing to an HSM or external signing service.

### 21. The readiness report is unsigned

Discover's readiness report is rendered in the browser for printing or PDF export and is not cryptographically signed. Its report ID maps to a row in `evidence_downloads` (recording who generated it, when, and for which period/realm), but the rendered document itself is not hashed or signed.

- **Contained by:** Access restricted to `guardian-auditor`, `guardian-manager` (permitted realms), and `guardian-admin`; every generation logged by report ID; underlying data (CBOM, TLS probes, certificate inventory) is available in signed form inside evidence packs.
- **Against:** CA-7 where monitoring reports delivered to stakeholders must be tamper-evident.
- **To close:** Export the readiness report payload as a signed evidence item inside evidence packs.

## Evidence to collect

Running `pnpm run test:e2e` inside `api/` executes live integration tests against real PostgreSQL, Keycloak (strict FIPS), and `anchord` containers — verifying deny-by-default auth, RBAC enforcement, audience binding, signature tampering rejection, realm minting, node commissioning, manifest issuance, renewal, and revocation over HTTP. Save the test output as part of an accreditation package.

Additional verification evidence typically requested by assessors:

1. `docker compose exec api node -e "console.log(require('crypto').getFips())"` → `1` on the opt-in FIPS base (`0` on stock Node)
2. `/opt/openssl/bin/openssl list -providers` inside Node containers on the FIPS base → confirms the FIPS provider is loaded
3. Keycloak startup logs showing strict FIPS mode
4. `SHOW ssl;` in PostgreSQL → `on`, plus a rejected plaintext connection attempt
5. Keycloak realm export showing active password policy and session timeouts
6. Sample `pgaudit` log entries for privileged actions
7. Per-image SBOMs matched to deployed image digests
8. Clean startup on a FIPS-mode host (see [fips.md](fips.md#containers-do-not-inherit-host-crypto))
