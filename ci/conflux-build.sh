#!/usr/bin/env bash
#
# Builds conflux for linux/amd64 from conflux's source, around a given anchor pair, into OUT:
#
#   ci/conflux-build.sh CONFLUX_SRC PAIR_DIR OUT
#   ci/conflux-build.sh --kept COMMIT PAIR_DIR OUT   take the cached conflux for COMMIT and PAIR_DIR;
#                                                    exit 3, writing nothing, when none is kept
#
# The conflux the system suite runs, on its machines and in the API image (setup.sh's local
# conflux), around the pair ci/anchor-pair.sh built pinned to the CI tree: conflux's own
# releases carry an anchord pinned to the production or the dev genesis, which the CI tree's
# credential cannot run under. CONFLUX_SRC is conflux at the commit its release for the
# channel was built from, which CI checks out, so what runs is that release's conflux with
# only its pin changed.
#
# Built with conflux's own `make build`, in Go's image at the version conflux's go.mod names,
# into CONFLUX_SRC's anchor/bin and bin/, both gitignored there: bin/conflux is where the API's
# e2e suite takes a conflux (CONFLUX_SRC). Kept under GUARDIAN_CI_CACHE by conflux commit and
# pair, so the same build a second time is a copy, and --kept takes it with no source at all.
# The conflux built must say it carries exactly the pair it was given.
# GUARDIAN_CI_DOCKER_ARGS is added to the build's `docker run` (a proxy, say).
set -euo pipefail

usage="usage: ci/conflux-build.sh CONFLUX_SRC PAIR_DIR OUT, or ci/conflux-build.sh --kept COMMIT PAIR_DIR OUT"
if [ "${1:-}" = --kept ]; then
  SRC=""
  commit="${2:?$usage}"
  PAIR="$(cd "${3:?$usage}" && pwd)"
  OUT="${4:?$usage}"
else
  SRC="$(cd "${1:?$usage}" && pwd)"
  PAIR="$(cd "${2:?$usage}" && pwd)"
  OUT="${3:?$usage}"
  commit="$(git -C "$SRC" rev-parse HEAD)"
fi

die() { echo "conflux-build: $*" >&2; exit 1; }

for binary in anchord-linux-amd64 anchorctl-linux-amd64; do
  [ -x "${PAIR}/${binary}" ] || die "${PAIR}/${binary} is missing: the pair ci/anchor-pair.sh builds"
done
anchord="$(sha256sum "${PAIR}/anchord-linux-amd64" | cut -d' ' -f1)"
anchorctl="$(sha256sum "${PAIR}/anchorctl-linux-amd64" | cut -d' ' -f1)"

CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}"
kept="${CACHE}/conflux-build/${commit:0:12}-$(printf '%s %s' "$anchord" "$anchorctl" | sha256sum | cut -c1-12)"

if [ ! -x "${kept}/conflux" ]; then
  if [ -z "$SRC" ]; then
    echo "conflux-build: none kept for conflux ${commit:0:12} around anchord ${anchord:0:12}"
    exit 3
  fi
  go="$(sed -n 's/^go \([0-9.]*\)$/\1/p' "${SRC}/go.mod")"
  [ -n "$go" ] || die "${SRC}/go.mod names no Go version"
  mkdir -p "$(dirname "$OUT")" "${CACHE}/go" "$(dirname "$kept")"
  echo "conflux-build: building conflux ${commit:0:12} for linux/amd64 around anchord ${anchord:0:12}, in golang:${go}"
  mkdir -p "${SRC}/anchor/bin"
  install -m 0755 "${PAIR}/anchord-linux-amd64" "${PAIR}/anchorctl-linux-amd64" "${SRC}/anchor/bin/"
  # shellcheck disable=SC2086 # GUARDIAN_CI_DOCKER_ARGS is a list of arguments
  docker run --rm --user "$(id -u):$(id -g)" \
    --env HOME=/tmp/home --env GOTOOLCHAIN=local \
    --env GOCACHE=/cache/build --env GOMODCACHE=/cache/mod --env GOPATH=/cache/path \
    --volume "${SRC}:/src" --volume "${CACHE}/go:/cache" \
    --workdir /src ${GUARDIAN_CI_DOCKER_ARGS:-} \
    "golang:${go}" \
    make build
  # Staged and published as ci/anchor-pair.sh does, so two runs building the
  # same conflux at once cannot delete each other's.
  staged="$(mktemp -d "${kept}.new.XXXXXX")"
  install -m 0755 "${SRC}/bin/conflux" "${staged}/conflux"
  [ -x "${kept}/conflux" ] || rm -rf "$kept"
  mv -T "$staged" "$kept" 2>/dev/null || rm -rf "$staged"
else
  mkdir -p "$(dirname "$OUT")"
  echo "conflux-build: conflux ${commit:0:12} around anchord ${anchord:0:12}, already built (${kept})"
fi

# `conflux version` names the digests of the pair it carries: they must be the pair given.
version="$("${kept}/conflux" version 2>&1)" || die "the conflux built does not run: ${version}"
grep -q "anchord  *${anchord}" <<<"$version" || die "the conflux built does not carry anchord ${anchord}: ${version}"
grep -q "anchorctl  *${anchorctl}" <<<"$version" || die "the conflux built does not carry anchorctl ${anchorctl}: ${version}"

# In CONFLUX_SRC's bin/ too, where `make build` would have put it, for a build taken from the
# cache: the API's e2e suite reads it there.
if [ -n "$SRC" ]; then
  mkdir -p "${SRC}/bin"
  install -m 0755 "${kept}/conflux" "${SRC}/bin/conflux"
  [ "$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")" = "${SRC}/bin/conflux" ] || install -m 0755 "${kept}/conflux" "$OUT"
else
  install -m 0755 "${kept}/conflux" "$OUT"
fi
echo "conflux-build: ${OUT}, $(head -1 <<<"$version")"
