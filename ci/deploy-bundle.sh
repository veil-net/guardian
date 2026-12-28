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
WORK=""
TAG="guardian-ci/deploy-bundle-test:$$"
CID=""
if [ "$RUN_BUNDLE" -eq 1 ]; then
  WORK="$(mktemp -d)"
fi
cleanup() {
  if [ "$RUN_BUNDLE" -eq 1 ]; then
    [ -z "$CID" ] || docker rm -f "$CID" >/dev/null 2>&1 || true
    docker image rm -f "$TAG" >/dev/null 2>&1 || true
    [ -z "$WORK" ] || rm -rf "$WORK"
  fi
}
trap cleanup EXIT

failed=0
ok()   { echo "ok    $*"; }
fail() { echo "FAIL  $*" >&2; failed=1; }

# 1. Pre-flight docker steps for bundle mode (build, extract, resolve compose).
BUNDLE_BUILT=0
COMPOSE_DEFAULT_OK=0
COMPOSE_CUSTOM_OK=0
if [ "$RUN_BUNDLE" -eq 1 ]; then
  DF="${ROOT}/deploy/Dockerfile"
  if [ ! -f "$DF" ]; then
    fail "deploy/Dockerfile does not exist"
  elif grep -q '^# syntax=' "$DF"; then
    fail "deploy/Dockerfile must not declare # syntax= (breaks offline cold builds)"
  elif docker build -q -f "$DF" -t "$TAG" "$ROOT" >/dev/null; then
    CID="$(docker create "$TAG" /nonexistent)"
    mkdir -p "$WORK/extracted"
    docker cp "${CID}:/deploy/." "$WORK/extracted/"
    BUNDLE_BUILT=1
  else
    fail "deploy/Dockerfile failed to build"
  fi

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

    if env -u GUARDIAN_IMAGE_NAMESPACE -u GUARDIAN_IMAGE_TAG \
      docker compose -f "$STANDALONE/docker-compose.yml" --env-file "$env_file" config --images \
      >"$WORK/default.imgs" 2>"$WORK/compose.err"; then
      if grep -q 'variable is not set' "$WORK/compose.err"; then
        fail "standalone docker compose config warned about unset variables: $(cat "$WORK/compose.err")"
      else
        COMPOSE_DEFAULT_OK=1
      fi
      if GUARDIAN_IMAGE_NAMESPACE=registry.internal/sec GUARDIAN_IMAGE_TAG=20261211-100500 \
        docker compose -f "$STANDALONE/docker-compose.yml" --env-file "$env_file" config --images \
        >"$WORK/custom.imgs" 2>/dev/null; then
        COMPOSE_CUSTOM_OK=1
      else
        fail "docker-compose.yml did not honour GUARDIAN_IMAGE_NAMESPACE / GUARDIAN_IMAGE_TAG on all 8 services"
      fi
    else
      fail "standalone docker-compose.yml failed to resolve: $(cat "$WORK/compose.err")"
    fi
  fi
fi

# 2. Run all enabled Python checks in a single python:3.13-slim container.
PY_MOUNTS=(-v "${ROOT}:/repo:ro")
if [ "$RUN_BUNDLE" -eq 1 ]; then
  PY_MOUNTS+=(-v "${WORK}:/work:ro")
fi

if [ "$RUN_CHECKS" -eq 1 ] || [ "$BUNDLE_BUILT" -eq 1 ] || [ "$COMPOSE_DEFAULT_OK" -eq 1 ] || [ "$COMPOSE_CUSTOM_OK" -eq 1 ]; then
  if ! docker run --rm -i "${PY_MOUNTS[@]}" \
    -e "RUN_CHECKS=${RUN_CHECKS}" \
    -e "BUNDLE_BUILT=${BUNDLE_BUILT}" \
    -e "COMPOSE_DEFAULT_OK=${COMPOSE_DEFAULT_OK}" \
    -e "COMPOSE_CUSTOM_OK=${COMPOSE_CUSTOM_OK}" \
    "$PY_IMAGE" python3 - <<'PY'
import filecmp, glob, os, re, sys

failed = False
def ok(msg):
    print(f"ok    {msg}")
def fail(msg):
    global failed
    print(f"FAIL  {msg}", file=sys.stderr)
    failed = True

run_checks = os.environ.get("RUN_CHECKS") == "1"
bundle_built = os.environ.get("BUNDLE_BUILT") == "1"
compose_default_ok = os.environ.get("COMPOSE_DEFAULT_OK") == "1"
compose_custom_ok = os.environ.get("COMPOSE_CUSTOM_OK") == "1"

# Publish workflow structural policy (comments stripped).
if run_checks:
    wf_path = "/repo/.github/workflows/publish.yml"
    if not os.path.isfile(wf_path):
        fail(".github/workflows/publish.yml does not exist")
    else:
        raw = open(wf_path, encoding="utf-8").read()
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
            fail("publish.yml failed structural policy checks")
        else:
            ok("publish.yml satisfies manual main-only GHCR, fan-in tagging, digest parity, and provenance policy")

# Bundle contents parity check.
if bundle_built:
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
        fail("deploy bundle contents did not match expected deployment assets")
    else:
        ok("deploy/Dockerfile builds offline scratch bundle with exact deployment assets")

svcs = ("api", "app", "mcp", "caddy", "keycloak", "postgres", "collector", "prometheus")
if compose_default_ok:
    got = {line.strip() for line in open("/work/default.imgs", encoding="utf-8") if line.strip()}
    want = {f"ghcr.io/veil-net/guardian/{svc}:latest" for svc in svcs}
    if got != want:
        print(f"missing: {sorted(want - got)}, unexpected: {sorted(got - want)}", file=sys.stderr)
        fail("docker-compose.yml default image set mismatch")
    else:
        ok("standalone docker-compose.yml resolves exact default GHCR images without unset warnings")

if compose_custom_ok:
    got = {line.strip() for line in open("/work/custom.imgs", encoding="utf-8") if line.strip()}
    want = {f"registry.internal/sec/{svc}:20261211-100500" for svc in svcs}
    if got != want:
        print(f"missing: {sorted(want - got)}, unexpected: {sorted(got - want)}", file=sys.stderr)
        fail("docker-compose.yml did not honour GUARDIAN_IMAGE_NAMESPACE / GUARDIAN_IMAGE_TAG on all 8 services")
    else:
        ok("docker-compose.yml honours GUARDIAN_IMAGE_NAMESPACE and GUARDIAN_IMAGE_TAG across all 8 services")

# Brand icon parity between the Next.js console and Keycloak's /auth login theme.
if run_checks:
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
        fail("Keycloak login theme favicon declarations or icon parity check failed")
    else:
        ok("Keycloak login theme declares cache-busted favicons matching app/app/{icon.svg,favicon.ico}")

    # Fail-closed self-tests (plus positive control) for ci/system/redact.py:
    # readable secrets must redact cleanly (rc=0); unreadable secret files or
    # 0000 subdirectories in secrets_in(), unreadable artifact files in
    # redact_file(), and failed os.remove() on an unredactable artifact must
    # all fail closed rather than silently skipping.
    import subprocess, tempfile

    sub_user = "nobody" if os.geteuid() == 0 else None
    redact_errors = []

    # 1. Positive control: readable secret + valid artifact exits 0 and redacts.
    with tempfile.TemporaryDirectory() as td:
        sec_dir = os.path.join(td, "secrets")
        os.makedirs(sec_dir)
        secret_val = "super-secret-token-value-12345"
        open(os.path.join(sec_dir, "tok"), "w", encoding="utf-8").write(secret_val + "\n")
        art = os.path.join(td, "log.txt")
        open(art, "w", encoding="utf-8").write(f"line before {secret_val} line after\n")
        res = subprocess.run(
            [sys.executable, "/repo/ci/system/redact.py", sec_dir, os.path.join(td, "state.json"), art],
            capture_output=True,
            text=True,
        )
        body = open(art, encoding="utf-8").read()
        if res.returncode != 0:
            redact_errors.append(f"positive control exited {res.returncode}, stderr={res.stderr!r}")
        elif secret_val in body or "<redacted>" not in body:
            redact_errors.append(f"positive control did not redact secret in artifact: {body!r}")

    # 2. Unreadable secret file (dangling symlink) -> exact rc=1 + stderr message.
    with tempfile.TemporaryDirectory() as td:
        sec_dir = os.path.join(td, "secrets")
        os.makedirs(sec_dir)
        os.symlink("/nonexistent-secret-target", os.path.join(sec_dir, "unreadable_secret"))
        art = os.path.join(td, "log.txt")
        open(art, "w", encoding="utf-8").write("plain log\n")
        res = subprocess.run(
            [sys.executable, "/repo/ci/system/redact.py", sec_dir, os.path.join(td, "state.json"), art],
            capture_output=True,
            text=True,
        )
        if res.returncode != 1 or "failed to read secrets" not in res.stderr:
            redact_errors.append(
                f"unreadable secret file did not fail closed with rc=1 and 'failed to read secrets' "
                f"(rc={res.returncode}, stderr={res.stderr!r})"
            )

    # 3. Unreadable 0000 subdirectory under secrets/ -> exact rc=1 + stderr message.
    with tempfile.TemporaryDirectory() as td:
        os.chmod(td, 0o755)
        sec_dir = os.path.join(td, "secrets")
        sub_dir = os.path.join(sec_dir, "locked")
        os.makedirs(sub_dir)
        os.chmod(sec_dir, 0o755)
        art = os.path.join(td, "log.txt")
        open(art, "w", encoding="utf-8").write("plain log\n")
        os.chmod(art, 0o666)
        os.chmod(sub_dir, 0o000)
        try:
            res = subprocess.run(
                [sys.executable, "/repo/ci/system/redact.py", sec_dir, os.path.join(td, "state.json"), art],
                capture_output=True,
                text=True,
                user=sub_user,
            )
        finally:
            os.chmod(sub_dir, 0o700)
        if res.returncode != 1 or "failed to read secrets" not in res.stderr:
            redact_errors.append(
                f"unreadable 0000 secrets subdir did not fail closed with rc=1 and 'failed to read secrets' "
                f"(rc={res.returncode}, stderr={res.stderr!r})"
            )

    # 4a. Unreadable 0000 artifact in a writable directory -> removed fail-closed.
    with tempfile.TemporaryDirectory() as td:
        os.chmod(td, 0o755)
        sec_dir = os.path.join(td, "secrets")
        os.makedirs(sec_dir)
        os.chmod(sec_dir, 0o755)
        art_dir = os.path.join(td, "artifacts")
        os.makedirs(art_dir)
        os.chmod(art_dir, 0o777)
        art = os.path.join(art_dir, "unreadable.log")
        open(art, "w", encoding="utf-8").write("secret-bearing log\n")
        os.chmod(art, 0o000)
        try:
            res = subprocess.run(
                [sys.executable, "/repo/ci/system/redact.py", sec_dir, os.path.join(td, "state.json"), art],
                capture_output=True,
                text=True,
                user=sub_user,
            )
            still_exists = os.path.exists(art)
        finally:
            if os.path.exists(art):
                os.chmod(art, 0o600)
        if still_exists or "removing " not in res.stderr:
            redact_errors.append(
                f"unreadable artifact in writable dir was not removed fail-closed "
                f"(exists={still_exists}, rc={res.returncode}, stderr={res.stderr!r})"
            )

    # 4b. Unreadable 0000 artifact in a non-writable directory -> exact rc=1 + stderr message.
    with tempfile.TemporaryDirectory() as td:
        os.chmod(td, 0o755)
        sec_dir = os.path.join(td, "secrets")
        os.makedirs(sec_dir)
        os.chmod(sec_dir, 0o755)
        art_dir = os.path.join(td, "locked-artifacts")
        os.makedirs(art_dir)
        art = os.path.join(art_dir, "unreadable.log")
        open(art, "w", encoding="utf-8").write("secret-bearing log\n")
        os.chmod(art, 0o000)
        os.chmod(art_dir, 0o555)
        try:
            res = subprocess.run(
                [sys.executable, "/repo/ci/system/redact.py", sec_dir, os.path.join(td, "state.json"), art],
                capture_output=True,
                text=True,
                user=sub_user,
            )
        finally:
            os.chmod(art_dir, 0o700)
            os.chmod(art, 0o600)
        if res.returncode != 1 or "failed to remove unredactable" not in res.stderr:
            redact_errors.append(
                f"unreadable artifact in non-writable dir did not fail closed with rc=1 and 'failed to remove unredactable' "
                f"(rc={res.returncode}, stderr={res.stderr!r})"
            )

    # 5. Corrupt artifact (invalid playwright zip) when os.remove fails -> exact rc=1 + stderr message.
    with tempfile.TemporaryDirectory() as td:
        os.chmod(td, 0o755)
        sec_dir = os.path.join(td, "secrets")
        os.makedirs(sec_dir)
        os.chmod(sec_dir, 0o755)
        tok_path = os.path.join(sec_dir, "tok")
        open(tok_path, "w", encoding="utf-8").write("super-secret-token-value\n")
        os.chmod(tok_path, 0o644)
        art_dir = os.path.join(td, "corrupt-artifacts")
        os.makedirs(art_dir)
        corrupt = os.path.join(art_dir, "index.html")
        open(corrupt, "w", encoding="utf-8").write(
            '<template id="playwrightReportBase64">data:application/zip;base64,bm90YXppcA==</template>'
        )
        os.chmod(corrupt, 0o666)
        os.chmod(art_dir, 0o555)
        try:
            res = subprocess.run(
                [sys.executable, "/repo/ci/system/redact.py", sec_dir, os.path.join(td, "missing.json"), corrupt],
                capture_output=True,
                text=True,
                user=sub_user,
            )
        finally:
            os.chmod(art_dir, 0o700)
        if (
            res.returncode != 1
            or "not a zip" not in res.stderr
            or "failed to remove unredactable" not in res.stderr
        ):
            redact_errors.append(
                f"corrupt artifact when os.remove fails did not exit 1 with 'not a zip' and 'failed to remove unredactable' "
                f"(rc={res.returncode}, stderr={res.stderr!r})"
            )

    if redact_errors:
        for e in redact_errors:
            print(e, file=sys.stderr)
        fail("ci/system/redact.py fail-closed self-test failed")
    else:
        ok("ci/system/redact.py redacts secrets and fails closed on unreadable secrets/subdirs and unredactable artifacts")

if failed:
    sys.exit(1)
PY
  then
    failed=1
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
