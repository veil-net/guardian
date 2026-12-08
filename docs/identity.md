# Identity

Guardian supports two identity postures from one codebase. Which one is active
is a **Keycloak realm** configuration, not an application concern.

> ## Two words called "realm", and they are unrelated
>
> This deployment has both, and confusing them is the easiest mistake to make
> while reading about either.
>
> | | |
> |---|---|
> | **Keycloak realm** | `guardian`, in the identity provider. Where *people* sign in; where the four roles below live. This page. |
> | **overlay realm** | a root key and the credentials it signs. What separates one set of *nodes* from another. [overlay.md](overlay.md). |
>
> The convention across this documentation and the code is to write both out in
> full, always. "Realm" on its own means neither. Where they appear together —
> an operator holding a role in a Keycloak realm, commissioning a node into
> an overlay realm — the sentence says which each time, even when it reads
> heavily, because the reader who has to re-derive it is the reader who gets it
> wrong.

## The key property

**The API code is identical in both modes.** It validates JWTs against
Keycloak's JWKS endpoint and reads claims. Whether Keycloak brokers to an
upstream agency IdP or holds the user store itself is invisible to it.

```
                    ┌─ brokered ───→ agency IdP (Entra Gov / ADFS / Keycloak)
browser → app → api → keycloak ─┤
  (BFF)   (RS)                  └─ standalone ─→ local user store + x509 CAC/PIV
```

Supporting both therefore costs two realm exports and a documented switch — not
a branching codebase. This ordering matters: retrofitting brokering onto a
locally-authoritative design later is the painful direction, so brokering
capability is built in from the start even when deploying standalone.

## Brokered mode

The expected posture in defence and government. The agency's IdP is
authoritative; Keycloak brokers to it and issues Guardian-scoped tokens.
Guardian never holds a password.

`GUARDIAN_MODE=brokered` in `.env.example` (in `secrets/.env` once setup has
run), with these beside it, supplied by the agency — setup.sh refuses to run
with any of them missing:

```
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

`setup.sh` refuses to render a brokered realm with any of these missing rather
than emitting a realm with literal `${...}` placeholders in it — a defect no
test would catch until an assessor read the config.

Three settings in `brokered.json` are non-negotiable and worth understanding:

- **`validateSignature: true`** and **`useJwksUrl: true`** — without both, the
  broker will accept unsigned assertions.
- **`syncMode: FORCE`** — upstream attribute and group changes propagate on
  *every* login, not only the first. This is what makes an upstream revocation
  take effect here. `IMPORT` mode would leave a removed user's Guardian roles
  intact indefinitely.

### Authorisation stays a Guardian decision

The agency IdP asserts *who you are* and *what groups you hold*. This realm
decides what that means here, via `identityProviderMappers` that translate
upstream group membership into `guardian-admin`, `guardian-manager`,
`guardian-auditor` and `guardian-user`.

Put each person in **one** group (or both `GUARDIAN-MANAGERS` and
`GUARDIAN-AUDITORS` only if somebody genuinely holds both duties). Under the
two-branch hierarchy, `GUARDIAN-ADMINS` confers manager and auditor together
and `GUARDIAN-MANAGERS` confers user with it, while `GUARDIAN-AUDITORS` is
standalone for auditing and compliance only.

Keep it that way. Pushing Guardian's authorisation model into the agency's
directory couples your release cycle to their change process.

## Standalone mode

Keycloak is authoritative: it holds the user store and performs MFA itself. For
deployments with no upstream IdP, or air-gapped sites.

`GUARDIAN_MODE=standalone` in `.env.example` (in `secrets/.env` once setup has
run) — the default.

MFA is enforced by `CONFIGURE_TOTP` as a default required action, so a newly
created account cannot reach the app with a password alone. x509 smartcard
is configured separately (below) and is the preferred factor where cards exist.
In brokered mode the agency's IdP does MFA for everyone it signs in, and the
one local account, break-glass, is given `CONFIGURE_TOTP` when it is made
([below](#break-glass)).

> **Two things about the required actions block are load-bearing and were
> wrong.** `providerId` must be given on every entry — Keycloak resolves the
> action factory by it and does not default it from `alias`, and a null one
> makes *every* authentication against the Keycloak realm throw a 500 from
> `AuthenticationManager.evaluateRequiredActionTriggers`, browser logins
> included. And a password policy carrying `forceExpiredPasswordChange(0)`
> expires every password the instant it is set, so `UPDATE_PASSWORD` comes back
> on every login and no account can ever complete one — the break-glass account
> least of all. Both shipped. `setup.sh` now refuses to render a realm missing a
> `providerId`, and drops a zero-valued expiry term rather than passing it
> through, because "0 means off" is what the jurisdiction profiles mean by it.

### Seeded test operators

For a development stack, where enrolling four authenticators before the tiers
can be compared is in the way, `--seed-test-users` adds one local account per
tier with no required actions at all:

```bash
./setup.sh --seed-test-users        # with GUARDIAN_MODE=standalone
```

| Account | Keycloak realm role | Reaches |
|---|---|---|
| `test-admin` | `guardian-admin` | everything, including Stack & compliance and Settings |
| `test-manager` | `guardian-manager` | fleet operations, Discover and certificates; no Audit, Stack & compliance, or Settings |
| `test-auditor` | `guardian-auditor` | read-only Audit, Discover and Manage records; no Protect, Stack & compliance, or Settings |
| `test-user` | `guardian-user` | read-only status, telemetry, blocks and manifest download for nodes assigned to them |

Each holds **one** role — the composites supply the tiers below, which is the
part worth checking by hand. Passwords are generated into
`./secrets/test-users.env` (0400, gitignored) and kept there: a later run with
the flag seeds the same ones, so the file goes on matching the accounts Keycloak
imported. `--force` draws new ones.

**Not for an accredited deployment.** These accounts are the one thing in this
stack that does not satisfy the realm's own policy: they are seeded with no
required actions, so they bypass `CONFIGURE_TOTP`. Seeding is refused in
brokered mode outright — there the agency IdP is the user store and four local
accounts outside its joiner/leaver process are exactly what brokering exists to
prevent.

They are written into `secrets/realms/` and never into `keycloak/realms/`, so
the seeding cannot reach a deployment by being committed — only by somebody
typing the flag. Because a Keycloak realm is imported once, the flag has no
effect on a stack that has already booted; see
[deployment.md](deployment.md#upgrades). To remove them later:

```bash
# kcadm signs in first, with both passwords by environment, never on a command line.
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

Standalone, the people who may sign in are made and changed in the console's
**People** page (Manage), by admins. Auditors read it — who holds which role, who has
not finished signing in for the first time, who is disabled, and every change
and who made it — which is the access review. All-realm managers also read the
directory (`GET /accounts`), while scoped sub-realm managers read only the
enabled owner directory (`GET /accounts/owners`) for node assignment. Users do
not see People.

The first admin comes from setup, once: `./setup.sh --first-admin <name>`
creates it with a temporary password in `./secrets/first-admin.env`. Everyone
after it is made on the page.

| | What happens |
|---|---|
| **Create** | A username, a name, an email if there is one, and one role or none. The admin is shown a **temporary password, once**, to hand over; the API keeps it nowhere. At the first sign-in Keycloak has the person set up a one-time code (`CONFIGURE_TOTP`) and choose their own password (`UPDATE_PASSWORD`) before anything else |
| **Change role** | Replaces the account's one guardian role. It applies **at the person's next request**, without signing them out: the API refuses every token they hold that was issued before the change, the console refreshes, and the new token carries the new role |
| **Disable / enable** | Disabling ends every session at once; the console says "Your session has ended" and sign-in is refused until an admin enables the account again. A disabled account shows when it was disabled and by whom (`disabledAt`, `disabledBy`), from the record of the disable made here; one disabled in Keycloak's own console shows neither |
| **Reset password** | A new temporary password, shown once; every session ends, and the next sign-in asks for a new password |
| **Delete** | Typed to confirm. Its record stays in the activity log under the username it had |
| **Unlock** | Lets in an account Keycloak's brute-force detection has locked out, by clearing its failed sign-ins. Recorded like any change; it takes nothing away, so it revokes no token. Allowed in brokered mode too: a lockout is Keycloak's, whoever holds the account |

Each account also shows its **last sign-in** and whether Keycloak has **locked
it out**, from Keycloak's own records as guardian keeps them ([below](#keycloaks-own-records)).
Keycloak is asked about a lockout only for an account whose last failed sign-in
came after its last good one, rather than once per account per listing. Until
those records have been read both read as unknown.

**What guardian will not do:**

- **Change your own account.** Another admin does it, so nobody can lock
  themselves out or promote themselves.
- **Leave no enabled admin.** Demoting, disabling or deleting the last one is
  refused, and changes run one at a time so two admins demoting each other
  cannot both succeed.
- **Delete an account that still owns a running node,** or hand a node to
  one being deleted. Every node answers to an enabled person; a manager hands
  it on first (Nodes, Owner, recorded), then the account goes. The deletion
  is counted and recorded under a lock on the account that handing it a node,
  or commissioning as it, takes too, so neither slips past the other. A
  deletion whose record still reads pending a minute after it was asked --
  the API stopped while Keycloak answered -- holds nothing up: Keycloak says
  whether the account is still there. A revoked node keeps its owner as a
  record and holds up nothing.
- **Touch an account holding what it did not grant.** A Keycloak client role
  (realm-management's `realm-admin`, say), a realm role guardian does not
  define, or a group: the account is listed as protected and changed in Keycloak
  itself. Keycloak would let guardian do it — `manage-users` can reset any user
  in the Keycloak realm — which is why the API refuses, and why Keycloak's own
  administrators belong in the `master` Keycloak realm, not in `guardian`.
- **Create, re-role or delete in brokered mode.** The agency IdP holds the
  accounts and grants the roles at every sign-in; a role set here would be
  overwritten at the next one. Disabling a federated account is allowed, as a
  lock the IdP cannot undo. The local break-glass account is changed in Keycloak.

**How.** The API acts as `guardian-accounts`, a confidential client with a
service account and no other flow (see [Clients](#clients)). Its user holds
realm-management `view-users`, `query-users`, `manage-users` and `view-clients`
— the last because without it Keycloak hides every client-role mapping from it,
and a `realm-admin` would look like anybody else. It cannot list the Keycloak
realm's roles, so a role is mapped from the user's own `available` list, and
Keycloak refuses to let it grant any admin role it does not hold. Its one
client scope is `kc-admin-api`: since Keycloak 26.8.2 the admin API takes only a
token that carries that scope and the realm's admin API address as its audience,
and answers any other with 401. Nothing else goes into its tokens. The realm
template carries the client; `./setup.sh` gives it the secret in `./secrets/` and
puts its roles back to exactly these four and its scopes to exactly that one on
every run, signing in as the bootstrap admin; with that account disabled, setup
names what to set by hand. A realm imported before 26.8.2 has the scope, made by
Keycloak's upgrade, but given only to Keycloak's own admin clients: until setup
runs (or an admin adds it under Clients, `guardian-accounts`, Client scopes, as
a Default scope), the People page answers that Keycloak refused the client.

**The record.** Every change is a row in `account_events` — when, which admin,
what, whose account, from where, the role before and after, and how Keycloak
answered — and a log line. Keycloak's own admin events record the same changes,
attributed to the service account; between the two, a change made here and one
made in Keycloak's console can be told apart.

**Written before Keycloak is asked.** The record is also what the API reads back
at start to go on refusing tokens issued before a change, so one lost after the
change was made would let a restart forget the revocation. A change is therefore
recorded `pending` first, and a record that cannot be written refuses the change
(503) with Keycloak untouched. Once Keycloak answers it is settled: `done`, timed
to the moment the change took effect, or `failed`, with the error still
reaching the admin who asked. Tokens issued before it are refused either way: a
change that failed half way has still changed something. A change that takes
access away -- disabling, a password reset, a sign-out, a deletion -- refuses them
before Keycloak is asked as well, once the record is written, so an old token
stops at once however long Keycloak takes; a role change refuses them only once
Keycloak has answered, so the refresh it causes fetches the new role. A creation
is recorded once Keycloak has made the account, since only then has it a
subject; it revokes nothing.

## Keycloak's own records

Keycloak records every sign-in and every failed one (its *events*), and every
change made through its admin API (its *admin events*) -- in its own console as
well as by `guardian-accounts`, which is how a change made around guardian shows.
It keeps them for the profile's `eventsExpiration`, 90 days. Guardian reads both
into its own database, `keycloak_events`, and keeps them for as long as its
database lasts, so a year's sign-ins can be shown to an auditor from guardian.

| Route | Role |
|---|---|
| `GET /audit/sign-ins`, `GET /audit/sign-ins.csv` -- `?type=LOGIN_ERROR` for one kind, `?user=<sub>` for one person's | auditor |
| `GET /audit/keycloak-changes`, `GET /audit/keycloak-changes.csv` | auditor |
| `GET /audit/keycloak` -- how far each record reaches, and how the last read went | auditor |

Both read like every other record ([architecture](architecture.md#records-any-period-a-page-at-a-time)).
A sign-in read leaves out `CLIENT_LOGIN`, a service account taking a token,
which guardian's own two clients do every few minutes; it is kept, and
`?type=CLIENT_LOGIN` returns it. `?user=` takes a Keycloak `sub`, as
`GET /accounts` lists it, and reads that person's record alone: a person's page
in the console reads their sign-ins, refused ones and lockout among them, from
their own record this way rather than from everyone's. A change names who made
it by the username Keycloak last recorded for them; an admin event carries only
an id.

**How.** The API acts as `guardian-audit`, a confidential client with a service
account and no other flow, whose user holds realm-management `view-events` and
nothing else: it reads both records and cannot read a user, a client or a role,
let alone change one. Its one client scope is `kc-admin-api`, as
`guardian-accounts`' is. Every five minutes, and when a route is read and the
last read is more than half a minute old, the API reads both records oldest
first from five minutes before the newest instant it holds (Keycloak's
`dateFrom`, in milliseconds): Keycloak stamps a record when it happens and
commits it after, so one can land behind a newer one already read, and the five
minutes take it in. A record read twice is kept once, by Keycloak's own id. On
an empty table that is everything Keycloak still holds, so a guardian database
started over fills again with as much as Keycloak kept. What is kept is what
Keycloak wrote, less an admin event's `representation`, which can carry what was
set. A route answers 503 until a read has once succeeded -- no client, or one
Keycloak refuses -- and after that answers from what is held even while
Keycloak is down; `GET /audit/keycloak` says when the last read failed and why.

**Where it comes from.** Both realm templates carry the client. Keycloak imports
a realm once, so a deployment set up before it existed has no such client:
`./setup.sh` creates it, signing in as the bootstrap admin, and on every run puts
its secret (`./secrets/keycloak_audit_client_secret`, mounted into the API
alone), its role and its scope back to exactly these. With the bootstrap admin
disabled, setup says what to do by hand: in Keycloak's admin console, realm
guardian, create the client `guardian-audit` with client authentication and
service accounts on and every other flow off, set its secret to the file's
contents, give its service account realm-management `view-events` alone, and make
`kc-admin-api` its only default client scope.

**What it does not cover.** The `master` Keycloak realm, where the bootstrap
admin and Keycloak's own administrators sign in, is not read
([compliance](compliance.md), known gaps).

**Limits.** Token revocation lives in the API's memory, seeded from
`account_events` at start, which assumes one API instance (as the throttle
does). Revocation is by second, as a token's `iat` is: while the second of a
change lasts, a token issued in it is accepted, so a refresh landing in it is not
refused into a loop; once that second is over it is refused too, since it may
have been issued a moment before the change. A holder is asked to refresh once
more at most.

## Roles

Four human roles in a two-branch hierarchy, declared in the **Keycloak realm**
and emitted in the access token as a `guardian_roles` claim. They govern what a
person may do to the **overlay realm** tree and the nodes in it — two different
things called "realm", as the box at the top of this page says.

| Keycloak realm role | What it is |
|---|---|
| `guardian-admin` | Full platform control: all realms, all nodes, stack & compliance, settings, accounts, service accounts, PKI and audits |
| `guardian-manager` | Runs fleet operations for all realms (`realmScope = 'all'`, default) or specific allocated sub-realms (`realmScope = 'specific'`): commissions, re-issues, assigns and revokes node credentials, views telemetry, flows, renewals and Discover inventory for their realms. No overlay realm changes, no Audit, no Stack & compliance, no Settings |
| `guardian-auditor` | Internal auditor: read-only access to Audit, Discover, and Manage (People, Service accounts, Certificates, Authorities, Activity) across the deployment. No Protect, no Stack & compliance, no Settings, acts on nothing |
| `guardian-user` | Node member: strictly scoped to nodes they own (`nodes.owner_subject`), across whatever realm(s) those nodes live in. Read-only status, telemetry and blocks plus enrolment manifest download for owned active nodes |

Two roles stand **outside the hierarchy**:

- `guardian-external-auditor`, for an auditor from outside the organisation. No
  composite contains it and it contains none, so it carries nothing of the four.
  On its own it reaches `/auth/me` and the audits its holder is a member of
  ([audit](audit.md#the-auditor-workspace)), for those audits' period, and
  nothing else: every other route is refused to an account holding no tier of
  the hierarchy. It is granted in Keycloak -- or by an identity-provider mapper
  the deployer adds in brokered mode -- never by guardian, which lists such an
  account (`externalAuditor`) and leaves the role alone. Both realm templates
  carry it, and `./setup.sh` creates it in a realm imported before it existed
  and keeps it outside the hierarchy.
- `guardian-service-account`, for confidential OIDC `client_credentials`
  service accounts (`guardian-sa-*`) used by MCP and external automation
  ([mcp.md](mcp.md)). No composite contains it and it contains none; each
  service account is bounded by its explicit capability scopes, realm scope,
  and mandatory expiry.

### Two-branch hierarchy, held in Keycloak

```
                    guardian-admin
                   /              \
      guardian-manager          guardian-auditor
             |
       guardian-user
```

`guardian-admin` contains `guardian-manager` and `guardian-auditor`;
`guardian-manager` contains `guardian-user`; `guardian-auditor` is standalone
(it does not contain `guardian-user`, and `guardian-manager` does not contain
`guardian-auditor`).

The API does not expand the hierarchy — if it did there would be two
descriptions of it, and the one in the identity provider is the one that decides
who gets a token.

**Grant one role per person** (or both `guardian-manager` and `guardian-auditor`
only if someone genuinely holds both duties). In brokered mode that means one
upstream group per person.

The API reads the claim and enforces it with `RolesGuard` plus
`RealmAccessService` against its own resource model. Keycloak says which roles
a person holds; what each role may do to an overlay realm, node or feature is
Guardian's decision and is made in Guardian.

### Where they bite

| | admin | manager (all) | manager (specific) | auditor | user |
|---|---|---|---|---|---|
| read deployment status, health, conflux | ✓ | ✓ | redacted | ✓ | redacted |
| read overlay realms, nodes, telemetry | all | all | allocated sub-realms | read-only (audit/discover) | owned nodes only |
| read renewal record & control events | all | all | allocated sub-realms | all | |
| commission or revoke a node; assign owner | all | all | allocated sub-realms | | |
| **download a node's manifest** | all | all | allocated sub-realms | | **owned active nodes** |
| mint, rename or archive an overlay realm | ✓ | | | | |
| block, unblock; read or move a node's compartments | ✓ | | | | |
| set what a node serves; issue a CLI control credential | ✓ | all | allocated sub-realms | | |
| read flow records and PQC inventory | all | all | allocated sub-realms | all | |
| read people directory (`GET /accounts`) | ✓ | ✓ | owners only | ✓ | |
| read account/PKI/control/Keycloak activity logs & Audit | ✓ | | | ✓ | |
| read certificates, authorities, TLS endpoints | ✓ | ✓ | | ✓ | |
| issue or renew a certificate; watch and probe an endpoint | ✓ | ✓ | | | |
| revoke a certificate; make/change an authority; publish CRLs | ✓ | | | | |
| manage accounts, service accounts, Stack & compliance, Settings | ✓ | | | | |

Two of those are worth the sentence they cost.

**Every overlay realm write is `admin`, including the rename.** Minting an
overlay sub-realm signs a delegation into the tree that this guardian cannot take
back: archiving only stops renewing it, and until it lapses anchor honours it as a
realm. So creating is closer to irreversible than deleting, and a tier boundary an
operator can state in one sentence is worth more than a route-by-route judgement
about how much damage each does. (`pathLen` limits how deep the tree goes, not how
many sub-realms there are: on tier2 there is one level of them, as many as the
operator mints.)

**Manifest download is strictly bounded to owned or managed nodes.** Because a
manifest carries the identity seed and renewal bearer, `guardian-user` can only
read and download manifests for active nodes explicitly assigned to them
(`nodes.owner_subject = user.subject`) and receives `404` for every other node
or realm. Managers can download manifests only for nodes in their permitted
realm(s). There is no user-facing renewal route either, and none is needed: the
node renews itself over the `@Public()` route below, with the bearer inside the
file it was given.

## Nodes are not people, and are authenticated somewhere else entirely

One route in this API that changes anything is `@Public()` to the session guard:
where a commissioned node comes back for a fresh credential. The others are
the health probes, the certificate authorities' distribution point (`/ca/`,
published files, read-only) and the collector's OTLP ingestion, which caddy
does not forward and which takes a bearer only the collector and the API hold. It has no session, no Keycloak
subject, and routinely an expired credential.

`@Public()` is **not the same as unauthenticated.** It is public to
`JwtAuthGuard`, which knows only about people. The bearer it presents —
`<nodeId>.<secret>` — is checked in the service, in constant time, against a
per-node secret sealed in the database, together with the node id in the path and
the AnchorID in the body.

Keeping the two mechanisms visibly separate is the point: a node route sitting
among session-authenticated ones invites somebody to assume it is one. It has its
own controller for that reason. See
[contracts/guardian-node.md](contracts/guardian-node.md).

## Clients

| Client | Type | Flows |
|---|---|---|
| `guardian-api` | bearer-only | none — validates tokens, never an OAuth client |
| `guardian-app` | confidential | authorization code + PKCE (S256) only |
| `guardian-accounts` | confidential, service account | client credentials only — the API's, for [account management](#accounts-in-the-console) |
| `guardian-audit` | confidential, service account | client credentials only — the API's, for [Keycloak's own records](#keycloaks-own-records) |
| `guardian-service-accounts` | confidential, service account | client credentials only — the API's, prefix-fenced to `guardian-sa-*` clients ([mcp.md](mcp.md)) |

Implicit flow and direct access grants are disabled on all five. `guardian-app`
gets an audience mapper so tokens it obtains are valid for `guardian-api`.
`guardian-accounts`' secret is `./secrets/keycloak_accounts_client_secret`,
`guardian-audit`'s `./secrets/keycloak_audit_client_secret`, and
`guardian-service-accounts`' `./secrets/keycloak_service_accounts_client_secret`,
each mounted into the API alone.

### A console session

`guardian-app`'s tokens never reach the browser: the console's server holds
them, and the browser holds a random id in an httpOnly cookie with no lifetime
of its own. The session ends when its refresh token lapses — the profile's
maximum lifespan — when Keycloak refuses a refresh (the account was disabled,
reset or deleted), or when nobody has used the console for the idle period
Keycloak gave the sign-in: the console polls, and a poll that refreshes the
token would otherwise keep an unattended tab signed in to the maximum, so the
console itself watches for a key, a click, a scroll, a touch or the window
brought back into focus in any of its tabs and signs out without one. A minute
before, it asks: "Still there?", an alert dialog counting down, with "Stay
signed in" focused, so Enter, Escape or any activity keeps the session in every
tab (WCAG 2.2.1). A Keycloak that cannot be reached ends nothing:
the console says so and tries again.

The console's sign-in page says what Keycloak will ask for once Sign in is
pressed, in order. Consenting to the system-use notice (AC-8) comes first, and
is named only where the deployment's profile turns the notice on, which setup
tells the app as `GUARDIAN_LOGIN_BANNER` from the same setting the realm's
notice is rendered from ([deployment](deployment.md#the-login-banner)).

## x509 / CAC / PIV / smartcard

**Not available behind caddy yet**: the TLS handshake that carries the card's
certificate now ends at caddy, and nothing forwards it to Keycloak. See
[compliance.md](compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy)
for what closing it takes. What follows is the Keycloak half, for when it is.

```bash
./keycloak/scripts/configure-x509.sh
# US DoD CACs commonly key on the SAN UPN rather than the subject CN:
./keycloak/scripts/configure-x509.sh --identity-source upn
```

This is a post-import step rather than part of the realm JSON, deliberately.
Keycloak authentication flows are a graph of executions with generated
identifiers; expressing one in an import file is brittle and fails late, after
migrations have already run. Building it through `kcadm` is verifiable at each
step and re-runnable.

The script copies the built-in `browser` flow rather than replacing it, so a
smartcard failure falls through to the password path instead of locking everyone
out.

Three things the script does **not** do, because the material is agency-supplied:

1. Import the smartcard issuing CA chain into the Keycloak truststore.
2. Have the certificate reach Keycloak — at caddy, since that is where TLS ends.
3. Verify that CRL/OCSP responders are actually reachable — in an air-gapped
   site they are not, and a locally staged CRL is required. A silently-failing
   revocation check is a finding.

Test with a real card before disabling the password fallback.

## Break-glass

Both modes keep Keycloak's own administrator: a local account in the master
realm, which signs in to Keycloak's admin console at `/auth/admin` and never to
the app, whose accounts are the guardian realm's. Brokered mode keeps one more
for an outage of the agency's IdP: a local account in the guardian realm,
holding `guardian-admin`, which reaches the app. Each is an accepted exception,
documented as such — not the primary mechanism.

- PBKDF2-HMAC-SHA512 @ 210,000 iterations (per the realm password policy)
- A one-time code (TOTP, HMAC-SHA-256) at every sign-in, set up at the first.
  In the master realm, where Keycloak's own administrators sign in, `setup.sh`
  makes `CONFIGURE_TOTP` a default required action and holds the realm to that
  TOTP policy on every run it signs in, so an administrator created there sets
  one up at first sign-in. `bootstrap-admin` was made before that and has
  none — one more reason it is disabled. A standalone guardian realm makes it
  a default action too. A brokered one does not, since the agency's IdP does
  MFA for everyone else, so the break-glass account there is given it when it
  is made: in Keycloak's admin console, realm guardian, Users, Add user, with
  **Configure OTP** and **Update Password** among the required user actions;
  then a temporary password under Credentials, and the `guardian-admin` role
- Forced rotation on the profile's schedule in the guardian realm. The master
  realm takes the profile's lockout, password rules, session lifetimes and events
  from every `setup.sh` run, but not the forced expiry — setup signs in there
  itself, with nobody to choose a new password — so an administrator kept there
  is rotated by hand on that schedule
- Its own audit stream — every use should be individually noticed
- Credential held under whatever split-knowledge or sealed-envelope procedure
  the site uses

### The bootstrap admin is not the break-glass account

`setup.sh` generates a temporary `bootstrap-admin` account with its password in
`./secrets/keycloak_bootstrap_password`. It is a **setup artefact**. After
signing in to Guardian as a `guardian-admin`:

1. Open **Stack & compliance** (`/deployment`) and click **Replace bootstrap-admin**.
2. Enter the one-time `bootstrap-admin` password and choose the permanent
   break-glass administrator username and password.
3. Guardian creates the permanent break-glass administrator in Keycloak's
   `master` realm (with `CONFIGURE_TOTP` required on first sign-in), disables
   `bootstrap-admin`, and records the completion in Postgres — without pushing
   admins out to Keycloak's admin console.

Leaving `bootstrap-admin` enabled with a setup-generated password is the most
likely finding in a first assessment of this stack.

## Testing the outage path

The break-glass path is only real if it has been exercised. In brokered mode:

```bash
# Simulate the upstream IdP being unreachable
docker compose exec -u 0 keycloak bash -c 'echo "0.0.0.0 idp.agency.gov" >> /etc/hosts'
```

Then confirm the guardian realm's break-glass account still signs in to the
app, and the master realm's administrator to Keycloak's admin console at
`/auth/admin`, each with its one-time code. Do this before the deployment is
accredited, not during the first real outage.

## Role hierarchy, resource scoping & service accounts

Guardian uses a **two-branch Keycloak role hierarchy** under `guardian-admin`, plus `guardian-external-auditor` and `guardian-service-account` (the only machine role):

- **`guardian-admin`** (composites: `guardian-manager`, `guardian-auditor`, transitively `guardian-user`) — full access to all realms, nodes, people, PKI, audit, **Stack & compliance** (`/deployment`), and **Settings** (`/settings`). Post-install steps (including replacing Keycloak's temporary `bootstrap-admin` with a permanent break-glass administrator) are completed directly inside Guardian's admin UI.
- **`guardian-manager`** (composite: `guardian-user`, NOT `guardian-auditor`) — per-manager realm scope stored in Postgres (`account_realm_scopes` + `realm_members`):
  - **All realms** (`realm_scope = 'all'`, default): operates all overlay realms, manages nodes and certificates/TLS endpoints, and assigns node ownership to any enabled user via `GET /accounts/owners`. Does not access Audit, Stack & compliance, or Settings.
  - **Allocated sub-realms** (`realm_scope = 'specific'`): restricted strictly to active allocated sub-realms (`depth > 0`, `status = 'active'`) in `realm_members` as `viewer` or `operator` (fail-closed: zero allocations means zero realms). Accounts provisioned via `POST /realms/:realmId/members/provision` (or the sub-realm **Members** panel) are standalone `guardian-manager` accounts with `realm_scope = 'specific'` requiring `UPDATE_PASSWORD` and `CONFIGURE_TOTP` at first sign-in. They use the standard Guardian Console (Overview, Protect, and per-realm Discover) with Manage, Audit, Stack & compliance, Settings, and global PKI hidden; the API returns `404` for unassigned realms and `403` for global routes.
- **`guardian-auditor`** (standalone branch under `guardian-admin`, NOT included in `guardian-manager`, does NOT include `guardian-user`) — internal auditing & compliance read-only: sees **Audit** (landing), **Discover** (read-only), and **Manage** (read-only audit views: People, Service accounts, Certificates, Authorities, Activity). Protect, Stack & compliance, Settings, and all mutations are hidden and blocked.
- **`guardian-user`** (node member) — strictly scoped to nodes where `nodes.owner_subject = user.subject` across whatever realm(s) those nodes live in. Read-only on status, telemetry, metrics, in-band, and blocks for owned nodes, **plus** enrolment manifest download (`GET /realms/:id/nodes/:nodeId/manifest`) for owned active nodes. Unowned nodes and realms return `404`; Discover, Manage, Audit, Renewals, Stack & compliance, and Settings are hidden and blocked.
- **`guardian-external-auditor`** — outside-auditor accounts restricted to invited audit workspaces (`OutsideShell`).
- **`guardian-service-account`** — assigned to confidential Keycloak OIDC `client_credentials` clients (`guardian-sa-*`) minted by the API through the dedicated internal `guardian-service-accounts` client (`manage-clients`, `view-users`, `manage-users`, strictly prefix-fenced to `guardian-sa-*`). Service accounts issue 300-second tokens, hold explicit capability scopes and a realm boundary (`all`, `specific`, or `own-created`), and are the sole principals accepted by the MCP server ([mcp.md](mcp.md)).
