# Guardian

Guardian is a self-hosted control plane packaged as a Docker Compose stack for
defence and government environments targeting US DoD, Australian ISM, and UK
NCSC baselines. All infrastructure components use permissive open-source
licences (Apache 2.0, MIT, PostgreSQL) with no paid tiers, paired with VeilNet's
`conflux` binary (which embeds the `anchord` daemon and `anchorctl`).

Each deployment manages its own subtree of an overlay realm tree. Guardian holds
the realm's private key locally, delegates sub-realms beneath it, commissions
nodes, and renews their credentials — so your fleet continues operating even if
the upstream delegation link is lost.

```
keycloak 26.8.4   OIDC issuer, strict FIPS, x509 CAC/PIV, brokered or standalone
postgres 18.7     stock upstream + pgaudit + pgcrypto, TLS enforced
api               NestJS 12 — OIDC resource server; overlay realms and nodes
  ├── anchord     extracted from conflux; supervised child over a 0600 Unix socket
  │               (signs credentials; no network listener, no peers)
  └── admin nodes one anchord per realm (credentials off): queries member telemetry
                  in-band and applies temporary 10-minute operator actions (blocks,
                  compartments, subnets)
app               Next.js 16 — backend-for-frontend, httpOnly session cookies
mcp               NestJS 12 — MCP Streamable HTTP wrapper over the API (`/mcp`)
collector         OpenTelemetry Collector — OTLP/gRPC, one credential per node
prometheus 3.17   anchor_* metrics under anchor's native metric names
```

## Documentation

| Document | Contents |
|---|---|
| **[docs/architecture.md](docs/architecture.md)** | Stack topology, component choices, licence summary, trust boundaries |
| **[docs/compliance.md](docs/compliance.md)** | Control mapping across US DoD, AU ISM, and UK NCSC; jurisdiction profiles; known gaps; evidence collection |
| **[docs/fips.md](docs/fips.md)** | FIPS 140-3 architecture without commercial subscriptions, FIPS 140-2 sunset, container crypto isolation |
| **[docs/identity.md](docs/identity.md)** | Brokered vs standalone modes, operator tiers, OIDC clients, smartcard setup, break-glass admin |
| **[docs/deployment.md](docs/deployment.md)** | Host prerequisites, first install, updates, air-gapped install, verification, backup and restore |
| **[docs/kubernetes.md](docs/kubernetes.md)** | Deploying Guardian on Kubernetes with the [`charts/guardian/`](charts/guardian/) Helm chart and cert-manager |
| **[docs/overlay.md](docs/overlay.md)** | Realm hierarchy, delegation tiers, renewal boundaries, operator workflow |
| **[docs/observability.md](docs/observability.md)** | In-band telemetry, OTLP export, retention, and privacy boundaries |
| **[docs/certificates.md](docs/certificates.md)** | Certificate authorities, post-quantum certificates, and TLS probes via `conflux cert` |
| **[docs/mcp.md](docs/mcp.md)** | MCP server (`/mcp`), service accounts, capability/realm scopes, sub-realm-scoped accounts |
| **[docs/contracts/guardian-node.md](docs/contracts/guardian-node.md)** | Shared manifest and renewal contract between `guardian` and `conflux` |

Start with `architecture.md` and `deployment.md`. For accreditation packages,
also read `compliance.md` (especially the known-gaps register) and `fips.md`.

## Quick start

You do not need to clone this repository or sign in to GHCR to deploy Guardian.
Download `setup.sh` into a deployment directory and point it at your Guardian
realm credential:

```bash
curl -fsSLO https://raw.githubusercontent.com/veil-net/guardian/main/setup.sh
chmod +x setup.sh
./setup.sh --credential /path/to/guardian.credentials
```

On first install, `setup.sh` asks whether to deploy with **Docker Compose** or
**Kubernetes** (or pass `--target docker|k8s`), with no repository clone needed
for either target:

- **Docker Compose:** extracts `docker-compose.yml` and the deployment templates
  from the published `ghcr.io/veil-net/guardian/deploy` bundle image, creates
  `./secrets/` (`0700`), validates and installs your credential, walks you
  through the required settings interactively, pulls the published GHCR images,
  and starts the stack.
- **Kubernetes (Helm + existing cert-manager):** requires only `kubectl` and
  `helm` (no local Docker daemon), auto-discovers files placed in `./secrets/`,
  writes a zero-secret `./secrets/values.yaml` (`0600`), creates/reconciles all
  Secrets directly via `kubectl` (preserving existing keys on upgrades), and
  deploys `oci://ghcr.io/veil-net/guardian/charts/guardian` via `helm upgrade
  --install`. See [docs/kubernetes.md](docs/kubernetes.md).

On subsequent runs (when `secrets/.env` or `secrets/values.yaml` already
exists), `setup.sh` auto-detects the deployment target and runs in update mode:
existing secrets and valid settings are preserved without `--force`, only
missing or invalid settings/files are prompted, and the stack is upgraded. For
unattended or CI installs, pass `--non-interactive` (or run with non-TTY
stdin/stdout). To build images locally from a repository checkout instead of
pulling from GHCR (Docker Compose only), pass `--build`.

`conflux` (along with its embedded `anchord` daemon) is bundled inside the
published API image (via `conflux`'s `latest` production release, or `dev-latest`
with `--channel dev-latest`) and pinned to the genesis your credential descends
from. The API verifies the pin at boot, serves platform `conflux` builds to
nodes, and checks hourly for newer releases on that channel unless
`GUARDIAN_CONFLUX_UPDATES=off`. See
[deployment.md](docs/deployment.md#conflux-and-the-anchor-pair).

All local deployment configuration lives under `secrets/` (`secrets/.env` and
generated secrets for Docker Compose; `secrets/values.yaml` and
`secrets/k8s.env` alongside cluster Secrets `<fullname>-secrets` for
Kubernetes), so backing up `secrets/` (and your Kubernetes Secrets when on K8s)
alongside your PostgreSQL dump covers the full deployment. To change a setting
later, edit `secrets/.env` (Docker) or `secrets/values.yaml` (Kubernetes) and
re-run `./setup.sh`. For Cloudflare Tunnel published-application TLS settings
(`Use HTTP/2 to origin`, `CA Pool`, `Origin Server Name`, and the per-domain
**Network → gRPC** toggle) and outbound TCP 7844, see
[docs/deployment.md#through-a-cloudflare-tunnel](docs/deployment.md#through-a-cloudflare-tunnel)
and [docs/kubernetes.md#routing-and-ingress](docs/kubernetes.md#routing-and-ingress).

**FIPS Node base (opt-in).** By default, Node services use stock Node so any
host can build or run the stack quickly. To run Node crypto inside a
CMVP-validated FIPS 140-3 module, build the FIPS base image separately (30–60
minutes to compile OpenSSL and Node from source) and reference it via
`NODE_BASE` in `secrets/.env`:

```bash
./build-node-fips.sh --tag registry.example/node-fips:24.24.0 --push
# NODE_BASE=registry.example/node-fips:24.24.0
```

Keycloak runs in strict FIPS mode regardless of `NODE_BASE`. See
[fips.md](docs/fips.md).

After the stack is running, complete the post-install steps in
[deployment.md](docs/deployment.md#after-first-run) — in particular, **replace
and disable the bootstrap admin**.

## CI and testing

Pull requests against `main` run `.github/workflows/ci.yml`: API build and unit
tests, MCP unit tests, console typecheck and Playwright browser tests (inside
Playwright's Docker image), `setup.sh`/compose/Caddy validation, all container
image builds, and the sealed system test suite (`ci/system/run.sh`). Lint,
formatting, and ShellCheck checks run locally before opening a PR. See
[docs/ci.md](docs/ci.md) for details.

The system suite (`ci/system/run.sh`) deploys an isolated stack with real
conflux nodes across two genesis nodes and two sub-realms, exercising overlay
routing, in-band telemetry, OTLP history and flows, revocation, reboots, and
operator role workflows:

```bash
ci/system/run.sh --conflux <path-to-ci-conflux> [--keep]
```

Package checks run inside containers via `ci/run.sh` (requiring Docker only):

```bash
ci/run.sh node:26-trixie-slim api pnpm test
ci/run.sh node:26-trixie-slim app pnpm lint
```

Automated suites run against `anchor`'s prebuilt `dev-latest` binaries fetched
from `veil-net/anchor-public-releases` (zero access to `veil-net/anchor` source code)
under an offline delegated test guardian credential (`GUARDIAN_TEST_CREDENTIAL`,
pinned to the single production genesis):

```bash
ci/anchor-pair.sh bin                              # dev-latest from veil-net/anchor-public-releases
ci/conflux-build.sh ../conflux bin /tmp/conflux    # conflux at its release commit
```

## Status

| Component | Status |
|---|---|
| `setup.sh` — bundle extraction, wizard, secrets, PKI, BCFKS keystores, Keycloak realm rendering | Verified, idempotent |
| Postgres — TLS enforced, plaintext rejected, `pgaudit` + `pgcrypto`, least-privilege roles | Verified |
| Keycloak — strict FIPS (`BCFIPS 2.1 Approved Mode`), BCFKS TLS, realm import | Verified |
| Jurisdiction profiles (`us-dod`, `au-ism`, `uk-mod`) | Verified |
| API — `/health`, `/health/ready`, `JwtAuthGuard`, `RolesGuard` | Verified against Keycloak tokens |
| `anchord` — supervised gRPC signer, delegation validation, 90-day node credential cap | Verified against real binary |
| Overlay — realm ingestion, sub-realms, commissioning, manifests, renewal, revocation | Verified over HTTP routes |
| Upstream delegation — online renewal, failure handling, offline rotation | Verified against upstream stub |
| `conflux` — install, peer traffic through genesis nodes, renewal, reboot, revocation | Verified end to end |
| `conflux` updates — channel release verification, genesis pin check, hourly updater, `GET /conflux` | Verified in unit tests and CI |
| Collector — per-node credentials and flow ingestion | Verified |
| Operator accounts — create, role change, disable, reset, delete, first-login TOTP | Verified in system suite |
| Login banner (AC-8) — consent banner on both Keycloak realms | Verified in system suite (smartcard caveat in [compliance.md](docs/compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy)) |
| Sealed system suite (`ci/system/run.sh`) | Runs on every pull request |
| `node-fips` base image | Supported (opt-in; 30–60 min build) |

Run API tests locally (see [api/README.md](api/README.md) for prerequisites):

```bash
cd api
pnpm test           # unit tests, including pinned anchord specs
pnpm test:e2e       # full containerized stack + conflux against an isolated network
```

The API e2e suite brings up Postgres, Keycloak (strict FIPS), API (`anchord`),
Prometheus, and the collector on a private Docker network with no published
ports and no egress, applying all schema migrations cleanly on every run. It
uses `GUARDIAN_TEST_CREDENTIAL` (a delegated test credential matching the
single production genesis pinned by `dev-latest` and `latest`; falling back to
`ci/tree/guardian.credentials` for unpinned/custom-pin trees) with a stubbed
upstream delegation service (`test/support/traveller-stub.mjs`) and never reads
`secrets/guardian_credential`.

## Layout

```
docker-compose.yml      Eight services (+ optional cloudflared), two networks, external TLS volumes
setup.sh                Standalone installer & updater: bundle, wizard, secrets, PKI, BCFKS, realm
deploy/                 Minimal scratch bundle image (docker-compose.yml, .env.example, profiles, realms)
profiles/               us-dod.env | au-ism.env | uk-mod.env
node-fips/              FIPS-capable Node base image (opt-in)
build-node-fips.sh      Builds, verifies, and pushes the FIPS Node base
keycloak/
  Dockerfile            Upstream Keycloak + BC-FIPS jars, strict FIPS
  entrypoint.sh         Secret-file resolution, fail-closed FIPS check
  realms/               brokered.json | standalone.json (templates)
  scripts/              configure-x509.sh — CAC/PIV/smartcard setup
postgres/
  Dockerfile            Stock PostgreSQL + pgaudit
  conf/                 postgresql.conf, pg_hba.conf
  init/                 Database, role, and extension bootstrap
bin/                    Fetched dev-latest anchord + anchorctl for tests (gitignored)
collector/              Dockerfile    OTLP collector with per-node auth; forwards observed flows, probe summaries, refusals, and anchor.data.op records to API
prometheus/             Dockerfile    anchor_* metrics store
api/
  src/anchor/           anchord supervisor and gRPC client
  src/conflux/          conflux release fetch, verification, serving, and hourly updater
  src/realm/            Overlay realm tree
  src/conflux-node/     Commissioning, manifests, renewal, revocation
  src/guardian/         Realm credential ingestion and upstream delegation renewal
  src/crypto/           AES-256-GCM field sealing
  src/database/         Drizzle schema; drizzle/ holds incremental SQL migrations applied at boot
  src/accounts/         Keycloak operator account management and audit logging
  src/service-accounts/ MCP service accounts (Keycloak client_credentials, scopes, realm boundaries)
  src/inventory/        Post-quantum traffic inventory and risk classification
  src/pki/              Certificate authorities, certificates, and TLS probes (docs/certificates.md)
  test/                 app.e2e-spec.ts and conflux.e2e-spec.ts
app/                    Next.js BFF and console
  e2e/                  Playwright browser suite on fixtures with screenshot baselines
  e2e-system/           System suite specs
mcp/                    NestJS 12 stateless MCP Streamable HTTP wrapper over the API (`/mcp`)
ci/
  run.sh                Containerized command runner
  tree/                 Test realm tree (genesis, parent, and guardian realm)
  anchor-pair.sh        Fetches verified anchord/anchorctl from veil-net/anchor-public-releases
  conflux-build.sh      Builds conflux around the fetched anchor pair
  deploy-bundle.sh      Validates publish.yml, deploy/Dockerfile bundle, compose, and icon parity
  setup-channel.sh      Tests setup.sh conflux channel selection
  setup-otel.sh         Tests ingress/TLS validation and OTLP endpoint/CA derivation
  setup-wizard.sh       Tests standalone installer, first-install wizard, and update mode
  system/               Sealed full-stack system suite
docs/                   Documentation indexed above
```

## Key design decisions

- **PostgreSQL instead of MongoDB.** Community MongoDB lacks encryption at rest
  and audit logging, and the DISA STIG applies only to the commercial Enterprise
  Advanced edition. Keycloak also requires a relational database; PostgreSQL
  JSONB covers document storage where needed.
  → [architecture.md](docs/architecture.md#database-stock-postgresql)

- **No locally managed passwords in the API.** Keycloak owns all operator
  credentials. Creating an account from the console calls Keycloak's admin API
  and returns a one-time temporary password that the API never stores. In
  brokered mode, the agency IdP owns all credentials.
  → [identity.md](docs/identity.md)

- **PBKDF2 rather than Argon2.** Argon2 is not FIPS-approved, so Keycloak uses
  PBKDF2-SHA512 to meet FIPS 140-3 requirements.
  → [fips.md](docs/fips.md#password-hashing)

- **Containers do not inherit host crypto.** On a FIPS-mode host, a container
  without its own userspace FIPS provider fails cryptographic calls at runtime
  rather than falling back silently. Test on a FIPS-mode host before accrediting.
  → [fips.md](docs/fips.md#containers-do-not-inherit-host-crypto)

- **FIPS 140-2 expired on 21 September 2026.** The FIPS Node base pins OpenSSL
  3.1.2 (CMVP #4985, FIPS 140-3, valid through 2030).
  → [fips.md](docs/fips.md#fips-140-2-ended-on-21-september-2026)

- **Pre-commissioned nodes (no self-enrolment).** Operators commission each node
  in advance and install its signed manifest via `conflux enrol`. Guardian does
  not expose an anonymous enrolment endpoint so every node has an accountable
  owner and can be revoked.
  → [overlay.md](docs/overlay.md#commissioned-never-enrolled)

- **Node role derived from realm placement.** Nodes in the guardian realm are
  genesis/relay nodes (listed as bootstrap relays in manifests); nodes in
  sub-realms are member nodes. Deriving the role from the realm prevents invalid
  sub-realm genesis configurations.
  → [overlay.md](docs/overlay.md#what-a-node-does-follows-from-where-it-sits)

- **Node credentials are not clamped to Guardian's upstream delegation.** If the
  upstream link expires or is severed, existing sub-realms and nodes continue
  communicating normally until their own credentials expire; only new issuance
  under the expired link pauses.
  → [overlay.md](docs/overlay.md#who-renews-what)

- **Overlapping address ranges across sub-realms.** Overlay IP addresses are
  scoped to a single realm, so two sub-realms can safely reuse the same CIDR
  (for example, `10.20.0.5`) without conflict.
  → [overlay.md](docs/overlay.md#what-may-talk-to-what)

- **Expiry-based revocation with temporary admin blocks.** Revoking a node stops
  renewal, taking effect when its current credential expires (at most 90 days).
  For immediate isolation, an operator can issue a block via the realm's
  short-lived admin node (or a temporary CLI control credential when
  `GUARDIAN_CONSOLE_CONTROL=off`). Commissioned member nodes never carry admin
  capabilities.
  → [compliance.md](docs/compliance.md#9-a-revoked-node-keeps-overlay-access-until-its-credential-expires)

- **Credential signing (`anchord`) is outside the FIPS OpenSSL module.**
  `anchord` signs ML-DSA credentials in Go (`crypto/mldsa`), outside Node's
  OpenSSL FIPS provider. This exception is documented explicitly in the FIPS
  assessment.
  → [fips.md](docs/fips.md#what-is-not-in-the-node-layer-at-all)

- **Genesis nodes cannot inspect overlay traffic, but telemetry leaves over IP.**
  Genesis nodes relay encrypted sub-realm frames without being able to read or
  inject traffic. OTLP telemetry, however, is exported over IP directly to the
  collector outside the overlay policy boundary.
  → [observability.md](docs/observability.md#privacy-boundaries)

## Licence position

All infrastructure components use Apache 2.0, MIT, or the PostgreSQL licence,
with no copyleft dependencies or paid tiers. The bundled `conflux` release (and
its embedded `anchord`/`anchorctl` binaries) is a proprietary VeilNet component.
See the full table in [architecture.md](docs/architecture.md#licence-position).

## Scope

Guardian provides the container stack; the deployer is responsible for host
hardening (FIPS-mode kernel, encrypted volumes, NTP time sync, PKI trust, and
SIEM log shipping). See the boundary table in
[deployment.md](docs/deployment.md#scope-boundary).
