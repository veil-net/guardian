# CI, branches and the CI tree

## Branches

Two long-lived branches, and every change reaches both the same way:

| Branch | Takes | A merge |
|---|---|---|
| `dev` | a pull request from a feature or maintenance branch cut from `dev` | publishes nothing |
| `main` | a pull request from `dev`, opened by the owner | is what `setup.sh` deploys, and is merged back into `dev` |

1. Cut a branch from `dev`, do the work, and open its pull request against `dev`
   (`gh pr create --base dev`: `main` is the default branch, so the base is always named).
   `ci.yml` runs in full on it.
2. Merge it when it is green.
3. When `dev` is to be deployed, the owner opens a pull request from `dev` into `main`.
   `ci.yml` runs on it in full again; merged, `main` is deployed with `setup.sh`, and `main` is
   merged back into `dev`.

Nothing is built or published by a merge: guardian has no release. Its images are built where
it is deployed, and the conflux they run and serve is the newest of the channel the branch
names: `latest` on `main`, `dev-latest` on `dev` ([deployment.md](deployment.md)).

**`dev` stays ahead of `main`.** Nothing reaches `main` but `dev`, and after every push to `main`
[`back-merge.yml`](../.github/workflows/back-merge.yml) (`.github/scripts/back-merge.sh`) pushes
it back to `dev`: a fast-forward, since the merge into `main` is one whose second parent is
`dev`'s tip, or a merge where `dev` has taken something since. A `main` that will not merge
cleanly is one that holds something pushed to it directly, and the job stops and says so rather
than guessing. The checkout persists no token: the script hands the workflow's to git through
git's environment, for the push alone, and a push refused because `dev` moved while it ran says
so, which a second run settles.

**A series of schema changes reaches `main` once.** A schema change starts a deployment's
database over ([deployment.md](deployment.md#upgrades)), so when several pull requests in a row
change it, `dev` goes into `main` only after the last of them has merged: a deployment starts
over once for the series, not once per pull request. The audit series (full-period records,
sign-in records, evidence, reviews, tests, the auditor workspace, node owners) is one; until its
last schema change is in `dev`, `dev` is not proposed for `main`.

**guardian follows anchor's branches.** `dev` is synced from anchor's `dev`: the contract in
`api/proto/`, and the lock that names its commit (`pnpm proto:sync`, `pnpm proto`). `main` is
deployed, so it takes only an anchor that anchor has released: a pull request into `main`
whose lock names a commit anchor's `main` does not hold fails. Release anchor first (its `dev`
into its `main`), then guardian.

**[`branch-flow.yml`](../.github/workflows/branch-flow.yml) holds the branches to that**
(`.github/scripts/branch-flow.sh`), on every pull request:
- one from a fork fails, whatever its base: `ci.yml` runs nothing for a fork's, and a skipped
  required check counts as passing;
- one into `main` whose head is not this repository's `dev` fails;
- one into `main` locked to an anchor commit anchor's `main` does not hold fails. It asks
  GitHub with the organisation's anchor read App, as `ci.yml`'s `anchor` job does;
- one into `dev` whose merge does not hold `main`'s tip fails: a back-merge did not land;
- one into any other base fails;
- one whose base was just moved fails until it is pushed again, or closed and reopened: `ci.yml`
  does not run on an edit, so its checks are still those of a run against the old base's conflux
  channel. A later edit that runs `branch-flow` again (a title, say) lifts that, so push first.

It is a workflow of its own because it runs on `edited` too, which is what moving a pull
request's base fires, and an edit should cost a checkout rather than the suite. It runs on
`pull_request_target`, so the workflow and the script that judge a pull request are its base
branch's, never the pull request's own copies, which it could rewrite to pass: nothing of the
pull request is checked out or run, and its head is read as data, its commit for git to compare
and the anchor lock in it. `main` is still the default branch, so a pull request opened from the
web lands against `main` and is failed there until it is retargeted, and then until it is pushed
again.

**A change to `branch-flow` judges nothing until its base holds it.** `pull_request` reads the
workflow from the pull request's own copy and `pull_request_target` from its base's, so a base
whose copy still answers `pull_request` runs `branch-flow` on neither. That is where the move to
`pull_request_target` (the maintenance pull request of 2026-11-26) leaves the branches:

- that pull request, into `dev`, ran no `branch-flow`: its own copy no longer answers
  `pull_request`, and `dev`'s did not yet answer `pull_request_target`;
- once it is merged, every pull request into `dev` runs `dev`'s copy;
- the next pull request from `dev` into `main` runs none either, `main`'s copy being the old one,
  and until it is merged nor does any other into `main` from a branch that carries the new copy;
- once that is merged, every pull request into either branch runs its base's copy.

Where none ran, `.github/scripts/branch-flow.sh` gives the verdict by hand, from a checkout of the
base with `origin/main` and the pull request's head commit fetched (the script reads the head from
the checkout and fetches nothing), with the pull request's values as its header shows, and for a
pull request into `main`, `ANCHOR_TOKEN`, a token that can read anchor; it goes in the pull
request.

**Branch protection, on `dev` and on `main` alike:** require a pull request, require `ci.yml`'s
checks and `branch-flow`, and require the branch to be up to date before merging. And on `dev`,
let GitHub Actions push, for the back-merge: GitHub Actions on a ruleset's bypass list. Without
that the push is refused, and `back-merge` fails saying what to do: merge `main` into `dev` by
pull request. **Neither branch has any yet:** `dev` and `main` have no branch protection and no
ruleset (GitHub's API answers `protected: false` for both and lists no ruleset, 2026-11-26), so no
check is required, a merge can ignore a red one, and nothing keeps a push off `main`. This
section assumes them; setting them is the owner's.

Dependencies move by the same road: the maintenance pass
(`.claude/skills/guardian-maintenance`) is a branch from `dev`.

## What CI runs

`.github/workflows/ci.yml`, on every pull request from this repository (a fork's runs nothing),
on the organisation's self-hosted runner, each check in a container. The base decides the
channel: conflux `latest` into `main`, `dev-latest` into `dev`.

| Job | What it establishes |
|---|---|
| `anchor` | anchor's linux pair, built from its source at the lock's commit and pinned to the CI tree (`ci/anchor-pair.sh`) |
| `conflux` | conflux, built from the commit the channel's release was built from, around that pair (`ci/conflux-build.sh`) |
| `api` | the API's typecheck, its specs and e2e suite included (the build's tsconfig leaves both out, and ts-jest only transpiles), and its unit suite, on that pair, signing beneath the CI tree's credential |
| `app`, `app-e2e` | the console's typecheck, and its browser suite in Playwright's image (desktop, mobile, dark; axe; screenshots), where a test that passes only on a retry fails the run |
| `deploy` | `setup.sh` parses, the compose file resolves, the system suite's stack is sealed, the Caddyfile adapts in each certificate mode |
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
The suites need no credential secret on either branch.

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
anchor. `branch-flow.yml` and `back-merge.yml` run on GitHub's `ubuntu-latest` instead, not
on this runner.
