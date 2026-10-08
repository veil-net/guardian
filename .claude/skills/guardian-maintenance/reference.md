# Reference: guardian commands, pins, binaries, measurements

Every command here was taken from the repo as it stands. Runs keep this file
accurate (`SKILL.md` step 8). Paths are relative to the guardian root.
`$S` is a scratch directory outside the repo: the session scratchpad, or
`mktemp -d`. Unix sockets go under `/tmp`, because a socket path is capped near
104 bytes.

## Layout

| Path | What |
|---|---|
| `setup.sh` | Validates `secrets/guardian_credential` and the settings, populates `secrets/` (secrets, PKI, BCFKS keystores, the rendered Keycloak realm, `secrets/.env`), stages the external TLS volumes, then runs `docker compose up -d --build --remove-orphans --wait`. Flags: `--no-start`, `--force`, `--skip-build`, `--seed-test-users`, `-h`. |
| `.env.example` | First-run settings: `GUARDIAN_PROFILE`, `GUARDIAN_MODE`, `GUARDIAN_HOST`, `GUARDIAN_TLS` (+`_CERT`/`_KEY`/`GUARDIAN_ACME_EMAIL`), `GUARDIAN_BIND_ADDR`, `KC_*`, `GUARDIAN_TELEMETRY`, `GUARDIAN_PROMETHEUS_URL`, `GUARDIAN_NODE_CREDENTIAL_DAYS`, `GUARDIAN_DELEGATION_DAYS`, `GUARDIAN_RENEWAL_LEAD_DAYS`, `NODE_BASE`. After the first run, `secrets/.env` is the configuration. |
| `profiles/{us-dod,au-ism,uk-mod}.env` | Session, password, lockout, and banner settings per baseline |
| `docker-compose.yml` | `postgres`, `keycloak`, `api`, `collector`, `prometheus`, `app`, and `caddy` (only caddy has `ports:`), on `guardian-internal` (`internal: true`) and `guardian-edge`. The api build takes `bin/` as the named context `anchorbin`. The `guardian_{pg,kc,ca,edge}tls` volumes are external. |
| `caddy/` | `Caddyfile` with snippets `tls-internal`/`tls-own`/`tls-acme`. Routes: `/auth*` to Keycloak, `POST /nodes/<uuid>/credential` to the API, `/opentelemetry.proto.collector.*` to the collector (h2c), everything else to the app. |
| `keycloak/` | `Dockerfile` (upstream + BC-FIPS jars from Maven Central), `entrypoint.sh`, `realms/{standalone,brokered}.json`, `scripts/configure-x509.sh` |
| `postgres/` | `Dockerfile` (upstream + `postgresql-<major>-pgaudit`), `conf/{postgresql.conf,pg_hba.conf}`, `init/01-init-databases.sh` |
| `collector/`, `prometheus/` | `Dockerfile` + `config.yaml` / `prometheus.yml` |
| `node-fips/Dockerfile`, `build-node-fips.sh` | Optional FIPS Node base: OpenSSL 3.1.2 FIPS provider, `--tag`, `--push`, `--platform`, `--force` |
| `api/` | NestJS: `src/{anchor,auth,config,conflux-node,crypto,database,guardian,health,observability,realm}`, `proto/anchor/v1/`, ts-proto output in `src/anchor/gen/`, `drizzle/` migrations, `test/` e2e |
| `app/` | Next.js BFF and console: `app/`, `components/`, `hooks/`, `lib/`, `stores/`, `e2e/` (Playwright + baselines), `e2e-live/` |
| `ci/run.sh`, `ci/anchor-bins.mjs` | Run a package command in a container. Fetch the shelf pair into `bin/`. |
| `.github/` | `workflows/ci.yml` (jobs `api`, `app`, `app-e2e`, `deploy`, `images`), `actions/anchor-bins/action.yml`, `actionlint.yaml` |
| `bin/` | Gitignored. Exactly `anchord-linux-amd64` and `anchorctl-linux-amd64` (pinned, lockdown). |
| `secrets/` | Gitignored. The deployment. Never read its contents into output, never commit it. |

## Running package commands

`ci/run.sh <image> <api|app> <command…>` runs a frozen install, then the
command, in a container as the calling user. The `node_modules` and pnpm store
live under `${GUARDIAN_CI_CACHE:-~/.cache/guardian-ci}`. This is how CI runs
everything. Use the same image CI pins (`NODE_IMAGE` in `ci.yml`, now
`node:24-bookworm-slim`). Host-side commands (`pnpm test:e2e`,
`pnpm test:e2e:live`, `drizzle-kit`) need `pnpm install --frozen-lockfile` in
that package first. The host has node, pnpm, go, docker (compose v2),
`actionlint`, `gh`, `jq`, `protoc`, and `make`. It has no `shellcheck`, so use
the container as CI does.

## API (`api/`)

```bash
N=node:24-bookworm-slim
ci/run.sh $N api pnpm exec eslint "{src,apps,libs,test}/**/*.ts"           # lint, no --fix
ci/run.sh $N api pnpm exec prettier --check "src/**/*.ts" "test/**/*.ts"  # format check
ci/run.sh $N api pnpm run build
ci/run.sh $N api pnpm exec jest [path]          # unit, including src/anchor/anchor.client.spec.ts against a real anchord
(cd api && pnpm test:e2e)                        # e2e on the host, both specs, maxWorkers 1
(cd api && pnpm test:e2e -- -t '<describe>')     # one area
(cd api && E2E_KEEP=1 pnpm test:e2e)             # keep guardian-e2e-* up for inspection, swept by the next run
```

- e2e prerequisites (`blocker()` in `api/test/support/deployment.ts`): `secrets/`
  populated, the `guardian_{pg,kc,ca}tls` volumes staged (`./setup.sh --no-start`
  does both), Docker, `bin/`, and for `conflux.e2e-spec.ts` a conflux checkout
  with `bin/conflux` (`CONFLUX_SRC`, default `../conflux`). The suite builds the
  API image every run, and builds Postgres, Keycloak, the collector, and
  Prometheus when missing. Everything is named `guardian-e2e-*`. Clear leftovers
  by hand with `docker rm -f $(docker ps -aqf name=guardian-e2e)` and
  `docker network rm $(docker network ls -qf name=guardian-e2e)`.
- **Drizzle:** `drizzle.config.ts` generates only, with no DB connection. A new
  migration is `(cd api && pnpm exec drizzle-kit generate --name <what_changed>)`.
  The `db:generate` script hard-codes `--name initial_schema`, so don't use it
  for a second migration. Migrations are applied at boot by `database.module.ts`
  from `drizzle/`. Never edit an applied `.sql` file or `drizzle/meta/`.
- **Proto:** today `api/proto/anchor/v1/` holds `common.proto` and
  `credentials.proto`, hand-copied, and `src/anchor/gen/` is ts-proto output with
  no script or lock. Step 2 adds the tooling, mirroring traveller (see
  `siblings.md`). Once it exists: `(cd api && pnpm proto:sync && pnpm proto && pnpm proto:check)`.
  ts-proto options are `outputServices=grpc-js,esModuleInterop=true,env=node,forceLong=bigint,oneof=unions,useOptionals=messages`.
  protoc must be the version anchor's Makefile pins (`PROTOC_VERSION`).

## Console (`app/`)

```bash
ci/run.sh $N app pnpm lint
ci/run.sh $N app sh -c 'pnpm exec next typegen && pnpm exec tsc --noEmit'
app/e2e/docker.sh                          # Playwright in mcr.microsoft.com/playwright:v<lockfile version>-noble: desktop, mobile, dark, axe, screenshots
app/e2e/docker.sh --update-snapshots=all   # only for an intended visual change
(cd app && pnpm test:e2e:live)             # against a deployed stack; reads secrets/.env and the seeded test users
ci/run.sh $N app pnpm build                # console build: record "First Load JS" and du -sb app/.next/static
```

`app/AGENTS.md` carries a block that `next dev` rewrites. Leave it as Next writes
it.

## Deployment checks (CI job `deploy`, runnable locally)

```bash
git ls-files -z '*.sh' | xargs -0 docker run --rm -v "$PWD:/mnt" -w /mnt koalaman/shellcheck:v0.11.0 --severity=warning
bash ./setup.sh --help >/dev/null
env="$S/guardian.env"
sed 's/^GUARDIAN_HOST=$/GUARDIAN_HOST=guardian.example.gov/' .env.example > "$env"
printf '%s\n' KC_IMPORT_REALM_FILE=standalone.json GUARDIAN_APP_URL=https://guardian.example.gov \
  GUARDIAN_API_URL=https://guardian.example.gov KEYCLOAK_PUBLIC_URL=https://guardian.example.gov/auth \
  GUARDIAN_OTLP_ENDPOINT=guardian.example.gov:443 NODE_UID=1000 >> "$env"
docker compose --env-file "$env" config --quiet 2>&1 | grep 'variable is not set' && echo FAIL
C=caddy:2.11.4-alpine   # the tag caddy/Dockerfile pins
docker run --rm -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" $C caddy fmt --diff /etc/caddy/Caddyfile \
  | grep -E '^[-+] ' && echo FAIL           # exits 0 either way; a -/+ line is drift
for tls in internal own acme; do
  docker run --rm -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -e GUARDIAN_HOST=guardian.example.gov \
    -e GUARDIAN_TLS=$tls -e GUARDIAN_ACME_EMAIL=ops@example.gov $C caddy adapt --config /etc/caddy/Caddyfile >/dev/null
done
actionlint                                  # reads .github/actionlint.yaml
docker compose --env-file "$env" config | grep -n 'published:'   # caddy's 443 only
```

Image builds, as CI's `images` job runs them:
`docker build --build-context anchorbin=bin -t guardian-ci/api api`, and
`docker build -t guardian-ci/<svc> <svc>` for `app caddy keycloak collector prometheus postgres`.
Add `--build-arg NODE_BASE=guardian/node-fips:<v>` only if that image already
exists. Remove the `guardian-ci/*` tags afterwards.

## Version pins: bump together

Find them with `git grep -nE 'node:2[0-9]-|guardian/(keycloak|postgres|collector|prometheus|api|app|caddy|node-fips):|caddy:2|shellcheck:v|pnpm@|PNPM_VERSION=|actions/[a-z-]+@v|_VERSION=|_IMAGE=' -- ':!*.png' ':!*pnpm-lock.yaml'`.

| Pin | Lives in |
|---|---|
| Node base `node:24-bookworm-slim` | `api/Dockerfile`, `app/Dockerfile` (`ARG NODE_BASE`), `docker-compose.yml` (3×), `.env.example`, `setup.sh` (message), `ci.yml` (`NODE_IMAGE`), `.github/actions/anchor-bins/action.yml` (`image`), `api/test/support/deployment.ts`, `app/lib/server/config.ts`, `app/lib/guardian/fixtures.ts`, the `app/components/console/views/deployment.tsx` text, README, docs |
| pnpm | `packageManager` in both `package.json`, `PNPM_VERSION` in both Dockerfiles |
| FIPS base | `node-fips/Dockerfile` (`NODE_VERSION`+`NODE_SHA256`, `OPENSSL_LIB_VERSION`+SHA, `OPENSSL_FIPS_VERSION=3.1.2` which stays as the validated module, `DEBIAN_BASE` digest), `build-node-fips.sh` (`DEFAULT_TAG`), `docs/fips.md`, README. Keep its Node major equal to the stock base's. |
| Keycloak | `keycloak/Dockerfile` (`KEYCLOAK_IMAGE` tag@digest, `DEBIAN_BASE`, `BC_FIPS_VERSION`, `BCTLS_FIPS_VERSION`, `BCUTIL_FIPS_VERSION`, `BCPKIX_FIPS_VERSION`), compose `image:`, `setup.sh` `KC_IMAGE`, `deployment.ts` `KC_IMAGE`, `docs/deployment.md` `docker save` list |
| Postgres + pgaudit | `postgres/Dockerfile` (`POSTGRES_IMAGE` tag@digest, `PG_MAJOR`), compose (`PG_MAJOR` arg, `image:`), `deployment.ts`, `docs/deployment.md` |
| Collector, Prometheus | their `Dockerfile` `ARG …_VERSION`, compose args and `image:`, `deployment.ts`, `docs/deployment.md` |
| Caddy | `caddy/Dockerfile` `CADDY_IMAGE` tag@digest, `ci.yml` (2×) |
| ShellCheck | `ci.yml` `koalaman/shellcheck:v…` |
| Playwright image | derived from `app/pnpm-lock.yaml` by `app/e2e/docker.sh`, so bump `@playwright/test` |
| Actions | `actions/checkout`, `actions/upload-artifact`, `actions/create-github-app-token` in `ci.yml` and `action.yml` |

Re-resolve each `@sha256:` digest for the new tag
(`docker buildx imagetools inspect <image>:<tag>`). Confirm each upstream licence
is unchanged.

## Dependencies, vulnerabilities, licences

```bash
ci/run.sh $N api pnpm outdated ; ci/run.sh $N app pnpm outdated
ci/run.sh $N api pnpm update --latest ; ci/run.sh $N app pnpm update --latest   # then review each major
ci/run.sh $N api pnpm audit ; ci/run.sh $N app pnpm audit
ci/run.sh $N api pnpm licenses list --json > "$S/api-licences.json"   # likewise app; flag anything not MIT/Apache-2.0/BSD/ISC/PostgreSQL-style permissive
```

`pnpm-workspace.yaml` `allowBuilds` gates postinstall scripts one package at a
time. Keep new packages denied unless one needs its build. The repo has no image
scanner, so image scanning is skipped unless one is added.

## Binaries (step 3)

**The pin.** The production genesis pin is anchor's release variable. It must
equal the `pin` in the shelf manifest:

```bash
PIN=$(gh variable get GENESIS_PIN -R veil-net/anchor)
SHELF=$(gh release view shelf -R veil-net/anchor --json targetCommitish --jq .targetCommitish)
gh release download shelf -R veil-net/anchor -p manifest.json -O - | jq -r .pin   # must equal $PIN
```

Never build against `../anchor/genesis/`. That folder is a local tree with its
own genesis (not production), and `make release` **mints a new genesis** when its
pin file is missing. The same goes for `../anchor/release/` (built from that
local genesis).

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
- the pinned `anchord` refuses a throwaway tree with `not the pinned genesis`.
  That is the check `binaries.sh` in traveller's skill runs, and it proves the
  pin without the genesis key.
- the pin equals the `release.pin` a traveller-issued credential carries
- `docker build --build-context anchorbin=bin api` succeeds

**The test pair.** A pinned `anchord` refuses to issue as any genesis but its own
(`pinIssuing` in anchor's `config.go`), and to start an anchor under any other
root. Every guardian suite mints a throwaway tree, so the suites need an
**unpinned** `anchord` and lockdown `anchorctl` built from the same anchor commit,
kept apart from `bin/`. Traveller's `api/scripts/anchor-build.mjs` builds that
pair into a gitignored `api/bin/`, and its `.github/actions/anchor` builds it in
CI. The production image keeps the pinned `bin/`. The e2e image is built from the
test pair under its own tag, never over the deployment's `guardian/api` tag. The
same applies to conflux: its `make anchor-bins` embeds `../anchor/release/`
first, then `../anchor/dist/`. For nodes that must run anchors under a throwaway
tree, build conflux against an unpinned `make -C ../anchor dist
DIST_TARGETS=linux/amd64`, passing `ANCHOR_SRC` set to a scratch folder that holds
only that `dist/`. Afterwards restore conflux's `anchor/bin/` and `bin/conflux`
(`make -C ../conflux anchor-bins build`).

## Baseline (step 5; re-measure in step 7)

Same machine and same commands before and after, with a warm Docker layer cache
noted either way. Numbers go to `$S`, never into the repo.

| Metric | How |
|---|---|
| Stack cold start | `time ./setup.sh …` on the clean slate (images built and the stack healthy), then `docker compose down && time docker compose up -d --wait` warm |
| API boot to ready | `docker compose restart api` then poll `docker compose exec -T api node -e "fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"` |
| `anchord` sign latency | a scratch script in `$S` driving `AnchorDaemon`+`AnchorClient` against the test pair, as `mintRealmCredential` in `api/test/support/deployment.ts` does: median and p95 of 50 `issueRealmCred` (sub-realm delegation) and 50 `issueAnchorCred` (node credential) |
| Route latency | `(cd api && pnpm test:e2e -- --verbose)` durations for the commissioning, manifest, and renewal cases, or a timing loop in `$S` against a kept (`E2E_KEEP=1`) stack |
| Postgres statements per route | with `E2E_KEEP=1`, run `ALTER SYSTEM SET log_min_duration_statement = 0; SELECT pg_reload_conf();` as `postgres` in `guardian-e2e-postgres`, replay one request per route, then count `duration:` lines in `/var/log/postgresql/` |
| Image sizes | `docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' \| grep '^guardian'` |
| Console build size | "First Load JS" from `pnpm build`, and `du -sb app/.next/static` |
| Suite durations | wall time of `jest`, `test:e2e`, `app/e2e/docker.sh`, `test:e2e:live` |

## Clean slate (step 7)

The host may run the operator's own stack, and its `secrets/` holds a realm
credential that can't be re-derived. Never tear it down. Run the clean slate in a
separate worktree instead:

1. `git worktree add "$S/clean" HEAD`. Its `secrets/` is empty and its compose
   project (`clean`) has its own named volumes. Put the **test pair** in its
   `bin/` (a throwaway tree needs an unpinned `anchord`).
2. Stop the host's stack if it is running (`docker compose stop`, never `down -v`),
   because 443 and the external `guardian_*tls` volumes are shared.
3. Mint a throwaway credential with the test pair (`mintRealmCredential()` in
   `api/test/support/deployment.ts`, base64 of its JSON) into
   `$S/clean/secrets/guardian_credential`. Use no renewal pair for the offline
   case. Fill `.env.example` there (`GUARDIAN_HOST=localhost`).
4. Block egress if the host allows it, e.g. `sudo iptables -I DOCKER-USER -s
   <guardian-edge and internal subnets> ! -d 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 -j DROP`.
   Remove the rule afterwards. Without sudo, say egress wasn't enforced.
5. `time ./setup.sh --seed-test-users` in `$S/clean`, then `pnpm test:e2e:live`
   from `$S/clean/app` (after `pnpm install`), then the
   `docs/deployment.md#verifying-a-deployment` commands.
6. Tear down: `docker compose down -v` in `$S/clean`, then
   `git worktree remove --force "$S/clean"`. Re-stage the host's TLS volumes with
   `./setup.sh --no-start` in the main checkout (it overwrites nothing in
   `secrets/`), and `docker compose up -d --wait` if the stack was running.
