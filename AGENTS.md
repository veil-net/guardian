# guardian: branches and deploys

These hold for every change, by anyone, and the skills follow them too. docs/ci.md, "Branches",
has the why.

**Skills.** The maintenance, feature, release and UI/UX design skills are shared by every VeilNet
repository: `veilnet:maintenance`, `veilnet:feature`, `veilnet:release` and
`veilnet:ui-ux-design`, from the `veilnet` plugin in `veil-net/skills`. What is
guardian's own is in `.agents/project/`: `context.md`
(the project context, threat model and design references), `rules.md` (the rules, performance
and CI/CD rules), `siblings.md` (the anchor, traveller and conflux surfaces), `reference.md`
(layout, commands, pins, the binary build, baseline, the clean slate), `audit.md` (audit goals,
areas, invariants, suites), `workflow.md` (guardian's maintenance steps and hazards),
`release.md` (how `.github/workflows/publish.yml` publishes container images to GHCR) and `ui/` (the console's specifics for the UI/UX
skill). Where they say more than a shared skill, or otherwise, they hold. A change a shared skill
needs goes to `veil-net/skills` by pull request.

- **One long-lived branch, `main`.** There is no `dev`. A feature or maintenance branch is cut
  from an up-to-date `main` (`git switch main && git pull --ff-only origin main`).
- **Open the pull request against `main`.** It is the default branch, so a pull request that
  names no base lands there. `branch-flow` fails one into any other base, and one from a fork.
- **CI green before a merge, and the merge is the owner's.** `main` is what `setup.sh` deploys,
  so nobody else merges into it unless the owner says so for that pull request. A merge
  publishes nothing on its own; container images are published to GitHub Packages (`ghcr.io/veil-net/guardian/<service>`)
  only when asked via `.github/workflows/publish.yml` (`.agents/project/release.md`).
  Local `publish.yml` policy and icon parity checks run via `ci/deploy-bundle.sh --checks`.
- **Nothing is pushed to `main` directly.**
- **`main` holds only an anchor that anchor has released.** The lock
  (`api/proto/anchor.lock.json`) is synced from the commit anchor's `latest` release was built
  from, and a pull request fails while it names a commit `latest` does not hold: ask anchor's
  owner for a release first.
- **The production release, unless the owner says otherwise.** The `anchord` the API runs, and
  the conflux its machines run, come from conflux's `latest`: what CI builds and tests against, and
  what `setup.sh` takes. `dev-latest` is used only where the owner names it (`setup.sh --channel
  dev-latest`, a manual CI run's `channel`). Nothing anchor-related is built or copied in by hand.
- **Name the branch in full** where a command could take a tag as well: `origin/main`,
  `refs/heads/main`. `latest` and `dev-latest` are conflux and anchor releases, not branches.
- **Dependencies move in the maintenance pass**, on a branch from `main`, like any other change.
  No bot proposes them.
