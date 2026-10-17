# Guardian API

The NestJS 11 resource server behind the console: OIDC bearer tokens from
Keycloak checked by `JwtAuthGuard` and `RolesGuard`, Postgres through Drizzle,
and an `anchord` it supervises as a signer over a `0600` Unix socket. What it
does and why is in [docs/architecture.md](../docs/architecture.md) and
[docs/overlay.md](../docs/overlay.md).

Run commands the way CI does, in a container, from the repository root:
`ci/run.sh node:24-trixie-slim api <command>`. Host-side commands need
`pnpm install --frozen-lockfile` here first.

## The anchor binaries

One pair, never committed: the production-pinned `anchord` and lockdown
`anchorctl` in `../bin/`, from anchor's `make release` or its `shelf` release
([docs/deployment.md](../docs/deployment.md)). The image a deployment runs bakes
it in, and every suite runs it — there is no unpinned build.

## Tests

A pinned `anchord` issues only beneath its own genesis, so the suites sign
beneath a realm credential under it: `guardian.credentials` at the repository
root (or `GUARDIAN_TEST_CREDENTIAL`), the dedicated offline credential the
maintainers hold, gitignored and never a deployment's. Without it, or without
`../bin/`, they fail rather than skip (`src/testing/credential.ts`).

```bash
pnpm exec jest                                        # unit, including cases against the pinned anchord
pnpm test:e2e                                         # the whole stack on a private network with no egress, and conflux
pnpm test:e2e test/app.e2e-spec.ts -t '(realms|nodes) '   # one area, with the describes it builds on
E2E_KEEP=1 pnpm test:e2e                              # leave guardian-e2e-* up to inspect; the next run sweeps them
```

The e2e suite needs `../secrets/` and the stack's TLS volumes
(`./setup.sh --no-start` stages both), Docker, `bin/`, and for
`test/conflux.e2e-spec.ts` a conflux checkout with `bin/conflux` (`CONFLUX_SRC`,
default `../../conflux`). It runs on the given `guardian.credentials` (unsigned
fields changed in the run's own copy), never reads `secrets/guardian_credential`,
and renews against a stub built from traveller's
contract (`test/support/traveller-stub.mjs`). Everything it builds or starts is
named `guardian-e2e-*`.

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
