#!/usr/bin/env bash
#
# Say whether a pull request goes where this repository's branch allows, from where it may.
#
#   BASE=main HEAD_REF=feature/x HEAD_REPO=veil-net/guardian HEAD_SHA=<its head commit> \
#     REPO=veil-net/guardian ANCHOR_TOKEN=<a token that reads anchor> .github/scripts/branch-flow.sh
#
# Run by branch-flow.yml on pull_request_target, in a checkout of the base branch: this is the
# base's own copy, and nothing of the pull request is checked out, built or run. Its head commit,
# HEAD_SHA, is read as data, for its anchor lock. The branch (docs/ci.md, "Branches"):
#
#   - Every pull request comes from this repository: a fork's is refused, whatever its base. Its
#     ci.yml run is skipped for a fork, and a skipped required check counts as passing, so this is
#     the check that fails one.
#   - main is the one long-lived branch: a feature or maintenance branch is cut from it, and its
#     pull request is opened against it. Any other base is refused.
#   - main is what is deployed, so it holds only an anchor that anchor has released: a pull request
#     whose head's api/proto/anchor.lock.json names a commit not yet on anchor's main fails. That
#     check asks GitHub, with ANCHOR_TOKEN (read access to anchor's contents).
#   - A pull request whose base was just moved (BASE_FROM, the base it had) fails until it is
#     pushed again: ci.yml runs for pull requests into main and not on an edit, so one moved
#     onto main has no run of its merge into main, and a required check would otherwise pass
#     on whatever ran before, or on nothing.
#
# Each refusal names what to do instead. Fails, rather than skips: a skipped required check
# counts as passing.
set -euo pipefail

: "${BASE:?}" "${HEAD_REF:?}" "${HEAD_REPO:?}" "${HEAD_SHA:?}" "${REPO:?}"

die() { echo "::error::branch-flow: $*" >&2; exit 1; }

# Where the locked anchor commit stands against anchor's main: GitHub's compare of the two, whose
# status is "ahead" or "identical" when main holds the commit, and "behind" or "diverged" when it
# does not.
anchor_status() {
  local lock=$1 answer main
  [ -n "${ANCHOR_TOKEN:-}" ] || die "no anchor read token (ANCHOR_TOKEN), to ask whether anchor has released $lock"
  # The token goes to curl on stdin, as a header line (-H @-), never on its command line,
  # where every process on the machine can read it. GitHub's 5xx is asked again.
  get() {
    printf 'Authorization: Bearer %s\n' "$ANCHOR_TOKEN" |
      curl -fsS --retry 5 --retry-delay 2 --retry-all-errors -H @- \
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
  node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).status ?? "")' <<<"$answer"
}

[ "$HEAD_REPO" = "$REPO" ] ||
  die "this pull request is from $HEAD_REPO, a fork. A change reaches $REPO from a branch of $REPO itself, cut from main."

[ "$BASE" = main ] ||
  die "a pull request goes into main, and this one goes into $BASE. Retarget it to main."

# The head's commit, for git to read, never checked out: the checkout holds every branch, so it
# is there unless its branch was pushed over or deleted since the run was asked for. Then it is
# nowhere this run can reach (the checkout keeps no credentials to fetch from a private
# repository), and the run for the new head, or none, decides.
[[ $HEAD_SHA =~ ^[0-9a-f]{40}$ ]] || die "HEAD_SHA is \"$HEAD_SHA\", which names no commit"
git cat-file -e "$HEAD_SHA^{commit}" 2>/dev/null ||
  die "the pull request's head, $HEAD_SHA, is on no branch of $REPO any more: $HEAD_REF was pushed over or deleted after this run was asked for. The run for its new head decides."
# The lock main would take: the head's, read as data.
lock=$(git show "$HEAD_SHA:api/proto/anchor.lock.json" |
  node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(0, "utf8")).commit ?? ""))')
[[ $lock =~ ^[0-9a-f]{40}$ ]] ||
  die "api/proto/anchor.lock.json at $HEAD_SHA names \"$lock\", which is no anchor commit"
status=$(anchor_status "$lock")
case "$status" in
  ahead | identical) ;;
  behind | diverged)
    die "api/proto/anchor.lock.json names anchor $lock, which anchor's main does not hold: anchor has not released it. Release anchor first (its dev into its main), then this." ;;
  *)
    die "GitHub's compare of anchor $lock with anchor's main answered status \"$status\"" ;;
esac

[ -z "${BASE_FROM:-}" ] ||
  die "this pull request's base moved from $BASE_FROM to $BASE, and ci.yml, which an edit does not run, has not run on its merge into $BASE. Push to it again, or close and reopen it, so that it does."
echo "branch-flow: $HEAD_REF into main, locked to anchor $lock, which anchor has released"
