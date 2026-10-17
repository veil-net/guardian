# Reference: guardian commands, pins, binaries, measurements

Every command here was taken from the repo as it stands. Runs keep this file
accurate (`SKILL.md` step 8). Paths are relative to the guardian root.
`$S` is a scratch directory outside the repo: the session scratchpad, or
`mktemp -d`. Unix sockets go under `/tmp`, because a socket path is capped near
104 bytes.

## Layout

| Path | What |
|---|---|
| `setup.sh` | Validates `secrets/guardian_credential` and the settings, populates `secrets/` (secrets, PKI, BCFKS keystores, the rendered Keycloak realm, `secrets/.env`), stages the external TLS volumes, then runs `docker compose up -d --build --remove-orphans --wait --wait-timeout 900` (`--no-build --pull never` in place of `--build` under `--skip-build`). After the stack is up it reconciles Keycloak as the bootstrap admin (`reconcile_keycloak`: the app client's address, the `guardian-accounts` client, its secret and its four roles, both realms' login theme and banner, merged into their attributes, and the master realm held to the profile's lockout, password, session and event settings). Flags: `--no-start`, `--force`, `--skip-build` (build and pull nothing: the air-gapped path), `--first-admin NAME`, `--seed-test-users`, `-h`. |
| `.env.example` | First-run settings: `GUARDIAN_PROFILE`, `GUARDIAN_MODE`, `GUARDIAN_HOST`, `GUARDIAN_HOST_IP` (optional second address: on caddy's site and edge certificate; required with `cloudflare`, where `GUARDIAN_OTLP_ENDPOINT` is derived as `<GUARDIAN_HOST_IP>:443` because the tunnel carries no gRPC; setup.sh also derives `GUARDIAN_OTLP_CA_FILE`, the stack CA under `internal`, which the API writes into every export block as `caCert`), `GUARDIAN_TLS` (+`_CERT`/`_KEY`/`GUARDIAN_ACME_EMAIL`), `GUARDIAN_BIND_ADDR`, `GUARDIAN_INGRESS` (`direct`/`cloudflare`: setup.sh derives `COMPOSE_PROFILES`, checks `secrets/cloudflared_token`, refuses `GUARDIAN_TLS=acme`), `KC_*`, `GUARDIAN_PROMETHEUS_URL`, `GUARDIAN_NODE_CREDENTIAL_DAYS`, `GUARDIAN_DELEGATION_DAYS`, `GUARDIAN_RENEWAL_LEAD_DAYS`, optional `GUARDIAN_INBAND_INTERVAL_SECONDS`/`GUARDIAN_METRIC_INTERVAL_SECONDS`, `GUARDIAN_CONSOLE_CONTROL` (`on`/`off`), the brokered mode's `AGENCY_IDP_*` and `AGENCY_GROUP_*`, `NODE_BASE`, for a second stack on one host `COMPOSE_PROJECT_NAME`, `GUARDIAN_IMAGE_NAMESPACE`, `GUARDIAN_VOLUME_PREFIX`. After the first run, `secrets/.env` is the configuration. |
| `profiles/{us-dod,au-ism,uk-mod}.env` | Session, password, lockout, and banner settings per baseline. The banner (`GUARDIAN_LOGIN_BANNER_*`) is written into the rendered realm as `attributes.guardianLoginBanner{Title,Text}`, not substituted. |
| `docker-compose.yml` | `postgres`, `keycloak`, `api`, `collector`, `prometheus`, `app`, and `caddy` (only caddy has `ports:`), on `guardian-internal` (`internal: true`) and `guardian-edge`; plus `cloudflared` under the `tunnel` profile (started only with `GUARDIAN_INGRESS=cloudflare`), on `guardian-edge` with `guardian_catls` mounted and the `cloudflared_token` secret. The api build takes `bin/` as the named context `anchorbin`. Images are `${GUARDIAN_IMAGE_NAMESPACE:-guardian}/<svc>:<ver>`; the `${GUARDIAN_VOLUME_PREFIX:-guardian}_{pg,kc,ca,edge}tls` volumes are external. The api alone gets `keycloak_accounts_client_secret`. |
| `caddy/` | `Caddyfile` with snippets `tls-internal`/`tls-own`/`tls-acme`. Routes: `/auth*` to Keycloak, `POST /nodes/<uuid>/credential` to the API, `/opentelemetry.proto.collector.*` to the collector (h2c), everything else to the app. |
| `keycloak/` | `Dockerfile` (upstream + BC-FIPS jars from Maven Central; stage `theme` checks upstream's `login.ftl` against `UPSTREAM_LOGIN_FTL_SHA256`), `entrypoint.sh`, `realms/{standalone,brokered}.json` (`loginTheme: guardian`), `themes/guardian/login/` (the AC-8 notice: `login.ftl`, a copy of keycloak.v2's with guardian blocks, plus `theme.properties`, `messages/`, `resources/css/guardian.css`), `scripts/configure-x509.sh` |
| `postgres/` | `Dockerfile` (upstream + `postgresql-<major>-pgaudit`), `conf/{postgresql.conf,pg_hba.conf}`, `init/01-init-databases.sh` |
| `collector/`, `prometheus/` | `Dockerfile` + `config.yaml` / `prometheus.yml` |
| `node-fips/Dockerfile`, `build-node-fips.sh` | Optional FIPS Node base: OpenSSL 3.1.2 FIPS provider, `--tag`, `--push`, `--platform`, `--force` |
| `api/` | NestJS: `src/{accounts,anchor,auth,config,conflux-node,crypto,database,guardian,health,observability,realm,realm-control}`, `src/testing/` (spec support), `proto/anchor/v1/` + `proto/anchor.lock.json`, ts-proto output in `src/anchor/gen/`, `scripts/` (proto tooling), `drizzle/` (the one migration), `test/` e2e (`support/traveller-stub.mjs` is the traveller stub), gitignored `.bin/` (protoc) |
| `app/` | Next.js BFF and console: `app/`, `components/`, `hooks/`, `lib/`, `stores/`, `e2e/` (Playwright + baselines), `e2e-live/`, `e2e-system/` (the system suite's specs, `playwright.system.config.ts`) |
| `ci/run.sh`, `ci/anchor-bins.mjs` | Run a package command in a container. Fetch the shelf pair into `bin/`. |
| `ci/system/` | The system suite: `run.sh` (host: bash and docker only), `inside.sh` (the run, in `runner.Dockerfile`'s image), `sweep.sh`, `redact.py`, `system.env` (its settings), `compose.system.yml` (sealed topology), `prometheus.yml` (5 s scrape), `machine.Dockerfile` + `machine/` (systemd, conflux, test services), `conflux.lock.json` |
| `.github/` | `workflows/ci.yml` (jobs `anchor`, `api`, `app`, `app-e2e`, `deploy`, `image-api`, `images`, `system`), `actions/anchor-bins/action.yml` (the pinned pair from the shelf), `actionlint.yaml`; the `api` job writes `GUARDIAN_SYSTEM_CREDENTIAL` to `guardian.credentials` for its length |
| `bin/` | Gitignored. Exactly `anchord-linux-amd64` and `anchorctl-linux-amd64` (pinned, lockdown). |
| `secrets/` | Gitignored. The deployment. Never read its contents into output, never commit it. |

## Running package commands

`ci/run.sh <image> <api|app> <command…>` runs a frozen install, then the
command, in a container as the calling user. The `node_modules` and pnpm store
live under `${GUARDIAN_CI_CACHE:-~/.cache/guardian-ci}`. This is how CI runs
everything. Use the same image CI pins (`NODE_IMAGE` in `ci.yml`, now
`node:24-trixie-slim`). Host-side commands (`pnpm test:e2e`,
`pnpm test:e2e:live`, `drizzle-kit`, `pnpm proto*`) need
`pnpm install --frozen-lockfile` in that package first. The host has node, pnpm,
go, docker (compose v2), `actionlint`, `gh`, `jq`, `protoc` (36.2, pass it as
`PROTOC=$(command -v protoc)` or let `scripts/protoc.mjs` fetch the pinned one),
`openssl`, `make`, and non-interactive `sudo`. It has no `shellcheck`, so use
the container.

**On a host that is not the maintainer's** (a cloud sandbox): `actionlint` and
`shellcheck` run from their images (`rhysd/actionlint`, `koalaman/shellcheck`);
Docker Hub's rate limit is met with a registry mirror in `/etc/docker/daemon.json`
(`mirror.gcr.io`); and where outbound TLS is intercepted, containers need the
interceptor's CA: build local shadows of the Node and Playwright images with it
(same tags for `docker run`, and passed as `--build-arg NODE_BASE=`/`DEBIAN_BASE=`
for image builds, since BuildKit resolves a public tag remotely). Nothing of that is
committed, and it is said in the summary.

**Where containers cannot reach the network at all** (an egress proxy on the
host's loopback, and a policy that refuses relaying it or giving containers the
host's network, as on 2026-10-17): run the package commands on the host instead
of through `ci/run.sh`, and keep containers to the network-free tools (ShellCheck,
Caddy, actionlint, a `postgres -C` check in the pinned image).
- pnpm at the pinned version from npm (`npm i --prefix "$S/pnpm" pnpm@<ver>`, then
  that `node_modules/.bin` first on `PATH`; corepack 0.34 cannot run pnpm 12).
- protoc from Maven Central as `PROTOC=`
  (`com/google/protobuf/protoc/4.<ver>/protoc-4.<ver>-linux-x86_64.exe`), checked
  against its `.sha1` and `--version`; `proto:check` then proves it byte for byte.
- `next build` with `NODE_USE_ENV_PROXY=1`, for `next/font/google`.
- The browser suite on the host's Chromium through a scratch config beside
  `playwright.config.ts` that sets `launchOptions.executablePath`
  (`/opt/pw-browsers/chromium-*/chrome-linux/chrome`), never committed (put it
  in `.git/info/exclude`): every functional spec, `--grep-invert @visual`, since
  another Chromium renders the baselines differently. CI's `app-e2e` runs them
  all on the pinned image.
- Image builds and `app/e2e/docker.sh` are CI's. Upstream versions come from
  registries (Docker Hub, quay.io, Maven Central, nodejs.org, npm) and
  `git ls-remote --tags` when the session cannot reach upstream repositories'
  APIs; a Docker Hub 429 is met by reading the same digest from `mirror.gcr.io`.

**Without `guardian.credentials` or the pin, by the user's leave.** The default
is still to stop and ask (`SKILL.md`). Where the user says CI covers them
instead: step 3 is skipped and `bin/` stays empty; the three real-`anchord` specs
are left out locally (`jest --testPathIgnorePatterns /node_modules/
'anchor\.client\.spec' 'admin-node\.client\.spec' 'realm\.admin-node\.spec'`) and
run in CI's `API · unit`; the system suite is CI's `System` job, whose log must
show its suite step ran (it passes with a notice when the secret is unset).
Nothing then runs `pnpm test:e2e`, so the Performance rule's e2e half cannot be
met: such a run changes no `anchord` supervisor, gRPC client, scheduler,
outbound client or DB pool code, and no schema, unless the user takes CI's
`API · unit` (the real-`anchord` specs) and `System` as the proof, as they did
on 2026-10-17; either way it names the invariants only the e2e suites prove as
unverified.

**Reading CI's proof** (the job logs, through the GitHub MCP tools where `gh`
cannot read them), before a merge on such a run:
- `System`: its Playwright summary, `N passed` with no `skipped`. A green job
  without it ran nothing (the "System suite skipped" notice).
- `API · unit`: `Test Suites: 30 passed`. The three real-`anchord` specs are the
  difference from a local run's 27, so a lower count means they did not run.
- `Anchor · pinned pair`: the `anchor-bins: veil-net/anchor@shelf, genesis …`
  line, its two digests the shelf manifest's (`get_release_by_tag` shows each
  asset's), and no unexplained `::warning::` from `anchor-bins` itself: one names a
  shelf built off the proto lock's commit, the other a republish it waited out.
  `Input 'app-id' has been deprecated`
  is the token action's, not the shelf's: the action takes the App's client ID
  when the repository variable `ANCHOR_APP_CLIENT_ID` is set, which clears it.

Inside `ci/run.sh`, a pnpm command that writes the lockfile needs
`--store-dir /pnpm-store`. A change pnpm refuses to apply under
`--frozen-lockfile` (a new pnpm major, `ignoredOptionalDependencies`) needs one
non-frozen install: the `docker run` line in `ci/run.sh` with
`pnpm install --store-dir /pnpm-store --no-frozen-lockfile`. pnpm rewrites
`pnpm-workspace.yaml` when a new package wants a build script; settle it by name
under `allowBuilds`.

## API (`api/`)

```bash
N=node:24-trixie-slim
ci/run.sh $N api pnpm exec eslint "{src,apps,libs,test}/**/*.ts"           # lint, no --fix
ci/run.sh $N api pnpm exec prettier --check "src/**/*.ts" "test/**/*.ts"  # format check
ci/run.sh $N api pnpm run build
ci/run.sh $N api pnpm exec jest [path]          # unit; the real-anchord specs run on bin/ and guardian.credentials (Binaries)
(cd api && pnpm test:e2e)                        # e2e on the host, both specs, maxWorkers 1
(cd api && pnpm test:e2e test/app.e2e-spec.ts -t '(realms|nodes) ')   # one area, with the describes it builds on (nodes needs realms' sub-realms). pnpm 12 passes `--` on literally, and jest then finds no tests
(cd api && E2E_KEEP=1 pnpm test:e2e)             # keep guardian-e2e-* up for inspection, swept by the next run
```

- e2e prerequisites (`blocker()` in `api/test/support/deployment.ts`): `secrets/`
  populated, the `guardian_{pg,kc,ca}tls` volumes staged (`./setup.sh --no-start`
  does both), Docker, the pinned pair in `bin/`, `guardian.credentials`, and for
  `conflux.e2e-spec.ts` a conflux checkout with its own pinned `bin/conflux`
  (`CONFLUX_SRC`, default `../conflux`). The suite runs on an `--internal`
  network with no egress, stubs
  traveller, and builds every image every run as `guardian-e2e/*:test`. The two
  specs share container names, so never run them concurrently. Everything is
  named `guardian-e2e-*`. Clear leftovers by hand with
  `docker rm -f $(docker ps -aqf name=guardian-e2e)` and
  `docker network rm $(docker network ls -qf name=guardian-e2e)`, and the
  `guardian-e2e-collector-credentials` volume.
- `conflux.e2e-spec.ts`'s machines need a kernel with IPv6: anchor's overlay
  addresses are IPv6, so without it (no `/proc/sys/net/ipv6`)
  `conflux.service` exits with "this host will not give this process a TUN
  device: it has no IPv6" and every case fails on reachability, whatever the
  Debian. Check `journalctl -u conflux` in a kept machine before suspecting the
  image; where the host has no IPv6, the system suite in CI is the conflux run.
- **Drizzle:** `drizzle.config.ts` generates only, with no DB connection. The
  schema is one migration: a change to `schema.ts` regenerates it with
  `(cd api && rm -rf drizzle && pnpm db:generate initial_schema)` (Rule 4: no
  upgrade path, so nothing is appended). It is applied at boot by
  `database.module.ts` from `drizzle/`. `pnpm exec drizzle-kit generate --name
  probe` answering "No schema changes" is the drift check.
- **Proto:** `(cd api && PROTOC=$(command -v protoc) pnpm proto:sync && pnpm proto && pnpm proto:check)`.
  The lock covers the import closure of `credentials.proto`, `lifecycle.proto` and
  `node.proto` (`ROOTS` in `api/scripts/proto-lock.mjs`). ts-proto options are
  `outputServices=grpc-js,esModuleInterop=true,env=node,forceLong=bigint,oneof=unions,useOptionals=messages`.

## Console (`app/`)

```bash
ci/run.sh $N app pnpm lint
ci/run.sh $N app sh -c 'pnpm exec next typegen && pnpm exec tsc --noEmit'
app/e2e/docker.sh                          # Playwright against the standalone server the image ships: desktop, mobile, dark, axe, screenshots. Never alongside a heavy build: the 500s it then shows are load, not a regression
app/e2e/docker.sh --update-snapshots=changed e2e/visual.spec.ts   # only for an intended visual change; rewrites just the screenshots that differ
(cd app && pnpm test:e2e:live)             # against a deployed stack; reads secrets/.env and the seeded test users
ci/run.sh $N app pnpm build                # console build: record du -sb app/.next/static (Next 16 prints no First Load JS)
```

`app/AGENTS.md` carries a block that `next dev` rewrites. Leave it as Next writes
it.

## System suite (CI job `system`, runnable locally)

```bash
ANCHOR_RELEASE_TOKEN=$(gh auth token) node ci/anchor-bins.mjs   # in a scratch copy, to keep ./bin
ci/system/run.sh --credential <offline realm credential> --bin <dir with the shelf pair> [--keep] [--grep <spec>] [--evidence]
ci/system/run.sh --sweep                                          # remove whatever runs left
```

Run it from a full clone of the branch (`git clone --no-hardlinks . "$S/sys"`,
then check the branch out there), never a `git worktree`: `inside.sh` runs
`git ls-files` in a container, which a worktree's `.git` file cannot serve.
Sealed (`compose.system.yml`), in its own copy of the tree and under its own
names, so it leaves this host's deployment alone. Its machines run systemd, so
the host needs cgroup v2 (the preflight refuses otherwise); where it has not,
CI's `system` job on the pull request is the run. One run per host (a lock in
`/tmp/guardian-system-lock`). The report and redacted logs land in
`system-report/` (`--artifacts`). Wall time: record it with the baseline.

## Deployment checks (local)

CI's `deploy` job runs only `bash -n setup.sh` and `--help`, the compose
resolve, "The system suite's stack is sealed", "The system suite's scripts
parse" and the Caddyfile `adapt`. ShellCheck, `caddy fmt`, actionlint and the
published-port check run only here.

```bash
git ls-files -z '*.sh' | xargs -0 docker run --rm -v "$PWD:/mnt" -w /mnt koalaman/shellcheck:v0.11.0 --severity=warning
bash -n setup.sh && bash ./setup.sh --help >/dev/null
env="$S/guardian.env"
sed 's/^GUARDIAN_HOST=$/GUARDIAN_HOST=guardian.example.gov/' .env.example > "$env"
printf '%s\n' KC_IMPORT_REALM_FILE=standalone.json GUARDIAN_APP_URL=https://guardian.example.gov \
  GUARDIAN_API_URL=https://guardian.example.gov KEYCLOAK_PUBLIC_URL=https://guardian.example.gov/auth \
  GUARDIAN_OTLP_ENDPOINT=guardian.example.gov:443 NODE_UID=1000 >> "$env"
docker compose --env-file "$env" config --quiet 2>&1 | grep 'variable is not set' && echo FAIL
C=caddy:2.11.7-alpine   # the tag caddy/Dockerfile pins
docker run --rm -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" $C caddy fmt --diff /etc/caddy/Caddyfile \
  | grep -E '^[-+] ' && echo FAIL           # exits 0 either way; a -/+ line is drift
for tls in internal own acme; do for ip in "" 192.0.2.10; do   # GUARDIAN_HOST alone, and with GUARDIAN_HOST_IP
  docker run --rm -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -e GUARDIAN_HOST=guardian.example.gov -e GUARDIAN_HOST_IP=$ip \
    -e GUARDIAN_TLS=$tls -e GUARDIAN_ACME_EMAIL=ops@example.gov $C caddy adapt --config /etc/caddy/Caddyfile >/dev/null
done; done
actionlint                                  # reads .github/actionlint.yaml
docker compose --env-file "$env" config | grep -n 'published:'   # caddy's 443 only
```

Image builds, as CI's `images` job runs them:
`docker build --build-context anchorbin=bin -t guardian-ci/api api`, and
`docker build -t guardian-ci/<svc> <svc>` for `app caddy keycloak collector prometheus postgres`.
Add `--build-arg NODE_BASE=guardian/node-fips:<v>` only if that image already
exists. Remove the `guardian-ci/*` tags afterwards.

## Version pins: bump together

Find them with `git grep -nE 'node:2[0-9]-|(guardian|GUARDIAN_IMAGE_NAMESPACE:-guardian\})/(keycloak|postgres|collector|prometheus|api|app|caddy|node-fips):|caddy:2|cloudflared:|shellcheck:v|pnpm@|PNPM_VERSION=|actions/[a-z-]+@v|_VERSION=|_IMAGE=|DOCKER_CLI=' -- ':!*.png' ':!*pnpm-lock.yaml'`.

| Pin | Lives in |
|---|---|
| Node base `node:24-trixie-slim` | `api/Dockerfile`, `app/Dockerfile` (`ARG NODE_BASE`), `docker-compose.yml`, `.env.example`, `setup.sh` (message), `ci.yml` (`NODE_IMAGE`), `.github/actions/anchor-bins/action.yml` (`image`), `api/test/support/deployment.ts`, `app/lib/server/config.ts`, `app/lib/guardian/fixtures.ts`, `ci/run.sh`, `ci/system/system.env`, README, `api/README.md`, `docs/fips.md`, `docs/compliance.md`. Stays on the current LTS major and Debian stable. |
| Debian base `debian:trixie-slim@sha256:…` | `keycloak/Dockerfile`, `node-fips/Dockerfile`, `ci/system/machine.Dockerfile` (`ARG DEBIAN_BASE`), `api/test/support/conflux.Dockerfile` (`FROM`), one digest for all four |
| pnpm | `packageManager` in both `package.json` (also recorded in each lockfile), `PNPM_VERSION` in both Dockerfiles |
| TypeScript | held below 7 while ts-jest (`<7`) and typescript-eslint (`<6.1`) say so; check their peer ranges |
| NestJS | held at 11 while `context.md` names it (12 is out) |
| FIPS base | `node-fips/Dockerfile` (`NODE_VERSION`+`NODE_SHA256`, `OPENSSL_LIB_VERSION`+SHA on the 3.5 LTS line, `OPENSSL_FIPS_VERSION=3.1.2` which stays as the validated module, `DEBIAN_BASE` digest), `build-node-fips.sh` (`DEFAULT_TAG`), `.env.example`, `api/Dockerfile` comment, `app/components/console/views/deployment.tsx`, `docs/fips.md`, `docs/deployment.md`, README. Keep its Node major equal to the stock base's. Hash the tarballs yourself. |
| Keycloak | `keycloak/Dockerfile` (`KEYCLOAK_IMAGE` tag@digest, `DEBIAN_BASE`, and each BC-FIPS jar's version + SHA-256 — the versions in that Keycloak release's `pom.xml`, `bouncycastle.*fips.version`; `UPSTREAM_LOGIN_FTL_SHA256`, with `keycloak/themes/guardian/login/login.ftl` re-copied from the new release's keycloak.v2 and its guardian blocks put back — the build names the new hash), compose `image:` (`setup.sh` reads its `KC_IMAGE` from compose), `docs/deployment.md` `docker save` list, `docs/architecture.md`, README |
| Postgres + pgaudit | `postgres/Dockerfile` (`POSTGRES_IMAGE` `postgres:<18.x>-trixie`@digest, `PG_MAJOR`; PGDG's `postgresql-18-pgaudit` must exist for that Debian), compose (`PG_MAJOR` arg, `image:`), `docs/deployment.md`, `docs/architecture.md`, README |
| Collector, Prometheus | their `Dockerfile` `ARG …_IMAGE` tag@digest, compose `image:`, `docs/deployment.md`. Validate after a bump: `validate --config /etc/otelcol-contrib/config.yaml` (with an empty `/etc/otelcol/credentials/nodes.tokens` mounted) and `promtool check config /etc/prometheus/prometheus.yml` in the built images. A valid config proves neither the metric names nor the auth reload: the conflux e2e's "shows every machine exporting over OTLP on the telemetry routes" does, because its collector starts before any node is commissioned and guardian queries anchor's names verbatim. It caught `basicauth` reading its htpasswd only at start and the exporter's default `_ratio` suffix (2026-10-08). |
| Caddy | `caddy/Dockerfile` `CADDY_IMAGE` tag@digest, `ci.yml` (`deploy` job, the same tag@digest), this file's deployment checks |
| cloudflared | compose `image:` (`cloudflare/cloudflared:<ver>@sha256:…`, pulled, not built). Traveller's compose pins the same image by tag; keep the two on one release |
| Docker CLI | `ci/system/runner.Dockerfile` `DOCKER_CLI` tag@digest: the system runner's client, talking to the host daemon (API 1.44, Docker 25, the floor `inside.sh` checks) |
| conflux release | `ci/system/conflux.lock.json`: the release the system suite runs, checked by digest. Moves with conflux's releases, and must carry contract §8 (`93-cli-control`) |
| ShellCheck | this file's deployment checks (`koalaman/shellcheck:v…`) |
| Playwright image | derived from `app/pnpm-lock.yaml` by `app/e2e/docker.sh`, so bump `@playwright/test` |
| Actions | `actions/checkout`, `actions/upload-artifact`, `actions/download-artifact`, `actions/create-github-app-token` in `ci.yml` and `action.yml` |

Re-resolve each `@sha256:` digest for the new tag
(`docker buildx imagetools inspect <image>:<tag>`). Latest releases: `gh api
repos/<owner>/<repo>/releases/latest --jq .tag_name` (keycloak/keycloak,
prometheus/prometheus, open-telemetry/opentelemetry-collector-releases,
caddyserver/caddy, koalaman/shellcheck), Docker Hub's tag API for Postgres,
`https://nodejs.org/dist/index.json`, Maven metadata for the jars. Confirm each
upstream licence is unchanged.

## Dependencies, vulnerabilities, licences

```bash
ci/run.sh $N api pnpm outdated ; ci/run.sh $N app pnpm outdated
ci/run.sh $N api pnpm update --latest ; ci/run.sh $N app pnpm update --latest   # then review each major
ci/run.sh $N api pnpm audit ; ci/run.sh $N app pnpm audit
ci/run.sh $N api pnpm licenses list --json > "$S/api-licences.json"   # likewise app; flag anything not MIT/Apache-2.0/BSD/ISC/PostgreSQL-style permissive
```

`pnpm-workspace.yaml` `allowBuilds` gates postinstall scripts one package at a
time. Keep new packages denied unless one needs its build. A transitive
advisory with a patched release is fixed with `pnpm audit --fix --store-dir
/pnpm-store`, which writes range-scoped `overrides`; delete an override once
nothing resolves into its range. Licences: check `pnpm licenses list --prod`
for copyleft (console: `sharp`'s LGPL libvips is kept out with
`ignoredOptionalDependencies`); MPL in test or build tooling does not ship. The
repo has no image scanner, so image scanning is skipped unless one is added.

## Binaries (step 3)

**The pin.** The production genesis pin is anchor's release variable. It must
equal the `pin` in the shelf manifest:

```bash
PIN=$(gh variable get GENESIS_PIN -R veil-net/anchor)
SHELF=$(gh release view shelf -R veil-net/anchor --json targetCommitish --jq .targetCommitish)
gh release download shelf -R veil-net/anchor -p manifest.json -O - | jq -r .pin   # must equal $PIN
```

Without `gh`, the shelf manifest's `pin` is the same value, and
`ANCHOR_RELEASE_TOKEN` is whatever token reads the API (`ci/anchor-bins.mjs` reports
the pin it fetched against).

Never read or build against `../anchor/genesis/`. It has held a genesis key
beside a `genesis.pin` equal to production's, so treat it as the production
genesis key; and `make release` **mints a new genesis** when its pin file is
missing. Never use `../anchor/release/` either (built from that folder).

**Build** (anchor clean, at origin's default branch and at the proto lock's
commit):

```bash
A=../anchor; mkdir -p "$S/genesis"; printf '%s\n' "$PIN" > "$S/genesis/genesis.pin"
before=$(git -C $A status --porcelain)
make -C $A release GENESIS_DIR="$S/genesis" DIST_TARGETS=linux/amd64 RELEASE=.bin/guardian-release | tee "$S/release.log"
[ "$(ls -A "$S/genesis")" = genesis.pin ]                  # anything else means the mint rule fired: stop
grep -qx "release: pinning to $PIN" "$S/release.log"
R=$A/.bin/guardian-release
cmp -s $R/anchorctl-linux-amd64 $R/anchoradmin-linux-amd64 && echo "STOP: anchorctl is anchoradmin"
rm -f $R/anchoradmin-*
find bin -mindepth 1 -delete 2>/dev/null; mkdir -p bin
install -m 0755 $R/anchord-linux-amd64 $R/anchorctl-linux-amd64 bin/
[ "$(git -C $A status --porcelain)" = "$before" ]
```

**Fallback:** if `$PIN` is unavailable or `make release` fails, use
`ANCHOR_RELEASE_TOKEN=$(gh auth token) node ci/anchor-bins.mjs`, but only if
`$SHELF` equals the synced anchor HEAD. Otherwise leave `bin/` untouched and flag
it.

**Verify:**
- `ls bin` is exactly the two files, and `git ls-files bin` is empty
- `find . -name 'anchoradmin*' -not -path '*/node_modules/*'` is empty
- `sha256sum bin/*` equals `$R/` or the shelf manifest
- `bin/anchorctl-linux-amd64 -h 2>&1 | grep -qE '^ *root '` fails, and
  `bin/anchorctl-linux-amd64 -socket /nonexistent/a.sock root -out /nonexistent/k`
  refuses the way anchor's `scripts/client-is-locked.sh` expects (current anchor:
  exit 2, `unknown command "root"`; older lockdown builds exit 1 with "this build
  cannot create realm roots")
- the pinned `anchord` verifies `guardian.credentials`' chain from the pin
  (`InspectCredential`: the genesis realm ID the chain starts at is the pin) and
  issues a sub-realm beneath it, which a build pinned to anything else refuses
  with `not the pinned genesis`
- the pin equals the `release.pin` a traveller-issued credential carries, where
  it names one (it has been seen `null`)
- `docker build --build-context anchorbin=bin api` succeeds

**Pinned, always, and on the given credential.** A pinned `anchord` issues only
beneath its own genesis (`pinIssuing`), so nothing here mints a tree: every
suite runs the pinned pair in `bin/` on `guardian.credentials` (`SKILL.md`, The
credential you are given), and conflux on its own pinned build. Never build an
unpinned pair (anchor's `make dist`) for guardian, never relink an `anchord` to
another genesis, and never rebuild conflux against an unpinned anchor. Record `sha256sum bin/conflux anchor/bin/*` in conflux before a run and
confirm it after.

`api/src/testing/credential.ts` finds both (`GUARDIAN_TEST_CREDENTIAL` overrides the credential's path), and fails a suite that lacks either: the three real-`anchord` specs (`anchor.client`, `realm.admin-node`, `admin-node.client`) throw at import.
The real-`anchord` unit specs sign beneath the given realm (a lapsed link is a
sub-realm delegated with a window already over); `test:e2e`'s tree is the given
credential with unsigned fields changed in the run's own copies (`givenTree()`);
CI's unit job writes `GUARDIAN_SYSTEM_CREDENTIAL` to `guardian.credentials` for
its length. What needs a second tree — a lapsed or other-realm credential, a
renewal the realm above re-signed — has no equivalent from one credential, and
was dropped (the user's decision, 2026-10-17).

## Baseline (step 5; re-measure in step 7)

Same machine and same commands before and after, with a warm Docker layer cache
noted either way. Numbers go to `$S`, never into the repo.

| Metric | How |
|---|---|
| Stack cold start | `time ./setup.sh …` on the clean slate (images built and the stack healthy), then `docker compose down && time docker compose up -d --wait` warm |
| API boot to ready | `docker compose restart api` then poll `docker compose exec -T api node -e "fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"` |
| `anchord` sign latency | a scratch script in `$S` driving `AnchorDaemon`+`AnchorClient` against `bin/anchord-linux-amd64`, signing beneath `guardian.credentials`' realm key: median and p95 of 50 `issueRealmCred` (sub-realm delegation) and 50 `issueAnchorCred` (node credential). Run it with `TS_NODE_PROJECT=api/tsconfig.json pnpm exec ts-node --transpile-only` from `api/`. |
| Route latency | `(cd api && pnpm test:e2e --json --outputFile "$S/e2e.json")`, then each case's `duration` for the commissioning, manifest, and renewal cases (`--verbose` prints no per-case lines under this config), or a timing loop in `$S` against a kept (`E2E_KEEP=1`) stack |
| Postgres statements per route | with `E2E_KEEP=1`, run `ALTER SYSTEM SET log_min_duration_statement = 0; SELECT pg_reload_conf();` as `postgres` in `guardian-e2e-postgres`, replay one request per route, then count `duration:` lines in `/var/log/postgresql/` |
| Image sizes | `docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' \| grep '^guardian'` |
| Console build size | `du -sb app/.next/static` after `pnpm build` |
| Suite durations | wall time of `jest`, `test:e2e`, `app/e2e/docker.sh`, `test:e2e:live` |

## Clean slate (step 7)

The host may run the operator's own stack, and its `secrets/` holds a realm
credential that can't be re-derived. Never tear it down. A second checkout keeps
off it by naming its own stack in its `.env.example` (`COMPOSE_PROJECT_NAME`,
`GUARDIAN_IMAGE_NAMESPACE`, `GUARDIAN_VOLUME_PREFIX`, see
`docs/deployment.md#more-than-one-stack-on-a-host`); only 443 is shared. The
system suite (`ci/system/`) is that, sealed and scripted; this is the by-hand
version for the live suite:

1. `git clone --no-hardlinks . "$S/clean"` at the branch, with the pinned pair
   in its `bin/`.
2. Copy `guardian.credentials` (offline, no renewal pair) to
   `$S/clean/secrets/guardian_credential`, 0600, and remove that copy at
   teardown. Fill `.env.example` there: `GUARDIAN_HOST=localhost`, and the three
   names, all `clean`.
3. Stop the host's caddy (`docker compose stop caddy`, never `down -v`), which
   holds 443. Build the clean images with egress still open
   (`docker compose build` in `$S/clean`).
4. Block egress, e.g. `sudo iptables -I DOCKER-USER -s 172.16.0.0/12 ! -d
   10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 -j DROP`, then
   `time ./setup.sh --skip-build --seed-test-users` in `$S/clean`, then
   `pnpm test:e2e:live` from `$S/clean/app` (after `pnpm install`), then the
   `docs/deployment.md#verifying-a-deployment` commands. Remove the rule.
5. Tear down: `docker compose down -v` in `$S/clean`, `docker volume rm
   clean_{pg,kc,ca,edge}tls`, `docker image rm` every `clean/*`, then
   `rm -rf "$S/clean"` and `docker compose start caddy`
   in the host's checkout.
