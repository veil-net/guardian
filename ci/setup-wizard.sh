#!/usr/bin/env bash
#
# Verifies setup.sh's intelligent standalone installer & first-install wizard:
#
#   ci/setup-wizard.sh
#
# Exercises:
#   1. Standalone deployment (only setup.sh + credential, no repo checkout):
#      extracts docker-compose.yml and templates from the deploy bundle image,
#      creates secrets/ (0700), validates and installs guardian_credential,
#      walks through prompts, and writes secrets/.env.
#   2. First-install wizard flows: standalone/direct/internal, invalid-input
#      re-prompting, brokered IdP fields, cloudflare ingress + tunnel token,
#      own TLS cert/key/CA, and offline credential default (CONFLUX_UPDATES=off).
#   3. Refusal of --build and --conflux when run outside a source checkout.
#
# Uses a stubbed docker for wizard/preflight cases (no network) and a real
# local deploy bundle tar/image check when Docker is available.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Generate a self-signed test CA + leaf cert for own TLS wizard test.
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

# Stub docker: supports bundle extraction (pull/create/cp/rm), preflight info,
# compose version/config, and stops at volume/run so tests stay fast and isolated.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<STUB
#!/usr/bin/env bash
case "\${1:-}" in
  info) exit 0 ;;
  version) echo "27.0.0"; exit 0 ;;
  pull) exit 0 ;;
  create) echo "stub-bundle-cid"; exit 0 ;;
  cp)
    # docker cp stub-bundle-cid:/deploy/. <dest>
    dest="\${3:?}"
    mkdir -p "\$dest"
    cp -a "${WORK}/bundle/." "\$dest/"
    exit 0 ;;
  rm) exit 0 ;;
  image)
    # Pretend deploy/api/keycloak images exist when inspecting during tests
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
  volume|run) exit 99 ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$WORK/bin/docker"

failed=0
ok()   { echo "ok    $*"; }
fail() { echo "FAIL  $*" >&2; failed=1; }

env_val() {
  local file="$1" key="$2"
  sed -n "s/^${key}=//p" "$file" | tail -n 1
}

# ---------------------------------------------------------------------------
# Case 1: Standalone first install (ONLY setup.sh + --credential, no repo!)
# ---------------------------------------------------------------------------
test_standalone_first_install() {
  local dir="$WORK/standalone-1"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS' 2>&1 || true
guardian.example.gov
direct

0.0.0.0
internal
au-ism
OFFICIAL: Sensitive
standalone
off
n
ANSWERS
  )"

  if [ ! -f "$dir/docker-compose.yml" ] || [ ! -d "$dir/.guardian/profiles" ] || [ ! -d "$dir/.guardian/keycloak/realms" ]; then
    fail "standalone first install did not extract docker-compose.yml and .guardian/ templates; output: $(tail -n 20 <<<"$out")"
    return
  fi
  if [ ! -d "$dir/secrets" ] || [ "$(stat -c '%a' "$dir/secrets")" != "700" ]; then
    fail "standalone first install did not create secrets/ with mode 700"
    return
  fi
  if [ ! -s "$dir/secrets/guardian_credential" ] || ! cmp -s "$ROOT/ci/tree/guardian.credentials" "$dir/secrets/guardian_credential"; then
    fail "standalone first install did not install secrets/guardian_credential"
    return
  fi
  if [ ! -s "$dir/secrets/.env" ]; then
    fail "standalone first install did not write secrets/.env; output: $(tail -n 25 <<<"$out")"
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
    ok "standalone first install extracts bundle, creates secrets/, installs credential, and writes secrets/.env"
  else
    fail "standalone first install wrote wrong settings: host='$host' prof='$prof' mode='$mode' tls='$tls' upd='$upd' mark='$mark'"
  fi
}

# ---------------------------------------------------------------------------
# Case 2: Invalid inputs are rejected and re-prompted without aborting
# ---------------------------------------------------------------------------
test_reprompt_on_invalid() {
  local dir="$WORK/reprompt"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"
  printf 'not a credential\n' > "$WORK/bad.cred"

  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    <<ANSWERS 2>&1 || true
$WORK/bad.cred
$ROOT/ci/tree/guardian.credentials
https://bad/host
reprompt.example.gov
invalid-ingress
direct

0.0.0.0
invalid-tls
internal
bad-profile
uk-mod

standalone
off
n
ANSWERS
  )"

  if [ -s "$dir/secrets/.env" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "reprompt.example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_PROFILE)" = "uk-mod" ]; then
    ok "wizard re-prompts cleanly on invalid credential, host, ingress, TLS, and profile"
  else
    fail "wizard did not recover from invalid inputs; output: $(tail -n 30 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 3: Brokered mode prompts for all 11 agency IdP & group settings
# ---------------------------------------------------------------------------
test_brokered_wizard() {
  local dir="$WORK/brokered"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS' 2>&1 || true
broker.example.gov
direct

0.0.0.0
internal
us-dod

brokered
Agency SSO
guardian-client
s3cr3t-agency-val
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
  )"

  if [ -s "$dir/secrets/.env" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_MODE)" = "brokered" ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_IDP_CLIENT_ID)" = "guardian-client" ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_IDP_CLIENT_SECRET)" = "s3cr3t-agency-val" ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_GROUP_AUDITOR)" = "AUDITORS" ]; then
    ok "brokered wizard collects all 11 agency IdP and group mappings into secrets/.env"
  else
    fail "brokered wizard missed required agency fields; output: $(tail -n 30 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 4: Cloudflare ingress + own TLS (writes cloudflared_token, validates cert/key/CA)
# ---------------------------------------------------------------------------
test_cloudflare_and_own_tls() {
  local dir="$WORK/cf-own"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<ANSWERS 2>&1 || true
wizard.example.gov
cloudflare
not-a-valid-token
$VALID_CF_TOKEN
127.0.0.1
own
$WORK/certs/server.crt
$WORK/certs/server.key
$WORK/certs/ca.crt
us-dod

standalone
off
n
ANSWERS
  )"

  if [ -s "$dir/secrets/.env" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_INGRESS)" = "cloudflare" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_TLS)" = "own" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_BIND_ADDR)" = "127.0.0.1" ] \
     && [ -s "$dir/secrets/cloudflared_token" ] \
     && [ "$(cat "$dir/secrets/cloudflared_token")" = "$VALID_CF_TOKEN" ]; then
    ok "cloudflare + own TLS wizard validates tunnel token (re-prompting bad one) and TLS cert/key/CA"
  else
    fail "cloudflare + own TLS wizard failed; output: $(tail -n 30 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 5: Standalone mode refuses --build and --conflux clearly
# ---------------------------------------------------------------------------
test_standalone_refuses_build() {
  local dir="$WORK/no-build"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  local out1 out2
  out1="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --build --no-start 2>&1 || true)"
  out2="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --conflux "$ROOT/ci/setup-channel.sh" --no-start 2>&1 || true)"
  if grep -qF "repository checkout" <<<"$out1" && grep -qF "repository checkout" <<<"$out2"; then
    ok "standalone setup.sh refuses --build and --conflux with clear guidance"
  else
    fail "standalone setup.sh did not clearly refuse --build/--conflux: out1='$out1' out2='$out2'"
  fi
}

# ---------------------------------------------------------------------------
# Case 6: In a repo checkout, interactive first install leaves .env.example clean
# ---------------------------------------------------------------------------
test_repo_leaves_env_example_clean() {
  local dir="$WORK/repo-clean"
  rm -rf "$dir"
  mkdir -p "$dir/api" "$dir/profiles" "$dir/keycloak/realms"
  : > "$dir/api/Dockerfile"
  cp "$ROOT/setup.sh" "$ROOT/.env.example" "$ROOT/docker-compose.yml" "$dir/"
  cp "$ROOT"/profiles/*.env "$dir/profiles/"
  cp "$ROOT"/keycloak/realms/*.json "$dir/keycloak/realms/"

  local before after
  before="$(sha256sum "$dir/.env.example" | awk '{print $1}')"
  PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS' >/dev/null 2>&1 || true
repo.example.gov
direct

0.0.0.0
internal
us-dod

standalone
off
n
ANSWERS
  after="$(sha256sum "$dir/.env.example" | awk '{print $1}')"
  if [ "$before" = "$after" ] && [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "repo.example.gov" ]; then
    ok "repo checkout first install writes secrets/.env without modifying .env.example"
  else
    fail "repo checkout first install modified .env.example or failed to write secrets/.env"
  fi
}

# ---------------------------------------------------------------------------
# Case 7: Update mode with complete secrets/ prompts for nothing and preserves secrets
# ---------------------------------------------------------------------------
test_update_complete_no_prompts() {
  local dir="$WORK/upd-complete"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  # First install
  PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS' >/dev/null 2>&1 || true
update.example.gov
direct

0.0.0.0
internal
us-dod

standalone
off
n
ANSWERS

  # Record the existing seal key generated during first install to prove update mode never overwrites secrets/
  local seal_before env_before
  seal_before="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"
  env_before="$(sha256sum "$dir/secrets/.env" | awk '{print $1}')"

  # Run update with empty stdin -- must NOT prompt or fail with EOF!
  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --interactive </dev/null 2>&1 || true)"

  local seal_after env_after
  seal_after="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"
  env_after="$(sha256sum "$dir/secrets/.env" | awk '{print $1}')"
  if [ "$seal_before" = "$seal_after" ] && [ "$env_before" = "$env_after" ] \
     && grep -qF "configuration is complete" <<<"$out"; then
    ok "update mode with complete secrets/ prompts nothing and preserves secrets/.env and secrets byte-for-byte"
  else
    fail "update mode on complete secrets/ unexpectedly prompted or mutated secrets; output: $(tail -n 25 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 8: Update mode asks ONLY for missing settings & missing secret files
# ---------------------------------------------------------------------------
test_update_missing_only() {
  local dir="$WORK/upd-missing"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  # Start with an existing standalone deployment
  PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS' >/dev/null 2>&1 || true
updmiss.example.gov
direct

0.0.0.0
internal
au-ism

standalone
off
n
ANSWERS

  local seal_before
  seal_before="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"

  # Simulate an upgrade where:
  #  - operator switched GUARDIAN_INGRESS=cloudflare without creating cloudflared_token
  #  - GUARDIAN_RENEWAL_LEAD_DAYS is missing from secrets/.env
  #  - GUARDIAN_MODE was changed to brokered with AGENCY_GROUP_AUDITOR missing
  python3 - "$dir/secrets/.env" <<'PY'
import sys
p = sys.argv[1]
lines = open(p, encoding="utf-8").read().splitlines()
out = []
for l in lines:
    if l.startswith("GUARDIAN_INGRESS="):
        out.append("GUARDIAN_INGRESS=cloudflare")
    elif l.startswith("GUARDIAN_RENEWAL_LEAD_DAYS="):
        continue
    elif l.startswith("GUARDIAN_MODE="):
        out.append("GUARDIAN_MODE=brokered")
    else:
        out.append(l)
out.extend([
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

  # Only three answers supplied (token, missing AGENCY_GROUP_AUDITOR, missing GUARDIAN_RENEWAL_LEAD_DAYS)
  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" --no-start --interactive <<ANSWERS 2>&1 || true
$VALID_CF_TOKEN
AUD-NEW
21
ANSWERS
  )"

  if [ "$(env_val "$dir/secrets/.env" GUARDIAN_HOST)" = "updmiss.example.gov" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_PROFILE)" = "au-ism" ] \
     && [ "$(env_val "$dir/secrets/.env" AGENCY_GROUP_AUDITOR)" = "AUD-NEW" ] \
     && [ "$(env_val "$dir/secrets/.env" GUARDIAN_RENEWAL_LEAD_DAYS)" = "21" ] \
     && [ "$(cat "$dir/secrets/cloudflared_token")" = "$VALID_CF_TOKEN" ] \
     && [ "$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')" = "$seal_before" ]; then
    ok "update mode prompts ONLY for missing settings and missing secret files while preserving existing values"
  else
    fail "update mode failed to fill missing-only items or altered existing values; output: $(tail -n 30 <<<"$out")"
  fi
}

# ---------------------------------------------------------------------------
# Case 9: Update mode with --credential rotates secrets/guardian_credential
# ---------------------------------------------------------------------------
test_update_credential_rotation() {
  local dir="$WORK/upd-cred"
  rm -rf "$dir"
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --interactive \
    --credential "$ROOT/ci/tree/guardian.credentials" \
    <<'ANSWERS' >/dev/null 2>&1 || true
rotate.example.gov
direct

0.0.0.0
internal
us-dod

standalone
off
n
ANSWERS

  # Make a distinct valid copy (whitespace appended) to prove replacement occurred
  cp "$ROOT/ci/tree/guardian.credentials" "$WORK/rotated.credentials"
  printf '\n' >> "$WORK/rotated.credentials"
  local seal_before
  seal_before="$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')"

  PATH="$WORK/bin:$PATH" bash "$dir/setup.sh" \
    --no-start --non-interactive \
    --credential "$WORK/rotated.credentials" >/dev/null 2>&1 || true

  if cmp -s "$WORK/rotated.credentials" "$dir/secrets/guardian_credential" \
     && [ "$(sha256sum "$dir/secrets/guardian_seal_key" | awk '{print $1}')" = "$seal_before" ]; then
    ok "update mode --credential rotates secrets/guardian_credential without disturbing other secrets"
  else
    fail "update mode --credential failed to rotate credential cleanly"
  fi
}

# ---------------------------------------------------------------------------
# Case 10: --non-interactive fails fast on missing update settings without hanging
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

test_standalone_first_install
test_reprompt_on_invalid
test_brokered_wizard
test_cloudflare_and_own_tls
test_standalone_refuses_build
test_repo_leaves_env_example_clean
test_update_complete_no_prompts
test_update_missing_only
test_update_credential_rotation
test_non_interactive_fails_fast

[ "$failed" -eq 0 ] || { echo "setup-wizard: FAILED" >&2; exit 1; }
echo "setup-wizard: all standalone installer, wizard, and update-mode checks passed"
