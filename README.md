# Guardian

A self-hosted control plane, deployed as a Docker Compose stack, built to be
deployable into defence and government environments under US DoD, Australian
ISM, and UK NCSC baselines — using only permissively licensed open-source
components with no paid tier anywhere in the stack.

```
keycloak 26.7.1   OIDC issuer, strict FIPS, x509 CAC/PIV, brokered or standalone
postgres 18.6     stock upstream + pgaudit + pgcrypto, TLS enforced
api               NestJS 11 — OIDC resource server, realms, confluxes, transmat
app               Next.js 16 — backend-for-frontend, httpOnly cookies

profile: guardian (only when the deployment has been enrolled)
nats     2.14     VeilNet leaf node — config mode, nothing on disk
coturn   4.7      STUN and TURN, so no session needs a third party to form
```

## Documentation

| Document | Read it for |
|---|---|
| **[docs/architecture.md](docs/architecture.md)** | The stack, why each component was chosen, what it was chosen against, licence position, trust boundaries |
| **[docs/compliance.md](docs/compliance.md)** | Control mapping across all three frameworks, jurisdiction profiles, **known gaps**, evidence to collect |
| **[docs/fips.md](docs/fips.md)** | How FIPS 140-3 is achieved without a subscription, the September 2026 deadline, the container-crypto trap |
| **[docs/identity.md](docs/identity.md)** | Brokered vs standalone, roles and clients, smartcard setup, break-glass |
| **[docs/deployment.md](docs/deployment.md)** | Host prerequisites, first run, air-gapped install, verification, backup |
| **[docs/veilnet.md](docs/veilnet.md)** | The leaf node, STUN/TURN, the guardian credential, conflux credentials |

New to the project? Read `architecture.md`, then `deployment.md`.
Preparing an accreditation package? Read `compliance.md` and `fips.md`, and pay
attention to the known-gaps register.

## Quick start

```bash
# 1. Secrets, internal PKI, BCFKS keystores, realm rendering.
#    Add --credential ./guardian-credential.b64 to join VeilNet — see docs/veilnet.md.
./setup.sh --profile us-dod --mode standalone

# 2. Up.
docker compose up -d --build
```

**FIPS is opt-in.** The default base is stock Node, so this builds on any host.
To opt in, produce the base once — it compiles OpenSSL and Node from source and
takes 30–60 minutes — then name it in `.env`:

```bash
./build-node-fips.sh --tag guardian/node-fips:24.19.0 --push
# NODE_BASE=guardian/node-fips:24.19.0
```

Keycloak runs in strict FIPS either way; what the base changes is whether the
Node layer's crypto runs inside a validated module. See
[fips.md](docs/fips.md).

Then follow the post-install steps in
[deployment.md](docs/deployment.md#after-first-run) — in particular, **replace
the bootstrap admin**. Leaving it enabled is the most likely finding in a first
assessment.

## Status

Verified working end to end on a clean slate (teardown → `setup.sh` → `up`):

| Piece | State |
|---|---|
| `setup.sh` — secrets, PKI, BCFKS keystores, realm rendering | Verified, idempotent |
| Postgres — TLS enforced, plaintext rejected, pgaudit + pgcrypto, least-privilege roles | Verified healthy |
| Keycloak — strict FIPS (`BCFIPS 2.1 Approved Mode`), BCFKS TLS, realm import | Verified healthy |
| Jurisdiction profiles | Verified: `us-dod` and `uk-mod` both produce the expected realm |
| API — `/health`, `/health/ready`, `JwtAuthGuard`, `RolesGuard` | Verified healthy against real Keycloak-issued tokens |
| `app` Dockerfile | Builds clean |
| `node-fips` base image | Written, opt-in, not built here (30–60 min compile) |
| VeilNet — API, routes and roles | Verified over the HTTP routes, against the deployment's own PostgreSQL 18 and a real nats-server 2.14.5 |
| VeilNet — architecture | Verified against a **real traveller**, with the guardian credential in the project root |
| VeilNet — coturn config | Verified: boots, TLS listeners up, ciphers applied |

Run it yourself:

```bash
cd api
pnpm test           # units, mocked, no containers
pnpm run test:e2e   # one suite, against real containers
```

There is one e2e suite — [api/test/app.e2e-spec.ts](api/test/app.e2e-spec.ts) —
and it deploys a **whole Guardian** to run against: Postgres, Keycloak in strict
FIPS, the API, and this deployment's own leaf node, on a private docker network
that **publishes nothing**, removed when the run ends. Every container is named
`guardian-e2e-*` and labelled, so a run killed half way through is swept by the
next one. The API image is rebuilt each run, because it is the thing under test.

The suite is a client of that deployment, and only a client. It:

- provisions short-lived Keycloak clients and drives every route with **tokens a
  real Keycloak signed** — deny-by-default, role enforcement, audience binding,
  and a tampered payload;
- creates realms and confluxes over the HTTP routes, and takes the conflux node
  credentials those routes return;
- connects to NATS as conflux nodes using *only* what those credentials
  contain, in **three scenarios** — both nodes on this guardian's own leaf, both
  at the traveller, and one of each — and in every one of them asserts that the
  two nodes can talk, by realm subject, by node subject, and by request/reply;
- proves a revoked node is refused on both paths, and that a traveller-path
  credential is bound to its own node.

Conflux nodes are code, not containers: a conflux is a NATS client, and what is
worth testing is whether the credentials admit it and whether the fabric carries
what it sends.

**The traveller is assumed to be on the same machine**, on 4222 and 7422 — that
is what `localhost` means in a credential it issued. The guardian credential
comes from a `*.cred` in the project root, which is where enrolling drops one.
Without a traveller the traveller-path scenarios skip out loud; without a
credential one is minted and only the guardian path runs. The suite prints which
of those it is in before the first test. What none of it covers is listed in
[veilnet.md](docs/veilnet.md#what-is-not-covered).

**Not yet wired: the frontend.** `app/` is still the generated Next.js scaffold
and needs its OIDC callback route and session cookie handling before the BFF is
functional. Bring the stack up as `postgres keycloak api` until then.

## Layout

```
docker-compose.yml      Six services, two networks, external TLS volumes
setup.sh                Secrets, PKI, BCFKS keystores, realm, guardian credential
profiles/               us-dod.env | au-ism.env | uk-mod.env
node-fips/              FIPS-capable Node base image (opt-in)
build-node-fips.sh      Builds, verifies and pushes that base — a release job
keycloak/
  Dockerfile            Upstream Keycloak + BC-FIPS jars, strict FIPS
  entrypoint.sh         Secret-file resolution, fail-closed FIPS check
  realms/               brokered.json | standalone.json (templates)
  scripts/              configure-x509.sh — CAC/PIV/smartcard setup
postgres/
  Dockerfile            Stock PostgreSQL + pgaudit
  conf/                 postgresql.conf, pg_hba.conf
  init/                 Database, role, and extension bootstrap
nats/                   Dockerfile    VeilNet leaf node, non-root, read-only
coturn/
  Dockerfile            STUN/TURN server
  turnserver.conf.template   Rendered by setup.sh
api/
  src/realm/            Virtual networks and their address ranges
  src/conflux/          Addresses handed out of those ranges
  src/conflux-node/     Machines holding an address, and their credentials
  src/transmat/         The auth callout that admits them, on both paths
  src/turn/             Ephemeral ICE credentials
  src/guardian/         What this deployment is enrolled as
  src/database/         Drizzle schema; drizzle/ holds the migration SQL
app/                    Next.js BFF
  test/                 app.e2e-spec.ts, the one e2e suite; support/ brings up the stack
docs/                   The documents indexed above
```

## Design decisions worth knowing up front

These are covered properly in the docs, but they surprise people:

- **No MongoDB.** Community MongoDB has no encryption at rest and no audit
  logging, and the DISA STIG covers only Enterprise Advanced — a commercial
  licence. Keycloak requires a relational store regardless. Use JSONB where you
  want document flexibility.
  → [architecture.md](docs/architecture.md#database-stock-postgresql)

- **No locally-managed passwords in the API.** Keycloak owns every credential.
  In brokered mode the agency IdP owns them and Guardian never sees one.
  → [identity.md](docs/identity.md)

- **PBKDF2, not argon2.** Argon2 is the better algorithm and is not
  FIPS-approved. This is not negotiable by argument.
  → [fips.md](docs/fips.md#password-hashing)

- **Containers don't inherit host crypto.** On a FIPS-mode host, an image
  without FIPS modules doesn't degrade gracefully — crypto fails outright. Test
  on a FIPS host before calling the stack deployable.
  → [fips.md](docs/fips.md#containers-do-not-inherit-host-crypto)

- **FIPS 140-2 sunsets 21 September 2026.** This stack pins the 140-3 provider
  (OpenSSL 3.1.2, CMVP #4985, valid to 2030).
  → [fips.md](docs/fips.md#the-september-2026-deadline)

- **A conflux node calls no API.** It is handed base64 credentials at
  enrolment, connects to NATS with what is inside, and asks for anything further
  over that connection. Two are issued — one per way in — and both land in the
  same account. They are issued **once**: the token is stored hashed and the
  NATS seed not at all, so saving them is the operator's job.
  → [veilnet.md](docs/veilnet.md#conflux-node-credentials)

- **A conflux is an address; the machines holding it are nodes.** The same split
  the traveller makes between a guardian account and its guardian nodes, so one
  address can be run by several machines and a stolen box costs that machine
  alone.
  → [veilnet.md](docs/veilnet.md#confluxes-and-their-nodes)

- **Isolation is the NATS account, not the subject.** A guardian's account
  declares no imports or exports, so every one of its nodes is sealed from every
  other customer by the server. Realm and node subjects are addressing on top of
  that — a documented convention a client follows, not a fence.
  → [veilnet.md](docs/veilnet.md#what-isolation-actually-rests-on)

- **Enrolling in VeilNet widens the FIPS surface, deliberately.** NATS fixes
  Ed25519 and its official library implements it in JavaScript, outside the
  validated provider. Accepted as an exception — the algorithm is the protocol's
  and the implementation is upstream NATS.io, which is the right component to be
  running.
  → [fips.md](docs/fips.md#what-veilnet-adds-to-that-surface)

## Licence position

Apache 2.0, MIT, and the PostgreSQL licence throughout. No copyleft, no feature
gates, no forks, no paid tiers. Full table in
[architecture.md](docs/architecture.md#licence-position).

## Scope

Guardian ships a stack, not a host. FIPS-mode kernel, encrypted volumes, time
sync, PKI trust, and log shipping are deployer prerequisites — see the boundary
table in [deployment.md](docs/deployment.md#scope-boundary). The stack cannot
verify most of them, and an accreditation that assumes they are handled because
the stack starts cleanly is mistaken.
