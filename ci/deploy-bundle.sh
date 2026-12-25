#!/usr/bin/env bash
#
# Verifies the standalone deploy bundle image (deploy/Dockerfile) and standalone
# docker-compose.yml GHCR defaults by default; with --checks runs the static
# GHCR publish workflow policy checks and brand-icon parity check between the
# Next.js console and Keycloak's /auth theme instead:
#
#   ci/deploy-bundle.sh [--checks | --all]
#
# Runs its Python checks inside the pinned python:3.13-slim container so the
# self-hosted CI runner requires Docker alone.
set -euo pipefail

RUN_BUNDLE=1
RUN_CHECKS=0
case "${1:-}" in
  "") ;;
  --checks) RUN_BUNDLE=0; RUN_CHECKS=1 ;;
  --all)    RUN_BUNDLE=1; RUN_CHECKS=1 ;;
  *)
    echo "usage: ci/deploy-bundle.sh [--checks | --all]" >&2
    exit 1 ;;
esac
if [ "$#" -gt 1 ]; then
  echo "usage: ci/deploy-bundle.sh [--checks | --all]" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f}"
WORK="$(mktemp -d)"
TAG="guardian-ci/deploy-bundle-test:$$"
CID=""
cleanup() {
  [ -z "$CID" ] || docker rm -f "$CID" >/dev/null 2>&1 || true
  docker image rm -f "$TAG" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

failed=0
ok()   { echo "ok    $*"; }
fail() { echo "FAIL  $*" >&2; failed=1; }

run_py() {
  docker run --rm -i -v "${ROOT}:/repo:ro" -v "${WORK}:/work:ro" "$PY_IMAGE" python3 - "$@"
}

# 1. Publish workflow structural policy (comments stripped):
#    workflow_dispatch only, refs/heads/main guard, channel allowlist,
#    linux/amd64, --provenance=false, --prefer-index=false, OCI labels,
#    all 8 stack services + deploy (never node-fips), fan-in tag job, and
#    pinned actions/attest-build-provenance with exact permissions.
if [ "$RUN_CHECKS" -eq 1 ]; then
WF="${ROOT}/.github/workflows/publish.yml"
if [ ! -f "$WF" ]; then
  fail ".github/workflows/publish.yml does not exist"
else
  if run_py <<'PY'
import re, sys

raw = open("/repo/.github/workflows/publish.yml", encoding="utf-8").read()
# Strip full-line comments so header prose cannot satisfy structural checks.
lines = [l for l in raw.splitlines() if not re.match(r"^\s*#", l)]
text = "\n".join(lines)
errors = []

m_on = re.search(r"(?ms)^on:\s*\n(.*?)(?=^\S|\Z)", text)
if not m_on:
    errors.append("missing top-level on: block")
else:
    triggers = re.findall(r"(?m)^  ([A-Za-z0-9_]+):", m_on.group(1))
    if triggers != ["workflow_dispatch"]:
        errors.append(f"trigger must be workflow_dispatch only, got: {triggers}")

if "if: github.ref != 'refs/heads/main'" not in text:
    errors.append("missing refs/heads/main guard")
if not re.search(r"(?ms)options:\s*(?:\[\s*latest\s*,\s*dev-latest\s*\]|\n\s*-\s*latest\s*\n\s*-\s*dev-latest\b)", text) or "latest|dev-latest)" not in text:
    errors.append("missing latest|dev-latest channel allowlist")
if "ghcr.io/veil-net/guardian/" not in text:
    errors.append("missing ghcr.io/veil-net/guardian/ registry prefix")
if "--platform linux/amd64" not in text:
    errors.append("missing --platform linux/amd64 constraint")
if "--provenance=false" not in text or "--sbom=false" not in text:
    errors.append("missing --provenance=false --sbom=false to guarantee digest parity")
if "--prefer-index=false" not in text:
    errors.append("missing --prefer-index=false on imagetools create")
if "%Y%m%d-%H%M%S" not in text:
    errors.append("production releases must publish anchor-style YYYYMMDD-HHMMSS dated tags")
if re.search(r"(?m)^\s{6}tag:", m_on.group(1) if m_on else ""):
    errors.append("publish.yml must not expose a manual version tag input (follows anchor's dated-tag convention)")
for label in ("org.opencontainers.image.source=", "org.opencontainers.image.revision=", "org.opencontainers.image.version="):
    if label not in text:
        errors.append(f"missing OCI label {label}")
if "actions/attest-build-provenance@" not in text:
    errors.append("missing pinned actions/attest-build-provenance step")
if "--secret \"id=github_token,env=GITHUB_TOKEN\"" not in text:
    errors.append("publish.yml api build must pass github_token via BuildKit secret mount")
if "wait_for_manifest" not in text:
    errors.append("publish.yml must wait for GHCR manifest propagation before verifying")

m_matrix = re.search(r"(?m)^\s*service:\s*\[([^\]]+)\]", text)
want_svcs = ["api", "app", "mcp", "caddy", "keycloak", "postgres", "collector", "prometheus", "deploy"]
if not m_matrix:
    errors.append("missing matrix service list")
else:
    got_svcs = [s.strip() for s in m_matrix.group(1).split(",") if s.strip()]
    if sorted(got_svcs) != sorted(want_svcs):
        errors.append(f"matrix services mismatch: got {got_svcs}, want {want_svcs}")
    if "node-fips" in got_svcs:
        errors.append("node-fips must stay opt-in and not be in publish matrix")

if not re.search(r"(?ms)^  tag:\n.*?needs:\s*\[prepare,\s*publish\]", text):
    errors.append("missing atomic fan-in tag job depending on [prepare, publish]")
if not re.search(r"(?ms)^  chart:\n.*?needs:\s*\[prepare,\s*tag\]", text):
    errors.append("missing OCI Helm chart publish job depending on [prepare, tag]")
if "oci://ghcr.io/veil-net/guardian/charts" not in text:
    errors.append("missing oci://ghcr.io/veil-net/guardian/charts target in publish.yml")
if "ghcr.io/veil-net/guardian/charts/guardian" not in text:
    errors.append("missing ghcr.io/veil-net/guardian/charts/guardian provenance subject in publish.yml")
if "0.0.0-dev" not in text:
    errors.append("missing 0.0.0-dev Helm chart version for dev-latest channel")
if "alpine/helm:4.3.3@sha256:" not in text:
    errors.append("chart job must use pinned alpine/helm digest")
for perm in ("packages: write", "id-token: write", "attestations: write"):
    if perm not in text:
        errors.append(f"missing required permission: {perm}")

if errors:
    for e in errors:
        print(e, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "publish.yml satisfies manual main-only GHCR, fan-in tagging, digest parity, and provenance policy"
  else
    fail "publish.yml failed structural policy checks"
  fi
fi
fi

# 2. deploy/Dockerfile builds a pure FROM scratch bundle (no # syntax=) with
#    exact deployment assets discovered from the repo (including profiles/*.env).
if [ "$RUN_BUNDLE" -eq 1 ]; then
DF="${ROOT}/deploy/Dockerfile"
if [ ! -f "$DF" ]; then
  fail "deploy/Dockerfile does not exist"
else
  if grep -q '^# syntax=' "$DF"; then
    fail "deploy/Dockerfile must not declare # syntax= (breaks offline cold builds)"
  elif docker build -q -f "$DF" -t "$TAG" "$ROOT" >/dev/null; then
    CID="$(docker create "$TAG" /nonexistent)"
    mkdir -p "$WORK/extracted"
    docker cp "${CID}:/deploy/." "$WORK/extracted/"
    if run_py <<'PY'
import filecmp, glob, os, sys

ext, root = "/work/extracted", "/repo"
expected = {
    "docker-compose.yml",
    ".env.example",
    "keycloak/realms/standalone.json",
    "keycloak/realms/brokered.json",
}
for p in glob.glob(os.path.join(root, "profiles", "*.env")):
    expected.add("profiles/" + os.path.basename(p))

found = set()
for dirpath, _, filenames in os.walk(ext):
    for fn in filenames:
        rel = os.path.relpath(os.path.join(dirpath, fn), ext).replace(os.sep, "/")
        found.add(rel)

missing = sorted(expected - found)
extra = sorted(found - expected)
errors = []
if missing:
    errors.append(f"missing bundle files: {', '.join(missing)}")
if extra:
    errors.append(f"unexpected files in bundle: {', '.join(extra)}")
for rel in sorted(expected & found):
    if not filecmp.cmp(os.path.join(ext, rel), os.path.join(root, rel), shallow=False):
        errors.append(f"bundle file {rel} differs from repository copy")

if errors:
    for e in errors:
        print(e, file=sys.stderr)
    sys.exit(1)
PY
    then
      ok "deploy/Dockerfile builds offline scratch bundle with exact deployment assets"
    else
      fail "deploy bundle contents did not match expected deployment assets"
    fi
  else
    fail "deploy/Dockerfile failed to build"
  fi
fi

# 3. docker-compose.yml defaults all 8 built services to ghcr.io/veil-net/guardian/<svc>:latest,
#    resolves cleanly without repo directories or unset-variable warnings, and
#    honours GUARDIAN_IMAGE_NAMESPACE + GUARDIAN_IMAGE_TAG across all 8 services.
if [ -f "$WORK/extracted/docker-compose.yml" ]; then
  STANDALONE="$WORK/standalone"
  mkdir -p "$STANDALONE"
  cp "$WORK/extracted/docker-compose.yml" "$STANDALONE/"
  env_file="$STANDALONE/.env"
  sed 's/^GUARDIAN_HOST=$/GUARDIAN_HOST=guardian.example.gov/' "$WORK/extracted/.env.example" > "$env_file"
  cat >> "$env_file" <<'EOF'
KC_IMPORT_REALM_FILE=standalone.json
GUARDIAN_APP_URL=https://guardian.example.gov
GUARDIAN_API_URL=https://guardian.example.gov
KEYCLOAK_PUBLIC_URL=https://guardian.example.gov/auth
GUARDIAN_OTLP_ENDPOINT=guardian.example.gov:443
NODE_UID=1000
GUARDIAN_LOGIN_BANNER=on
EOF

  if imgs="$(env -u GUARDIAN_IMAGE_NAMESPACE -u GUARDIAN_IMAGE_TAG docker compose -f "$STANDALONE/docker-compose.yml" --env-file "$env_file" config --images 2>"$WORK/compose.err")"; then
    if grep -q 'variable is not set' "$WORK/compose.err"; then
      fail "standalone docker compose config warned about unset variables: $(cat "$WORK/compose.err")"
    elif run_py "$imgs" <<'PY'
import sys
got = {line.strip() for line in sys.argv[1].splitlines() if line.strip()}
want = {
    f"ghcr.io/veil-net/guardian/{svc}:latest"
    for svc in ("api", "app", "mcp", "caddy", "keycloak", "postgres", "collector", "prometheus")
}
if got != want:
    print(f"missing: {sorted(want - got)}, unexpected: {sorted(got - want)}", file=sys.stderr)
    sys.exit(1)
PY
    then
      ok "standalone docker-compose.yml resolves exact default GHCR images without unset warnings"
    else
      fail "docker-compose.yml default image set mismatch"
    fi

    if custom_imgs="$(GUARDIAN_IMAGE_NAMESPACE=registry.internal/sec GUARDIAN_IMAGE_TAG=20261211-100500 \
      docker compose -f "$STANDALONE/docker-compose.yml" --env-file "$env_file" config --images 2>/dev/null)" \
      && run_py "$custom_imgs" <<'PY'
import sys
got = {line.strip() for line in sys.argv[1].splitlines() if line.strip()}
want = {
    f"registry.internal/sec/{svc}:20261211-100500"
    for svc in ("api", "app", "mcp", "caddy", "keycloak", "postgres", "collector", "prometheus")
}
if got != want:
    print(f"missing: {sorted(want - got)}, unexpected: {sorted(got - want)}", file=sys.stderr)
    sys.exit(1)
PY
    then
      ok "docker-compose.yml honours GUARDIAN_IMAGE_NAMESPACE and GUARDIAN_IMAGE_TAG across all 8 services"
    else
      fail "docker-compose.yml did not honour GUARDIAN_IMAGE_NAMESPACE / GUARDIAN_IMAGE_TAG on all 8 services"
    fi
  else
    fail "standalone docker-compose.yml failed to resolve: $(cat "$WORK/compose.err")"
  fi
fi
fi

# 4. Brand icon parity between the Next.js console and Keycloak's /auth login
#    theme (with cache-busted favicons.* declarations in theme.properties).
if [ "$RUN_CHECKS" -eq 1 ]; then
if run_py <<'PY'
import filecmp, os, sys

props_path = "/repo/keycloak/themes/guardian/login/theme.properties"
props = {}
for raw in open(props_path, encoding="utf-8"):
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    props[k.strip()] = v.strip()

errors = []
expected = {
    "favicons.svg": ("img/guardian-icon.svg", "image/svg+xml", "/repo/app/app/icon.svg"),
    "favicons.ico": ("img/guardian-favicon.ico", "image/x-icon", "/repo/app/app/favicon.ico"),
}
for key, (rel_path, mime, app_icon) in expected.items():
    if props.get(key) != rel_path:
        errors.append(f"{key} must be {rel_path!r}, got {props.get(key)!r}")
    if props.get(f"{key}.type") != mime:
        errors.append(f"{key}.type must be {mime!r}, got {props.get(f'{key}.type')!r}")
    kc_icon = os.path.join("/repo/keycloak/themes/guardian/login/resources", rel_path)
    if not os.path.isfile(kc_icon):
        errors.append(f"missing Keycloak icon {rel_path}")
    elif not os.path.isfile(app_icon):
        errors.append(f"missing console icon {app_icon}")
    elif not filecmp.cmp(kc_icon, app_icon, shallow=False):
        errors.append(f"Keycloak {rel_path} differs from {app_icon}")

legacy = "/repo/keycloak/themes/guardian/login/resources/img/favicon.ico"
if os.path.exists(legacy):
    errors.append("legacy keycloak resources/img/favicon.ico should be removed in favour of cache-busted guardian-favicon.ico")

if errors:
    for e in errors:
        print(e, file=sys.stderr)
    sys.exit(1)
PY
then
  ok "Keycloak login theme declares cache-busted favicons matching app/app/{icon.svg,favicon.ico}"
else
  fail "Keycloak login theme favicon declarations or icon parity check failed"
fi
fi

[ "$failed" -eq 0 ] || { echo "deploy-bundle: FAILED" >&2; exit 1; }
if [ "$RUN_BUNDLE" -eq 1 ] && [ "$RUN_CHECKS" -eq 1 ]; then
  echo "deploy-bundle: all GHCR publish, standalone bundle, and brand-icon parity checks passed"
elif [ "$RUN_CHECKS" -eq 1 ]; then
  echo "deploy-bundle: all static publish policy and brand-icon parity checks passed"
else
  echo "deploy-bundle: all standalone bundle and docker-compose checks passed"
fi
