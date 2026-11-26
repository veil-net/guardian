# Guardian API

The NestJS 12 resource server behind the console: OIDC bearer tokens from
Keycloak checked by `JwtAuthGuard` and `RolesGuard`, Postgres through Drizzle,
and an `anchord` it supervises as a signer over a `0600` Unix socket. What it
does and why is in [docs/architecture.md](../docs/architecture.md) and
[docs/overlay.md](../docs/overlay.md).

Run commands the way CI does, in a container, from the repository root:
`ci/run.sh node:26-trixie-slim api <command>`. Host-side commands need
`pnpm install --frozen-lockfile` here first.

## The anchor binaries

The image takes them out of conflux: the newest release of its channel
(`CONFLUX_CHANNEL`, `latest` or `dev-latest`, which `setup.sh` reads off the
branch), or a conflux handed over (`local`). Each build carries the pinned
`anchord` and the lockdown `anchorctl`; the image checks both and keeps them in
`/opt/conflux`, and `src/conflux/` proves at boot that the `anchord` is pinned to
this guardian's genesis, serves every build at `GET /conflux`, and moves onto a
newer release of the channel within the hour (`GUARDIAN_CONFLUX_UPDATES`)
([docs/deployment.md](../docs/deployment.md#conflux-and-the-anchor-pair)). There
is no unpinned build anywhere.

## Tests

A pinned `anchord` issues only beneath its own genesis, so the suites run on the
CI tree ([docs/ci.md](../docs/ci.md#the-ci-tree)): the pair in `../bin/`, built
from anchor's source pinned to it (`ci/anchor-pair.sh`), and its credential,
`ci/tree/guardian.credentials` (or `GUARDIAN_TEST_CREDENTIAL`), offline and
committed since nothing real trusts it. Without either they fail rather than
skip (`src/testing/credential.ts`).

```bash
pnpm test                                             # unit, including cases against the pinned anchord
pnpm test src/accounts                                # one area
pnpm exec tsc --noEmit -p tsconfig.json               # the types of everything, the specs and the e2e suite included, as CI checks them
pnpm test:e2e                                         # the whole stack on a private network with no egress, and conflux
pnpm test:e2e test/app.e2e-spec.ts -t '(realms|nodes) '   # one area, with the describes it builds on
E2E_KEEP=1 pnpm test:e2e                              # leave guardian-e2e-* up to inspect; the next run sweeps them
```

Jest runs under `--experimental-vm-modules` (the `test` scripts set it): NestJS 12
ships as ESM only. The [migration guide](https://docs.nestjs.com/migration-guide)
asks for Node 24.9 or later, which is needed but not enough: without the flag,
Jest 30 fails every suite at its first import of `@nestjs/common` ("Must use
import to load ES Module"), on Node 26 too. So a bare `pnpm exec jest` fails, and
so does a Node older than 24.9.

The e2e suite needs `../secrets/` and the stack's TLS volumes
(`./setup.sh --no-start` stages both), Docker, `../bin/`, and a conflux checkout
(`CONFLUX_SRC`, default `../../conflux`) whose `bin/conflux` carries that same
pair: the API image is built from it as a local conflux, and
`test/conflux.e2e-spec.ts` runs it on its machines. `ci/conflux-build.sh
../conflux bin ../conflux/bin/conflux`, from the repository root, builds one. It
runs on the CI tree's credential (unsigned fields changed in the run's own
copy), never reads `secrets/guardian_credential`, and renews against a stub
built from traveller's contract (`test/support/traveller-stub.mjs`). It writes
nothing into the checkout: the API image is built from a copy of `api/` in the
run's own directory (a `guardian-e2e-*` one in the temp directory, which the
run, or the next, removes), with that conflux in the copy's `conflux-local/`, so a
conflux `setup.sh --conflux` put in this one stays as it was. Everything it
builds or starts is named `guardian-e2e-*`; `setup.sh`'s secrets and TLS volumes
are mounted read-only.

## The anchor contract

`proto/` is a verbatim copy of what guardian uses of anchor's `proto/` — the
Credentials service the signer answers, the Lifecycle and Node services the
admin nodes are driven through, and the common types they share — recorded in
`proto/anchor.lock.json`.
`src/anchor/gen/` is generated from it and committed.

```bash
pnpm proto:sync    # copy from ../../anchor (or ANCHOR_REPO) and rewrite the lock
pnpm proto         # regenerate src/anchor/gen with the pinned protoc
pnpm proto:check   # fail if the copy, the lock or the generated client drifted
```

## Schema

One migration, `drizzle/0000_initial_schema.sql`, applied at start. Guardian is
in development and keeps no upgrade path: a change to `src/database/schema.ts`
regenerates it, and a database built by an earlier schema is started over
([deployment.md](../docs/deployment.md#upgrades)).

```bash
rm -rf drizzle && pnpm db:generate initial_schema
```
