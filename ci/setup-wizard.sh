#!/usr/bin/env bash
#
# Verifies setup.sh's intelligent standalone installer, first-install wizard,
# update mode, and CLI/flag guards:
#
#   ci/setup-wizard.sh
#
# Uses a stubbed docker (returning exit 99 at `docker volume`/`docker run` after
# preflight, secrets/.env, secrets/, and PKI complete) so every passing case
# asserts exact exit code 99 rather than masking failures with `|| true`.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Generate a self-signed test CA + leaf cert for own TLS wizard tests.
mkdir -p "$WORK/certs"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes \
  -keyout "$WORK/certs/ca.key" -out "$WORK/certs/ca.crt" -days 365 \
  -subj "/CN=Wizard Test CA" -addext "basicConstraints=critical,CA:TRUE" >/dev/null 2>&1
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes \
  -keyout "$WORK/certs/server.key" -out "$WORK/certs/server.csr" \
  -subj "/CN=wizard.example.gov" >/dev/null 2>&1
openssl x509 -req -in "$WORK/certs/server.csr" \
  -CA "$WORK/certs/ca.crt" -CAkey "$WORK/certs/ca.key" -CAcreateserial \
  -out "$WORK/certs/server.crt" -days 365 \
  -extfile <(printf 'subjectAltName=DNS:wizard.example.gov\n') >/dev/null 2>&1

VALID_CF_TOKEN="$(python3 -c 'import base64,json; print(base64.b64encode(json.dumps({"a":"acct","t":"tun","s":"sec"}).encode()).decode())')"

# Prepare a fake deploy bundle directory that the stubbed `docker cp` serves,
# matching deploy/Dockerfile's exact /deploy layout.
mkdir -p "$WORK/bundle/profiles" "$WORK/bundle/keycloak/realms"
cp "$ROOT/docker-compose.yml" "$ROOT/.env.example" "$WORK/bundle/"
cp "$ROOT"/profiles/*.env "$WORK/bundle/profiles/"
cp "$ROOT"/keycloak/realms/*.json "$WORK/bundle/keycloak/realms/"

# Stub docker:
#   - STUB_BUNDLE_DIR overrides which bundle directory `docker cp` serves
#   - STUB_MISSING_IMAGE (substring) makes `docker image inspect` fail for that image
#   - STUB_API_CHANNEL overrides CONFLUX_CHANNEL returned by `docker image inspect`
#   - Stops at `docker volume` / `docker run` with exit 99 (distinct from setup.sh die=1)
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<STUB
#!/usr/bin/env bash
case "\${1:-}" in
  info) exit 0 ;;
  version) echo "27.0.0"; exit 0 ;;
  pull) exit 0 ;;
  create) echo "stub-bundle-cid"; exit 0 ;;
  cp)
    dest="\${3:?}"
    mkdir -p "\$dest"
    cp -a "\${STUB_BUNDLE_DIR:-${WORK}/bundle}/." "\$dest/"
    exit 0 ;;
  rm) exit 0 ;;
  image)
    if [ "\${2:-}" = "inspect" ]; then
      img="\${*: -1}"
      if [ -n "\${STUB_MISSING_IMAGE:-}" ] && [[ "\$img" == *"\$STUB_MISSING_IMAGE"* ]]; then
        exit 1
      fi
      if [[ "\$*" == *"--format"* ]]; then
        echo "CONFLUX_CHANNEL=\${STUB_API_CHANNEL:-latest}"
      fi
      exit 0
    fi
    exit 0 ;;
  compose)
    case "\${2:-}" in
      version) echo "Docker Compose version v2.30.0"; exit 0 ;;
      config)
        if [ "\${3:-}" = "--images" ]; then
          ns="\${GUARDIAN_IMAGE_NAMESPACE:-ghcr.io/veil-net/guardian}"
          tag="\${GUARDIAN_IMAGE_TAG:-latest}"
          for svc in postgres keycloak api collector prometheus app mcp caddy; do
            echo "\${ns}/\${svc}:\${tag}"
          done
          exit 0
        fi
        exit 0 ;;
      *) exit 99 ;;
    esac ;;
  volume|run)
    if [ "\${STUB_ALLOW_NO_START:-0}" = "1" ]; then
      for _a in "\$@"; do
        case "\$_a" in
          *:/work)
            mkdir -p "\${_a%:/work}"
            printf 'stub\n' > "\${_a%:/work}/keycloak.bcfks"
            printf 'stub\n' > "\${_a%:/work}/truststore.bcfks"
            printf 'stub\n' > "\${_a%:/work}/truststore.p12"
            ;;
        esac
      done
      exit 0
    fi
    exit 99 ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$WORK/bin/docker"

failed=0
ok()   { echo "ok    $*"; }
fail() { echo "FAIL  $*" >&2; failed=1; }

env_val() {
  local file="$1" key="$2"
  # Parse through setup.sh's compose-style rules (strips outer quotes and inline comments).
  python3 - "$file" "$key" <<'PY'
import re, sys
path, want = sys.argv[1:3]
val = ""
def unescape_dq(s):
    out, i = [], 0
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s) and s[i + 1] in ("\"", "\\", "$"):
            out.append(s[i + 1])
            i += 2
            continue
        out.append(s[i])
        i += 1
    return "".join(out)

for raw in open(path, encoding="utf-8").read().splitlines():
    m = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$", raw)
    if not m or m.group(1) != want:
        continue
    v = m.group(2)
    vr = v.rstrip()
    if vr.startswith('"') and vr.endswith('"') and len(vr) >= 2:
        v = unescape_dq(vr[1:-1])
    elif vr.startswith("'") and vr.endswith("'") and len(vr) >= 2:
        v = vr[1:-1]
    else:
        v = re.split(r"[ \t]#", v, maxsplit=1)[0].rstrip()
    val = v
print(val, end="")
PY
}

# run_setup_expect_99 OUT_VAR DIR [ARGS...] (reads stdin for wizard)
# Expects setup.sh to pass all preflight, settings, secrets, and PKI steps and
# hit the stubbed `docker volume` boundary (exit 99).
run_setup_expect_99() {
  local -n _res_out="$1"
  local dir="$2"
  shift 2
  local rc=0
  _res_out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" "$@" 2>&1)" || rc=$?
  [ "$rc" -eq 99 ] && return 0
  return 1
}

# cloudflare_steps_named OUTPUT HOST -- the dashboard steps name every value
# the tunnel's public hostname needs, filled in for HOST.
cloudflare_steps_named() {
  local out="$1" host="$2" want
  for want in "In the Cloudflare dashboard" "Add a public hostname: ${host}" \
      "HTTPS  caddy:8444" "Origin Server Name  ${host}" "CA Pool             /etc/cloudflared/ca/ca.crt" \
      "HTTP2 connection    On" "No TLS Verify       Off" "Network: turn gRPC on" \
      "Minimum TLS Version       TLS 1.2" "Always Use HTTPS          On" \
      "HSTS                      On" \
      "http.host eq \"${host}\" and not (cf.edge.server_port in {80 443})" \
      "cf.edge.server_port ne 443" \
      "/auth/realms/*/login-actions/authenticate" \
      "/auth/realms/*/protocol/openid-connect/token" "/oauth/token" \
      "/auth/admin*" "/auth/realms/master*"; do
    grep -qF -- "$want" <<<"$out" || { echo "missing: $want" >&2; return 1; }
  done
}

# run_first_install DIR HOST [PROFILE=us-dod] [EXTRA_ARGS...]
run_first_install() {
  local dir="$1" host="$2" prof="${3:-us-dod}"
  shift $(( $# >= 3 ? 3 : $# ))
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"
  local out=""
  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    "$@" <<ANSWERS; then
$host
4

0.0.0.0
$prof

standalone
off



n
ANSWERS
    fail "helper run_first_install failed in $dir; output: $(tail -n 25 <<<"$out")"
    return 1
  fi
}

# ---------------------------------------------------------------------------
# Case 1: Standalone first install (ONLY setup.sh + --credential, no repo!)
# ---------------------------------------------------------------------------
test_standalone_first_install() {
  local dir="$WORK/standalone-1" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  if ! run_setup_expect_99 out "$dir" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS'; then
1
guardian.example.gov
4

0.0.0.0
au-ism
OFFICIAL: Sensitive
standalone
off
off
on
on
n
ANSWERS
    fail "standalone first install did not reach volume boundary (expected rc=99); output: $(tail -n 25 <<<"$out")"
    return
  fi

  if [ ! -f "$dir/docker-compose.yml" ] || [ ! -d "$dir/.guardian/profiles" ] || [ ! -d "$dir/.guardian/keycloak/realms" ]; then
    fail "standalone first install did not extract docker-compose.yml and .guardian/ templates"
    return
  fi
  if grep -qE '^    build:' "$dir/docker-compose.yml"; then
    fail "standalone docker-compose.yml still contains service build: blocks"
    return
  fi
  if [ "$(stat -c '%a' "$dir/secrets")" != "700" ] \
     || [ "$(stat -c '%a' "$dir/secrets/.env")" != "600" ] \
     || [ "$(stat -c '%a' "$dir/secrets/guardian_credential")" != "444" ]; then
    fail "unexpected permissions: secrets=$(stat -c '%a' "$dir/secrets") .env=$(stat -c '%a' "$dir/secrets/.env") cred=$(stat -c '%a' "$dir/secrets/guardian_credential")"
    return
  fi
  if ! cmp -s "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"; then
    fail "standalone first install did not install secrets/guardian_credential"
    return
  fi
  local node_base_count
  node_base_count="$(grep -c '^NODE_BASE=' "$dir/secrets/.env")"
  if [ "$node_base_count" -ne 1 ]; then
    fail "expected exactly 1 NODE_BASE= line in secrets/.env, found ${node_base_count}"
    return
  fi
  local host prof mode tls upd mark
  host="$(env_val "$dir/secrets/.env" GUARDIAN_HOST)"
  prof="$(env_val "$dir/secrets/.env" GUARDIAN_PROFILE)"
  mode="$(env_val "$dir/secrets/.env" GUARDIAN_MODE)"
  tls="$(env_val "$dir/secrets/.env" GUARDIAN_TLS)"
  upd="$(env_val "$dir/secrets/.env" GUARDIAN_CONFLUX_UPDATES)"
  mark="$(env_val "$dir/secrets/.env" GUARDIAN_REPORT_MARKING)"
  if [ "$host" = "guardian.example.gov" ] && [ "$prof" = "au-ism" ] && [ "$mode" = "standalone" ] \
     && [ "$tls" = "internal" ] && [ "$upd" = "off" ] && [ "$mark" = "OFFICIAL: Sensitive" ]; then
    ok "standalone first install extracts stripped compose & bundle, enforces modes (700/600/444), no duplicate NODE_BASE="
  else
    fail "standalone first install wrote wrong settings: host='$host' prof='$prof' mode='$mode' tls='$tls' upd='$upd' mark='$mark'"
  fi
  # Protect off, Audit on, and Data on, as answered.
  local protect audit data
  protect="$(env_val "$dir/secrets/.env" GUARDIAN_PROTECT)"
  audit="$(env_val "$dir/secrets/.env" GUARDIAN_AUDIT)"
  data="$(env_val "$dir/secrets/.env" GUARDIAN_DATA)"
  if [ "$protect" = off ] && [ "$audit" = on ] && [ "$data" = on ]; then
    ok "the wizard asks whether the console shows Protect, Audit and Data, and writes the answers"
  else
    fail "the console's products were not written as answered: GUARDIAN_PROTECT='$protect' GUARDIAN_AUDIT='$audit' GUARDIAN_DATA='$data'"
  fi
}

# ---------------------------------------------------------------------------
# Case 2: Invalid inputs are rejected and re-prompted without aborting
# ---------------------------------------------------------------------------
test_reprompt_on_invalid() {
  local dir="$WORK/reprompt" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"
  printf 'not a credential\n' > "$WORK/bad.cred"

  if ! run_setup_expect_99 out "$dir" \
    --no-start --interactive \
    <<ANSWERS; then
not-a-target
1
$WORK
$WORK/bad.cred
$ROOT/ci/tree/guardian.credentials
https://bad/host
reprompt.example.gov
direct
5
4

0.0.0.0
bad-profile
uk-mod

standalone
off



n
ANSWERS
    fail "wizard did not recover from invalid inputs; output: $(tail -n 30 <<<"$out")"
    return
  fi

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "reprompt.example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_PROFILE)" = "uk-mod" ]; then
    ok "wizard re-prompts cleanly on directory path, bad credential, host, how it is reached, and profile"
  else
    fail "wizard wrote unexpected values after re-prompting"
  fi
}

# ---------------------------------------------------------------------------
# Case 3: Brokered mode + special chars (.env quoting round-trip)
# ---------------------------------------------------------------------------
test_brokered_and_env_quoting() {
  local dir="$WORK/brokered" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS'; then
broker.example.gov
4

0.0.0.0
us-dod
#1 OFFICIAL $TEAM
brokered
Agency #2 SSO\
guardian-client
a'b"c $SECRET #keep-me\
https://idp.example.gov/auth
https://idp.example.gov/token
https://idp.example.gov/jwks
https://idp.example.gov
ADMINS
MANAGERS
USERS
AUDITORS
off



n
ANSWERS
    fail "brokered wizard failed; output: $(tail -n 30 <<<"$out")"
    return
  fi

  # Re-run in update mode with empty stdin: quoted values must round-trip cleanly!
  local upd_out=""
  if ! run_setup_expect_99 upd_out "$dir" --no-start --interactive </dev/null; then
    fail "update re-run after special-char brokered install failed; output: $(tail -n 25 <<<"$upd_out")"
    return
  fi

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_MODE)" = "brokered" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_REPORT_MARKING)" = '#1 OFFICIAL $TEAM' ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_IDP_DISPLAY_NAME)" = 'Agency #2 SSO\' ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_IDP_CLIENT_SECRET)" = 'a'\''b"c $SECRET #keep-me\' ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_GROUP_AUDITOR)" = "AUDITORS" ]; then
    ok "brokered wizard collects all 11 agency fields and quotes '#'-prefixed, '\$VAR', trailing '\\', and mixed-quote values cleanly across round-trip"
  else
    fail "brokered/quoting round-trip mismatch: mark='$(env_val "$dir/secrets/.env" GUARDIAN_REPORT_MARKING)' disp='$(env_val "$dir/secrets/.env" AGENCY_IDP_DISPLAY_NAME)' sec='$(env_val "$dir/secrets/.env" AGENCY_IDP_CLIENT_SECRET)'"
  fi
}

# ---------------------------------------------------------------------------
# Case 4: Cloudflare IP->invalid->DNS recovery + tunnel token, the stack's own
# CA behind it, and the dashboard steps on this run and every later one
# ---------------------------------------------------------------------------
test_cloudflare_recovery_and_stack_ca() {
  local dir="$WORK/cf-own" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<ANSWERS; then
10.0.0.5
1
https://bad/host
10.0.0.6
wizard.example.gov
not-a-valid-token
$VALID_CF_TOKEN
127.0.0.1
us-dod

standalone
off



n
ANSWERS
    fail "cloudflare with the stack's own CA failed; output: $(tail -n 30 <<<"$out")"
    return
  fi

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "wizard.example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_INGRESS)" = "cloudflare" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS)" = "internal" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_BIND_ADDR)" = "127.0.0.1" ] \
     && [ "$(stat -c '%a' "$dir/secrets/cloudflared_token")" = "444" ] \
     && [ "$(cat "$dir/secrets/cloudflared_token")" = "$VALID_CF_TOKEN" ]; then
    ok "cloudflare IP->bad->DNS re-prompt loop, tunnel token (0444), the stack's own CA without asking"
  else
    fail "cloudflare wrote wrong settings"
    return
  fi
  if cloudflare_steps_named "$out" wizard.example.gov \
     && [ "$(grep -c 'In the Cloudflare dashboard' <<<"$out")" = 1 ]; then
    ok "choosing Cloudflare prints the dashboard steps, filled in for the host, once"
  else
    fail "the Cloudflare dashboard steps are missing a value; output: $(tail -n 40 <<<"$out")"
  fi

  # Every later run in Cloudflare mode prints them again, and asks nothing.
  local upd=""
  if run_setup_expect_99 upd "$dir" --no-start --interactive </dev/null \
     && cloudflare_steps_named "$upd" wizard.example.gov; then
    ok "a later run in Cloudflare mode prints the dashboard steps again"
  else
    fail "a later run in Cloudflare mode did not print the dashboard steps; output: $(tail -n 40 <<<"$upd")"
  fi
}

# ---------------------------------------------------------------------------
# Case 5: ACME TLS + advanced settings (including delegation=2 boundary)
# ---------------------------------------------------------------------------
test_acme_and_advanced_lifetimes() {
  local dir="$WORK/acme-adv" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS'; then
192.0.2.7
2
acme.example.gov

ops@example.gov
0.0.0.0
us-dod

standalone
off



y
1
1
2
1
off
custom-bootstrap
warn
ANSWERS
    fail "ACME + advanced lifetimes wizard failed; output: $(tail -n 30 <<<"$out")"
    return
  fi

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS)" = "acme" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_INGRESS)" = "direct" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "acme.example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_ACME_EMAIL)" = "ops@example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_NODE_CREDENTIAL_DAYS)" = "1" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_DELEGATION_DAYS)" = "2" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_RENEWAL_LEAD_DAYS)" = "1" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_CONSOLE_CONTROL)" = "off" ] \
     && [ "$(env_val "$dir/secrets/.env" KC_BOOTSTRAP_ADMIN_USERNAME)" = "custom-bootstrap" ]; then
    ok "Let's Encrypt asks a DNS name for an IP host and the expiry email; ACME TLS and advanced settings (including node=1, delegation=2, lead=1 boundary) verified"
  else
    fail "ACME/advanced settings mismatch"
  fi
}

# ---------------------------------------------------------------------------
# Case 6: CLI flag guards (--build, --conflux, --skip-build, --tag, --namespace, FIPS)
# ---------------------------------------------------------------------------
test_cli_and_standalone_guards() {
  local dir="$WORK/guards"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  local out1 out2 out3 out4 out5 out6 rc
  rc=0; out1="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --build --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qF "repository checkout" <<<"$out1" || { fail "standalone did not refuse --build: $out1"; return; }

  rc=0; out2="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --conflux "$ROOT/ci/setup-channel.sh" --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qF "repository checkout" <<<"$out2" || { fail "standalone did not refuse --conflux: $out2"; return; }

  rc=0; out3="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --build --skip-build --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qF "cannot be combined" <<<"$out3" || { fail "did not refuse --build --skip-build: $out3"; return; }

  rc=0; out4="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --tag 'bad tag!' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qF "valid image tag" <<<"$out4" || { fail "did not refuse invalid --tag: $out4"; return; }

  rc=0; out5="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --namespace 'UPPER/Bad' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qF "valid image namespace" <<<"$out5" || { fail "did not refuse invalid --namespace: $out5"; return; }

  # Standalone FIPS NODE_BASE must be refused even with --no-start, leaving secrets/ untouched!
  run_first_install "$dir" "fips.example.gov" || return
  rc=0; out6="$(PATH="$WORK/bin:$PATH" NODE_BASE="registry.example/node-fips:24.24.0" bash "$dir/setup.sh" --no-start --non-interactive 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qF "repository checkout" <<<"$out6" || { fail "standalone did not refuse FIPS NODE_BASE under --no-start (rc=$rc): $out6"; return; }

  ok "standalone and CLI guards refuse --build, --conflux, --build+--skip-build, bad --tag/--namespace, and FIPS NODE_BASE"
}

# ---------------------------------------------------------------------------
# Case 7: Deferred disk writes -- failed preflight leaves secrets/ untouched
# ---------------------------------------------------------------------------
test_preflight_failure_leaves_secrets_untouched() {
  local dir="$WORK/preflight-clean"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  local out rc=0
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --non-interactive --credential "$ROOT/ci/tree/guardian.credentials" 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] && [ ! -e "$dir/secrets" ]; then
    ok "failed preflight with --credential leaves secrets/ completely untouched (not created)"
  else
    fail "failed preflight mutated secrets/ (rc=$rc, exists=$(test -e "$dir/secrets" && echo yes || echo no)): $(tail -n 15 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 8: Repo checkout first install leaves .env.example clean
# ---------------------------------------------------------------------------
test_repo_leaves_env_example_clean() {
  local dir="$WORK/repo-clean" out=""
  rm -rf "$dir"
  mkdir -p "$dir/api" "$dir/profiles" "$dir/keycloak/realms"
  : > "$dir/api/Dockerfile"
  cp "$ROOT/setup.sh" "$ROOT/.env.example" "$ROOT/docker-compose.yml" "$dir/"
  cp "$ROOT"/profiles/*.env "$dir/profiles/"
  cp "$ROOT"/keycloak/realms/*.json "$dir/keycloak/realms/"

  local before after
  before="$(sha256sum "$dir/.env.example" | awk '{print $1}')"
  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS'; then
repo.example.gov
4

0.0.0.0
us-dod

standalone
off



n
ANSWERS
    fail "repo checkout first install failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  after="$(sha256sum "$dir/.env.example" | awk '{print $1}')"
  if [ "$before" = "$after" ] && [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "repo.example.gov" ]; then
    ok "repo checkout first install writes secrets/.env without modifying .env.example"
  else
    fail "repo checkout first install modified .env.example or wrote wrong GUARDIAN_HOST"
  fi
}

# ---------------------------------------------------------------------------
# Case 9: Update mode with complete secrets/ prompts nothing & preserves secrets
# ---------------------------------------------------------------------------
test_update_complete_no_prompts() {
  local dir="$WORK/upd-complete" out=""
  run_first_install "$dir" "update.example.gov" || return

  local seal_before env_before
  seal_before="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"
  env_before="$(sha256sum "$dir/secrets/.env" | awk '{print $1}')"

  if ! run_setup_expect_99 out "$dir" --no-start --interactive </dev/null; then
    fail "update mode on complete secrets/ failed; output: $(tail -n 25 <<<"$out")"
    return
  fi

  local seal_after env_after
  seal_after="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"
  env_after="$(sha256sum "$dir/secrets/.env" | awk '{print $1}')"
  if [ "$seal_before" = "$seal_after" ] && [ "$env_before" = "$env_after" ] \
     && grep -qF "configuration is complete" <<<"$out"; then
    ok "update mode with complete secrets/ prompts nothing and preserves secrets/.env and secrets byte-for-byte"
  else
    fail "update mode on complete secrets/ unexpectedly mutated secrets"
  fi
}

# ---------------------------------------------------------------------------
# Case 10: Update mode asks ONLY for missing/invalid settings, files, and new template keys
# ---------------------------------------------------------------------------
test_update_missing_invalid_and_new_template_key() {
  local dir="$WORK/upd-missing" out=""
  run_first_install "$dir" "updmiss.example.gov" "au-ism" || return

  local seal_before
  seal_before="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"

  # Inject a new active template setting into a custom bundle copy
  local bundle2="$WORK/bundle-newkey"
  rm -rf "$bundle2"
  cp -a "$WORK/bundle" "$bundle2"
  printf '\nGUARDIAN_NEW_TEMPLATE_KEY=default-from-release\n' >> "$bundle2/.env.example"

  # Corrupt/remove specific items in secrets/.env and remove credential:
  #  - missing secrets/guardian_credential
  #  - switched GUARDIAN_INGRESS=cloudflare without cloudflared_token
  #  - invalid GUARDIAN_DELEGATION_DAYS=30 (< NODE_CREDENTIAL_DAYS=90)
  #  - missing GUARDIAN_RENEWAL_LEAD_DAYS
  #  - invalid GUARDIAN_CONSOLE_CONTROL=maybe
  #  - switched GUARDIAN_MODE=brokered with AGENCY_GROUP_AUDITOR missing
  rm -f "$dir/secrets/guardian_credential"
  python3 - "$dir/secrets/.env" <<'PY'
import sys
p = sys.argv[1]
lines = open(p, encoding="utf-8").read().splitlines()
out = []
for l in lines:
    if l.startswith("GUARDIAN_INGRESS="):
        out.append("GUARDIAN_INGRESS=cloudflare")
    elif l.startswith("GUARDIAN_DELEGATION_DAYS="):
        out.append("GUARDIAN_DELEGATION_DAYS=30")
    elif l.startswith("GUARDIAN_RENEWAL_LEAD_DAYS="):
        continue
    elif l.startswith("GUARDIAN_MODE="):
        out.append("GUARDIAN_MODE=brokered")
    else:
        out.append(l)
out.extend([
    "GUARDIAN_CONSOLE_CONTROL=maybe",
    "AGENCY_IDP_DISPLAY_NAME=Agency SSO",
    "AGENCY_IDP_CLIENT_ID=cid",
    "AGENCY_IDP_CLIENT_SECRET=csec",
    "AGENCY_IDP_AUTH_URL=https://idp.example.gov/auth",
    "AGENCY_IDP_TOKEN_URL=https://idp.example.gov/token",
    "AGENCY_IDP_JWKS_URL=https://idp.example.gov/jwks",
    "AGENCY_IDP_ISSUER=https://idp.example.gov",
    "AGENCY_GROUP_ADMIN=ADM",
    "AGENCY_GROUP_MANAGER=MGR",
    "AGENCY_GROUP_USER=USR",
])
open(p, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY

  # Supply answers ONLY for the 7 missing/invalid items:
  # 1. credential, 2. cf token, 3. AGENCY_GROUP_AUDITOR, 4. DELEGATION_DAYS,
  # 5. RENEWAL_LEAD_DAYS, 6. CONSOLE_CONTROL, 7. GUARDIAN_NEW_TEMPLATE_KEY
  if ! STUB_BUNDLE_DIR="$bundle2" run_setup_expect_99 out "$dir" --no-start --interactive <<ANSWERS; then
$ROOT/ci/tree/guardian.credentials
$VALID_CF_TOKEN
AUD-NEW
180
21
on
custom-release-val
ANSWERS
    fail "update mode missing/invalid/new-key repair failed; output: $(tail -n 30 <<<"$out")"
    return
  fi

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "updmiss.example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_PROFILE)" = "au-ism" ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_GROUP_AUDITOR)" = "AUD-NEW" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_DELEGATION_DAYS)" = "180" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_RENEWAL_LEAD_DAYS)" = "21" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_CONSOLE_CONTROL)" = "on" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_NEW_TEMPLATE_KEY)" = "custom-release-val" ] \
     && [ "$(cat "$dir/secrets/cloudflared_token")" = "$VALID_CF_TOKEN" ] \
     && [ "$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')" = "$seal_before" ]; then
    ok "update mode repairs missing credential, token, invalid lifetimes/toggles, and prompts for new template keys while keeping secrets"
  else
    fail "update mode wrote unexpected values: host='$(env_val "$dir/secrets/.env" GUARDIAN_HOST)' prof='$(env_val "$dir/secrets/.env" GUARDIAN_PROFILE)' aud='$(env_val "$dir/secrets/.env" AGENCY_GROUP_AUDITOR)' deleg='$(env_val "$dir/secrets/.env" GUARDIAN_DELEGATION_DAYS)' lead='$(env_val "$dir/secrets/.env" GUARDIAN_RENEWAL_LEAD_DAYS)' ctrl='$(env_val "$dir/secrets/.env" GUARDIAN_CONSOLE_CONTROL)' newkey='$(env_val "$dir/secrets/.env" GUARDIAN_NEW_TEMPLATE_KEY)' cf='$(cat "$dir/secrets/cloudflared_token" 2>/dev/null || true)'"
  fi
}

# ---------------------------------------------------------------------------
# Case 11: Update --credential rotates credential with .bak backup
# ---------------------------------------------------------------------------
test_update_credential_rotation() {
  local dir="$WORK/upd-cred" out=""
  run_first_install "$dir" "rotate.example.gov" || return

  cp "$ROOT/ci/tree/guardian.credentials" "$WORK/rotated.credentials"
  printf '\n' >> "$WORK/rotated.credentials"
  local seal_before
  seal_before="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"

  if ! run_setup_expect_99 out "$dir" \
    --no-start --non-interactive \
    --credential "$WORK/rotated.credentials"; then
    fail "update --credential failed; output: $(tail -n 25 <<<"$out")"
    return
  fi

  if cmp -s "$WORK/rotated.credentials" "$dir/secrets/guardian_credential" \
     && compgen -G "$dir/secrets/guardian_credential.*.bak" >/dev/null \
     && [ "$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')" = "$seal_before" ]; then
    ok "update mode --credential rotates credential, keeps .bak backup, and leaves other secrets untouched"
  else
    fail "update mode --credential failed to rotate or back up credential"
  fi
}

# ---------------------------------------------------------------------------
# Case 12: --channel symmetric round-trip (latest <-> dev-latest) & --tag wins
# ---------------------------------------------------------------------------
test_channel_and_tag_precedence() {
  local dir="$WORK/chan-tag" out=""
  run_first_install "$dir" "chan.example.gov" || return

  # latest -> dev-latest
  if ! run_setup_expect_99 out "$dir" --no-start --non-interactive --channel dev-latest; then
    fail "--channel dev-latest update failed; output: $(tail -n 20 <<<"$out")"; return
  fi
  [ "$(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)" = "dev-latest" ] \
    || { fail "expected GUARDIAN_IMAGE_TAG=dev-latest, got $(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)"; return; }

  # dev-latest -> latest
  if ! run_setup_expect_99 out "$dir" --no-start --non-interactive --channel latest; then
    fail "--channel latest switchback failed; output: $(tail -n 20 <<<"$out")"; return
  fi
  [ "$(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)" = "latest" ] \
    || { fail "expected GUARDIAN_IMAGE_TAG=latest, got $(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)"; return; }

  # latest -> dev-latest again (regression test: GUARDIAN_IMAGE_TAG is already non-empty 'latest')
  if ! run_setup_expect_99 out "$dir" --no-start --non-interactive --channel dev-latest; then
    fail "--channel dev-latest second switch failed; output: $(tail -n 20 <<<"$out")"; return
  fi
  [ "$(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)" = "dev-latest" ] \
    || { fail "expected GUARDIAN_IMAGE_TAG=dev-latest on second switch, got $(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)"; return; }

  # --tag overrides --channel (e.g. pinning a dated release tag)
  if ! run_setup_expect_99 out "$dir" --no-start --non-interactive --channel dev-latest --tag 20261211-100500; then
    fail "--tag with --channel failed; output: $(tail -n 20 <<<"$out")"; return
  fi
  [ "$(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)" = "20261211-100500" ] \
    || { fail "expected --tag 20261211-100500 to beat --channel dev-latest, got $(env_val "$dir/secrets/.env" GUARDIAN_IMAGE_TAG)"; return; }

  ok "--channel round-trips symmetrically (latest <-> dev-latest) and --tag always wins"
}

# ---------------------------------------------------------------------------
# Case 13: Standalone --skip-build (loaded bundle, existing .guardian/ fallback, missing refusal)
# ---------------------------------------------------------------------------
test_standalone_skip_build() {
  local dir="$WORK/airgap" out="" rc=0
  run_first_install "$dir" "airgap.example.gov" || return

  # 13a. Loaded bundle image succeeds
  if ! run_setup_expect_99 out "$dir" --no-start --non-interactive --skip-build; then
    fail "standalone --skip-build with loaded bundle failed; output: $(tail -n 20 <<<"$out")"; return
  fi

  # 13b. Bundle image absent but .guardian/ + docker-compose.yml already present -> fallback succeeds
  if ! STUB_MISSING_IMAGE="/deploy:" run_setup_expect_99 out "$dir" --no-start --non-interactive --skip-build; then
    fail "standalone --skip-build fallback to existing .guardian/ failed; output: $(tail -n 20 <<<"$out")"; return
  fi
  grep -qF "keeping existing .guardian/" <<<"$out" \
    || { fail "expected fallback skip message for existing .guardian/"; return; }

  # 13c. Bundle image absent AND no .guardian/ -> refused clearly
  rm -rf "$dir/.guardian" "$dir/docker-compose.yml"
  rc=0
  out="$(STUB_MISSING_IMAGE="/deploy:" PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --non-interactive --skip-build 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] && grep -qF "is not loaded" <<<"$out"; then
    ok "standalone --skip-build handles loaded bundle, existing .guardian/ fallback, and missing refusal"
  else
    fail "standalone --skip-build did not refuse missing bundle + missing .guardian/ (rc=$rc): $out"
  fi
}

# ---------------------------------------------------------------------------
# Case 14: --non-interactive fails fast on missing update settings without hanging
# ---------------------------------------------------------------------------
test_non_interactive_fails_fast() {
  local dir="$WORK/non-int"
  rm -rf "$dir"
  mkdir -p "$dir/secrets"
  cp "$ROOT/setup.sh" "$dir/"
  cp "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"
  printf 'GUARDIAN_HOST=nonint.example.gov\nGUARDIAN_PROFILE=us-dod\nGUARDIAN_MODE=standalone\nGUARDIAN_TLS=internal\nGUARDIAN_INGRESS=cloudflare\nGUARDIAN_BIND_ADDR=127.0.0.1\nKC_BOOTSTRAP_ADMIN_USERNAME=bootstrap-admin\nKC_LOG_LEVEL=info\nNODE_BASE=node:26-trixie-slim\nGUARDIAN_NODE_CREDENTIAL_DAYS=90\nGUARDIAN_DELEGATION_DAYS=180\nGUARDIAN_RENEWAL_LEAD_DAYS=14\n' > "$dir/secrets/.env"

  local out rc=0
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] && grep -qF "secrets/cloudflared_token" <<<"$out"; then
    ok "--non-interactive fails fast reporting missing items without prompting"
  else
    fail "--non-interactive did not fail fast as expected (rc=$rc): $out"
  fi
}

# ---------------------------------------------------------------------------
# Case 15: Update mode prompts on mismatched GUARDIAN_TLS_CERT/KEY even with old edge cert
# ---------------------------------------------------------------------------
test_update_own_tls_mismatch_prompts() {
  local dir="$WORK/upd-owntls" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  # First install with valid own TLS (installs secrets/tls/edge/server.{crt,key})
  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<ANSWERS; then
wizard.example.gov
3

0.0.0.0
$WORK/certs/server.crt
$WORK/certs/server.key
$WORK/certs/ca.crt
us-dod

standalone
off



n
ANSWERS
    fail "own TLS initial install failed; output: $(tail -n 20 <<<"$out")"
    return
  fi
  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS)" = "own" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_INGRESS)" = "direct" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS_CERT)" = "$WORK/certs/server.crt" ]; then
    ok "choosing your own certificate asks for its certificate and key"
  else
    fail "choosing your own certificate wrote GUARDIAN_TLS='$(env_val "$dir/secrets/.env" GUARDIAN_TLS)'"
  fi

  # Corrupt GUARDIAN_TLS_KEY to point at the CA key (mismatched with server.crt)
  sed -i "s|^GUARDIAN_TLS_KEY=.*|GUARDIAN_TLS_KEY=$WORK/certs/ca.key|" "$dir/secrets/.env"

  # Update mode MUST detect the mismatch and prompt rather than falling back to
  # secrets/tls/edge/server.crt and then dying in preflight.
  if ! run_setup_expect_99 out "$dir" --no-start --interactive <<ANSWERS; then
$WORK/certs/server.crt
$WORK/certs/server.key
$WORK/certs/ca.crt
ANSWERS
    fail "update mode did not repair mismatched GUARDIAN_TLS_CERT/KEY; output: $(tail -n 25 <<<"$out")"
    return
  fi

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS_KEY)" = "$WORK/certs/server.key" ]; then
    ok "update mode prompts to repair mismatched GUARDIAN_TLS_CERT/KEY even when an older edge cert exists"
  else
    fail "expected repaired GUARDIAN_TLS_KEY=$WORK/certs/server.key"
  fi
}

# ---------------------------------------------------------------------------
# Case 16: an install from before the console's products asks for Protect and
# Audit by name, as the first install does, and asks again on a wrong answer
# ---------------------------------------------------------------------------
test_update_asks_missing_products() {
  local dir="$WORK/upd-products" out=""
  run_first_install "$dir" "products.example.gov" || return
  sed -i '/^GUARDIAN_PROTECT=/d; /^GUARDIAN_AUDIT=/d; /^GUARDIAN_DATA=/d' "$dir/secrets/.env"

  if ! run_setup_expect_99 out "$dir" --no-start --interactive <<'ANSWERS'; then
maybe
off


ANSWERS
    fail "update mode did not ask for the missing Protect, Audit and Data; output: $(tail -n 25 <<<"$out")"
    return
  fi
  if grep -qF "Protect in the console" <<<"$out" && grep -qF "Audit in the console" <<<"$out" && grep -qF "Data in the console" <<<"$out" \
     && grep -qF "GUARDIAN_PROTECT must be on or off" <<<"$out" \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_PROTECT)" = off ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_AUDIT)" = on ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_DATA)" = on ]; then
    ok "update mode asks a missing Protect, Audit and Data by name, on or off only"
  else
    fail "update mode wrote GUARDIAN_PROTECT='$(env_val "$dir/secrets/.env" GUARDIAN_PROTECT)' GUARDIAN_AUDIT='$(env_val "$dir/secrets/.env" GUARDIAN_AUDIT)' GUARDIAN_DATA='$(env_val "$dir/secrets/.env" GUARDIAN_DATA)'; output: $(tail -n 25 <<<"$out")"
  fi
  if grep -qF "whether the console shows Protect" <<<"$out" \
     && ! grep -qF "shows PROTECT" <<<"$out"; then
    ok "update mode names the new setting as the console does"
  else
    fail "update mode named the new setting '$(grep -F 'new setting' <<<"$out" | head -n1)'"
  fi
}

# ---------------------------------------------------------------------------
# Case 17: a later switch to Cloudflare prints the dashboard steps before it
# asks for the token the steps say where to find
# ---------------------------------------------------------------------------
test_update_cloudflare_steps_before_token() {
  local dir="$WORK/upd-cf" out=""
  run_first_install "$dir" "updcf.example.gov" || return
  sed -i 's/^GUARDIAN_INGRESS=.*/GUARDIAN_INGRESS=cloudflare/' "$dir/secrets/.env"

  if ! run_setup_expect_99 out "$dir" --no-start --interactive <<ANSWERS; then
$VALID_CF_TOKEN
ANSWERS
    fail "update mode switched to Cloudflare failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  local steps_at token_at
  steps_at="$(grep -nF "In the Cloudflare dashboard" <<<"$out" | head -n1 | cut -d: -f1)"
  token_at="$(grep -nF "Cloudflare tunnel token" <<<"$out" | head -n1 | cut -d: -f1)"
  if cloudflare_steps_named "$out" updcf.example.gov \
     && [ -n "$steps_at" ] && [ -n "$token_at" ] && [ "$steps_at" -lt "$token_at" ] \
     && [ "$(grep -c 'In the Cloudflare dashboard' <<<"$out")" = 1 ]; then
    ok "a switch to Cloudflare in update mode prints the dashboard steps once, before the token"
  else
    fail "the dashboard steps (line ${steps_at:-none}) did not come before the token prompt (line ${token_at:-none}); output: $(tail -n 40 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 18: behind a tunnel, a certificate from a private CA names that CA as
# the CA Pool, the one setup puts beside the stack's own; on direct ingress
# first, the same CA is said to be for OTLP export alone
# ---------------------------------------------------------------------------
test_cloudflare_steps_name_private_ca() {
  local dir="$WORK/cf-ownca" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"
  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<ANSWERS; then
wizard.example.gov
3

0.0.0.0
$WORK/certs/server.crt
$WORK/certs/server.key
$WORK/certs/ca.crt
us-dod

standalone
off



n
ANSWERS
    fail "own TLS install for the tunnel failed; output: $(tail -n 20 <<<"$out")"
    return
  fi
  # On direct ingress the file is for OTLP export alone: there is no tunnel.
  if grep -qF "installed edge CA certificate for OTLP export (edge-ca.crt)" <<<"$out" \
     && ! grep -qF "CA Pool (edge-ca.crt)" <<<"$out"; then
    ok "on direct ingress, the edge CA is said to be for OTLP export alone"
  else
    fail "the edge CA's install line names a tunnel on direct ingress; output: $(grep -F 'edge CA' <<<"$out" || true)"
  fi
  sed -i 's/^GUARDIAN_INGRESS=.*/GUARDIAN_INGRESS=cloudflare/' "$dir/secrets/.env"
  printf '%s\n' "$VALID_CF_TOKEN" > "$dir/secrets/cloudflared_token"
  if ! run_setup_expect_99 out "$dir" --no-start --interactive </dev/null; then
    fail "own TLS behind a tunnel failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  if grep -qF "CA Pool             /etc/cloudflared/ca/edge-ca.crt" <<<"$out" \
     && cmp -s "$WORK/certs/ca.crt" "$dir/secrets/tls/ca-public/edge-ca.crt"; then
    ok "behind a tunnel, a certificate from a private CA names that CA as the CA Pool, installed where it says"
  else
    fail "the CA Pool line does not name the private CA; output: $(grep -F 'CA Pool' <<<"$out" || true)"
  fi
}

# ---------------------------------------------------------------------------
# Case 19: choosing Let's Encrypt says that the second IPv4 it cannot name is
# dropped, rather than dropping it unsaid
# ---------------------------------------------------------------------------
test_acme_says_host_ip_dropped() {
  local dir="$WORK/acme-hostip" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"
  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS'; then
hostip.example.gov
4
10.0.0.9
0.0.0.0
us-dod

standalone
off



n
ANSWERS
    fail "install with a second IPv4 failed; output: $(tail -n 20 <<<"$out")"
    return
  fi
  sed -i 's/^GUARDIAN_TLS=.*/GUARDIAN_TLS=bogus/' "$dir/secrets/.env"
  if ! run_setup_expect_99 out "$dir" --no-start --interactive <<'ANSWERS'; then
2
ops@example.gov

ANSWERS
    fail "switch to Let's Encrypt failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS)" = acme ] \
     && [ -z "$(env_val "$dir/secrets/.env" GUARDIAN_HOST_IP)" ] \
     && grep -qF "10.0.0.9" <<<"$out"; then
    ok "choosing Let's Encrypt says the second IPv4 is dropped"
  else
    fail "choosing Let's Encrypt dropped GUARDIAN_HOST_IP unsaid; output: $(tail -n 25 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 21: behind a tunnel, update mode repairs the edge certificate's CA
# before it prints the dashboard steps, so their CA Pool is the one kept
# ---------------------------------------------------------------------------
test_update_cloudflare_steps_after_tls_repair() {
  local dir="$WORK/upd-cf-tls" out=""
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"
  if ! run_setup_expect_99 out "$dir" \
    --target docker --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<ANSWERS; then
wizard.example.gov
3

0.0.0.0
$WORK/certs/server.crt
$WORK/certs/server.key
$WORK/certs/ca.crt
us-dod

standalone
off



n
ANSWERS
    fail "own TLS install for the tunnel failed; output: $(tail -n 20 <<<"$out")"
    return
  fi
  sed -i "s|^GUARDIAN_INGRESS=.*|GUARDIAN_INGRESS=cloudflare|; s|^GUARDIAN_TLS_CA=.*|GUARDIAN_TLS_CA=$WORK/certs/gone-ca.crt|" "$dir/secrets/.env"
  # Nor the copy an earlier run installed: nothing left to keep.
  rm -f "$dir/secrets/tls/ca-public/edge-ca.crt"
  # The CA is skipped (a publicly trusted certificate), then the token.
  if ! run_setup_expect_99 out "$dir" --no-start --interactive <<ANSWERS; then

$VALID_CF_TOKEN
ANSWERS
    fail "update behind a tunnel with a missing CA failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  local ca_at steps_at
  ca_at="$( (grep -nF "enterprise CA PEM" <<<"$out" || true) | head -n1 | cut -d: -f1)"
  steps_at="$( (grep -nF "In the Cloudflare dashboard" <<<"$out" || true) | head -n1 | cut -d: -f1)"
  if [ -n "$ca_at" ] && [ -n "$steps_at" ] && [ "$ca_at" -lt "$steps_at" ] \
     && grep -qF "CA Pool             empty, if your certificate is publicly trusted" <<<"$out" \
     && ! grep -qF "CA Pool             /etc/cloudflared/ca/edge-ca.crt" <<<"$out" \
     && [ -z "$(env_val "$dir/secrets/.env" GUARDIAN_TLS_CA)" ]; then
    ok "behind a tunnel, update mode repairs the certificate's CA before the dashboard steps name it"
  else
    fail "the CA prompt (line ${ca_at:-none}) did not come before the steps (line ${steps_at:-none}), or they name the CA dropped; output: $(tail -n 40 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 22: the second IPv4 dropped is said with the DNS name asked for, not
# the address it replaces
# ---------------------------------------------------------------------------
test_host_ip_dropped_names_dns_host() {
  local dir="$WORK/hostip-dns" out=""
  run_first_install "$dir" "hostipdns.example.gov" || return
  sed -i 's/^GUARDIAN_HOST=.*/GUARDIAN_HOST=10.0.0.5/; s/^GUARDIAN_HOST_IP=.*/GUARDIAN_HOST_IP=10.0.0.9/; s/^GUARDIAN_TLS=.*/GUARDIAN_TLS=bogus/' "$dir/secrets/.env"
  if ! run_setup_expect_99 out "$dir" --no-start --interactive <<'ANSWERS'; then
2
named.example.gov
ops@example.gov

ANSWERS
    fail "switch to Let's Encrypt from an address failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  if grep -qF "names named.example.gov alone" <<<"$out" \
     && ! grep -qF "names 10.0.0.5 alone" <<<"$out"; then
    ok "the second IPv4 dropped is said with the DNS name asked for"
  else
    fail "the dropped IPv4 was said with the old address; output: $(grep -F 'is dropped' <<<"$out" || tail -n 25 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 20: without a terminal, an install from before the console's products
# keeps both on, and a value other than on or off stops preflight
# ---------------------------------------------------------------------------
test_non_interactive_products() {
  local dir="$WORK/nonint-products" out="" rc=0
  run_first_install "$dir" "nonintprod.example.gov" || return
  sed -i '/^GUARDIAN_PROTECT=/d; /^GUARDIAN_AUDIT=/d; /^GUARDIAN_DATA=/d' "$dir/secrets/.env"
  if ! run_setup_expect_99 out "$dir" --no-start --non-interactive; then
    fail "a non-interactive update without Protect, Audit and Data failed; output: $(tail -n 25 <<<"$out")"
    return
  fi
  local protect audit data
  protect="$(env_val "$dir/secrets/.env" GUARDIAN_PROTECT)"
  audit="$(env_val "$dir/secrets/.env" GUARDIAN_AUDIT)"
  data="$(env_val "$dir/secrets/.env" GUARDIAN_DATA)"
  if [ "${protect:-on}" = on ] && [ "${audit:-on}" = on ] && [ "${data:-on}" = on ]; then
    ok "a non-interactive update keeps a missing Protect, Audit and Data on"
  else
    fail "a non-interactive update wrote GUARDIAN_PROTECT='$protect' GUARDIAN_AUDIT='$audit' GUARDIAN_DATA='$data'"
  fi

  sed -i 's/^GUARDIAN_PROTECT=.*//' "$dir/secrets/.env"
  printf 'GUARDIAN_PROTECT=maybe\n' >> "$dir/secrets/.env"
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 99 ] && grep -qF "GUARDIAN_PROTECT=maybe must be on or off" <<<"$out"; then
    ok "preflight refuses a Protect other than on or off"
  else
    fail "preflight let GUARDIAN_PROTECT=maybe through (rc=$rc): $(tail -n 15 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 21: Legacy credential carrying "tier" ingests cleanly (printing pathLen,
# never tier) and --no-start upgrade from a pre-admin-cli realm warns with
# ADMIN_CLI_BY_HAND once (and stays quiet once updated).
# ---------------------------------------------------------------------------
test_legacy_tier_credential_and_admin_cli_upgrade() {
  local dir="$WORK/legacy-upgrade" cred="$WORK/legacy-tier.credentials" out="" rc=0
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  # Build a copy of the CI realm credential carrying a legacy "tier": "tier2" field.
  python3 - "$ROOT/ci/tree/guardian.credentials" "$cred" <<'PY'
import base64, json, sys
raw = open(sys.argv[1], "r", encoding="utf-8").read().strip()
doc = json.loads(raw if raw.startswith("{") else base64.b64decode("".join(raw.split())).decode("utf-8"))
doc["tier"] = "tier2"
open(sys.argv[2], "w", encoding="utf-8").write(base64.b64encode(json.dumps(doc).encode("utf-8")).decode("ascii"))
PY

  # First install with STUB_ALLOW_NO_START=1 runs all the way through realm rendering to exit 0.
  out="$(STUB_ALLOW_NO_START=1 PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --target docker --no-start --interactive --credential "$cred" <<'ANSWERS' 2>&1
legacy.example.gov
4

0.0.0.0
us-dod

standalone
off



n
ANSWERS
  )" || rc=$?
  if [ "$rc" -ne 0 ]; then
    fail "legacy tier credential install failed (rc=$rc): $(tail -n 30 <<<"$out")"
    return
  fi
  if ! grep -qF "pathLen " <<<"$out" || grep -qF "tier2" <<<"$out"; then
    fail "legacy tier credential output should print pathLen and omit tier2: $(grep -iE 'credential|pathLen|tier' <<<"$out" || true)"
    return
  fi
  ok "legacy realm credential carrying 'tier' ingests cleanly and prints pathLen without tier"

  # Simulate an existing realm rendered before admin-cli was disabled in standalone.json.
  chmod 644 "$dir/secrets/realms/standalone.json"
  python3 - "$dir/secrets/realms/standalone.json" <<'PY'
import json, sys
path = sys.argv[1]
doc = json.load(open(path, "r", encoding="utf-8"))
doc["clients"] = [c for c in doc.get("clients", []) if c.get("clientId") != "admin-cli"]
open(path, "w", encoding="utf-8").write(json.dumps(doc, indent=2))
PY
  chmod 444 "$dir/secrets/realms/standalone.json"

  rc=0
  out="$(STUB_ALLOW_NO_START=1 PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] \
     || ! grep -qF "realm guardian now disables Keycloak's built-in admin-cli client" <<<"$out" \
     || ! grep -qF "Direct access grants off" <<<"$out"; then
    fail "upgrade from pre-admin-cli realm under --no-start did not emit ADMIN_CLI_BY_HAND warning (rc=$rc): $(tail -n 30 <<<"$out")"
    return
  fi

  # Re-running once standalone.json already disables admin-cli stays quiet.
  rc=0
  out="$(STUB_ALLOW_NO_START=1 PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] || grep -qF "realm guardian now disables Keycloak's built-in admin-cli client" <<<"$out"; then
    fail "re-run after admin-cli realm update unexpectedly re-warned (rc=$rc): $(tail -n 20 <<<"$out")"
    return
  fi
  ok "--no-start upgrade from a pre-admin-cli realm warns with ADMIN_CLI_BY_HAND once and stays quiet on re-run"
}

if [ "$#" -gt 0 ]; then
  for t in "$@"; do "$t"; done
  [ "$failed" -eq 0 ] || { echo "setup-wizard: FAILED" >&2; exit 1; }
  echo "setup-wizard: ${*} passed"
  exit 0
fi

test_standalone_first_install
test_reprompt_on_invalid
test_brokered_and_env_quoting
test_cloudflare_recovery_and_stack_ca
test_acme_and_advanced_lifetimes
test_cli_and_standalone_guards
test_preflight_failure_leaves_secrets_untouched
test_repo_leaves_env_example_clean
test_update_complete_no_prompts
test_update_missing_invalid_and_new_template_key
test_update_credential_rotation
test_channel_and_tag_precedence
test_standalone_skip_build
test_non_interactive_fails_fast
test_update_own_tls_mismatch_prompts
test_update_asks_missing_products
test_update_cloudflare_steps_before_token
test_cloudflare_steps_name_private_ca
test_acme_says_host_ip_dropped
test_non_interactive_products
test_update_cloudflare_steps_after_tls_repair
test_host_ip_dropped_names_dns_host
test_legacy_tier_credential_and_admin_cli_upgrade

[ "$failed" -eq 0 ] || { echo "setup-wizard: FAILED" >&2; exit 1; }
echo "setup-wizard: all standalone installer, wizard, and update-mode checks passed"
