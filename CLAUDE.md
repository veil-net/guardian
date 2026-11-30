# guardian: branches and deploys

These hold for every change, by anyone, and the maintenance skill
(`.claude/skills/guardian-maintenance`) follows them too. docs/ci.md, "Branches", has the why.

- **One long-lived branch, `main`.** There is no `dev`. A feature or maintenance branch is cut
  from an up-to-date `main` (`git switch main && git pull --ff-only origin main`).
- **Open the pull request against `main`.** It is the default branch, so a pull request that
  names no base lands there. `branch-flow` fails one into any other base, and one from a fork.
- **CI green before a merge, and the merge is the owner's.** `main` is what `setup.sh` deploys,
  so nobody else merges into it unless the owner says so for that pull request. A merge
  publishes nothing: guardian has no release.
- **Nothing is pushed to `main` directly.**
- **`main` holds only an anchor that anchor has released.** The lock
  (`api/proto/anchor.lock.json`) is synced from anchor's `main`, and a pull request fails while
  it names a commit anchor's `main` does not hold: release anchor first.
- **The production release, unless the owner says otherwise.** The `anchord` the API runs, and
  the conflux its machines run, come from conflux's `latest`: what CI builds and tests against, and
  what `setup.sh` takes. `dev-latest` is used only where the owner names it (`setup.sh --channel
  dev-latest`, a manual CI run's `channel`). Nothing anchor-related is built or copied in by hand.
- **Name the branch in full** where a command could take a tag as well: `origin/main`,
  `refs/heads/main`. `latest` and `dev-latest` are conflux and anchor releases, not branches.
- **Dependencies move in the maintenance pass**, on a branch from `main`, like any other change.
  No bot proposes them.
