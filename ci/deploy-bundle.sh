#!/usr/bin/env bash
#
# Verifies the GHCR container publish workflow, the standalone deploy bundle
# image (deploy/Dockerfile), and that docker-compose.yml defaults to published
# GHCR images and resolves without a repository checkout:
#
#   ci/deploy-bundle.sh
#
# Requires docker and python3 (no network: deploy/Dockerfile is FROM scratch).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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

# 1. Publish workflow exists and matches policy: workflow_dispatch only,
#    main-only guard, all 8 stack services + deploy bundle, GHCR + provenance.
WF="${ROOT}/.github/workflows/publish.yml"
if [ ! -f "$WF" ]; then
  fail ".github/workflows/publish.yml does not exist"
else
  if python3 - "$WF" <<'PY'
import re, sys

text = open(sys.argv[1], encoding="utf-8").read()
errors = []

if not re.search(r"(?m)^on:\s*\n\s+workflow_dispatch:", text):
    errors.append("trigger must be workflow_dispatch only")
if re.search(r"(?m)^\s+(push|pull_request|pull_request_target|schedule|release):", text):
    errors.append("workflow must not trigger automatically on push/PR/schedule/release")
if "refs/heads/main" not in text:
    errors.append("missing refs/heads/main guard")
if "ghcr.io/veil-net/guardian" not in text:
    errors.append("missing ghcr.io/veil-net/guardian registry prefix")
if "actions/attest-build-provenance@" not in text:
    errors.append("missing pinned actions/attest-build-provenance step")
for svc in ("api", "app", "mcp", "caddy", "keycloak", "postgres", "collector", "prometheus", "deploy"):
    if not re.search(rf"\b{re.escape(svc)}\b", text):
        errors.append(f"publish workflow does not include service '{svc}'")
if "packages: write" not in text or "attestations: write" not in text or "id-token: write" not in text:
    errors.append("missing required permissions (packages: write, id-token: write, attestations: write)")

if errors:
    for e in errors:
        print(e, file=sys.stderr)
    sys.exit(1)
PY
  then
    ok "publish.yml declares manual main-only GHCR publishing for all 8 services + deploy bundle with provenance"
  else
    fail "publish.yml failed structural policy checks"
  fi
fi

# 2. deploy/Dockerfile builds a scratch bundle containing only deployment assets.
DF="${ROOT}/deploy/Dockerfile"
if [ ! -f "$DF" ]; then
  fail "deploy/Dockerfile does not exist"
else
  if docker build -q -f "$DF" -t "$TAG" "$ROOT" >/dev/null; then
    CID="$(docker create "$TAG" /nonexistent)"
    mkdir -p "$WORK/extracted"
    docker cp "${CID}:/deploy/." "$WORK/extracted/"
    if python3 - "$WORK/extracted" "$ROOT" <<'PY'
import filecmp, os, sys

ext, root = sys.argv[1], sys.argv[2]
expected = {
    "docker-compose.yml",
    ".env.example",
    "profiles/us-dod.env",
    "profiles/au-ism.env",
    "profiles/uk-mod.env",
    "keycloak/realms/standalone.json",
    "keycloak/realms/brokered.json",
}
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
      ok "deploy/Dockerfile builds a scratch bundle with exact deployment assets and no extra files"
    else
      fail "deploy bundle contents did not match expected deployment assets"
    fi
  else
    fail "deploy/Dockerfile failed to build"
  fi
fi

# 3. docker-compose.yml defaults to ghcr.io/veil-net/guardian/<svc>:latest,
#    respects GUARDIAN_IMAGE_NAMESPACE + GUARDIAN_IMAGE_TAG, and resolves
#    standalone (without ./api, ./app, etc. directories).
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

  if imgs="$(docker compose -f "$STANDALONE/docker-compose.yml" --env-file "$env_file" config --images 2>&1)"; then
    if python3 - "$imgs" <<'PY'
import sys
got = set(line.strip() for line in sys.argv[1].splitlines() if line.strip())
want = {
    f"ghcr.io/veil-net/guardian/{svc}:latest"
    for svc in ("api", "app", "mcp", "caddy", "keycloak", "postgres", "collector", "prometheus")
}
missing = sorted(want - got)
if missing:
    print(f"default compose images missing: {', '.join(missing)}", file=sys.stderr)
    print(f"got: {sorted(got)}", file=sys.stderr)
    sys.exit(1)
PY
    then
      ok "standalone docker-compose.yml resolves default GHCR images without repo directories"
    else
      fail "docker-compose.yml did not default all 8 services to ghcr.io/veil-net/guardian/<svc>:latest"
    fi

    # Verify custom namespace and tag override
    if custom_imgs="$(GUARDIAN_IMAGE_NAMESPACE=registry.internal/sec GUARDIAN_IMAGE_TAG=v1.2.3 \
      docker compose -f "$STANDALONE/docker-compose.yml" --env-file "$env_file" config --images 2>&1)" \
      && grep -qx 'registry.internal/sec/api:v1.2.3' <<<"$custom_imgs" \
      && grep -qx 'registry.internal/sec/keycloak:v1.2.3' <<<"$custom_imgs"; then
      ok "docker-compose.yml honours GUARDIAN_IMAGE_NAMESPACE and GUARDIAN_IMAGE_TAG"
    else
      fail "docker-compose.yml did not honour GUARDIAN_IMAGE_NAMESPACE / GUARDIAN_IMAGE_TAG"
    fi
  else
    fail "standalone docker-compose.yml failed to resolve: $imgs"
  fi
fi

[ "$failed" -eq 0 ] || { echo "deploy-bundle: FAILED" >&2; exit 1; }
echo "deploy-bundle: all GHCR publish & standalone bundle checks passed"
