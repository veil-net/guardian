#!/usr/bin/env bash
#
# The fixture suite inside Playwright's own image -- the one place its screenshot
# baselines are recorded, so they match on every machine and in CI. A screenshot
# depends on the fonts and libraries of whatever renders it; the image pins both.
#
#   e2e/docker.sh                          run it, as CI does
#   e2e/docker.sh --update-snapshots=all   re-record after an intended change
#   e2e/docker.sh --project=desktop …      any other Playwright arguments
#
# Runs as the calling user, so nothing it writes into the checkout is owned by
# root -- on a self-hosted runner that would break the next checkout. Its own
# node_modules, the pnpm store and corepack's cache are kept outside the
# checkout, between runs: the host's node_modules is never touched, so switching
# between this and a local `pnpm test:e2e` reinstalls nothing. One run at a time
# per cache directory.
set -euo pipefail

APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The image carries the browsers one Playwright version drives, so it follows the
# version the lockfile resolved rather than being pinned twice.
VERSION="$(sed -n "/^      '@playwright\/test':/{n;n;s/.*version: //p;q}" "${APP}/pnpm-lock.yaml")"
[ -n "$VERSION" ] || { echo "no @playwright/test in pnpm-lock.yaml" >&2; exit 1; }
IMAGE="mcr.microsoft.com/playwright:v${VERSION}-noble"

CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}"
mkdir -p "${CACHE}/pnpm-store" "${CACHE}/corepack" "${CACHE}/node_modules"
# Made here, as this user: docker would create a missing mount point as root.
mkdir -p "${APP}/node_modules"

exec docker run --rm --init --ipc=host \
  --user "$(id -u):$(id -g)" \
  --env HOME=/tmp/home \
  --env CI \
  --env COREPACK_HOME=/corepack \
  --env COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
  --env NEXT_TELEMETRY_DISABLED=1 \
  --volume "${APP}:/app" \
  --volume "${CACHE}/node_modules:/app/node_modules" \
  --volume "${CACHE}/pnpm-store:/pnpm-store" \
  --volume "${CACHE}/corepack:/corepack" \
  --workdir /app \
  "$IMAGE" \
  bash -c '
    set -euo pipefail
    # A pnpm on PATH, for the webServer command in playwright.config.ts too.
    mkdir -p "$HOME/bin" && corepack enable --install-directory "$HOME/bin" pnpm
    export PATH="$HOME/bin:$PATH"
    pnpm install --frozen-lockfile --store-dir /pnpm-store
    pnpm exec playwright test "$@"
  ' _ "$@"
