# Guardian API

NestJS 12 resource server backing the Guardian console: validates Keycloak OIDC
bearer tokens via `JwtAuthGuard` and `RolesGuard`, persists state in PostgreSQL
through Drizzle ORM, and supervises `anchord` over a `0600` Unix socket for
credential signing. See [docs/architecture.md](../docs/architecture.md) and
[docs/overlay.md](../docs/overlay.md) for architecture details.

To run commands inside the same container image used by CI (from the repository
root):

```bash
ci/run.sh node:26-trixie-slim api <command>
```

Host-side commands require `pnpm install --frozen-lockfile` in `api/` first.

## Anchor binaries

The API image extracts `anchord` and `anchorctl` from `conflux`: either the
configured release channel (`CONFLUX_CHANNEL=latest` or `dev-latest`) or a
locally supplied archive (`CONFLUX_CHANNEL=local`). The image verifies the
release checksums and stores the binaries in `/opt/conflux`. At boot,
`src/conflux/` verifies that `anchord` is pinned to this deployment's genesis
realm, serves platform builds via `GET /conflux`, and checks hourly for newer
releases on the configured channel unless `GUARDIAN_CONFLUX_UPDATES=off` (see
[docs/deployment.md](../docs/deployment.md#conflux-and-the-anchor-pair)). All
builds are pinned to a genesis realm.

## Tests

Because `anchord` only signs beneath its compiled-in genesis pin, automated test
suites fetch `anchor`'s prebuilt `dev-latest` pair from public `veil-net/anchor-public-releases`
into `../bin/` (`ci/anchor-pair.sh`, no token required)
only — never `veil-net/anchor` source) and run under a matching offline delegated
test guardian credential (`GUARDIAN_TEST_CREDENTIAL`). If either is missing, tests
fail explicitly rather than skipping (`src/testing/credential.ts`).

```bash
pnpm test                                                # unit tests (including pinned anchord specs)
pnpm test src/accounts                                   # single module
pnpm exec tsc --noEmit -p tsconfig.json                  # full typecheck (app, specs, and e2e)
pnpm test:e2e                                            # containerized full stack + conflux
pnpm test:e2e test/app.e2e-spec.ts -t '(realms|nodes) '  # targeted e2e area
E2E_KEEP=1 pnpm test:e2e                                 # keep guardian-e2e-* containers for debugging
```

Jest runs with `--experimental-vm-modules` (configured in `package.json`
scripts) because NestJS 12 is ESM-only. Node 24.9+ is required; invoking a bare
`pnpm exec jest` without the flag fails on `@nestjs/common` imports.

### E2E prerequisites

`pnpm test:e2e` requires:
- `../secrets/` and external TLS volumes staged via `./setup.sh --no-start` (mounted read-only)
- Docker
- `../bin/` (`ci/anchor-pair.sh bin`) and a `conflux` checkout (`CONFLUX_SRC`, default `../../conflux`) whose `bin/conflux` embeds that pair (`ci/conflux-build.sh ../conflux bin ../conflux/bin/conflux`)
- `GUARDIAN_TEST_CREDENTIAL` pointing to a matching offline delegated test guardian credential (`pathLen >= 2`)

The suite uses `GUARDIAN_TEST_CREDENTIAL` (never `secrets/guardian_credential`)
and stubs the upstream realm-delegation service (`test/support/traveller-stub.mjs`).
To avoid modifying `api/conflux-local/` in the working tree, each run copies
`api/` into a temporary `guardian-e2e-*` directory (cleaned up on exit or at the
start of the next run) and builds the test API image from there.

## Anchor protobuf contract

`proto/` mirrors the subset of `anchor`'s protobuf definitions used by Guardian
(Credentials, Lifecycle, Node, and shared types), pinned in
`proto/anchor.lock.json`. Generated TypeScript clients are committed under
`src/anchor/gen/`.

```bash
pnpm proto:sync    # sync from ../../anchor-public-releases, ../../anchor-releases, or ../../anchor (or ANCHOR_REPO) and update anchor.lock.json
pnpm proto         # regenerate src/anchor/gen with pinned protoc
pnpm proto:check   # verify proto files, lockfile, and generated code are in sync
```

## Database schema

Schema changes are stored as incremental Drizzle SQL migrations under `drizzle/`
and applied automatically at API startup so existing deployments upgrade in
place without resetting the database
([deployment.md](../docs/deployment.md#upgrades)).

```bash
pnpm db:generate <migration_name>
```
