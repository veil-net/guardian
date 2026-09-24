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
> | **overlay realm** | a root key and the credentials it signs. What separates one set of *machines* from another. [overlay.md](overlay.md). |
>
> The convention across this documentation and the code is to write both out in
> full, always. "Realm" on its own means neither. Where they appear together —
> an operator holding a role in a Keycloak realm, commissioning a machine into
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

Put each person in **one** group. The roles are composites, so
`GUARDIAN-MANAGERS` confers manager, auditor and user together; two groups is
redundant rather than wrong, but it says something the model does not mean.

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

A standalone deployment has exactly one human in it — the bootstrap admin, in
the `master` Keycloak realm — and no way to see what a manager or a user
actually gets. `--seed-test-users` adds one local account per tier:

```bash
./setup.sh --seed-test-users        # with GUARDIAN_MODE=standalone
```

| Account | Keycloak realm role | Reaches |
|---|---|---|
| `test-admin` | `guardian-admin` | everything |
| `test-manager` | `guardian-manager` | the fleet; no overlay realm writes |
| `test-auditor` | `guardian-auditor` | every read, including renewals |
| `test-user` | `guardian-user` | reads, and nothing else |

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
for u in test-admin test-manager test-auditor test-user; do
  docker compose exec keycloak /opt/keycloak/bin/kcadm.sh delete \
    "users/$(docker compose exec keycloak /opt/keycloak/bin/kcadm.sh get users \
      -r guardian -q username=$u --fields id --format csv --noquotes)" -r guardian
done
```

## Roles

Four tiers, declared in the **Keycloak realm** and emitted in the access token as
a `guardian_roles` claim. They govern what a person may do to the **overlay
realm** tree and the machines in it — two different things called "realm", as the
box at the top of this page says.

| Keycloak realm role | What it is |
|---|---|
| `guardian-admin` | Shapes the deployment: the overlay realm tree, and anything irreversible |
| `guardian-manager` | Runs the fleet: commissions, re-issues and revokes node credentials. No overlay realm changes at all |
| `guardian-auditor` | Reads everything, including the renewal record. Acts on nothing |
| `guardian-user` | Deploys machines with credentials handed to them, and reads enough to see whether it worked |

### They are a ladder, and Keycloak holds it

```
guardian-admin  ⊃  guardian-manager  ⊃  guardian-auditor  ⊃  guardian-user
```

Each is a Keycloak **composite** containing the one below, so a route declares
only the lowest tier that may reach it and the token carries the effective set.
`@Roles(GuardianRole.User)` admits all four.

The API does not expand the hierarchy — if it did there would be two
descriptions of it, and the one in the identity provider is the one that decides
who gets a token. The e2e proves the composites resolve rather than assuming it:
each fixture client holds exactly one role, so a manager-only token reaching a
user-level route can only have got there through Keycloak.

**Grant one role per person.** `guardian-manager` confers auditor and user with
it. In brokered mode that means one upstream group.

The API reads the claim and enforces it with a `RolesGuard` against its own
resource model. Keycloak says which tiers a person holds; what a tier may do to
an overlay realm or a node is Guardian's decision and is made in Guardian.

### Where they bite

| | admin | manager | auditor | user |
|---|---|---|---|---|
| read the deployment, overlay realms, nodes, telemetry | ✓ | ✓ | ✓ | ✓ |
| read the renewal record (refusal reasons, source addresses) | ✓ | ✓ | ✓ | |
| commission a node | ✓ | ✓ | | |
| **download a node's manifest** | ✓ | ✓ | | |
| revoke a node | ✓ | ✓ | | |
| mint, rename or archive an overlay realm | ✓ | | | |

Two of those are worth the sentence they cost.

**Every overlay realm write is `admin`, including the rename.** Minting an
overlay sub-realm spends a `pathLen` level that archiving does not give back —
`pathLen` is signed into a chain this guardian cannot re-sign, and on tier2 there
is exactly one to spend. So creating is closer to irreversible than deleting, and
a tier boundary an operator can state in one sentence is worth more than a
route-by-route judgement about how much damage each does.

**The manifest is `manager`, not `user`.** It carries the identity seed and the
renewal bearer, so whoever holds it *is* that anchor and can keep it current. A
user is somebody a manager gave one to; letting the lowest tier fetch any
machine's would make it able to walk off with the fleet. There is no user-facing
renewal route either, and none is needed: the machine renews itself over the
`@Public()` route below, with the bearer inside the file it was given.

## Machines are not people, and are authenticated somewhere else entirely

One route in this API is `@Public()` to the session guard: where a commissioned
machine comes back for a fresh credential. It has no session, no Keycloak
subject, and routinely an expired credential.

`@Public()` is **not the same as unauthenticated.** It is public to
`JwtAuthGuard`, which knows only about people. The bearer it presents —
`<nodeId>.<secret>` — is checked in the service, in constant time, against a
per-node secret sealed in the database, together with the node id in the path and
the AnchorID in the body.

Keeping the two mechanisms visibly separate is the point: a machine route sitting
among session-authenticated ones invites somebody to assume it is one. It has its
own controller for that reason. See
[contracts/guardian-node.md](contracts/guardian-node.md).

## Clients

| Client | Type | Flows |
|---|---|---|
| `guardian-api` | bearer-only | none — validates tokens, never an OAuth client |
| `guardian-app` | confidential | authorization code + PKCE (S256) only |

Implicit flow and direct access grants are disabled on both. `guardian-app` gets
an audience mapper so tokens it obtains are valid for `guardian-api`.

## x509 / CAC / PIV / smartcard

**Not available behind caddy yet**: the TLS handshake that carries the card's
certificate now ends at caddy, and nothing forwards it to Keycloak. See
[compliance.md](compliance.md#8-smartcard-sign-in-does-not-reach-keycloak-behind-caddy)
for what closing it takes. What follows is the Keycloak half, for when it is.

```bash
./keycloak/scripts/configure-x509.sh
# US DoD CACs commonly key on the SAN UPN rather than the subject CN:
./keycloak/scripts/configure-x509.sh --identity-source SUBJECTALTNAME_OTHERNAME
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

Both modes keep one local administrative account for IdP-outage recovery. This
is an accepted exception, documented as such — not the primary mechanism.

- PBKDF2-HMAC-SHA512 @ 210,000 iterations (per the realm password policy)
- Forced rotation on the profile's schedule
- Its own audit stream — every use should be individually noticed
- Credential held under whatever split-knowledge or sealed-envelope procedure
  the site uses

### The bootstrap admin is not the break-glass account

`setup.sh` generates a bootstrap admin so you can reach Keycloak's admin
console on first run. It is a **setup artefact**. After first login:

1. Create the real break-glass admin.
2. Verify you can sign in as it.
3. Disable the bootstrap account.

Leaving `bootstrap-admin` enabled with a setup-generated password is the most
likely finding in a first assessment of this stack.

## Testing the outage path

The break-glass path is only real if it has been exercised. In brokered mode:

```bash
# Simulate the upstream IdP being unreachable
docker compose exec keycloak bash -c 'echo "0.0.0.0 idp.agency.gov" >> /etc/hosts'
```

Then confirm the break-glass account can still authenticate and reach the
app. Do this before the deployment is accredited, not during the first real
outage.
