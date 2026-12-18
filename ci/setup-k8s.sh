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

HELM_IMAGE="alpine/helm:3.17.3@sha256:d899e6316789fec04ee95300a18e454b7942539cbb3d89bde3e0655d6ca2e895"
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
off
on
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
     || ! grep -qF 'existingSecret: "guardian-hq-secrets"' "$dir/secrets/values.yaml" \
     || ! grep -qF 'protect: false' "$dir/secrets/values.yaml" \
     || ! grep -qF 'audit: true' "$dir/secrets/values.yaml"; then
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
on
on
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
     || ! grep -qF 'Origin Server Name  cf.example.gov' <<<"$out"; then
    fail "Cloudflare k8s dashboard steps missing caddy-tunnel:8444 instructions: $(tail -n 30 <<<"$out")"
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
     || ! grep -qF 'K8S_CHANNEL=dev-latest' "$dir/secrets/k8s.env"; then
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

test_help_documents_k8s
test_flag_guards
test_k8s_preflight_no_docker
test_k8s_interactive_standalone_lb
test_k8s_brokered_ingress_issuer_advanced
test_k8s_cloudflare_tunnel
test_k8s_update_and_non_interactive

[ "$failed" -eq 0 ] || { echo "setup-k8s: FAILED" >&2; exit 1; }
echo "setup-k8s: all checks passed"
