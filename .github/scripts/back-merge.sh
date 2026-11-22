#!/usr/bin/env bash
#
# Merge main back into dev, so dev stays ahead of the branch that is deployed.
#
#   GH_TOKEN=… .github/scripts/back-merge.sh <main's commit>
#
# Run by back-merge.yml after every push to main, in a checkout of dev with its history. main takes
# dev and nothing else, by a merge, so dev's tip is that merge's second parent and dev fast-forwards
# to it; where dev has merged something since, main is merged into it instead. A dev that already
# holds the commit is left alone. Then dev is pushed.
#
# A merge that will not go cleanly is a main that holds something dev does not, pushed to it
# directly: that is for a person to resolve, so this stops and says so rather than guessing.
#
# GH_TOKEN, when set, is what git pushes with: given through git's environment for the calls that
# reach the remote, rather than persisted by the checkout or written into an argv.
set -euo pipefail

SHA=${1:?usage: back-merge.sh <commit>}

die() { echo "::error::back-merge: $*" >&2; exit 1; }

remote() {
  if [ -z "${GH_TOKEN:-}" ]; then
    git "$@"
    return
  fi
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader \
    GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')" \
    git "$@"
}

git rev-parse -q --verify "$SHA^{commit}" >/dev/null || die "$SHA is not a commit in this checkout"

if git merge-base --is-ancestor "$SHA" HEAD; then
  echo "back-merge: dev already holds $SHA"
  exit 0
fi

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'

if git merge --ff-only "$SHA" 2>/dev/null; then
  echo "back-merge: dev fast-forwarded to $SHA"
else
  git merge --no-edit -m "Merge main $SHA back into dev" "$SHA" ||
    die "main $SHA does not merge cleanly into dev: something was pushed to main that dev does not hold. Merge main into dev by hand, by pull request."
  echo "back-merge: merged $SHA into dev"
fi

if ! remote push origin HEAD:refs/heads/dev; then
  # Refused because dev moved while this ran -- a merge into it since the checkout -- is not its
  # protection, and says so: a second run starts from the dev that is there now.
  if remote fetch -q origin refs/heads/dev && ! git merge-base --is-ancestor FETCH_HEAD HEAD; then
    die "dev moved while this ran, so the push was not a fast-forward. Run the back-merge workflow again; or merge main into dev by pull request."
  fi
  die "dev refused the push. Its protection must let this workflow push to it (docs/ci.md, \"Branches\"); until then, merge main into dev by hand, by pull request."
fi
