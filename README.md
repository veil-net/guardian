# Guardian

A self-hosted control plane, deployed as a Docker Compose stack, built to be
deployable into defence and government environments under US DoD, Australian
ISM, and UK NCSC baselines — using only permissively licensed open-source
components with no paid tier anywhere in the stack.

It runs the operator's **own subtree of an overlay realm tree**: a realm root it
holds the private half of, the sub-realms it delegates beneath it, and the
nodes it admits to each. It mints their credentials and renews them, with a
key that never leaves this host — so a deployment goes on running its own fleet
whatever happens to the one edge that reaches upward.

```
keycloak 26.8.2   OIDC issuer, strict FIPS, x509 CAC/PIV, brokered or standalone
postgres 18.7     stock upstream + pgaudit + pgcrypto, TLS enforced
api               NestJS 12 — OIDC resource server; overlay realms and nodes
  ├── anchord     supervised child, gRPC over a 0600 socket. Signs, and hosts
  │               no anchor: no listener, no membership, no peers
  └── admin nodes one anchord per realm, made with it, Credentials off: asks
                  each member how it is in-band, and acts on one -- block,
                  compartments, networks -- for ten minutes when asked
app               Next.js 16 — backend-for-frontend, httpOnly cookies
mcp               NestJS 12 — always-on MCP Streamable HTTP wrapper over the API (`/mcp`)
collector         OpenTelemetry Collector — OTLP/gRPC, one credential per node
prometheus 3.16   the anchor_* metrics, under anchor's own names
```

## Documentation

| Document | Read it for |
|---|---|
| **[docs/architecture.md](docs/architecture.md)** | The stack, why each component was chosen, what it was chosen against, licence position, trust boundaries |
| **[docs/compliance.md](docs/compliance.md)** | Control mapping across all three frameworks, jurisdiction profiles, **known gaps**, evidence to collect |
| **[docs/fips.md](docs/fips.md)** | How FIPS 140-3 is achieved without a subscription, the end of FIPS 140-2, the container-crypto trap |
| **[docs/identity.md](docs/identity.md)** | Brokered vs standalone, the four operator tiers, clients, smartcard setup, break-glass |
| **[docs/deployment.md](docs/deployment.md)** | Host prerequisites, first run, air-gapped install, verification, backup |
| **[docs/overlay.md](docs/overlay.md)** | The realm tree, the three tiers, who renews what, and the operator flow |
| **[docs/observability.md](docs/observability.md)** | Where telemetry goes, and the privacy claim that is narrower than it looks |
| **[docs/certificates.md](docs/certificates.md)** | Certificate authorities, post-quantum certificates and TLS probes, made by conflux cert |
| **[docs/mcp.md](docs/mcp.md)** | MCP server (`/mcp`), service accounts, capability/realm scopes, and sub-realm-scoped accounts |
| **[docs/contracts/guardian-node.md](docs/contracts/guardian-node.md)** | The guardian ⇄ conflux exchange, implemented in two repositories |

New to the project? Read `architecture.md`, then `deployment.md`.
Preparing an accreditation package? Read `compliance.md` and `fips.md`, and pay
attention to the known-gaps register.

## Quick start

You do not need to clone this repository to deploy Guardian. Copy `setup.sh`
into a deployment directory, sign in to GitHub Container Registry if needed
(`docker login ghcr.io`), and point it at the Guardian realm credential you
were issued:

```bash
./setup.sh --credential /path/to/guardian.credentials
```

On first install, `setup.sh` extracts `docker-compose.yml` and the deployment
templates from the published `ghcr.io/veil-net/guardian/deploy` bundle image,
creates `./secrets/` (`0700`), validates and installs your credential, guides
you interactively through all required settings (address, ingress, TLS,
jurisdiction profile, identity mode, and optional first admin), pulls the
published GHCR container images, and starts the stack.

On subsequent runs (when `secrets/.env` already exists), `setup.sh` runs in
update mode: it never overwrites existing values in `./secrets/` without
`--force`, guides you only for any missing or invalid settings or files, pulls
updated images, and reconciles Keycloak. For unattended/CI installs, pass
`--non-interactive` (or run with non-TTY stdin or stdout) after populating `.env.example`
and `secrets/guardian_credential`; to build images locally from a repository
checkout instead of pulling from GHCR, pass `--build`.

Nothing anchor-related is copied in. Published API images carry conflux's
`latest` production release (or `dev-latest` with `--channel dev-latest`),
pinned to the genesis the credential must descend from: the API checks at boot,
and will not run on one pinned elsewhere. The same release is what the console
hands to nodes, and the API moves onto a newer one of its channel within the
hour unless `GUARDIAN_CONFLUX_UPDATES=off`.
See [deployment.md](docs/deployment.md#conflux-and-the-anchor-pair).

`secrets/` is the deployment: back it up. Re-running setup is always safe —
nothing in `secrets/` is overwritten without `--force`, and a setting is changed
by editing `secrets/.env` and running `./setup.sh` again. See
[docs/deployment.md](docs/deployment.md#first-run).

**FIPS is opt-in.** The default base is stock Node, so this builds on any host.
To opt in, produce the base once — it compiles OpenSSL and Node from source and
takes 30–60 minutes — then name it in `.env.example`, or in `secrets/.env` once
setup has run:

```bash
./build-node-fips.sh --tag registry.example/node-fips:24.23.0 --push   # your registry
# NODE_BASE=registry.example/node-fips:24.23.0
```

Keycloak runs in strict FIPS either way; what the base changes is whether the
Node layer's crypto runs inside a validated module. See
[fips.md](docs/fips.md).

Then follow the post-install steps in
[deployment.md](docs/deployment.md#after-first-run) — in particular, **replace
the bootstrap admin**. Leaving it enabled is the most likely finding in a first
assessment.

## CI

`main` is the one long-lived branch: a branch is cut from it and its pull request
opened against it, and the owner merges it when CI is green.
`.github/workflows/ci.yml` runs on the organisation's self-hosted runner, on
every pull request: the API's build and unit tests; the app's
typecheck and browser tests (in Playwright's image, where its screenshot
baselines are recorded); setup.sh, the compose file and the Caddyfile; and every
image build, the API's from conflux's `latest` release. Lint, format and
ShellCheck run locally, in the maintenance pass. [docs/ci.md](docs/ci.md) has
the branches, the jobs and the CI tree.

On every pull request it also runs **the system suite** (`ci/system/run.sh`):
the whole product, deployed by `setup.sh` with a real realm credential and
sealed off from everything but its own nodes, each in its own container. Two
genesis nodes and two sub-realms of real conflux nodes serve HTTP, TCP and DNS
to each other; the suite proves what the overlay carries and what it refuses,
reads the fleet's in-band telemetry, history and flows through the console,
revokes, reboots and rebuilds nodes, and drives every role -- accounts created
in the console, first sign-ins with a one-time code, demotion, disabling, reset
and deletion.
It runs here too:

```bash
ci/system/run.sh --conflux <a conflux built around the CI pair> [--keep]
```

Every check runs in a container, through `ci/run.sh` — the runner needs Docker
and nothing else, and the same script runs any check locally:

```bash
ci/run.sh node:26-trixie-slim api pnpm test
ci/run.sh node:26-trixie-slim app pnpm lint
```

The suites run on **the CI tree** (`ci/tree/`): a genesis, a parent realm and a
guardian realm, minted for tests and committed, since nothing real trusts it. A
pinned `anchord` signs only beneath its own genesis, so CI builds the pair from
anchor's source at the commit `api/proto/anchor.lock.json` names, pinned to that
tree (`ci/anchor-pair.sh`), and a conflux around it from the commit the
channel's release was built from (`ci/conflux-build.sh`). No binary is
committed, and no credential secret is needed. The same scripts run locally:

```bash
ci/anchor-pair.sh ../anchor bin                    # anchor checked out at the lock's commit
ci/conflux-build.sh ../conflux bin /tmp/conflux    # conflux at its release's commit
```

The API's e2e suite and the app's live suite stay manual: one needs `setup.sh`'s
secrets and the stack's TLS volumes, which it reads and never writes (on a shared
runner, a deployment's own), the other needs a deployed stack. The system suite
needs neither: it brings up its own, under its own names, and leaves this host's
alone.

## Status

Verified working end to end on a clean slate (teardown → `setup.sh` → `up`):

| Piece | State |
|---|---|
| `setup.sh` — secrets, PKI, BCFKS keystores, Keycloak realm rendering, credential validation | Verified, idempotent |
| Postgres — TLS enforced, plaintext rejected, pgaudit + pgcrypto, least-privilege roles | Verified healthy |
| Keycloak — strict FIPS (`BCFIPS 2.1 Approved Mode`), BCFKS TLS, realm import | Verified healthy |
| Jurisdiction profiles | Verified: `us-dod` and `uk-mod` both produce the expected Keycloak realm |
| API — `/health`, `/health/ready`, `JwtAuthGuard`, `RolesGuard` | Verified healthy against real Keycloak-issued tokens |
| `anchord` — supervised, gRPC, credential signing | Verified against the real binary, including the two things anchor does that prose gets wrong: a delegation chain verifies nothing on its own, and a credential's lifetime is the issuer's to choose -- anchor caps none, so Guardian's ninety-day node window is its own |
| Overlay — ingestion, re-adoption, sub-realms, commissioning, manifests, renewal, revocation | Verified over the HTTP routes, on the CI tree's credential with an `anchord` pinned to it |
| The delegation above — online renewal, a failing or slow traveller, offline re-issue and rejoin | Verified against a stub built from traveller's contract, on a network with no egress; issuing beneath an expired delegation, by the real-`anchord` unit specs |
| conflux — install, two members exchanging data through a genesis node, renew, reboot, revocation | Verified with conflux built from its checkout around the CI pair |
| conflux by channel — the image's release fetched and checked, the pin proven at boot, the hourly updater, `GET /conflux` | Verified by the unit specs against the CI-pinned `anchord`; the API image from conflux's `latest` in CI |
| Collector — per-node credentials | Verified: each node gets its own, and it is not its renewal bearer |
| Accounts — made, re-roled, disabled, reset and deleted in the console; each change applying at the person's next request | Verified by the system suite against a real Keycloak in strict FIPS, first sign-ins and one-time codes included |
| Login banner (AC-8) — the profile's notice on Keycloak's sign-in page in both realms, the form waiting for consent | Verified by the system suite on `us-dod`; smartcard sign-in would bypass it, see [compliance.md](docs/compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy) |
| The whole product, sealed — the CI tree's credential, conflux built from the channel release's commit around the CI pair, in the API image and on eight nodes in two sub-realms: data and its refusals, in-band telemetry, history, flows, renewal, revocation, rebuilds, every role | Verified by the system suite (`ci/system/run.sh`), on every pull request |
| `node-fips` base image | Written, opt-in, not built here (30–60 min compile) |

Run it yourself — [api/README.md](api/README.md) has the prerequisites:

```bash
cd api
pnpm test           # unit, including cases against the pinned anchord
pnpm test:e2e       # the whole stack, and conflux, against real containers
```

The e2e suite deploys a **whole Guardian** to run against: Postgres, Keycloak in
strict FIPS, the API with a real `anchord` inside it, Prometheus and the
collector, on a private docker network that **publishes nothing and has no
egress**, removed when the run ends. Postgres has no volume, so every run starts
from an empty database and the schema's one migration is applied on each one. Everything is
named `guardian-e2e-*` and labelled, so a run killed half way through is swept by
the next one.

**Everything runs on the CI tree** — `ci/tree/guardian.credentials`, offline,
with the pair in `bin/` pinned to its genesis — so what the API verifies is a
real chain, signed by the realm above, under a pinned `anchord` that refuses any
other. It never reads `secrets/guardian_credential`. Traveller is a stub built
from its contract, which the suite drives through failure, a slow answer and a
renewal, and then the deployment is handed the credential re-issued for
offline. Beside it, `conflux.e2e-spec.ts` runs three nodes on a conflux built
around the same pair, which the API image runs too.

## Layout

```
docker-compose.yml      Eight services (+ optional cloudflared), two networks, external TLS volumes
setup.sh                Standalone installer & updater: bundle, wizard, secrets, PKI, BCFKS, realm
deploy/                 Minimal scratch bundle image (docker-compose.yml, .env.example, profiles, realms)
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
bin/                    CI-built      anchord + anchorctl pinned to ci/tree, for the suites; gitignored
collector/              Dockerfile    OTLP collector, one credential per node; observed flows on to the API
prometheus/             Dockerfile    the anchor_* metrics, anchor's own names
api/
  src/anchor/           The daemon supervisor and its gRPC client
  src/conflux/          conflux's release: fetched, checked, served, kept current
  src/realm/            The overlay realm tree
  src/conflux-node/     Commissioning, manifests, renewal, revocation
  src/guardian/         The ingested realm credential, and the one outbound call
  src/crypto/           AES-256-GCM sealing, and the refusal without a key
  src/database/         Drizzle schema; drizzle/ holds incremental SQL migrations, applied at boot
  src/accounts/         People: Keycloak's accounts, changed by admins, every change recorded
  src/service-accounts/ MCP service accounts: Keycloak client_credentials, scopes, realm boundaries
  src/inventory/        The post-quantum inventory: the collector's observed flows in, risk out to auditors
  src/pki/              Certificate authorities, certificates and TLS probes, on conflux cert (docs/certificates.md)
  test/                 app.e2e-spec.ts and conflux.e2e-spec.ts; support/ brings up the stack
app/                    Next.js BFF and console
  e2e/                  the browser suite on fixtures, with its screenshots
  e2e-system/           the system suite's specs
mcp/                    NestJS 12 stateless MCP Streamable HTTP wrapper over the API (`/mcp`)
ci/
  run.sh                any check, in a container
  tree/                 the CI tree: genesis, parent and guardian realm, for tests only
  anchor-pair.sh        anchor's pair, from source, pinned to the CI tree
  conflux-build.sh      conflux, from source, around that pair
  deploy-bundle.sh      builds and validates the standalone GHCR deploy bundle image
  setup-channel.sh      whether setup.sh chooses the conflux channel it documents
  setup-otel.sh         verifies ingress/TLS validation and OTLP endpoint/CA derivation
  setup-wizard.sh       verifies standalone installer, first-install wizard, and update mode
  system/               the system suite: sealed stack, nodes, runner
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
  The console's People page creates people through Keycloak's admin API, and
  the one password the API ever handles is a temporary one, shown once and kept
  nowhere. In brokered mode the agency IdP owns them and Guardian never sees one.
  → [identity.md](docs/identity.md)

- **PBKDF2, not argon2.** Argon2 is the better algorithm and is not
  FIPS-approved. This is not negotiable by argument.
  → [fips.md](docs/fips.md#password-hashing)

- **Containers don't inherit host crypto.** On a FIPS-mode host, an image
  without FIPS modules doesn't degrade gracefully — crypto fails outright. Test
  on a FIPS host before calling the stack deployable.
  → [fips.md](docs/fips.md#containers-do-not-inherit-host-crypto)

- **FIPS 140-2 ended on 21 September 2026.** This stack pins the 140-3 provider
  (OpenSSL 3.1.2, CMVP #4985, valid to 2030).
  → [fips.md](docs/fips.md#fips-140-2-ended-on-21-september-2026)

- **A node is commissioned, never enrolled.** Guardian serves no enrolment
  route at all: an operator commissions a node in advance, its identity is drawn
  here, and they are handed one file to install with `conflux enrol`. Anonymous
  self-service enrolment is the public realm's product and the opposite of this
  one — there would be nobody to hold accountable and nothing to revoke.
  → [overlay.md](docs/overlay.md#commissioned-never-enrolled)

- **What a node does follows from where it sits.** A node in the guardian realm
  is a genesis node: publicly reachable, in the bootstrap list of every manifest,
  relaying for and collecting from everything beneath, and carrying no user data
  because nothing else is in its realm. A node in a sub-realm is a member. It is
  derived rather than accepted, so a genesis node in a sub-realm — a bootstrap
  address nothing can use — is not a thing that can be asked for.
  → [overlay.md](docs/overlay.md#what-a-node-does-follows-from-where-it-sits)

- **A node credential is never clamped to this guardian's own delegation**, and
  that is the whole argument for self-hosting. Clamping to it would hand whoever
  delegated this realm a switch that stops an operator's fleet a month after a
  billing lapse. anchor cuts rather than revokes: every anchor beneath keeps its
  credential, its address and its realm, and two anchors in one realm exchange
  data however badly the tree above them is broken. Nor, after a downgrade to
  `pathLen` 0, to a sub-realm's own delegation that nothing can renew any more:
  that sub-realm runs cut at its date rather than stopping.
  → [overlay.md](docs/overlay.md#who-renews-what)

- **Two sub-realms may use the same address range.** An address is only ever
  resolved among anchors that may exchange data, and that set is one realm — so
  the same `10.20.0.5` in two sub-realms is two addresses that never meet.
  → [overlay.md](docs/overlay.md#what-may-talk-to-what)

- **Revocation is refusing to renew.** Nothing is pushed and there is no list to
  distribute, so revocation takes effect when the current credential expires. anchor has
  something faster — a block — and guardian publishes it, but no node it
  commissions ever carries that power: a realm's admin node holds it for ten
  minutes around the operator's action, or, with console control off, an
  operator's conflux holds it on a fixed-term credential of a day at most. A
  stolen node can act on nothing.
  → [compliance.md](docs/compliance.md#9-a-revoked-node-keeps-overlay-access-until-its-credential-expires)

- **The FIPS surface got worse, and it is written down.** `anchord` signs
  credentials with ML-DSA, in Go, outside the validated OpenSSL this image links
  Node against, and it cannot be contained the way a smaller exception could be:
  these signatures *are* the control.
  → [fips.md](docs/fips.md#what-is-not-in-the-node-layer-at-all)

- **The infrastructure tier cannot read what it carries — of traffic.** A
  genesis node relays a sub-realm's circuits without being able to read them or
  send any, enforced per frame. It is not true of operational metrics: OTLP
  export leaves the daemon over the IP network and the realm policy never sees
  it. The narrower claim is the one written down.
  → [observability.md](docs/observability.md#the-privacy-claim-stated-narrowly-because-the-wide-one-is-false)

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
