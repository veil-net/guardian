#!/usr/bin/env bash
#
# Builds anchor's linux/amd64 pair, anchord and the lockdown anchorctl, from anchor's source,
# pinned to the CI tree's genesis (ci/tree/genesis.pin), into OUT:
#
#   ci/anchor-pair.sh ANCHOR_SRC OUT
#   ci/anchor-pair.sh --kept OUT       the pair kept for the lock's commit and the pin, into OUT;
#                                      exit 3, writing nothing, when none is kept
#
# What guardian's suites run. A pinned anchord signs and starts only beneath its own genesis,
# and every anchord anchor publishes is pinned to the production or the dev genesis, whose
# keys CI does not hold; so the suites sign beneath ci/tree/guardian.credentials, and only a
# pair built here, pinned to that tree, runs them (ci/tree/README.md). ANCHOR_SRC is anchor
# at the commit api/proto/anchor.lock.json names, which CI checks out; another commit is
# refused, since the contract the API was generated from is that commit's.
#
# Built as anchor's own `make release` builds a release, garbled, for linux/amd64 alone, in
# Go's image at the version anchor's go.mod names, with `patch` added (the Makefile patches
# garble before it builds it): the runner needs Docker and nothing else. Kept under
# GUARDIAN_CI_CACHE by commit and pin, so the same pair a second time is a copy, and --kept
# takes it with no source at all: CI's anchor job asks that first, and checks anchor out only
# when it answers 3.
# GUARDIAN_CI_DOCKER_ARGS is added to the build's `docker run`, and
# GUARDIAN_CI_DOCKER_BUILD_ARGS to the `docker build` of that image (a proxy, say).
set -euo pipefail

usage="usage: ci/anchor-pair.sh ANCHOR_SRC OUT, or ci/anchor-pair.sh --kept OUT"
if [ "${1:-}" = --kept ]; then
  SRC=""
else
  SRC="$(cd "${1:?$usage}" && pwd)"
fi
OUT="${2:?$usage}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() { echo "anchor-pair: $*" >&2; exit 1; }

pin="$(tr -d '[:space:]' < "${REPO}/ci/tree/genesis.pin")"
lock="$(sed -n 's/.*"commit": *"\([0-9a-f]\{40\}\)".*/\1/p' "${REPO}/api/proto/anchor.lock.json")"
[ -n "$lock" ] || die "api/proto/anchor.lock.json names no commit"

# The pair's key: the commit the lock names, and the pin.
CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}"
kept="${CACHE}/anchor-pair/${lock:0:12}-$(printf '%s' "$pin" | sha256sum | cut -c1-12)"
built() { [ -x "${kept}/anchord-linux-amd64" ] && [ -x "${kept}/anchorctl-linux-amd64" ]; }

if [ -n "$SRC" ]; then
  commit="$(git -C "$SRC" rev-parse HEAD)"
  [ "$commit" = "$lock" ] || die "${SRC} is at anchor ${commit}, and api/proto/anchor.lock.json names ${lock}"
  go="$(sed -n 's/^go \([0-9.]*\)$/\1/p' "${SRC}/go.mod")"
  [ -n "$go" ] || die "${SRC}/go.mod names no Go version"
fi

if built; then
  echo "anchor-pair: anchor ${lock:0:12}, pinned to ${pin}, already built (${kept})"
elif [ -z "$SRC" ]; then
  echo "anchor-pair: none kept for anchor ${lock:0:12}, pinned to ${pin}"
  exit 3
else
  mkdir -p "${CACHE}/go" "$(dirname "$kept")"
  image="guardian-ci/golang:${go}"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    # shellcheck disable=SC2086 # GUARDIAN_CI_DOCKER_BUILD_ARGS is a list of arguments
    printf 'FROM golang:%s\nRUN apt-get update && apt-get install -y --no-install-recommends patch && rm -rf /var/lib/apt/lists/*\n' "$go" |
      docker build -q ${GUARDIAN_CI_DOCKER_BUILD_ARGS:-} -t "$image" - >/dev/null
  fi
  echo "anchor-pair: building anchor ${lock:0:12} for linux/amd64, pinned to ${pin}, in ${image}"
  # make release builds anchoradmin beside the pair, into ANCHOR_SRC's release/, and in CI
  # that checkout sits inside guardian's workspace. It is removed whatever the build does:
  # anchoradmin never enters guardian (rules.md, Rule 15).
  trap 'rm -f "${SRC}"/release/anchoradmin-*' EXIT
  # GENESIS_DIR is read, never written: the pin is there, so make mints nothing.
  # shellcheck disable=SC2086 # GUARDIAN_CI_DOCKER_ARGS is a list of arguments
  docker run --rm --user "$(id -u):$(id -g)" \
    --env HOME=/tmp/home --env GOTOOLCHAIN=local \
    --env GOCACHE=/cache/build --env GOMODCACHE=/cache/mod --env GOPATH=/cache/path \
    --volume "${SRC}:/src" --volume "${REPO}/ci/tree:/tree:ro" --volume "${CACHE}/go:/cache" \
    --workdir /src ${GUARDIAN_CI_DOCKER_ARGS:-} \
    "$image" \
    make release DIST_TARGETS=linux/amd64 GENESIS_DIR=/tree RELEASE=release
  # Staged in a directory of this run's own and published by one rename: two runs
  # building the same pair at once (a new lock, two pull requests) must not
  # delete what the other is installing. The second to finish finds the first's
  # in place, and drops its own.
  staged="$(mktemp -d "${kept}.new.XXXXXX")"
  cp "${SRC}/release/anchord-linux-amd64" "${SRC}/release/anchorctl-linux-amd64" "${staged}/"
  rm -f "${SRC}"/release/anchoradmin-*
  built || rm -rf "$kept"
  mv -T "$staged" "$kept" 2>/dev/null || rm -rf "$staged"
fi

# The lockdown anchorctl answers `root` as an unknown command, exit 2: a pair whose anchorctl
# can mint a realm root is refused here, as the image refuses it.
if out=$("${kept}/anchorctl-linux-amd64" -socket /nonexistent/anchor.sock root -out /nonexistent/root.key 2>&1); then
  status=0
else
  status=$?
fi
if [ "$status" -ne 2 ] || ! grep -q 'unknown command "root"' <<<"$out"; then
  die "the anchorctl built is not the lockdown build: asked for 'root', it answered (exit ${status}) ${out}"
fi

mkdir -p "$OUT"
install -m 0755 "${kept}/anchord-linux-amd64" "${kept}/anchorctl-linux-amd64" "$OUT/"
echo "anchor-pair: ${OUT}/anchord-linux-amd64 and anchorctl-linux-amd64, pinned to ${pin}"
