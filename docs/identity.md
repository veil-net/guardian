# Identity

Guardian supports two identity modes from a single codebase, switched through **Keycloak realm** configuration rather than application code changes.

> **Terminology: Keycloak realm vs overlay realm**
>
> Both subsystems use the word "realm" for unrelated concepts:
>
> | Term | Meaning |
> |---|---|
> | **Keycloak realm** | `guardian` inside Keycloak — manages human operator authentication, SSO brokering, and RBAC roles (this document). |
> | **Overlay realm** | A cryptographic root key and its signed delegation tree — isolates groups of network nodes ([overlay.md](overlay.md)). |

## Core design

The NestJS API validates JWTs against Keycloak's JWKS endpoint and inspects claims. Whether Keycloak authenticates users locally or brokers to an upstream agency IdP is transparent to the API:

```
                    ┌─ brokered ───→ agency IdP (Entra Gov / ADFS / Keycloak)
browser → app → api → keycloak ─┤
  (BFF)   (RS)                  └─ standalone ─→ local user store (+ x509 CAC/PIV)
```

Supporting both modes requires only two realm templates and a configuration variable (`GUARDIAN_MODE`).

## Brokered mode

Recommended for government and enterprise deployments with an existing identity provider. The agency IdP remains authoritative for user lifecycle and MFA; Keycloak brokers logins and issues Guardian-scoped tokens, so Guardian never stores user passwords.

Set `GUARDIAN_MODE=brokered` in `secrets/.env` along with the agency IdP settings (`setup.sh` validates that none are missing before rendering the realm):

```env
AGENCY_IDP_DISPLAY_NAME=Agency Single Sign-On
AGENCY_IDP_CLIENT_ID=...
AGENCY_IDP_CLIENT_SECRET=...
AGENCY_IDP_AUTH_URL=https://idp.agency.gov/.../authorize
AGENCY_IDP_TOKEN_URL=https://idp.agency.gov/.../token
AGENCY_IDP_JWKS_URL=https://idp.agency.gov/.../keys
AGENCY_IDP_ISSUER=https://idp.agency.gov/...
AGENCY_GROUP_ADMIN=GUARDIAN-ADMINS
AGENCY_GROUP_MANAGER=GUARDIAN-MANAGERS
AGENCY_GROUP_USER=GUARDIAN-USERS
AGENCY_GROUP_AUDITOR=GUARDIAN-AUDITORS
```

Key security settings in `keycloak/realms/brokered.json`:

- **`validateSignature: true`** and **`useJwksUrl: true`**: ensures brokered assertions are cryptographically verified.
- **`syncMode: FORCE`**: syncs upstream group and attribute changes on every login so revocations at the agency IdP take effect immediately instead of persisting from initial import.

### Mapping agency groups to Guardian roles

The agency IdP asserts identity and group membership; Keycloak maps those groups to `guardian-admin`, `guardian-manager`, `guardian-auditor`, and `guardian-user` via `identityProviderMappers`.

Assign each user to a single group (or both `GUARDIAN-MANAGERS` and `GUARDIAN-AUDITORS` only when someone explicitly holds both duties). Composite roles in Keycloak supply inherited tiers automatically (`GUARDIAN-ADMINS` includes manager and auditor; `GUARDIAN-MANAGERS` includes user). Keeping authorisation mapping inside Guardian decouples application permission changes from upstream directory updates.

## Standalone mode

Keycloak holds the local user directory and enforces MFA directly. Use this mode (`GUARDIAN_MODE=standalone`, the default) when no upstream IdP exists or for air-gapped sites.

MFA is enforced by setting `CONFIGURE_TOTP` as a default required action so newly created accounts must enrol a TOTP authenticator on first sign-in. In brokered mode the upstream IdP handles MFA for federated users, while the local break-glass account is assigned `CONFIGURE_TOTP` explicitly (see [Break-glass](#break-glass)).

> **Keycloak realm template notes:** Every entry in `requiredActions` must include an explicit `providerId` (Keycloak does not fall back to `alias` and returns HTTP 500 during authentication if omitted). For profiles with password expiry disabled (`KC_PASSWORD_MAX_AGE_DAYS=0`), `setup.sh` omits `forceExpiredPasswordChange` from `passwordPolicy` because Keycloak treats `forceExpiredPasswordChange(0)` as immediately expired.

### Seeded test operators

For local development and testing, `./setup.sh --seed-test-users` (standalone mode only) seeds one local account per role tier without required actions (`CONFIGURE_TOTP` skipped):

```bash
./setup.sh --seed-test-users
```

| Account | Role | Access |
|---|---|---|
| `test-admin` | `guardian-admin` | Full access, including Stack & compliance and Settings |
| `test-manager` | `guardian-manager` | Fleet operations, Discover, Manage for the realms they operate, and Audit to read; no Stack & compliance or Settings |
| `test-auditor` | `guardian-auditor` | Read-only Audit, Discover, Defence, Data, Manage, and Network (Policies and Temporary access) views; no Stack & compliance or Settings |
| `test-user` | `guardian-user` | Read-only status, telemetry, blocks, and manifest download for owned nodes, and an AI agent bounded to them |

Generated passwords are written to `./secrets/test-users.env` (`0400`, gitignored) and reused across subsequent `--seed-test-users` runs unless `--force` is passed.

**Do not use `--seed-test-users` in production or accredited deployments.** Seeded accounts bypass TOTP enforcement and are rejected in brokered mode. Because Keycloak imports a realm only on first boot, `--seed-test-users` has no effect on an already-initialised stack. To delete seeded users later:

```bash
KC_CLI_PASSWORD="$(cat secrets/keycloak_bootstrap_password)" \
KC_CLI_TRUSTSTORE_PASSWORD="$(cat secrets/keycloak_truststore_password)" \
docker compose exec -T -e KC_CLI_PASSWORD -e KC_CLI_TRUSTSTORE_PASSWORD keycloak bash -s <<'EOF'
kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
trap 'rm -f /tmp/kcadm.config' EXIT
kc config truststore /opt/keycloak/tls/truststore.p12
kc config credentials --server https://localhost:8443/auth --realm master --user bootstrap-admin
for u in test-admin test-manager test-auditor test-user; do
  id="$(kc get users -r guardian -q "username=$u" --fields id --format csv --noquotes)"
  [ -z "$id" ] || kc delete "users/$id" -r guardian
done
EOF
```

## Accounts in the console

In standalone mode, admins manage operator accounts from **Manage › People**. Auditors have read-only access to the directory and change history for access reviews. A manager, of every realm or of some, reads and runs only the users who own a node in a realm they operate (`GET /accounts` answers them those alone; anyone else is `404`): they enable, disable, unlock, reset, sign out or delete them, never give a role or a realm scope, and make a user only together with the node they will own (`POST /realms/:realmId/nodes/:id/owner-account`, a node they have just commissioned or one already in the realm). Every manager may still list enabled owners (`GET /accounts/owners`, kept to those users and themselves) to hand a node over, to a user they answer for or back to themselves. A manager never hands away, makes a new owner for, or deletes the last node keeping a user among their people while that user runs no node anywhere else (`409`): they revoke the node and then delete the account (for a permanent delete of a revoked node, delete the account first), or an admin hands it on. `guardian-user` cannot access People.

Create the initial admin account during setup (`./setup.sh --first-admin <name>`, writing a one-time temporary password to `./secrets/first-admin.env`), then manage subsequent users in the Console.

| Action | Behaviour |
|---|---|
| **Create** | Sets username, name, optional email, and role. Displays a one-time temporary password (never stored or logged) and enforces `UPDATE_PASSWORD` + `CONFIGURE_TOTP` on first sign-in. |
| **Change role** | Replaces the account's Guardian role. Existing tokens issued before the change are immediately rejected on the next API request so the Console refreshes with the updated role. |
| **Disable / enable** | Disabling terminates all active Keycloak sessions and blocks sign-in until re-enabled. Displays `disabledAt` and `disabledBy` for actions performed through Guardian. |
| **Reset password** | Generates a new one-time temporary password, terminates active sessions, and forces password change on next sign-in. |
| **Delete** | Requires typing the username to confirm. Historical audit entries are retained under the deleted username. |
| **Unlock** | Clears Keycloak brute-force lockout counters. Logged in `account_events`; available in both standalone and brokered modes. |

**Connect your AI.** After the password and two-factor steps Keycloak asks for at a first sign-in, the console opens one more full-screen step, `/welcome`, for an admin, a manager or a user (never an auditor): which AI they use, and its one-time setup, or **Skip for now**. The answer is kept with the account (`PUT /auth/me/onboarding`, `connected` or `skipped`, in `account_onboarding`), and `GET /auth/me` says whether it is still `due`, so the step never comes back on any browser once answered. Someone who already has an agent counts as connected. Choosing an AI there makes the agent's account and turns on its hunt (an admin's or a manager's over the realms they may read, a user's over their own nodes alone), with its secret shown once. The Agent page keeps the same steps for later.

Each account row displays its last sign-in timestamp and brute-force lockout status derived from synced Keycloak events (see [Keycloak's own records](#keycloaks-own-records)). Lockout status is queried from Keycloak only for accounts whose most recent failed sign-in occurred after their last successful sign-in.

### Safeguards

- **No self-modification:** Admins cannot modify, demote, disable, or delete their own account.
- **Last-admin protection:** Demoting, disabling, or deleting the last enabled admin is rejected; account mutations are serialised to prevent concurrent mutual demotion.
- **Active-node ownership check:** Accounts owning active nodes cannot be deleted until a manager reassigns those nodes (`Nodes › Owner`, logged in `control_events`). Revoked nodes retain historical owner metadata and do not block deletion.
- **Protected accounts:** Accounts holding non-Guardian realm roles, client roles (such as `realm-admin`), or Keycloak groups are flagged as protected and cannot be altered through Guardian. Keep Keycloak administrative accounts in the `master` realm rather than `guardian`.
- **Brokered mode restrictions:** Creating, re-roling, and deleting accounts are disabled because the upstream IdP is authoritative. Disabling a federated user locally remains permitted as an emergency lock; local break-glass accounts are managed in Keycloak.

### Implementation and audit ordering

The API calls Keycloak using the `guardian-accounts` confidential service-account client (`./secrets/keycloak_accounts_client_secret`). Its service account holds exactly four `realm-management` roles (`view-users`, `query-users`, `manage-users`, `view-clients` — `view-clients` is needed to detect protected client-role mappings) and a single default client scope (`kc-admin-api`). `./setup.sh` reconciles these permissions on every run while `bootstrap-admin` is enabled, or prints manual instructions if `bootstrap-admin` is disabled.

Every mutation writes a `pending` row to `account_events` (actor, target, before/after role, source IP) *before* calling Keycloak; if the database write fails, the request aborts (`503`) without touching Keycloak. Once Keycloak responds, the row is updated to `done` or `failed`. Access-removing operations (disable, password reset, sign-out, delete) revoke existing tokens immediately before calling Keycloak; role changes revoke tokens after Keycloak confirms so the client's refresh fetches the new role. Token revocation state is held in API memory (assuming a single API instance) and rehydrated from `account_events` on startup.

## Keycloak's own records

Keycloak records login events and admin API events for the profile's `eventsExpiration` period (default 90 days). Guardian syncs events from the `guardian` realm into its own `keycloak_events` table so auditors can query longer periods:

| Route | Role |
|---|---|
| `GET /audit/sign-ins`, `GET /audit/sign-ins.csv` (`?type=LOGIN_ERROR`, `?user=<sub>`) | auditor / admin; a manager, their own and those of the users who own a node in a realm they operate |
| `GET /audit/keycloak-changes`, `GET /audit/keycloak-changes.csv` | auditor / admin / manager |
| `GET /audit/keycloak` (sync watermark and last-poll status) | auditor / admin / manager |

A manager's sign-ins list is narrowed for Manage's Activity and a person's record. It is not a boundary: a manager reads the Audit product whole, as an auditor does, and its evidence packs (`/audit/evidence/sign-ins`) carry everyone's sign-ins.

Pagination and CSV exports follow the standard snapshot contract ([architecture.md](architecture.md#records-any-period-a-page-at-a-time)). `CLIENT_LOGIN` events are stored but excluded from default sign-in listings unless `?type=CLIENT_LOGIN` is passed. Admin event payloads omit Keycloak's raw `representation` blob to avoid storing sensitive field values.

Syncing uses the dedicated `guardian-audit` service-account client (`./secrets/keycloak_audit_client_secret`), which holds only `view-events` and the `kc-admin-api` scope. The API polls every 5 minutes (and on demand if the last poll is older than 30 seconds) with a 5-minute overlap window deduplicated by Keycloak event ID. Routes return `503` until an initial sync succeeds, and serve cached PostgreSQL records if Keycloak is temporarily unreachable.

The `master` realm (used by `bootstrap-admin` and Keycloak master administrators) is not synced into `keycloak_events`; its records remain in Keycloak and `pgaudit` (see [compliance.md](compliance.md#19-keycloak-sign-in-records-are-retained-past-keycloaks-expiry-but-not-for-the-master-realm)).

## Roles

Guardian defines four human roles in a two-branch Keycloak composite hierarchy, plus two standalone roles outside the hierarchy. Roles are emitted in the JWT `guardian_roles` claim and enforced by `RolesGuard` together with `RealmAccessService`:

```
                    guardian-admin
                   /              \
      guardian-manager          guardian-auditor
             |
       guardian-user
```

| Role | Hierarchy & Scope |
|---|---|
| `guardian-admin` | Composite of `guardian-manager` and `guardian-auditor` (and transitively `guardian-user`). Full access across all overlay realms, nodes, People, Service accounts, PKI, Audit, **Stack & compliance** (`/deployment`), and **Settings** (`/settings`). |
| `guardian-manager` | Composite of `guardian-user` (does **not** include `guardian-auditor`). Supports per-manager realm scoping in PostgreSQL (`account_realm_scopes` + `realm_members`):<br>• **All realms** (`realm_scope = 'all'`, default): manages nodes, Discover inventory and node ownership across all realms.<br>• **Allocated sub-realms** (`realm_scope = 'specific'`): restricted strictly to active assigned sub-realms (`depth > 0`) as `viewer` or `operator` (fail-closed: zero allocations means zero realms). Unassigned realms return `404`.<br>Either way a manager acts as an admin of the realms they operate, but for the realms themselves (no minting, renaming, archiving, allocating or making managers, admins or auditors): **Manage** for the users who own a node there, the service accounts within their realms and privileges, and the authorities, certificates and TLS endpoints they made themselves; **Activity** for what they did and what befell what they run; the **Audit** product to read whole, as an auditor does. Stack & compliance and Settings stay an admin's, and `GET /guardian` answers them the operational summary alone. Provisioned via `POST /realms/:realmId/members/provision` or the sub-realm **Members** panel with `UPDATE_PASSWORD` and `CONFIGURE_TOTP` required on first sign-in. |
| `guardian-auditor` | Standalone branch under `guardian-admin` (does not include `guardian-user`). Read-only access to **Audit**, **Discovery**, **Defence**, **Data**, **Manage** (People, Service accounts, Certificates, Authorities, Activity), and **Network** (Policies and Temporary access). No write operations; Stack & compliance and Settings are hidden and blocked. |
| `guardian-user` | Strictly scoped to nodes where `nodes.owner_subject = user.subject`. Read-only access to status, telemetry, metrics, in-band checks, and blocks for owned nodes, plus manifest download (`GET /realms/:id/nodes/:nodeId/manifest`) for owned active nodes, and the flow records those nodes made and the findings about them. Their own AI agent, if they make one, is a service account bounded to those nodes (`realmScope` `owned-nodes`) that hunts their traffic and reports findings on them, adding only to those their own agent reported (`findings.reported_for`, so an agent made again keeps them, and a report of the same key from any other agent opens a finding of its own); no inventory. Unowned nodes and realms return `404`. |
| `guardian-external-auditor` | **Outside the hierarchy.** Assigned only in Keycloak (or via IdP mapper in brokered mode). Grants access solely to `/auth/me` and audit workspaces to which an admin explicitly admits the user ([audit.md](audit.md#the-auditor-workspace)), locked to each audit's date range and frameworks. |
| `guardian-service-account` | **Outside the hierarchy.** Machine-only role assigned to `guardian-sa-*` OAuth2 `client_credentials` clients created via the API (`guardian-service-accounts` client, prefix-fenced to `guardian-sa-*`). Issues 300-second tokens with explicit resource scopes, realm scope (`all`, `specific`, `own-created`, or `owned-nodes` for a person's own agent, bounded to that person's nodes), and mandatory expiry; the sole principal accepted by `/mcp` ([mcp.md](mcp.md)). |

Keycloak expands composite roles when issuing tokens; the API does not re-expand them. Assign one role per user (or both `guardian-manager` and `guardian-auditor` only when explicitly required).

### Where they bite

| Action | `admin` | `manager` (all) | `manager` (specific) | `auditor` | `user` |
|---|---|---|---|---|---|
| Read deployment status, health, `conflux` | ✓ | redacted | redacted | ✓ | redacted |
| Read overlay realms, nodes, telemetry | all | all | allocated sub-realms | read-only (audit/discover) | owned nodes only |
| Read renewal history & control events | all | all | allocated sub-realms | all | |
| Commission or revoke nodes; assign owner | all | all | allocated sub-realms | | |
| **Download node manifest** | all | all | allocated sub-realms | | **owned active nodes** |
| Mint, rename, or archive an overlay realm | ✓ | | | | |
| Block/unblock nodes; view or move compartments | ✓ | | | | |
| Set advertised subnets; issue CLI control credentials | ✓ | all | allocated sub-realms | | |
| Read flow records & PQC inventory | all | all | allocated sub-realms | all | owned nodes' flow records only |
| Read People directory (`GET /accounts`) | ✓ | users owning a node in their realms | users owning a node in their realms | ✓ | |
| Run those users; make a user with a node | ✓ | ✓ | operated sub-realms | | |
| Read and run service accounts | ✓ | within what they hold | within their privileges and operated sub-realms | read | |
| Read account/PKI/control logs (Activity) | ✓ | their own reach | their own reach | ✓ | |
| Read Keycloak's records and the Audit product | ✓ | read | read | ✓ | |
| Read certificates, authorities, TLS endpoints | ✓ | those they made | those they made | ✓ | |
| Make authorities; issue, renew, revoke; publish CRLs; watch/probe endpoints | ✓ | their own | their own | | |
| Give a role or realm scope; Stack & compliance, Settings | ✓ | | | | |

Notes on key boundaries:

- **Overlay realm mutations require `guardian-admin`:** Minting an overlay sub-realm signs a delegation that cannot be immediately revoked (archiving only halts future renewals until expiry). All realm lifecycle mutations therefore stay admin-only.
- **Manifest downloads are restricted to owners and permitted managers:** Manifests contain raw node identity seeds and renewal secrets. `guardian-user` can download manifests only for active nodes they own and receives `404` for everything else.

## Node authentication

Managed nodes do not authenticate as Keycloak users. The API marks five non-user surfaces `@Public()` to bypass `JwtAuthGuard`:

1. `POST /nodes/:id/credential` (node renewal): authenticated in constant time against a per-node sealed secret (`<nodeId>.<secret>`), matching both `:id` and the body's `anchorId` ([contracts/guardian-node.md](contracts/guardian-node.md)).
2. Health probes.
3. Public CA/CRL files under `/ca/` (read-only).
4. Internal OTLP inventory ingestion (`/otlp/v1/logs`, not routed by Caddy, authenticated by `secrets/inventory_token`).
5. Inbound IdP connector endpoints (`api/src/idp/idp-inbound.controller.ts`: SCIM, webhook, and workload identity routes, not routed by Caddy and refused with `503` when `GUARDIAN_IDP_CONNECTORS=off`).

`@Public()` bypasses human JWT verification only; node renewal is kept in its own controller (`conflux-node.machine.controller.ts`) to maintain clear separation from operator routes.

## Clients

| Client | Type | Flows |
|---|---|---|
| `guardian-api` | Bearer-only | None (resource server only) |
| `guardian-app` | Confidential | Authorization code + PKCE (S256) |
| `guardian-accounts` | Confidential, service account | Client credentials only ([Accounts in the console](#accounts-in-the-console)) |
| `guardian-audit` | Confidential, service account | Client credentials only ([Keycloak's own records](#keycloaks-own-records)) |
| `guardian-service-accounts` | Confidential, service account | Client credentials only, prefix-fenced to `guardian-sa-*` ([mcp.md](mcp.md)) |
| `admin-cli` | Built-in public (disabled) | Disabled (`enabled: false`, `directAccessGrantsEnabled: false`) in realm `guardian`; kept enabled only in realm `master` for `kcadm` and bootstrap-admin replacement |

Implicit flows and direct access grants are disabled on all clients in realm `guardian` (including Keycloak's built-in `admin-cli`, reconciled by `setup.sh`). `guardian-app` carries an audience mapper targeting `guardian-api`. Service-account secrets (`secrets/keycloak_*_client_secret`) are mounted into the `api` container only.

### Console sessions

Access and refresh tokens remain server-side in the Next.js BFF; browsers receive only an opaque session ID in an `httpOnly` cookie with no fixed lifetime. Sessions terminate when the refresh token hits the profile maximum lifespan, when Keycloak rejects a refresh (account disabled, reset, or deleted), or after the profile idle timeout. Because background polling would otherwise keep Keycloak sessions alive, the Console monitors keyboard, pointer, scroll, touch, and window-focus activity across tabs, shows a 60-second countdown warning dialog (WCAG 2.2.1), and signs out if idle. Temporary Keycloak outages show a banner without dropping the local session.

When `GUARDIAN_LOGIN_BANNER` is enabled by `setup.sh`, the Console login page previews the required steps (including AC-8 consent) before redirecting to Keycloak ([deployment.md](deployment.md#the-login-banner)).

## x509 / CAC / PIV smartcard authentication

Smartcard login is **not yet available behind Caddy** because client TLS terminates at Caddy and certificate forwarding to Keycloak is not wired up (see [compliance.md](compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy)).

When client-certificate forwarding is added, the Keycloak authentication flow can be configured with:

```bash
./keycloak/scripts/configure-x509.sh
# For US DoD CACs using SAN UPN instead of subject CN:
./keycloak/scripts/configure-x509.sh --identity-source upn
```

The script copies the built-in `browser` flow via `kcadm` so password login remains available as a fallback. Deployers must still supply agency-specific items: importing the smartcard issuing CA chain into Keycloak's truststore, forwarding client certificates from Caddy, and ensuring CRL/OCSP reachability (or staging local CRLs in air-gapped sites). Test with a physical card before disabling password fallback.

## Break-glass

Both standalone and brokered deployments maintain a local Keycloak administrator in the `master` realm (for `/auth/admin` only, never the Guardian Console). Brokered deployments should also keep one local `guardian-admin` account in the `guardian` realm for agency IdP outages.

Requirements for break-glass accounts:

- Password hashed with PBKDF2-HMAC-SHA512 at 210,000 iterations per realm policy.
- TOTP (`HMAC-SHA-256`) enrolled on first sign-in (`setup.sh` sets `CONFIGURE_TOTP` as a default required action in `master` and standalone `guardian`; in brokered `guardian`, assign **Configure OTP** and **Update Password** explicitly when creating the break-glass user).
- Rotate passwords on the profile schedule (the `master` realm omits automatic password expiry so `setup.sh` can authenticate non-interactively, so rotate `master` admin passwords manually).
- Monitor usage via dedicated alerts and store credentials under split-knowledge or sealed-envelope procedures.

### Replacing `bootstrap-admin`

`bootstrap-admin` (created by `setup.sh` with its password in `secrets/keycloak_bootstrap_password`) is a temporary setup account with no MFA. Immediately after first login as a `guardian-admin`:

1. Open **Stack & compliance** (`/deployment`) and click **Replace bootstrap-admin**.
2. Enter the `bootstrap-admin` password and provide credentials for the permanent break-glass administrator.
3. Guardian creates the break-glass admin in Keycloak's `master` realm (with `CONFIGURE_TOTP` required on first sign-in), disables `bootstrap-admin`, and records completion in PostgreSQL.

## Testing the outage path

Verify brokered break-glass access before accreditation by simulating an unreachable upstream IdP:

```bash
docker compose exec -u 0 keycloak bash -c 'echo "0.0.0.0 idp.agency.gov" >> /etc/hosts'
```

Confirm that the `guardian` realm break-glass account can still sign in to the Console with TOTP and the `master` break-glass account can still sign in to `/auth/admin`, then remove the `/etc/hosts` entry.
