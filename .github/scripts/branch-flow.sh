#!/usr/bin/env bash
#
# Say whether a pull request goes where this repository's branches allow, from where it may.
#
#   BASE=dev HEAD_REF=feature/x HEAD_REPO=veil-net/guardian REPO=veil-net/guardian \
#     .github/scripts/branch-flow.sh
#
# Run by branch-flow.yml in a pull request's checkout, whose HEAD is the pull request merged into
# its base. The branches (docs/ci.md, "Branches"):
#
#   - Every pull request comes from this repository: a fork's is refused, whatever its base. Its
#     ci.yml run is skipped for a fork, and a skipped required check counts as passing, so this is
#     the check that fails one.
#   - Work goes into dev, and only into dev: a feature or maintenance branch is cut from dev and
#     its pull request is opened against it.
#   - main takes dev and nothing else: its pull request's head is this repository's dev.
#   - dev stays ahead of main: back-merge.yml merges every merge into main back into dev, and a
#     pull request into dev whose merge does not hold main's tip says that back-merge did not land.
#   - main is what is deployed, so it holds only an anchor that anchor has released: a pull request
#     into main whose api/proto/anchor.lock.json names a commit not yet on anchor's main fails.
#     That check asks GitHub, with ANCHOR_TOKEN (read access to anchor's contents); a test sets
#     ANCHOR_COMPARE to a file holding the answer instead.
#
# Each refusal names what to do instead. Fails, rather than skips, on every other base: a skipped
# required check counts as passing.
set -euo pipefail

: "${BASE:?}" "${HEAD_REF:?}" "${HEAD_REPO:?}" "${REPO:?}"

die() { echo "::error::branch-flow: $*" >&2; exit 1; }

# Where the locked anchor commit stands against anchor's main: GitHub's compare of the two, whose
# status is "ahead" or "identical" when main holds the commit, and "behind" or "diverged" when it
# does not.
anchor_status() {
  local lock=$1 answer main
  if [ -n "${ANCHOR_COMPARE:-}" ]; then
    answer=$(cat "$ANCHOR_COMPARE")
  else
    [ -n "${ANCHOR_TOKEN:-}" ] || die "no anchor read token (ANCHOR_TOKEN), to ask whether anchor has released $lock"
    # The token goes to curl on stdin, as a header line (-H @-), never on its command line,
    # where every process on the machine can read it.
    get() {
      printf 'Authorization: Bearer %s\n' "$ANCHOR_TOKEN" |
        curl -fsS -H @- \
          -H 'Accept: application/vnd.github+json' \
          -H 'X-GitHub-Api-Version: 2022-11-28' \
          "$1"
    }
    # The branch, resolved to its commit first: a bare `main` in a compare
    # would take a tag of that name as readily as the branch.
    main=$(get "https://api.github.com/repos/veil-net/anchor/git/ref/heads/main" |
      node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).object?.sha ?? "")') &&
      [ -n "$main" ] ||
      die "could not ask GitHub where anchor's main branch is"
    answer=$(get "https://api.github.com/repos/veil-net/anchor/compare/$lock...$main") ||
      die "could not ask GitHub where anchor $lock stands against anchor's main"
  fi
  node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).status ?? "")' <<<"$answer"
}

[ "$HEAD_REPO" = "$REPO" ] ||
  die "this pull request is from $HEAD_REPO, a fork. A change reaches $REPO from a branch of $REPO itself, cut from dev."

case "$BASE" in
  main)
    [ "$HEAD_REF" = dev ] ||
      die "main takes dev and nothing else, and this pull request is from $HEAD_REF. Open it against dev; main takes dev by its own pull request."
    lock=$(node -p "require('./api/proto/anchor.lock.json').commit")
    status=$(anchor_status "$lock")
    case "$status" in
      ahead | identical) ;;
      behind | diverged)
        die "api/proto/anchor.lock.json names anchor $lock, which anchor's main does not hold: anchor has not released it. Release anchor first (its dev into its main), then this." ;;
      *)
        die "GitHub's compare of anchor $lock with anchor's main answered status \"$status\"" ;;
    esac
    echo "branch-flow: dev into main, locked to anchor $lock, which anchor has released"
    ;;
  dev)
    # branch-flow.yml checks out every branch (fetch-depth 0), so origin/main is here.
    git merge-base --is-ancestor origin/main HEAD ||
      die "dev is behind main: main holds a commit dev does not, so the last merge into main was not merged back into dev. Merge main into dev, by pull request, before this one."
    echo "branch-flow: $HEAD_REF into dev, which holds main"
    ;;
  *)
    die "a pull request goes into dev, and this one goes into $BASE. Retarget it to dev."
    ;;
esac
