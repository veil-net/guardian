# guardian: branches and deploys

These hold for every change, by anyone, and the maintenance skill
(`.claude/skills/guardian-maintenance`) follows them too. docs/ci.md, "Branches", has the why.

- **Branch from `dev`.** A feature or maintenance branch is cut from an up-to-date `dev`
  (`git switch dev && git pull --ff-only origin dev`), never from `main`.
- **Open the pull request against `dev`**, naming the base: `gh pr create --base dev`. `main` is
  the default branch, so a pull request that names none lands on `main`, and `branch-flow`
  fails it there.
- **Merge into `dev` only when CI is green.** A merge publishes nothing: guardian has no release,
  and `dev` is where the next deploy is put together.
- **Never open or merge a pull request into `main`.** `main` takes `dev` and nothing else, by a
  pull request the owner opens, and it is what `setup.sh` deploys. `back-merge.yml` then merges
  `main` back into `dev`.
- **`dev` stays ahead of `main`.** Nothing is pushed to `main` directly. A `branch-flow` failure
  saying `dev` is behind `main` means the last back-merge did not land: merge `main` into `dev`
  by pull request.
- **`dev` follows anchor's `dev`; `main` only an anchor that anchor has released.** The lock
  (`api/proto/anchor.lock.json`) is synced from anchor's `dev`, and a pull request into `main`
  fails while it names a commit anchor's `main` does not hold: release anchor first.
- **conflux by the branch's channel.** The `anchord` the API runs, and the conflux its machines
  run, come from conflux's release for the branch: `latest` on `main`, `dev-latest` on `dev`.
  Nothing anchor-related is built or copied in by hand.
- **Name the branch in full** where a command could take a tag as well: `origin/dev`,
  `refs/heads/dev`. `dev-latest` is a conflux and anchor release, not a branch.
- **Dependencies move in the maintenance pass**, on a branch from `dev`, like any other change.
  No bot proposes them.
