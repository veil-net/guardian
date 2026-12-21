#!/usr/bin/env bash
#
# The system suite, inside the runner (run.sh starts it there). Never run by
# hand: it expects run.sh's mounts and environment -- RUN, ROOT, WORK, CACHE,
# LOCKDIR, ARTIFACTS, KEEP, GREP -- the credential at $WORK/credential, and the
# conflux to run at $WORK/conflux.
#
#   1. One run per host: a lock, then whatever an earlier run left is swept.
#   2. The run's own tree: a copy of the checkout's files, the credential, and
#      ci/system/system.env as its settings.
#   3. The conflux given, in the machine image.
#   4. The stack, by setup.sh -- the deployment path, sealed by
#      compose.system.yml -- with its first admin, its API image built from
#      the same conflux (setup.sh --conflux).
#   5. The runner leaves the default bridge for the stack's `outside` network,
#      so it too has no way off the host, and the specs run: without --grep,
#      every test the suite lists, none skipped.
#   6. Always: logs collected, and they and the report redacted, then everything
#      torn down.
set -euo pipefail

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'system: %s\n' "$*" >&2; exit 1; }

TREE="${WORK}/tree"
STATE="${WORK}/state.json"
NETWORK="${RUN}-outside"
SELF="${RUN}-runner"

rm -f "${ARTIFACTS}/.redacted"
say "Waiting for this host's lock"
exec 9>"${LOCKDIR}/lock"
flock -w 5400 9 || die "another system run has held the lock for 90 minutes"
"${ROOT}/ci/system/sweep.sh" --except "$RUN"

finish() {
  status=$?
  set +e
  say "Collecting logs"
  mkdir -p "${ARTIFACTS}/logs"
  if [ -f "${TREE}/.env" ]; then
    (cd "$TREE" && docker compose logs --no-color --timestamps) >"${ARTIFACTS}/logs/stack.log" 2>&1
  fi
  for id in $(docker ps -aq --filter "label=guardian-system.run=${RUN}" --filter "label=guardian-system.machine"); do
    name="$(docker inspect --format '{{index .Config.Labels "guardian-system.machine"}}' "$id")"
    {
      docker logs --timestamps "$id" 2>&1
      echo "--- journalctl -u conflux"
      docker exec "$id" journalctl -u conflux --no-pager 2>&1
    } >"${ARTIFACTS}/logs/machine-${name}.log"
  done
  # And everything Playwright wrote beside them, which goes into the same upload:
  # the junit and HTML reports and test-results/, which carry what each test
  # printed and how each failure read. If redaction fails for any reason, remove
  # the unredacted outputs rather than uploading raw secrets/logs.
  if ! python3 "${ROOT}/ci/system/redact.py" "${TREE}/secrets" "$STATE" "${ARTIFACTS}"/logs/*.log \
    "${ARTIFACTS}/junit.xml" "${ARTIFACTS}/report" "${ARTIFACTS}/test-results"; then
    say "ERROR: redaction failed; removing unredacted artifacts"
    rm -rf "${ARTIFACTS}/logs" "${ARTIFACTS}/junit.xml" "${ARTIFACTS}/report" "${ARTIFACTS}/test-results" "${ARTIFACTS}/.redacted"
    status=1
  else
    : > "${ARTIFACTS}/.redacted"
  fi

  # Out of the stack's network first: compose cannot remove a network a
  # container is still on.
  docker network disconnect -f "$NETWORK" "$SELF" >/dev/null 2>&1
  if [ "${KEEP}" = 1 ]; then
    say "Kept: ${RUN}. ci/system/run.sh --sweep removes it"
  else
    say "Tearing down ${RUN}"
    "${ROOT}/ci/system/sweep.sh" --only "$RUN"
  fi
  exit "$status"
}
trap finish EXIT

say "Preflight"
[ "$(docker info --format '{{.CgroupVersion}}')" = 2 ] \
  || die "the machines run systemd, which needs cgroup v2 on this host"
docker info --format '{{.ServerVersion}}' | awk -F. '$1 < 25 { exit 1 }' \
  || die "docker 25 or later, please"
python3 - "${WORK}/credential" <<'PY' || die "the credential was refused -- see above"
import base64, json, sys
raw = open(sys.argv[1]).read().strip()
doc = json.loads(raw if raw.startswith("{") else base64.b64decode("".join(raw.split())))
if doc.get("formatVersion") != 1 or doc.get("kind") != "realm":
    sys.exit("system: the credential is not a realm credential")
# Offline only: a renewal pair would send its bearer to the issuer, and this run
# reaches nothing outside the host -- a renewal that failed every run would be
# noise at best.
if doc.get("renewalUrl") or doc.get("renewalToken"):
    sys.exit("system: the credential carries a renewal pair; the suite takes an offline one")
print(f"credential   delegated until {doc['notAfter']}")
PY

say "The run's tree: ${TREE}"
mkdir -p "$TREE"
git config --global --add safe.directory "$ROOT"
# Tracked and untracked-but-not-ignored files, so a local run tests what is in
# the working tree; never secrets/ or bin/ (gitignored anyway), nor a realm
# credential kept beside the checkout.
git -C "$ROOT" ls-files -co --exclude-standard -z |
  grep -zv -e '^secrets/' -e '^bin/' -e '^guardian\.credentials$' |
  tar --null -C "$ROOT" -T - -cf - | tar -C "$TREE" -xf -
mkdir -p "${TREE}/secrets"
(umask 077 && cp "${WORK}/credential" "${TREE}/secrets/guardian_credential")
sed "s/@RUN@/${RUN}/g" "${ROOT}/ci/system/system.env" >"${TREE}/.env.example"

say "conflux: $("${WORK}/conflux" version 2>&1 | head -1)"
mkdir -p "${WORK}/machine"
cp "${ROOT}"/ci/system/machine/* "${WORK}/machine/"
install -m 0755 "${WORK}/conflux" "${WORK}/machine/conflux"
docker build -q -f "${ROOT}/ci/system/machine.Dockerfile" -t "${RUN}/machine:run" "${WORK}/machine" >/dev/null

say "Can this host run the machines?"
probe="${RUN}-probe"
docker run -d --name "$probe" --label "guardian-system.run=${RUN}" \
  --cap-add NET_ADMIN --device /dev/net/tun --tmpfs /run:exec --tmpfs /run/lock \
  --volume /sys/fs/cgroup:/sys/fs/cgroup:rw --cgroupns host --network none \
  "${RUN}/machine:run" >/dev/null || die "a machine would not start: it needs /dev/net/tun, NET_ADMIN and a writable cgroup2 mount"
# Asked until systemd answers, as the suite asks its machines: until it has
# made its bus there is nobody to ask, and `--wait` fails at once rather than
# waiting -- which a busy runner, slower to boot the machine, hits every time.
state=""
for _ in $(seq 60); do
  state="$(timeout 60 docker exec "$probe" systemctl is-system-running --wait 2>"${WORK}/probe.err" || true)"
  [ -z "$state" ] || break
  sleep 1
done
case "$state" in
  running | degraded) ;;
  *)
    # Why, before the probe is torn down: whether the machine was still up,
    # what the exec said, and what its systemd logged. Nothing in it is secret;
    # the probe has no network and holds no credential.
    {
      docker inspect -f 'machine: {{.State.Status}}, exit {{.State.ExitCode}} {{.State.Error}}' "$probe"
      sed 's/^/exec: /' "${WORK}/probe.err"
      docker logs --tail 40 "$probe"
    } >&2 || true
    die "systemd in a machine came up '${state}'"
    ;;
esac
docker exec "$probe" conflux version
docker rm -f "$probe" >/dev/null

say "The app's dependencies, while there is still a way out"
export COREPACK_HOME="${CACHE}/corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
(cd "${TREE}/app" && pnpm install --frozen-lockfile --store-dir "${CACHE}/pnpm-store" >/dev/null)

say "The stack"
(cd "$TREE" && ./setup.sh --first-admin sysadmin --conflux "${WORK}/conflux")

say "Sealing the runner in with the stack"
docker network connect "$NETWORK" "$SELF"
docker network disconnect bridge "$SELF"

say "The suite"
(umask 077 && echo '{}' >"$STATE")
[ -z "${SYSTEM_EVIDENCE:-}" ] || mkdir -p "$SYSTEM_EVIDENCE"
export SYSTEM_RUN="$RUN" SYSTEM_TREE="$TREE" SYSTEM_STATE="$STATE" SYSTEM_NETWORK="$NETWORK" \
  SYSTEM_MACHINE_IMAGE="${RUN}/machine:run" SYSTEM_ARTIFACTS="$ARTIFACTS" SYSTEM_CONFLUX="${WORK}/conflux"
# No snapshot of a failing test's page for the report's "copy prompt": the
# pages carry manifests, identity seeds and temporary passwords.
export PLAYWRIGHT_NO_COPY_PROMPT=1
cd "${TREE}/app"
args=(-c playwright.system.config.ts)
[ -z "${GREP}" ] || args+=(--grep "$GREP")
pnpm exec playwright test "${args[@]}"

# A whole run ran every test the suite holds, and skipped none: Playwright
# passes a run whose tests were skipped -- a test.skip(), or a project that never
# ran -- so its count is held here to the suite's own (`--list`). A --grep run
# runs what it matched, and is held to nothing more than passing. The listing
# reports to the terminal alone: the config's reporters would write over the
# run's report.
if [ -z "${GREP}" ]; then
  listed="$(pnpm exec playwright test -c playwright.system.config.ts --list --reporter=list | sed -n 's/^Total: \([0-9]*\) tests\{0,1\} in .*/\1/p')"
  [ -n "$listed" ] || die "playwright test --list counted no tests"
  python3 - "${ARTIFACTS}/junit.xml" "$listed" <<'PY' || die "the run did not run the whole suite -- see above"
import sys, xml.etree.ElementTree as ET
suites = ET.parse(sys.argv[1]).getroot()
ran, skipped, listed = int(suites.get("tests")), int(suites.get("skipped")), int(sys.argv[2])
if skipped or ran != listed:
    sys.exit(f"system: {ran} tests ran of the {listed} the suite holds, {skipped} of them skipped")
print(f"{ran} tests ran of the {listed} the suite holds, none skipped")
PY
fi
