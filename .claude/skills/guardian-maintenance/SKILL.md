---
name: guardian-maintenance
description: Full maintenance pass on the guardian repo (the self-hosted Docker Compose control plane), CI/CD and deployment stack included, on a fresh branch from main. Syncs guardian with anchor's main (proto contract, anchord behaviour, manifest formats, telemetry), with traveller (the guardian renewal API and the conventions guardian mirrors) and with conflux (the guardian-node contract, and the conflux releases guardian runs and serves), rebuilds the CI tree's pinned anchord/anchorctl pair and conflux, updates dependencies and images, audits every area, sweeps the whole tree for redundancy, optimizes and consolidates area by area, audits the run's own changes until clean, keeps this skill accurate, then verifies the branch in CI on a pull request into main, which the owner merges. Use when asked to run maintenance on guardian; to audit, optimize or consolidate guardian; to sync guardian with anchor, traveller or conflux, or after one has changed; or to rebuild guardian's CI binaries.
---

# Guardian maintenance

One pass over the whole guardian repo. It brings guardian in line with the
current `anchor`, `traveller` and `conflux` siblings, rebuilds the binaries the
suites run, updates dependencies, then audits every area and the whole tree for
redundancy, fixes, optimizes and consolidates area by area, audits its own
changes until clean, verifies the result, and keeps this skill accurate. It starts from an
up-to-date `main` and ends in a pull request into `main`, green in CI, which the
owner merges (`CLAUDE.md`; `docs/ci.md`, Branches).

Read every file here before step 1:

- [context.md](context.md): the project context, threat model and design
  references. **Authoritative.** A run never edits it.
- [rules.md](rules.md): the rules, performance rules and CI/CD rules.
  **Authoritative.** A run never edits it.
- [siblings.md](siblings.md): sibling sync commands, and the anchor, traveller and
  conflux surfaces guardian depends on.
- [reference.md](reference.md): guardian's layout, commands, version pins, the
  binary build, baseline recipes and the clean slate.
- [audit.md](audit.md): audit goals, the area list, invariants with where each is
  proven, and the test suites.

`$S` is a scratch directory outside the repo, for logs, numbers and temporary
files. Nothing from it is committed. **Plan mode:** run step 1's checks read-only
(no switch, pull or branch), then produce the plan for steps 2 to 9 without
making changes.

## The CI tree

Every test that needs a realm credential runs on **`ci/tree/guardian.credentials`**:
an offline guardian realm under a genesis of guardian's own, minted with anchor's
`anchoradmin` and committed, because nothing real trusts it (`ci/tree/README.md`,
`docs/ci.md`). A pinned `anchord` issues only beneath its own genesis, so the
suites run binaries built here pinned to that tree: the pair
(`ci/anchor-pair.sh`) and a conflux around it (`ci/conflux-build.sh`). Every
`anchord` anchor or conflux publishes is pinned to the production or the dev
genesis and refuses this tree, as these refuse every other. The run needs no
credential from the user. The tree expires on 2036-11-01; re-minting it is the
user's call (`ci/tree/README.md`).

## Hazards

These cost something that can't be undone. Check each one before acting.

- **`secrets/` on this host may be a live deployment** holding a realm credential
  that can't be re-derived. Never run `setup.sh --force`, delete `secrets/`, or
  run `docker compose down -v` in this checkout. The clean slate runs in a
  separate worktree (`reference.md`).
- **`make release` mints a new genesis** when its pin file is missing, and
  `../anchor/genesis/` is no scratch tree: it has held a genesis key beside a
  pin equal to production's, so treat it as the production genesis key. Never
  read it or build against it. The pair is built only by `ci/anchor-pair.sh`,
  which mounts `ci/tree/` read-only with its pin, so nothing mints
  (`reference.md`, Binaries).
- **Always pinned binaries.** Every suite runs the pair pinned to the CI tree
  and the conflux built around it; a deployment's image runs conflux's own
  release of its channel. Never build or run an unpinned anchor for guardian,
  never mint a genesis but the CI tree's (and that only when the user asks), and
  never put the CI tree's credential or binaries in a deployment. Test images
  never take the deployment's tags: the e2e suite builds `guardian-e2e/*`, and
  compose's own `guardian/*:<version>` tags are the deployment's, so anything
  built from a second checkout must not reuse them.
- **Starting a database over loses its fleet.** A schema change regenerates the
  one migration (`rules.md` Rule 4), and a deployment's guardian database is
  then started over. Never do that to this host's own stack unless the user
  says so; the suites run on throwaway databases of their own.
- **Tests never reach a real `renewalUrl`**, and never ingest this host's
  `secrets/guardian_credential`: only the CI tree's.

## Workflow

### 1. Sync

Switch to `main`, fast-forward it from origin, and branch `maintenance/<date>`
from it (`CLAUDE.md`). Then fetch `../anchor`, `../traveller` and `../conflux`,
and fast-forward each to the branch it releases from (anchor's and traveller's
`main`, conflux's `version3`), which guardian's `main` follows; a sibling's `dev`
only where the owner says so. The commands are in `siblings.md`. Record which branch each sibling was
on. If any is missing, stop and say so: conflux builds the binaries the suites
run. A dirty or stale sibling is never synced or built against.

### 2. Sync with anchor and traveller (before dependencies)

1. **Proto.** `pnpm proto:sync`, `pnpm proto`, `pnpm proto:check` (in `api/`),
   then adapt the code to the regenerated types. The lock covers the import
   closure of the Credentials, Lifecycle and Node services; `PROTOC_VERSION` in
   `api/scripts/protoc.mjs` must equal anchor's Makefile, and a bump needs its
   checksums added there.
2. **Anchor surface.** Diff every anchor surface in `siblings.md` against
   guardian's users of it:
   - `anchor.daemon.ts` (flags, env)
   - `anchor.client.ts` (RPCs)
   - `guardian.credential.ts` and the `setup.sh` credential check (realm
     manifest)
   - `conflux-node.manifest.ts` (anchor manifest)
   - `realm/` (chain, `pathLen`, expiry, `CutDepth`, `severedAt`)
   - `conflux-node.credential.ts` (lifetimes)
   - `observability/`, `collector/`, `prometheus/` (metric names)
   - `ci/anchor-pair.sh` (anchor's `make release`, `GENESIS_DIR`, the lockdown
     probe)
   - `collector/config.yaml` (`anchor.observed_flow`, `anchor.circuit`)
3. **Traveller API.** Diff the guardian-facing routes and the credential schema
   in `siblings.md` against `guardian.service.ts` (`renewDelegation`),
   `guardian.credential.ts`, `setup.sh`, the e2e support, and the docs: path,
   method, auth, bodies, errors, and the renewed `chain`/`notAfter`/`severedAt`/`link`.
   Adapt the outbound client to match exactly.
4. **Traveller conventions.** Diff each mirrored pair in `siblings.md` and carry
   over fixes and conventions.
5. **conflux.** Diff `docs/contracts/guardian-node.md` against conflux's side, in
   both directions, and guardian's conflux release handling
   (`api/src/conflux/`, `api/scripts/conflux.mjs`, the `api/Dockerfile` conflux
   stages, `ci/conflux-build.sh`) against conflux's releases: asset names,
   `SHA256SUMS`, `conflux version`, the embedded pair, `make build`. And the
   certificate toolkit the API drives (`api/src/pki/`): `conflux cert`'s flags,
   JSON answers, exit codes and CA directory (`siblings.md`).
6. **Adapt.** Update guardian's code, tests, fixtures, scripts, Dockerfiles, CI
   and docs to match. Adopt anchor's and traveller's breaking changes directly,
   with no compatibility layer. The exception is the fixed contracts (Rule 3):
   flag those rather than change them. If a sibling looks wrong or contradicts
   `context.md` (for example, a traveller change that would make guardian depend
   on being online), don't touch it. Flag it.

### 3. Build the CI binaries, and check the conflux releases

Follow `reference.md` (Binaries):

1. The pair: `ci/anchor-pair.sh` from anchor at the proto lock's commit, into
   `bin/`, pinned to the CI tree.
2. conflux: `ci/conflux-build.sh` from conflux at the commit its `latest`
   release was built from, around that pair, into `$S/conflux`.
3. Verify: what each script checks itself (the lockdown `anchorctl`, the pair
   conflux carries), no `anchoradmin*` anywhere, `git ls-files bin` empty, the
   pinned `anchord` verifying the CI tree's chain, and the API image building
   from each channel's real release (`latest`, `dev-latest`).

Never commit a binary. Afterwards, the anchor and conflux trees show no
tracked-file change.

### 4. Update dependencies

1. Update the npm dependencies of `api/` and `app/`, every pinned image and
   version (`reference.md`, Version pins: Keycloak, BC-FIPS jars,
   Postgres/pgaudit, Prometheus, the collector, Caddy, the Node base, ShellCheck,
   pnpm), and the GitHub Actions versions, to their latest stable releases. Then
   install, build, and typecheck.
2. Keep `node-fips/` and `build-node-fips.sh` on a Node LTS line, taking its
   newest release on that line (a security release above all); move it to a
   new line deliberately, as its own change, not because the stock base moved.
   Don't build the FIPS base unless told.
3. Respect these limits:
   - **Licence:** refuse a version that changes to a non-permissive licence, and
     flag it.
   - **Keycloak:** must keep `BCFIPS Approved Mode`, BCFKS, both realm templates,
     and x509.
   - **Offline:** no update may add a network dependency at setup time or run
     time.
4. Run `pnpm audit` for both packages. If the newest version of a dependency
   fails, revert it to the most recent stable version that passes. Repeat until
   clean, or until only findings with no passing stable version remain (flag
   those).
5. Adapt guardian's code to new APIs. Never patch around a defect inside a
   dependency unless it is critical (security, crash, or data corruption on a
   main path). Note non-critical ones for the summary.

### 5. Baseline

Record the metrics in `reference.md` (Baseline): cold start, API boot to ready,
sign latency, route latency, statements per route, image sizes, console build
size, and suite durations.

### 6. Audit every area, sweep for redundancy, fix, then audit the run's own work

The areas are `audit.md`'s. Auditors are sub-agents handed no conclusion: each
gets its area, `context.md`, `rules.md`, `audit.md` and the current siblings,
never another auditor's findings or a suspected answer.

1. **Audit every area, changing nothing.** Read each whole against `audit.md`'s
   goals and invariants, `context.md` (the threat model included) and the
   performance and CI/CD rules. Class each finding as an issue, an optimization,
   a consolidation or a docs/comments alignment. The audits change nothing, so
   they run side by side.
2. **Then audit the whole tree for redundancy** (`audit.md`, goal 3), with every
   area's findings in hand. Compare every mechanism, whoever wrote it, against
   all the others across every area, and every mechanism a finding would add
   against what the tree already has. An area's own audit sees no copy in
   another, and a finding can rebuild what exists elsewhere. Each redundancy
   found becomes a finding of the area it falls in. One that spans areas goes to
   the later of them, and both areas' tests are run. A finding that would add a
   mechanism the tree already has is remade to reuse it.
3. **Then make the findings, area by area in order.** Fix issues and apply
   every optimization and consolidation. A redundancy goes only on goal 3's
   proof. Update docs, comments and tests in the same change. That includes
   `docs/compliance.md`'s control mapping and known-gaps register when a control
   is affected. Run only the affected tests.
4. **Then audit what the run changed, as an area is audited.** Once the last area
   has landed, audit the run's own diff from where its branch was cut (the code
   as this run left it). Audit it against every goal and `context.md`, by
   auditors who wrote none of it: one for each area the diff touches, and one
   across the areas for goal 3. The first audits read the tree before the run
   changed it; this one reads the run's own work, which nobody has read whole.
   For each change, it looks for:
   - issues the change brought in, a performance regression among them (a step
     5 number made worse), and a change that does not do what its commit says;
   - optimization: a DB round-trip, `anchord` call, allocation, image layer or
     console weight the change added that its job does not need;
   - consolidation: repeated code and redundant mechanisms, such as one a fix
     added that the tree already had, a copy a later change wrote of an earlier
     one, and an older mechanism a change left redundant; and every
     consolidation the run made, proven again by goal 3's bar, and restored
     where it cannot be;
   - docs and comments that no longer say what the change made the code do,
     `docs/compliance.md` included, and tests that no longer test it.

   What it finds is made as point 3 makes a finding. Once all of it is made,
   the audit runs again over what that changed, and only if it changed what the
   code does: what the build, the tests or CI run, which is the source with its
   tests, the scripts, `setup.sh` and `ci/`'s among them, each `package.json`,
   the workflows, the Dockerfiles and the compose files, changed so that any of
   them does or checks something it did not, or no longer does or checks
   something it did; a consolidation is such a change, its outcomes the same
   only once goal 3's bar has proven them so. A round whose findings changed
   wording alone, in comments, docs, this skill or a commit's message, or the
   code's form alone, its formatting, a name, a constant given one, with every
   outcome as it was, is the last, as one that finds nothing is. What such a
   round changed is still checked once, for accuracy alone: what it says of the
   code against the code, what it changed in this skill against the skill's
   purpose, and a change of form against the outcomes it was to leave as they
   were. That check is not a round of audit and starts none: what it corrects is
   checked as it is written, and no more. A change made after the audit has
   ended, such as a fix for a CI failure in step 9, is held to the same rule
   before it is pushed.

### 7. Final verification

Run everything below and fix what fails.

- **API:**
  - ESLint, Prettier, build, and `jest`, its real-`anchord` cases on the CI pair
    and the CI tree
  - `pnpm test:e2e` once in full, on the CI pair, the CI tree and the conflux
    built around them (`CONFLUX_SRC`). It must cover online renewal against a
    traveller-contract stub and no egress at all. Anything skipped, or any case
    that didn't reach a real `anchord`, Keycloak, or conflux, is a failure.
- **Console:** lint, typecheck, and `app/e2e/docker.sh`. Update baselines only
  for intended visual changes.
- **System suite:** CI's `system` job on the pull request (step 9), or locally
  `ci/system/run.sh --conflux "$S/conflux"` from a full clone of the branch.
- **Deployment:**
  - ShellCheck
  - `setup.sh --help`
  - `docker compose config` with no unset variables, and 443 the only published
    port
  - `caddy fmt` and `adapt` in each TLS mode
  - `actionlint`
  - every image build on the stock Node base (the FIPS base only if an image
    already exists)
- **Clean slate**, if the host allows it: the CI tree's credential and
  `setup.sh --conflux "$S/conflux"`, egress blocked, then `test:e2e:live`
  (`reference.md`). Not
  on a host whose own stack would have to give up its image tags or TLS volumes
  without them being restored exactly.
- **Local utility checks:** vulnerability and licence scans, `proto:check`, and
  docs checks (links resolve, commands in docs exist).
- **Numbers:** re-measure the baseline.
- **Invariants:** confirm every invariant in `audit.md`.

### 8. Maintain this skill

Check every file in `.claude/skills/guardian-maintenance/` against guardian and
its siblings as they now stand, including what this run changed:

- scripts, paths, and env variables
- images and version pins
- the proto tooling
- the binary steps
- the traveller route list
- CI job names
- the sibling surfaces
- the invariants and area list
- this description's triggers

Run every command the skill names that can run without side effects. Fix what's
stale, add what's missing, and delete steps that no longer apply. Keep this file
concise, with detail in the supporting files. Never edit `context.md` or
`rules.md`: propose changes to them in the summary. Commit skill updates on the
same branch.

### 9. Verify in CI, hand over, finish

Commit on the branch, in reviewable commits by area. Then (commands in
`reference.md`, CI):

- Push the branch and open a pull request against `main`, the default branch
  (`branch-flow` fails one into any other base: docs/ci.md, "Branches"). The
  body is the summary below.
- Watch the run. On a failure, read the failed steps' logs, fix the cause on the
  branch, rerun the local checks the fix touched, audit the fix as step 6's last
  point says, push, and watch again, until
  one run is green throughout. Fix what is wrong, the code or the test; never
  skip or weaken a test. A run that never starts means the runner is down: stop
  and say so.
- Leave the merge to the owner: `main` is what `setup.sh` deploys, and nobody
  else merges into it unless the owner says so for that pull request. Publish no
  image and deploy nothing.

Write no report file. Switch each sibling back to the branch it was on. End with
a brief summary, the same as the pull request's body, covering:

- the anchor, traveller and conflux commits synced against, and what changed as
  a result, traveller API contract changes included
- the proto lock change
- the binaries built (the pair's anchor commit, conflux's commit, their
  digests), the conflux releases each channel's image took, and anything
  skipped, with the reason
- the pull request, and each failure CI caught on the way to green, with its fix
- the online, offline and expired scenario results
- before/after numbers
- CI/CD changes, and which couldn't be verified without pushing
- breaking changes (HTTP API, console, setup, env variables)
- schema changes, and what each costs an existing deployment
- dependencies and images held back (vulnerability, licence, FIPS, offline), and
  non-critical dependency defects found
- compliance doc and known-gaps changes
- sibling issues flagged, including contract changes that need a coordinated
  release
- checks that couldn't run here (the FIPS base, a FIPS host, the clean-slate
  stack, egress blocking)
- changes made to this skill, and proposed changes to `context.md` or
  `rules.md`
- anything else left unclear
