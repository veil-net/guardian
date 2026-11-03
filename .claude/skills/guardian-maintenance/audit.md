# Audit: areas, goals, invariants, tests

Used by workflow steps 6, 7 and 8 in `SKILL.md`. Runs maintain this file: when
a path moves, a test is added, or an area appears or goes, update it here in the
same change.

## Goals

1. **Issues:**
   - bugs, race conditions, and resource leaks: the `anchord` child process, gRPC
     channels, the socket, DB pools, timers and schedulers, outbound HTTP to
     traveller, and Keycloak/JWKS caches
   - incorrect assumptions, especially stale assumptions about anchor or the
     traveller API
   - anything that makes local operation depend on the network, on traveller,
     or on an unexpired delegation
   - guard or role gaps
2. **Optimization:** fewer DB round-trips and `anchord` calls per route, faster
   boot and stack start, smaller images and faster image builds, and a smaller
   console bundle.
3. **Consolidation:** remove unnecessary mechanisms, gates, and guards (never a
   security or compliance control), single-use helpers not tied to a public API,
   duplicated logic, handling for cases that can't occur given this design, and
   all legacy support: anything that exists to carry rows, files, settings or
   behaviour from an earlier version (`rules.md` Rule 4).
4. **Docs/comments:** accurate to the implementation and to the current anchor
   and traveller. `docs/compliance.md` stays truthful, including its known-gaps
   register. `docs/deployment.md` and `docs/overlay.md` state the online,
   offline, and expired behaviour plainly.

## Areas, in order

For each area: fix issues, apply optimizations and consolidation, and update the
docs, comments, and tests it touches in the same change. That includes the
`docs/compliance.md` control mapping and known-gaps register when a control is
affected. Then run only the affected tests (see "Which tests" below).

| Area | Where |
|---|---|
| Setup, secrets, PKI | `setup.sh`, `.env.example`, `.gitignore`, `docs/deployment.md` (First run, What setup.sh does, Backup) |
| Air-gapped install | `docs/deployment.md#air-gapped-install` (`docker save` list, a conflux release directory for `setup.sh --conflux`, `GUARDIAN_CONFLUX_UPDATES=off`, SBOM), `setup.sh` (no pulls when images are present) |
| Profiles | `profiles/{us-dod,au-ism,uk-mod}.env`, realm rendering in `setup.sh`, `docs/compliance.md` (One system, three profiles) |
| Caddy | `caddy/Caddyfile`, `caddy/Dockerfile`; `GUARDIAN_TLS` = `internal`/`own`/`acme`. Only `acme` may reach the internet. |
| Keycloak | `keycloak/Dockerfile` (BC-FIPS jars, the login theme's upstream check), `keycloak/entrypoint.sh` (fail-closed FIPS check), `keycloak/realms/{standalone,brokered}.json` (templates; rendered copies in `secrets/realms/` are generated), `keycloak/themes/guardian/` (the AC-8 notice), `keycloak/scripts/configure-x509.sh`, break-glass and bootstrap admin in `docs/identity.md` |
| Postgres | `postgres/Dockerfile`, `postgres/conf/{postgresql.conf,pg_hba.conf}`, `postgres/init/01-init-databases.sh` |
| API auth and roles | `api/src/auth/` (`jwt-auth.guard.ts`, `roles.guard.ts`, `roles.ts`, `decorators.ts`, `jwt.strategy.ts`, `machine.token.ts`, `auth.controller.ts`: `GET auth/me`, `auth/admin-check`) |
| Config | `api/src/config/` (`configuration.ts`, `guardian.config.ts`), compose `environment:` blocks, `.env.example` |
| Crypto and seal | `api/src/crypto/` (AES-256-GCM seal, key versioning), `SEAL_KEY_FILE`, `SEAL_KEY_VERSION` |
| Schema | `api/src/database/schema.ts`, `api/drizzle/` (one migration, the initial schema, regenerated on a change), `api/drizzle.config.ts`, migrator in `database.module.ts` |
| Anchor supervisor and client | `api/src/anchor/` (`anchor.daemon.ts`, `anchor.channel.ts`, `anchor.client.ts`, `anchor.config.ts`, `anchor.errors.ts`, `anchor.module.ts`, `gen/`), `api/proto/`, `api/scripts/` (proto tooling) |
| Credential ingestion and re-adoption | `api/src/guardian/guardian.credential.ts`, `guardian.service.ts` (`ingest`, `readopt`: fresh means a later `issuedAt`), `api/src/realm/realm.service.ts` (`verifyCredential`, `insertRoot`, `readopt`), the credential check in `setup.sh` (same realm adopted, other realm refused, expired adopted with a warning, absent renewal pair accepted) |
| Delegation renewal and traveller exchanges | `guardian.service.ts` (`renewDelegation`), `guardian.scheduler.ts` (paced by outcome, waits for ingestion), `api/src/realm/realm.service.ts` (`adoptRenewedChain` verifies); online, offline, and lapsed |
| Realms and sub-realms | `api/src/realm/` (`realm.service.ts`, `realm.chain.ts`, DTOs, controller) |
| conflux-node commissioning, manifests, renewal, revocation | `api/src/conflux-node/` (`conflux-node.service.ts`, `.manifest.ts`, `.credential.ts`, `.dto.ts`, `.controller.ts`, `.renewals.controller.ts`), `docs/contracts/guardian-node.md` |
| Realm control | `api/src/realm-control/` (blocks, taints, subnets, control credentials for the CLI, `control_events`, `control.errors.ts`), `AdminNodeService.withPower`, the console's `app/components/console/{realm-control,block-dialogs,node-controls,control-credential}.tsx` and `app/hooks/use-control.ts`, `docs/overlay.md#realm-control` |
| Machine controller | `conflux-node.machine.controller.ts` (`POST /nodes/:id/credential`, throttled), `auth/machine.token.ts`, the `@renewal` matcher in `caddy/Caddyfile` |
| Observability | `collector/` (`Dockerfile`, `config.yaml`), `prometheus/` (`Dockerfile`, `prometheus.yml`), `api/src/observability/`, `conflux-node.collector.ts`, `docs/observability.md` |
| PQC inventory | `collector/config.yaml` (`logs/inventory`, `otlp_http/inventory`), `api/src/inventory/` (`otlp.*` ingestion and its bearer guard, `inventory.risk.ts`, `.service.ts`, `.view.ts`, `.cbom.ts`, `.csv.ts`, `.controller.ts`), the `inventory_flows` table, `secrets/inventory_token` (setup.sh), `app/components/console/views/inventory.tsx`, `app/components/console/inventory/`, `app/hooks/use-inventory.ts`, `docs/observability.md` |
| Health and status | `api/src/health/`, `guardian.controller.ts` (`GET /guardian`: renewal online, offline, failed, cut) |
| Accounts | `api/src/accounts/`, `api/src/auth/token-revocations.ts`, the `guardian-accounts` client in `keycloak/realms/*.json`, `reconcile_keycloak` and `--first-admin` in `setup.sh`, `app/components/console/views/accounts.tsx`, `app/components/console/account-dialogs.tsx`, `app/hooks/use-{accounts,me}.ts`, the BFF refresh in `app/lib/server/{api,session}.ts`, `docs/identity.md#accounts-in-the-console` |
| Console | `app/app/` (pages, `api/auth/*` OIDC callback, `api/guardian/[...path]` BFF), `app/lib/server/` (session, OIDC, config, fixture backend), `app/next.config.ts` (response headers), `app/hooks/`, `app/stores/`, `app/components/console/` (including how online, offline, and expired states show, `fleet-poller.tsx` — the only polling observer — and `idle-sign-out.tsx`), `app/Dockerfile`, `app/CLAUDE.md`, `app/AGENTS.md` |
| FIPS Node base (optional) | `node-fips/Dockerfile`, `build-node-fips.sh`, `NODE_BASE` in `.env.example`, compose, the Dockerfiles, `setup.sh`, `docs/fips.md` |
| Test suites | everything under "Tests" below |
| CI/CD and branches | `.github/workflows/{ci,branch-flow,back-merge}.yml`, `.github/scripts/`, `.github/actionlint.yaml`, `ci/run.sh`, `ci/anchor-pair.sh`, `ci/conflux-build.sh`, `ci/tree/`, `ci/system/`, `CLAUDE.md`, `docs/ci.md` |
| conflux releases | `api/src/conflux/`, `api/src/anchor/anchor.binary.ts`, `api/scripts/conflux.mjs`, the `api/Dockerfile` conflux stages, `setup.sh` (`--channel`, `--conflux`), `docs/deployment.md` |
| Docs and compliance | `README.md`, `api/README.md`, `app/README.md`, `docs/*.md`, `docs/contracts/guardian-node.md` |

## Invariants: verify every run

"Verified by" names where each invariant must be proven. If that test doesn't
exist, add it.

| Invariant | Verified by |
|---|---|
| `api/proto/anchor/v1` matches anchor's `proto/` at the locked commit, and the generated client is current | `pnpm proto:check` |
| Every `anchord` flag, gRPC call, and manifest field guardian uses exists in current anchor with the same meaning | `api/src/anchor/anchor.client.spec.ts` (real `anchord`: caps, taints, issuing beneath a lapsed delegation), `anchor.errors.spec.ts`, and `pnpm test:e2e`, not source reading alone |
| The outbound client matches traveller's current guardian-facing routes exactly | `guardian.service.spec.ts` (contract stub: success, 403, 429, slow, redirect, oversize, malformed, unverifiable, offline), plus e2e "the delegation above" (`traveller-stub.mjs`) |
| `bin/` holds exactly the CI pair, pinned to the CI tree, from anchor at the lock's commit. No `anchoradmin` anywhere. Nothing binary is tracked. | step 3 checks, `ci/anchor-pair.sh`'s lockdown probe, the conflux stage's in `api/Dockerfile`, and `git ls-files bin` returning nothing |
| The API image runs the conflux release of its channel, checked (digests against `SHA256SUMS`, no `anchoradmin`, the lockdown `anchorctl`, `anchord` answering); it refuses to boot on an `anchord` pinned to another genesis than its credential's; the updater takes a newer release of the same channel only once its `anchord` has signed beneath this realm, refuses one for good only on a verdict (`ReleaseRefused`, `PinRefused`, or three failed trials) and tries again after anything less, and never replaces a local conflux | `conflux.release.spec.ts`, `conflux.pin.spec.ts`, `conflux.updater.spec.ts`, `anchor.binary.spec.ts`, CI's `image-api` |
| Right `formatVersion`/`kind` ingested, sealed, never returned. Wrong one refused by name. | `guardian.credential.spec.ts`, `setup.sh` credential check, e2e "returns no key material" |
| Same realm, fresh credential (issued after the last one adopted, whatever an online renewal did since): adopted with sub-realms, nodes, and telemetry secret untouched. Different realm: refused. Expired: adopted with a warning. | e2e "the delegation above" ("adopts the credential re-issued for offline…": realms, the survivor node and the telemetry secret compared before and after), `guardian.credential.spec.ts` (expired parses). No test holds a second realm's credential, so the refusal of one is unproven by a test |
| **Online:** against a traveller-contract stub, guardian renews and records it, re-signing beneath only what changed. Sub-realm chains and node credentials pick up the fresher link on their normal renewals. A failing or slow traveller changes nothing but the recorded status. | `guardian.service.spec.ts`, `guardian.scheduler.spec.ts` (pacing: backoff, `Retry-After`, a refusal just after a lapse), `realm.renewal.spec.ts` (a material change re-signs; a rename re-signs nothing), e2e "records a failed delegation renewal…", "renews against the traveller contract…" (the given chain back: nothing re-signed), "holds nothing up while traveller is slow" |
| **Offline:** egress blocked, no renewal pair. The stack sets up, boots, commissions, issues, renews, revokes, and collects telemetry. Nothing reaches for the internet. Status says renewal is offline. | the whole e2e suite runs on an `--internal` network; e2e "adopts the credential re-issued for offline…"; the clean-slate stack with egress blocked where the host allows it |
| **Expired:** delegation past `notAfter`, or severed. Everything in Offline still works, two nodes in one sub-realm still exchange data, and status says cut from the genesis tree. A fresh credential rejoins with no re-commissioning. | `anchor.client.spec.ts` ("issues beneath a lapsed delegation, and the chain verifies as cut"), `conflux-node.credential.spec.ts` (no clamp from above), `guardian.credential.spec.ts`. The e2e and conflux cases that ran a lapsed guardian credential need a second one and were dropped |
| Node credentials clamped to the sub-realm's delegation while guardian can re-sign it (its own `pathLen` ≥ 1), never guardian's own (genesis nodes included); after a downgrade to 0 a sub-realm's nodes get the ordinary window and run cut at its date. Node window is 90 days. No capability on any node credential; sub-realm delegations grant every power, held only by guardian's own admin nodes: telemetry on a week-long standing credential, block, taint and subnets for ten minutes around an operator's action — or, with console control off, by an operator's control manifest. Revocation is refusal to renew; a block covers the window. A node's compartments that will not unseal are refused, never signed as empty (the realm's shared compartment). A sub-realm signed while the guardian's own delegation is replaced is not kept under the old link. | `conflux-node.credential.spec.ts` (the run cut too), `realm.admin-node.spec.ts` (clamped, and signed past a sub-realm it cannot renew), `guardian.config.spec.ts`, `anchor.client.spec.ts` (caps 0), `admin-node.client.spec.ts` (refused without the delegation's telemetry bit; refused without a power, acting with it, standing after), `admin-node.service.spec.ts` (`withPower` puts the standing credential back), `realm.admin-node.spec.ts` (standing credential carries telemetry only), e2e "stops renewing a revoked node…" |
| The tree's telemetry secret is generated once, at ingestion, and never again, sealed, and written into no answer and no manifest (anchor and conflux read none: in-band telemetry is `CAPABILITY_TELEMETRY`, which only guardian's admin nodes hold). Each node's collector credential is distinct from its renewal bearer. | e2e "returns no key material of any kind" (names `telemetrySecret`), the manifest case asserting no `telemetrySecret`, "gives each node its own collector credential, not the fleet one", and the re-adoption steps of "the delegation above" (`held()` compares the realms and the survivor node before and after: a second ingestion would show there; it compares no secret, which no answer carries) |
| A node commissioned after the collector started reports, under anchor's own metric names, with no collector restart; a revoked node's line leaves the token file; two rewrites at once never put an older file over a newer one. | conflux e2e "shows every machine exporting over OTLP on the telemetry routes", e2e "stops renewing a revoked node…", `conflux-node.collector.spec.ts` |
| Every node guardian commissions carries the export block, with flow records on unless turned off at commissioning (`nodes.flows`), and the console brings a flows node up with conflux's observer (`conflux up --observe`), the only thing that records a flow; the collector puts the overlay's `anchor.observed_flow` records in the node's own terms (`transform/overlay`) and they reach Prometheus as `anchor_flow_*` counters keyed without the source port, the interfaces' records dropped; only `guardian-auditor` and above can read them. | conflux e2e flows case, system `60-telemetry`, `node-telemetry.spec.ts` (roles), `collector validate`, and the collector fed records of both roles and both sources (step 7) |
| A node's observed flows reach the inventory only through the collector, which forwards `anchor.observed_flow` records alone to `POST /otlp/v1/logs` with the inventory bearer (constant-time compare; 401 without it, 503 when unconfigured); caddy routes nothing there and the BFF forwards no `otlp` path. Records are attributed by their `guardian_node` resource attribute, which the collector stamps from the node's own `Authorization` header (`resource/identity`, `transform/identity`), deleting the sender's, and whose scratch copy of the header `resource/identity-scrub` always deletes (every resource attribute is a Prometheus label); an unknown or revoked node's are dropped. A realm's series are queried by its nodes from the database (`nodesMatcher`), never by `guardian_realm`. Every string is cleaned and cut in UTF-8 bytes (a TLS server name is the client's choice), the collector cuts attributes before batching, a statement the database refuses is retried row by row, and the bearer is checked before the body is read. A TLS 1.2 suite anchor names only by number is classified by IANA codepoint (`inventory.suites.ts`). Risk is one pure function the console never recomputes (`critical`: in the clear, TLS ≤ 1.1, RSA key transport or no forward secrecy, SHA-1 SSH kex; `high`: classical; `medium`: post-quantum not NIST's, or below CNSA 2.0's under that policy; `safe`; `unassessed`). The inventory, its evidence, CBOM (valid CycloneDX 1.6) and CSV are `guardian-auditor` and up; rows are kept 90 days. | `telemetry.service.spec.ts` (a realm, by its nodes), the collector's synthetic proof with a forged `guardian_node` (reference.md), `inventory.risk.spec.ts`, `otlp.guard.spec.ts`, `otlp.controller.spec.ts`, `inventory.controller.spec.ts`, `inventory.cbom.spec.ts` (against the 1.6 schema), `inventory.csv.spec.ts`, e2e "the post-quantum inventory", system `65-inventory` and `80-roles` |
| The node panel charts every metric anchor exports: the history catalogue names all of `metrics.go`'s constants (diff them each pass), and in-band samples land in a named group. | `node-telemetry.spec.ts`, the catalogue-vs-`metrics.go` diff in this skill's siblings.md |
| Every realm has an admin node, made with the realm, that reads each member in-band — uptime and MTU included — and goes on doing so below a cut; a round asks every realm and member at once, so an unreachable one holds up nobody. A Prometheus outage, or an answer it cannot read, does not fail the telemetry routes. A standing credential that failed to go back on after an action is put back at the next round. | conflux e2e "reads every machine in-band through guardian's admin nodes", `in-band.telemetry.spec.ts`, `telemetry.merge.spec.ts`, `prometheus.client.spec.ts`, `admin-node.client.spec.ts`, `admin-node.service.spec.ts`. Below a cut is unproven by a test: its conflux case needed a second credential and was dropped |
| With console control off, an operator's control credential is a fixed-term conflux manifest (contract §8): an anchor minted for the one issue, the powers asked for and no others, at most a day, its own `guardian-cli-<hex>` compartment, relay off, no renewal fields; its seed is stored and logged nowhere, and the record names only the minted AnchorID. conflux enrols it and blocks with it. | `realm-control.spec.ts`, `conflux-node.manifest.spec.ts`, `realm.admin-node.spec.ts` (the chain's caps against a real signer), `app/e2e/control.spec.ts`, system `93-cli-control` |
| No API or BFF answer may be kept by a cache: every one is `Cache-Control: no-store`, the sign-in routes included. No console page can be framed or sniffed, and none names itself to the sites it links (`X-Frame-Options`, `frame-ancestors`, `nosniff`, `Referrer-Policy: same-origin`, never `no-referrer`, under which the console's own form POSTs, every sign-out among them, carry `Origin: null` and are refused). The BFF answers its own pages only, reads included (`Sec-Fetch-Site` same-origin or none). | `app/e2e/commission.spec.ts`, `app/e2e/sweep.spec.ts` (headers, the sign-out form's Origin, `Sec-Fetch-Site`), e2e "lets manager re-issue a manifest" |
| A console session lasts as long as its refresh token, Keycloak's say-so and the operator's presence: the cookie carries no lifetime, the console signs out after the idle period Keycloak gave the sign-in with nobody at any of its tabs (AC-11), after a minute's warning that Stay, Escape, any activity or the window's return closes in every tab (WCAG 2.2.1), and a Keycloak it cannot reach signs nobody out. The sign-in page says only its own sentences. Nothing an unauthenticated caller sends is held past a bounded set of pending sign-ins (SC-5). | `app/e2e/auth.spec.ts` ("sign out when idle": the warning, Stay, Sign out, Escape and focus; "the sign-in page says only its own sentences"), system `10-accounts` (the cookie), `app/lib/server/{session,api}.ts` |
| A secret answered once — a manifest, a temporary password, a control credential — lives only in the dialog showing it: its query or mutation is `gcTime: 0`, an answer that lands after its dialog closed is shown nowhere (`replaceModalIf`), a closed dialog forgets it (`useLatest`'s `forget`), and a late action closes only the dialog it was asked from | `app/e2e/control.spec.ts` ("a credential that lands after its dialog was closed…", "an action that lands after its dialog was closed…"), the late-answer cases in `app/e2e/commission.spec.ts` and `app/e2e/accounts.spec.ts` (create and reset), the hooks in `app/hooks/` |
| The console polls each read once an interval, from one observer (`FleetPoller`), and fleet reads only on the pages that show them, so one open console stays far inside the API's per-IP throttle. It says plainly whether renewal is online, offline or failing, whether the tree is cut, and whether the signer is down — a not-ready API's 503 is an answer, not a failure. | `app/e2e/delegation.spec.ts`, `app/e2e/dashboard.spec.ts` (signer down), `hooks/use-console.ts` (`useFleetPolling`; fixtures never poll, so the count is checked by reading it) |
| Clickable rows keep their cells readable: the control is a button on the name, never `role` on a `tr` | `app/e2e/a11y.spec.ts`, axe on every route in `app/e2e/sweep.spec.ts` |
| A revoked node is never handed a chain, even when the revoke commits while its renewal signs | `conflux-node.renew.spec.ts`, e2e "stops renewing a revoked node…" |
| A block goes out only after the realm's admin node has connected to the machine, since anchor takes a block only for a machine a member has met; a machine that is off and unmet is refused, a gap recorded in `docs/compliance.md` | `realm-control.spec.ts` (connects before the power is granted) |
| Every suite runs the CI pair, signing beneath `ci/tree/guardian.credentials`; the pinned daemon refuses any other root | e2e "signs with an anchord pinned to the genesis it descends from", the real-`anchord` unit specs, and step 3's check of the CI pair (`ci/anchor-pair.sh`: pinned to `ci/tree/genesis.pin`, no `anchoradmin`) |
| Node manifests match `docs/contracts/guardian-node.md`, and conflux built from the sibling installs and renews them. A bootstrap entry from the issuer above reaches a node only as conflux's `ValidatePeer` takes it | `api/test/conflux.e2e-spec.ts` (`conflux renew` sends conflux's real body), e2e "accepts conflux's own body", `conflux-node.manifest.spec.ts` (`isPeer`, matched against conflux's Go on the same inputs) |
| Guardian plus its commissioned nodes work end to end. Nothing depends on a peer outside the deployment. | `conflux.e2e-spec.ts`: a genesis node and two members, data through it, reboot as the same anchor |
| Keycloak in strict FIPS, Postgres rejects plaintext, pgaudit on, Caddy 443 the only published port | e2e (strict-FIPS Keycloak), `docs/deployment.md#verifying-a-deployment` commands on the clean-slate stack, `docker compose config` showing `ports:` only under `caddy` |
| Builds and runs on stock Node. The FIPS base path still builds when opted in. | image builds in step 7. FIPS base only if already available. |
| `api/drizzle/` holds exactly one migration and it matches `schema.ts`; no code carries anything from an earlier version; `setup.sh` is idempotent without `--force` | `ls api/drizzle` (one `.sql`), `pnpm exec drizzle-kit generate --name probe` answering "No schema changes" (and writing nothing), the e2e "is ready" case on an empty database, and running `setup.sh` twice and comparing `secrets/` (content, mode, mtime) |
| An account change applies at the holder's next request: a re-roled person stays signed in with the new role; disabled, reset and deleted ones are signed out and refused. Nobody changes their own account; the last enabled admin stays. Its `account_events` row is written `pending` before Keycloak is asked (a failed write is a 503 and changes nothing) and settled `done` at the moment Keycloak finished or `failed`; tokens issued before it are refused either way. | `accounts.service.spec.ts`, `token-revocations.spec.ts`, system `95-account-changes`, `10-accounts` |
| `guardian-accounts` holds exactly `view-users`, `query-users`, `manage-users` and `view-clients`; guardian maps only the four guardian roles, and refuses an account holding a client role, a foreign realm role or a group. The API stores and logs no password. | `keycloak-admin.client.spec.ts` (no client role-mapping URL), `accounts.service.spec.ts`, system `00-stack` (kcadm), `reconcile_keycloak` |
| A profile with the login banner on puts its notice on Keycloak's sign-in page in both realms, guardian's and master's, before anything is asked; the form and every identity provider appear only after consent. Setup refuses the banner on with no text. | system `10-accounts` ("every sign-in page shows the profile's notice"), the render check in `setup.sh`, stage `theme` in `keycloak/Dockerfile` |
| The system run is sealed: every network internal, nothing published, no container with a way off the host, an offline credential only, artifacts redacted | `deploy` job "The system suite's stack is sealed", system `00-stack`, the credential check in `ci/system/inside.sh` |
| Every command, path, script, and file name this skill references exists and works | step 8 |

## Tests

| Suite | Path | Run |
|---|---|---|
| API unit, including against a real `anchord` | `api/src/**/*.spec.ts` | `ci/run.sh node:26-trixie-slim api pnpm exec jest [path]` |
| API e2e: whole guardian on a private network with no egress, a traveller stub, plus conflux | `api/test/app.e2e-spec.ts`, `api/test/conflux.e2e-spec.ts`, `api/test/support/{deployment,keycloak,conflux}.ts`, `traveller-stub.mjs`, `conflux.Dockerfile` | `cd api && pnpm test:e2e [-t name]` on the host (needs `secrets/`, the TLS volumes from `setup.sh`, the CI pair in `bin/`, and a conflux checkout whose `bin/conflux` carries it: `ci/conflux-build.sh`). Pinned throughout (`reference.md`, Binaries) |
| Console UI, with axe and screenshot baselines | `app/e2e/*.spec.ts`, `app/e2e/__screenshots__/linux/{desktop,mobile,dark}/` | `app/e2e/docker.sh [--project=desktop] [file]`, re-recording with `--update-snapshots=changed` only for intended visual changes |
| Console live journey | `app/e2e-live/` and `app/playwright.live.config.ts` | `cd app && pnpm test:e2e:live` against a deployed stack |
| System suite: the sealed stack with a real credential, real sub-realms and machines, every role through the console | `ci/system/`, `app/e2e-system/`, `app/playwright.system.config.ts` | `ci/system/run.sh` (`reference.md`) on a host with cgroup v2; CI job `system` on pull requests |
| Deployment checks | `reference.md` (Deployment checks); CI's `deploy` job runs part of them | the commands in `reference.md` |

Tests are code under maintenance. Update assertions and fixtures that encode
outdated behaviour, including outdated anchor or traveller behaviour, in the
same change. Add coverage for every invariant above that has none. Still uncovered: an
e2e first ingestion of an already-expired credential (re-adoption of one is
covered), and a severed (`severedAt` past) one.

Confirm the e2e support really deploys the private-network stack with no
egress, runs the CI pair on the CI tree (never another minted tree, never an
unpinned `anchord`), and sweeps `guardian-e2e-*` leftovers. A skipped test,
or one that didn't reach a real `anchord`, Keycloak, or conflux, counts as a
failure. It must never ingest `secrets/guardian_credential` or reach any real
`renewalUrl` (Rule 14). If it can, fix that before running it.

**Which tests per area:** `jest <dir>` for the API module touched. Use `test:e2e
-t <describe>` for routes, ingestion, renewal, or the supervisor, naming the
describes it builds on too (each uses what the ones before it made). Use
`conflux.e2e-spec.ts` for manifests and machine renewal. Use `app/e2e/docker.sh
<spec>` for console pages. Use the `deploy`-job commands for `setup.sh`,
compose, Caddy, or profiles, and the matching image build for a Dockerfile.
