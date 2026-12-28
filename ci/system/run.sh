#!/usr/bin/env bash
#
# The system suite: the whole stack, sealed, with a real realm credential, real
# sub-realms and real machines exchanging data, and every role driven through
# the console -- accounts made in the console, first sign-ins and all.
#
#   ci/system/run.sh --conflux FILE
#
#   --conflux FILE    the conflux the stack and its machines run: a linux/amd64 build
#                     whose anchord is pinned to the credential's genesis. CI builds it
#                     around the selected channel's pair (`ci.yml` selects `latest` by default;
#                     `ci/anchor-pair.sh` defaults to `dev-latest`, pass `--channel latest` for
#                     production) from veil-net/anchor-public-releases (ci/conflux-build.sh)
#   --credential FILE the realm credential, one that can delegate (default
#                     $GUARDIAN_TEST_CREDENTIAL if set, else ci/tree/guardian.credentials)
#   --artifacts DIR   where the report and the logs go, both redacted (default ./system-report)
#   --keep            leave the stack and machines up afterwards, to look at
#   --evidence        save screenshots of the key pages (sensitive fields masked) to ARTIFACTS/evidence
#   --grep PATTERN    run only the matching tests (their projects' dependencies run too)
#   --sweep           remove whatever earlier runs left on this host, and stop
#
# **Nothing a run starts can reach anything outside this host**
# (compose.system.yml), so the credential's chain is never presented anywhere;
# and it must be an offline one, with no renewal pair. It is never this host's
# own deployment credential: the run works in a private copy of the tree, under
# names of its own, and leaves the host's stack, images and volumes alone.
#
# This host needs Docker and bash. Everything else runs in the runner image
# (runner.Dockerfile), which drives the host's Docker through its socket.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="${ROOT}/ci/system"

CREDENTIAL_FILE="${GUARDIAN_TEST_CREDENTIAL:-${ROOT}/ci/tree/guardian.credentials}"
CONFLUX=""
ARTIFACTS="${ROOT}/system-report"
KEEP=0
GREP=""
EVIDENCE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --credential) CREDENTIAL_FILE="${2:?--credential wants a file}"; shift 2 ;;
    --conflux) CONFLUX="${2:?--conflux wants a conflux build}"; shift 2 ;;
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
    -h | --help) sed -n '3,27p' "$0"; exit 0 ;;
    *) echo "run.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

[ -r "$CREDENTIAL_FILE" ] || { echo "run.sh: cannot read ${CREDENTIAL_FILE}" >&2; exit 2; }
[ -n "$CONFLUX" ] || { echo "run.sh: no conflux: --conflux FILE, a linux/amd64 build pinned to the credential's genesis (ci/conflux-build.sh)" >&2; exit 2; }
[ -f "$CONFLUX" ] || { echo "run.sh: ${CONFLUX}: no such file" >&2; exit 2; }
CONFLUX="$(cd "$(dirname -- "$CONFLUX")" && pwd)/$(basename -- "$CONFLUX")"

# The runner is built on the Playwright image app/e2e/docker.sh runs the
# console's suite in, the version the app's lockfile resolved, and gets the
# corepack ci/run.sh names.
PLAYWRIGHT="$("${ROOT}/app/e2e/docker.sh" --image)"
COREPACK="$(sed -n 's/^COREPACK=//p' "${ROOT}/ci/run.sh")"
[ -n "$COREPACK" ] || { echo "run.sh: ci/run.sh names no COREPACK" >&2; exit 2; }
RUNNER="guardian-system/runner:${PLAYWRIGHT##*:v}"
docker build -q -f "${HERE}/runner.Dockerfile" --build-arg "PLAYWRIGHT_IMAGE=${PLAYWRIGHT}" --build-arg "COREPACK=${COREPACK}" \
  -t "$RUNNER" "$HERE" >/dev/null

RUN="guardian-system-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-$(date +%s)}"
WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/guardian-system.XXXXXX")"
chmod 700 "$WORK"
CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}/system"
LOCKDIR="${GUARDIAN_SYSTEM_LOCKDIR:-/tmp/guardian-system-lock}"
mkdir -p "$CACHE" "$LOCKDIR" "$ARTIFACTS" "${WORK}/home"
ARTIFACTS="$(cd "$ARTIFACTS" && pwd)"

# The credential and conflux, copied into the run's own directory: the
# credential as a file only this user can read -- never an argument, and never
# the runner's environment, which `docker inspect` would show.
(umask 077 && cat "$CREDENTIAL_FILE" >"${WORK}/credential")
install -m 0755 "$CONFLUX" "${WORK}/conflux"

# shellcheck disable=SC2329 # run by the EXIT trap
cleanup() {
  # Fail-closed artifact guard: if the runner container was killed (OOM,
  # SIGKILL, daemon crash) before redact.py completed and wrote `.redacted`,
  # strip all raw logs and Playwright outputs so nothing unredacted is left
  # behind for CI upload.
  if [ -f "${ARTIFACTS}/.redacted" ]; then
    rm -f "${ARTIFACTS}/.redacted"
  else
    rm -rf "${ARTIFACTS}/logs" "${ARTIFACTS}/junit.xml" "${ARTIFACTS}/report" "${ARTIFACTS}/test-results"
  fi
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
  --volume "${WORK}:${WORK}" \
  --volume "${CACHE}:${CACHE}" \
  --volume "${LOCKDIR}:${LOCKDIR}" \
  --volume "${ARTIFACTS}:${ARTIFACTS}" \
  --env "HOME=${WORK}/home" \
  --env "RUN=${RUN}" --env "ROOT=${ROOT}" --env "WORK=${WORK}" --env "CACHE=${CACHE}" \
  --env "LOCKDIR=${LOCKDIR}" --env "ARTIFACTS=${ARTIFACTS}" --env "KEEP=${KEEP}" --env "GREP=${GREP}" \
  --env "SYSTEM_EVIDENCE=${EVIDENCE:+${ARTIFACTS}/evidence}" \
  --env CI --env NEXT_TELEMETRY_DISABLED=1 \
  "$RUNNER" bash "${HERE}/inside.sh" || status=$?
exit "$status"
