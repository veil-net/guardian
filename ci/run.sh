#!/usr/bin/env bash
#
# Runs a command for one package -- api/ or app/ -- inside a container, the way
# CI does: as the calling user, with pnpm on PATH, after a frozen install.
#
#   ci/run.sh <image> <package> <command...>
#   ci/run.sh node:24-bookworm-slim api pnpm exec jest
#
# The whole checkout is mounted at /repo, so a package still reaches ../bin.
# Nothing it writes into the checkout is owned by root -- on a self-hosted runner
# that would break the next checkout. The package's node_modules, the pnpm store
# and corepack's cache live outside the checkout, under GUARDIAN_CI_CACHE: the
# host's own node_modules is never touched, so running this beside a local
# `pnpm install` reinstalls nothing on either side. One run at a time per cache.
set -euo pipefail

if [ $# -lt 3 ]; then
  sed -n '3,7p' "$0" >&2
  exit 2
fi
IMAGE="$1"
PKG="$2"
shift 2

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "${REPO}/${PKG}/package.json" ] || { echo "ci/run.sh: no package ${PKG}/ in ${REPO}" >&2; exit 2; }

CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}"
mkdir -p "${CACHE}/pnpm-store" "${CACHE}/corepack" "${CACHE}/node_modules/${PKG}"
# Made here, as this user: docker would create a missing mount point as root.
mkdir -p "${REPO}/${PKG}/node_modules"

exec docker run --rm --init --ipc=host \
  --user "$(id -u):$(id -g)" \
  --env HOME=/tmp/home \
  --env CI \
  --env NEXT_TELEMETRY_DISABLED=1 \
  --env COREPACK_HOME=/corepack \
  --env COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
  --volume "${REPO}:/repo" \
  --volume "${CACHE}/node_modules/${PKG}:/repo/${PKG}/node_modules" \
  --volume "${CACHE}/pnpm-store:/pnpm-store" \
  --volume "${CACHE}/corepack:/corepack" \
  --workdir "/repo/${PKG}" \
  "$IMAGE" \
  bash -c '
    set -euo pipefail
    # pnpm on PATH, at the version package.json pins -- for anything the command
    # itself starts, such as the webServer in playwright.config.ts.
    mkdir -p "$HOME/bin" && corepack enable --install-directory "$HOME/bin" pnpm
    export PATH="$HOME/bin:$PATH"
    pnpm install --frozen-lockfile --store-dir /pnpm-store
    exec "$@"
  ' _ "$@"
