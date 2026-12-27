# CI, branches, and the CI tree

## Branches

Guardian uses a single long-lived branch, `main`. All changes land via pull
requests cut from an up-to-date `main` and merged after CI passes:

1. Create a branch from `main` and open a pull request targeting `main`.
   `.github/workflows/ci.yml` and `.github/workflows/branch-flow.yml` run
   automatically.
2. Merging into `main` deploys and publishes nothing automatically.
3. Container images and the Kubernetes Helm chart are published to GitHub
   Container Registry (`ghcr.io/veil-net/guardian/<service>:<tag>` and
   `oci://ghcr.io/veil-net/guardian/charts/guardian`) only on manual dispatch
   of [`.github/workflows/publish.yml`](../.github/workflows/publish.yml)
   against `main` — all eight stack images (`api`, `app`, `mcp`, `caddy`,
   `keycloak`, `postgres`, `collector`, `prometheus`), the `deploy` bundle
   image (`deploy/Dockerfile`), and the OCI Helm chart (`charts/guardian`,
   versioned from `Chart.yaml` for `latest` or `0.0.0-dev` for `dev-latest`).
   Each artifact is pushed by digest, verified, attested (on public
   repositories), and tagged atomically (`latest` + commit UTC stamp
   `YYYYMMDD-HHMMSS` for production, or `dev-latest` for dev).

Database schema changes ship as additive Drizzle SQL migrations under
`api/drizzle/` and apply automatically at API startup without resetting
existing databases ([deployment.md](deployment.md#upgrades)).

### Upstream anchor/conflux alignment

`main` tracks `anchor`'s released `latest` build by default: `api/proto/` and
`api/proto/anchor.lock.json` (`pnpm proto:sync`, `pnpm proto`) must reference a
commit included in `anchor`'s `latest` release. Pull requests referencing an
unreleased `anchor` commit fail `branch-flow` unless the CI channel is switched
to `dev-latest` (via the `anchor-dev` PR label or the `CONFLUX_CHANNEL`
repository Actions variable). `dev-latest` is also selectable via
`setup.sh --channel dev-latest` or manual `ci.yml` / `publish.yml` dispatch.

[`branch-flow.yml`](../.github/workflows/branch-flow.yml)
(`.github/scripts/branch-flow.sh`) enforces these rules on every pull request:
- Rejects pull requests targeting any branch other than `main`.
- Rejects fork pull requests (since `ci.yml` does not execute on untrusted forks).
- Verifies that `api/proto/anchor.lock.json` resolves to a commit published in
  `veil-net/anchor-public-releases` (`latest` by default, or `dev-latest` when the PR
  carries the `anchor-dev` label or `vars.CONFLUX_CHANNEL=dev-latest`). No App
  secret is needed (`github.token` is passed only for rate limits).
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
repository and on manual `workflow_dispatch`. The anchor/conflux channel
defaults to `latest` and can be switched to `dev-latest` in three ways (in order
of precedence):
1. Manual `workflow_dispatch` input (`channel: dev-latest` or `latest`).
2. Adding the `anchor-dev` label to a pull request (re-runs CI on label toggle).
3. Setting the `CONFLUX_CHANNEL` repository Actions variable (`latest` or `dev-latest`).

Every job runs inside containers:

| Job | Checks |
|---|---|
| `anchor` | Fetches the selected channel's prebuilt `anchord`/`anchorctl` for `linux/amd64` from public `veil-net/anchor-public-releases`, verifying SHA-256 digests and lockdown mode (`ci/anchor-pair.sh`) |
| `conflux` | Builds `conflux` at the selected channel's release commit embedding that pair (`ci/conflux-build.sh`) |
| `api` | Full TypeScript typecheck (source, unit specs, and e2e specs) and Jest unit suite against the pinned `anchord` and `GUARDIAN_DEV_TEST_CREDENTIAL` |
| `mcp` | TypeScript typecheck and unit tests for the MCP server |
| `app`, `app-e2e` | Console typecheck and Playwright browser suite inside Playwright's pinned image (`desktop`, `mobile`, `dark`, axe accessibility, visual baselines; flaky retries fail the run) |
| `deploy` | `setup.sh` syntax/help, channel selection (`ci/setup-channel.sh`), OTLP/TLS derivation and the Cloudflare gRPC check (`ci/setup-otel.sh`), standalone installer & wizard (`ci/setup-wizard.sh`), Kubernetes wizard & Helm chart checks (`ci/setup-k8s.sh`, `ci/helm-check.sh` — batched into one `alpine/helm:4.3.3` container and one `python:3.13-slim` container), `deploy` bundle image build & compose resolve (`ci/deploy-bundle.sh`; run `ci/deploy-bundle.sh --checks` locally for `publish.yml` policy, console/Keycloak icon parity, and `redact.py` fail-closed self-tests), Compose resolution, and sealed system compose check |
| `image-api` | Builds the API container image from the selected channel's real `conflux` release and verifies checksums and `anchorctl` lockdown mode |
| `images` | Builds all remaining container images (`postgres`, `keycloak`, `collector`, `prometheus`, `app`, `mcp`, `caddy`), runs `ci/caddy-check.sh` against the built `caddy` image (Caddyfile adaptation across TLS modes, HSTS/header stripping, `:8443`/`:8444` client-IP trust boundary, `/oauth/authorize` method gating, TLS 1.2+ enforcement, and `/auth` rate limits), and runs `ci/collector-check.sh` against the built `collector` image (config validation, identity overwrite/scrub, Prometheus label allowlist, flow role byte swap, and `logs/inventory` DoS bounds) |
| `system` | Runs the sealed full-stack system suite (`ci/system/run.sh --evidence`) with real `conflux` nodes across two sub-realms and all operator roles, uploading redacted logs and screenshots as artifacts |

Linting, formatting, ShellCheck, `actionlint`, dependency/licence checks, and
`pnpm proto:check` are run locally before opening a pull request. `api` e2e and
`app` live e2e remain manual because they require a pre-staged `secrets/`
directory or a running stack.

## Test binaries and CI guardian credential

CI never accesses `veil-net/anchor` source code. Instead, `anchor` publishes
prebuilt binaries to public `veil-net/anchor-public-releases` (both `latest` and `dev-latest`
pin to the single production genesis, whose private key stays offline).
Automated suites run against those binaries under a delegated offline test
guardian credential (`GUARDIAN_DEV_TEST_CREDENTIAL` repository secret,
`pathLen=2`, holding no genesis key and storing nothing in Firebase/production).
`ci/tree/` remains committed for schema/format tests (`setup-wizard.sh`,
`setup-k8s.sh`, `docs/contracts/samples/node.manifest.b64`).

Two helper scripts stage test binaries:

- **`ci/anchor-pair.sh [--channel dev-latest|latest] OUT`:** downloads `linux/amd64`
  `anchord` and lockdown `anchorctl` from public `veil-net/anchor-public-releases`
  (defaults to `dev-latest`; pass `--channel latest` for production, as `ci.yml`
  does by default; no token required — `ANCHOR_RELEASE_TOKEN`, `GITHUB_TOKEN`,
  `GH_TOKEN`, or `gh auth token` is used only for API rate limits), verifies
  SHA-256 digests against `manifest.json`, and proves `anchorctl` is the
  lockdown build.
- **`ci/conflux-build.sh CONFLUX_SRC PAIR OUT`:** builds `conflux` at the
  channel's release commit embedding that pair.

Both cache outputs under `GUARDIAN_CI_CACHE` (default `~/.cache/guardian-ci`)
keyed by digest. Set `GUARDIAN_CI_DOCKER_ARGS` if your build host uses an HTTP
proxy.

Local invocation:

```console
$ ci/anchor-pair.sh bin                                        # defaults to dev-latest (pass --channel latest for production, as ci.yml does)
$ ci/conflux-build.sh ../conflux bin conflux-ci/conflux        # conflux at the channel's release commit
$ GUARDIAN_TEST_CREDENTIAL=/path/to/dev.credentials \
    ci/run.sh node:26-trixie-slim api pnpm test                # unit suite on bin/
$ ci/system/run.sh --conflux conflux-ci/conflux --credential /path/to/dev.credentials
```

Separately from `ci/tree/`, `image-api` builds the API image from the selected
channel's real `conflux` release on GitHub (`latest` by default, or
`dev-latest`), passing the `SHA256SUMS` digest as `CONFLUX_RELEASE` with retries
to tolerate transient GitHub 5xx errors.

## Runners

`ci.yml` runs containerized jobs on a self-hosted Docker runner (with
`GUARDIAN_CI_CACHE` and host locking for the system suite) and does not execute
on fork pull requests for runner isolation. `branch-flow.yml` and `publish.yml`
run on GitHub-hosted `ubuntu-latest` runners so registry publish tokens never
reside on a persistent self-hosted host.
