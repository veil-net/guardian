# Reference: guardian commands, pins, binaries, measurements

Every command here was taken from the repo as it stands. Runs keep this file
accurate (`workflow.md` step 8). Paths are relative to the guardian root.
`$S` is a scratch directory outside the repo: the session scratchpad, or
`mktemp -d`. Unix sockets go under `/tmp`, because a socket path is capped near
104 bytes.

## Layout

| Path | What |
|---|---|
| `setup.sh` | Standalone installer and deployment updater supporting both Docker Compose (`--target docker`) and Kubernetes (`--target k8s`, via `kubectl` + `helm` + existing cert-manager, with no local Docker daemon or repo clone required). On a fresh interactive run, prompts Docker vs Kubernetes; on re-runs, auto-detects from `secrets/k8s.env`/`secrets/values.yaml` vs `secrets/.env`; defaults to `docker` in `--non-interactive`. In Kubernetes mode, auto-discovers files in `secrets/`, writes zero-secret `secrets/values.yaml` + `secrets/k8s.env` (`0600`), reconciles namespace and Secrets via `kubectl apply -f -` over stdin (preserving existing internal keys across upgrades), and deploys `oci://<namespace>/charts/guardian` (or `./charts/guardian` in checkout / `--chart PATH`) via `helm upgrade --install`. In Docker mode, extracts `docker-compose.yml` and `.guardian/` from `${IMAGE_NAMESPACE}/deploy:${IMAGE_TAG}`, manages `secrets/.env`, PKI, external TLS volumes, and Keycloak reconciliation. Flags: `--credential PATH`, `--target docker\|k8s`, `--k8s-namespace NAME`, `--release NAME`, `--kube-context CTX`, `--values PATH`, `--chart PATH`, `--chart-version VER`, `--build`, `--tag TAG`, `--namespace NS`, `--interactive`, `--non-interactive`, `--no-start`, `--force`, `--skip-build`, `--channel latest\|dev-latest`, `--conflux FILE\|DIR`, `--first-admin NAME`, `--seed-test-users`, `-h`. |
| `.env.example` | First-run settings template: `GUARDIAN_PROFILE`, `GUARDIAN_REPORT_MARKING` (empty takes the profile's marking; API refuses >64 printable chars or `<`, `"`, `\`), `GUARDIAN_MODE`, `GUARDIAN_HOST`, `GUARDIAN_HOST_IP` (optional second IPv4 on caddy's site and edge cert), `GUARDIAN_TLS` (`internal`\|`own`\|`acme`, +`_CERT`/`_KEY`/`_CA`/`GUARDIAN_ACME_EMAIL`), `GUARDIAN_BIND_ADDR`, `GUARDIAN_INGRESS` (`direct`\|`cloudflare`: OTLP/gRPC travels over `GUARDIAN_HOST:443` in both modes; setup.sh derives `COMPOSE_PROFILES=tunnel`, checks `secrets/cloudflared_token`, refuses `acme`, and derives `GUARDIAN_OTLP_CA_FILE`), `KC_*`, `GUARDIAN_PROMETHEUS_URL`, `GUARDIAN_NODE_CREDENTIAL_DAYS`, `GUARDIAN_DELEGATION_DAYS`, `GUARDIAN_RENEWAL_LEAD_DAYS`, optional `GUARDIAN_INBAND_INTERVAL_SECONDS`/`GUARDIAN_METRIC_INTERVAL_SECONDS`, `GUARDIAN_CONSOLE_CONTROL` (`on`/`off`), `GUARDIAN_CONFLUX_UPDATES` (`on`/`off`), brokered `AGENCY_IDP_*` and `AGENCY_GROUP_*`, `NODE_BASE`, `COMPOSE_PROJECT_NAME`, `GUARDIAN_IMAGE_NAMESPACE` (default `ghcr.io/veil-net/guardian`), `GUARDIAN_IMAGE_TAG` (default `latest`), `GUARDIAN_VOLUME_PREFIX`. After the first run, `secrets/.env` is the configuration. |
| `profiles/{us-dod,au-ism,uk-mod}.env` | Session, password, lockout, and banner settings per baseline. The banner (`GUARDIAN_LOGIN_BANNER_*`) is written into the rendered realm as `attributes.guardianLoginBanner{Title,Text}`, not substituted. What the API alone reads of a profile is in `api/src/config/`: `profiles.ts` (the three names, each one's report marking) and `deadlines.ts` (the dates the plan and the readiness report measure against). |
| `docker-compose.yml` | `postgres`, `keycloak`, `api`, `collector`, `prometheus`, `app`, `mcp`, and `caddy` (only caddy has `ports:`), on `guardian-internal` (`internal: true`) and `guardian-edge`; plus `cloudflared` under the `tunnel` profile (started only with `GUARDIAN_INGRESS=cloudflare`), on `guardian-edge` with `guardian_catls` mounted and the `cloudflared_token` secret. The api build takes `CONFLUX_CHANNEL` as a build arg, and the api a `guardian_conflux` volume (`/var/lib/conflux`, the releases the updater took). Images are `${GUARDIAN_IMAGE_NAMESPACE:-ghcr.io/veil-net/guardian}/<svc>:${GUARDIAN_IMAGE_TAG:-latest}`; the `${GUARDIAN_VOLUME_PREFIX:-guardian}_{pg,kc,ca,edge}tls` volumes are external. The api alone gets `keycloak_accounts_client_secret`, `keycloak_audit_client_secret`, and `keycloak_service_accounts_client_secret`. Both the api and the app get `GUARDIAN_PROFILE`; the api alone `GUARDIAN_REPORT_MARKING` (`:-`, empty unless set). |
| `caddy/` | `Caddyfile` with snippets `tls-internal`/`tls-own`/`tls-acme` and `routes`, which two sites import: `GUARDIAN_HOST`/`GUARDIAN_HOST_IP` on 8443 (the published 443) and the Cloudflare tunnel's on 8444 (`CADDY_TUNNEL_PORT`, published nowhere), whose server alone trusts `CF-Connecting-IP`; every proxy sends `X-Forwarded-For: {client_ip}`. Routes: `/auth*` to Keycloak, `POST /nodes/<uuid>/credential` and GET/HEAD `/ca/<slug>/{ca.crl,root.crl,chain.pem,root.pem}` to the API, `/opentelemetry.proto.collector.*` to the collector (h2c), everything else to the app. |
| `keycloak/` | `Dockerfile` (upstream + BC-FIPS jars from Maven Central; stage `theme` checks upstream's `login.ftl` against `UPSTREAM_LOGIN_FTL_SHA256`), `entrypoint.sh`, `realms/{standalone,brokered}.json` (`loginTheme: guardian`), `themes/guardian/login/` (the AC-8 notice: `login.ftl`, a copy of keycloak.v2's with guardian blocks, plus `theme.properties` declaring cache-busted `favicons.{svg,ico}`, `messages/`, `resources/css/guardian-login.css`, `resources/img/{shield.svg,guardian-icon.svg,guardian-favicon.ico}`, and `resources/js/veilnet-globe.js`, a plain-script copy of the console's mark, `app/components/veilnet-mark.tsx`), `scripts/configure-x509.sh` |
| `postgres/` | `Dockerfile` (upstream + `postgresql-<major>-pgaudit`), `conf/{postgresql.conf,pg_hba.conf}`, `init/01-init-databases.sh` |
| `collector/`, `prometheus/` | `Dockerfile` + `config.yaml` / `prometheus.yml` |
| `node-fips/Dockerfile`, `build-node-fips.sh` | Optional FIPS Node base: OpenSSL 3.1.2 FIPS provider, `--tag`, `--push`, `--platform`, `--force` |
| `api/` | NestJS: `src/{accounts,agent,anchor,audit,auth,common,config,conflux,conflux-node,crypto,data-nodes,database,defence,findings,flow-records,guardian,health,idp,inventory,observability,pki,policies,realm,realm-control,service-accounts}` (`auth/permissions.ts`: authoritative 22-resource `<resource>:read\|write` RBAC catalogue (17 delegable to service accounts); `defence/`: `DefenceModule` with `GET /defence/{overview,catches,protections}`; `common/`: paging, CSV streaming and file answers every log shares; `keycloak.ts`, the base every Keycloak service client extends: token, retry, deadline, refusals in the client's own words; `turns.ts`, work one at a time, each after the last has settled, whole or per key; `backoff.ts`, the pace of whatever waits on the signer), `src/testing/` (spec support), `proto/anchor/v1/` + `proto/anchor.lock.json`, ts-proto output in `src/anchor/gen/`, `scripts/` (proto tooling; `conflux.mjs`, which stages a conflux release in the image), `drizzle/` (ordered incremental Drizzle SQL migrations), `test/` e2e (`support/traveller-stub.mjs` is the traveller stub), gitignored `.bin/` (protoc) and `conflux-local/` (setup.sh `--conflux`). `src/conflux/`: `conflux.release.ts` (fetch, check, stage), `conflux.updater.ts` (hourly, on trial), `conflux.pin.ts` (the realm id the credential's genesis makes, proven against `anchord`), `conflux.service.ts`/`.controller.ts` (`GET /conflux`, `GET /conflux/:name`, `POST /conflux/check`) |
| `mcp/` | NestJS MCP server (`mcp/Dockerfile`, `src/{auth,common,config,guardian,health,mcp,oauth}`, `src/testing/` spec support outside the build): Streamable HTTP MCP endpoint for service accounts (`guardian-sa-*`), tool/prompt gating on the `<resource>:read\|write` RBAC catalogue; `oauth/`, the OAuth metadata and `POST /oauth/token` a person's agent is linked by in Claude or ChatGPT |
| `app/` | Next.js BFF and console: `app/` (including VeilNet globe brand icons `icon.svg`, `favicon.ico`, `apple-icon.png`), `components/`, `hooks/`, `lib/`, `stores/`, `e2e/` (Playwright + baselines), `e2e-live/`, `e2e-system/` (the system suite's specs, `playwright.system.config.ts`) |
| `ci/run.sh` | Run a package command in a container. |
| `ci/tree/` | Offline static realm-tree fixture (`ci/tree/guardian.credentials`) for format/sample unit tests and custom-pin local builds; live CI suites run on `latest`/`dev-latest` from public `veil-net/anchor-public-releases` + `GUARDIAN_DEV_TEST_CREDENTIAL` (`ci/tree/README.md`) |
| `ci/anchor-pair.sh`, `ci/conflux-build.sh` | Fetch `latest`/`dev-latest` pair from public `veil-net/anchor-public-releases` (`ci/anchor-pair.sh`, verifying SHA-256 digests and lockdown `anchorctl`, no token required); build conflux around it from conflux at a release's commit (`ci/conflux-build.sh`). Both cached under `GUARDIAN_CI_CACHE` (`docs/ci.md`) |
| `ci/setup-channel.sh` | Runs `setup.sh`'s own preflight in a scratch copy, with docker, openssl and python3 stood in for, over every way the conflux channel is chosen: first run, `--channel`, a channel or a conflux kept, and each refusal. No docker, no network |
| `ci/setup-wizard.sh` | Exercises `setup.sh`'s standalone installer mode (bundle extraction without a repo checkout, air-gapped `--skip-build`), interactive first-install wizard, validation re-prompts, brokered/Cloudflare/own-TLS/ACME/advanced flows, update mode (missing-only prompts, invalid-value repair, newly introduced template settings, `--credential` rotation, byte-for-byte preservation), `--channel`/`--tag` symmetry, `--non-interactive` fail-fast, and `--build`/`--conflux`/FIPS refusals outside a repo checkout |
| `ci/setup-k8s.sh` | Exercises `setup.sh`'s Kubernetes deployment mode (`--target k8s` and interactive target choice `2`), cross-target flag guards, Docker-free preflight, `./secrets/` auto-discovery, zero-secret `secrets/values.yaml` + `secrets/k8s.env` generation across LoadBalancer/Ingress/Cloudflare + ClusterIssuer/Issuer/private-CA + standalone/brokered + advanced settings (with exported `values.yaml` validated via `alpine/helm:4.3.3` `lint --strict` and `template`), stdin-only `kubectl` Secret reconciliation (preserving existing keys on upgrade, exact 32-byte `guardian_seal_key`, zero secret leaks in argv/stdout/`values.yaml`), `helm upgrade --install` invocation (OCI `latest` & `0.0.0-dev` + local `--chart` + `--kube-context`), and unreachable-cluster preflight safety |
| `ci/deploy-bundle.sh` | By default (CI) verifies the `deploy/Dockerfile` offline scratch bundle contents and standalone `docker-compose.yml` GHCR image resolution; with `--checks` (local) verifies `.github/workflows/publish.yml` policy, console/Keycloak cache-busted brand icon parity, and `ci/system/redact.py` fail-closed self-tests (with `--all` running both; runs Python inside pinned `python:3.13-slim` container) |
| `ci/collector-check.sh` | Verifies `collector/Dockerfile` and `collector/config.yaml` end to end: `otelcol-contrib validate` plus live OTLP gRPC container check against a mock API `/otlp/v1/logs` sink and Prometheus scrape (forged `guardian_node` override, `guardian.authorization` scrub, resource label allowlist, `role=server` vs `role=client` swap, `source=interfaces` drop, `log.body` clear, and attribute allowlist/caps) |
| `ci/system/` | The system suite: `run.sh` (host: bash and docker only; `--conflux FILE`, `--credential` defaulting to `$GUARDIAN_TEST_CREDENTIAL` or `ci/tree/guardian.credentials`), `inside.sh` (the run, in `runner.Dockerfile`'s image), `sweep.sh`, `redact.py`, `system.env` (its settings), `compose.system.yml` (sealed topology), `prometheus.yml` (5 s scrape), `machine.Dockerfile` + `machine/` (systemd, conflux, test services) |
| `charts/guardian/` | Kubernetes Helm chart (1.28+) deploying the full Guardian stack from GHCR images; assumes cert-manager is already installed (`tls.issuerRef`), provisions namespace-local internal PKI via cert-manager self-signed CA (Postgres TLS + Keycloak strict-FIPS BCFKS), runs OTel Collector as an `api` Pod sidecar over `emptyDir` + loopback `hostAliases`, isolates Cloudflare Tunnel (`caddy-tunnel:8444`) and inter-pod traffic with `NetworkPolicy`, and provides `docs/kubernetes.md`. |
| `ci/helm-check.sh` | Verifies `charts/guardian/files/realms/*.json` parity with `keycloak/realms/`, runs batched `helm lint --strict` and `helm template` in pinned `alpine/helm:4.3.3` across standalone/brokered/profiles/ClusterIssuer/Issuer/Ingress/cloudflared/boolean-banner/name-length matrices, and checks required-value guards, `NetworkPolicy` coverage (including `cloudflared`), and `0440` secret mounts. |
| `deploy/` | `Dockerfile` + `Dockerfile.dockerignore`: minimal `FROM scratch` bundle image carrying `docker-compose.yml`, `.env.example`, `profiles/*.env`, and `keycloak/realms/*.json` for standalone `setup.sh` deployments without a repo checkout |
| `.github/` | `workflows/ci.yml` (jobs `anchor`, `conflux`, `api`, `mcp`, `app`, `app-e2e`, `deploy`, `image-api`, `images`, `system`), `workflows/publish.yml` (manual `workflow_dispatch` on `main` publishing all 8 stack images + `deploy` bundle to `ghcr.io/veil-net/guardian/<svc>` with provenance and atomic fan-in tagging), `workflows/branch-flow.yml` with `scripts/branch-flow.sh`, `actionlint.yaml` |
| `conflux-ci/` | Gitignored. The conflux CI builds around the pair (`conflux-ci/conflux`, the `conflux` job's artifact), which the certificate specs run `conflux cert` from (`src/testing/credential.ts` `PINNED_CONFLUX`; `GUARDIAN_TEST_CONFLUX` overrides). Copy `$S/conflux` there after step 3. |
| `bin/` | Gitignored. The anchor pair fetched from public `veil-net/anchor-public-releases`, `anchord-linux-amd64` and `anchorctl-linux-amd64` (lockdown), which the specs run. No deployment reads it. |
| `secrets/` | Gitignored. The deployment. Never read its contents into output, never commit it. |

## Running package commands

`ci/run.sh <image> <api|app|mcp> <command…>` runs a frozen install, then the
command, in a container as the calling user. The `node_modules` and pnpm store
live under `${GUARDIAN_CI_CACHE:-~/.cache/guardian-ci}`. This is how CI runs
everything. Use the same image CI pins (`NODE_IMAGE` in `ci.yml`, now
`node:26-trixie-slim`). Host-side commands (`pnpm test:e2e`,
`pnpm test:e2e:live`, `drizzle-kit`, `pnpm proto*`) need
`pnpm install --frozen-lockfile` in that package first. The host has node, pnpm,
go, docker (compose v2), `actionlint`, `gh`, `jq`, `protoc` (host may trail `api/scripts/protoc.mjs`, currently `37.1` — let `scripts/protoc.mjs` fetch the pinned one or pass `PROTOC=`),
`openssl`, `make`, and non-interactive `sudo`. It has no `shellcheck`, so use
the container.

**On a host that is not the maintainer's** (a cloud sandbox): `actionlint` and
`shellcheck` run from their images (`rhysd/actionlint`, `koalaman/shellcheck`);
Docker Hub's rate limit is met with a registry mirror in `/etc/docker/daemon.json`
(`mirror.gcr.io`); and where outbound TLS is intercepted, containers need the
interceptor's CA: build local shadows of the Node and Playwright images with it
(same tags for `docker run`, and passed as `--build-arg NODE_BASE=`/`DEBIAN_BASE=`
for image builds, since BuildKit resolves a public tag remotely). Nothing of that is
committed, and it is said in the summary. Seen on 2026-11-02:
- Debian's mirrors are plain HTTP, which an HTTPS-only proxy refuses: the
  `DEBIAN_BASE` shadow (`mirror.gcr.io/library/debian@<the pinned digest>`) switches
  `/etc/apt/sources.list.d/debian.sources` to https, sets `Acquire::https::CAInfo`
  to the CA, and puts the CA in `/usr/local/share/ca-certificates/` as well, so the
  `ca-certificates` a Dockerfile installs carries it to curl (Keycloak's BC-FIPS
  jars). Maven Central answers 429 now and then: build again after a pause.
- A Playwright image is about 2 GB to pull: prune finished scratch images and stale
  `GUARDIAN_CI_CACHE/node_modules/<package>-<hash>` trees (only the current
  lockfiles' are used) before a full `e2e/docker.sh` run.
- pnpm 12 ignores `npm_config_store_dir`: an install without `--store-dir` in a
  container whose checkout is a mount writes `.pnpm-store/` into the checkout
  (`pnpm_config_store_dir`, or the flag, avoids it); delete it, never commit it.
- The collector's pipelines are proved with synthetic records: a scratch copy of
  `collector/config.yaml` with the receiver on plain OTLP/HTTP at loopback and
  `otlp_http/inventory` pointed at a listener that writes each request out, then
  `POST /v1/logs` with records `src/testing/otlp.ts` builds (observed flows of
  each source, a probe summary, a refusal, a circuit, a daemon line): the
  listener must get the observed flows, probe summaries and refusals alone,
  with the bearer, and the Prometheus exporter the `anchor_flow_*`
  and `anchor_circuit_bytes_total` counters. Keep `bearertokenauth/nodes` and
  `include_metadata` on the scratch receiver, with a tokens file holding one
  node's line, and send records whose `guardian_node` names another node: every
  series and inventory record must come out under the token's node, and no
  label or attribute may carry the header.

**Where containers cannot reach the network at all** (an egress proxy on the
host's loopback, and a policy that refuses relaying it or giving containers the
host's network, as on 2026-10-17): run the package commands on the host instead
of through `ci/run.sh`, and keep containers to the network-free tools (ShellCheck,
Caddy, actionlint, a `postgres -C` check in the pinned image).
- pnpm at the pinned version from npm (`npm i --prefix "$S/pnpm" pnpm@<ver>`, then
  that `node_modules/.bin` first on `PATH`; corepack 0.34 cannot run pnpm 12,
  0.36 can, and Node 25 and later ship no corepack at all, which is why
  `ci/run.sh` installs the corepack its `COREPACK` line names from npm into an
  image that lacks it, and the system runner's image the same one).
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

**Reading CI's proof** (the job logs, through the GitHub MCP tools where `gh`
cannot read them), before a merge:
- `System`: after its Playwright summary, `N tests ran of the N the suite holds,
  none skipped` (`ci/system/inside.sh` fails a whole run that skipped one or ran fewer).
- `API · unit`: `Test Suites: N passed`, the five real-`anchord` specs among them
  (`anchor.client`, `admin-node.client`, `realm.admin-node`, `conflux.pin`,
  `conflux-node.sample`: the ones that start the pinned `anchord`, through
  `startSigner` or `PINNED_ANCHORD`),
  and `pki.tool`, which runs the real `conflux cert` (`PINNED_CONFLUX`).
- `anchor`: `anchor-pair: bin/anchord-linux-amd64 (…) and anchorctl-linux-amd64 (…), <channel>, pinned to <pin>`, fetched from public `veil-net/anchor-public-releases`. `conflux`: the commit the channel's release names, and
  `conflux-build: …, conflux <version> (<that commit>)`.
- `Image · api`: the conflux stage staged the channel's release and its checks
  passed.

Inside `ci/run.sh`, a pnpm command that writes the lockfile needs
`--store-dir /pnpm-store`. A change pnpm refuses to apply under
`--frozen-lockfile` (a new pnpm major, `ignoredOptionalDependencies`) needs one
non-frozen install: the `docker run` line in `ci/run.sh` with
`pnpm install --store-dir /pnpm-store --no-frozen-lockfile`. pnpm rewrites
`pnpm-workspace.yaml` when a new package wants a build script; settle it by name
under `allowBuilds`.

## API (`api/`)

```bash
N=node:26-trixie-slim
ci/run.sh $N api pnpm exec eslint "{src,apps,libs,test}/**/*.ts"           # lint, no --fix
ci/run.sh $N api pnpm exec prettier --check "src/**/*.ts" "test/**/*.ts"  # format check
ci/run.sh $N api pnpm run build
ci/run.sh $N api pnpm exec tsc --noEmit -p tsconfig.json   # the specs' and the e2e suite's types, which the build and ts-jest never check (CI's `api` job)
GUARDIAN_TEST_CREDENTIAL=/path/to/dev-guardian.credentials ci/run.sh $N api pnpm test [path]   # unit, under --experimental-vm-modules (Nest 12 is ESM only; a bare `jest` fails every suite); the real-anchord specs run on `bin/` (`dev-latest`) and `GUARDIAN_TEST_CREDENTIAL` (Binaries)
(cd api && pnpm test:e2e)                        # e2e on the host, both specs, maxWorkers 1
(cd api && pnpm test:e2e test/app.e2e-spec.ts -t '(realms|nodes) ')   # one area, with the describes it builds on (nodes needs realms' sub-realms). pnpm 12 passes `--` on literally, and jest then finds no tests
(cd api && E2E_KEEP=1 pnpm test:e2e)             # keep guardian-e2e-* up for inspection, swept by the next run
```

- e2e prerequisites (`blocker()` in `api/test/support/deployment.ts`): `secrets/`
  populated, the `guardian_{pg,kc,ca}tls` volumes staged (`./setup.sh --no-start`
  does both; on a host with no deployment, write `secrets/guardian_credential`
  from your delegated dev-genesis credential (`GUARDIAN_TEST_CREDENTIAL`) and `secrets/.env` from
  `ci/system/system.env` without its `COMPOSE_*`, `GUARDIAN_IMAGE_NAMESPACE`,
  `GUARDIAN_VOLUME_PREFIX` and `GUARDIAN_SYSTEM_RUN` lines, then
  `./setup.sh --no-start --conflux <the conflux built in step 3>`), Node 26 on the
  host (a host on 22 can take `/usr/local/bin/node` out of `node:26-trixie-slim`), Docker, the CI pair in `bin/`, and a conflux checkout whose
  `bin/conflux` carries that pair (`CONFLUX_SRC`, default `../conflux`;
  `ci/conflux-build.sh` puts it there): the image is built from it as a local
  conflux, as `setup.sh --conflux` builds one. The suite runs on an `--internal`
  network with no egress, stubs
  traveller, and builds every image every run as `guardian-e2e/*:test`. The two
  specs share container names, so never run them concurrently. Everything is
  named `guardian-e2e-*`. Clear leftovers by hand with
  `docker rm -f $(docker ps -aqf name=guardian-e2e)`,
  `docker network rm $(docker network ls -qf name=guardian-e2e)`, the
  `guardian-e2e-collector-credentials` volume, and `"${TMPDIR:-/tmp}"/guardian-e2e-*`
  (each run's work directory: the API's build context, a conflux in it); a run
  sweeps all of them first, the work directories only where they are its user's.
- `conflux.e2e-spec.ts`'s nodes need a kernel with IPv6: anchor's overlay
  addresses are IPv6, so without it (no `/proc/sys/net/ipv6`)
  `conflux.service` exits with "this host will not give this process a TUN
  device: it has no IPv6" and every case fails on reachability, whatever the
  Debian. Check `journalctl -u conflux` in a kept node's container before
  suspecting the image; where the host has no IPv6, the system suite in CI is
  the conflux run.
- **Drizzle:** `drizzle.config.ts` generates only, with no DB connection.
  Deployments upgrade in place (Rule 4), so a change to `schema.ts` appends one
  generated migration, `(cd api && pnpm db:generate <what_it_does>)`, and never
  edits one already on `main`; the SQL, the snapshot and the journal are the
  tool's alone. They are applied at boot by `database.module.ts` from
  `drizzle/`. `pnpm exec drizzle-kit check`, and `pnpm exec drizzle-kit generate
  --name probe` answering "No schema changes", are the drift check.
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
ci/system/run.sh --conflux "$S/conflux" [--keep] [--grep <spec>] [--evidence]   # on the CI tree (Binaries)
ci/system/run.sh --sweep                                                     # remove whatever runs left
```

Run it from a full clone of the branch (`git clone --no-hardlinks . "$S/sys"`,
then check the branch out there), never a `git worktree`: `inside.sh` runs
`git ls-files` in a container, which a worktree's `.git` file cannot serve.
Sealed (`compose.system.yml`), in its own copy of the tree and under its own
names, so it leaves this host's deployment alone. Its nodes run systemd, so
the host needs cgroup v2 (the preflight refuses otherwise); where it has not,
CI's `system` job on the pull request is the run. One run per host (a lock in
`/tmp/guardian-system-lock`). The report, its test results and the logs land
in `system-report/` (`--artifacts`), all redacted (`ci/system/redact.py`,
inside the report's zipped attachments too). `--evidence` adds `evidence/`, a
screenshot of each key page with every `[data-sensitive]` field masked
(`app/e2e-system/support/evidence.ts`); CI's run passes it, so a pull request's
`system-report` artifact shows what the stack and its nodes looked like.
Wall time: record it with the baseline.

## Deployment checks (local)

CI's `deploy` job runs only `bash -n setup.sh` and `--help`, the channel
choice (`ci/setup-channel.sh`), OTLP ingress/TLS derivation and the Cloudflare gRPC check (`ci/setup-otel.sh`),
the standalone installer & guided wizard (`ci/setup-wizard.sh`), the Kubernetes wizard (`ci/setup-k8s.sh`), the deploy bundle & standalone compose resolve (`ci/deploy-bundle.sh`; `--checks` locally runs `publish.yml` policy, icon parity, and `redact.py` fail-closed self-tests), the Kubernetes Helm chart (`ci/helm-check.sh`), the compose
resolve, "The system suite's stack is sealed", and "The system suite's scripts
parse". CI's `images` job runs `ci/caddy-check.sh "$TAG"` (`caddy`: Caddyfile `adapt` and live header, listener, method, TLS 1.2+, and rate-limit checks) and `ci/collector-check.sh "$TAG"` (`collector`: `otelcol-contrib validate` and live OTLP gRPC identity-override, header-scrub, allowlist, role-swap, and attribute-cap checks). ShellCheck, `caddy fmt` (`ci/caddy-check.sh --fmt`), actionlint and the
published-port check run only here.

```bash
git ls-files -z '*.sh' | xargs -0 docker run --rm -v "$PWD:/mnt" -w /mnt koalaman/shellcheck:v0.12.0 --severity=warning
bash -n setup.sh && bash ./setup.sh --help >/dev/null
bash ci/setup-channel.sh                       # no docker, no network: setup.sh's preflight in a scratch copy
bash ci/setup-otel.sh                          # OTLP ingress/TLS validation and derivation; the Cloudflare gRPC check's answers
bash ci/setup-wizard.sh                        # standalone installer, wizard, update mode, non-interactive guard
bash ci/deploy-bundle.sh                       # deploy/Dockerfile bundle & standalone compose resolve
bash ci/deploy-bundle.sh --checks              # publish.yml policy, console/Keycloak icon parity, and redact.py fail-closed self-tests
bash ci/collector-check.sh                     # builds collector, runs otelcol-contrib validate and live OTLP gRPC -> Prometheus & /otlp/v1/logs pipeline checks
bash ci/helm-check.sh                          # charts/guardian realm parity, helm lint --strict, template matrix, required-value guards
env="$S/guardian.env"
sed 's/^GUARDIAN_HOST=$/GUARDIAN_HOST=guardian.example.gov/' .env.example > "$env"
printf '%s\n' KC_IMPORT_REALM_FILE=standalone.json GUARDIAN_APP_URL=https://guardian.example.gov \
  GUARDIAN_API_URL=https://guardian.example.gov KEYCLOAK_PUBLIC_URL=https://guardian.example.gov/auth \
  GUARDIAN_OTLP_ENDPOINT=guardian.example.gov:443 NODE_UID=1000 GUARDIAN_LOGIN_BANNER=on >> "$env"
docker compose --env-file "$env" config --quiet 2>&1 | grep 'variable is not set' && echo FAIL
bash ci/caddy-check.sh --fmt                   # builds caddy (with caddy-ratelimit), checks caddy fmt/adapt across TLS modes, HSTS/header stripping, :8443/:8444 CF-Connecting-IP trust boundary, /oauth/authorize 405, TLS 1.2+, and live /auth rate limits
actionlint                                  # reads .github/actionlint.yaml
docker compose --env-file "$env" config | grep -n 'published:'   # caddy's 443 only
```

Image builds, as CI's `image-api` and `images` jobs run them:
`docker build --build-arg CONFLUX_CHANNEL=latest --build-arg CONFLUX_RELEASE=sha256:$(curl -fsSL --retry 5 --retry-all-errors https://github.com/veil-net/conflux/releases/download/latest/SHA256SUMS | sha256sum | cut -c1-64) -t guardian-ci/api api`
(and `dev-latest`, which CI builds only on a run started by hand with that channel; `CONFLUX_RELEASE` is the stage's cache key, so the same release
rebuilds from cache in seconds and a missing or moved one is refused by name), `docker build -f deploy/Dockerfile -t guardian-ci/deploy .`, and `docker build -t guardian-ci/<svc> <svc>` for `app mcp caddy keycloak
collector prometheus postgres`. The api build fetches the channel's release from
GitHub inside the image (`NODE_USE_ENV_PROXY=1` honours a proxy); behind an
intercepting proxy Node 24's fetch crashes in undici's proxy agent (an assertion in
`Parser.finish`), and Node 26's does not (2026-11-02). Such a proxy's CA has to be
in the base, so build against a scratch image `FROM` the stock base with the CA
copied in and `NODE_EXTRA_CA_CERTS` set, passed as `--build-arg NODE_BASE=…`
together with `--network host --build-arg HTTPS_PROXY=…` (the Dockerfile is never
edited for it). Keycloak's BC-FIPS jars come from Maven Central the same way: a
Debian base at the Dockerfile's digest with the CA in
`/usr/local/share/ca-certificates/`, as `DEBIAN_BASE` -- in the shell for
`setup.sh` (compose passes it on only when set) and for `test:e2e`, which reads
`NODE_BASE` and `DEBIAN_BASE` from the environment for the images it builds. Failing that, `--build-arg CONFLUX_CHANNEL=local` with
`api/conflux-local/conflux` in place proves the same staging checks, and CI's
`image-api` is the channel build.
Add `--build-arg NODE_BASE=guardian/node-fips:<v>` only if that image already
exists. Remove the `guardian-ci/*` tags afterwards.

## Version pins: bump together

Find them with `git grep -nE 'node:2[0-9]-|(guardian|ghcr\.io/veil-net/guardian|GUARDIAN_IMAGE_NAMESPACE:-[^}]+})/(keycloak|postgres|collector|prometheus|api|app|mcp|caddy|deploy|node-fips):|caddy:2|cloudflared:|shellcheck:v|pnpm@|PNPM_VERSION=|uses: |COREPACK=|_VERSION=|_IMAGE=|DOCKER_CLI=|moby/buildkit:|python:3\.' -- ':!*.png' ':!*pnpm-lock.yaml'`.

| Pin | Lives in |
|---|---|
| Node base `node:26-trixie-slim` | `api/Dockerfile`, `app/Dockerfile`, `mcp/Dockerfile` (`ARG NODE_BASE`), `docker-compose.yml`, `.env.example`, `setup.sh` (message), `ci.yml` (`NODE_IMAGE`), `api/test/support/deployment.ts`, `app/lib/server/config.ts`, `app/lib/guardian/fixtures.ts`, `ci/run.sh`, `ci/system/system.env`, README, `api/README.md`, `docs/ci.md`, `docs/fips.md`, `docs/compliance.md`, and this skill (`audit.md`'s Tests table, the commands here). `@types/node` follows the FIPS base's major, not this one, so nothing type-checks against an API the FIPS base lacks. Stays on the current LTS major and Debian stable. |
| Debian base `debian:trixie-slim@sha256:…` | `keycloak/Dockerfile`, `node-fips/Dockerfile`, `ci/system/machine.Dockerfile` (`ARG DEBIAN_BASE`), `api/test/support/conflux.Dockerfile` (`FROM`), `setup.sh` (`STAGE_IMAGE`), one digest for all five |
| pnpm | `packageManager` in `api/`, `app/`, and `mcp/` `package.json` (also recorded in each lockfile), `PNPM_VERSION` in all three Dockerfiles |
| TypeScript | held below 7 while ts-jest (`<7`) and typescript-eslint (`<6.1`) say so (`ts-loader` 10.x also requires TypeScript 7); check their peer ranges |
| NestJS | a major moves with its official migration guide (docs.nestjs.com/migration-guide) and the release notes of each `@nestjs/*` package, read item by item against `src/`; then the installed source where the guide is vague. For 12 (2026-11-03): ESM only, so Jest needs Node ≥ 24.9 **and** `--experimental-vm-modules` (the `test` scripts); passport's `defaultStrategy` belongs in `PassportModule.register` (it is); config 12 changed only the `validationSchema`/`validationOptions` path, which guardian does not use; and lifecycle hooks within a module now run by dependency level (`hierarchyLevel`, one more than the deepest constructor dependency): init and bootstrap dependencies first, shutdown dependents first, where 11 ran a module's hooks in parallel. A hook may await what it depends on (`daemon.ensureStarted()`, `guardian.ready()`, `adminNodes.firstRound`), never a provider that depends on it, which would now deadlock. |
| FIPS base | `node-fips/Dockerfile` (`NODE_VERSION=24.24.0`+`NODE_SHA256`, `OPENSSL_LIB_VERSION`+SHA on the 3.5 LTS line, `OPENSSL_FIPS_VERSION=3.1.2` which stays as the validated module, `DEBIAN_BASE` digest; `build-node-fips.sh` reads its default tag off `NODE_VERSION`), `.env.example`, `api/Dockerfile` comment, `app/components/console/views/deployment.tsx`, `docs/fips.md`, `docs/deployment.md`, README. Keep it on a Node LTS line, at that line's newest release; move it to another line deliberately, never just because the stock base moved (it may trail it). Hash the tarballs yourself. |
| Keycloak | `keycloak/Dockerfile` (`KEYCLOAK_IMAGE` tag@digest, `DEBIAN_BASE`, and each BC-FIPS jar's version + SHA-256 — the versions in that Keycloak release's `pom.xml`, `bouncycastle.*fips.version`; `UPSTREAM_LOGIN_FTL_SHA256`, with `keycloak/themes/guardian/login/login.ftl` re-copied from the new release's keycloak.v2 and its guardian blocks put back — the build names the new hash), compose `image:` (`setup.sh` reads its `KC_IMAGE` from compose), `docs/deployment.md` `docker save` list, `docs/architecture.md`, README |
| Postgres + pgaudit | `postgres/Dockerfile` (`POSTGRES_IMAGE` `postgres:<18.x>-trixie`@digest; pgaudit's package follows the major the base image sets in `PG_MAJOR`, and PGDG's `postgresql-<major>-pgaudit` must exist for that Debian), compose (`image:`), `docs/deployment.md`, `docs/architecture.md`, README |
| Collector, Prometheus | their `Dockerfile` `ARG …_IMAGE` tag@digest, compose `image:`, `docs/deployment.md`. Validate after a bump: `validate --config /etc/otelcol-contrib/config.yaml` (with an empty `/etc/otelcol/credentials/nodes.tokens` and a dummy `/run/secrets/inventory_token` mounted: the `file` provider reads it, and validate fails without it) and `promtool check config /etc/prometheus/prometheus.yml` in the built images. A valid config proves neither the metric names nor the auth reload: the conflux e2e's "shows every machine exporting over OTLP on the telemetry routes" does, because its collector starts before any node is commissioned and guardian queries anchor's names verbatim. It caught `basicauth` reading its htpasswd only at start and the exporter's default `_ratio` suffix (2026-10-08). |
| Caddy | `caddy/Dockerfile` `CADDY_IMAGE` tag@digest, `CADDY_BUILDER_IMAGE` tag@digest, and `CADDY_RATELIMIT_REF` commit SHA (`github.com/mholt/caddy-ratelimit`, Apache 2.0), verified by `ci/caddy-check.sh` in `ci.yml`'s `images` job (`caddy`) |
| cloudflared | compose `image:` and `charts/guardian/values.yaml` (`cloudflare/cloudflared:<ver>@sha256:…`, pulled, not built). Traveller's compose takes `cloudflare/cloudflared:latest`, so there is no release of its to match: take the newest, by digest |
| Docker CLI | `ci/system/runner.Dockerfile` `DOCKER_CLI` tag@digest: the system runner's client, talking to the host daemon (API 1.44, Docker 25, the floor `inside.sh` checks) |
| conflux | nothing pinned: the API image takes the newest release of its channel, the updater the newest after that, and CI builds the commit the channel's release names. The release must carry contract §8 (`93-cli-control`) and the observer (`conflux up --observe`, which flows need) |
| Go (CI builds) | none here: `ci/conflux-build.sh` runs `golang:<the go line of conflux's go.mod>` |
| ShellCheck | this file's deployment checks (`koalaman/shellcheck:v…`) |
| Playwright image | derived from `app/pnpm-lock.yaml` by `app/e2e/docker.sh` (`--image` prints it for the system runner), so bump `@playwright/test` |
| corepack | `COREPACK` in `ci/run.sh`, which the system runner's image is built with (`ci/system/run.sh`) |
| Actions & CI tool images | `actions/checkout`, `actions/upload-artifact`, `actions/download-artifact`, `actions/attest-build-provenance` in `ci.yml`, `publish.yml`, and `branch-flow.yml`, plus `moby/buildkit` (`publish.yml`), `alpine/helm` (`ci/helm-check.sh`), and `python:3.13-slim` (`ci.yml`, `ci/caddy-check.sh`, `ci/deploy-bundle.sh`, `ci/helm-check.sh`): each pinned to its release's full commit SHA or image digest (`@<sha> # vX.Y.Z`). After a major bump, check the self-hosted runner runs the Node the action's `action.yml` names |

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

`api/pnpm-workspace.yaml` and `app/pnpm-workspace.yaml` gate postinstall scripts via `allowBuilds` one package at a time (keep new packages denied unless one needs its build). A transitive
advisory with a patched release is fixed with `pnpm audit --fix --store-dir
/pnpm-store`, which writes range-scoped `overrides`; delete an override once
nothing resolves into its range. One with no patched release is weighed by
whether it ships: `pnpm audit --prod` is what reaches an image (the API's is
pruned to production dependencies, the console's is Next's standalone trace),
so a build-time tool belongs in `devDependencies` -- `shadcn`, whose CLI and the
`shadcn/tailwind.css` the theme imports are build-time only, carries
`deepmerge` (GHSA-gcqx-w48m-w2h4, low, unpatched), which then ships nowhere. Licences: check `pnpm licenses list --prod`
for copyleft (console: `sharp`'s LGPL libvips is excluded in `app/pnpm-workspace.yaml` via `'sharp:optional': '-'`); MPL in test or build tooling does not ship. The
repo has no image scanner, so image scanning is skipped unless one is added.

## Binaries (step 3)

**The pair**, `dev-latest` (or `latest`) from public `veil-net/anchor-public-releases` (verified against `manifest.json` and lockdown-checked):

```bash
ci/anchor-pair.sh bin               # fetches dev-latest (no token required; optional ANCHOR_RELEASE_TOKEN/GITHUB_TOKEN/GH_TOKEN or gh auth token for rate limits)
```

**conflux**, at the commit its `latest` release was built from (the
release's `target_commitish`), around that pair:

```bash
C=$(gh api repos/veil-net/conflux/releases/tags/latest --jq .target_commitish)
git -C ../conflux worktree add --detach "$S/conflux-src" "$C"
ci/conflux-build.sh "$S/conflux-src" bin "$S/conflux"   # also $S/conflux-src/bin/conflux, for CONFLUX_SRC
install -D -m 0755 "$S/conflux" conflux-ci/conflux       # for the certificate specs (gitignored)
git -C ../conflux worktree remove --force "$S/conflux-src"  # at teardown
```

Built from a worktree, `conflux version` names its commit `(unknown)`: the
worktree's `.git` is a file pointing outside the mount, so git answers nothing
in the build's container. CI's checkout names it. The embedded pair's digests
are what matter here, and the script checks them.

The scripts cache under `GUARDIAN_CI_CACHE` (default `~/.cache/guardian-ci`) by
commit and pair digest. `GUARDIAN_CI_DOCKER_ARGS` adds `docker run` arguments
(`--network host --env HTTPS_PROXY --env HTTP_PROXY --env SSL_CERT_FILE=/ca.crt
--volume <CA>:/ca.crt:ro` behind a proxy) for `ci/conflux-build.sh`.

**Verify:**
- `ls bin` is exactly the two files, `git ls-files bin` is empty, and
  `find . -name 'anchoradmin*' -not -path '*/node_modules/*'` is empty
- the scripts' own checks passed: the lockdown `anchorctl` (exit 2,
  `unknown command "root"`, as anchor's `scripts/client-is-locked.sh` expects),
  and `conflux version` naming the pair's two digests
- the `dev-latest` `anchord` verifies `GUARDIAN_TEST_CREDENTIAL`'s chain from the
  pin (`InspectCredential`; the real-`anchord` specs do it), and the pin proof
  refuses a realm under another genesis, naming both (`conflux.pin.spec.ts`)
- the API image builds from each channel (Deployment checks), or CI's
  `image-api` does

**Pinned, always.** A pinned `anchord` issues only beneath its own genesis
(`prepareParent`), so the suites run the `dev-latest` pair on a delegated
dev-genesis credential (`GUARDIAN_DEV_TEST_CREDENTIAL` / `GUARDIAN_TEST_CREDENTIAL`),
and the system suite and the API e2e run that pair inside conflux. Never build an
unpinned pair (anchor's `make dist`) for guardian, never relink an `anchord` to
another genesis, and never hand a deployment a dev/test credential.

`api/src/testing/credential.ts` finds both (`GUARDIAN_TEST_CREDENTIAL` names the
delegated dev-genesis credential; falls back to `ci/tree/guardian.credentials`
for static/custom-pin runs), and fails a suite that lacks either: the five
real-`anchord` specs (`anchor.client`, `realm.admin-node`, `admin-node.client`,
`conflux.pin`, `conflux-node.sample`) throw at import. `src/testing/signer.ts`
(`startSigner`) is the pinned `anchord` as a signer in a directory of its own, for a
spec that needs no more than that. `conflux-node.sample.spec.ts` holds the committed
sample node manifest (`docs/contracts/samples/node.manifest.b64`) to what guardian
writes, and makes it again under `GUARDIAN_WRITE_SAMPLE=1`
(`GUARDIAN_TEST_CREDENTIAL=... ci/run.sh $N api env GUARDIAN_WRITE_SAMPLE=1 pnpm test src/conflux-node/conflux-node.sample.spec.ts`). The real-`anchord` unit specs sign beneath the delegated test realm
(a lapsed link is a sub-realm delegated with a window already over);
`test:e2e`'s tree (`givenTree()`) delegates a fresh `pathLen=1` guardian realm
beneath `GUARDIAN_TEST_CREDENTIAL` for each run.

## CI (step 9)

```bash
git push -u origin "maintenance/$(date +%F)"
gh pr create --base main --title "Maintenance $(date +%F): anchor <short lock commit>, <main changes>" --body-file "$S/summary.md"
gh run watch "$(gh run list --branch "maintenance/$(date +%F)" --workflow ci.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
gh run view <id> --log-failed                  # a failure's steps
```

Without `gh`, the GitHub MCP tools do the same (`create_pull_request` with
`base: main`, `actions_list`/`get_job_logs`); the merge is the owner's. `branch-flow`
runs beside `ci.yml`, on `pull_request` from the pull request's own copy of the workflow
(`docs/ci.md`, Branches), and must pass too: `main`'s ruleset requires it and `ci.yml`'s
checks. The
jobs: `anchor` and `conflux` (the CI binaries, kept on the runner), `api`, `mcp`, `app`,
`app-e2e`, `deploy`, `image-api` (the channel's real release), `images`, `system`
(`docs/ci.md`, What CI runs).

## Baseline (step 5; re-measure in step 7)

Same machine and same commands before and after, with a warm Docker layer cache
noted either way. Numbers go to `$S`, never into the repo.

| Metric | How |
|---|---|
| Stack cold start | `time ./setup.sh …` on the clean slate (images built and the stack healthy), then `docker compose down && time docker compose up -d --wait` warm |
| API boot to ready | `docker compose restart api` then poll `docker compose exec -T api node -e "fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"` |
| `anchord` sign latency | a scratch script in `$S` driving `AnchorDaemon`+`AnchorClient` against `bin/anchord-linux-amd64`, signing beneath the CI tree's realm key: median and p95 of 50 `issueRealmCred` (sub-realm delegation) and 50 `issueAnchorCred` (node credential). Run it with `TS_NODE_PROJECT=api/tsconfig.json pnpm exec ts-node --transpile-only` from `api/`. |
| Route latency | `(cd api && pnpm test:e2e --json --outputFile "$S/e2e.json")`, then each case's `duration` for the commissioning, manifest, and renewal cases (`--verbose` prints no per-case lines under this config), or a timing loop in `$S` against a kept (`E2E_KEEP=1`) stack |
| Postgres statements per route | with `E2E_KEEP=1`, run `ALTER SYSTEM SET log_min_duration_statement = 0; SELECT pg_reload_conf();` as `postgres` in `guardian-e2e-postgres`, replay one request per route, then count `duration:` lines in `/var/log/postgresql/` |
| Image sizes | `docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' \| grep -E '^(guardian|ghcr\.io/veil-net/guardian)/'` |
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

1. `git clone --no-hardlinks . "$S/clean"` at the branch.
2. Copy your delegated dev-genesis test credential (`$GUARDIAN_TEST_CREDENTIAL`)
   to `$S/clean/secrets/guardian_credential`,
   0600. Fill `.env.example` there: `GUARDIAN_HOST=localhost`,
   `GUARDIAN_CONFLUX_UPDATES=off`, and the three names, all `clean`.
3. Stop the host's caddy (`docker compose stop caddy`, never `down -v`), which
   holds 443. Build the clean images with egress still open, around the conflux
   built with the `dev-latest` pair: `./setup.sh --no-start --conflux "$S/conflux"`, then
   `docker compose build` in `$S/clean`.
4. Block egress, e.g. `sudo iptables -I DOCKER-USER -s 172.16.0.0/12 ! -d
   10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 -j DROP`, then
   `time ./setup.sh --skip-build --seed-test-users` in `$S/clean`, then
   `pnpm test:e2e:live` from `$S/clean/app` (after `pnpm install`), then the
   `docs/deployment.md#verifying-a-deployment` commands. Remove the rule.
5. Tear down: `docker compose down -v` in `$S/clean`, `docker volume rm
   clean_{pg,kc,ca,edge}tls`, `docker image rm` every `clean/*`, then
   `rm -rf "$S/clean"` and `docker compose start caddy`
   in the host's checkout.
