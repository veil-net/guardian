#!/usr/bin/env bash
#
# Runs a command for one package -- api/, mcp/, or app/ -- inside a container, the way
# CI does: as the calling user, with pnpm on PATH, after a frozen install.
#
#   ci/run.sh <image> <package> <command...>
#   ci/run.sh node:26-trixie-slim api pnpm test
#
# The whole checkout is mounted at /repo, so a package still reaches ../bin.
# Nothing it writes into the checkout is owned by root -- on a self-hosted runner
# that would break the next checkout. The package's node_modules, the pnpm store
# and corepack's cache live outside the checkout, under GUARDIAN_CI_CACHE: the
# host's own node_modules is never touched, so running this beside a local
# `pnpm install` reinstalls nothing on either side.
#
# node_modules is kept per lockfile, so two jobs -- or two pull requests on
# different lockfiles -- never rewrite one tree under each other, and each tree
# is installed by one run at a time (a lock beside it). A tree no run has used
# for two weeks is removed.
set -euo pipefail

if [ $# -lt 3 ]; then
  sed -n '3,7p' "$0" >&2
  exit 2
fi
IMAGE="$1"
PKG="$2"
shift 2

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The corepack an image without one gets from npm (Node 25 and later ship none),
# here and in the system suite's runner, whose image ci/system/run.sh builds
# with this line's value.
COREPACK=corepack@0.37.0
[ -f "${REPO}/${PKG}/package.json" ] || { echo "ci/run.sh: no package ${PKG}/ in ${REPO}" >&2; exit 2; }

CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}"
TREE="${PKG}-$(sha256sum "${REPO}/${PKG}/pnpm-lock.yaml" | cut -c1-16)"
mkdir -p "${CACHE}/pnpm-store" "${CACHE}/corepack" "${CACHE}/node_modules/${TREE}" "${CACHE}/locks"
touch "${CACHE}/node_modules/${TREE}"
find "${CACHE}/node_modules" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} + 2>/dev/null || true
# Made here, as this user: docker would create a missing mount point as root.
mkdir -p "${REPO}/${PKG}/node_modules"

extra_args=()
if [ -n "${GUARDIAN_TEST_CREDENTIAL:-}" ]; then
  [ -f "$GUARDIAN_TEST_CREDENTIAL" ] && [ -r "$GUARDIAN_TEST_CREDENTIAL" ] \
    || { echo "ci/run.sh: cannot read GUARDIAN_TEST_CREDENTIAL=${GUARDIAN_TEST_CREDENTIAL}" >&2; exit 2; }
  cred_abs="$(cd "$(dirname -- "$GUARDIAN_TEST_CREDENTIAL")" && pwd)/$(basename -- "$GUARDIAN_TEST_CREDENTIAL")"
  extra_args+=(
    --volume "${cred_abs}:/run/guardian-test-credential:ro"
    --env GUARDIAN_TEST_CREDENTIAL=/run/guardian-test-credential
  )
fi

exec docker run --rm --init --ipc=host \
  --user "$(id -u):$(id -g)" \
  --env HOME=/tmp/home \
  --env CI \
  --env NEXT_TELEMETRY_DISABLED=1 \
  --env COREPACK_HOME=/corepack \
  --env COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
  --volume "${REPO}:/repo" \
  --volume "${CACHE}/node_modules/${TREE}:/repo/${PKG}/node_modules" \
  --volume "${CACHE}/locks:/locks" \
  --env "TREE=${TREE}" \
  --env "COREPACK=${COREPACK}" \
  --volume "${CACHE}/pnpm-store:/pnpm-store" \
  --volume "${CACHE}/corepack:/corepack" \
  "${extra_args[@]}" \
  --workdir "/repo/${PKG}" \
  "$IMAGE" \
  bash -c '
    set -euo pipefail
    # pnpm on PATH, at the version package.json pins -- for anything the command
    # itself starts, such as the webServer in playwright.config.ts. Node 25 and
    # later ship without corepack (Playwright'"'"'s image is on 26), so an image
    # that lacks it caches COREPACK once under /corepack/cli-<version>.
    mkdir -p "$HOME/bin" && export PATH="$HOME/bin:$PATH"
    if ! command -v corepack >/dev/null; then
      CP_PREFIX="/corepack/cli-${COREPACK}"
      if [ ! -x "${CP_PREFIX}/bin/corepack" ]; then
        flock "/locks/corepack-${COREPACK}" bash -c '"'"'
          set -euo pipefail
          [ -x "$1/bin/corepack" ] && exit 0
          tmp="${1}.new.$$"
          rm -rf "$tmp"
          npm install --global --prefix "$tmp" --no-fund --no-audit --loglevel=error "$2"
          mv -T "$tmp" "$1" 2>/dev/null || rm -rf "$tmp"
        '"'"' _ "$CP_PREFIX" "$COREPACK"
      fi
      export PATH="${CP_PREFIX}/bin:$PATH"
    fi
    corepack enable --install-directory "$HOME/bin" pnpm
    flock "/locks/corepack-pnpm" pnpm --version >/dev/null
    flock "/locks/${TREE}" pnpm install --frozen-lockfile --store-dir /pnpm-store
    exec "$@"
  ' _ "$@"
