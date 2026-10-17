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

Two pairs, never committed:

| | where | what for |
|---|---|---|
| pinned `anchord` and lockdown `anchorctl` | `../bin/` | the image a deployment runs; from anchor's `make release` or its `shelf` release ([docs/deployment.md](../docs/deployment.md)) |
| the same pair, **unpinned** | `bin/` | every test suite, which mints a throwaway genesis a pinned `anchord` refuses. `pnpm anchor:build`, from the anchor checkout beside this repository at the commit `proto/anchor.lock.json` names |
| `anchord` pinned to a test run's genesis | the e2e's own scratch directory | the API image `pnpm test:e2e` deploys, so it signs under a pin as production's does: `node scripts/anchor-build.mjs --pin <realm id> <out>`, relinked from the same checkout, which needs Go on the host |

## Tests

```bash
pnpm exec jest                    # unit, including src/anchor/anchor.client.spec.ts against a real anchord (needs bin/)
pnpm test:e2e                     # the whole stack on a private network with no egress, and conflux
pnpm test:e2e -- -t '<describe>'  # one area
E2E_KEEP=1 pnpm test:e2e          # leave guardian-e2e-* up to inspect; the next run sweeps them
```

The e2e suite needs `../secrets/` and the stack's TLS volumes
(`./setup.sh --no-start` stages both), Docker, `bin/`, and for
`test/conflux.e2e-spec.ts` a conflux checkout with `bin/conflux` (`CONFLUX_SRC`,
default `../../conflux`). It mints its own realm credential, never reads
`secrets/guardian_credential`, and renews against a stub built from traveller's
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
