# Guardian

A self-hosted control plane, deployed as a Docker Compose stack, built to be
deployable into defence and government environments under US DoD, Australian
ISM, and UK NCSC baselines — using only permissively licensed open-source
components with no paid tier anywhere in the stack.

```
keycloak 26.7.1   OIDC issuer, strict FIPS, x509 CAC/PIV, brokered or standalone
postgres 18.6     stock upstream + pgaudit + pgcrypto, TLS enforced
api               NestJS 11 on FIPS Node — OIDC resource server
app               Next.js 16 — backend-for-frontend, httpOnly cookies

profile: veilnet  (only when the deployment has been enrolled)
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
| **[docs/veilnet.md](docs/veilnet.md)** | The leaf node, STUN/TURN, the guardian bundle, conflux credentials |

New to the project? Read `architecture.md`, then `deployment.md`.
Preparing an accreditation package? Read `compliance.md` and `fips.md`, and pay
attention to the known-gaps register.

## Quick start

```bash
# 1. FIPS Node base — compiles OpenSSL and Node from source, 30-60 minutes.
#    Needed once, not per deploy.
docker build -t guardian/node-fips:24.19.0 ./node-fips

# 2. Secrets, internal PKI, BCFKS keystores, realm rendering.
#    Add --bundle ./guardian-bundle.b64 to join VeilNet — see docs/veilnet.md.
./setup.sh --profile us-dod --mode standalone

# 3. Up.
docker compose up -d --build
```

For local development, skip step 1 and set `NODE_BASE=node:24-bookworm-slim` in
`.env`.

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
| API — `/health`, `/health/ready`, `JwtAuthGuard`, `RolesGuard` | Verified healthy, **24/24 e2e assertions pass** |
| `app` Dockerfile | Builds clean |
| `node-fips` base image | Written, not yet built here (30–60 min compile) |
| VeilNet — leaf node, `transmat`, conflux credentials | Verified: **10/10 assertions** against a real nats-server 2.14.5 |
| VeilNet — coturn config | Verified: boots, TLS listeners up, ciphers applied |

Run the auth test yourself against a live stack:

```bash
docker compose up -d postgres keycloak api
./scripts/e2e-auth-test.sh
```

It provisions three short-lived Keycloak clients, asserts on the real token
path, and removes them again on exit — including on failure.

The VeilNet half needs neither a stack nor an enrolment:

```bash
cd api && pnpm run build && cd ..
./scripts/e2e-veilnet-test.sh
```

**Not yet wired: the frontend.** `app/` is still the generated Next.js scaffold
and needs its OIDC callback route and session cookie handling before the BFF is
functional. Bring the stack up as `postgres keycloak api` until then.

## Layout

```
docker-compose.yml      Six services, two networks, external TLS volumes
setup.sh                Secrets, PKI, BCFKS keystores, realm, guardian bundle
profiles/               us-dod.env | au-ism.env | uk-mod.env
node-fips/              FIPS-capable Node base image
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
api/                    NestJS OIDC resource server, and `transmat`
app/                    Next.js BFF
scripts/                e2e-auth-test.sh, e2e-veilnet-test.sh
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

- **A conflux client holds no NATS credential.** It presents a token, and the
  API answers the server's authorization callout with a user JWT good for that
  one connection. Revoking is a row, and it bites when the client next connects.
  → [veilnet.md](docs/veilnet.md#conflux-credentials)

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
