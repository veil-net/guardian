# CI, branches, and the CI tree

## Branches

Guardian uses a single long-lived branch, `main`. All changes land via pull
requests cut from an up-to-date `main` and merged after CI passes:

1. Create a branch from `main` and open a pull request targeting `main`.
   `.github/workflows/ci.yml` and `.github/workflows/branch-flow.yml` run
   automatically.
2. Merging into `main` deploys and publishes nothing automatically.
3. Container images are published to GitHub Container Registry
   (`ghcr.io/veil-net/guardian/<service>:<tag>`) only on manual dispatch of
   [`.github/workflows/publish.yml`](../.github/workflows/publish.yml) against
   `main` — all eight stack images (`api`, `app`, `mcp`, `caddy`, `keycloak`,
   `postgres`, `collector`, `prometheus`) plus the `deploy` bundle image
   (`deploy/Dockerfile`). Each image is pushed by digest, verified, attested
   (on public repositories), and tagged atomically (`latest` + commit UTC stamp
   `YYYYMMDD-HHMMSS` for production, or `dev-latest` for dev).

Database schema changes ship as additive Drizzle SQL migrations under
`api/drizzle/` and apply automatically at API startup without resetting
existing databases ([deployment.md](deployment.md#upgrades)).

### Upstream anchor/conflux alignment

`main` tracks `anchor`'s released `latest` build: `api/proto/` and
`api/proto/anchor.lock.json` (`pnpm proto:sync`, `pnpm proto`) must reference a
commit included in `anchor`'s `latest` release. Pull requests referencing an
unreleased `anchor` commit fail `branch-flow`. `dev-latest` is opt-in via
`setup.sh --channel dev-latest` or manual `ci.yml` / `publish.yml` dispatch.

[`branch-flow.yml`](../.github/workflows/branch-flow.yml)
(`.github/scripts/branch-flow.sh`) enforces these rules on every pull request:
- Rejects pull requests targeting any branch other than `main`.
- Rejects fork pull requests (since `ci.yml` does not execute on untrusted forks).
- Verifies that `api/proto/anchor.lock.json` resolves to a commit contained in
  `anchor`'s `latest` release via a read-only GitHub App token.
- Requires a fresh push after changing a pull request's base branch so `ci.yml`
  runs against the new base.

`branch-flow.yml` runs on `pull_request`, so a pull request runs its own copy of
the workflow and script: it reads the pull request's metadata and its head's
lockfile, and builds or runs nothing of it. It moved off `pull_request_target`
on 2026-12-12: that trigger runs the base branch's copy with the base's secrets
whatever the pull request holds, GitHub blocks it by default on public
repositories, and it is the riskier one to keep allowed. A pull request could
rewrite its own copy to pass; CI green and the owner's merge are what hold
`main`.

## What CI runs

`.github/workflows/ci.yml` runs on pull requests into `main` from this
repository and on manual `workflow_dispatch` (default channel `latest`,
overridable with `channel: dev-latest`). Every job runs inside containers:

| Job | Checks |
|---|---|
| `anchor` | Builds `anchord`/`anchorctl` for `linux/amd64` at `api/proto/anchor.lock.json`, pinned to `ci/tree/` (`ci/anchor-pair.sh`) |
| `conflux` | Builds `conflux` at the channel release commit embedding that test pair (`ci/conflux-build.sh`) |
| `api` | Full TypeScript typecheck (source, unit specs, and e2e specs) and Jest unit suite against the pinned `anchord` and `ci/tree/` credential |
| `mcp` | TypeScript typecheck and unit tests for the MCP server |
| `app`, `app-e2e` | Console typecheck and Playwright browser suite inside Playwright's pinned image (`desktop`, `mobile`, `dark`, axe accessibility, visual baselines; flaky retries fail the run) |
| `deploy` | `setup.sh` syntax/help, channel selection (`ci/setup-channel.sh`), OTLP/TLS derivation and the Cloudflare gRPC check (`ci/setup-otel.sh`), standalone installer & wizard (`ci/setup-wizard.sh`), Kubernetes wizard & Helm chart checks (`ci/setup-k8s.sh`, `ci/helm-check.sh`), GHCR publish policy / `deploy` bundle / console-Keycloak icon parity (`ci/deploy-bundle.sh`), Compose resolution, and sealed system compose check |
| `image-api` | Builds the API container image from the channel's real `conflux` release and verifies checksums and `anchorctl` lockdown mode |
| `images` | Builds all remaining container images (`postgres`, `keycloak`, `collector`, `prometheus`, `app`, `mcp`, `caddy`), and runs `ci/caddy-check.sh` against the built `caddy` image (Caddyfile adaptation across TLS modes, HSTS/header stripping, `:8443`/`:8444` client-IP trust boundary, `/oauth/authorize` method gating, TLS 1.2+ enforcement, and `/auth` rate limits) |
| `system` | Runs the sealed full-stack system suite (`ci/system/run.sh --evidence`) with real `conflux` nodes across two sub-realms and all operator roles, uploading redacted logs and screenshots as artifacts |

Linting, formatting, ShellCheck, `actionlint`, dependency/licence checks, and
`pnpm proto:check` are run locally before opening a pull request. `api` e2e and
`app` live e2e remain manual because they require a pre-staged `secrets/`
directory or a running stack.

## The CI tree

Published `anchord` and `conflux` binaries are pinned to the production or dev
genesis realms, whose private keys are never available to CI. Automated tests
therefore run against the committed test realm tree in `ci/tree/`
([ci/tree/README.md](../ci/tree/README.md)), which no production or dev binary
trusts.

Two helper scripts build test binaries pinned to `ci/tree/` (both require access
to the `anchor` and `conflux` source repositories):

- **`ci/anchor-pair.sh ANCHOR_SRC OUT`:** builds garbled `linux/amd64`
  `anchord` and lockdown `anchorctl` at the commit named in
  `api/proto/anchor.lock.json` with `GENESIS_DIR=ci/tree`.
- **`ci/conflux-build.sh CONFLUX_SRC PAIR OUT`:** builds `conflux` at the
  channel's release commit embedding that test pair.

Both run inside a Go container matching the repository's `go.mod` version
(requiring only Docker on the host) and cache outputs under `GUARDIAN_CI_CACHE`
(default `~/.cache/guardian-ci`) keyed by commit and genesis pin. Set
`GUARDIAN_CI_DOCKER_ARGS` / `GUARDIAN_CI_DOCKER_BUILD_ARGS` if your build host
uses an HTTP proxy.

Local invocation:

```console
$ ci/anchor-pair.sh ../anchor bin                     # anchor at lock commit
$ ci/anchor-pair.sh --kept bin                        # reuse cached pair (or exit 3)
$ ci/conflux-build.sh ../conflux bin /tmp/conflux     # conflux at release commit
$ ci/run.sh node:26-trixie-slim api pnpm test         # unit suite on bin/ and ci/tree/
$ ci/system/run.sh --conflux /tmp/conflux             # full sealed system suite
```

Separately from `ci/tree/`, `image-api` builds the production API image from
GitHub's real `conflux` release, passing the `SHA256SUMS` digest as
`CONFLUX_RELEASE` with retries to tolerate transient GitHub 5xx errors.

## Runners

`ci.yml` runs containerized jobs on a self-hosted Docker runner (with
`GUARDIAN_CI_CACHE` and host locking for the system suite) and does not execute
on fork pull requests for runner isolation. `branch-flow.yml` and `publish.yml`
run on GitHub-hosted `ubuntu-latest` runners so registry publish tokens never
reside on a persistent self-hosted host.
