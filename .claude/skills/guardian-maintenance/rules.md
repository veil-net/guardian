# Rules: authoritative

These rules bind every maintenance run. A run never edits this file. If a rule
looks wrong or outdated, propose the change in the end-of-run summary. It changes
only when the user says so.

## Rules

1. Don't read commit history in any repo. Audit the code as it stands.
2. **Scope:**
   - Changes cover the whole `guardian` repo, including CI/CD, every service
     directory, and this skill's own folder.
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
   renewal pair (offline credentials) and an expired delegation are the only
   relaxations guardian applies on its own.
4. **No backward compatibility, unless the user asks for it.** Guardian is in
   development:
   - Nothing exists to carry something from an earlier version: no legacy
     support code for old rows, files, settings, routes or behaviour, no
     shim, no deprecation path, no upgrade note. Remove any that is found.
   - The schema is one migration, `api/drizzle/0000_initial_schema.sql`,
     regenerated whenever `schema.ts` changes. A database built by an earlier
     schema is started over, not migrated (`docs/deployment.md#upgrades`).
   - Say in the summary, and in `docs/deployment.md`, what a change costs an
     existing deployment.
   - `setup.sh` still never overwrites `secrets/` without `--force`: it holds a
     realm credential that can't be re-derived.
5. **Offline and expiry are first-class.** Never add a network dependency to
   setup, boot, issuance, sub-realm delegation, node renewal, revocation, or
   telemetry. Never make any of them stop, refuse, or degrade because guardian's
   own delegation has expired, was severed, or can't be renewed.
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
12. WireGuard is forbidden anywhere in the project.
13. **Licences and FIPS:**
    - Only permissive licences, and no paid tiers.
    - PBKDF2, never argon2 or another non-FIPS-approved algorithm, for anything
      that may run in FIPS mode.
    - Never weaken Keycloak's strict FIPS, Postgres TLS enforcement, pgaudit, or
      least-privilege roles.
    - The FIPS Node base stays optional: never make it required to build, test,
      or deploy, and never break the opt-in path.
14. **Secrets and production:**
    - Never commit or log secrets, credentials, manifests, keys, renewal tokens,
      or `secrets/` contents.
    - Never mint a genesis, a pin, or a realm credential: no throwaway trees
      either. Every build and test runs the production-pinned pair and
      conflux's pinned build, never an unpinned one, and every test that needs a
      realm credential runs on `guardian.credentials`, which the user gives at
      the repository root: dedicated, offline, under the production genesis,
      never a deployment's, never printed, copied into `secrets/` or committed.
    - Never contact the live traveller API or any production service from tests.
      Online renewal is tested against a local stub built from traveller's
      contract.
    - The system suite (`ci/system/`, CI job `system`) runs the real stack on
      that credential: `guardian.credentials` locally, and in CI the same one
      held as the repository secret `GUARDIAN_SYSTEM_CREDENTIAL` (refused if it
      carries a renewal pair). It is sealed: every network is
      internal and no container can reach anything outside its host, so the
      production chain is never presented anywhere. It runs the production-pinned
      pair and conflux's release checked against `ci/system/conflux.lock.json`,
      issues one-day node credentials, and its artifacts carry no trace,
      manifest, seed or password (logs redacted by `ci/system/redact.py`). It is
      never a deployment's credential, lives only in the run's own copy of the
      tree, and goes with it.
15. `anchoradmin` never enters guardian: not in `bin/`, not in an image.
16. The skill maintains itself under the same standards as the code: accurate,
    concise, no dead steps, and no report files. `context.md` and this file
    change only when the user explicitly says so.

## Performance rules

- **Performance over resource usage**, except where a baseline or profile
  requires a limit: rate limits, throttling on auth and machine routes, session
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
  requests, one run per runner host, sealed as Rule 14 says.
- The API e2e suite and `e2e-live` stay manual and run locally as part of this
  skill: they need real containers and volumes, or a deployed stack.
- **Utility checks run locally, not in CI.** ESLint, Prettier, ShellCheck,
  `caddy fmt`, `actionlint`, vulnerability and licence scans, the proto check,
  docs checks, and similar utility work are removed from CI and run locally as
  part of this skill (workflow steps 4 and 7).
- **Optimize CI/CD for speed without reducing verification power.** Don't drop,
  skip, or weaken any build or test that verifies the code. Get speed from:
  - caching (the `ci/run.sh` cache, the pnpm store, Docker layers, Playwright's
    image)
  - fetching the anchor pair once and sharing it across jobs as an artifact
  - removing duplicated installs and builds
  - parallel jobs where the self-hosted runner allows
  - cancelling superseded runs
- Every check keeps running in a container through `ci/run.sh`, so the runner
  needs only Docker.
- Keep the fork guard and the self-hosted `[self-hosted, Linux, X64, Docker]`
  runner. The only credentials are the anchor GitHub App's read token and
  `GUARDIAN_SYSTEM_CREDENTIAL`.
- CI can't be run without pushing. Validate workflow and composite-action
  changes locally (`actionlint`, or `act` if available), and state in the
  summary which CI changes couldn't be verified locally.
