# CI, branches and the CI tree

## Branches

One long-lived branch, and every change reaches it the same way:

| Branch | Takes | A merge |
|---|---|---|
| `main` | a pull request from a feature or maintenance branch cut from `main` | publishes nothing; `main` is what `setup.sh` deploys |

1. Cut a branch from an up-to-date `main`, do the work, and open its pull request against
   `main`, the default branch. `ci.yml` runs in full on it.
2. The owner merges it when it is green. Nobody else merges into `main` unless the owner says
   so for that pull request.
3. `main` is deployed with `setup.sh`, at a commit and a moment the owner chooses: a merge
   deploys nothing.

Nothing is built or published automatically by a merge. Container images are published to GitHub
Container Registry (`ghcr.io/veil-net/guardian/<service>:<tag>`) only when dispatched by hand on
`main` via [`.github/workflows/publish.yml`](../.github/workflows/publish.yml) — all eight stack
images (`api`, `app`, `mcp`, `caddy`, `keycloak`, `postgres`, `collector`, `prometheus`) plus the
minimal `deploy` bundle image (`deploy/Dockerfile`, carrying `docker-compose.yml`, `.env.example`,
`profiles/`, and `keycloak/realms/` for standalone `setup.sh` installs), each pushed by digest,
verified, attested with `actions/attest-build-provenance`, and then tagged. The conflux they run
and serve is conflux's `latest`, the production release, unless the run names `dev-latest`
([deployment.md](deployment.md)).

**Nothing is pushed to `main` directly.** It moves by a pull request's merge and nothing else.

**Database schema changes apply incrementally.** Schema changes ship as additive Drizzle migrations under `api/drizzle/` (`0000_initial_schema.sql`, `0001_fallback_gateway.sql`, ...) that run in place at API startup without resetting the database ([deployment.md](deployment.md#upgrades)).

**guardian follows what anchor and conflux have released.** `main` is deployed, so it takes
only an anchor that anchor has released: the contract in `api/proto/`, and the lock that names
its commit (`pnpm proto:sync`, `pnpm proto`), are synced from the commit anchor's `latest`
release was built from, and a pull request whose lock names a commit that release does not
hold fails. Ask anchor's owner for a release first, then guardian. The conflux it builds, tests and deploys with is
`latest`, which carries anchor's `latest`. `dev-latest`, pinned to the dev genesis, is used
only where the owner names it: `setup.sh --channel dev-latest`, or a run of `ci.yml` started
by hand with `channel: dev-latest`.

**[`branch-flow.yml`](../.github/workflows/branch-flow.yml) holds the branch to that**
(`.github/scripts/branch-flow.sh`), on every pull request:
- one from a fork fails, whatever its base: `ci.yml` runs nothing for a fork's, and a skipped
  required check counts as passing;
- one into any base but `main` fails;
- one locked to an anchor commit anchor's `latest` release does not hold fails. It asks GitHub with the
  organisation's anchor read App, as `ci.yml`'s `anchor` job does;
- one whose base was just moved fails until it is pushed again, or closed and reopened: `ci.yml`
  does not run on an edit, so it has not run since the move. A later edit that runs
  `branch-flow` again (a title, say) lifts that, so push first.

It is a workflow of its own because it runs on `edited` too, which is what moving a pull
request's base fires, and an edit should cost a checkout and one question to GitHub (where the
locked anchor stands) rather than the suite. It runs on `pull_request_target`, so the workflow
and the script that judge a pull request are its base branch's, never the pull request's own
copies, which it could rewrite to pass: nothing of the
pull request is checked out or run, and its head is read as data, its commit for the anchor
lock in it.

**A change to `branch-flow` judges nothing until `main` holds it.** `pull_request_target` reads
the workflow and the script from the base, so the pull request that changes them is judged by
the copies it replaces, and every pull request after its merge by the new ones. Where that fails
a pull request by a rule that is going, `.github/scripts/branch-flow.sh` from the pull request's
own tree gives the verdict by hand, in a checkout that holds its head commit, with the pull
request's values as the script's header shows and `ANCHOR_TOKEN`, a token that can read anchor;
it goes in the pull request.

**Branch protection on `main`:** require a pull request, require `ci.yml`'s checks and
`branch-flow`, and require the branch to be up to date before merging. **It has none yet:**
`main` has no branch protection and no ruleset (GitHub's API answered `protected: false` and
listed no ruleset, 2026-11-26), so no check is required, a merge can ignore a red one, and
nothing keeps a push off `main`. This section assumes them; setting them is the owner's.

Dependencies move by the same road: the maintenance pass
(the shared `veilnet:maintenance` skill, with `.claude/project/`) is a branch from `main`.

## What CI runs

`.github/workflows/ci.yml`, on every pull request into `main` from this repository (a fork's
runs nothing) and on a run started by hand, on the organisation's self-hosted runner, each
check in a container. The channel is conflux's `latest`; a run started by hand can name
`dev-latest` (its `channel` input).

| Job | What it establishes |
|---|---|
| `anchor` | anchor's linux pair, built from its source at the lock's commit and pinned to the CI tree (`ci/anchor-pair.sh`) |
| `conflux` | conflux, built from the commit the channel's release was built from, around that pair (`ci/conflux-build.sh`) |
| `api` | the API's typecheck, its specs and e2e suite included (the build's tsconfig leaves both out, and ts-jest only transpiles), and its unit suite, on that pair, signing beneath the CI tree's credential |
| `mcp` | the MCP server's typecheck and unit suite |
| `app`, `app-e2e` | the console's typecheck, and its browser suite in Playwright's image (desktop, mobile, dark; axe; screenshots), where a test that passes only on a retry fails the run |
| `deploy` | `setup.sh` parses, chooses the conflux channel as documented (`ci/setup-channel.sh`), derives OTLP endpoint/CA across direct and Cloudflare ingress (`ci/setup-otel.sh`), and runs its standalone installer & guided wizard (`ci/setup-wizard.sh`); `publish.yml` policy, `deploy/Dockerfile` bundle contents, standalone compose resolve, and console/Keycloak brand icon parity (`ci/deploy-bundle.sh`); the compose file resolves; the system suite's stack is sealed; the Caddyfile adapts in each certificate mode |
| `image-api` | the API image, built the way a deployment builds it: from the channel's real conflux release, verified |
| `images` | every other image builds |
| `system` | the whole product, sealed, on real nodes (each in its own container) in real sub-realms, every role through the console (`ci/system/run.sh --evidence`); its report artifact holds the redacted logs and a masked screenshot of each key page (`evidence/`) |

Lint, format, ShellCheck, actionlint, dependency and licence scans and the proto check run
locally, in the maintenance pass, not here. The API's e2e suite and the app's live suite stay
manual: one needs `setup.sh`'s secrets and the stack's TLS volumes, which it reads and never
writes (on a shared runner, a deployment's own), the other needs a deployed stack.

## The CI tree

A pinned `anchord` starts and signs only beneath its own genesis, and every `anchord` anchor
publishes, conflux's included, is pinned to the production genesis or the dev genesis, whose
keys CI does not hold. So guardian's suites run on a tree of their own: `ci/tree/`, a genesis,
a parent realm and a guardian realm minted with anchor's own `anchoradmin`, whose guardian
credential is committed, since nothing real trusts it ([ci/tree/README.md](../ci/tree/README.md)).
The suites need no credential secret.

What runs under it is built here:

- **The pair** (`ci/anchor-pair.sh ANCHOR_SRC OUT`): anchor at the commit the proto lock
  names, built as `make release` builds a release, garbled, for linux/amd64 alone, with
  `GENESIS_DIR=ci/tree`, so `anchord` is pinned to the CI tree. The `anchorctl` must be the
  lockdown build.
- **conflux** (`ci/conflux-build.sh CONFLUX_SRC PAIR OUT`): conflux at the commit its release
  for the channel was built from, `make build` around that pair. It must report carrying
  exactly the pair it was given. So the system suite runs that release's conflux with only its
  pin changed.

Both build in Go's image at the version the source's `go.mod` names (the pair in one with
`patch` added, `guardian-ci/golang:<version>`, which anchor's Makefile needs to build garble), so
the runner needs Docker and nothing else, and both are kept under `GUARDIAN_CI_CACHE` by commit
and pin: a pull request that moves neither anchor's lock nor the channel builds nothing. The
`anchor` job asks for the kept pair first (`ci/anchor-pair.sh --kept bin`, keyed by the lock's
commit and the pin alone), and only when none is kept mints the App token and checks anchor out.
`GUARDIAN_CI_DOCKER_ARGS` adds to the builds' `docker run`, and `GUARDIAN_CI_DOCKER_BUILD_ARGS`
to that image's `docker build`, for a host that reaches the network through a proxy.

The same scripts run locally:

```console
$ ci/anchor-pair.sh ../anchor bin                     # anchor checked out at the lock's commit
$ ci/anchor-pair.sh --kept bin                        # the pair kept for the lock and the pin, or exit 3
$ ci/conflux-build.sh ../conflux bin /tmp/conflux     # conflux at its release's commit
$ ci/run.sh node:26-trixie-slim api pnpm test         # the unit suite, on bin/ and ci/tree/
$ ci/system/run.sh --conflux /tmp/conflux             # the system suite, on that conflux and ci/tree/
```

The deployment path is checked beside the tree, not under it: `image-api` builds the API image
from the channel's real conflux release, verified by its digests and its lockdown `anchorctl`,
which is what a deployment builds. It reads the release first, as setup does (the SHA-256 of
its `SHA256SUMS`, `curl --retry` asking again on a 5xx), and passes it as `CONFLUX_RELEASE`;
the image's own fetches are tried again too, so a bad minute at GitHub's release downloads
does not fail the job.

## The self-hosted runner

Every `ci.yml` job runs on the organisation's self-hosted runner, labelled `Docker`, which
outlives the job. So nothing a job writes in the checkout is root's (every container runs as
the runner's user), the anchor pair and the conflux build are kept between runs
(`GUARDIAN_CI_CACHE`, by default `~/.cache/guardian-ci`), and the system suite takes a lock per
host, since two runs side by side would contend for its nodes. No job runs a fork's pull
request: the machine survives the job, holds a Docker socket, and can mint a token that reads
anchor. `branch-flow.yml` and `publish.yml` run on GitHub's `ubuntu-latest` instead, not on this runner (so no GHCR package-write token ever sits on a long-lived self-hosted host).
