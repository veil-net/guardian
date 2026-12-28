#!/usr/bin/env bash
#
# Verifies setup.sh's Kubernetes deployment mode (--target k8s / interactive
# target choice), values.yaml generation, kubectl Secret reconciliation,
# helm upgrade --install invocation, and limits:
#
#   ci/setup-k8s.sh
#
# Runs with stubbed kubectl/helm (and no docker on PATH for k8s cases) so every
# case asserts exact exit codes, generated values.yaml (validated through
# pinned alpine/helm when docker is available), stdin-applied Secret manifests,
# and helm CLI arguments.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPORT_VALUES_DIR=""
if [ "${1:-}" = "--export-values" ]; then
  EXPORT_VALUES_DIR="${2:?--export-values requires a directory}"
  mkdir -p "$EXPORT_VALUES_DIR"
fi
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

failed=0
ok()   { echo "ok    $*"; }
fail() { echo "FAIL  $*" >&2; failed=1; }

HELM_IMAGE="alpine/helm:4.3.3@sha256:7a67b35df96f2ebc295072d4748a82853224c8ea70eed5aaddc107482d0589ba"
VALID_CF_TOKEN="$(python3 -c 'import base64,json; print(base64.b64encode(json.dumps({"a":"acct","t":"tun","s":"sec"}).encode()).decode())')"

# Generate a self-signed test CA PEM for private-CA OTLP / Origin CA Pool tests.
mkdir -p "$WORK/certs"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes \
  -keyout "$WORK/certs/ca.key" -out "$WORK/certs/ca.crt" -days 365 \
  -subj "/CN=K8s Test Enterprise CA" -addext "basicConstraints=critical,CA:TRUE" >/dev/null 2>&1

# Run pinned alpine/helm against the repo chart + a generated values.yaml file
# when docker is available; optionally export values.yaml for an outer Helm pass.
# Returns rendered manifests on stdout (or empty when docker is unavailable).
helm_check_values() {
  local label="$1" release="$2" ns="$3" values_file="$4"
  if [ -n "$EXPORT_VALUES_DIR" ]; then
    cp "$values_file" "${EXPORT_VALUES_DIR}/${label}__${release}__${ns}.yaml"
  fi
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    docker run --rm \
      -v "${ROOT}:/repo:ro" \
      -v "$(dirname "$values_file"):/vals:ro" \
      "$HELM_IMAGE" lint --strict /repo/charts/guardian -f "/vals/$(basename "$values_file")" >/dev/null
    docker run --rm \
      -v "${ROOT}:/repo:ro" \
      -v "$(dirname "$values_file"):/vals:ro" \
      "$HELM_IMAGE" template "$release" /repo/charts/guardian --namespace "$ns" -f "/vals/$(basename "$values_file")"
  fi
}

# Minimal PATH containing standard system utilities but NO docker, kubectl, or helm.
NO_TOOLS_BIN="$WORK/no-tools-bin"
mkdir -p "$NO_TOOLS_BIN"
for tool in bash env cat chmod cmp cp cut date dirname basename head tr sed awk grep mktemp mv mkdir rm rmdir stat printf find sort wc openssl python3 hostname ip; do
  if p="$(command -v "$tool" 2>/dev/null)"; then
    ln -sf "$p" "$NO_TOOLS_BIN/$tool"
  fi
done

# ---------------------------------------------------------------------------
# Case 1: --help documents Kubernetes deployment flags
# ---------------------------------------------------------------------------
test_help_documents_k8s() {
  local out
  out="$(bash "$ROOT/setup.sh" --help 2>&1)"
  local flag
  for flag in "--target" "--k8s-namespace" "--release" "--kube-context" "--values" "--chart" "--chart-version"; do
    if ! grep -qF -- "$flag" <<<"$out"; then
      fail "--help missing flag ${flag}"
      return
    fi
  done
  ok "--help documents all Kubernetes deployment flags"
}

# ---------------------------------------------------------------------------
# Case 2: CLI flag validation and cross-target guards (never mutates secrets/)
# ---------------------------------------------------------------------------
test_flag_guards() {
  local dir="$WORK/guards" out="" rc=0
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target bogus --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted --target bogus"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --build --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --build: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --conflux "$ROOT/setup.sh" --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --conflux: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --seed-test-users --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --seed-test-users: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --first-admin alice --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --first-admin: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target docker --k8s-namespace ns1 --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'kubernetes\|k8s' <<<"$out" || { fail "did not reject --target docker --k8s-namespace: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target docker --release rel1 --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'kubernetes\|k8s' <<<"$out" || { fail "did not reject --target docker --release: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target docker --chart ./c --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'kubernetes\|k8s' <<<"$out" || { fail "did not reject --target docker --chart: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --k8s-namespace 'Bad_NS' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted invalid --k8s-namespace Bad_NS"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --release 'a-release-name-way-too-long-for-statefulset-controller-hash-53' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted overlong --release (>52 chars)"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --chart-version 'latest' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted non-SemVer --chart-version latest"; return; }

  if [ -e "$dir/secrets" ]; then
    fail "flag guard failures created secrets/ directory"
    return
  fi
  ok "CLI flag validation and cross-target guards reject bad combinations without touching secrets/"
}

# ---------------------------------------------------------------------------
# Case 3: k8s preflight requires kubectl & helm (when starting) and NEVER docker
# ---------------------------------------------------------------------------
test_k8s_preflight_no_docker() {
  local dir="$WORK/preflight" out="" rc=0
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ]; then
    fail "k8s preflight succeeded without kubectl/helm"
    return
  fi
  if grep -qi 'docker' <<<"$out"; then
    fail "k8s preflight erroneously checked for docker: $out"
    return
  fi
  if ! grep -qi 'kubectl' <<<"$out"; then
    fail "k8s preflight did not report missing kubectl: $out"
    return
  fi
  if [ -e "$dir/secrets" ]; then
    fail "k8s preflight failure created secrets/"
    return
  fi
  ok "k8s preflight checks kubectl/helm without requiring docker and leaves secrets/ untouched"
}

# ---------------------------------------------------------------------------
# Case 4: Interactive target choice (2 = Kubernetes) + standalone install
#         with pre-placed secrets/guardian_credential, LoadBalancer + ClusterIssuer
# ---------------------------------------------------------------------------
test_k8s_interactive_standalone_lb() {
  local dir="$WORK/k8s-lb" out="" rc=0 rendered=""
  mkdir -p "$dir/secrets"
  chmod 700 "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"
  chmod 444 "$dir/secrets/guardian_credential"

  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --no-start --interactive <<'ANSWERS' 2>&1
2

guardian-prod
guardian-hq
k8s.example.gov
1

1
letsencrypt-prod
n
au-ism
OFFICIAL: Sensitive
standalone
off
n
ANSWERS
  )" || rc=$?

  if [ "$rc" -ne 0 ]; then
    fail "interactive k8s LB first install failed (rc=$rc): $(tail -n 30 <<<"$out")"
    return
  fi
  if [ ! -f "$dir/secrets/values.yaml" ] || [ ! -f "$dir/secrets/k8s.env" ]; then
    fail "interactive k8s install did not create secrets/values.yaml and secrets/k8s.env"
    return
  fi
  if [ "$(stat -c '%a' "$dir/secrets")" != "700" ] \
     || [ "$(stat -c '%a' "$dir/secrets/values.yaml")" != "600" ] \
     || [ "$(stat -c '%a' "$dir/secrets/k8s.env")" != "600" ]; then
    fail "unexpected permissions: secrets=$(stat -c '%a' "$dir/secrets") values=$(stat -c '%a' "$dir/secrets/values.yaml") k8s.env=$(stat -c '%a' "$dir/secrets/k8s.env")"
    return
  fi
  # Limit: zero plaintext secrets in values.yaml or stdout.
  local cred_sample
  cred_sample="$(head -c 40 "$dir/secrets/guardian_credential")"
  if grep -qF "$cred_sample" "$dir/secrets/values.yaml" || grep -qF "$cred_sample" <<<"$out"; then
    fail "realm credential leaked into values.yaml or stdout"
    return
  fi
  if ! grep -qF 'hostname: "k8s.example.gov"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'name: "letsencrypt-prod"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'kind: "ClusterIssuer"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'profile: "au-ism"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'guardianCredentialExistingSecret: "guardian-hq-credential"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'existingSecret: "guardian-hq-secrets"' "$dir/secrets/values.yaml"; then
    fail "values.yaml missing expected LB/ClusterIssuer fields: $(cat "$dir/secrets/values.yaml")"
    return
  fi
  if rendered="$(helm_check_values "lb" "guardian-hq" "guardian-prod" "$dir/secrets/values.yaml")"; then
    if [ -n "$rendered" ]; then
      if ! grep -qF 'letsencrypt-prod' <<<"$rendered" \
         || ! grep -qF 'Australian Government Information System' <<<"$rendered" \
         || ! grep -qF 'guardian-hq-secrets' <<<"$rendered"; then
        fail "helm template output for LB values.yaml missed expected rendered fields"
        return
      fi
    fi
  else
    fail "generated LB values.yaml failed helm lint/template"
    return
  fi
  ok "interactive choice 2 (k8s) auto-discovers secrets/guardian_credential, writes 0600 zero-secret values.yaml, and passes helm lint --strict"
}

# ---------------------------------------------------------------------------
# Case 5: Brokered + Ingress + namespace Issuer + external private CA + advanced
# ---------------------------------------------------------------------------
test_k8s_brokered_ingress_issuer_advanced() {
  local dir="$WORK/k8s-brokered" out="" rc=0 rendered=""
  local idp_secret="s'e\"c\$ret #1\\end"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    --kube-context prod-cluster --k8s-namespace sec-ops --release hq \
    <<ANSWERS 2>&1
broker.example.gov
2
nginx
y
2
corp-ca
y
n
$WORK/certs/ca.crt
uk-mod
#1 OFFICIAL
brokered
Agency SSO
guardian-oidc
$idp_secret
https://idp.example.gov/auth
https://idp.example.gov/token
https://idp.example.gov/jwks
https://idp.example.gov
/admins
/managers
/users
/auditors
off
y
gp3-encrypted
ghcr-pull-creds
y
y
1
2
1
off
custom-kc-admin
warn
ANSWERS
  )" || rc=$?

  if [ "$rc" -ne 0 ]; then
    fail "brokered Ingress k8s wizard failed (rc=$rc): $(tail -n 30 <<<"$out")"
    return
  fi
  if grep -qF "$idp_secret" "$dir/secrets/values.yaml" || grep -qF "$idp_secret" <<<"$out" || grep -qF "$idp_secret" "$dir/secrets/k8s.env"; then
    fail "brokered IdP client secret leaked into values.yaml, k8s.env, or stdout"
    return
  fi
  if ! grep -qF 'mode: "brokered"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'kind: "Issuer"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'name: "corp-ca"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'otlpCaSecretName: "hq-guardian-otlp-ca"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'className: "nginx"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'annotateIssuer: true' "$dir/secrets/values.yaml" \
     || ! grep -qF 'storageClass: "gp3-encrypted"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'reloader.stakater.com/auto' "$dir/secrets/values.yaml" \
     || ! grep -qF 'ghcr-pull-creds' "$dir/secrets/values.yaml"; then
    fail "brokered values.yaml missing expected Ingress/Issuer/advanced fields: $(cat "$dir/secrets/values.yaml")"
    return
  fi
  if rendered="$(helm_check_values "brokered" "hq" "sec-ops" "$dir/secrets/values.yaml")"; then
    if [ -n "$rendered" ]; then
      if ! grep -qF 'kind: Ingress' <<<"$rendered" \
         || ! grep -qF 'ingressClassName: "nginx"' <<<"$rendered" \
         || ! grep -qF 'cert-manager.io/issuer: "corp-ca"' <<<"$rendered" \
         || ! grep -qF 'storageClassName: "gp3-encrypted"' <<<"$rendered" \
         || ! grep -qF 'reloader.stakater.com/auto: "true"' <<<"$rendered"; then
        fail "helm template output for brokered values.yaml missed expected Ingress/Issuer/Reloader/StorageClass fields"
        return
      fi
    fi
  else
    fail "generated brokered values.yaml failed helm lint/template"
    return
  fi
  ok "brokered + Ingress + Issuer + private CA + advanced storage/Reloader passes helm lint --strict with zero leaked secrets"
}

# ---------------------------------------------------------------------------
# Case 6: Cloudflare Tunnel auto-discovers secrets/cloudflared_token + Origin CA
# ---------------------------------------------------------------------------
test_k8s_cloudflare_tunnel() {
  local dir="$WORK/k8s-cf" out="" rc=0 rendered=""
  mkdir -p "$dir/secrets"
  chmod 700 "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"
  printf '%s\n' "$VALID_CF_TOKEN" > "$dir/secrets/cloudflared_token"
  chmod 600 "$dir/secrets/cloudflared_token"

  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --no-start --interactive <<ANSWERS 2>&1



10.0.0.8
3
cf.example.gov
1
private-ca
$WORK/certs/ca.crt
us-dod

standalone
off
on
on
on
n
ANSWERS
  )" || rc=$?

  if [ "$rc" -ne 0 ]; then
    fail "k8s Cloudflare tunnel wizard failed (rc=$rc): $(tail -n 30 <<<"$out")"
    return
  fi
  if grep -qF "$VALID_CF_TOKEN" "$dir/secrets/values.yaml" || grep -qF "$VALID_CF_TOKEN" <<<"$out"; then
    fail "Cloudflare tunnel token leaked into values.yaml or stdout"
    return
  fi
  if ! grep -qF 'HTTPS  caddy-tunnel:8444' <<<"$out" \
     || ! grep -qF 'Origin Server Name  cf.example.gov' <<<"$out" \
     || ! grep -qF 'Minimum TLS Version       TLS 1.2' <<<"$out" \
     || ! grep -qF 'HSTS                      On' <<<"$out" \
     || ! grep -qF 'http.host eq "cf.example.gov" and not (cf.edge.server_port in {80 443})' <<<"$out" \
     || ! grep -qF 'cf.edge.server_port ne 443' <<<"$out" \
     || ! grep -qF '/auth/realms/*/login-actions/authenticate' <<<"$out" \
     || ! grep -qF '/auth/realms/*/protocol/openid-connect/token' <<<"$out" \
     || ! grep -qF '/oauth/token' <<<"$out" \
     || ! grep -qF '/auth/admin*' <<<"$out" \
     || ! grep -qF '/auth/realms/master*' <<<"$out"; then
    fail "Cloudflare k8s dashboard steps missing caddy-tunnel:8444 or hardening instructions: $(tail -n 40 <<<"$out")"
    return
  fi
  if ! grep -qF 'tokenExistingSecret: "guardian-cloudflared-token"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'originCaSecretName: "guardian-origin-ca"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'type: "ClusterIP"' "$dir/secrets/values.yaml"; then
    fail "Cloudflare values.yaml missing expected tunnel fields: $(cat "$dir/secrets/values.yaml")"
    return
  fi
  if ! helm_check_values "cf" "guardian" "guardian" "$dir/secrets/values.yaml" >/dev/null; then
    fail "generated Cloudflare values.yaml failed helm lint/template"
    return
  fi
  ok "k8s Cloudflare Tunnel auto-discovers secrets/cloudflared_token, requires DNS host, prints caddy-tunnel:8444 steps, and passes helm lint --strict"
}

# ---------------------------------------------------------------------------
# Case 7: Auto-detection on re-run, update preservation, --channel dev-latest,
#         and --non-interactive fail-fast
# ---------------------------------------------------------------------------
test_k8s_update_and_non_interactive() {
  local dir="$WORK/k8s-lb" out="" rc=0 before="" after=""
  before="$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')"

  # Re-run with NO --target flag and empty stdin: auto-detects k8s and preserves values.yaml.
  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --no-start --interactive </dev/null 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "k8s update re-run failed (rc=$rc): $(tail -n 25 <<<"$out")"
    return
  fi
  after="$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')"
  if [ "$before" != "$after" ]; then
    fail "k8s update re-run modified unchanged secrets/values.yaml"
    return
  fi

  # Switching channel via --channel dev-latest updates image.tag and K8S_CHANNEL.
  rc=0
  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --no-start --non-interactive --channel dev-latest 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] || ! grep -qF 'tag: "dev-latest"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'K8S_CHANNEL="dev-latest"' "$dir/secrets/k8s.env"; then
    fail "k8s --channel dev-latest update failed (rc=$rc): $(tail -n 20 <<<"$out")"
    return
  fi

  # Empty dir in --non-interactive mode must fail fast without creating secrets/.
  local empty_dir="$WORK/k8s-empty"
  mkdir -p "$empty_dir"
  cp "$ROOT/setup.sh" "$empty_dir/"
  rc=0
  out="$(PATH="$NO_TOOLS_BIN" bash "$empty_dir/setup.sh" --target k8s --no-start --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] || [ -e "$empty_dir/secrets" ]; then
    fail "k8s --non-interactive on empty dir did not fail fast cleanly (rc=$rc)"
    return
  fi
  ok "k8s update mode auto-detects target, preserves unchanged values.yaml, honours --channel, and fails fast in --non-interactive"
}

# Create stateful kubectl & helm stubs in a dedicated directory for cluster tests.
# Uses STUB_K8S_STATE env var per test case for isolated namespace/secret state.
STUB_K8S_BIN="$WORK/stub-k8s-bin"
mkdir -p "$STUB_K8S_BIN"

cat > "$STUB_K8S_BIN/kubectl" <<'KUBESTUB'
#!/usr/bin/env bash
set -euo pipefail
state="${STUB_K8S_STATE:?}"
mkdir -p "$state/namespaces" "$state/secrets"
printf '%s\n' "$*" >> "$state/kubectl.argv.log"

ns="default"
ignore_not_found=0
out_fmt=""
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --context) shift 2 ;;
    -n|--namespace) ns="$2"; shift 2 ;;
    --ignore-not-found) ignore_not_found=1; shift ;;
    -o|--output) out_fmt="$2"; shift 2 ;;
    --request-timeout=*) shift ;;
    *) args+=("$1"); shift ;;
  esac
done

case "${args[0]:-}" in
  version)
    [ "${STUB_KUBECTL_FAIL_VERSION:-0}" -eq 0 ] || exit 1
    echo "Client Version: v1.32.0"
    echo "Server Version: v1.32.0"
    exit 0 ;;
  config)
    if [ "${args[1]:-}" = "current-context" ]; then
      printf '%s\n' "${STUB_CURRENT_CONTEXT:-}"
      exit 0
    fi
    exit 0 ;;
  get)
    case "${args[1]:-}" in
      namespace|ns)
        if [ "${STUB_KUBECTL_NS_WARN:-0}" -eq 1 ]; then
          echo "WARNING: Kubernetes configuration file is group-readable. This is insecure." >&2
        fi
        if [ "${STUB_KUBECTL_NS_FORBIDDEN:-0}" -eq 1 ]; then
          echo "Error from server (Forbidden): namespaces \"${args[2]:-}\" is forbidden" >&2
          exit 1
        fi
        if [ ! -f "$state/namespaces/${args[2]:-}" ]; then
          [ "$ignore_not_found" -eq 1 ] && exit 0
          exit 1
        fi
        echo "namespace/${args[2]}"
        exit 0 ;;
      secret|secrets)
        if [ "${STUB_KUBECTL_FAIL_GET_SECRET:-0}" -eq 1 ]; then
          echo "Error from server (Forbidden): secrets \"${args[2]:-}\" is forbidden" >&2
          exit 1
        fi
        f="$state/secrets/${ns}__${args[2]:-}.json"
        if [ ! -f "$f" ]; then
          [ "$ignore_not_found" -eq 1 ] && exit 0
          exit 1
        fi
        if [ "$out_fmt" = "name" ]; then
          echo "secret/${args[2]}"
        else
          cat "$f"
        fi
        exit 0 ;;
      *) exit 1 ;;
    esac ;;
  create)
    case "${args[1]:-}" in
      namespace|ns)
        : > "$state/namespaces/${args[2]:?}"
        echo "namespace/${args[2]} created"
        exit 0 ;;
      *)
        echo "unexpected kubectl create: ${args[*]}" >&2
        exit 1 ;;
    esac ;;
  apply)
    if [ "${args[1]:-}" = "-f" ] && [ "${args[2]:-}" = "-" ]; then
      python3 -c '
import json, os, sys
state, cli_ns = sys.argv[1:3]
doc = json.load(sys.stdin)
kind = doc.get("kind", "")
if kind != "Secret":
    sys.exit(f"unexpected kubectl apply kind: {kind}")
meta = doc.get("metadata", {})
name = meta.get("name", "")
sec_ns = meta.get("namespace") or cli_ns
if "cert-manager" in name:
    sys.exit("setup.sh must never install cert-manager resources")
os.makedirs(os.path.join(state, "secrets"), exist_ok=True)
with open(os.path.join(state, "secrets", f"{sec_ns}__{name}.json"), "w", encoding="utf-8") as fh:
    json.dump(doc, fh)
' "$state" "$ns"
      echo "secret configured"
      exit 0
    fi
    echo "unexpected kubectl apply args: ${args[*]}" >&2
    exit 1 ;;
  *)
    echo "unexpected kubectl command: ${args[*]}" >&2
    exit 1 ;;
esac
KUBESTUB
chmod +x "$STUB_K8S_BIN/kubectl"

cat > "$STUB_K8S_BIN/helm" <<'HELMSTUB'
#!/usr/bin/env bash
set -euo pipefail
state="${STUB_K8S_STATE:?}"
mkdir -p "$state"
printf '%s\n' "$*" >> "$state/helm.argv.log"

case "${1:-}" in
  version)
    echo "${STUB_HELM_VERSION:-v3.17.3+g4e00c20}"
    exit 0 ;;
  upgrade)
    if grep -qi 'cert-manager' <<<"$*"; then
      echo "helm stub: setup.sh must never install cert-manager" >&2
      exit 1
    fi
    val_file=""
    for ((i = 1; i <= $#; i++)); do
      arg="${!i}"
      if [ "$arg" = "--values" ] || [ "$arg" = "-f" ]; then
        nxt=$((i + 1))
        val_file="${!nxt}"
      fi
    done
    [ -n "$val_file" ] && [ -f "$val_file" ] || { echo "helm stub: missing values file: $val_file" >&2; exit 1; }
    echo "Release upgraded."
    exit 0 ;;
  *)
    echo "unexpected helm command: $*" >&2
    exit 1 ;;
esac
HELMSTUB
chmod +x "$STUB_K8S_BIN/helm"

# ---------------------------------------------------------------------------
# Case 8: Full standalone k8s deploy (kubectl namespace + Secrets + helm OCI)
# ---------------------------------------------------------------------------
test_k8s_deploy_creates_secrets_and_runs_helm_standalone() {
  local dir="$WORK/k8s-deploy-1" state="$WORK/state-1" out="" rc=0
  mkdir -p "$dir/secrets" "$state"
  chmod 700 "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"
  chmod 444 "$dir/secrets/guardian_credential"

  out="$(STUB_K8S_STATE="$state" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --interactive <<'ANSWERS' 2>&1
2

guardian
guardian
deploy1.example.gov
1

1
letsencrypt-prod
n
us-dod

standalone
off
on
on
on
n
ANSWERS
  )" || rc=$?

  if [ "$rc" -ne 0 ]; then
    fail "standalone k8s deploy failed (rc=$rc): $(tail -n 35 <<<"$out")"
    return
  fi
  if [ ! -f "$state/namespaces/guardian" ]; then
    fail "kubectl did not create namespace guardian"
    return
  fi
  if [ ! -f "$state/secrets/guardian__guardian-credential.json" ] \
     || [ ! -f "$state/secrets/guardian__guardian-secrets.json" ]; then
    fail "kubectl did not apply guardian-credential and guardian-secrets Secrets"
    return
  fi

  # Verify Secret payloads (exact credential match, all 13 internal keys, 32-byte seal key, DSN consistency)
  # AND verify zero secret values leaked into values.yaml, stdout, or argv logs.
  if ! python3 - "$dir" "$state" "$out" <<'PYCHECK'
import base64, json, os, sys

dir_path, state_path, stdout_text = sys.argv[1:4]
cred_raw = open(os.path.join(dir_path, "secrets", "guardian_credential"), "rb").read()
cred_sec = json.load(open(os.path.join(state_path, "secrets", "guardian__guardian-credential.json")))
got_cred = base64.b64decode(cred_sec["data"]["guardian_credential"])
assert got_cred == cred_raw, "guardian-credential Secret data does not match secrets/guardian_credential"

int_sec = json.load(open(os.path.join(state_path, "secrets", "guardian__guardian-secrets.json")))
data = {k: base64.b64decode(v).decode("utf-8") for k, v in int_sec["data"].items()}
want_keys = {
    "postgres_superuser_password",
    "keycloak_db_password",
    "guardian_db_password",
    "guardian_database_url",
    "keycloak_bootstrap_password",
    "keycloak_keystore_password",
    "keycloak_truststore_password",
    "keycloak_app_client_secret",
    "keycloak_accounts_client_secret",
    "keycloak_audit_client_secret",
    "keycloak_service_accounts_client_secret",
    "guardian_seal_key",
    "inventory_token",
}
missing = want_keys - set(data)
assert not missing, f"guardian-secrets missing keys: {sorted(missing)}"
seal_bytes = base64.b64decode(data["guardian_seal_key"], validate=True)
assert len(seal_bytes) == 32, f"guardian_seal_key decoded to {len(seal_bytes)} bytes, expected 32"
want_dsn = f'postgresql://guardian:{data["guardian_db_password"]}@postgres:5432/guardian?sslmode=verify-full&sslrootcert=/srv/app/tls/ca.crt'
assert data["guardian_database_url"] == want_dsn, f"DSN mismatch: {data['guardian_database_url']}"

values_text = open(os.path.join(dir_path, "secrets", "values.yaml"), encoding="utf-8").read()
kubectl_argv = open(os.path.join(state_path, "kubectl.argv.log"), encoding="utf-8").read()
helm_argv = open(os.path.join(state_path, "helm.argv.log"), encoding="utf-8").read()

cred_sample = cred_raw[:40].decode("utf-8", "ignore")
for surface_name, surface in (("values.yaml", values_text), ("stdout", stdout_text), ("kubectl argv", kubectl_argv), ("helm argv", helm_argv)):
    assert cred_sample not in surface, f"realm credential leaked into {surface_name}"

for secret_name, secret_val in data.items():
    assert len(secret_val) >= 32, f"{secret_name} too short"
    for surface_name, surface in (("values.yaml", values_text), ("stdout", stdout_text), ("kubectl argv", kubectl_argv), ("helm argv", helm_argv)):
        assert secret_val not in surface, f"secret {secret_name} leaked into {surface_name}"
PYCHECK
  then
    fail "Secret payload or zero-leak check failed"
    return
  fi

  local helm_log
  helm_log="$(cat "$state/helm.argv.log")"
  if ! grep -qF "upgrade --install guardian oci://ghcr.io/veil-net/guardian/charts/guardian --namespace guardian --values ${dir}/secrets/values.yaml --wait --timeout 10m" <<<"$helm_log"; then
    fail "unexpected helm command: $helm_log"
    return
  fi
  if grep -qF -- "--version" <<<"$helm_log"; then
    fail "latest channel should omit --version so Helm selects latest stable OCI chart: $helm_log"
    return
  fi
  ok "standalone k8s deploy creates namespace & Secrets via stdin (exact 32B seal key, zero leaks) and deploys OCI chart via helm"
}

# ---------------------------------------------------------------------------
# Case 9: Upgrade preserves existing cluster Secrets and switches to 0.0.0-dev
# ---------------------------------------------------------------------------
test_k8s_upgrade_preserves_cluster_secrets_and_dev_channel() {
  local dir="$WORK/k8s-deploy-1" state="$WORK/state-1" out="" rc=0
  local before_secrets
  before_secrets="$(cat "$state/secrets/guardian__guardian-secrets.json")"
  : > "$state/helm.argv.log"

  out="$(STUB_K8S_STATE="$state" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --non-interactive --channel dev-latest 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "k8s upgrade to dev-latest failed (rc=$rc): $(tail -n 25 <<<"$out")"
    return
  fi
  if ! python3 - "$before_secrets" "$state/secrets/guardian__guardian-secrets.json" <<'PYPRESERVE'
import json, sys
old = json.loads(sys.argv[1])["data"]
new = json.load(open(sys.argv[2]))["data"]
for k in ("guardian_seal_key", "guardian_db_password", "postgres_superuser_password", "keycloak_bootstrap_password", "guardian_database_url", "inventory_token"):
    assert old[k] == new[k], f"upgrade rotated existing secret key {k}"
PYPRESERVE
  then
    fail "upgrade did not preserve existing cluster Secret keys"
    return
  fi
  if ! grep -qF -- "--version 0.0.0-dev" "$state/helm.argv.log"; then
    fail "dev-latest upgrade did not pass --version 0.0.0-dev to helm: $(cat "$state/helm.argv.log")"
    return
  fi
  ok "k8s upgrade preserves existing cluster Secret keys byte-for-byte and deploys --version 0.0.0-dev on dev-latest"
}

# ---------------------------------------------------------------------------
# Case 10: Brokered + Cloudflare Tunnel + Origin CA + --kube-context + --chart
# ---------------------------------------------------------------------------
test_k8s_deploy_brokered_cloudflare_and_ca_secrets() {
  local dir="$WORK/k8s-deploy-2" state="$WORK/state-2" out="" rc=0
  local idp_secret="brokered-secret-\"quote\"-\$val"
  mkdir -p "$dir/secrets" "$state"
  chmod 700 "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"
  printf '%s\n' "$VALID_CF_TOKEN" > "$dir/secrets/cloudflared_token"
  chmod 600 "$dir/secrets/cloudflared_token"

  out="$(STUB_K8S_STATE="$state" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --target k8s --interactive \
      --kube-context prod-ctx --k8s-namespace sec-k8s --release hq \
      --chart "$ROOT/charts/guardian" <<ANSWERS 2>&1
cf-broker.example.gov
3
2
corp-issuer
$WORK/certs/ca.crt
uk-mod

brokered
Agency SSO
oidc-client
$idp_secret
https://idp.example.gov/auth
https://idp.example.gov/token
https://idp.example.gov/jwks
https://idp.example.gov
/admins
/managers
/users
/auditors
off
on
on
on
n
ANSWERS
  )" || rc=$?

  if [ "$rc" -ne 0 ]; then
    fail "brokered Cloudflare k8s deploy failed (rc=$rc): $(tail -n 35 <<<"$out")"
    return
  fi
  if ! python3 - "$state" "$WORK/certs/ca.crt" "$VALID_CF_TOKEN" "$idp_secret" "$dir/secrets/values.yaml" "$out" <<'PYCF'
import base64, json, os, sys
state, ca_path, cf_tok, idp_sec, vals_path, stdout_text = sys.argv[1:7]

sec = json.load(open(os.path.join(state, "secrets", "sec-k8s__hq-guardian-secrets.json")))
assert base64.b64decode(sec["data"]["agency_idp_client_secret"]).decode("utf-8") == idp_sec

cf = json.load(open(os.path.join(state, "secrets", "sec-k8s__hq-guardian-cloudflared-token.json")))
assert base64.b64decode(cf["data"]["cloudflared_token"]).decode("utf-8") == cf_tok

ca = json.load(open(os.path.join(state, "secrets", "sec-k8s__hq-guardian-origin-ca.json")))
assert base64.b64decode(ca["data"]["ca.crt"]) == open(ca_path, "rb").read()

kubectl_argv = open(os.path.join(state, "kubectl.argv.log")).read()
helm_argv = open(os.path.join(state, "helm.argv.log")).read()
vals = open(vals_path).read()

assert "--context prod-ctx" in kubectl_argv, f"missing --context prod-ctx in kubectl: {kubectl_argv}"
assert "--kube-context prod-ctx" in helm_argv, f"missing --kube-context prod-ctx in helm: {helm_argv}"
assert "charts/guardian" in helm_argv, f"missing local chart path in helm argv: {helm_argv}"
assert "cert-manager" not in helm_argv.lower() and "cert-manager" not in kubectl_argv.lower()
for s in (cf_tok, idp_sec):
    for surf in (vals, stdout_text, kubectl_argv, helm_argv):
        assert s not in surf, "secret leaked in brokered Cloudflare deploy"
PYCF
  then
    fail "brokered Cloudflare/CA Secret or context check failed"
    return
  fi
  ok "brokered + Cloudflare + Origin CA deploy reconciles all 4 Secrets via stdin with --context/--kube-context and zero leaks"
}

# ---------------------------------------------------------------------------
# Case 11: Unreachable cluster fails preflight without mutating secrets/ or cluster
# ---------------------------------------------------------------------------
test_k8s_unreachable_cluster_leaves_secrets_untouched() {
  local dir="$WORK/k8s-unreachable" state="$WORK/state-unreachable" out="" rc=0
  mkdir -p "$dir" "$state"
  cp "$ROOT/setup.sh" "$dir/"

  out="$(STUB_K8S_STATE="$state" STUB_KUBECTL_FAIL_VERSION=1 PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --target k8s --interactive --credential "$ROOT/ci/tree/guardian.credentials" <<'ANSWERS' 2>&1

guardian
guardian
down.example.gov
1

1
letsencrypt-prod
n
us-dod

standalone
off
on
on
on
n
ANSWERS
  )" || rc=$?

  if [ "$rc" -eq 0 ]; then
    fail "unreachable cluster succeeded unexpectedly"
    return
  fi
  if [ -e "$dir/secrets" ]; then
    fail "unreachable cluster created secrets/ directory"
    return
  fi
  if [ -e "$state/helm.argv.log" ] || [ -n "$(ls -A "$state/secrets" 2>/dev/null)" ]; then
    fail "unreachable cluster issued mutating kubectl/helm calls"
    return
  fi
  ok "unreachable cluster fails preflight without touching secrets/ or issuing mutating kubectl/helm calls"
}

# ---------------------------------------------------------------------------
# Case 12: Surgical update preserves custom values.yaml (ingress.annotations,
#          resources, nodeSelector, multiline loginBanner, same-indent lists)
#          and --channel dev-latest <-> latest clears 0.0.0-dev
# ---------------------------------------------------------------------------
test_k8s_preserves_custom_values_yaml() {
  local dir="$WORK/k8s-lb" out="" rc=0
  # Nest custom fields inside existing edge:/api: blocks (no duplicate top-level
  # keys), add custom top-level loginBanner (with block-scalar inline comment) +
  # nodeSelector, and convert pullSecrets to a same-indent YAML sequence.
  python3 - "$dir/secrets/values.yaml" <<'PYCUSTOM'
import sys
p = sys.argv[1]
txt = open(p, encoding="utf-8").read()
txt = txt.replace("  pullSecrets: []", "  pullSecrets:\n  - name: same-indent-cred")
txt = txt.replace(
    'edge:\n  service:\n    type: "LoadBalancer"',
    'edge:\n  service:\n    type: "LoadBalancer"\n    annotations:\n      service.beta.kubernetes.io/aws-load-balancer-scheme: internal',
)
txt = txt.replace(
    'api:\n  confluxPersistence:',
    'api:\n  resources:\n    requests:\n      cpu: 500m\n      memory: 1Gi\n  confluxPersistence:',
)
txt += """
# Operator customizations that MUST survive update runs
loginBanner:
  enabled: "true"
  title: "Custom Notice"
  text: | # inline comment on block scalar header
    Line one of notice.
    Line two of notice.

nodeSelector:
  kubernetes.io/os: linux
"""
open(p, "w", encoding="utf-8").write(txt)
PYCUSTOM

  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --no-start --non-interactive --channel latest 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "surgical update with custom values.yaml failed (rc=$rc): $(tail -n 25 <<<"$out")"
    return
  fi
  if ! grep -qF 'tag: "latest"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'K8S_CHART_VERSION=""' "$dir/secrets/k8s.env" \
     || ! grep -qF 'Line two of notice.' "$dir/secrets/values.yaml" \
     || ! grep -qF 'aws-load-balancer-scheme: internal' "$dir/secrets/values.yaml" \
     || ! grep -qF 'type: "LoadBalancer"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'cpu: 500m' "$dir/secrets/values.yaml" \
     || ! grep -qF 'kubernetes.io/os: linux' "$dir/secrets/values.yaml" \
     || ! grep -qF 'same-indent-cred' "$dir/secrets/values.yaml" \
     || ! grep -qF '# Operator customizations that MUST survive update runs' "$dir/secrets/values.yaml"; then
    fail "surgical update dropped custom values.yaml sections or failed to clear dev-latest chart version: $(cat "$dir/secrets/values.yaml")"
    return
  fi
  if ! helm_check_values "custom" "guardian-hq" "guardian-prod" "$dir/secrets/values.yaml" >/dev/null; then
    fail "surgically updated custom values.yaml failed helm lint/template"
    return
  fi

  # Also verify k8s_patch_values_yaml with 4-space indentation, inline comments
  # on parent headers, partial parent (`tls:` without `issuerRef:`), and `{}` parent.
  local pdir="$WORK/k8s-patch-edge"
  mkdir -p "$pdir/secrets"
  chmod 700 "$pdir/secrets"
  cp "$ROOT/setup.sh" "$pdir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$pdir/secrets/guardian_credential"
  cat > "$pdir/secrets/values.yaml" <<'EDGEYAML'
hostname: "patch.example.gov"
image: # container images
    namespace: "registry.internal/sec"
tls: # partial parent missing issuerRef
  embedEdgeCaForOtlp: true
secrets: {}
profile: "us-dod"
mode: "standalone"
EDGEYAML
  rc=0
  out="$(PATH="$NO_TOOLS_BIN" bash "$pdir/setup.sh" --target k8s --no-start --interactive --channel dev-latest <<'ANSWERS' 2>&1
corp-ca
ANSWERS
  )" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "patch edge-case (partial parent / {} / 4-space / comments) failed (rc=$rc): $(tail -n 25 <<<"$out")"
    return
  fi
  if [ "$(grep -c '^tls:' "$pdir/secrets/values.yaml")" -ne 1 ] \
     || [ "$(grep -c '^image:' "$pdir/secrets/values.yaml")" -ne 1 ] \
     || [ "$(grep -c '^secrets:' "$pdir/secrets/values.yaml")" -ne 1 ] \
     || ! grep -qF '    tag: "dev-latest"' "$pdir/secrets/values.yaml" \
     || ! grep -qF 'name: "corp-ca"' "$pdir/secrets/values.yaml" \
     || ! grep -qF 'embedEdgeCaForOtlp: true' "$pdir/secrets/values.yaml" \
     || ! grep -qF 'guardianCredentialExistingSecret: "guardian-credential"' "$pdir/secrets/values.yaml"; then
    fail "patch emitted duplicate top-level keys or bad indent: $(cat "$pdir/secrets/values.yaml")"
    return
  fi
  if ! helm_check_values "patchedge" "guardian" "guardian" "$pdir/secrets/values.yaml" >/dev/null; then
    fail "patched edge-case values.yaml failed helm lint/template"
    return
  fi
  ok "surgical update preserves custom YAML sections, partial/commented/{}/4-space parents, multiline block scalars, and same-indent lists"
}

# ---------------------------------------------------------------------------
# Case 13: Non-NotFound kubectl get secret failure refuses to rotate live keys
# ---------------------------------------------------------------------------
test_k8s_kubectl_get_secret_error_refuses_rotation() {
  local dir="$WORK/k8s-deploy-1" state="$WORK/state-1" out="" rc=0
  local before_sec before_vals
  before_sec="$(sha256sum "$state/secrets/guardian__guardian-secrets.json" | awk '{print $1}')"
  before_vals="$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')"

  out="$(STUB_K8S_STATE="$state" STUB_KUBECTL_FAIL_GET_SECRET=1 PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --non-interactive --tag 20261217-231624 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ]; then
    fail "kubectl get secret Forbidden error did not abort setup.sh"
    return
  fi
  if [ "$(sha256sum "$state/secrets/guardian__guardian-secrets.json" | awk '{print $1}')" != "$before_sec" ] \
     || [ "$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')" != "$before_vals" ]; then
    fail "kubectl get secret error mutated cluster Secret or values.yaml"
    return
  fi
  ok "kubectl get secret RBAC/API error fails fast in preflight without rotating live keys or mutating secrets/"
}

# ---------------------------------------------------------------------------
# Case 14: --force backs up existing cluster Secret (0600) before regenerating
# ---------------------------------------------------------------------------
test_k8s_force_backs_up_cluster_secret() {
  local dir="$WORK/k8s-deploy-1" state="$WORK/state-1" out="" rc=0
  local before_sec
  before_sec="$(cat "$state/secrets/guardian__guardian-secrets.json")"

  out="$(STUB_K8S_STATE="$state" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --target k8s --force --interactive <<'ANSWERS' 2>&1

guardian
guardian
deploy1.example.gov
1

1
letsencrypt-prod
n
us-dod

standalone
off
on
on
on
n
ANSWERS
  )" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "k8s --force deploy failed (rc=$rc): $(tail -n 30 <<<"$out")"
    return
  fi
  local bak_file
  bak_file="$(find "$dir/secrets" -maxdepth 1 -name 'guardian-secrets.*.json.bak' | head -n 1)"
  if [ -z "$bak_file" ] || [ "$(stat -c '%a' "$bak_file")" != "600" ]; then
    fail "--force did not write 0600 backup of existing cluster Secret"
    return
  fi
  if [ "$(cat "$bak_file")" != "$before_sec" ]; then
    fail "--force backup contents did not match prior cluster Secret"
    return
  fi
  if [ "$(cat "$state/secrets/guardian__guardian-secrets.json")" = "$before_sec" ]; then
    fail "--force did not regenerate internal credentials Secret"
    return
  fi
  if ! grep -qF 'regenerated under --force' <<<"$out" || grep -qF 'existing keys preserved' <<<"$out"; then
    fail "--force printed inaccurate Secret reconciliation message"
    return
  fi
  ok "--force backs up existing cluster Secret (0600 .json.bak), regenerates keys, and logs accurately"
}

# ---------------------------------------------------------------------------
# Case 15: --no-start invokes ZERO kubectl/helm commands & --values resolves $PWD
# ---------------------------------------------------------------------------
test_k8s_no_start_zero_cluster_calls_and_values_pwd() {
  local dir="$WORK/k8s-nostart-pwd" caller_cwd="$WORK/caller-cwd" state="$WORK/state-nostart" out="" rc=0
  mkdir -p "$dir/secrets" "$caller_cwd" "$state"
  chmod 700 "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"

  out="$(cd "$caller_cwd" && STUB_K8S_STATE="$state" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --target k8s --no-start --interactive --values ./custom/my-vals.yaml <<'ANSWERS' 2>&1

guardian
guardian
nostart.example.gov
1

3
existing-edge-tls

us-dod

standalone
off
on
on
on
n
ANSWERS
  )" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "--no-start with --values failed (rc=$rc): $(tail -n 25 <<<"$out")"
    return
  fi
  if [ ! -f "$caller_cwd/custom/my-vals.yaml" ] || [ -f "$dir/custom/my-vals.yaml" ]; then
    fail "--values ./custom/my-vals.yaml did not resolve relative to caller PWD"
    return
  fi
  if [ -e "$state/kubectl.argv.log" ] || [ -e "$state/helm.argv.log" ]; then
    fail "--no-start invoked kubectl or helm unexpectedly"
    return
  fi
  if ! grep -qF 'existingSecret: "existing-edge-tls"' "$caller_cwd/custom/my-vals.yaml"; then
    fail "TLS option 3 did not write tls.existingSecret"
    return
  fi
  if ! helm_check_values "existingtls" "guardian" "guardian" "$caller_cwd/custom/my-vals.yaml" >/dev/null; then
    fail "existingSecret values.yaml failed helm lint/template"
    return
  fi
  ok "--no-start invokes zero kubectl/helm calls, resolves --values relative to PWD, and supports tls.existingSecret"
}

# ---------------------------------------------------------------------------
# Case 16: OTLP CA Secret, namespace-scoped RBAC, --skip-build, --chart-version,
#          Helm v2 refusal, ambiguous .env+values.yaml, and brokered preflight
# ---------------------------------------------------------------------------
test_k8s_extra_limits_and_edge_cases() {
  local dir="$WORK/k8s-edge" state="$WORK/state-edge" out="" rc=0
  mkdir -p "$dir/secrets" "$state"
  chmod 700 "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"

  # 16a. Namespace-scoped RBAC (get namespace Forbidden) + OTLP CA Secret + --chart-version
  out="$(STUB_K8S_STATE="$state" STUB_KUBECTL_NS_FORBIDDEN=1 PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --target k8s --interactive --chart-version 0.1.20261217231624 <<ANSWERS 2>&1

precreated-ns
guardian
edge.example.gov
1

1
corp-ca
y
n
$WORK/certs/ca.crt
us-dod

standalone
off
on
on
on
n
ANSWERS
  )" || rc=$?
  if [ "$rc" -ne 0 ] \
     || [ ! -f "$state/secrets/precreated-ns__guardian-otlp-ca.json" ] \
     || ! grep -qF -- "--version 0.1.20261217231624" "$state/helm.argv.log"; then
    fail "namespace-scoped RBAC + OTLP CA Secret + --chart-version failed (rc=$rc): $(tail -n 25 <<<"$out")"
    return
  fi

  # 16b. --skip-build refuses OCI chart without local --chart, preserving existing secrets/.
  local before_vals
  before_vals="$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')"
  rc=0
  out="$(STUB_K8S_STATE="$state" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --non-interactive --skip-build 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] || [ "$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')" != "$before_vals" ]; then
    fail "--skip-build with OCI chart did not fail cleanly preserving secrets/"
    return
  fi

  # 16c. Helm v2 refusal leaves existing secrets/ untouched.
  rc=0
  out="$(STUB_K8S_STATE="$state" STUB_HELM_VERSION="v2.17.0" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$dir/setup.sh" --non-interactive --tag 20261217-999999 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] || [ "$(sha256sum "$dir/secrets/values.yaml" | awk '{print $1}')" != "$before_vals" ]; then
    fail "Helm v2 was not refused cleanly before mutating secrets/"
    return
  fi

  # 16d. Ambiguous state (both secrets/.env and secrets/values.yaml) fails fast in --non-interactive.
  : > "$dir/secrets/.env"
  rc=0
  out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --no-start --non-interactive 2>&1)" || rc=$?
  rm -f "$dir/secrets/.env"
  if [ "$rc" -eq 0 ] || ! grep -qF -- "--target docker or --target k8s" <<<"$out"; then
    fail "ambiguous .env + values.yaml did not fail fast in --non-interactive: $out"
    return
  fi

  # 16e. Brokered deploy without agency_idp_client_secret (or with newline-only
  #      file) fails in preflight BEFORE mutating secrets/ or cluster.
  local bdir="$WORK/k8s-broker-missing" bstate="$WORK/state-broker-missing"
  mkdir -p "$bdir/secrets" "$bstate"
  chmod 700 "$bdir/secrets"
  cp "$ROOT/setup.sh" "$bdir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$bdir/secrets/guardian_credential"
  cp "$WORK/k8s-brokered/secrets/values.yaml" "$bdir/secrets/values.yaml"
  printf '\n' > "$bdir/secrets/agency_idp_client_secret"
  chmod 600 "$bdir/secrets/agency_idp_client_secret"
  local b_before
  b_before="$(sha256sum "$bdir/secrets/values.yaml" | awk '{print $1}')"
  rc=0
  out="$(STUB_K8S_STATE="$bstate" PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$bdir/setup.sh" --target k8s --non-interactive --tag 20261217-111111 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] \
     || [ "$(sha256sum "$bdir/secrets/values.yaml" | awk '{print $1}')" != "$b_before" ] \
     || { [ -f "$bstate/helm.argv.log" ] && grep -qF 'upgrade' "$bstate/helm.argv.log"; } \
     || [ -n "$(ls -A "$bstate/secrets" 2>/dev/null)" ]; then
    fail "brokered newline-only agency_idp_client_secret did not fail cleanly in preflight: $out"
    return
  fi

  # 16f. kubectl stderr warning on `get namespace --ignore-not-found` must NOT
  #      trick setup.sh into skipping `create namespace` on a fresh install.
  local wdir="$WORK/k8s-ns-warn" wstate="$WORK/state-ns-warn"
  mkdir -p "$wdir/secrets" "$wstate"
  chmod 700 "$wdir/secrets"
  cp "$ROOT/setup.sh" "$wdir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$wdir/secrets/guardian_credential"
  cp "$WORK/k8s-deploy-1/secrets/values.yaml" "$wdir/secrets/values.yaml"
  rc=0
  out="$(STUB_K8S_STATE="$wstate" STUB_KUBECTL_NS_WARN=1 PATH="$STUB_K8S_BIN:$NO_TOOLS_BIN" \
    bash "$wdir/setup.sh" --target k8s --non-interactive --k8s-namespace fresh-warn-ns 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] || [ ! -f "$wstate/namespaces/fresh-warn-ns" ]; then
    fail "kubectl stderr warning on get namespace prevented create namespace (rc=$rc): $(tail -n 20 <<<"$out")"
    return
  fi

  # 16g. Brokered update mode validates all 11 required brokered fields (including groupAdmin).
  local gdir="$WORK/k8s-broker-group"
  mkdir -p "$gdir/secrets"
  chmod 700 "$gdir/secrets"
  cp "$ROOT/setup.sh" "$gdir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$gdir/secrets/guardian_credential"
  sed 's|groupAdmin: "/admins"|groupAdmin: ""|' "$WORK/k8s-brokered/secrets/values.yaml" > "$gdir/secrets/values.yaml"
  chmod 600 "$gdir/secrets/values.yaml"
  rc=0
  out="$(PATH="$NO_TOOLS_BIN" bash "$gdir/setup.sh" --target k8s --no-start --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] || ! grep -qF "brokered.groupAdmin" <<<"$out"; then
    fail "brokered update mode did not reject empty brokered.groupAdmin (rc=$rc): $out"
    return
  fi

  ok "OTLP CA Secret, namespace-scoped RBAC, stderr warning safety, --chart-version, --skip-build, Helm v2, ambiguous-state, and brokered preflight verified"
}

test_help_documents_k8s
test_flag_guards
test_k8s_preflight_no_docker
test_k8s_interactive_standalone_lb
test_k8s_brokered_ingress_issuer_advanced
test_k8s_cloudflare_tunnel
test_k8s_update_and_non_interactive
test_k8s_deploy_creates_secrets_and_runs_helm_standalone
test_k8s_upgrade_preserves_cluster_secrets_and_dev_channel
test_k8s_deploy_brokered_cloudflare_and_ca_secrets
test_k8s_unreachable_cluster_leaves_secrets_untouched
test_k8s_preserves_custom_values_yaml
test_k8s_kubectl_get_secret_error_refuses_rotation
test_k8s_force_backs_up_cluster_secret
test_k8s_no_start_zero_cluster_calls_and_values_pwd
test_k8s_extra_limits_and_edge_cases

[ "$failed" -eq 0 ] || { echo "setup-k8s: FAILED" >&2; exit 1; }
echo "setup-k8s: all checks passed"
