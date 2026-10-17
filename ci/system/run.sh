#!/usr/bin/env bash
#
# The system suite: the whole stack, sealed, with a real realm credential, real
# sub-realms and real machines exchanging data, and every role driven through
# the console -- accounts made in the console, first sign-ins and all.
#
#   ci/system/run.sh --credential FILE      a realm credential that can delegate
#   GUARDIAN_SYSTEM_CREDENTIAL=… ci/system/run.sh   the same, from the environment (CI)
#
#   --bin DIR         the pinned anchor pair, if not ./bin (CI fetches it there; locally,
#                     `ci/anchor-bins.mjs` into a scratch checkout keeps ./bin as it is)
#   --artifacts DIR   where the report and the redacted logs go (default ./system-report)
#   --keep            leave the stack and machines up afterwards, to look at
#   --evidence        save screenshots of the key pages (sensitive fields masked) to ARTIFACTS/evidence
#   --grep PATTERN    run only the matching tests (their projects' dependencies run too)
#   --sweep           remove whatever earlier runs left on this host, and stop
#
# **Nothing a run starts can reach anything outside this host**
# (compose.system.yml), so the credential's production chain is never presented
# anywhere; and it must be an offline one, with no renewal pair. It is never
# this host's own deployment credential: the run works in a private copy of the
# tree, under names of its own, and leaves the host's stack, images and volumes
# alone.
#
# This host needs Docker and bash. Everything else runs in the runner image
# (runner.Dockerfile), which drives the host's Docker through its socket.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="${ROOT}/ci/system"

CREDENTIAL_FILE=""
BIN="${ROOT}/bin"
ARTIFACTS="${ROOT}/system-report"
KEEP=0
GREP=""
EVIDENCE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --credential) CREDENTIAL_FILE="${2:?--credential wants a file}"; shift 2 ;;
    --bin) BIN="$(cd "${2:?--bin wants a directory}" && pwd)"; shift 2 ;;
    --artifacts) ARTIFACTS="${2:?--artifacts wants a directory}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --evidence) EVIDENCE=1; shift ;;
    --grep) GREP="${2:?--grep wants a pattern}"; shift 2 ;;
    --sweep)
      status=0
      "${HERE}/sweep.sh" || status=$?
      # And the work directories kept runs leave, which hold the credential's
      # copy and the run's secrets. A container may have written into one as
      # another user, so what this user cannot remove is cleared from inside
      # the runner image.
      for dir in "${RUNNER_TEMP:-${TMPDIR:-/tmp}}"/guardian-system.*; do
        [ -d "$dir" ] || continue
        rm -rf "$dir" 2>/dev/null && continue
        image="$(docker image ls -q guardian-system/runner | head -1)"
        [ -z "$image" ] || docker run --rm -v "${dir}:/w" --entrypoint sh "$image" -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1
        rm -rf "$dir" 2>/dev/null || { echo "run.sh: could not remove ${dir}" >&2; status=1; }
      done
      exit "$status" ;;
    -h | --help) sed -n '3,25p' "$0"; exit 0 ;;
    *) echo "run.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

if [ -n "$CREDENTIAL_FILE" ]; then
  [ -r "$CREDENTIAL_FILE" ] || { echo "run.sh: cannot read ${CREDENTIAL_FILE}" >&2; exit 2; }
elif [ -z "${GUARDIAN_SYSTEM_CREDENTIAL:-}" ]; then
  echo "run.sh: no realm credential: --credential FILE, or GUARDIAN_SYSTEM_CREDENTIAL" >&2
  exit 2
fi
for binary in anchord-linux-amd64 anchorctl-linux-amd64; do
  [ -f "${BIN}/${binary}" ] || { echo "run.sh: ${BIN}/${binary} is missing -- the pinned pair (ci/anchor-bins.mjs)" >&2; exit 2; }
done

# The runner follows the Playwright version the app's lockfile resolved, as
# app/e2e/docker.sh does.
PLAYWRIGHT="$(sed -n "/^      '@playwright\/test':/{n;n;s/.*version: //p;q}" "${ROOT}/app/pnpm-lock.yaml")"
[ -n "$PLAYWRIGHT" ] || { echo "run.sh: no @playwright/test in app/pnpm-lock.yaml" >&2; exit 2; }
RUNNER="guardian-system/runner:${PLAYWRIGHT}"
docker build -q -f "${HERE}/runner.Dockerfile" --build-arg "PLAYWRIGHT_VERSION=${PLAYWRIGHT}" -t "$RUNNER" "$HERE" >/dev/null

RUN="guardian-system-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-$(date +%s)}"
WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/guardian-system.XXXXXX")"
chmod 700 "$WORK"
CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}/system"
LOCKDIR="${GUARDIAN_SYSTEM_LOCKDIR:-/tmp/guardian-system-lock}"
mkdir -p "$CACHE" "$LOCKDIR" "$ARTIFACTS" "${WORK}/home"
ARTIFACTS="$(cd "$ARTIFACTS" && pwd)"

# The credential, as a file only this user can read -- never an argument, and
# never the runner's environment, which `docker inspect` would show.
(
  umask 077
  if [ -n "$CREDENTIAL_FILE" ]; then cat "$CREDENTIAL_FILE"; else printf '%s' "$GUARDIAN_SYSTEM_CREDENTIAL"; fi > "${WORK}/credential"
)

# shellcheck disable=SC2329 # run by the EXIT trap
cleanup() {
  [ "$KEEP" -eq 1 ] && { echo "run.sh: kept ${WORK} and the run's containers (${RUN}); ci/system/run.sh --sweep removes them"; return; }
  # Anything a container wrote into the work directory as another user.
  rm -rf "$WORK" 2>/dev/null || docker run --rm -v "${WORK}:/w" --entrypoint sh "$RUNNER" -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1
  rm -rf "$WORK" 2>/dev/null || true
}
trap cleanup EXIT

# Paths are mounted where they are, so compose's bind mounts -- resolved by the
# CLI in the runner, opened by the daemon on the host -- name the same files.
status=0
docker run --rm --init --ipc=host \
  --name "${RUN}-runner" --label "guardian-system.run=${RUN}" \
  --user "$(id -u):$(id -g)" --group-add "$(stat -c %g /var/run/docker.sock)" \
  --volume /var/run/docker.sock:/var/run/docker.sock \
  --volume "${ROOT}:${ROOT}:ro" \
  --volume "${BIN}:${BIN}:ro" \
  --volume "${WORK}:${WORK}" \
  --volume "${CACHE}:${CACHE}" \
  --volume "${LOCKDIR}:${LOCKDIR}" \
  --volume "${ARTIFACTS}:${ARTIFACTS}" \
  --env "HOME=${WORK}/home" \
  --env "RUN=${RUN}" --env "ROOT=${ROOT}" --env "BIN=${BIN}" --env "WORK=${WORK}" --env "CACHE=${CACHE}" \
  --env "LOCKDIR=${LOCKDIR}" --env "ARTIFACTS=${ARTIFACTS}" --env "KEEP=${KEEP}" --env "GREP=${GREP}" \
  --env "SYSTEM_EVIDENCE=${EVIDENCE:+${ARTIFACTS}/evidence}" \
  --env CI --env NEXT_TELEMETRY_DISABLED=1 \
  "$RUNNER" bash "${HERE}/inside.sh" || status=$?
exit "$status"
