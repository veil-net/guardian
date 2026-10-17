#!/usr/bin/env bash
#
# The system suite, inside the runner (run.sh starts it there). Never run by
# hand: it expects run.sh's mounts and environment -- RUN, ROOT, BIN, WORK,
# CACHE, LOCKDIR, ARTIFACTS, KEEP, GREP -- and the credential at $WORK/credential.
#
#   1. One run per host: a lock, then whatever an earlier run left is swept.
#   2. The run's own tree: a copy of the checkout's files, the pinned anchor
#      pair, the credential, and ci/system/system.env as its settings.
#   3. conflux from its public release, checked against conflux.lock.json, in
#      the machine image.
#   4. The stack, by setup.sh -- the deployment path, sealed by
#      compose.system.yml -- with its first admin.
#   5. The runner leaves the default bridge for the stack's `outside` network,
#      so it too has no way off the host, and the specs run.
#   6. Always: logs collected and redacted, then everything torn down.
set -euo pipefail

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'system: %s\n' "$*" >&2; exit 1; }

TREE="${WORK}/tree"
STATE="${WORK}/state.json"
NETWORK="${RUN}-outside"
SELF="${RUN}-runner"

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
  # The junit report too: it carries what each test printed.
  python3 "${ROOT}/ci/system/redact.py" "${TREE}/secrets" "$STATE" "${ARTIFACTS}"/logs/*.log "${ARTIFACTS}/junit.xml"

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
mkdir -p "${TREE}/bin" "${TREE}/secrets"
cp "${BIN}/anchord-linux-amd64" "${BIN}/anchorctl-linux-amd64" "${TREE}/bin/"
chmod 755 "${TREE}"/bin/*
(umask 077 && cp "${WORK}/credential" "${TREE}/secrets/guardian_credential")
sed "s/@RUN@/${RUN}/g" "${ROOT}/ci/system/system.env" >"${TREE}/.env.example"

say "conflux, from its release"
LOCK="${ROOT}/ci/system/conflux.lock.json"
read -r REPO RELEASE ASSET SHA SUMS < <(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["repository"], d["release"], d["asset"], d["sha256"], d["sha256sums"])' "$LOCK")
CONFLUX="${CACHE}/conflux/${SHA}"
if ! echo "${SHA}  ${CONFLUX}" | sha256sum -c --status 2>/dev/null; then
  mkdir -p "${CACHE}/conflux"
  base="https://github.com/${REPO}/releases/download/${RELEASE}"
  curl -fsSL --retry 3 -o "${CACHE}/conflux/SHA256SUMS.new" "${base}/SHA256SUMS"
  echo "${SUMS}  ${CACHE}/conflux/SHA256SUMS.new" | sha256sum -c --status \
    || die "${REPO} ${RELEASE}'s SHA256SUMS is not the one conflux.lock.json names: the release was rebuilt. Check it and bump the lock"
  grep -q "^${SHA}  ${ASSET}\$" "${CACHE}/conflux/SHA256SUMS.new" \
    || die "SHA256SUMS does not list ${ASSET} at the digest conflux.lock.json names"
  curl -fsSL --retry 3 -o "${CONFLUX}.new" "${base}/${ASSET}"
  echo "${SHA}  ${CONFLUX}.new" | sha256sum -c --status || die "${ASSET} does not match its digest"
  mv "${CONFLUX}.new" "$CONFLUX"
fi
mkdir -p "${WORK}/machine"
cp "${ROOT}"/ci/system/machine/* "${WORK}/machine/"
install -m 0755 "$CONFLUX" "${WORK}/machine/conflux"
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
    } >&2 2>&1 || true
    die "systemd in a machine came up '${state}'"
    ;;
esac
docker exec "$probe" conflux version
docker rm -f "$probe" >/dev/null

say "The app's dependencies, while there is still a way out"
export COREPACK_HOME="${CACHE}/corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
(cd "${TREE}/app" && pnpm install --frozen-lockfile --store-dir "${CACHE}/pnpm-store" >/dev/null)

say "The stack"
(cd "$TREE" && ./setup.sh --first-admin sysadmin)

say "Sealing the runner in with the stack"
docker network connect "$NETWORK" "$SELF"
docker network disconnect bridge "$SELF"

say "The suite"
(umask 077 && echo '{}' >"$STATE")
[ -z "${SYSTEM_EVIDENCE:-}" ] || mkdir -p "$SYSTEM_EVIDENCE"
export SYSTEM_RUN="$RUN" SYSTEM_TREE="$TREE" SYSTEM_STATE="$STATE" SYSTEM_NETWORK="$NETWORK" \
  SYSTEM_MACHINE_IMAGE="${RUN}/machine:run" SYSTEM_ARTIFACTS="$ARTIFACTS"
cd "${TREE}/app"
args=(-c playwright.system.config.ts)
[ -z "${GREP}" ] || args+=(--grep "$GREP")
pnpm exec playwright test "${args[@]}"
