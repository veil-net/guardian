# Rules: authoritative

These rules bind every maintenance run. A run never edits this file. If a rule
looks wrong or outdated, propose the change in the end-of-run summary. It changes
only when the user says so.

## Rules

1. Don't read commit history in any repo. Audit the code as it stands.
2. **Scope:**
   - Changes cover the whole `guardian` repo, including CI/CD, every service
     directory, and `.claude/project/`.
   - `anchor`, `traveller`, and `conflux` are read-only references. Never modify,
     commit to, or push them. Running anchor's `make release` and conflux's
     `make build` is allowed, but only build output may appear, and their trees
     must have no tracked-file changes afterwards.
   - Don't read or change any other sibling project.
3. **Fixed contracts are never changed unilaterally:**
   - the realm credential (anchor's realm manifest plus traveller's renewal pair)
   - the traveller guardian API (renewal and related routes)
   - the node manifest and renewal exchange in `docs/contracts/guardian-node.md`
   - `formatVersion` and `kind` equality

   Guardian follows anchor and traveller on these, and may add fields conflux
   ignores, but never a field conflux must read. A needed change is flagged as a
   coordinated release across the repositories involved. Accepting an absent
   renewal pair (offline credentials) is the only relaxation guardian applies on
   its own; for expiry and chain validity, anchor is the leading project and
   guardian adopts its behaviour directly with no backward compatibility.
4. **Database upgrades in place; no other backward-compatibility shims unless asked.**
   - Keep `api/drizzle/0000_initial_schema.sql` intact and add incremental Drizzle
     migrations (`pnpm db:generate <name>`) whenever `schema.ts` changes so
     existing deployments upgrade without resetting Guardian's database
     (`docs/deployment.md#upgrades`). Backfill existing rows before adding `NOT NULL`
     columns or stricter `CHECK` constraints.
   - Outside the database migration path, avoid keeping dead legacy support code,
     shims, or deprecation paths for old routes, files, settings, or UI behaviour
     unless the user asks for them.
   - Say in the summary, and in `docs/deployment.md`, what a change costs an
     existing deployment.
   - `setup.sh` still never overwrites `secrets/` without `--force`: it holds a
     realm credential that can't be re-derived.
5. **Offline is first-class; anchor leads on expiry semantics.** Never
   add a network dependency to setup, boot, issuance, sub-realm delegation, node
   renewal, revocation, or telemetry. Guardian adopts `anchor`'s expiry
   behaviour directly with no backward compatibility: an expired delegation
   freezes new issuance and renewal beneath the lapsed link (`anchor`
   `realm.CanIssue`), while existing pre-lapse anchors, telemetry, and
   revocation continue without failing or requiring egress.
6. **Other breaking changes:** Apart from Rules 3 and 5, breaking changes are
   allowed without shims or deprecation paths: guardian's own HTTP routes, DTOs,
   console behaviour, env variables, `setup.sh` flags, and its database (Rule 4). Mention them in the
   end-of-run summary. No version bumps unless told.
7. Don't fix defects in dependencies unless critical (security issue, crash, or
   data corruption on our main paths).
8. Do every optimization that can be done, no matter how small the gain, within
   the performance rules below.
9. Never hand-edit generated output: ts-proto output, Drizzle snapshots and meta,
   rendered Keycloak realms, Playwright baselines (update them only through the
   test runner for intended changes). Regenerate them with their tools.
10. Docs and comments (`README.md`, `docs/`, the per-service comments,
    `app/CLAUDE.md`, `app/AGENTS.md`) are updated in the same change as the code
    they describe. No end-of-run docs sweep.
11. No audit or maintenance report files.
12. **Licences and FIPS:**
    - Only permissive licences, and no paid tiers.
    - PBKDF2, never argon2 or another non-FIPS-approved algorithm, for anything
      that may run in FIPS mode.
    - Never weaken Keycloak's strict FIPS, Postgres TLS enforcement, pgaudit, or
      least-privilege roles.
    - The FIPS Node base stays optional: never make it required to build, test,
      or deploy, and never break the opt-in path.
13. **Secrets and production:**
    - Never commit or log secrets, credentials, manifests, keys, renewal tokens,
      or `secrets/` contents. The one manifest committed is the sample consumers
      test against (`docs/contracts/samples/node.manifest.b64`): signed beneath
      the CI tree, for a node no database holds and a host that is nobody's, and
      made only by its spec (`conflux-node.sample.spec.ts`).
    - Never mint a genesis, a pin, or a realm credential without the user's
      explicit ask. Automated suites run pinned `dev-latest` binaries fetched
      from public `veil-net/anchor-public-releases` (`ci/anchor-pair.sh`, zero access to
      `veil-net/anchor` source) and `conflux` built around them, under an offline
      delegated dev-genesis test credential (`GUARDIAN_DEV_TEST_CREDENTIAL`),
      never an unpinned binary and never a production key. Nothing built for
      tests ever reaches a deployment.
    - Never contact the live traveller API or any production service from tests.
      Online renewal is tested against a local stub built from traveller's
      contract.
    - The system suite (`ci/system/`, CI job `system`) runs the real stack on
      that credential (refused if it carries a renewal pair), with the conflux
      built around the CI pair in the API image and on its nodes. It is
      sealed: every network is internal and no container can reach anything
      outside its host. It issues one-day node credentials, and its artifacts
      carry no trace, manifest, seed or password (logs redacted by
      `ci/system/redact.py`).
14. `anchoradmin` never enters guardian: not in `bin/`, not in an image, not in
    a conflux handed to `setup.sh`. It mints the CI tree only, run from scratch.
15. The skill maintains itself under the same standards as the code: accurate,
    concise, no dead steps, and no report files. `context.md` and this file
    change only when the user explicitly says so.

## Performance rules

- **Performance over resource usage**, except where a baseline or profile
  requires a limit: rate limits, throttling on auth and node renewal routes, session
  and token lifetimes, and audit settings. Those stay, documented against the
  control they serve. Never add other caps that trade performance for resources,
  and remove existing ones that do.
- Signing and renewal stay local. Traveller calls run in the background with
  bounded timeouts, and never sit on a request path an operator or node waits on.
- Any change to the `anchord` supervisor, gRPC client, schedulers, outbound
  client, or DB pool must pass the unit tests against a real `anchord` and the
  e2e suite, with no leaked processes, sockets, or handles at teardown.

## CI/CD rules

- **CI verifies that the code builds and runs.** These belong in CI:
  - API build and unit tests (with the anchor pair, including the offline and
    expired unit cases)
  - console typecheck and Playwright `e2e`
  - the `setup.sh` parse, the compose resolve, and the Caddyfile `adapt` per TLS
    mode (they verify the stack's configuration works)
  - every image build
- The system suite (`ci/system/run.sh`) runs in CI on same-repository pull
  requests and on a run started by hand, one run per runner host, sealed as
  Rule 14 says.
- The API e2e suite and `e2e-live` stay manual and run locally as part of this
  skill: they need real containers and volumes, or a deployed stack.
- **Utility checks run locally, not in CI.** ESLint, Prettier, ShellCheck,
  `caddy fmt`, `actionlint`, vulnerability and licence scans, the proto check,
  docs checks, and similar utility work are removed from CI and run locally as
  part of the maintenance pass (workflow steps 4 and 7).
- **Optimize CI/CD for speed without reducing verification power.** Don't drop,
  skip, or weaken any build or test that verifies the code. Get speed from:
  - caching (the `ci/run.sh` cache, the pnpm store, Docker layers, Playwright's
    image)
  - building the CI pair and conflux once (cached on the runner by commit and
    pin) and sharing them across jobs as artifacts
  - removing duplicated installs and builds
  - parallel jobs where the self-hosted runner allows
  - cancelling superseded runs
- Every check keeps running in a container through `ci/run.sh`, so the runner
  needs only Docker.
- Keep the fork guard and the self-hosted `[self-hosted, Linux, X64, Docker]`
  runner. Fetching anchor binaries and `proto/anchor/v1` from public
  `veil-net/anchor-public-releases` requires no App secret (zero access to
  `veil-net/anchor` source); CI holds only `GUARDIAN_DEV_TEST_CREDENTIAL` and a
  delegated offline dev-genesis test credential (`GUARDIAN_DEV_TEST_CREDENTIAL`).
- CI runs on the pull request into `main`. Validate workflow changes locally
  (`actionlint`) before pushing them, and prove every change on that pull
  request's run before merging it.
