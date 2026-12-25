#!/usr/bin/env bash
#
# Say whether a pull request goes where this repository's branch allows, from where it may.
#
#   BASE=main HEAD_REF=feature/x HEAD_REPO=veil-net/guardian HEAD_SHA=<its head commit> \
#     REPO=veil-net/guardian [ANCHOR_TOKEN=<optional token>] .github/scripts/branch-flow.sh
#
# Run by branch-flow.yml on pull_request, in a checkout of the pull request's merge commit with
# every branch. Its head commit, HEAD_SHA, is read as data, for its anchor lock, and nothing of
# the pull request is built or run. The branch (docs/ci.md, "Branches"):
#
#   - Every pull request comes from this repository: a fork's is refused, whatever its base. Its
#     ci.yml run is skipped for a fork, and a skipped required check counts as passing, so this is
#     the check that fails one.
#   - main is the one long-lived branch: a feature or maintenance branch is cut from it, and its
#     pull request is opened against it. Any other base is refused.
#   - main is what is deployed, so it holds only an anchor that anchor has released: a pull request
#     whose head's api/proto/anchor.lock.json names a commit anchor has not published to
#     veil-net/anchor-public-releases fails. ANCHOR_TOKEN is optional (raises API rate limits).
#   - A pull request whose base was just moved (BASE_FROM, the base it had) fails until it is
#     pushed again: ci.yml does not run on an edit, so it has not run since the move, and a
#     required check would otherwise pass on whatever ran before.
#
# Each refusal names what to do instead. Fails, rather than skips: a skipped required check
# counts as passing.
set -euo pipefail

: "${BASE:?}" "${HEAD_REF:?}" "${HEAD_REPO:?}" "${HEAD_SHA:?}" "${REPO:?}"
ANCHOR_CHANNEL="${ANCHOR_CHANNEL:-latest}"
ANCHOR_REPO_SLUG="${ANCHOR_RELEASES_REPO:-veil-net/anchor-public-releases}"
API_URL="${GITHUB_API_URL:-https://api.github.com}"
API_URL="${API_URL%/}"

die() { echo "::error::branch-flow: $*" >&2; exit 1; }

case "$ANCHOR_CHANNEL" in
  latest | dev-latest) ;;
  *) die "unsupported ANCHOR_CHANNEL \"$ANCHOR_CHANNEL\" (expected latest or dev-latest)" ;;
esac

# Whether the locked anchor commit has been published on ANCHOR_REPO_SLUG:
# "dev-latest" when ANCHOR_CHANNEL=dev-latest and it matches anchor's `dev-latest`
# pre-release, "identical" when it is anchor's `latest` release, "ahead" when it
# matches an earlier release recorded in ANCHOR_REPO_SLUG's history, and
# "behind" otherwise.
anchor_status() {
  local lock=$1
  # The token is optional (public repository) and passed to curl on stdin (-H @-), never on its
  # command line, where every process on the machine can read it. GitHub's 5xx is asked again.
  gh_api() {
    local accept=$1 url=$2
    if [ -n "${ANCHOR_TOKEN:-}" ]; then
      printf 'Authorization: Bearer %s\n' "$ANCHOR_TOKEN" |
        curl -fsS --retry 5 --retry-delay 2 --retry-all-errors -H @- \
          -H "Accept: ${accept}" \
          -H 'X-GitHub-Api-Version: 2022-11-28' \
          "$url"
    else
      curl -fsS --retry 5 --retry-delay 2 --retry-all-errors \
        -H "Accept: ${accept}" \
        -H 'X-GitHub-Api-Version: 2022-11-28' \
        "$url"
    fi
  }
  anchor_of() {
    local expected_channel=$1
    EXPECTED_CHANNEL="$expected_channel" node -e '
      const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
      if (r.channel !== process.env.EXPECTED_CHANNEL || typeof r.anchor !== "string") process.exit(1);
      process.stdout.write(r.anchor);
    '
  }

  if [ "$ANCHOR_CHANNEL" = dev-latest ]; then
    local dev_sha dev_anchor
    dev_sha=$(gh_api 'application/vnd.github+json' \
      "${API_URL}/repos/${ANCHOR_REPO_SLUG}/releases/tags/dev-latest" |
      node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(typeof r.target_commitish === "string" ? r.target_commitish : "")') ||
      die "could not read the dev-latest release from ${ANCHOR_REPO_SLUG}"
    [[ "$dev_sha" =~ ^[0-9a-f]{40}$ ]] ||
      die "${ANCHOR_REPO_SLUG} dev-latest release target_commitish \"$dev_sha\" is not a 40-hex SHA"

    dev_anchor=$(gh_api 'application/vnd.github.raw+json' \
      "${API_URL}/repos/${ANCHOR_REPO_SLUG}/contents/release.json?ref=$dev_sha" | anchor_of dev) ||
      die "could not read release.json at $dev_sha from ${ANCHOR_REPO_SLUG}"
    [[ "$dev_anchor" =~ ^[0-9a-f]{40}$ ]] ||
      die "${ANCHOR_REPO_SLUG} release.json at $dev_sha did not name a 40-hex anchor commit"

    if [ "$lock" = "$dev_anchor" ]; then
      printf 'dev-latest'
      return
    fi
  fi

  local latest_sha latest_anchor
  latest_sha=$(gh_api 'application/vnd.github+json' \
    "${API_URL}/repos/${ANCHOR_REPO_SLUG}/releases/tags/latest" |
    node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(typeof r.target_commitish === "string" ? r.target_commitish : "")') ||
    die "could not read the latest release from ${ANCHOR_REPO_SLUG}"
  [[ "$latest_sha" =~ ^[0-9a-f]{40}$ ]] ||
    die "${ANCHOR_REPO_SLUG} latest release target_commitish \"$latest_sha\" is not a 40-hex SHA"

  latest_anchor=$(gh_api 'application/vnd.github.raw+json' \
    "${API_URL}/repos/${ANCHOR_REPO_SLUG}/contents/release.json?ref=$latest_sha" | anchor_of release) ||
    die "could not read release.json at $latest_sha from ${ANCHOR_REPO_SLUG}"
  [[ "$latest_anchor" =~ ^[0-9a-f]{40}$ ]] ||
    die "${ANCHOR_REPO_SLUG} release.json at $latest_sha did not name a 40-hex anchor commit"

  if [ "$lock" = "$latest_anchor" ]; then
    printf 'identical'
    return
  fi

  local page commits sha released_anchor count
  for page in 1 2 3 4 5; do
    commits=$(gh_api 'application/vnd.github+json' \
      "${API_URL}/repos/${ANCHOR_REPO_SLUG}/commits?sha=$latest_sha&path=release.json&per_page=100&page=$page" |
      node -e 'for (const c of JSON.parse(require("fs").readFileSync(0, "utf8"))) if (c.sha) console.log(c.sha)') ||
      die "could not read release.json history at $latest_sha (page $page) from ${ANCHOR_REPO_SLUG}"
    count=0
    while IFS= read -r sha; do
      [ -n "$sha" ] || continue
      count=$((count + 1))
      [ "$sha" = "$latest_sha" ] && continue
      released_anchor=$(gh_api 'application/vnd.github.raw+json' \
        "${API_URL}/repos/${ANCHOR_REPO_SLUG}/contents/release.json?ref=$sha" | anchor_of release) ||
        die "could not read release.json at historical commit $sha from ${ANCHOR_REPO_SLUG}"
      if [ "$lock" = "$released_anchor" ]; then
        printf 'ahead'
        return
      fi
    done <<<"$commits"
    [ "$count" -lt 100 ] && break
  done

  printf 'behind'
}

[ "$HEAD_REPO" = "$REPO" ] ||
  die "this pull request is from $HEAD_REPO, a fork. A change reaches $REPO from a branch of $REPO itself, cut from main."

[ "$BASE" = main ] ||
  die "a pull request goes into main, and this one goes into $BASE. Retarget it to main."

# The head's commit, for git to read: the checkout holds every branch and the merge commit, so it
# is there unless its branch was pushed over or deleted since the run was asked for. Then the run
# for the new head, or none, decides.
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
  ahead | identical | dev-latest) ;;
  behind | diverged)
    if [ "$ANCHOR_CHANNEL" = dev-latest ]; then
      die "api/proto/anchor.lock.json names anchor $lock, which neither anchor's dev-latest nor latest release holds. Publish a dev-latest build of anchor first, then this."
    fi
    die "api/proto/anchor.lock.json names anchor $lock, which anchor's latest release does not hold: anchor has not released it. Ask anchor's owner for a release of anchor's main first, then this." ;;
  *)
    die "${ANCHOR_REPO_SLUG} lookup for anchor $lock answered unexpected status \"$status\"" ;;
esac

[ -z "${BASE_FROM:-}" ] ||
  die "this pull request's base moved from $BASE_FROM to $BASE, and ci.yml, which an edit does not run, has not run since. Push to it again, or close and reopen it, so that it does."
echo "branch-flow: $HEAD_REF into main, locked to anchor $lock (${status}, channel=${ANCHOR_CHANNEL})"
