---
name: guardian-maintenance
description: Full maintenance pass on the guardian repo (the self-hosted Docker Compose control plane), CI/CD and deployment stack included. Syncs guardian with the anchor sibling (proto contract, anchord behaviour, manifest formats, binaries) and with traveller (the guardian renewal API and the conventions guardian mirrors), rebuilds and verifies the pinned anchord/anchorctl pair, updates dependencies and images, audits, optimizes and consolidates area by area, verifies everything, and keeps this skill accurate. Use when asked to run maintenance on guardian; to audit, optimize or consolidate guardian; to sync guardian with anchor or traveller, or after either has changed; or to rebuild guardian's anchor binaries.
---

# Guardian maintenance

One pass over the whole guardian repo. It brings guardian in line with the
current `anchor` and `traveller` siblings, rebuilds the anchor binaries, updates
dependencies, then audits, fixes, optimizes and consolidates every area, verifies
the result, and keeps this skill accurate. The base is always `main`.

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

## The credential you are given

The user puts **`guardian.credentials`** at the repository root before a run: a
dedicated, offline realm credential under the production genesis (no renewal
pair), gitignored and 0600. It is what every test that needs a realm credential
runs on, because every binary here is the pinned build (below) and a pinned
`anchord` issues only beneath its own genesis. Never print it, copy it into
`secrets/`, commit it, or use it as a deployment's credential. If it is missing
or expired, stop and ask for one.

## Hazards

These cost something that can't be undone. Check each one before acting.

- **`secrets/` on this host may be a live deployment** holding a realm credential
  that can't be re-derived. Never run `setup.sh --force`, delete `secrets/`, or
  run `docker compose down -v` in this checkout. The clean slate runs in a
  separate worktree (`reference.md`).
- **`make release` mints a new genesis** when its pin file is missing, and
  `../anchor/genesis/` is no scratch tree: it has held a genesis key beside a
  pin equal to production's, so treat it as the production genesis key. Never
  read it or build against it. Always build with `GENESIS_DIR` pointed at a
  scratch folder holding only the production pin (`reference.md`, Binaries).
- **Always the pinned binaries.** Every build and every test uses the
  production-pinned pair in `bin/` and conflux's own pinned build (or the
  release `ci/system/conflux.lock.json` names). Never build or run an unpinned
  anchor, never mint a throwaway genesis, and never rebuild conflux against an
  unpinned anchor. Test images never take the deployment's tags: the e2e suite
  builds `guardian-e2e/*`, and compose's own `guardian/*:<version>` tags are the
  deployment's, so anything built from a second checkout must not reuse them.
- **Starting a database over loses its fleet.** A schema change regenerates the
  one migration (`rules.md` Rule 4), and a deployment's guardian database is
  then started over. Never do that to this host's own stack unless the user
  says so; the suites run on throwaway databases of their own.
- **Tests never reach a real `renewalUrl`**, and never ingest this host's
  `secrets/guardian_credential`: only `guardian.credentials`.
- **`guardian.credentials` is production-chained.** It runs only sealed: through
  `ci/system/run.sh` (its own copy of the tree, under its own names), or a
  suite that, like it, has no egress and copies it nowhere but its own run.

## Workflow

### 1. Sync

Check out `main`, pull, and branch `maintenance/<date>`. Then fetch `../anchor`,
`../traveller` and `../conflux`, and fast-forward each to the branch
`siblings.md` names for it (conflux's current code is not on its default
branch). The commands are in `siblings.md`. Record which branch each sibling was on. If
anchor or traveller is missing, stop and say so. If conflux is missing, note it
and skip the conflux suite. A dirty or stale sibling is never synced or built
against.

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
   - `ci/anchor-bins.mjs` and `api/Dockerfile` (release names, shelf manifest)
3. **Traveller API.** Diff the guardian-facing routes and the credential schema
   in `siblings.md` against `guardian.service.ts` (`renewDelegation`),
   `guardian.credential.ts`, `setup.sh`, the e2e support, and the docs: path,
   method, auth, bodies, errors, and the renewed `chain`/`notAfter`/`severedAt`/`link`.
   Adapt the outbound client to match exactly.
4. **Traveller conventions.** Diff each mirrored pair in `siblings.md` and carry
   over fixes and conventions.
5. **conflux.** Diff `docs/contracts/guardian-node.md` against conflux's side, in
   both directions.
6. **Adapt.** Update guardian's code, tests, fixtures, scripts, Dockerfiles, CI
   and docs to match. Adopt anchor's and traveller's breaking changes directly,
   with no compatibility layer. The exception is the fixed contracts (Rule 3):
   flag those rather than change them. If a sibling looks wrong or contradicts
   `context.md` (for example, a traveller change that would make guardian depend
   on being online), don't touch it. Flag it.

### 3. Build and verify the anchor binaries

Follow `reference.md` (Binaries):

1. Build the pinned pair with anchor's `make release` from the production pin.
   Copy only `anchord-linux-amd64` and `anchorctl-linux-amd64` into `bin/`.
2. If that's impossible, fetch the shelf with `ci/anchor-bins.mjs`, but only when
   the shelf is at the synced anchor commit. Otherwise leave `bin/` untouched and
   flag it.
3. Verify:
   - `bin/` holds exactly the two files, with matching digests
   - `anchorctl` is the lockdown build
   - no `anchoradmin*` anywhere
   - the pin matches the `release` pin a credential names
   - the API image builds with the `anchorbin` context
4. Leave conflux on its own pinned build: never rebuild it against an unpinned
   anchor. Record its digests before the run and confirm them after.

Never build an unpinned pair, and never commit a binary. Afterwards, the
anchor and conflux trees show no tracked-file change.

### 4. Update dependencies

1. Update the npm dependencies of `api/` and `app/`, every pinned image and
   version (`reference.md`, Version pins: Keycloak, BC-FIPS jars,
   Postgres/pgaudit, Prometheus, the collector, Caddy, the Node base, ShellCheck,
   pnpm), and the GitHub Actions versions, to their latest stable releases. Then
   install, build, and typecheck.
2. Keep `node-fips/` and `build-node-fips.sh` on the stock base's Node version,
   but don't build the FIPS base unless told.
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

### 6. Audit and fix, area by area

Work through `audit.md`'s areas in order, against its goals, `context.md`, and the
performance rules. For each area:

1. Fix issues and apply every optimization and consolidation.
2. Update docs, comments and tests in the same change. That includes
   `docs/compliance.md`'s control mapping and known-gaps register when a control
   is affected.
3. Run only the affected tests.

### 7. Final verification

Run everything below and fix what fails.

- **API:**
  - ESLint, Prettier, build, and `jest`, its real-`anchord` cases on the pinned
    pair and `guardian.credentials`
  - `pnpm test:e2e` once in full, on the pinned pair, `guardian.credentials`
    and conflux's pinned build. It must cover online renewal against a
    traveller-contract stub and no egress at all. Anything skipped, or any case
    that didn't reach a real `anchord`, Keycloak, or conflux, is a failure.
  - The real-`anchord` unit cases and `test:e2e` were written to mint throwaway
    trees on an unpinned pair. Until a run has converted them onto the pinned
    pair and `guardian.credentials` (`audit.md`, Tests), they are not run: say
    so in the summary, and the system suite is the end-to-end run.
- **Console:** lint, typecheck, and `app/e2e/docker.sh`. Update baselines only
  for intended visual changes.
- **System suite:** `ci/system/run.sh --credential guardian.credentials --bin
  bin` once in full, from a full clone of the branch (CI runs it on every pull
  request, on the same credential held as a repository secret).
- **Deployment:**
  - ShellCheck
  - `setup.sh --help`
  - `docker compose config` with no unset variables, and 443 the only published
    port
  - `caddy fmt` and `adapt` in each TLS mode
  - `actionlint`
  - every image build on the stock Node base (the FIPS base only if an image
    already exists)
- **Clean slate**, if the host allows it: `guardian.credentials`, egress
  blocked, `setup.sh --skip-build`, then `test:e2e:live` (`reference.md`). Not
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

### 9. Finish

Commit on the branch, in reviewable commits by area. Don't push, open a PR,
publish images, or deploy unless told. Write no report file. Switch each sibling
back to the branch it was on. End with a brief summary covering:

- the anchor, traveller and conflux commits synced against, and what changed as
  a result, traveller API contract changes included
- the proto lock change
- the binaries built or fetched: from which source, with which pin, and any
  skipped, with the reason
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
