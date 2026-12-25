# guardian: container image releases

A merge into `main` publishes nothing on its own. Container images are published to GitHub
Container Registry (`ghcr.io/veil-net/guardian/<service>:<tag>`) only when explicitly requested
via `.github/workflows/publish.yml` (`workflow_dispatch` on `refs/heads/main`), on `ubuntu-latest`
with build-provenance attestations (`actions/attest-build-provenance`).

Published packages (all `linux/amd64`):

- Eight stack images: `api`, `app`, `mcp`, `caddy`, `keycloak`, `postgres`, `collector`, `prometheus`
- One minimal scratch bundle image: `deploy` (`deploy/Dockerfile`, carrying `docker-compose.yml`,
  `.env.example`, `profiles/*.env`, and `keycloak/realms/*.json` for standalone Docker `setup.sh` installs)
- One attested OCI Helm chart: `oci://ghcr.io/veil-net/guardian/charts/guardian` (published in the `chart`
  job after `tag` succeeds; version `<major>.<minor>.<YYYYMMDDHHMMSS>` on `latest` and `0.0.0-dev` on
  `dev-latest`, for standalone Kubernetes `setup.sh --target k8s` installs)
- `node-fips` is opt-in and built locally via `build-node-fips.sh` (not published here).

| Channel / Ask | Dispatch command | Tags published | `api` embeds conflux's |
|---|---|---|---|
| Production (`latest`, default) | `gh workflow run publish.yml --ref main -f channel=latest` | `latest` and dated `YYYYMMDD-HHMMSS` (commit UTC stamp, stays) | `latest` (production genesis) |
| Dev (`dev-latest`) | `gh workflow run publish.yml --ref main -f channel=dev-latest` | `dev-latest` (replaced by the next dev build) | `dev-latest` (single production genesis) |

## Preconditions

1. The pull request merged into `main` passed both `ci.yml` and `branch-flow.yml` (on `pull_request`).
2. Anchor's `latest` (or `dev-latest`) release holds the commit `api/proto/anchor.lock.json` names,
   and conflux's corresponding release carries it.

## Watching and checking a publish

```bash
gh workflow run publish.yml --ref main -f channel=latest
gh run watch "$(gh run list --workflow publish.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

Confirm every container matrix job (`api`, `app`, `mcp`, `caddy`, `keycloak`, `postgres`,
`collector`, `prometheus`, `deploy`), the `tag` job, and the `chart` job succeeded, each digest
(including `ghcr.io/veil-net/guardian/charts/guardian`) was attested, and the expected tags and
chart version appear in the run summary.
