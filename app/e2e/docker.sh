#!/usr/bin/env bash
#
# The browser tests inside Playwright's own image -- the one place their
# screenshot baselines are recorded, so they match on every machine and in CI. A
# screenshot depends on the fonts and libraries of whatever renders it; the image
# pins both.
#
#   e2e/docker.sh                          run them, as CI does
#   e2e/docker.sh --update-snapshots=changed   re-record what an intended change moved
#   e2e/docker.sh --project=desktop …      any other Playwright arguments
#   e2e/docker.sh --image                  print the image, and run nothing (the
#                                          system suite's runner is built on it)
#
# ci/run.sh does the rest: runs as you, keeps its own node_modules out of the
# checkout, and never touches your local install.
set -euo pipefail

APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The image carries the browsers one Playwright version drives, so it follows the
# version the lockfile resolved rather than being pinned twice.
VERSION="$(sed -n "/^      '@playwright\/test':/{n;n;s/.*version: //p;q}" "${APP}/pnpm-lock.yaml")"
[ -n "$VERSION" ] || { echo "no @playwright/test in pnpm-lock.yaml" >&2; exit 1; }
IMAGE="mcr.microsoft.com/playwright:v${VERSION}-noble"
[ "${1:-}" != --image ] || { echo "$IMAGE"; exit 0; }

exec "${APP}/../ci/run.sh" "$IMAGE" app pnpm exec playwright test "$@"
