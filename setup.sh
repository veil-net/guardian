#!/usr/bin/env bash
#
# Guardian control plane -- standalone installer and deployment updater.
#
# Supports both Docker Compose (--target docker) and Kubernetes via kubectl,
# Helm, and an existing cert-manager (--target k8s). Neither target requires a
# repository clone: place this script in a deployment directory alongside your
# Guardian realm credential (in ./secrets/guardian_credential or --credential):
#
#   ./setup.sh --credential /path/to/guardian.credentials
#
# On first interactive install without --target, setup asks whether to deploy
# with Docker Compose or Kubernetes:
#   - Docker Compose: extracts docker-compose.yml, profiles, and Keycloak realm
#     templates from ghcr.io/veil-net/guardian/deploy:<tag>, creates ./secrets/
#     (0700), writes secrets/.env, pulls stack images, and starts the stack.
#   - Kubernetes: requires only kubectl and helm (no local Docker daemon),
#     writes a zero-secret ./secrets/values.yaml (0600) and ./secrets/k8s.env,
#     reconciles namespace and Secrets directly via kubectl (preserving existing
#     keys on upgrade), and deploys oci://ghcr.io/veil-net/guardian/charts/guardian
#     via helm upgrade --install.
#
# On subsequent runs (when secrets/.env or secrets/values.yaml already exists,
# without --force), setup auto-detects the target and runs in update mode: it
# preserves all existing secrets and valid settings, prompts only for missing
# or invalid settings/files, and upgrades the deployment. When stdin or stdout
# is not a terminal (or with --non-interactive), setup never prompts and fails
# fast listing every problem.
#
# Nothing in ./secrets/ or the cluster is changed until preflight checks pass.
#
#   ./setup.sh --credential /path/to/guardian.credentials
#   ./setup.sh --target k8s --credential /path/to/guardian.credentials
#   ./setup.sh --no-start
#   ./setup.sh --build --conflux /path/to/conflux-linux-amd64
#
# See docs/deployment.md and docs/kubernetes.md.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SECRETS="${ROOT}/secrets"
TLS="${SECRETS}/tls"
REALMS="${SECRETS}/realms"
CONFIG="${SECRETS}/.env"
K8S_META="${SECRETS}/k8s.env"
K8S_DEFAULT_VALUES="${SECRETS}/values.yaml"
BUNDLE_DIR="${ROOT}/.guardian"
TEMPLATE="${ROOT}/.env.example"
PROFILES_DIR="${ROOT}/profiles"
REALMS_SRC="${ROOT}/keycloak/realms"
CREDENTIAL="${SECRETS}/guardian_credential"

FORCE=0
SKIP_BUILD=0
BUILD_FLAG=0
CHANNEL_FLAG=""
CONFLUX_FROM=""
CREDENTIAL_FROM=""
TAG_FLAG=""
NAMESPACE_FLAG=""
TARGET_FLAG=""
K8S_NAMESPACE_FLAG=""
K8S_RELEASE_FLAG=""
K8S_CONTEXT_FLAG=""
K8S_VALUES_FLAG=""
K8S_CHART_FLAG=""
K8S_CHART_VERSION_FLAG=""
INTERACTIVE_MODE="auto"
START=1
SEED_TEST_USERS=0
FIRST_ADMIN=""
PENDING_CREDENTIAL_SRC=""
PENDING_CF_TOKEN=""
CF_STEPS_SHOWN=0
SUMMARY=""

CLEANUP_PATHS=()
CLEANUP_CIDS=()
cleanup_tmp() {
  local p cid
  for cid in "${CLEANUP_CIDS[@]}"; do
    [ -z "$cid" ] || docker rm -f "$cid" >/dev/null 2>&1 || true
  done
  for p in "${CLEANUP_PATHS[@]}"; do
    [ -z "$p" ] || rm -rf "$p" 2>/dev/null || true
  done
}
trap cleanup_tmp EXIT

# Certificate lifetime. Deliberately short-ish: an internal CA that outlives the
# system it protects is a liability, and rotation should be exercised.
# Service certificates last 825 days and are reissued under the same CA once
# they have 30 left. The CA lasts ten years: replacing it means handing its
# public half to every node and browser again, so it is not on a leaf's clock.
CERT_DAYS=825
CA_DAYS=3650
RENEW_SECONDS=$((30 * 86400))

# --------------------------------------------------------------------------
# output helpers
# --------------------------------------------------------------------------
if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=""; G=""; Y=""; R=""; D=""; N=""
fi

step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
info() { printf '    %s\n' "$*"; }
skip() { printf '    %sskip%s %s\n' "$D" "$N" "$*"; }
warn() { printf '%swarn%s %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./setup.sh [options]

Standalone installer and deployment updater for Docker Compose and Kubernetes
(no repository clone needed). Place this script in a deployment directory with
your Guardian realm credential (at ./secrets/guardian_credential or --credential):

  ./setup.sh --credential /path/to/guardian.credentials
  ./setup.sh --target k8s --credential /path/to/guardian.credentials

On first interactive install, setup asks whether to deploy with Docker Compose
or Kubernetes (Helm + existing cert-manager). On subsequent runs (when
secrets/.env or secrets/values.yaml already exists), setup auto-detects the
target and runs in update mode: it preserves existing secrets and settings
without --force, prompts only for missing or invalid items, and upgrades the
deployment. When stdin or stdout is not a terminal (or with --non-interactive),
setup never prompts and fails fast listing every problem.

Options:
  --credential PATH    Path to the Guardian realm credential file. On first
                       install, validates and installs it at
                       secrets/guardian_credential (creating secrets/). On an
                       update run, validates and replaces the stored credential.
  --target TARGET      Deployment target: docker (Docker Compose, single host)
                       or k8s (Kubernetes via kubectl + Helm + cert-manager).
                       On a fresh interactive run, setup asks when omitted.
  --k8s-namespace NAME Kubernetes namespace for --target k8s (default: guardian;
                       dedicated namespace per deployment).
  --release NAME       Helm release name for --target k8s (default: guardian).
  --kube-context CTX   Optional kubeconfig context for kubectl and helm under
                       --target k8s.
  --values PATH        Helm values file path for --target k8s (default:
                       ./secrets/values.yaml, mode 0600, contains no secrets).
  --chart PATH         Helm chart path, .tgz, or oci:// URL for --target k8s
                       (default: ./charts/guardian in a repo checkout, or
                       oci://<namespace>/charts/guardian standalone).
  --chart-version VER  Explicit SemVer Helm chart version for OCI charts under
                       --target k8s (default: latest stable for latest channel,
                       0.0.0-dev for --channel dev-latest).
  --build              Build container images locally from a Guardian repository
                       checkout instead of pulling published GHCR images
                       (Docker Compose only). Enabled automatically for
                       --conflux or a FIPS NODE_BASE.
  --tag TAG            Container image tag to pull (or tag with --build), saved
                       as GUARDIAN_IMAGE_TAG (Docker) or image.tag (Kubernetes).
                       Defaults to latest (or dev-latest under --channel dev-latest).
  --namespace NS       Container image registry/namespace prefix, saved as
                       GUARDIAN_IMAGE_NAMESPACE (Docker) or image.namespace
                       (Kubernetes) (default: ghcr.io/veil-net/guardian).
  --interactive        Force interactive prompts even when stdin/stdout is not a TTY.
  --non-interactive    Never prompt; fail fast if any required setting or file
                       is missing (default when stdin or stdout is not a TTY).
  --no-start           Populate ./secrets/ (and values.yaml in k8s mode) only;
                       do not start Docker Compose or invoke kubectl/helm.
  --force              Overwrite existing configuration and regenerate generated
                       secrets (backing up replaced files and cluster Secrets as
                       <name>.<time>.bak). The realm credential is never touched
                       unless --credential is also given.
                       DESTRUCTIVE on a deployment that has run: the databases
                       keep the passwords they were created with, sessions are
                       invalidated, and whatever was sealed with the old key is
                       unreadable until guardian_seal_key is put back.
  --skip-build         Offline mode: in Docker Compose, build/pull nothing and
                       require already-loaded images (docker load); in Kubernetes,
                       require a local --chart path instead of pulling an OCI chart.
  --channel CHANNEL    The conflux channel: latest (the production release,
                       default on a first run) or dev-latest. Selects the
                       matching published image tag (unless --tag overrides),
                       OCI chart version (latest stable or 0.0.0-dev), or
                       the conflux release fetched under --build. A later run
                       that names neither --channel nor --conflux keeps the
                       channel the deployment already runs.
  --conflux PATH       Docker Compose only: build the API image locally from
                       this conflux instead of pulling or fetching one (requires
                       a repository checkout): a linux/amd64 build, or a release
                       directory (SHA256SUMS and every build it lists). Marked
                       local and never replaced by the API updater.
  --first-admin NAME   Docker Compose only: create the first guardian admin,
                       NAME, if there is no account by that name yet (standalone
                       only, once the stack is up). Its temporary password is
                       written to ./secrets/first-admin.env, never printed;
                       Keycloak makes it set up a one-time code and choose a new
                       password at first sign-in.
  --seed-test-users    Docker Compose only: seed one local account per operator
                       tier -- test-admin, test-manager, test-auditor, test-user
                       -- so each tier can actually be signed in as. Standalone
                       mode only, and NOT FOR AN ACCREDITED DEPLOYMENT: the
                       accounts bypass the realm's CONFIGURE_TOTP requirement
                       and their passwords are written to ./secrets/test-users.env
                       in plaintext -- and kept there, so a later run seeds the
                       same ones.
  -h, --help           This message.
EOF
}

# --------------------------------------------------------------------------
# shared name/format predicates & env-file reader
# --------------------------------------------------------------------------

validate_image_ns() {
  local ns="$1"
  [[ "$ns" =~ ^[a-z0-9]([a-z0-9._:/-]*[a-z0-9])?$ ]] && [[ "$ns" != *//* ]] && [[ "$ns" != *..* ]]
}

validate_image_tag() {
  [[ "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$ ]]
}

validate_volume_prefix() {
  [[ "$1" =~ ^[a-z0-9][a-z0-9_.-]*$ ]]
}

validate_k8s_dns_label() {
  local v="$1" max="${2:-63}"
  [ "${#v}" -ge 1 ] && [ "${#v}" -le "$max" ] && [[ "$v" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]]
}

validate_k8s_object_name() {
  local v="$1"
  [ "${#v}" -ge 1 ] && [ "${#v}" -le 253 ] && [[ "$v" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] && [[ "$v" != *..* ]]
}

validate_k8s_context() {
  local v="$1"
  [ -n "$v" ] && [[ ! "$v" =~ [[:space:][:cntrl:]] ]]
}

validate_chart_version() {
  [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]
}

k8s_fullname() {
  local rel="$1" out
  if [[ "$rel" == *guardian* ]]; then
    out="${rel:0:41}"
  else
    out="${rel}-guardian"
    out="${out:0:41}"
  fi
  while [[ "$out" == *- ]]; do out="${out%-}"; done
  printf '%s' "$out"
}

validate_ca_pem_file() {
  local file="$1"
  [ -f "$file" ] && [ -r "$file" ] || { echo "cannot read CA file: ${file}" >&2; return 1; }
  openssl x509 -in "$file" -noout >/dev/null 2>&1 || { echo "${file} is not a PEM certificate" >&2; return 1; }
  grep -q 'CA:TRUE' < <(openssl x509 -in "$file" -noout -ext basicConstraints 2>/dev/null) \
    || { echo "${file} must be a CA certificate (basicConstraints CA:TRUE)" >&2; return 1; }
}

is_fips_node_base() {
  case "$1" in
    guardian/node-fips:*|*/node-fips:*|*/node-fips@*) return 0 ;;
    *) return 1 ;;
  esac
}

is_valid_admin_username() {
  [[ "$1" =~ ^[a-z0-9][a-z0-9._-]{1,62}$ ]] && [[ "$1" != service-account-* ]]
}

available_profiles() {
  local -a list=("${PROFILES_DIR}"/*.env)
  if [ "${#list[@]}" -eq 0 ] || [ ! -e "${list[0]}" ]; then
    return 0
  fi
  list=("${list[@]##*/}")
  printf '%s' "${list[*]%.env}"
}

AGENCY_KEYS=(
  AGENCY_IDP_DISPLAY_NAME
  AGENCY_IDP_CLIENT_ID
  AGENCY_IDP_CLIENT_SECRET
  AGENCY_IDP_AUTH_URL
  AGENCY_IDP_TOKEN_URL
  AGENCY_IDP_JWKS_URL
  AGENCY_IDP_ISSUER
  AGENCY_GROUP_ADMIN
  AGENCY_GROUP_MANAGER
  AGENCY_GROUP_USER
  AGENCY_GROUP_AUDITOR
)

# load_conf <file> <array> -- the KEY=value lines of an env file, as compose
# reads them: surrounding quotes dropped, and a ' #' comment after an unquoted
# value. Read rather than sourced, because compose's format is not shell -- an
# unquoted value with a space in it, which the agency's display name usually is,
# would run as a command.
load_conf() {
  local -n into="$2"
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    if [[ "$value" =~ ^\"(.*)\"[[:space:]]*$ ]]; then
      local raw="${BASH_REMATCH[1]}" out="" i ch nxt
      for ((i = 0; i < ${#raw}; i++)); do
        ch="${raw:i:1}"
        if [ "$ch" = '\' ] && [ $((i + 1)) -lt "${#raw}" ]; then
          nxt="${raw:i+1:1}"
          case "$nxt" in
            '"'|'\'|'$') out+="$nxt"; i=$((i + 1)); continue ;;
          esac
        fi
        out+="$ch"
      done
      value="$out"
    elif [[ "$value" =~ ^\'(.*)\'[[:space:]]*$ ]]; then
      value="${BASH_REMATCH[1]}"
    else
      value="${value%%[[:space:]]#*}"
      value="${value%"${value##*[![:space:]]}"}"
    fi
    # shellcheck disable=SC2004,SC2034 # a nameref to an associative array: assigns the caller's, and the key needs its $
    into[$key]="$value"
  done < "$1"
}

read_conf_key() {
  local file="$1" key="$2"
  [ -f "$file" ] && [ -r "$file" ] || return 0
  local -A _tmp=()
  load_conf "$file" _tmp
  printf '%s' "${_tmp[$key]:-}"
}

# This machine's primary IPv4 address: the source of its default route. A route
# lookup sends nothing, so it is safe on an air-gapped host, where it simply
# finds no default route and falls through.
detect_host() {
  local ip
  ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1 || true)"
  [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  printf '%s' "${ip:-localhost}"
}

# --------------------------------------------------------------------------
# shared validation & interactive prompt helpers (used by Docker and K8s)
# --------------------------------------------------------------------------

expand_path() {
  local raw="$1"
  case "$raw" in
    \~)   printf '%s' "${HOME}" ;;
    \~/*) printf '%s/%s' "${HOME}" "${raw#\~/}" ;;
    *)    printf '%s' "$raw" ;;
  esac
}

# validate_credential_file <path> [label] -- validates a Guardian realm
# credential (formatVersion=1, kind=realm, required fields, hex keys, timestamps,
# renewal pair, ML-DSA genesis pin) and prints pipe-separated summary fields.
validate_credential_file() {
  local file="$1" label="${2:-secrets/guardian_credential}"
  python3 - "$file" "$label" <<'PYEOF'
import base64, hashlib, json, re, sys
from datetime import datetime, timezone

path = sys.argv[2]
raw = open(sys.argv[1], 'rb').read().decode('utf-8', 'replace').strip()

if raw.startswith('{'):
    text = raw
else:
    try:
        text = base64.b64decode(''.join(raw.split()), validate=True).decode('utf-8')
    except Exception as exc:
        sys.exit(f'{path} is neither base64 nor JSON: {exc}')

try:
    doc = json.loads(text)
except Exception as exc:
    sys.exit(f'{path} is not a JSON document: {exc}')

if doc.get('formatVersion') != 1:
    sys.exit(
        f"{path} is format version {doc.get('formatVersion')!r} and this guardian "
        'understands 1. The two sides change together: download the credential '
        'again against a build that knows this version, or upgrade this one.')

if doc.get('kind') != 'realm':
    sys.exit(
        f"{path} is a {doc.get('kind')!r} manifest and this guardian needs a "
        "'realm' one. An 'anchor' manifest starts a single machine; a 'realm' "
        'manifest is what mints them. Both are base64 of JSON holding a private '
        'key, so check which file was downloaded.')

required = ['genesis', 'parent', 'pub', 'key', 'chain', 'notAfter', 'issuedAt']
missing = [f for f in required if not isinstance(doc.get(f), str) or not doc[f]]
if missing:
    sys.exit(f"{path} is missing: {', '.join(missing)}. That is usually a "
             'truncated download or the wrong file entirely.')

not_hex = [f for f in ('genesis', 'pub', 'key') if not re.fullmatch(r'(?:[0-9a-fA-F]{2})+', doc[f])]
if not_hex:
    sys.exit(f"{path} has a {' and a '.join(not_hex)} that is not hex. That is "
             'usually a damaged copy: take the file again as it was issued.')

def when(field):
    value = doc.get(field)
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        sys.exit(f'{path} has a {field} that is not a timestamp: {value!r}')

max_del = doc.get('maxDelegationLevel')
if max_del is not None and (isinstance(max_del, bool) or not isinstance(max_del, int) or not 0 <= max_del <= 5):
    sys.exit(f'{path} names maxDelegationLevel {max_del!r}, which must be an integer 0..5.')

url, token = doc.get('renewalUrl'), doc.get('renewalToken')
if bool(url) != bool(token):
    sys.exit(f'{path} carries half a renewal pair; it is both renewalUrl and '
             'renewalToken, or neither for a deployment with no egress.')
if url and not url.startswith('https://'):
    sys.exit(f'{path} renews at {url}, and the bearer only travels over https.')

mismatch = ''
if url and token:
    named = token.split('.', 1)[0]
    in_path = re.search(r'/guardians/([^/]+)/delegation$', url)
    if not in_path or in_path.group(1) != named:
        mismatch = f'its renewalToken names guardian {named}, and renewalUrl does not'
    elif doc.get('guardianId') and doc['guardianId'] != named:
        mismatch = f'its renewalToken names guardian {named}, and guardianId is {doc["guardianId"]}'

genesis = bytes.fromhex(doc['genesis'])
suite = {2592: 0x01, 1952: 0x02}.get(len(genesis))
if suite is None:
    sys.exit(f'{path} names a {len(genesis)}-byte genesis, which is no ML-DSA '
             'public key anchor knows.')
pin = 'realm' + base64.b32encode(hashlib.sha3_256(
    b'veilnet/anchor/id/v1' + bytes([0x00, suite]) + genesis
).digest()).decode().lower().rstrip('=')

now = datetime.now(timezone.utc)
not_after, severed = when('notAfter'), when('severedAt')
when('issuedAt')
cut = ''
if not_after <= now:
    cut = f'its delegation expired at {doc["notAfter"]}'
elif severed and severed <= now:
    cut = f'the link above it was severed at {doc["severedAt"]}'

print('|'.join([
    (doc.get('guardianName') or 'a realm credential').replace('|', '/'),
    f'pathLen {max_del}' if max_del is not None else 'pathLen from chain',
    doc.get('realmId') or 'named by its chain',
    'online' if url else 'offline',
    doc['notAfter'],
    cut,
    str(max_del if max_del is not None else ''),
    mismatch,
    pin,
]))
PYEOF
}

validate_cf_token_str() {
  printf '%s' "$1" | python3 -c '
import base64, json, sys
try:
    raw = sys.stdin.read().strip()
    token = json.loads(base64.b64decode(raw + "=" * (-len(raw) % 4), validate=True))
except ValueError:
    sys.exit(1)
sys.exit(0 if isinstance(token, dict) and all(isinstance(token.get(k), str) and token[k] for k in ("a", "t", "s")) else 1)
'
}

cert_matches_key() {
  local cpub kpub
  cpub="$(openssl x509 -in "$1" -noout -pubkey 2>/dev/null || true)"
  kpub="$(openssl pkey -in "$2" -pubout 2>/dev/null || true)"
  [ -n "$cpub" ] && [ -n "$kpub" ] && [ "$cpub" = "$kpub" ]
}

validate_report_marking_val() {
  python3 - "$1" <<'MARK'
import sys, unicodedata
v = sys.argv[1].strip()
ok = (not v) or (len(v) <= 64 and all(not unicodedata.category(c).startswith("C") and c not in '<"\\' for c in v))
sys.exit(0 if ok else 1)
MARK
}

# classify_host <val> -- prints local|ip|dns on stdout, or returns 1 with reason on stderr.
classify_host() {
  local h="$1" o1 o2 o3 o4
  case "$h" in
    "") echo "GUARDIAN_HOST is required" >&2; return 1 ;;
    *[!A-Za-z0-9.-]*)
      echo "GUARDIAN_HOST=${h} wants a DNS name or an IPv4 address -- no scheme, port or path" >&2; return 1 ;;
    localhost|127.0.0.1) echo "local"; return 0 ;;
    *)
      if [[ "$h" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
        IFS=. read -r o1 o2 o3 o4 <<<"$h"
        if [ "$((10#$o1))" -le 255 ] && [ "$((10#$o2))" -le 255 ] && [ "$((10#$o3))" -le 255 ] && [ "$((10#$o4))" -le 255 ]; then
          echo "ip"; return 0
        else
          echo "GUARDIAN_HOST=${h} is not an IPv4 address: each of its four parts is 0-255" >&2; return 1
        fi
      else
        echo "dns"; return 0
      fi ;;
  esac
}

validate_host_ip_val() {
  local ip="$1" primary="$2" o1 o2 o3 o4
  [ -z "$ip" ] && return 0
  if ! [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
    echo "GUARDIAN_HOST_IP=${ip} wants an IPv4 address -- no name, port or scheme. The name is GUARDIAN_HOST." >&2; return 1
  fi
  IFS=. read -r o1 o2 o3 o4 <<<"$ip"
  if [ "$((10#$o1))" -gt 255 ] || [ "$((10#$o2))" -gt 255 ] || [ "$((10#$o3))" -gt 255 ] || [ "$((10#$o4))" -gt 255 ]; then
    echo "GUARDIAN_HOST_IP=${ip} is not an IPv4 address: each of its four parts is 0-255" >&2; return 1
  elif [ "$((10#$o1))" -eq 127 ]; then
    echo "GUARDIAN_HOST_IP=${ip} is loopback: no node or browser reaches this host there. $(detect_host) is this machine's own address." >&2; return 1
  elif [ "$ip" = "$primary" ]; then
    echo "GUARDIAN_HOST_IP=${ip} is GUARDIAN_HOST already. Leave it empty, or make GUARDIAN_HOST the DNS name." >&2; return 1
  fi
}

# prompt_line <var> <prompt> [default] [secret=0|1]
prompt_line() {
  local -n _out="$1"
  local label="$2" def="${3:-}" secret="${4:-0}" answer=""
  if [ -n "$def" ]; then
    if [ "$secret" -eq 1 ]; then
      printf '  %s [<set>]: ' "$label"
    else
      printf '  %s [%s]: ' "$label" "$def"
    fi
  else
    printf '  %s: ' "$label"
  fi
  if [ "$secret" -eq 1 ] && [ -t 0 ]; then
    IFS= read -rs answer || [ -n "$answer" ] || die "setup aborted (unexpected end of input)"
    printf '\n'
  else
    IFS= read -r answer || [ -n "$answer" ] || die "setup aborted (unexpected end of input)"
  fi
  answer="${answer%$'\r'}"
  if [ -z "$answer" ] && [ -n "$def" ]; then
    answer="$def"
  fi
  # shellcheck disable=SC2034
  _out="$answer"
}

# stage_credential_from <source_path> -- validates a realm credential file and
# remembers it in PENDING_CREDENTIAL_SRC. Nothing is written to secrets/ until
# every preflight check passes.
stage_credential_from() {
  local src summary
  src="$(expand_path "$1")"
  [ -f "$src" ] && [ -r "$src" ] || { warn "cannot read credential file: ${src}"; return 1; }
  summary="$(validate_credential_file "$src" "$src")" || return 1
  PENDING_CREDENTIAL_SRC="$src"
  SUMMARY="$summary"
}

# prompt_cf_token -- interactively reads and validates a Cloudflare tunnel
# token (raw base64 string or path to a file containing it) and remembers it in
# PENDING_CF_TOKEN (written to secrets/cloudflared_token only after preflight).
prompt_cf_token() {
  local raw tok p
  while true; do
    prompt_line raw "Cloudflare tunnel token (paste token or file path)" "" 1
    [ -n "$raw" ] || { warn "a Cloudflare tunnel token is required for Cloudflare Tunnel ingress"; continue; }
    p="$(expand_path "$raw")"
    if [ -f "$p" ] && [ -r "$p" ]; then
      tok="$(tr -d '\r\n' < "$p")"
    else
      tok="$(printf '%s' "$raw" | tr -d '[:space:]')"
    fi
    if validate_cf_token_str "$tok"; then
      PENDING_CF_TOKEN="$tok"
      info "validated Cloudflare tunnel token (will save to secrets/cloudflared_token)"
      return 0
    fi
    warn "that is not a valid Cloudflare tunnel token (expected the base64 string after --token from the Cloudflare dashboard)"
  done
}

# --------------------------------------------------------------------------
# argument parsing
# --------------------------------------------------------------------------
while [ $# -gt 0 ]; do
  case "$1" in
    --credential)
      [ $# -ge 2 ] || { usage >&2; die "--credential wants a path to a Guardian realm credential file"; }
      CREDENTIAL_FROM="$2"; shift 2 ;;
    --target)
      [ $# -ge 2 ] || { usage >&2; die "--target wants docker or k8s"; }
      TARGET_FLAG="$2"; shift 2 ;;
    --k8s-namespace)
      [ $# -ge 2 ] || { usage >&2; die "--k8s-namespace wants a Kubernetes namespace"; }
      K8S_NAMESPACE_FLAG="$2"; shift 2 ;;
    --release)
      [ $# -ge 2 ] || { usage >&2; die "--release wants a Helm release name"; }
      K8S_RELEASE_FLAG="$2"; shift 2 ;;
    --kube-context)
      [ $# -ge 2 ] || { usage >&2; die "--kube-context wants a kubeconfig context name"; }
      K8S_CONTEXT_FLAG="$2"; shift 2 ;;
    --values)
      [ $# -ge 2 ] || { usage >&2; die "--values wants a path to a Helm values file"; }
      K8S_VALUES_FLAG="$2"; shift 2 ;;
    --chart)
      [ $# -ge 2 ] || { usage >&2; die "--chart wants a Helm chart path, .tgz, or oci:// URL"; }
      K8S_CHART_FLAG="$2"; shift 2 ;;
    --chart-version)
      [ $# -ge 2 ] || { usage >&2; die "--chart-version wants a SemVer chart version"; }
      K8S_CHART_VERSION_FLAG="$2"; shift 2 ;;
    --build)      BUILD_FLAG=1; shift ;;
    --tag)
      [ $# -ge 2 ] || { usage >&2; die "--tag wants an image tag"; }
      TAG_FLAG="$2"; shift 2 ;;
    --namespace)
      [ $# -ge 2 ] || { usage >&2; die "--namespace wants an image namespace"; }
      NAMESPACE_FLAG="$2"; shift 2 ;;
    --interactive)     INTERACTIVE_MODE="yes"; shift ;;
    --non-interactive) INTERACTIVE_MODE="no"; shift ;;
    --no-start)   START=0; shift ;;
    --force)      FORCE=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --channel)
      [ $# -ge 2 ] || { usage >&2; die "--channel wants latest or dev-latest"; }
      CHANNEL_FLAG="$2"; shift 2 ;;
    --conflux)
      [ $# -ge 2 ] || { usage >&2; die "--conflux wants a conflux build or a release directory"; }
      CONFLUX_FROM="$2"; shift 2 ;;
    --seed-test-users) SEED_TEST_USERS=1; shift ;;
    --first-admin)
      [ $# -ge 2 ] || { usage >&2; die "--first-admin wants a username"; }
      FIRST_ADMIN="$2"; shift 2 ;;
    -h|--help)    usage; exit 0 ;;
    *)            usage >&2; die "unknown argument: $1" ;;
  esac
done

if [ "$BUILD_FLAG" -eq 1 ] && [ "$SKIP_BUILD" -eq 1 ]; then
  die "--build and --skip-build cannot be combined"
fi
if [ -n "$NAMESPACE_FLAG" ]; then
  if ! validate_image_ns "$NAMESPACE_FLAG"; then
    die "--namespace ${NAMESPACE_FLAG}: must be a valid image namespace (lowercase letters, digits, '.', '_', '-', ':', '/')"
  fi
fi
if [ -n "$TAG_FLAG" ]; then
  if ! validate_image_tag "$TAG_FLAG"; then
    die "--tag ${TAG_FLAG}: must be a valid image tag (letters, digits, '.', '_' and '-')"
  fi
fi
if [ -n "$TARGET_FLAG" ]; then
  case "$TARGET_FLAG" in
    docker) TARGET_FLAG="docker" ;;
    k8s|kubernetes) TARGET_FLAG="k8s" ;;
    *) die "--target ${TARGET_FLAG}: must be docker or k8s" ;;
  esac
fi
if [ -n "$K8S_NAMESPACE_FLAG" ] && ! validate_k8s_dns_label "$K8S_NAMESPACE_FLAG" 63; then
  die "--k8s-namespace ${K8S_NAMESPACE_FLAG}: must be a valid RFC 1123 DNS label (1-63 lowercase letters, digits, and '-')"
fi
if [ -n "$K8S_RELEASE_FLAG" ] && ! validate_k8s_dns_label "$K8S_RELEASE_FLAG" 52; then
  die "--release ${K8S_RELEASE_FLAG}: must be a valid Helm release name (1-52 lowercase letters, digits, and '-')"
fi
if [ -n "$K8S_CONTEXT_FLAG" ] && ! validate_k8s_context "$K8S_CONTEXT_FLAG"; then
  die "--kube-context ${K8S_CONTEXT_FLAG}: must not contain whitespace or control characters"
fi
if [ -n "$K8S_CHART_VERSION_FLAG" ] && ! validate_chart_version "$K8S_CHART_VERSION_FLAG"; then
  die "--chart-version ${K8S_CHART_VERSION_FLAG}: must be a valid SemVer2 version (e.g. 0.1.20261217231624 or 0.0.0-dev)"
fi

case "$INTERACTIVE_MODE" in
  yes) INTERACTIVE=1 ;;
  no)  INTERACTIVE=0 ;;
  *)   if [ -t 0 ] && [ -t 1 ]; then INTERACTIVE=1; else INTERACTIVE=0; fi ;;
esac

# Whether setup.sh is running inside a full Guardian repository checkout or as
# a standalone installer copied into a deployment directory.
IN_REPO=0
if [ -f "${ROOT}/api/Dockerfile" ] && [ -d "${ROOT}/profiles" ] && [ -d "${ROOT}/keycloak/realms" ]; then
  IN_REPO=1
fi
STANDALONE=$((1 - IN_REPO))

# --------------------------------------------------------------------------
# deployment target resolution (Docker Compose vs Kubernetes)
# --------------------------------------------------------------------------
HAS_K8S_FLAGS=0
if [ -n "$K8S_NAMESPACE_FLAG" ] || [ -n "$K8S_RELEASE_FLAG" ] || [ -n "$K8S_CONTEXT_FLAG" ] \
   || [ -n "$K8S_VALUES_FLAG" ] || [ -n "$K8S_CHART_FLAG" ] || [ -n "$K8S_CHART_VERSION_FLAG" ]; then
  HAS_K8S_FLAGS=1
fi
HAS_DOCKER_ONLY_FLAGS=0
if [ "$BUILD_FLAG" -eq 1 ] || [ -n "$CONFLUX_FROM" ] || [ "$SEED_TEST_USERS" -eq 1 ] || [ -n "$FIRST_ADMIN" ]; then
  HAS_DOCKER_ONLY_FLAGS=1
fi

if [ "$TARGET_FLAG" = "k8s" ] && [ "$HAS_DOCKER_ONLY_FLAGS" -eq 1 ]; then
  die "--build, --conflux, --seed-test-users, and --first-admin apply to Docker Compose deployments only"
fi
if [ "$TARGET_FLAG" = "docker" ] && [ "$HAS_K8S_FLAGS" -eq 1 ]; then
  die "--k8s-namespace, --release, --kube-context, --values, --chart, and --chart-version apply to Kubernetes (--target k8s) deployments only"
fi
if [ "$HAS_K8S_FLAGS" -eq 1 ] && [ "$HAS_DOCKER_ONLY_FLAGS" -eq 1 ]; then
  die "Kubernetes flags (--k8s-namespace/--release/--kube-context/--values/--chart/--chart-version) cannot be combined with Docker-only flags (--build/--conflux/--seed-test-users/--first-admin)"
fi

DEPLOY_TARGET="$TARGET_FLAG"
if [ -z "$DEPLOY_TARGET" ]; then
  if [ "$HAS_K8S_FLAGS" -eq 1 ]; then
    DEPLOY_TARGET="k8s"
  elif [ "$HAS_DOCKER_ONLY_FLAGS" -eq 1 ]; then
    DEPLOY_TARGET="docker"
  else
    has_docker_state=0
    has_k8s_state=0
    [ -f "$CONFIG" ] && has_docker_state=1
    if [ -f "$K8S_META" ] || [ -f "$K8S_DEFAULT_VALUES" ]; then
      has_k8s_state=1
    fi
    if [ "$has_k8s_state" -eq 1 ] && [ "$has_docker_state" -eq 0 ]; then
      DEPLOY_TARGET="k8s"
    elif [ "$has_docker_state" -eq 1 ] && [ "$has_k8s_state" -eq 0 ]; then
      DEPLOY_TARGET="docker"
    elif [ "$INTERACTIVE" -eq 1 ]; then
      printf '\n  How would you like to deploy Guardian?\n'
      printf '    1  Docker Compose (single host)\n'
      printf '    2  Kubernetes (Helm + existing cert-manager)\n'
      while true; do
        _target_choice=""
        prompt_line _target_choice "Choose 1-2" "1"
        case "$_target_choice" in
          1|docker) DEPLOY_TARGET="docker"; break ;;
          2|k8s|kubernetes) DEPLOY_TARGET="k8s"; break ;;
          *) warn "choose 1 (Docker Compose) or 2 (Kubernetes)" ;;
        esac
      done
    elif [ "$has_docker_state" -eq 1 ] && [ "$has_k8s_state" -eq 1 ]; then
      die "both Docker (secrets/.env) and Kubernetes (secrets/values.yaml or secrets/k8s.env) configuration exist; pass --target docker or --target k8s"
    else
      DEPLOY_TARGET="docker"
    fi
  fi
fi

# --------------------------------------------------------------------------
# Kubernetes (Helm + cert-manager) deployment path
# --------------------------------------------------------------------------

# resolve_user_path <path> -- expands ~ and resolves relative paths against $PWD
# (matching --credential and --conflux).
resolve_user_path() {
  local p
  p="$(expand_path "$1")"
  case "$p" in
    ""|/*) printf '%s' "$p" ;;
    *)     printf '%s/%s' "$PWD" "$p" ;;
  esac
}

# quote_env_val <value> -- double-quotes a value for load_conf-compatible env files.
quote_env_val() {
  local v="$1"
  v="${v//\\/\\\\}"
  v="${v//\"/\\\"}"
  v="${v//\$/\\\$}"
  printf '"%s"' "$v"
}

has_nonempty_secret_file() {
  local f="$1"
  [ -f "$f" ] && [ -r "$f" ] && [ -n "$(tr -d '\r\n' < "$f")" ]
}

# print_cloudflare_steps <host> <service> <ca_pool> -- shared Cloudflare
# dashboard setup and edge-hardening instructions for both Docker (`caddy:8444`)
# and Kubernetes (`caddy-tunnel:8444`) deployments.
print_cloudflare_steps() {
  local host="$1" service="$2" pool="$3"
  cat <<EOF
    In the Cloudflare dashboard (Zero Trust, Networks, Tunnels):
      1. Create a tunnel of type cloudflared and name it.
      2. On its install page, copy the token: the long string after --token.
      3. Add a public hostname: ${host}
           Service             HTTPS  ${service}
           Origin Server Name  ${host}
           CA Pool             ${pool}
           HTTP2 connection    On
           No TLS Verify       Off
      4. On the zone, Network: turn gRPC on. Without it, Cloudflare's edge
         refuses every node's telemetry.
      5. On the zone, SSL/TLS -> Edge Certificates:
           Minimum TLS Version       TLS 1.2 (or TLS 1.3; disables TLS 1.0/1.1 and 3DES)
           Always Use HTTPS          On
           Automatic HTTPS Rewrites  On
           HSTS                      On (max-age 12 months, Include subdomains)
      6. On the zone, Security -> WAF -> Custom rules (block non-standard/orbit ports):
           (http.host eq "${host}" and not (cf.edge.server_port in {80 443})) -> Block
           (Use cf.edge.server_port ne 443 instead if you want port 80 refused outright.)
      7. On the zone, Security -> WAF -> Rate limiting rules:
           Rate-limit POSTs to /auth/realms/*/login-actions/authenticate,
           /auth/realms/*/protocol/openid-connect/token, and /oauth/token
           per IP (e.g. 10 requests / 10s -> Block or Managed Challenge).
      8. Optional (Zero Trust / WAF): restrict /auth/admin* and
         /auth/realms/master* (and optionally the console) by IP allowlist or
         Cloudflare Access while keeping /nodes/*/credential, /ca/*, and
         /opentelemetry.proto.collector.* reachable by nodes.
EOF
}

k8s_cloudflare_steps() {
  local host="$1" origin_ca_secret="$2" pool
  if [ -n "$origin_ca_secret" ]; then
    pool="/etc/cloudflared/ca/ca.crt"
  else
    pool="empty, if your certificate is publicly trusted"
  fi
  print_cloudflare_steps "$host" "caddy-tunnel:8444" "$pool"
}

# k8s_load_values_yaml <file> <assoc_array_name> -- reads a Guardian Helm
# values.yaml into flat dot-separated keys using Python stdlib only (no PyYAML).
# Supports comments, same-indent sequences, multiline block scalars (|/>),
# quoted/unquoted scalars, and propagates parse errors cleanly.
k8s_load_values_yaml() {
  local file="$1"
  local -n _k8s_into="$2"
  [ -f "$file" ] && [ -r "$file" ] || return 0
  local parsed_tmp
  parsed_tmp="$(mktemp "${TMPDIR:-/tmp}/guardian-k8s-parse.XXXXXX")"
  CLEANUP_PATHS+=("$parsed_tmp")
  chmod 600 "$parsed_tmp"
  python3 - "$file" > "$parsed_tmp" <<'PYLOAD' || die "failed to parse Kubernetes values file: ${file}"
import json, re, sys

def parse_scalar(raw):
    s = raw.strip()
    if s in ("", "~", "null", "Null", "NULL"):
        return ""
    if s == "{}":
        return {}
    if s == "[]":
        return []
    if s.startswith('"') and s.endswith('"') and len(s) >= 2:
        try:
            return json.loads(s)
        except Exception:
            return s[1:-1]
    if s.startswith("'") and s.endswith("'") and len(s) >= 2:
        return s[1:-1].replace("''", "'")
    s = re.split(r"[ \t]+#", s, maxsplit=1)[0].strip()
    if s in ("true", "True", "TRUE"):
        return True
    if s in ("false", "False", "FALSE"):
        return False
    if re.fullmatch(r"-?[0-9]+", s):
        return int(s)
    return s

def strip_comment(line):
    in_sq = in_dq = esc = False
    for idx, ch in enumerate(line):
        if esc:
            esc = False
            continue
        if in_dq and ch == "\\":
            esc = True
            continue
        if ch == '"' and not in_sq:
            in_dq = not in_dq
        elif ch == "'" and not in_dq:
            in_sq = not in_sq
        elif ch == "#" and not in_sq and not in_dq and (idx == 0 or line[idx - 1] in (" ", "\t")):
            return line[:idx]
    return line

raw_lines = open(sys.argv[1], encoding="utf-8").read().splitlines()
lines = []
i = 0
while i < len(raw_lines):
    raw = raw_lines[i]
    cleaned = strip_comment(raw).rstrip()
    if not cleaned.strip():
        i += 1
        continue
    indent = len(cleaned) - len(cleaned.lstrip(" "))
    txt = cleaned.lstrip(" ")
    # Handle YAML multiline block scalars (|, |-, |+, >, >-, >+) cleanly so
    # subsequent keys at parent indentation are never truncated.
    m_block = re.match(r"^([^:\n]+?):\s*([|>][+-]?[0-9]*)\s*$", txt)
    if m_block and not txt.startswith("- "):
        key_part = m_block.group(1)
        style = m_block.group(2)
        i += 1
        block_lines = []
        block_indent = None
        while i < len(raw_lines):
            r = raw_lines[i]
            if r.strip() == "":
                block_lines.append("")
                i += 1
                continue
            r_ind = len(r) - len(r.lstrip(" "))
            if r_ind <= indent:
                break
            if block_indent is None:
                block_indent = r_ind
            block_lines.append(r[min(r_ind, block_indent):])
            i += 1
        joined = ("\n" if style.startswith("|") else " ").join(block_lines).strip()
        lines.append((indent, f"{key_part}: {json.dumps(joined)}"))
        continue
    lines.append((indent, txt))
    i += 1

def parse_block(idx):
    if idx >= len(lines):
        return {}, idx
    if lines[idx][1].startswith("- ") or lines[idx][1] == "-":
        arr = []
        base = lines[idx][0]
        while idx < len(lines) and lines[idx][0] == base and (lines[idx][1].startswith("- ") or lines[idx][1] == "-"):
            rest = lines[idx][1][2:].strip() if lines[idx][1].startswith("- ") else ""
            idx += 1
            if ":" in rest and not rest.startswith(('"', "'")):
                k, _, v = rest.partition(":")
                item = {k.strip().strip('"').strip("'"): parse_scalar(v)}
                while idx < len(lines) and lines[idx][0] > base:
                    sub, idx = parse_block(idx)
                    if isinstance(sub, dict):
                        item.update(sub)
                arr.append(item)
            elif rest == "" and idx < len(lines) and lines[idx][0] > base:
                sub, idx = parse_block(idx)
                arr.append(sub)
            else:
                arr.append(parse_scalar(rest))
        return arr, idx
    obj = {}
    base = lines[idx][0]
    while idx < len(lines) and lines[idx][0] == base:
        txt = lines[idx][1]
        if txt.startswith("- ") or txt == "-":
            break
        k, sep, v = txt.partition(":")
        if not sep:
            idx += 1
            continue
        key = k.strip()
        if (key.startswith('"') and key.endswith('"')) or (key.startswith("'") and key.endswith("'")):
            key = parse_scalar(key)
        idx += 1
        v_str = v.strip()
        if v_str == "":
            # Accept both indented blocks (indent > base) and YAML same-indent
            # sequences (indent == base and starts with "- ").
            if idx < len(lines) and (
                lines[idx][0] > base
                or (lines[idx][0] == base and (lines[idx][1].startswith("- ") or lines[idx][1] == "-"))
            ):
                val, idx = parse_block(idx)
            else:
                val = ""
        else:
            val = parse_scalar(v_str)
        obj[str(key)] = val
    return obj, idx

doc, _ = parse_block(0)
if not isinstance(doc, dict):
    sys.exit(0)

def get_path(d, *parts):
    cur = d
    for p in parts:
        if not isinstance(cur, dict) or p not in cur:
            return None
        cur = cur[p]
    return cur

def fmt(val):
    if val is None:
        return ""
    if isinstance(val, bool):
        return "true" if val else "false"
    return str(val).replace("\r", "").replace("\n", "")

mapping = {
    "hostname": ("hostname",),
    "hostIp": ("hostIp",),
    "image.namespace": ("image", "namespace"),
    "image.tag": ("image", "tag"),
    "tls.issuerRef.name": ("tls", "issuerRef", "name"),
    "tls.issuerRef.kind": ("tls", "issuerRef", "kind"),
    "tls.existingSecret": ("tls", "existingSecret"),
    "tls.embedEdgeCaForOtlp": ("tls", "embedEdgeCaForOtlp"),
    "tls.otlpCaSecretName": ("tls", "otlpCaSecretName"),
    "profile": ("profile",),
    "reportMarking": ("reportMarking",),
    "mode": ("mode",),
    "brokered.idpDisplayName": ("brokered", "idpDisplayName"),
    "brokered.idpIssuer": ("brokered", "idpIssuer"),
    "brokered.idpAuthUrl": ("brokered", "idpAuthUrl"),
    "brokered.idpTokenUrl": ("brokered", "idpTokenUrl"),
    "brokered.idpJwksUrl": ("brokered", "idpJwksUrl"),
    "brokered.idpClientId": ("brokered", "idpClientId"),
    "brokered.groupAdmin": ("brokered", "groupAdmin"),
    "brokered.groupManager": ("brokered", "groupManager"),
    "brokered.groupAuditor": ("brokered", "groupAuditor"),
    "brokered.groupUser": ("brokered", "groupUser"),
    "console.protect": ("console", "protect"),
    "console.audit": ("console", "audit"),
    "console.data": ("console", "data"),
    "overlay.nodeCredentialDays": ("overlay", "nodeCredentialDays"),
    "overlay.delegationDays": ("overlay", "delegationDays"),
    "overlay.renewalLeadDays": ("overlay", "renewalLeadDays"),
    "overlay.consoleControl": ("overlay", "consoleControl"),
    "overlay.confluxUpdates": ("overlay", "confluxUpdates"),
    "overlay.idpConnectors": ("overlay", "idpConnectors"),
    "secrets.guardianCredentialExistingSecret": ("secrets", "guardianCredentialExistingSecret"),
    "secrets.existingSecret": ("secrets", "existingSecret"),
    "serviceNames.postgres": ("serviceNames", "postgres"),
    "edge.service.type": ("edge", "service", "type"),
    "ingress.enabled": ("ingress", "enabled"),
    "ingress.className": ("ingress", "className"),
    "ingress.annotateIssuer": ("ingress", "annotateIssuer"),
    "cloudflared.enabled": ("cloudflared", "enabled"),
    "cloudflared.tokenExistingSecret": ("cloudflared", "tokenExistingSecret"),
    "cloudflared.originCaSecretName": ("cloudflared", "originCaSecretName"),
    "storageClass": ("postgres", "persistence", "storageClass"),
    "keycloak.bootstrapAdminUsername": ("keycloak", "bootstrapAdminUsername"),
    "keycloak.logLevel": ("keycloak", "logLevel"),
    "networkPolicy.enabled": ("networkPolicy", "enabled"),
}

for out_key, path in mapping.items():
    v = get_path(doc, *path)
    if v is not None:
        print(f"{out_key}={fmt(v)}")

pull = get_path(doc, "image", "pullSecrets")
if isinstance(pull, list):
    names = [item["name"] for item in pull if isinstance(item, dict) and item.get("name")]
    if names:
        print(f"image.pullSecret={fmt(names[0])}")

wa = get_path(doc, "workloadAnnotations")
if isinstance(wa, dict) and str(wa.get("reloader.stakater.com/auto", "")).lower() == "true":
    print("reloader=true")
PYLOAD

  local line key val
  while IFS= read -r line; do
    key="${line%%=*}"
    val="${line#*=}"
    [ -n "$key" ] || continue
    # shellcheck disable=SC2004,SC2034
    _k8s_into[$key]="$val"
  done < "$parsed_tmp"
  rm -f "$parsed_tmp"
}

# k8s_patch_values_yaml <src_file> <dest_file> <assoc_array_name> <changed_keys...>
# Surgically updates ONLY the named dot-separated scalar keys in an existing
# values.yaml, preserving all custom sections (ingress.annotations, resources,
# nodeSelector, multiline loginBanner, comments, ordering) verbatim.
k8s_patch_values_yaml() {
  local src="$1" dest="$2"
  local -n _pkv="$3"
  shift 3
  local patch_tmp
  patch_tmp="$(mktemp "${TMPDIR:-/tmp}/guardian-k8s-patch.XXXXXX")"
  CLEANUP_PATHS+=("$patch_tmp")
  chmod 600 "$patch_tmp"
  local k
  for k in "$@"; do
    [ -n "$k" ] || continue
    printf '%s=%s\n' "$k" "${_pkv[$k]:-}" >> "$patch_tmp"
  done

  python3 - "$src" "$dest" "$patch_tmp" <<'PYPATCH' || die "failed to patch ${src}"
import json, re, sys

src, dst, patch_path = sys.argv[1:4]
bool_keys = {
    "tls.embedEdgeCaForOtlp", "console.protect", "console.audit", "console.data",
    "overlay.consoleControl", "overlay.confluxUpdates", "overlay.idpConnectors",
    "ingress.enabled", "ingress.annotateIssuer",
    "cloudflared.enabled", "networkPolicy.enabled",
}
int_keys = {
    "overlay.nodeCredentialDays", "overlay.delegationDays", "overlay.renewalLeadDays",
}

updates = {}
for line in open(patch_path, encoding="utf-8").read().splitlines():
    if "=" in line:
        k, v = line.split("=", 1)
        updates[k] = v

def strip_inline_comment(s):
    in_sq = in_dq = esc = False
    for idx, ch in enumerate(s):
        if esc:
            esc = False
            continue
        if in_dq and ch == "\\":
            esc = True
            continue
        if ch == '"' and not in_sq:
            in_dq = not in_dq
        elif ch == "'" and not in_dq:
            in_sq = not in_sq
        elif ch == "#" and not in_sq and not in_dq and (idx == 0 or s[idx - 1] in (" ", "\t")):
            return s[:idx]
    return s

def fmt_val(k, v):
    if k in bool_keys:
        return "true" if str(v).lower() in ("true", "on", "yes", "1") else "false"
    if k in int_keys and re.fullmatch(r"[0-9]+", str(v)):
        return str(int(v))
    return json.dumps(str(v), ensure_ascii=False)

def parse_key_line(line):
    stripped = line.lstrip(" ")
    indent = len(line) - len(stripped)
    if not stripped or stripped.startswith("#") or stripped.startswith("- ") or stripped == "-":
        return None
    m = re.match(r'^("[^"]+"|\'[^\']+\'|[^:#\s][^:#]*?):(.*)$', stripped)
    if not m:
        return None
    raw_k = m.group(1).strip()
    rest = m.group(2)
    key = raw_k[1:-1] if (raw_k.startswith('"') and raw_k.endswith('"')) or (raw_k.startswith("'") and raw_k.endswith("'")) else raw_k
    return indent, raw_k, key, rest

raw_lines = open(src, encoding="utf-8").read().splitlines()
out = []
stack = []  # list of (indent, key)
replaced = set()
block_scalar_parent_indent = None

for line in raw_lines:
    stripped = line.lstrip(" ")
    indent = len(line) - len(stripped)
    if block_scalar_parent_indent is not None:
        if stripped == "" or indent > block_scalar_parent_indent:
            out.append(line)
            continue
        block_scalar_parent_indent = None

    parsed = parse_key_line(line)
    if not parsed:
        out.append(line)
        continue

    indent, raw_k, key, rest = parsed
    while stack and stack[-1][0] >= indent:
        stack.pop()
    stack.append((indent, key))
    dot_path = ".".join(k for _, k in stack)

    rest_no_comment = strip_inline_comment(rest).strip()
    if re.fullmatch(r"[|>][+-]?[0-9]*", rest_no_comment):
        block_scalar_parent_indent = indent
        out.append(line)
        continue

    if dot_path in updates:
        out.append(f'{" " * indent}{raw_k}: {fmt_val(dot_path, updates[dot_path])}')
        replaced.add(dot_path)
    else:
        out.append(line)

missing = [k for k in updates if k not in replaced]
for dot_path in missing:
    parts = dot_path.split(".")
    val_str = fmt_val(dot_path, updates[dot_path])
    if len(parts) == 1:
        out.append(f"{parts[0]}: {val_str}")
        continue

    # Find the deepest existing ancestor prefix of parent_parts so we never
    # emit duplicate top-level or intermediate YAML mapping blocks.
    parent_parts = parts[:-1]
    leaf = parts[-1]
    best_depth = 0
    best_idx = None
    best_indent = 0
    best_is_empty_flow = False
    p_stack = []
    in_block = None

    for idx, line in enumerate(out):
        st = line.lstrip(" ")
        ind = len(line) - len(st)
        if in_block is not None:
            if st == "" or ind > in_block:
                continue
            in_block = None
        parsed = parse_key_line(line)
        if not parsed:
            continue
        ind, _rk, k_clean, rest = parsed
        while p_stack and p_stack[-1][0] >= ind:
            p_stack.pop()
        p_stack.append((ind, k_clean))
        rest_clean = strip_inline_comment(rest).strip()
        if re.fullmatch(r"[|>][+-]?[0-9]*", rest_clean):
            in_block = ind
            continue
        cur_path = [k for _, k in p_stack]
        if len(cur_path) <= len(parent_parts) and cur_path == parent_parts[:len(cur_path)]:
            if rest_clean in ("", "{}") and len(cur_path) >= best_depth:
                best_depth = len(cur_path)
                best_idx = idx
                best_indent = ind
                best_is_empty_flow = (rest_clean == "{}")

    if best_idx is not None:
        # Expand `parent: {}` to `parent:` before inserting children beneath it.
        if best_is_empty_flow:
            _i, rk, _k, _r = parse_key_line(out[best_idx])
            out[best_idx] = f'{" " * best_indent}{rk}:'
        # Infer child indentation step from the first existing child line under
        # best_idx (defaulting to 2 spaces when none exists).
        step = 2
        for probe in range(best_idx + 1, len(out)):
            pst = out[probe].lstrip(" ")
            if not pst or pst.startswith("#"):
                continue
            pind = len(out[probe]) - len(pst)
            if pind <= best_indent:
                break
            step = pind - best_indent
            break
        insert_lines = []
        cur_ind = best_indent + step
        for seg in parent_parts[best_depth:]:
            insert_lines.append(f'{" " * cur_ind}{seg}:')
            cur_ind += step
        insert_lines.append(f'{" " * cur_ind}{leaf}: {val_str}')
        out[best_idx + 1:best_idx + 1] = insert_lines
    else:
        out.append("")
        for depth, seg in enumerate(parent_parts):
            out.append(f'{"  " * depth}{seg}:')
        out.append(f'{"  " * len(parent_parts)}{leaf}: {val_str}')

with open(dst, "w", encoding="utf-8") as fh:
    fh.write("\n".join(out) + "\n")
PYPATCH
  rm -f "$patch_tmp"
}

# k8s_render_values_yaml <dest_file> <assoc_array_name> -- renders clean,
# deterministic, zero-secret Helm values.yaml using strict YAML 1.2 quoting.
k8s_render_values_yaml() {
  local dest="$1"
  local -n _kv="$2"
  local payload_file
  payload_file="$(mktemp "${TMPDIR:-/tmp}/guardian-k8s-kv.XXXXXX")"
  CLEANUP_PATHS+=("$payload_file")
  chmod 600 "$payload_file"
  local k
  for k in "${!_kv[@]}"; do
    [ -n "$k" ] || continue
    printf '%s=%s\n' "$k" "${_kv[$k]}" >> "$payload_file"
  done

  python3 - "$payload_file" "$dest" <<'PYRENDER'
import json, re, sys

kv = {}
for line in open(sys.argv[1], encoding="utf-8").read().splitlines():
    if "=" in line:
        k, v = line.split("=", 1)
        kv[k] = v

def q(s):
    return json.dumps(str(s), ensure_ascii=False)

def b(k, default=False):
    raw = kv.get(k, "")
    if raw == "":
        return "true" if default else "false"
    return "true" if raw.lower() in ("true", "on", "yes", "1") else "false"

def num(k, default):
    raw = kv.get(k, "")
    return str(int(raw)) if re.fullmatch(r"[0-9]+", raw) else str(default)

pull_secret = kv.get("image.pullSecret", "")
sc = kv.get("storageClass", "")
reloader = b("reloader", False) == "true"

lines = [
    "# Guardian Kubernetes Helm values generated by setup.sh.",
    "# Contains no plaintext secrets -- all Secrets are reconciled via kubectl.",
    "",
    f'hostname: {q(kv.get("hostname", ""))}',
    f'hostIp: {q(kv.get("hostIp", ""))}',
    "",
    "image:",
    f'  namespace: {q(kv.get("image.namespace", "ghcr.io/veil-net/guardian"))}',
    f'  tag: {q(kv.get("image.tag", "latest"))}',
]
if pull_secret:
    lines += [
        "  pullSecrets:",
        f"    - name: {q(pull_secret)}",
    ]
else:
    lines.append("  pullSecrets: []")

lines += [
    "",
    "tls:",
    "  issuerRef:",
    f'    name: {q(kv.get("tls.issuerRef.name", ""))}',
    f'    kind: {q(kv.get("tls.issuerRef.kind", "ClusterIssuer"))}',
    '    group: "cert-manager.io"',
    f'  existingSecret: {q(kv.get("tls.existingSecret", ""))}',
    f'  embedEdgeCaForOtlp: {b("tls.embedEdgeCaForOtlp", False)}',
    f'  otlpCaSecretName: {q(kv.get("tls.otlpCaSecretName", ""))}',
    "",
    f'profile: {q(kv.get("profile", "us-dod"))}',
    f'reportMarking: {q(kv.get("reportMarking", ""))}',
    f'mode: {q(kv.get("mode", "standalone"))}',
]

if kv.get("mode", "standalone") == "brokered":
    lines += [
        "",
        "brokered:",
        f'  idpDisplayName: {q(kv.get("brokered.idpDisplayName", "Agency SSO"))}',
        f'  idpIssuer: {q(kv.get("brokered.idpIssuer", ""))}',
        f'  idpAuthUrl: {q(kv.get("brokered.idpAuthUrl", ""))}',
        f'  idpTokenUrl: {q(kv.get("brokered.idpTokenUrl", ""))}',
        f'  idpJwksUrl: {q(kv.get("brokered.idpJwksUrl", ""))}',
        f'  idpClientId: {q(kv.get("brokered.idpClientId", ""))}',
        f'  groupAdmin: {q(kv.get("brokered.groupAdmin", "/guardian-admins"))}',
        f'  groupManager: {q(kv.get("brokered.groupManager", "/guardian-managers"))}',
        f'  groupAuditor: {q(kv.get("brokered.groupAuditor", "/guardian-auditors"))}',
        f'  groupUser: {q(kv.get("brokered.groupUser", "/guardian-users"))}',
    ]

lines += [
    "",
    "console:",
    f'  protect: {b("console.protect", True)}',
    f'  audit: {b("console.audit", True)}',
    f'  data: {b("console.data", True)}',
    "",
    "overlay:",
    f'  nodeCredentialDays: {num("overlay.nodeCredentialDays", 90)}',
    f'  delegationDays: {num("overlay.delegationDays", 180)}',
    f'  renewalLeadDays: {num("overlay.renewalLeadDays", 14)}',
    f'  consoleControl: {b("overlay.consoleControl", True)}',
    f'  confluxUpdates: {b("overlay.confluxUpdates", True)}',
    f'  idpConnectors: {b("overlay.idpConnectors", False)}',
    "",
    "secrets:",
    f'  guardianCredentialExistingSecret: {q(kv.get("secrets.guardianCredentialExistingSecret", ""))}',
    '  guardianCredentialKey: "guardian_credential"',
    f'  existingSecret: {q(kv.get("secrets.existingSecret", ""))}',
    "",
    "edge:",
    "  service:",
    f'    type: {q(kv.get("edge.service.type", "LoadBalancer"))}',
    "",
    "ingress:",
    f'  enabled: {b("ingress.enabled", False)}',
    f'  className: {q(kv.get("ingress.className", ""))}',
    f'  annotateIssuer: {b("ingress.annotateIssuer", False)}',
    "",
    "cloudflared:",
    f'  enabled: {b("cloudflared.enabled", False)}',
    f'  tokenExistingSecret: {q(kv.get("cloudflared.tokenExistingSecret", ""))}',
    '  tokenSecretKey: "cloudflared_token"',
    f'  originCaSecretName: {q(kv.get("cloudflared.originCaSecretName", ""))}',
    "",
    "postgres:",
    "  persistence:",
    f"    storageClass: {q(sc)}",
    "",
    "keycloak:",
    f'  bootstrapAdminUsername: {q(kv.get("keycloak.bootstrapAdminUsername", "bootstrap-admin"))}',
    f'  logLevel: {q(kv.get("keycloak.logLevel", "info"))}',
    "  persistence:",
    f"    storageClass: {q(sc)}",
    "",
    "api:",
    "  confluxPersistence:",
    f"    storageClass: {q(sc)}",
    "",
    "prometheus:",
    "  persistence:",
    f"    storageClass: {q(sc)}",
    "",
    "networkPolicy:",
    f'  enabled: {b("networkPolicy.enabled", True)}',
]

if reloader:
    lines += [
        "",
        "workloadAnnotations:",
        '  reloader.stakater.com/auto: "true"',
    ]

with open(sys.argv[2], "w", encoding="utf-8") as fh:
    fh.write("\n".join(lines) + "\n")
PYRENDER
  rm -f "$payload_file"
}

k8s_prompt_ca_file() {
  local -n _ca_out="$1"
  local label="$2" required="${3:-0}" def_ca="${4:-}"
  local ca_in ca_abs why
  if [ -z "$def_ca" ]; then
    if [ -f "${SECRETS}/ca.crt" ] && validate_ca_pem_file "${SECRETS}/ca.crt" 2>/dev/null; then
      def_ca="${SECRETS}/ca.crt"
    elif [ -f "${SECRETS}/edge-ca.crt" ] && validate_ca_pem_file "${SECRETS}/edge-ca.crt" 2>/dev/null; then
      def_ca="${SECRETS}/edge-ca.crt"
    fi
  fi
  while true; do
    prompt_line ca_in "$label" "$def_ca"
    if [ -z "$ca_in" ]; then
      if [ "$required" -eq 1 ]; then
        warn "a CA certificate PEM file is required"
        continue
      fi
      # shellcheck disable=SC2034
      _ca_out=""
      return 0
    fi
    ca_abs="$(resolve_user_path "$ca_in")"
    if why="$(validate_ca_pem_file "$ca_abs" 2>&1)"; then
      # shellcheck disable=SC2034
      _ca_out="$ca_abs"
      return 0
    fi
    warn "$why"
    def_ca=""
  done
}

run_k8s_setup() {
  step "Preflight (Kubernetes)"
  local cmd
  for cmd in openssl python3; do
    command -v "$cmd" >/dev/null 2>&1 || die "required command not found: ${cmd}"
  done
  if [ "$START" -eq 1 ]; then
    for cmd in kubectl helm; do
      command -v "$cmd" >/dev/null 2>&1 || die "required command not found for Kubernetes deployment: ${cmd}"
    done
  fi
  info "openssl $(openssl version | awk '{print $2}')"

  if [ -n "$CHANNEL_FLAG" ]; then
    case "$CHANNEL_FLAG" in
      latest|dev-latest) ;;
      *) die "--channel ${CHANNEL_FLAG}: the channels are latest (the production release) and dev-latest (conflux's dev build)" ;;
    esac
  fi

  # Load prior Kubernetes deployment metadata when updating (without --force).
  local -A KMETA=()
  if [ "$FORCE" -eq 0 ] && [ -f "$K8S_META" ] && [ -r "$K8S_META" ]; then
    load_conf "$K8S_META" KMETA
  fi

  local k8s_values="${K8S_VALUES_FLAG:-${KMETA[K8S_VALUES]:-$K8S_DEFAULT_VALUES}}"
  k8s_values="$(resolve_user_path "$k8s_values")"

  local is_update=0
  local -A KV=()
  local -a K8S_CHANGED_KEYS=()
  if [ "$FORCE" -eq 0 ] && [ -f "$k8s_values" ] && [ -r "$k8s_values" ]; then
    is_update=1
    k8s_load_values_yaml "$k8s_values" KV
  fi

  # Refuse silent release/namespace drift against an existing deployment without --force.
  if [ "$FORCE" -eq 0 ] && [ "$is_update" -eq 1 ]; then
    if [ -n "$K8S_RELEASE_FLAG" ] && [ -n "${KMETA[K8S_RELEASE]:-}" ] && [ "$K8S_RELEASE_FLAG" != "${KMETA[K8S_RELEASE]}" ]; then
      die "--release ${K8S_RELEASE_FLAG} differs from existing deployment release '${KMETA[K8S_RELEASE]}' in ${K8S_META}; use a separate deployment directory or pass --force"
    fi
    if [ -n "$K8S_NAMESPACE_FLAG" ] && [ -n "${KMETA[K8S_NAMESPACE]:-}" ] && [ "$K8S_NAMESPACE_FLAG" != "${KMETA[K8S_NAMESPACE]}" ]; then
      die "--k8s-namespace ${K8S_NAMESPACE_FLAG} differs from existing deployment namespace '${KMETA[K8S_NAMESPACE]}' in ${K8S_META}; use a separate deployment directory or pass --force"
    fi
  fi

  local k8s_context="${K8S_CONTEXT_FLAG:-${KMETA[K8S_CONTEXT]:-}}"
  local k8s_ns="${K8S_NAMESPACE_FLAG:-${KMETA[K8S_NAMESPACE]:-}}"
  local k8s_release="${K8S_RELEASE_FLAG:-${KMETA[K8S_RELEASE]:-}}"
  local k8s_channel="${CHANNEL_FLAG:-${KMETA[K8S_CHANNEL]:-latest}}"
  local k8s_image_ns="${NAMESPACE_FLAG:-${KV[image.namespace]:-${KMETA[K8S_IMAGE_NAMESPACE]:-ghcr.io/veil-net/guardian}}}"
  local k8s_image_tag=""
  if [ -n "$TAG_FLAG" ]; then
    k8s_image_tag="$TAG_FLAG"
  elif [ -n "$CHANNEL_FLAG" ]; then
    k8s_image_tag="$CHANNEL_FLAG"
  elif [ -n "${KV[image.tag]:-}" ]; then
    k8s_image_tag="${KV[image.tag]}"
  elif [ -n "${KMETA[K8S_IMAGE_TAG]:-}" ]; then
    k8s_image_tag="${KMETA[K8S_IMAGE_TAG]}"
  else
    k8s_image_tag="$k8s_channel"
  fi
  local k8s_otlp_ca_file="${KMETA[K8S_OTLP_CA_FILE]:-}"
  local k8s_origin_ca_file="${KMETA[K8S_ORIGIN_CA_FILE]:-}"
  local pending_idp_secret=""
  local k8s_cf_steps_shown=0
  local k8s_cf_steps_had_ca=0

  # Re-validate metadata loaded from secrets/k8s.env.
  if [ -n "$k8s_ns" ] && ! validate_k8s_dns_label "$k8s_ns" 63; then
    die "invalid K8S_NAMESPACE='${k8s_ns}' in ${K8S_META}"
  fi
  if [ -n "$k8s_release" ] && ! validate_k8s_dns_label "$k8s_release" 52; then
    die "invalid K8S_RELEASE='${k8s_release}' in ${K8S_META}"
  fi
  if [ -n "$k8s_context" ] && ! validate_k8s_context "$k8s_context"; then
    die "invalid K8S_CONTEXT='${k8s_context}' in ${K8S_META}"
  fi
  if [ -n "${KMETA[K8S_CHART_VERSION]:-}" ] && ! validate_chart_version "${KMETA[K8S_CHART_VERSION]}"; then
    die "invalid K8S_CHART_VERSION='${KMETA[K8S_CHART_VERSION]}' in ${K8S_META}"
  fi
  case "$k8s_channel" in
    latest|dev-latest) ;;
    *) die "invalid K8S_CHANNEL='${k8s_channel}' in ${K8S_META}" ;;
  esac
  if ! validate_image_ns "$k8s_image_ns"; then
    die "invalid image.namespace='${k8s_image_ns}'"
  fi
  if ! validate_image_tag "$k8s_image_tag"; then
    die "invalid image.tag='${k8s_image_tag}'"
  fi

  # Track explicit image CLI overrides for surgical values.yaml patching.
  if [ "$is_update" -eq 1 ]; then
    [ "$k8s_image_ns" = "${KV[image.namespace]:-}" ] || K8S_CHANGED_KEYS+=(image.namespace)
    [ "$k8s_image_tag" = "${KV[image.tag]:-}" ] || K8S_CHANGED_KEYS+=(image.tag)
  fi

  # Validate explicit --credential upfront before touching anything.
  if [ -n "$CREDENTIAL_FROM" ]; then
    stage_credential_from "$CREDENTIAL_FROM" || die "invalid --credential ${CREDENTIAL_FROM}"
  fi

  local val next_kind host_kind=""
  if [ "$is_update" -eq 0 ] && [ "$INTERACTIVE" -eq 1 ]; then
    step "Guided first-time Kubernetes installation"

    # 1. Cluster targeting (context, namespace, Helm release)
    if [ -z "$K8S_CONTEXT_FLAG" ]; then
      local def_ctx="$k8s_context"
      if [ -z "$def_ctx" ] && [ "$START" -eq 1 ] && command -v kubectl >/dev/null 2>&1; then
        def_ctx="$(kubectl config current-context 2>/dev/null || true)"
      fi
      while true; do
        prompt_line val "Kubeconfig context (Enter for current default)" "$def_ctx"
        if [ -z "$val" ] || validate_k8s_context "$val"; then
          k8s_context="$val"
          break
        fi
        warn "kubeconfig context must not contain whitespace or control characters"
      done
    fi
    if [ -z "$K8S_NAMESPACE_FLAG" ]; then
      while true; do
        prompt_line val "Kubernetes namespace (dedicated per deployment)" "${k8s_ns:-guardian}"
        if validate_k8s_dns_label "$val" 63; then
          k8s_ns="$val"
          break
        fi
        warn "namespace must be 1-63 lowercase letters, digits, and '-' (RFC 1123 label)"
      done
    fi
    if [ -z "$K8S_RELEASE_FLAG" ]; then
      while true; do
        prompt_line val "Helm release name" "${k8s_release:-guardian}"
        if validate_k8s_dns_label "$val" 52; then
          k8s_release="$val"
          break
        fi
        warn "release name must be 1-52 lowercase letters, digits, and '-'"
      done
    fi

    # 2. Realm credential (auto-discovers secrets/guardian_credential if present)
    if [ -z "$PENDING_CREDENTIAL_SRC" ]; then
      if [ -f "$CREDENTIAL" ] && [ -s "$CREDENTIAL" ] && SUMMARY="$(validate_credential_file "$CREDENTIAL")"; then
        :
      else
        [ ! -e "$CREDENTIAL" ] || warn "existing secrets/guardian_credential is invalid -- point at a valid credential to replace it"
        local def_cred=""
        if [ -f "${ROOT}/guardian.credentials" ] && [ -r "${ROOT}/guardian.credentials" ]; then
          def_cred="${ROOT}/guardian.credentials"
        elif [ -f "${ROOT}/guardian_credential" ] && [ -r "${ROOT}/guardian_credential" ]; then
          def_cred="${ROOT}/guardian_credential"
        fi
        while true; do
          prompt_line val "Path to Guardian realm credential file" "$def_cred"
          [ -n "$val" ] || { warn "a Guardian realm credential file is required"; continue; }
          if stage_credential_from "$val"; then
            break
          fi
          def_cred=""
        done
      fi
    fi

    local cred_name="" cred_del="" _cred_realm="" cred_renewal="" cred_notafter="" cred_cut="" _cred_del="" cred_mismatch="" _rest=""
    IFS='|' read -r cred_name cred_del _cred_realm cred_renewal cred_notafter cred_cut _cred_del cred_mismatch _rest <<<"$SUMMARY"
    info "credential   ${cred_name} -- ${cred_del}, renewal ${cred_renewal}, delegated until ${cred_notafter}"
    [ -z "$cred_cut" ] || warn "realm credential: ${cred_cut}"
    [ -z "$cred_mismatch" ] || warn "realm credential: ${cred_mismatch}"

    # 3. Public hostname
    while true; do
      prompt_line val "Guardian hostname (DNS name or IPv4 address, no scheme/port)" "${KV[hostname]:-}"
      if next_kind="$(classify_host "$val")"; then
        host_kind="$next_kind"
        KV[hostname]="$val"
        break
      fi
    done

    # 4. Exposure mode (LoadBalancer / Kubernetes Ingress / Cloudflare Tunnel)
    local reach_choice=""
    printf '\n  How will browsers and nodes reach Guardian in Kubernetes?\n'
    printf '    1  LoadBalancer Service on port 443 (recommended: direct HTTPS + HTTP/2 + OTLP/gRPC)\n'
    printf '    2  Kubernetes Ingress (ClusterIP Service behind an existing Ingress controller)\n'
    printf '    3  Cloudflare Tunnel (no inbound port; routes to internal caddy-tunnel:8444)\n'
    while true; do
      prompt_line reach_choice "Choose 1-3" "1"
      case "$reach_choice" in 1|2|3) break ;; *) warn "choose 1, 2 or 3" ;; esac
    done

    KV[hostIp]=""
    KV[ingress.enabled]="false"
    KV[ingress.className]=""
    KV[ingress.annotateIssuer]="false"
    KV[cloudflared.enabled]="false"
    KV[cloudflared.tokenExistingSecret]=""
    KV[cloudflared.originCaSecretName]=""
    k8s_origin_ca_file=""

    local fullname
    fullname="$(k8s_fullname "$k8s_release")"

    case "$reach_choice" in
      1)
        KV[edge.service.type]="LoadBalancer"
        while true; do
          prompt_line val "Optional second IPv4 address for edge SAN (Enter to skip)" "${KV[hostIp]:-}"
          if validate_host_ip_val "$val" "${KV[hostname]}"; then
            KV[hostIp]="$val"
            break
          fi
        done ;;
      2)
        KV[edge.service.type]="ClusterIP"
        KV[ingress.enabled]="true"
        while [ "$host_kind" != dns ]; do
          warn "Kubernetes Ingress requires a DNS hostname (not ${KV[hostname]:-<empty>})"
          prompt_line val "Guardian DNS name" ""
          if next_kind="$(classify_host "$val")"; then
            host_kind="$next_kind"
            KV[hostname]="$val"
          fi
        done
        info "Configure TLS passthrough (recommended) or HTTPS backend + HTTP/2/gRPC on your Ingress controller."
        while true; do
          prompt_line val "Ingress className (Enter for cluster default)" "${KV[ingress.className]:-}"
          if [ -z "$val" ] || validate_k8s_object_name "$val"; then
            KV[ingress.className]="$val"
            break
          fi
          warn "Ingress className must be a valid Kubernetes resource name"
        done
        prompt_line val "Annotate Ingress for cert-manager ingress-shim instead of chart Certificate? (y/N)" "n"
        case "$val" in y|Y|yes|YES) KV[ingress.annotateIssuer]="true" ;; *) KV[ingress.annotateIssuer]="false" ;; esac ;;
      3)
        KV[edge.service.type]="ClusterIP"
        KV[cloudflared.enabled]="true"
        KV[cloudflared.tokenExistingSecret]="${fullname}-cloudflared-token"
        while [ "$host_kind" != dns ]; do
          warn "a Cloudflare tunnel needs a public DNS name (not ${KV[hostname]:-<empty>})"
          prompt_line val "Guardian DNS name" ""
          if next_kind="$(classify_host "$val")"; then
            host_kind="$next_kind"
            KV[hostname]="$val"
          fi
        done
        if [ -f "${SECRETS}/cloudflared_token" ] && [ -s "${SECRETS}/cloudflared_token" ] \
           && validate_cf_token_str "$(tr -d '\r\n' < "${SECRETS}/cloudflared_token")"; then
          info "using Cloudflare tunnel token from secrets/cloudflared_token"
        else
          k8s_cloudflare_steps "${KV[hostname]}" ""
          k8s_cf_steps_shown=1
          prompt_cf_token
        fi ;;
    esac

    # 5. Edge TLS via existing cert-manager (or existing TLS Secret)
    local tls_choice=""
    printf '\n  Edge TLS certificate (assumes cert-manager is already installed):\n'
    printf '    1  cert-manager ClusterIssuer (recommended)\n'
    printf '    2  cert-manager Issuer (namespace-scoped)\n'
    printf '    3  Existing kubernetes.io/tls Secret in namespace %s\n' "$k8s_ns"
    while true; do
      prompt_line tls_choice "Choose 1-3" "1"
      case "$tls_choice" in 1|2|3) break ;; *) warn "choose 1, 2 or 3" ;; esac
    done

    KV[tls.issuerRef.name]=""
    KV[tls.issuerRef.kind]="ClusterIssuer"
    KV[tls.existingSecret]=""
    KV[tls.embedEdgeCaForOtlp]="false"
    KV[tls.otlpCaSecretName]=""
    k8s_otlp_ca_file=""

    case "$tls_choice" in
      1|2)
        if [ "$tls_choice" = "2" ]; then
          KV[tls.issuerRef.kind]="Issuer"
        else
          KV[tls.issuerRef.kind]="ClusterIssuer"
        fi
        while true; do
          prompt_line val "cert-manager ${KV[tls.issuerRef.kind]} name" ""
          if validate_k8s_object_name "$val"; then
            KV[tls.issuerRef.name]="$val"
            break
          fi
          warn "${KV[tls.issuerRef.kind]} name must be a valid Kubernetes resource name (e.g. letsencrypt-prod)"
        done
        if [ "${KV[cloudflared.enabled]}" = "true" ]; then
          k8s_prompt_ca_file k8s_origin_ca_file "Optional private CA PEM for Cloudflare Origin CA Pool (Enter to skip)" 0 ""
          if [ -n "$k8s_origin_ca_file" ]; then
            KV[cloudflared.originCaSecretName]="${fullname}-origin-ca"
          fi
        else
          prompt_line val "Is this issuer backed by a private enterprise CA not in node OS trust stores? (y/N)" "n"
          case "$val" in
            y|Y|yes|YES)
              prompt_line val "Embed ca.crt directly from the cert-manager edge TLS Secret? (Y/n)" "y"
              case "$val" in
                n|N|no|NO)
                  k8s_prompt_ca_file k8s_otlp_ca_file "Path to enterprise CA PEM file (for node OTLP trust)" 1 ""
                  KV[tls.otlpCaSecretName]="${fullname}-otlp-ca" ;;
                *)
                  KV[tls.embedEdgeCaForOtlp]="true" ;;
              esac ;;
          esac
        fi ;;
      3)
        KV[ingress.annotateIssuer]="false"
        while true; do
          prompt_line val "Existing kubernetes.io/tls Secret name in namespace ${k8s_ns}" ""
          if validate_k8s_object_name "$val"; then
            KV[tls.existingSecret]="$val"
            break
          fi
          warn "Secret name must be a valid Kubernetes resource name"
        done
        if [ "${KV[cloudflared.enabled]}" = "true" ]; then
          k8s_prompt_ca_file k8s_origin_ca_file "Optional private CA PEM for Cloudflare Origin CA Pool (Enter to skip)" 0 ""
          if [ -n "$k8s_origin_ca_file" ]; then
            KV[cloudflared.originCaSecretName]="${fullname}-origin-ca"
          fi
        else
          k8s_prompt_ca_file k8s_otlp_ca_file "Optional enterprise CA PEM for node OTLP trust (Enter to skip)" 0 ""
          if [ -n "$k8s_otlp_ca_file" ]; then
            KV[tls.otlpCaSecretName]="${fullname}-otlp-ca"
          fi
        fi ;;
    esac

    if [ "${KV[cloudflared.enabled]}" = "true" ]; then
      if [ "$k8s_cf_steps_shown" -eq 0 ]; then
        k8s_cloudflare_steps "${KV[hostname]}" "${KV[cloudflared.originCaSecretName]:-}"
        k8s_cf_steps_shown=1
        [ -z "${KV[cloudflared.originCaSecretName]:-}" ] || k8s_cf_steps_had_ca=1
      elif [ -n "${KV[cloudflared.originCaSecretName]:-}" ] && [ "$k8s_cf_steps_had_ca" -eq 0 ]; then
        info "Cloudflare Origin CA Pool: set CA Pool to /etc/cloudflared/ca/ca.crt in the tunnel hostname TLS settings above."
        k8s_cf_steps_had_ca=1
      fi
    fi

    # 6. Compliance profile & optional report marking
    while true; do
      prompt_line val "Compliance profile (au-ism | uk-mod | us-dod)" "${KV[profile]:-us-dod}"
      case "$val" in
        au-ism|uk-mod|us-dod) KV[profile]="$val"; break ;;
        *) warn "profile must be one of: au-ism uk-mod us-dod" ;;
      esac
    done

    while true; do
      prompt_line val "Custom readiness-report marking (Enter for profile default)" "${KV[reportMarking]:-}"
      if [ -z "$val" ] || validate_report_marking_val "$val"; then
        KV[reportMarking]="$val"
        break
      fi
      warn "reportMarking wants at most 64 printable characters, none of <, \" or \\"
    done

    # 7. Identity mode (standalone | brokered)
    while true; do
      prompt_line val "Identity mode (standalone | brokered)" "${KV[mode]:-standalone}"
      case "$val" in
        standalone)
          KV[mode]="standalone"
          break ;;
        brokered)
          KV[mode]="brokered"
          info "Register redirect URI at your agency IdP: https://${KV[hostname]}/auth/realms/guardian/broker/agency-idp/endpoint"
          local b_spec b_k b_lbl b_def
          for b_spec in \
            "brokered.idpDisplayName|Agency IdP display name|Agency SSO" \
            "brokered.idpClientId|Agency IdP OIDC client ID|"; do
            IFS='|' read -r b_k b_lbl b_def <<<"$b_spec"
            while true; do
              prompt_line val "$b_lbl" "${KV[$b_k]:-$b_def}"
              [ -n "$val" ] && { KV[$b_k]="$val"; break; }
              warn "${b_k} is required in brokered mode"
            done
          done
          if has_nonempty_secret_file "${SECRETS}/agency_idp_client_secret"; then
            info "using Agency IdP client secret from secrets/agency_idp_client_secret"
          else
            while true; do
              prompt_line val "Agency IdP OIDC client secret" "" 1
              [ -n "$val" ] && { pending_idp_secret="$val"; break; }
              warn "Agency IdP client secret is required in brokered mode"
            done
          fi
          for b_spec in \
            "brokered.idpAuthUrl|Agency IdP authorization URL|" \
            "brokered.idpTokenUrl|Agency IdP token URL|" \
            "brokered.idpJwksUrl|Agency IdP JWKS URL|" \
            "brokered.idpIssuer|Agency IdP issuer URL|" \
            "brokered.groupAdmin|Agency group for guardian-admin|/guardian-admins" \
            "brokered.groupManager|Agency group for guardian-manager|/guardian-managers" \
            "brokered.groupUser|Agency group for guardian-user|/guardian-users" \
            "brokered.groupAuditor|Agency group for guardian-auditor|/guardian-auditors"; do
            IFS='|' read -r b_k b_lbl b_def <<<"$b_spec"
            while true; do
              prompt_line val "$b_lbl" "${KV[$b_k]:-$b_def}"
              [ -n "$val" ] && { KV[$b_k]="$val"; break; }
              warn "${b_k} is required in brokered mode"
            done
          done
          break ;;
        *) warn "mode must be standalone or brokered" ;;
      esac
    done

    # 8. Conflux automatic hourly updates
    local def_upd="on"
    [ "$cred_renewal" = offline ] && def_upd="off"
    while true; do
      prompt_line val "Automatic hourly conflux updates from GitHub (on | off)" "$def_upd"
      case "$val" in
        on)  KV[overlay.confluxUpdates]="true"; break ;;
        off) KV[overlay.confluxUpdates]="false"; break ;;
        *)   warn "conflux updates must be on or off" ;;
      esac
    done

    # 9. Console products (Protect, Audit)
    local p_key p_name p_desc
    for p_spec in \
      "console.protect|Protect|the overlay, its nodes, realms and access" \
      "console.audit|Audit|compliance tests, evidence and outside audits" \
      "console.data|Data|encrypted storage cluster, buckets, ACLs and activity"; do
      IFS='|' read -r p_key p_name p_desc <<<"$p_spec"
      while true; do
        prompt_line val "${p_name} in the console: ${p_desc} (on | off)" "on"
        case "$val" in
          on)  KV[$p_key]="true"; break ;;
          off) KV[$p_key]="false"; break ;;
          *)   warn "${p_name} must be on or off" ;;
        esac
      done
    done

    # 10. Optional storage, pull secret, Reloader & advanced settings
    local adv=""
    prompt_line adv "Configure storage class, image pull secret, or advanced settings? (y/N)" "n"
    case "$adv" in
      y|Y|yes|YES)
        while true; do
          prompt_line val "StorageClass name for persistent volumes (Enter for cluster default)" "${KV[storageClass]:-}"
          if [ -z "$val" ] || validate_k8s_object_name "$val"; then
            KV[storageClass]="$val"
            break
          fi
          warn "StorageClass name must be a valid Kubernetes resource name"
        done
        while true; do
          prompt_line val "Existing imagePullSecrets name for private registry (Enter to skip)" "${KV[image.pullSecret]:-}"
          if [ -z "$val" ] || validate_k8s_object_name "$val"; then
            KV[image.pullSecret]="$val"
            break
          fi
          warn "imagePullSecrets name must be a valid Kubernetes resource name"
        done
        prompt_line val "Enable Stakater Reloader auto-rollout annotation on workloads? (y/N)" "n"
        case "$val" in y|Y|yes|YES) KV[reloader]="true" ;; *) KV[reloader]="false" ;; esac
        prompt_line val "Enable Kubernetes NetworkPolicies? (Y/n)" "y"
        case "$val" in n|N|no|NO) KV[networkPolicy.enabled]="false" ;; *) KV[networkPolicy.enabled]="true" ;; esac
        local min_deleg max_lead def_deleg def_lead
        while true; do
          prompt_line val "Node credential lifetime in days (1-90)" "${KV[overlay.nodeCredentialDays]:-90}"
          if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le 90 ]; then
            KV[overlay.nodeCredentialDays]="$val"; break
          fi
          warn "must be a whole number between 1 and 90"
        done
        min_deleg="${KV[overlay.nodeCredentialDays]}"
        [ "$min_deleg" -lt 2 ] && min_deleg=2
        def_deleg="${KV[overlay.delegationDays]:-180}"
        [ "$def_deleg" -lt "$min_deleg" ] && def_deleg="$min_deleg"
        while true; do
          prompt_line val "Sub-realm delegation lifetime in days (${min_deleg}-3650)" "$def_deleg"
          if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge "$min_deleg" ] && [ "$val" -le 3650 ]; then
            KV[overlay.delegationDays]="$val"; break
          fi
          warn "must be a whole number between ${min_deleg} and 3650"
        done
        max_lead=$(( ${KV[overlay.delegationDays]} - 1 ))
        [ "$max_lead" -gt 365 ] && max_lead=365
        def_lead="${KV[overlay.renewalLeadDays]:-14}"
        [ "$def_lead" -gt "$max_lead" ] && def_lead="$max_lead"
        while true; do
          prompt_line val "Renewal lead time in days (1-${max_lead})" "$def_lead"
          if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le "$max_lead" ]; then
            KV[overlay.renewalLeadDays]="$val"; break
          fi
          warn "must be a whole number between 1 and ${max_lead}"
        done
        while true; do
          prompt_line val "Console node control (on | off)" "on"
          case "$val" in
            on)  KV[overlay.consoleControl]="true"; break ;;
            off) KV[overlay.consoleControl]="false"; break ;;
            *)   warn "consoleControl must be on or off" ;;
          esac
        done
        prompt_line val "Keycloak bootstrap admin username" "${KV[keycloak.bootstrapAdminUsername]:-bootstrap-admin}"
        [ -n "$val" ] && KV[keycloak.bootstrapAdminUsername]="$val"
        prompt_line val "Keycloak log level" "${KV[keycloak.logLevel]:-info}"
        [ -n "$val" ] && KV[keycloak.logLevel]="$val" ;;
    esac
  else
    # Update mode or non-interactive mode: apply defaults for unset metadata,
    # validate everything, and prompt ONLY for missing/invalid fields when interactive.
    [ -n "$k8s_ns" ] || k8s_ns="guardian"
    [ -n "$k8s_release" ] || k8s_release="guardian"

    if [ "$is_update" -eq 1 ]; then
      step "Update check (existing Kubernetes deployment: ${k8s_release} in namespace ${k8s_ns})"
    fi

    local -a problems=()
    if [ -z "$PENDING_CREDENTIAL_SRC" ]; then
      if [ -f "$CREDENTIAL" ] && [ -s "$CREDENTIAL" ]; then
        if ! SUMMARY="$(validate_credential_file "$CREDENTIAL" 2>&1)"; then
          if [ "$INTERACTIVE" -eq 1 ]; then
            warn "secrets/guardian_credential is invalid: ${SUMMARY}"
            while true; do
              prompt_line val "Path to a valid Guardian realm credential file" ""
              [ -n "$val" ] || { warn "a Guardian realm credential file is required"; continue; }
              if stage_credential_from "$val"; then break; fi
            done
          else
            problems+=("secrets/guardian_credential is invalid: ${SUMMARY}")
          fi
        fi
      elif [ "$INTERACTIVE" -eq 1 ]; then
        warn "secrets/guardian_credential is missing"
        while true; do
          prompt_line val "Path to Guardian realm credential file" ""
          [ -n "$val" ] || { warn "a Guardian realm credential file is required"; continue; }
          if stage_credential_from "$val"; then break; fi
        done
      else
        problems+=("missing Guardian realm credential (place at secrets/guardian_credential or pass --credential PATH)")
      fi
    fi

    if ! host_kind="$(classify_host "${KV[hostname]:-}" 2>/dev/null)"; then
      if [ "$INTERACTIVE" -eq 1 ]; then
        warn "hostname is missing or invalid in ${k8s_values}"
        while true; do
          prompt_line val "Guardian hostname (DNS name or IPv4 address)" ""
          if next_kind="$(classify_host "$val")"; then
            host_kind="$next_kind"
            KV[hostname]="$val"
            K8S_CHANGED_KEYS+=(hostname)
            break
          fi
        done
      else
        problems+=("hostname is missing or invalid in ${k8s_values}")
      fi
    fi

    if [ -n "${KV[hostIp]:-}" ] && ! validate_host_ip_val "${KV[hostIp]}" "${KV[hostname]:-}" 2>/dev/null; then
      problems+=("hostIp=${KV[hostIp]} is invalid in ${k8s_values}")
    fi

    if [ "${KV[ingress.enabled]:-false}" = "true" ] && [ "$host_kind" != "dns" ] && [ -n "$host_kind" ]; then
      problems+=("Kubernetes Ingress requires a DNS hostname (got ${KV[hostname]})")
    fi
    if [ -n "${KV[ingress.className]:-}" ] && ! validate_k8s_object_name "${KV[ingress.className]}"; then
      problems+=("ingress.className=${KV[ingress.className]} is not a valid Kubernetes resource name")
    fi

    if [ -z "${KV[tls.existingSecret]:-}" ]; then
      case "${KV[tls.issuerRef.kind]:-ClusterIssuer}" in
        ClusterIssuer|Issuer) ;;
        *) problems+=("tls.issuerRef.kind=${KV[tls.issuerRef.kind]} must be ClusterIssuer or Issuer") ;;
      esac
      if [ -z "${KV[tls.issuerRef.name]:-}" ] || ! validate_k8s_object_name "${KV[tls.issuerRef.name]}"; then
        if [ "$INTERACTIVE" -eq 1 ]; then
          warn "tls.issuerRef.name (or tls.existingSecret) is missing or invalid in ${k8s_values}"
          while true; do
            prompt_line val "cert-manager ${KV[tls.issuerRef.kind]:-ClusterIssuer} name" ""
            if validate_k8s_object_name "$val"; then
              KV[tls.issuerRef.name]="$val"
              K8S_CHANGED_KEYS+=(tls.issuerRef.name)
              break
            fi
            warn "issuer name must be a valid Kubernetes resource name"
          done
        else
          problems+=("tls.issuerRef.name (or tls.existingSecret) is required and must be a valid Kubernetes resource name in ${k8s_values}")
        fi
      fi
    elif ! validate_k8s_object_name "${KV[tls.existingSecret]}"; then
      problems+=("tls.existingSecret=${KV[tls.existingSecret]} is not a valid Kubernetes resource name")
    fi

    if [ -n "${KV[reportMarking]:-}" ] && ! validate_report_marking_val "${KV[reportMarking]}"; then
      problems+=("reportMarking wants at most 64 printable characters, none of <, \" or \\")
    fi
    if [ -n "${KV[storageClass]:-}" ] && ! validate_k8s_object_name "${KV[storageClass]}"; then
      problems+=("storageClass=${KV[storageClass]} is not a valid Kubernetes resource name")
    fi
    if [ -n "${KV[image.pullSecret]:-}" ] && ! validate_k8s_object_name "${KV[image.pullSecret]}"; then
      problems+=("image.pullSecrets name '${KV[image.pullSecret]}' is not a valid Kubernetes resource name")
    fi
    local _nc="${KV[overlay.nodeCredentialDays]:-90}" _dl="${KV[overlay.delegationDays]:-180}" _rl="${KV[overlay.renewalLeadDays]:-14}"
    if ! [[ "$_nc" =~ ^[1-9][0-9]*$ ]] || [ "$_nc" -lt 1 ] || [ "$_nc" -gt 90 ]; then
      problems+=("overlay.nodeCredentialDays=${_nc} must be 1..90")
    fi
    if ! [[ "$_dl" =~ ^[1-9][0-9]*$ ]] || [ "$_dl" -lt 2 ] || [ "$_dl" -gt 3650 ] || { [[ "$_nc" =~ ^[1-9][0-9]*$ ]] && [ "$_dl" -lt "$_nc" ]; }; then
      problems+=("overlay.delegationDays=${_dl} must be >= nodeCredentialDays (min 2) and <= 3650")
    fi
    if ! [[ "$_rl" =~ ^[1-9][0-9]*$ ]] || [ "$_rl" -lt 1 ] || [ "$_rl" -gt 365 ] || { [[ "$_dl" =~ ^[1-9][0-9]*$ ]] && [ "$_rl" -ge "$_dl" ]; }; then
      problems+=("overlay.renewalLeadDays=${_rl} must be 1..365 and < delegationDays")
    fi

    case "${KV[profile]:-us-dod}" in
      au-ism|uk-mod|us-dod) KV[profile]="${KV[profile]:-us-dod}" ;;
      *) problems+=("profile=${KV[profile]} must be us-dod, au-ism, or uk-mod") ;;
    esac

    case "${KV[mode]:-standalone}" in
      standalone) KV[mode]="standalone" ;;
      brokered)
        KV[mode]="brokered"
        local req_bk
        for req_bk in brokered.idpIssuer brokered.idpAuthUrl brokered.idpTokenUrl brokered.idpJwksUrl brokered.idpClientId; do
          if [ -z "${KV[$req_bk]:-}" ]; then
            if [ "$INTERACTIVE" -eq 1 ]; then
              while true; do
                prompt_line val "${req_bk} (required in brokered mode)" ""
                [ -n "$val" ] && { KV[$req_bk]="$val"; K8S_CHANGED_KEYS+=("$req_bk"); break; }
                warn "${req_bk} is required in brokered mode"
              done
            else
              problems+=("${req_bk} is required when mode is brokered")
            fi
          fi
        done ;;
      *) problems+=("mode=${KV[mode]} must be standalone or brokered") ;;
    esac

    if [ "${KV[cloudflared.enabled]:-false}" = "true" ]; then
      if [ "$host_kind" != "dns" ] && [ -n "$host_kind" ]; then
        problems+=("Cloudflare Tunnel requires a DNS hostname (got ${KV[hostname]})")
      fi
      if [ -z "$PENDING_CF_TOKEN" ]; then
        if [ -f "${SECRETS}/cloudflared_token" ] && [ -s "${SECRETS}/cloudflared_token" ] \
           && validate_cf_token_str "$(tr -d '\r\n' < "${SECRETS}/cloudflared_token")"; then
          :
        elif [ "$INTERACTIVE" -eq 1 ]; then
          k8s_cloudflare_steps "${KV[hostname]}" "${KV[cloudflared.originCaSecretName]:-}"
          k8s_cf_steps_shown=1
          [ -z "${KV[cloudflared.originCaSecretName]:-}" ] || k8s_cf_steps_had_ca=1
          prompt_cf_token
        else
          problems+=("missing valid Cloudflare tunnel token at secrets/cloudflared_token")
        fi
      fi
    fi

    if [ "${#problems[@]}" -gt 0 ]; then
      local p
      for p in "${problems[@]}"; do warn "$p"; done
      die "Kubernetes configuration incomplete (${#problems[@]} issue(s)); run interactively or fix ${k8s_values}"
    fi
  fi

  # Populate deterministic secret references and image/channel metadata.
  local fullname
  fullname="$(k8s_fullname "$k8s_release")"
  KV[image.namespace]="$k8s_image_ns"
  KV[image.tag]="$k8s_image_tag"
  if [ -z "${KV[secrets.guardianCredentialExistingSecret]:-}" ]; then
    KV[secrets.guardianCredentialExistingSecret]="${fullname}-credential"
    [ "$is_update" -eq 0 ] || K8S_CHANGED_KEYS+=(secrets.guardianCredentialExistingSecret)
  fi
  if [ -z "${KV[secrets.existingSecret]:-}" ]; then
    KV[secrets.existingSecret]="${fullname}-secrets"
    [ "$is_update" -eq 0 ] || K8S_CHANGED_KEYS+=(secrets.existingSecret)
  fi
  if [ "${KV[cloudflared.enabled]:-false}" = "true" ] && [ -z "${KV[cloudflared.tokenExistingSecret]:-}" ]; then
    KV[cloudflared.tokenExistingSecret]="${fullname}-cloudflared-token"
    [ "$is_update" -eq 0 ] || K8S_CHANGED_KEYS+=(cloudflared.tokenExistingSecret)
  fi
  [ -n "${KV[tls.issuerRef.kind]:-}" ] || KV[tls.issuerRef.kind]="ClusterIssuer"
  [ -n "${KV[edge.service.type]:-}" ] || KV[edge.service.type]="LoadBalancer"
  [ -n "${KV[console.protect]:-}" ] || KV[console.protect]="true"
  [ -n "${KV[console.audit]:-}" ] || KV[console.audit]="true"
  [ -n "${KV[console.data]:-}" ] || KV[console.data]="true"
  [ -n "${KV[overlay.nodeCredentialDays]:-}" ] || KV[overlay.nodeCredentialDays]="90"
  [ -n "${KV[overlay.delegationDays]:-}" ] || KV[overlay.delegationDays]="180"
  [ -n "${KV[overlay.renewalLeadDays]:-}" ] || KV[overlay.renewalLeadDays]="14"
  [ -n "${KV[overlay.consoleControl]:-}" ] || KV[overlay.consoleControl]="true"
  [ -n "${KV[overlay.confluxUpdates]:-}" ] || KV[overlay.confluxUpdates]="true"
  [ -n "${KV[keycloak.bootstrapAdminUsername]:-}" ] || KV[keycloak.bootstrapAdminUsername]="bootstrap-admin"
  [ -n "${KV[keycloak.logLevel]:-}" ] || KV[keycloak.logLevel]="info"
  [ -n "${KV[networkPolicy.enabled]:-}" ] || KV[networkPolicy.enabled]="true"

  # Resolve Helm chart source & OCI version.
  local k8s_chart="" k8s_chart_meta="" k8s_chart_version=""
  if [ -n "$K8S_CHART_FLAG" ]; then
    k8s_chart="$K8S_CHART_FLAG"
    if [[ "$k8s_chart" != oci://* ]]; then
      k8s_chart="$(resolve_user_path "$k8s_chart")"
    fi
    k8s_chart_meta="$k8s_chart"
  elif [ -n "${KMETA[K8S_CHART]:-}" ]; then
    k8s_chart="${KMETA[K8S_CHART]}"
    if [[ "$k8s_chart" != oci://* ]]; then
      k8s_chart="$(resolve_user_path "$k8s_chart")"
    fi
    k8s_chart_meta="$k8s_chart"
  elif [ "$IN_REPO" -eq 1 ] && [ -f "${ROOT}/charts/guardian/Chart.yaml" ]; then
    k8s_chart="${ROOT}/charts/guardian"
  else
    k8s_chart="oci://${k8s_image_ns}/charts/guardian"
  fi
  if [[ "$k8s_chart" != oci://* ]]; then
    if [ ! -f "${k8s_chart}/Chart.yaml" ] && [ ! -f "$k8s_chart" ]; then
      die "Helm chart not found at ${k8s_chart}"
    fi
  else
    if [ "$SKIP_BUILD" -eq 1 ] && [ "$START" -eq 1 ]; then
      die "--skip-build with an OCI chart (${k8s_chart}) requires a local chart: pass --chart /path/to/guardian.tgz"
    fi
    if [ -n "$K8S_CHART_VERSION_FLAG" ]; then
      k8s_chart_version="$K8S_CHART_VERSION_FLAG"
    elif [ -z "$CHANNEL_FLAG" ] && [ -n "${KMETA[K8S_CHART_VERSION]:-}" ]; then
      k8s_chart_version="${KMETA[K8S_CHART_VERSION]}"
    elif [ "$k8s_channel" = "dev-latest" ]; then
      k8s_chart_version="0.0.0-dev"
    fi
  fi

  # Validate local CA files (if configured) before touching ./secrets/ or cluster.
  if [ -n "$k8s_otlp_ca_file" ] && [ -e "$k8s_otlp_ca_file" ]; then
    validate_ca_pem_file "$k8s_otlp_ca_file" || die "invalid OTLP CA file: ${k8s_otlp_ca_file}"
  fi
  if [ -n "$k8s_origin_ca_file" ] && [ -e "$k8s_origin_ca_file" ]; then
    validate_ca_pem_file "$k8s_origin_ca_file" || die "invalid Cloudflare Origin CA file: ${k8s_origin_ca_file}"
  fi

  # When deploying to a cluster (not --no-start), verify cluster reachability,
  # Helm v3+, existing internal Secret readability, and brokered/CA secret
  # prerequisites BEFORE writing anything into ./secrets/ or mutating the cluster.
  local -a kubectl_args=()
  [ -z "$k8s_context" ] || kubectl_args+=(--context "$k8s_context")
  local int_sec="${KV[secrets.existingSecret]}"
  local existing_sec_tmp=""
  if [ "$START" -eq 1 ]; then
    kubectl "${kubectl_args[@]}" version --request-timeout=10s >/dev/null 2>&1 \
      || die "cannot reach Kubernetes cluster${k8s_context:+ (context ${k8s_context})}; check KUBECONFIG or pass --no-start to write values.yaml only"
    local helm_ver
    helm_ver="$(helm version --short 2>/dev/null || true)"
    case "$helm_ver" in
      v3.*|v4.*) info "helm ${helm_ver}" ;;
      *) die "Helm v3+ is required (got '${helm_ver:-unknown}')" ;;
    esac

    # Read existing internal Secret with --ignore-not-found so RBAC/API errors
    # fail fast instead of silently rotating live guardian_seal_key/DB passwords.
    existing_sec_tmp="$(mktemp "${TMPDIR:-/tmp}/guardian-k8s-sec.XXXXXX")"
    CLEANUP_PATHS+=("$existing_sec_tmp")
    chmod 600 "$existing_sec_tmp"
    kubectl "${kubectl_args[@]}" -n "$k8s_ns" get secret "$int_sec" --ignore-not-found -o json > "$existing_sec_tmp" \
      || die "failed to read existing Secret ${int_sec} in namespace ${k8s_ns}; refusing to overwrite live internal credentials"

    # Preflight brokered IdP client secret availability before any mutation.
    if [ "${KV[mode]}" = "brokered" ] && [ -z "$pending_idp_secret" ] \
       && ! has_nonempty_secret_file "${SECRETS}/agency_idp_client_secret"; then
      if [ "$FORCE" -eq 1 ] || ! python3 - "$existing_sec_tmp" <<'PYHASIDP'
import json, os, sys
p = sys.argv[1]
if not os.path.isfile(p) or os.path.getsize(p) == 0:
    sys.exit(1)
doc = json.load(open(p, encoding="utf-8"))
sys.exit(0 if isinstance(doc.get("data"), dict) and doc["data"].get("agency_idp_client_secret") else 1)
PYHASIDP
      then
        die "brokered mode requires agency_idp_client_secret in secrets/agency_idp_client_secret or existing Secret ${int_sec}"
      fi
    fi

    # Preflight optional CA Secrets before any mutation.
    if [ -n "${KV[tls.otlpCaSecretName]:-}" ] && { [ -z "$k8s_otlp_ca_file" ] || [ ! -r "$k8s_otlp_ca_file" ]; }; then
      local otlp_check
      otlp_check="$(kubectl "${kubectl_args[@]}" -n "$k8s_ns" get secret "${KV[tls.otlpCaSecretName]}" --ignore-not-found -o name)" \
        || die "failed to check Secret ${KV[tls.otlpCaSecretName]} in namespace ${k8s_ns}"
      [ -n "$otlp_check" ] \
        || die "tls.otlpCaSecretName=${KV[tls.otlpCaSecretName]} is configured, but neither CA file (${k8s_otlp_ca_file:-<unset>}) nor cluster Secret exists"
    fi
    if [ -n "${KV[cloudflared.originCaSecretName]:-}" ] && { [ -z "$k8s_origin_ca_file" ] || [ ! -r "$k8s_origin_ca_file" ]; }; then
      local origin_check
      origin_check="$(kubectl "${kubectl_args[@]}" -n "$k8s_ns" get secret "${KV[cloudflared.originCaSecretName]}" --ignore-not-found -o name)" \
        || die "failed to check Secret ${KV[cloudflared.originCaSecretName]} in namespace ${k8s_ns}"
      [ -n "$origin_check" ] \
        || die "cloudflared.originCaSecretName=${KV[cloudflared.originCaSecretName]} is configured, but neither CA file (${k8s_origin_ca_file:-<unset>}) nor cluster Secret exists"
    fi
  elif [ "${KV[mode]}" = "brokered" ] && [ "$is_update" -eq 0 ] && [ -z "$pending_idp_secret" ] \
       && ! has_nonempty_secret_file "${SECRETS}/agency_idp_client_secret"; then
    die "brokered mode requires secrets/agency_idp_client_secret"
  fi

  # All preflight and validation passed -- now commit files to ./secrets/.
  step "Writing Kubernetes configuration"
  mkdir -p "$SECRETS" "$(dirname "$k8s_values")"
  chmod 700 "$SECRETS"

  local bak_stamp
  bak_stamp="$(date -u +%Y%m%d%H%M%S)"

  # Install/rotate realm credential into secrets/guardian_credential if staged.
  if [ -n "$PENDING_CREDENTIAL_SRC" ]; then
    local cred_stage
    cred_stage="$(mktemp "${SECRETS}/.guardian_credential.XXXXXX")"
    CLEANUP_PATHS+=("$cred_stage")
    cp "$PENDING_CREDENTIAL_SRC" "$cred_stage"
    chmod 444 "$cred_stage"
    if [ -f "$CREDENTIAL" ] && ! cmp -s "$cred_stage" "$CREDENTIAL"; then
      cp -p "$CREDENTIAL" "${CREDENTIAL}.${bak_stamp}.bak"
      chmod 400 "${CREDENTIAL}.${bak_stamp}.bak"
    fi
    mv -f "$cred_stage" "$CREDENTIAL"
    info "installed secrets/guardian_credential"
  fi

  if [ -n "$PENDING_CF_TOKEN" ]; then
    local cf_stage
    cf_stage="$(mktemp "${SECRETS}/.cloudflared_token.XXXXXX")"
    CLEANUP_PATHS+=("$cf_stage")
    printf '%s\n' "$PENDING_CF_TOKEN" > "$cf_stage"
    chmod 600 "$cf_stage"
    mv -f "$cf_stage" "${SECRETS}/cloudflared_token"
    info "saved secrets/cloudflared_token"
  fi

  if [ -n "$pending_idp_secret" ]; then
    local idp_stage
    idp_stage="$(mktemp "${SECRETS}/.agency_idp_client_secret.XXXXXX")"
    CLEANUP_PATHS+=("$idp_stage")
    printf '%s\n' "$pending_idp_secret" > "$idp_stage"
    chmod 600 "$idp_stage"
    mv -f "$idp_stage" "${SECRETS}/agency_idp_client_secret"
    info "saved secrets/agency_idp_client_secret (mode 0600; never written to values.yaml)"
  fi

  # Write values.yaml atomically:
  # - First install or --force: render full deterministic zero-secret values.yaml.
  # - Update mode (is_update=1, FORCE=0): surgically patch ONLY changed keys so
  #   operator customizations (ingress.annotations, resources, nodeSelector,
  #   multiline loginBanner, comments) are preserved verbatim.
  if [ "$is_update" -eq 1 ] && [ "$FORCE" -eq 0 ]; then
    if [ "${#K8S_CHANGED_KEYS[@]}" -eq 0 ]; then
      skip "${k8s_values} (unchanged)"
    else
      local val_stage
      val_stage="$(mktemp "$(dirname "$k8s_values")/.values.yaml.XXXXXX")"
      CLEANUP_PATHS+=("$val_stage")
      k8s_patch_values_yaml "$k8s_values" "$val_stage" KV "${K8S_CHANGED_KEYS[@]}"
      chmod 600 "$val_stage"
      if cmp -s "$val_stage" "$k8s_values"; then
        rm -f "$val_stage"
        skip "${k8s_values} (unchanged)"
      else
        mv -f "$val_stage" "$k8s_values"
        info "updated ${k8s_values} (preserved custom values; mode 0600)"
      fi
    fi
  else
    local val_stage
    val_stage="$(mktemp "$(dirname "$k8s_values")/.values.yaml.XXXXXX")"
    CLEANUP_PATHS+=("$val_stage")
    k8s_render_values_yaml "$val_stage" KV
    chmod 600 "$val_stage"
    if [ -f "$k8s_values" ] && cmp -s "$val_stage" "$k8s_values"; then
      rm -f "$val_stage"
      skip "${k8s_values} (unchanged)"
    else
      if [ -f "$k8s_values" ] && [ "$FORCE" -eq 1 ]; then
        cp -p "$k8s_values" "${k8s_values}.${bak_stamp}.bak"
        chmod 600 "${k8s_values}.${bak_stamp}.bak"
      fi
      mv -f "$val_stage" "$k8s_values"
      info "wrote ${k8s_values} (mode 0600, zero secrets)"
    fi
  fi

  # Persist Kubernetes release metadata in secrets/k8s.env (mode 0600, quoted).
  local meta_stage
  meta_stage="$(mktemp "${SECRETS}/.k8s.env.XXXXXX")"
  CLEANUP_PATHS+=("$meta_stage")
  {
    printf 'K8S_NAMESPACE=%s\n' "$(quote_env_val "$k8s_ns")"
    printf 'K8S_RELEASE=%s\n' "$(quote_env_val "$k8s_release")"
    printf 'K8S_CONTEXT=%s\n' "$(quote_env_val "$k8s_context")"
    printf 'K8S_VALUES=%s\n' "$(quote_env_val "$k8s_values")"
    printf 'K8S_CHART=%s\n' "$(quote_env_val "$k8s_chart_meta")"
    printf 'K8S_CHART_VERSION=%s\n' "$(quote_env_val "$k8s_chart_version")"
    printf 'K8S_CHANNEL=%s\n' "$(quote_env_val "$k8s_channel")"
    printf 'K8S_IMAGE_NAMESPACE=%s\n' "$(quote_env_val "$k8s_image_ns")"
    printf 'K8S_IMAGE_TAG=%s\n' "$(quote_env_val "$k8s_image_tag")"
    printf 'K8S_OTLP_CA_FILE=%s\n' "$(quote_env_val "$k8s_otlp_ca_file")"
    printf 'K8S_ORIGIN_CA_FILE=%s\n' "$(quote_env_val "$k8s_origin_ca_file")"
  } > "$meta_stage"
  chmod 600 "$meta_stage"
  if [ -f "$K8S_META" ] && [ "$FORCE" -eq 1 ]; then
    cp -p "$K8S_META" "${K8S_META}.${bak_stamp}.bak"
    chmod 600 "${K8S_META}.${bak_stamp}.bak"
  fi
  mv -f "$meta_stage" "$K8S_META"
  info "wrote ${K8S_META}"

  if [ "${KV[cloudflared.enabled]:-false}" = "true" ] && [ "$k8s_cf_steps_shown" -eq 0 ]; then
    k8s_cloudflare_steps "${KV[hostname]}" "${KV[cloudflared.originCaSecretName]:-}"
  fi

  if [ "$START" -eq 0 ]; then
    step "Stopped before cluster changes (--no-start)"
    info "values file  ${k8s_values}"
    info "namespace    ${k8s_ns} (release: ${k8s_release})"
    info "chart        ${k8s_chart}${k8s_chart_version:+ (version ${k8s_chart_version})}"
    info "re-run ./setup.sh (without --no-start) to create Kubernetes Secrets via kubectl and deploy via helm"
    return 0
  fi

  # ------------------------------------------------------------------------
  # Reconcile Kubernetes namespace and Secrets via kubectl (stdin JSON only)
  # ------------------------------------------------------------------------
  step "Reconciling Kubernetes namespace and Secrets (kubectl)"

  local ns_out="" ns_rc=0
  ns_out="$(kubectl "${kubectl_args[@]}" get namespace "$k8s_ns" --ignore-not-found -o name 2>&1)" || ns_rc=$?
  if [ "$ns_rc" -eq 0 ] && grep -qx "namespace/${k8s_ns}" <<<"$ns_out"; then
    skip "namespace ${k8s_ns} (exists)"
  elif [ "$ns_rc" -eq 0 ]; then
    kubectl "${kubectl_args[@]}" create namespace "$k8s_ns" >/dev/null \
      || die "failed to create namespace ${k8s_ns}"
    info "created namespace ${k8s_ns}"
  elif grep -qi 'forbidden' <<<"$ns_out"; then
    # Namespace-scoped RBAC: cannot read cluster-scoped Namespace objects,
    # proceed directly inside the pre-created namespace.
    skip "namespace ${k8s_ns} (cluster namespace lookup forbidden; using pre-created namespace)"
  else
    die "failed to check namespace ${k8s_ns}: ${ns_out}"
  fi

  # Helper: apply a single-key Secret from a local file via stdin JSON.
  k8s_apply_file_secret() {
    local sec_name="$1" data_key="$2" src_file="$3" trim_ws="${4:-0}"
    python3 - "$k8s_ns" "$sec_name" "$data_key" "$src_file" "$trim_ws" <<'PYSEC' \
      | kubectl "${kubectl_args[@]}" -n "$k8s_ns" apply -f - >/dev/null \
      || die "failed to apply Kubernetes Secret ${sec_name} in namespace ${k8s_ns}"
import base64, json, sys
ns, name, key, path, trim_flag = sys.argv[1:6]
raw = open(path, "rb").read()
if trim_flag == "1":
    raw = raw.strip()
doc = {
    "apiVersion": "v1",
    "kind": "Secret",
    "type": "Opaque",
    "metadata": {
        "name": name,
        "namespace": ns,
        "labels": {
            "app.kubernetes.io/part-of": "guardian",
            "app.kubernetes.io/managed-by": "guardian-setup",
        },
    },
    "data": {
        key: base64.b64encode(raw).decode("ascii"),
    },
}
json.dump(doc, sys.stdout)
PYSEC
  }

  local -a reconciled_secrets=()

  # 1. Realm credential Secret
  local cred_sec="${KV[secrets.guardianCredentialExistingSecret]}"
  k8s_apply_file_secret "$cred_sec" "guardian_credential" "$CREDENTIAL" 0
  reconciled_secrets+=("$cred_sec")
  info "reconciled Secret ${cred_sec} (guardian_credential)"

  # 2. Internal credentials Secret (preserves existing keys unless --force;
  #    under --force, saves a 0600 backup of any existing cluster Secret first).
  local int_sec_backup=""
  if [ "$FORCE" -eq 1 ] && [ -s "$existing_sec_tmp" ]; then
    int_sec_backup="${SECRETS}/${int_sec}.${bak_stamp}.json.bak"
    cp "$existing_sec_tmp" "$int_sec_backup"
    chmod 600 "$int_sec_backup"
    warn "--force regenerating cluster Secret ${int_sec} (previous Secret backed up to ${int_sec_backup})"
  fi

  local idp_sec_file=""
  if [ "${KV[mode]}" = "brokered" ] && has_nonempty_secret_file "${SECRETS}/agency_idp_client_secret"; then
    idp_sec_file="${SECRETS}/agency_idp_client_secret"
  fi

  local pg_svc="${KV[serviceNames.postgres]:-postgres}"
  python3 - "$k8s_ns" "$int_sec" "$existing_sec_tmp" "${KV[mode]}" "$idp_sec_file" "$FORCE" "$pg_svc" <<'PYINT' \
    | kubectl "${kubectl_args[@]}" -n "$k8s_ns" apply -f - >/dev/null \
    || die "failed to apply Kubernetes Secret ${int_sec} in namespace ${k8s_ns}"
import base64, json, os, secrets, string, sys

ns, name, existing_path, mode, idp_file, force_flag, pg_svc = sys.argv[1:8]
force = force_flag == "1"

existing_data = {}
if not force and os.path.isfile(existing_path) and os.path.getsize(existing_path) > 0:
    try:
        prev = json.load(open(existing_path, encoding="utf-8"))
        if isinstance(prev.get("data"), dict):
            existing_data = dict(prev["data"])
    except Exception as exc:
        sys.exit(f"could not parse existing Secret {name}: {exc}")

alphabet = string.ascii_letters + string.digits
def rand_alnum(length=43):
    return "".join(secrets.choice(alphabet) for _ in range(length))

data = dict(existing_data)
alnum_keys = (
    "postgres_superuser_password",
    "keycloak_db_password",
    "guardian_db_password",
    "keycloak_bootstrap_password",
    "keycloak_keystore_password",
    "keycloak_truststore_password",
    "keycloak_app_client_secret",
    "keycloak_accounts_client_secret",
    "keycloak_audit_client_secret",
    "keycloak_service_accounts_client_secret",
    "inventory_token",
)
for k in alnum_keys:
    if force or k not in data or not data[k]:
        data[k] = base64.b64encode(rand_alnum(43).encode("utf-8")).decode("ascii")

if force or "guardian_seal_key" not in data or not data["guardian_seal_key"]:
    seal_b64_text = base64.b64encode(os.urandom(32)).decode("ascii")
    data["guardian_seal_key"] = base64.b64encode(seal_b64_text.encode("ascii")).decode("ascii")

if force or "guardian_database_url" not in data or not data["guardian_database_url"]:
    db_pw = base64.b64decode(data["guardian_db_password"]).decode("utf-8")
    dsn = f"postgresql://guardian:{db_pw}@{pg_svc}:5432/guardian?sslmode=verify-full&sslrootcert=/srv/app/tls/ca.crt"
    data["guardian_database_url"] = base64.b64encode(dsn.encode("utf-8")).decode("ascii")

if mode == "brokered":
    if idp_file:
        idp_raw = open(idp_file, "rb").read().rstrip(b"\r\n")
        if not idp_raw:
            sys.exit(f"brokered mode: {idp_file} is empty")
        data["agency_idp_client_secret"] = base64.b64encode(idp_raw).decode("ascii")
    elif "agency_idp_client_secret" not in data or not data["agency_idp_client_secret"]:
        sys.exit(
            f"brokered mode requires agency_idp_client_secret in secrets/agency_idp_client_secret "
            f"or existing Secret {name}"
        )

doc = {
    "apiVersion": "v1",
    "kind": "Secret",
    "type": "Opaque",
    "metadata": {
        "name": name,
        "namespace": ns,
        "labels": {
            "app.kubernetes.io/part-of": "guardian",
            "app.kubernetes.io/managed-by": "guardian-setup",
        },
    },
    "data": data,
}
json.dump(doc, sys.stdout)
PYINT
  rm -f "$existing_sec_tmp"
  reconciled_secrets+=("$int_sec")
  if [ "$FORCE" -eq 1 ]; then
    info "reconciled Secret ${int_sec} (internal credentials regenerated under --force)"
  else
    info "reconciled Secret ${int_sec} (internal credentials; existing keys preserved)"
  fi

  # 3. Cloudflare Tunnel token Secret (when enabled)
  if [ "${KV[cloudflared.enabled]:-false}" = "true" ]; then
    local cf_sec="${KV[cloudflared.tokenExistingSecret]}"
    [ -f "${SECRETS}/cloudflared_token" ] && [ -s "${SECRETS}/cloudflared_token" ] \
      || die "missing secrets/cloudflared_token for Cloudflare Tunnel Secret ${cf_sec}"
    k8s_apply_file_secret "$cf_sec" "cloudflared_token" "${SECRETS}/cloudflared_token" 1
    reconciled_secrets+=("$cf_sec")
    info "reconciled Secret ${cf_sec} (cloudflared_token)"
  fi

  # 4. Optional private CA Secrets (OTLP CA and/or Cloudflare Origin CA Pool)
  if [ -n "${KV[tls.otlpCaSecretName]:-}" ]; then
    local otlp_sec="${KV[tls.otlpCaSecretName]}"
    if [ -n "$k8s_otlp_ca_file" ] && [ -r "$k8s_otlp_ca_file" ]; then
      validate_ca_pem_file "$k8s_otlp_ca_file" || die "invalid OTLP CA file: ${k8s_otlp_ca_file}"
      k8s_apply_file_secret "$otlp_sec" "ca.crt" "$k8s_otlp_ca_file" 0
      reconciled_secrets+=("$otlp_sec")
      info "reconciled Secret ${otlp_sec} (ca.crt)"
    else
      skip "Secret ${otlp_sec} (already present in cluster)"
    fi
  fi

  if [ -n "${KV[cloudflared.originCaSecretName]:-}" ]; then
    local origin_sec="${KV[cloudflared.originCaSecretName]}"
    if [ -n "$k8s_origin_ca_file" ] && [ -r "$k8s_origin_ca_file" ]; then
      validate_ca_pem_file "$k8s_origin_ca_file" || die "invalid Cloudflare Origin CA file: ${k8s_origin_ca_file}"
      k8s_apply_file_secret "$origin_sec" "ca.crt" "$k8s_origin_ca_file" 0
      reconciled_secrets+=("$origin_sec")
      info "reconciled Secret ${origin_sec} (ca.crt)"
    else
      skip "Secret ${origin_sec} (already present in cluster)"
    fi
  fi

  # ------------------------------------------------------------------------
  # Deploy with Helm CLI
  # ------------------------------------------------------------------------
  step "Deploying Guardian with Helm"
  local -a helm_args=(
    upgrade --install "$k8s_release" "$k8s_chart"
    --namespace "$k8s_ns"
    --values "$k8s_values"
    --wait --timeout 10m
  )
  [ -z "$k8s_context" ] || helm_args+=(--kube-context "$k8s_context")
  [ -z "$k8s_chart_version" ] || helm_args+=(--version "$k8s_chart_version")

  info "release      ${k8s_release} (namespace: ${k8s_ns})"
  info "chart        ${k8s_chart}${k8s_chart_version:+ (version ${k8s_chart_version})}"
  helm "${helm_args[@]}" || die "helm upgrade --install failed; inspect pods with: kubectl ${k8s_context:+--context ${k8s_context} }-n ${k8s_ns} get pods"

  step "Guardian Kubernetes deployment complete"
  info "URL          https://${KV[hostname]}"
  info "values       ${k8s_values}"
  info "Secrets      ${reconciled_secrets[*]}"
  if [ "${KV[mode]}" = "standalone" ]; then
    info "Keycloak bootstrap password (to create your first admin at https://${KV[hostname]}/auth/admin):"
    info "  kubectl ${k8s_context:+--context ${k8s_context} }-n ${k8s_ns} get secret ${int_sec} -o jsonpath='{.data.keycloak_bootstrap_password}' | base64 -d; echo"
  fi
}

if [ "$DEPLOY_TARGET" = "k8s" ]; then
  run_k8s_setup
  exit 0
fi

if [ "$STANDALONE" -eq 1 ] && { [ "$BUILD_FLAG" -eq 1 ] || [ -n "$CONFLUX_FROM" ]; }; then
  die "--build and --conflux require a Guardian repository checkout (api/Dockerfile not found in ${ROOT}). Without a checkout, omit them to pull published container images."
fi

# --------------------------------------------------------------------------
# preflight
# --------------------------------------------------------------------------
#
# Everything in ./secrets/ is left untouched until every preflight check passes,
# so a run that stops leaves secrets/ as it was. (In standalone mode, the
# deployment bundle is extracted to docker-compose.yml and .guardian/ first so
# settings and profiles can be validated against the current template.)
step "Preflight"

for cmd in docker openssl python3; do
  command -v "$cmd" >/dev/null 2>&1 || die "required command not found: ${cmd}"
done
docker compose version >/dev/null 2>&1 || die "docker compose plugin not available"
docker info >/dev/null 2>&1 || die "cannot talk to the docker daemon"
info "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?'), compose $(docker compose version --short 2>/dev/null || echo '?')"
info "openssl $(openssl version | awk '{print $2}')"

# --------------------------------------------------------------------------
# the conflux channel
# --------------------------------------------------------------------------
#
# Nothing anchor-related is copied in by hand. The API image fetches conflux,
# which carries the pinned anchord and the lockdown anchorctl, and it is both what
# the API's own anchord comes out of and what GET /conflux hands to every machine
# this guardian commissions. The channel is `latest`, the production release
# (conflux's, with anchor's `latest`), unless a run names the other: --channel
# dev-latest is conflux's dev build, with anchor's `dev-latest`, pinned to the
# dev genesis. A channel once named stays, as a conflux once given does: a
# later run that names neither builds for the channel the deployment already
# runs, rather than putting a stack whose credential descends from one genesis
# on an anchord pinned to the other, which the API refuses to boot on. The
# image keeps the channel, and the API's updater follows it from then on
# (GUARDIAN_CONFLUX_UPDATES).
#
# Or --conflux: a conflux given, for CI -- which builds one around a pair pinned
# to its own tree (ci/tree/) -- and for an install with no way out to GitHub.
# The image takes it in place of a channel (CONFLUX_CHANNEL=local), checks it as
# it would a fetched one, and the updater never replaces it.
#
# With --skip-build nothing is built: the conflux is whatever the loaded API
# image was built with, read off it below.
#
# A conflux once given stays: a later run that names neither builds again from
# the copy in api/conflux-local/, as the last one did, rather than fetching a
# channel over it -- which a host with no way out could not do anyway.
#
# Only checked here. api/conflux-local/, where a given conflux is copied for the
# build, is written once every check has passed.
#
# prior KEY: what the last run stored for KEY in secrets/.env (parsed like
# compose via load_conf); nothing before the first run.
prior() { read_conf_key "$CONFIG" "$1"; }
CONFLUX_CHANNEL=""
CONFLUX_LOCAL="${ROOT}/api/conflux-local"
PRIOR_CHANNEL="$(prior CONFLUX_CHANNEL)"
if [ "$SKIP_BUILD" -eq 1 ]; then
  [ -z "$CHANNEL_FLAG" ] && [ -z "$CONFLUX_FROM" ] \
    || die "--channel and --conflux choose what the API image is built with, and --skip-build builds nothing: the conflux is the one the loaded image carries."
elif [ -n "$CONFLUX_FROM" ]; then
  [ -z "$CHANNEL_FLAG" ] || die "--channel and --conflux are two answers to one question: a channel to fetch, or a conflux given. Name one."
  [ -e "$CONFLUX_FROM" ] || die "--conflux ${CONFLUX_FROM}: no such file or directory"
  CONFLUX_FROM="$(cd "$(dirname -- "$CONFLUX_FROM")" && pwd)/$(basename -- "$CONFLUX_FROM")"
  if [ -f "$CONFLUX_FROM" ]; then
    CONFLUX_SOURCE="${CONFLUX_FROM}, one build, as conflux-linux-amd64"
  elif [ -d "$CONFLUX_FROM" ]; then
    # anchoradmin is the one build that can mint a realm root, and conflux never
    # carries it. The image build refuses one too; said here, before anything.
    ! compgen -G "${CONFLUX_FROM}/anchoradmin*" >/dev/null \
      || die "--conflux ${CONFLUX_FROM} holds an anchoradmin build, the one that can create a realm root. It never reaches a deployment: remove it."
    [ -f "${CONFLUX_FROM}/SHA256SUMS" ] \
      || die "--conflux ${CONFLUX_FROM} is a directory with no SHA256SUMS. A directory is taken as a release: SHA256SUMS, and every build it lists beside it."
    CONFLUX_BUILDS=()
    while IFS= read -r name; do
      [ -f "${CONFLUX_FROM}/${name}" ] || die "--conflux ${CONFLUX_FROM}: its SHA256SUMS lists ${name}, and it is not there."
      CONFLUX_BUILDS+=("$name")
    done < <(sed -n 's/^[0-9a-f]\{64\} [ *]\(conflux-[a-z0-9]*-[a-z0-9]*\(\.exe\)\{0,1\}\)$/\1/p' "${CONFLUX_FROM}/SHA256SUMS")
    grep -qx 'conflux-linux-amd64' < <(printf '%s\n' "${CONFLUX_BUILDS[@]}") \
      || die "--conflux ${CONFLUX_FROM}: its SHA256SUMS lists no conflux-linux-amd64, which the API runs."
    CONFLUX_SOURCE="${CONFLUX_FROM}, ${#CONFLUX_BUILDS[@]} builds"
  else
    die "--conflux ${CONFLUX_FROM} is neither a conflux build nor a release directory"
  fi
  CONFLUX_CHANNEL=local
  info "conflux      local: ${CONFLUX_SOURCE}"
elif [ -n "$CHANNEL_FLAG" ]; then
  case "$CHANNEL_FLAG" in
    latest|dev-latest) CONFLUX_CHANNEL="$CHANNEL_FLAG" ;;
    *) die "--channel ${CHANNEL_FLAG}: the channels are latest (the production release) and dev-latest (conflux's dev build)" ;;
  esac
  info "conflux      ${CONFLUX_CHANNEL}, named by --channel"
elif [ "$PRIOR_CHANNEL" = local ]; then
  [ -f "${CONFLUX_LOCAL}/conflux" ] || [ -f "${CONFLUX_LOCAL}/SHA256SUMS" ] \
    || die "this deployment's API is built from a conflux given with --conflux, and api/conflux-local/, where the last run copied it, no longer holds it. Hand it over again with --conflux, or name a channel with --channel to fetch one instead."
  CONFLUX_CHANNEL=local
  info "conflux      local: the one an earlier run was given, in api/conflux-local/"
elif [ "$PRIOR_CHANNEL" = dev-latest ]; then
  CONFLUX_CHANNEL=dev-latest
  info "conflux      dev-latest, the channel an earlier run named (--channel latest goes back to the production release)"
else
  CONFLUX_CHANNEL=latest
  info "conflux      latest, the production release"
fi
# For compose, which would otherwise read the last run's from secrets/.env.
[ -z "$CONFLUX_CHANNEL" ] || export CONFLUX_CHANNEL

# Which release of the channel the API image stages: the SHA-256 of the
# release's SHA256SUMS, the digest GitHub lists for it. The image takes it as a
# build argument (CONFLUX_RELEASE, api/Dockerfile's conflux-github stage), which
# is the stage's cache key -- a new release stages afresh, the same one reuses
# what was staged -- and refuses a release whose SHA256SUMS is no longer this
# one. GitHub's release downloads answer a 5xx often enough that one is tried
# again, as the image's own fetches are; a 404 or a 403 is an answer.
conflux_release() {
  python3 - "$1" <<'PY'
import hashlib, sys, time, urllib.error, urllib.request

url = f"https://github.com/veil-net/conflux/releases/download/{sys.argv[1]}/SHA256SUMS"
why = ""
for attempt in range(5):
    if attempt:
        time.sleep(2 ** attempt)
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "veilnet-guardian-setup"})
        with urllib.request.urlopen(request, timeout=60) as answer:
            print("sha256:" + hashlib.sha256(answer.read()).hexdigest())
            sys.exit(0)
    except urllib.error.HTTPError as error:
        why = f"{url} answered {error.code}"
        if error.code not in (408, 429) and error.code < 500:
            break
    except (urllib.error.URLError, OSError) as error:
        why = f"{url}: {error}"
print(why, file=sys.stderr)
sys.exit(1)
PY
}
CONFLUX_RELEASE=""

# --------------------------------------------------------------------------
# standalone deployment bundle (when run without a repository checkout)
# --------------------------------------------------------------------------
#
# When setup.sh is copied into a deployment directory on its own (no repository
# checkout), it extracts docker-compose.yml, .env.example, profiles/*.env, and
# keycloak/realms/*.json from the published `deploy` bundle image so operators
# never need to clone the repository.
if [ "$STANDALONE" -eq 1 ]; then
  step "Deployment bundle (standalone installer)"
  PRIOR_NS=""
  PRIOR_TAG=""
  if [ "$FORCE" -eq 0 ] && [ -f "$CONFIG" ]; then
    PRIOR_NS="$(prior GUARDIAN_IMAGE_NAMESPACE)"
    if [ -n "$PRIOR_NS" ] && ! validate_image_ns "$PRIOR_NS"; then
      warn "ignoring invalid GUARDIAN_IMAGE_NAMESPACE in secrets/.env while resolving deployment bundle"
      PRIOR_NS=""
    fi
    PRIOR_TAG="$(prior GUARDIAN_IMAGE_TAG)"
    if [ -n "$PRIOR_TAG" ] && ! validate_image_tag "$PRIOR_TAG"; then
      warn "ignoring invalid GUARDIAN_IMAGE_TAG in secrets/.env while resolving deployment bundle"
      PRIOR_TAG=""
    fi
  fi
  BUNDLE_NS="${NAMESPACE_FLAG:-${PRIOR_NS:-ghcr.io/veil-net/guardian}}"
  if [ -n "$TAG_FLAG" ]; then
    BUNDLE_TAG="$TAG_FLAG"
  elif [ -n "$CHANNEL_FLAG" ]; then
    BUNDLE_TAG="$CHANNEL_FLAG"
  elif [ -n "$PRIOR_TAG" ]; then
    BUNDLE_TAG="$PRIOR_TAG"
  elif [ "$CONFLUX_CHANNEL" = dev-latest ]; then
    BUNDLE_TAG="dev-latest"
  else
    BUNDLE_TAG="latest"
  fi
  BUNDLE_IMAGE="${BUNDLE_NS}/deploy:${BUNDLE_TAG}"

  EXTRACT_BUNDLE=1
  if [ "$SKIP_BUILD" -eq 1 ]; then
    if docker image inspect "$BUNDLE_IMAGE" >/dev/null 2>&1; then
      info "using loaded deployment bundle ${BUNDLE_IMAGE}"
    elif [ -f "${ROOT}/docker-compose.yml" ] && [ -r "${BUNDLE_DIR}/.env.example" ] \
         && [ -d "${BUNDLE_DIR}/profiles" ] && [ -d "${BUNDLE_DIR}/keycloak/realms" ]; then
      skip "deployment bundle (keeping existing .guardian/ under --skip-build)"
      EXTRACT_BUNDLE=0
    else
      die "--skip-build given in standalone mode and ${BUNDLE_IMAGE} is not loaded. Load the bundle image (docker load) or run inside a Guardian repository checkout."
    fi
  else
    info "pulling ${BUNDLE_IMAGE}"
    docker pull "$BUNDLE_IMAGE" >/dev/null \
      || die "could not pull deployment bundle ${BUNDLE_IMAGE}. Sign in to the container registry (e.g. docker login ghcr.io) or pass --skip-build if images are already loaded."
  fi

  if [ "$EXTRACT_BUNDLE" -eq 1 ]; then
    bundle_tmp="$(mktemp -d "${ROOT}/.guardian-bundle.XXXXXX")"
    CLEANUP_PATHS+=("$bundle_tmp")
    bundle_cid=""
    if bundle_cid="$(docker create "$BUNDLE_IMAGE" /nonexistent 2>/dev/null)" \
       && [ -n "$bundle_cid" ]; then
      CLEANUP_CIDS+=("$bundle_cid")
    fi
    if [ -n "$bundle_cid" ] \
       && docker cp "${bundle_cid}:/deploy/." "$bundle_tmp/" >/dev/null 2>&1 \
       && [ -s "${bundle_tmp}/docker-compose.yml" ] \
       && [ -s "${bundle_tmp}/.env.example" ] \
       && [ -d "${bundle_tmp}/profiles" ] \
       && [ -d "${bundle_tmp}/keycloak/realms" ]; then
      docker rm -f "$bundle_cid" >/dev/null 2>&1 || true
      CLEANUP_CIDS=()
      # Strip service-level build: blocks so standalone `docker compose up -d`
      # pulls GHCR images without failing on missing ./postgres, ./api, etc.
      compose_stage="$(mktemp "${ROOT}/.docker-compose.yml.XXXXXX")"
      CLEANUP_PATHS+=("$compose_stage")
      python3 - "${bundle_tmp}/docker-compose.yml" "$compose_stage" <<'STRIPBUILD' \
        || die "failed to prepare standalone docker-compose.yml from ${BUNDLE_IMAGE}"
import re, sys

src, dst = sys.argv[1], sys.argv[2]
lines = open(src, encoding="utf-8").read().splitlines()
in_services = False
skipping_build = False
out = []
for line in lines:
    if re.match(r"^[A-Za-z0-9_-]+:", line):
        in_services = line.startswith("services:")
        skipping_build = False
    elif in_services:
        if skipping_build:
            if line.strip() == "" or line.startswith("      "):
                continue
            skipping_build = False
        if re.match(r"^    build:\s*(?:#.*)?$", line):
            skipping_build = True
            continue
    out.append(line)

with open(dst, "w", encoding="utf-8") as fh:
    fh.write("\n".join(out) + "\n")
STRIPBUILD
      chmod 644 "$compose_stage"
      mv -f "$compose_stage" "${ROOT}/docker-compose.yml"

      bundle_stage="$(mktemp -d "${ROOT}/.guardian-stage.XXXXXX")"
      CLEANUP_PATHS+=("$bundle_stage")
      cp -a "${bundle_tmp}/.env.example" "${bundle_tmp}/profiles" "${bundle_tmp}/keycloak" "${bundle_stage}/"
      bundle_old=""
      if [ -e "$BUNDLE_DIR" ]; then
        bundle_old="$(mktemp -d "${ROOT}/.guardian-old.XXXXXX")"
        rm -rf "$bundle_old"
        mv "$BUNDLE_DIR" "$bundle_old"
      fi
      if mv "$bundle_stage" "$BUNDLE_DIR"; then
        [ -z "$bundle_old" ] || rm -rf "$bundle_old"
      else
        [ -z "$bundle_old" ] || mv "$bundle_old" "$BUNDLE_DIR" || true
        die "failed to install deployment templates into ${BUNDLE_DIR}"
      fi
      rm -rf "$bundle_tmp"
      info "installed docker-compose.yml and templates from ${BUNDLE_IMAGE}"
    else
      die "failed to extract deployment files from ${BUNDLE_IMAGE}"
    fi
  fi

  TEMPLATE="${BUNDLE_DIR}/.env.example"
  PROFILES_DIR="${BUNDLE_DIR}/profiles"
  REALMS_SRC="${BUNDLE_DIR}/keycloak/realms"
fi

# --------------------------------------------------------------------------
# settings
# --------------------------------------------------------------------------
#
# From secrets/.env when an earlier run wrote one: that is the deployment's
# configuration, and it is never overwritten without --force. From .env.example
# otherwise -- the first run, or --force starting over.

# own_cert_problem CERT NAME -- why CERT cannot be caddy's for HOST (and
# EDGE_IP), or nothing; and a warning when it expires within 30 days.
own_cert_problem() {
  local cert="$1" name="$2" check
  [ -n "${HOST_KIND:-}" ] || return 0
  if [ "$HOST_KIND" = ip ] || [ "${HOST:-}" = "127.0.0.1" ]; then check=(-checkip "$HOST"); else check=(-checkhost "$HOST"); fi
  if ! grep -q 'does match' < <(openssl x509 -in "$cert" -noout "${check[@]}" 2>/dev/null); then
    echo "${name} does not name ${HOST}; browsers and nodes would refuse it"
  elif [ -n "${EDGE_IP:-}" ] && ! grep -q 'does match' < <(openssl x509 -in "$cert" -noout -checkip "$EDGE_IP" 2>/dev/null); then
    echo "${name} does not name GUARDIAN_HOST_IP ${EDGE_IP}; a node reaching caddy there would refuse it. It has to name both addresses."
  elif ! openssl x509 -in "$cert" -noout -checkend 0 >/dev/null 2>&1; then
    echo "${name} has expired; browsers would refuse it, and every node's renewal with them"
  else
    openssl x509 -in "$cert" -noout -checkend "$RENEW_SECONDS" >/dev/null 2>&1 \
      || warn "${name} expires within 30 days ($(openssl x509 -in "$cert" -noout -enddate | cut -d= -f2)); put its renewal at GUARDIAN_TLS_CERT and run setup again"
  fi
}

# prompt_own_tls_ca -- interactively collects an optional valid enterprise CA
# PEM (or empty Enter to skip/clear).
prompt_own_tls_ca() {
  local ca_in ca_abs def_ca=""
  if [ -n "${CONF[GUARDIAN_TLS_CA]:-}" ]; then
    ca_abs="$(expand_path "${CONF[GUARDIAN_TLS_CA]}")"
    case "$ca_abs" in /*) ;; *) ca_abs="${ROOT}/${ca_abs}" ;; esac
    if [ -f "$ca_abs" ] && [ -r "$ca_abs" ] \
       && openssl x509 -in "$ca_abs" -noout >/dev/null 2>&1 \
       && grep -q 'CA:TRUE' < <(openssl x509 -in "$ca_abs" -noout -ext basicConstraints 2>/dev/null); then
      def_ca="$ca_abs"
    fi
  fi
  while true; do
    prompt_line ca_in "Optional enterprise CA PEM that issued it: nodes trust it for OTLP, and a tunnel's CA Pool names it (Enter to skip)" "$def_ca"
    if [ -z "$ca_in" ]; then
      CONF[GUARDIAN_TLS_CA]=""
      return 0
    fi
    ca_abs="$(expand_path "$ca_in")"
    case "$ca_abs" in /*) ;; *) ca_abs="${ROOT}/${ca_abs}" ;; esac
    if [ ! -f "$ca_abs" ] || [ ! -r "$ca_abs" ]; then
      warn "cannot read CA file: ${ca_abs}"
    elif ! openssl x509 -in "$ca_abs" -noout >/dev/null 2>&1; then
      warn "${ca_abs} is not a PEM certificate"
    elif ! grep -q 'CA:TRUE' < <(openssl x509 -in "$ca_abs" -noout -ext basicConstraints 2>/dev/null); then
      warn "${ca_abs} must be a CA certificate (basicConstraints CA:TRUE)"
    else
      CONF[GUARDIAN_TLS_CA]="$ca_abs"
      return 0
    fi
    def_ca=""
  done
}

# prompt_own_tls -- interactively collects and validates GUARDIAN_TLS_CERT,
# GUARDIAN_TLS_KEY, and optional GUARDIAN_TLS_CA against HOST/EDGE_IP.
prompt_own_tls() {
  local cert_in key_in cert_abs key_abs why
  while true; do
    prompt_line cert_in "Path to TLS certificate PEM (with chain)" "${CONF[GUARDIAN_TLS_CERT]:-}"
    cert_abs="$(expand_path "$cert_in")"
    case "$cert_abs" in ""|/*) ;; *) cert_abs="${ROOT}/${cert_abs}" ;; esac
    if [ -z "$cert_in" ] || [ ! -f "$cert_abs" ] || [ ! -r "$cert_abs" ]; then
      warn "cannot read certificate file: ${cert_abs:-<empty>}"
      continue
    fi
    prompt_line key_in "Path to TLS private key PEM" "${CONF[GUARDIAN_TLS_KEY]:-}"
    key_abs="$(expand_path "$key_in")"
    case "$key_abs" in ""|/*) ;; *) key_abs="${ROOT}/${key_abs}" ;; esac
    if [ -z "$key_in" ] || [ ! -f "$key_abs" ] || [ ! -r "$key_abs" ]; then
      warn "cannot read private key file: ${key_abs:-<empty>}"
      continue
    fi
    if ! cert_matches_key "$cert_abs" "$key_abs"; then
      warn "private key ${key_abs} does not match certificate ${cert_abs}"
      continue
    fi
    why="$(own_cert_problem "$cert_abs" "$cert_abs")"
    if [ -n "$why" ]; then
      warn "$why"
      continue
    fi
    CONF[GUARDIAN_TLS_CERT]="$cert_abs"
    CONF[GUARDIAN_TLS_KEY]="$key_abs"
    break
  done
  prompt_own_tls_ca
}

# cloudflare_steps -- what the Cloudflare dashboard needs for this guardian's
# tunnel, filled in for HOST. Printed when Cloudflare is chosen, and again by
# every later run in Cloudflare mode.
cloudflare_steps() {
  # The CA that issued caddy's certificate, from the volume cloudflared mounts:
  # the stack's own, or the private CA named for your own certificate (setup
  # puts it beside as edge-ca.crt); none for a publicly trusted one.
  local pool="/etc/cloudflared/ca/ca.crt"
  if [ "${CONF[GUARDIAN_TLS]:-internal}" != internal ]; then
    if [ -n "${CONF[GUARDIAN_TLS_CA]:-}" ]; then
      pool="/etc/cloudflared/ca/edge-ca.crt"
    else
      pool="empty, if your certificate is publicly trusted"
    fi
  fi
  print_cloudflare_steps "$HOST" "caddy:8444" "$pool"
}

# require_dns_host <why> -- re-asks GUARDIAN_HOST until it is a DNS name.
require_dns_host() {
  local val next_kind
  while [ "$HOST_KIND" != dns ]; do
    warn "$1 needs a public DNS name (not ${HOST:-<empty>})"
    prompt_line val "Guardian DNS name" ""
    if next_kind="$(classify_host "$val")"; then
      HOST_KIND="$next_kind"
      HOST="$val"
      CONF[GUARDIAN_HOST]="$HOST"
      UPDATED_KEYS+=(GUARDIAN_HOST)
    fi
  done
}

# choose_reach -- asks how browsers and nodes reach this guardian, one of four
# ways, and sets GUARDIAN_INGRESS, GUARDIAN_TLS and what that way needs:
#   1 Cloudflare Tunnel (cloudflare, the stack's own CA behind it, the token)
#   2 direct with Let's Encrypt (acme, a DNS name, the expiry email)
#   3 direct with the operator's own certificate (own, its cert and key)
#   4 direct with the stack's own CA (internal: what an offline install uses)
choose_reach() {
  local val choice def=4
  case "${CONF[GUARDIAN_INGRESS]:-direct}:${CONF[GUARDIAN_TLS]:-internal}" in
    cloudflare:*) def=1 ;;
    direct:acme) def=2 ;;
    direct:own) def=3 ;;
  esac
  printf '\n  How will browsers and nodes reach this guardian?\n'
  printf '    1  Cloudflare Tunnel: no inbound port, Cloudflare'"'"'s certificate\n'
  printf '    2  Direct, with a Let'"'"'s Encrypt certificate (port 443 open to the internet)\n'
  printf '    3  Direct, with your own TLS certificate\n'
  printf '    4  Direct, with this stack'"'"'s own CA (offline or private network)\n'
  while true; do
    prompt_line choice "Choose 1-4" "$def"
    case "$choice" in 1|2|3|4) break ;; *) warn "choose 1, 2, 3 or 4" ;; esac
  done
  UPDATED_KEYS+=(GUARDIAN_INGRESS GUARDIAN_TLS GUARDIAN_HOST_IP GUARDIAN_BIND_ADDR
    GUARDIAN_TLS_CERT GUARDIAN_TLS_KEY GUARDIAN_TLS_CA GUARDIAN_ACME_EMAIL)
  [ "$choice" = 3 ] || { CONF[GUARDIAN_TLS_CERT]=""; CONF[GUARDIAN_TLS_KEY]=""; CONF[GUARDIAN_TLS_CA]=""; }
  [ "$choice" = 2 ] || CONF[GUARDIAN_ACME_EMAIL]=""
  EDGE_IP=""
  case "$choice" in
    1)
      INGRESS=cloudflare
      CONF[GUARDIAN_INGRESS]=cloudflare
      CONF[GUARDIAN_TLS]=internal
      require_dns_host "a Cloudflare tunnel"
      [ -z "${CONF[GUARDIAN_HOST_IP]:-}" ] || info "GUARDIAN_HOST_IP ${CONF[GUARDIAN_HOST_IP]} is dropped: everything travels the tunnel, as ${HOST}"
      CONF[GUARDIAN_HOST_IP]=""
      cloudflare_steps
      CF_STEPS_SHOWN=1
      if [ -z "$PENDING_CF_TOKEN" ] && { [ ! -f "${SECRETS}/cloudflared_token" ] || [ ! -s "${SECRETS}/cloudflared_token" ] || ! validate_cf_token_str "$(tr -d '\r\n' < "${SECRETS}/cloudflared_token")"; }; then
        prompt_cf_token
      fi
      prompt_line val "Local bind address for port 443" "127.0.0.1"
      CONF[GUARDIAN_BIND_ADDR]="$val" ;;
    2)
      INGRESS=direct
      CONF[GUARDIAN_INGRESS]=direct
      CONF[GUARDIAN_TLS]=acme
      require_dns_host "a Let's Encrypt certificate"
      [ -z "${CONF[GUARDIAN_HOST_IP]:-}" ] || info "GUARDIAN_HOST_IP ${CONF[GUARDIAN_HOST_IP]} is dropped: a Let's Encrypt certificate names ${HOST} alone"
      CONF[GUARDIAN_HOST_IP]=""
      info "Point ${HOST}'s DNS at this host and let port 443 in from the internet:"
      info "Caddy proves the name to Let's Encrypt on it, and renews the certificate itself."
      while true; do
        prompt_line val "Email for certificate expiry notices" "${CONF[GUARDIAN_ACME_EMAIL]:-}"
        [ -n "$val" ] && { CONF[GUARDIAN_ACME_EMAIL]="$val"; break; }
        warn "Let's Encrypt needs an email for expiry notices"
      done
      prompt_line val "Bind address for port 443" "0.0.0.0"
      CONF[GUARDIAN_BIND_ADDR]="$val" ;;
    3|4)
      INGRESS=direct
      CONF[GUARDIAN_INGRESS]=direct
      while true; do
        prompt_line val "Optional second IPv4 address (Enter to skip)" "${CONF[GUARDIAN_HOST_IP]:-}"
        if validate_host_ip_val "$val" "$HOST"; then
          CONF[GUARDIAN_HOST_IP]="$val"
          EDGE_IP="$val"
          break
        fi
      done
      prompt_line val "Bind address for port 443" "${CONF[GUARDIAN_BIND_ADDR]:-0.0.0.0}"
      CONF[GUARDIAN_BIND_ADDR]="$val"
      if [ "$choice" = 3 ]; then
        CONF[GUARDIAN_TLS]=own
        prompt_own_tls
      else
        CONF[GUARDIAN_TLS]=internal
        info "Browsers and nodes trust secrets/tls/ca-public/ca.crt, this stack's own CA."
      fi ;;
  esac
}

# prompt_brokered_settings [missing_only=0] -- collects required brokered IdP
# and group mappings. When missing_only=1, skips keys already set in CONF.
prompt_brokered_settings() {
  local missing_only="${1:-0}" val
  info "Register redirect URI at your agency IdP: https://${HOST}/auth/realms/guardian/broker/agency-idp/endpoint"
  local -a spec=(
    "AGENCY_IDP_DISPLAY_NAME|Agency IdP display name|Agency Single Sign-On|0"
    "AGENCY_IDP_CLIENT_ID|Agency IdP OIDC client ID||0"
    "AGENCY_IDP_CLIENT_SECRET|Agency IdP OIDC client secret||1"
    "AGENCY_IDP_AUTH_URL|Agency IdP authorization URL||0"
    "AGENCY_IDP_TOKEN_URL|Agency IdP token URL||0"
    "AGENCY_IDP_JWKS_URL|Agency IdP JWKS URL||0"
    "AGENCY_IDP_ISSUER|Agency IdP issuer URL||0"
    "AGENCY_GROUP_ADMIN|Agency group for guardian-admin|GUARDIAN-ADMINS|0"
    "AGENCY_GROUP_MANAGER|Agency group for guardian-manager|GUARDIAN-MANAGERS|0"
    "AGENCY_GROUP_USER|Agency group for guardian-user|GUARDIAN-USERS|0"
    "AGENCY_GROUP_AUDITOR|Agency group for guardian-auditor|GUARDIAN-AUDITORS|0"
  )
  local item k lbl def sec
  for item in "${spec[@]}"; do
    IFS='|' read -r k lbl def sec <<<"$item"
    if [ "$missing_only" -eq 1 ] && [ -n "${CONF[$k]:-}" ]; then
      continue
    fi
    while true; do
      prompt_line val "$lbl" "${CONF[$k]:-$def}" "$sec"
      [ -n "$val" ] && { CONF[$k]="$val"; break; }
      warn "${k} is required in brokered mode"
    done
  done
}

# prompt_product <GUARDIAN_PROTECT|GUARDIAN_AUDIT|GUARDIAN_DATA> [new] -- asks
# whether the console shows that product, on or off, until it is one of them;
# `new` says first that an update found it unset.
prompt_product() {
  local key="$1" name label val
  case "$key" in
    GUARDIAN_PROTECT) name=Protect label="the overlay, its nodes, realms and access" ;;
    GUARDIAN_AUDIT) name=Audit label="compliance tests, evidence and outside audits" ;;
    GUARDIAN_DATA) name=Data label="encrypted storage cluster, buckets, ACLs and activity" ;;
  esac
  [ "${2:-}" != new ] || info "new setting: whether the console shows ${name}"
  label="${name} in the console: ${label} (on | off)"
  while true; do
    prompt_line val "$label" "${CONF[$key]:-on}"
    case "$val" in
      on|off) CONF[$key]="$val"; break ;;
      *) warn "${key} must be on or off" ;;
    esac
  done
}

# wizard_first_install -- guided interactive installer for first setup (or --force).
wizard_first_install() {
  step "Guided first-time installation"
  local val next_kind def_cred="" cred_name="" cred_del="" _cred_realm="" cred_renewal="" cred_notafter="" _rest=""

  # 1. Realm credential (the only input the operator needs to bring)
  if [ -z "$PENDING_CREDENTIAL_SRC" ]; then
    if [ -f "$CREDENTIAL" ] && [ -s "$CREDENTIAL" ] && SUMMARY="$(validate_credential_file "$CREDENTIAL")"; then
      :
    else
      [ ! -e "$CREDENTIAL" ] || warn "existing secrets/guardian_credential is invalid -- point at a valid credential to replace it"
      if [ -f "${ROOT}/guardian.credentials" ] && [ -r "${ROOT}/guardian.credentials" ]; then
        def_cred="${ROOT}/guardian.credentials"
      elif [ -f "${ROOT}/guardian_credential" ] && [ -r "${ROOT}/guardian_credential" ]; then
        def_cred="${ROOT}/guardian_credential"
      fi
      while true; do
        prompt_line val "Path to Guardian realm credential file" "$def_cred"
        [ -n "$val" ] || { warn "a Guardian realm credential file is required"; continue; }
        if stage_credential_from "$val"; then
          break
        fi
        def_cred=""
      done
    fi
  fi

  IFS='|' read -r cred_name cred_del _cred_realm cred_renewal cred_notafter _rest <<<"$SUMMARY"
  info "credential   ${cred_name} -- ${cred_del}, renewal ${cred_renewal}, delegated until ${cred_notafter}"

  # 2. Host address
  local def_host="${CONF[GUARDIAN_HOST]:-$(detect_host)}"
  while true; do
    prompt_line val "Guardian host (DNS name or IPv4 address, no scheme/port)" "$def_host"
    if next_kind="$(classify_host "$val")"; then
      HOST_KIND="$next_kind"
      HOST="$val"
      CONF[GUARDIAN_HOST]="$HOST"
      break
    fi
  done

  # 3. How browsers and nodes reach it: the ingress, the edge certificate, and
  # what each of the four ways needs
  choose_reach

  # 4. Compliance profile & optional report marking
  local prof_list
  prof_list="$(available_profiles)"
  while true; do
    prompt_line val "Compliance profile (${prof_list// / | })" "${CONF[GUARDIAN_PROFILE]:-us-dod}"
    if [[ "$val" =~ ^[a-z0-9-]+$ ]] && [ -r "${PROFILES_DIR}/${val}.env" ]; then
      CONF[GUARDIAN_PROFILE]="$val"
      break
    fi
    warn "GUARDIAN_PROFILE must be one of: ${prof_list}"
  done

  while true; do
    prompt_line val "Custom readiness-report marking (Enter for profile default)" "${CONF[GUARDIAN_REPORT_MARKING]:-}"
    if [ -z "$val" ] || validate_report_marking_val "$val"; then
      CONF[GUARDIAN_REPORT_MARKING]="$val"
      break
    fi
    warn "GUARDIAN_REPORT_MARKING wants at most 64 printable characters, none of <, \" or \\"
  done

  # 5. Operator identity mode (+ brokered fields or optional first admin)
  while true; do
    prompt_line val "Identity mode (standalone | brokered)" "${CONF[GUARDIAN_MODE]:-standalone}"
    case "$val" in
      standalone)
        CONF[GUARDIAN_MODE]="standalone"
        if [ "$START" -eq 1 ] && [ "$SEED_TEST_USERS" -eq 0 ] && [ -z "$FIRST_ADMIN" ]; then
          while true; do
            prompt_line val "First guardian admin username (Enter to skip)" ""
            if [ -z "$val" ]; then
              break
            elif is_valid_admin_username "$val"; then
              FIRST_ADMIN="$val"
              break
            else
              warn "username wants 2-63 lowercase letters, digits, '.', '_' or '-', starting with a letter or digit"
            fi
          done
        fi
        break ;;
      brokered)
        CONF[GUARDIAN_MODE]="brokered"
        prompt_brokered_settings 0
        break ;;
      *) warn "GUARDIAN_MODE must be standalone or brokered" ;;
    esac
  done

  # 6. Conflux automatic hourly updates (default off for offline credentials)
  local def_updates="on"
  [ "$cred_renewal" = offline ] && def_updates="off"
  while true; do
    prompt_line val "Automatic hourly conflux updates from GitHub (on | off)" "${CONF[GUARDIAN_CONFLUX_UPDATES]:-$def_updates}"
    case "$val" in
      on|off) CONF[GUARDIAN_CONFLUX_UPDATES]="$val"; break ;;
      *) warn "GUARDIAN_CONFLUX_UPDATES must be on or off" ;;
    esac
  done

  # 6b. What the console shows. Discover is always there; Protect and Audit are
  # on unless turned off, for a stack that only discovers. Off hides the screens
  # alone: the API answers the same either way.
  local product
  for product in GUARDIAN_PROTECT GUARDIAN_AUDIT GUARDIAN_DATA; do
    prompt_product "$product"
  done

  # 7. Optional advanced settings
  local adv="" min_deleg max_lead def_deleg def_lead
  prompt_line adv "Configure advanced settings (lifetimes, console control, bootstrap user)? (y/N)" "n"
  case "$adv" in
    y|Y|yes|YES)
      while true; do
        prompt_line val "Node credential lifetime in days (1-90)" "${CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]:-90}"
        if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le 90 ]; then
          CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]="$val"; break
        fi
        warn "must be a whole number between 1 and 90"
      done
      min_deleg="${CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]}"
      [ "$min_deleg" -lt 2 ] && min_deleg=2
      def_deleg="${CONF[GUARDIAN_DELEGATION_DAYS]:-180}"
      [[ "$def_deleg" =~ ^[1-9][0-9]*$ ]] || def_deleg=180
      [ "$def_deleg" -lt "$min_deleg" ] && def_deleg="$min_deleg"
      [ "$def_deleg" -gt 3650 ] && def_deleg=3650
      while true; do
        prompt_line val "Sub-realm delegation lifetime in days (${min_deleg}-3650)" "$def_deleg"
        if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge "$min_deleg" ] && [ "$val" -le 3650 ]; then
          CONF[GUARDIAN_DELEGATION_DAYS]="$val"; break
        fi
        warn "must be a whole number between ${min_deleg} and 3650"
      done
      max_lead=$((CONF[GUARDIAN_DELEGATION_DAYS] - 1))
      [ "$max_lead" -gt 365 ] && max_lead=365
      def_lead="${CONF[GUARDIAN_RENEWAL_LEAD_DAYS]:-14}"
      [[ "$def_lead" =~ ^[1-9][0-9]*$ ]] || def_lead=14
      [ "$def_lead" -gt "$max_lead" ] && def_lead="$max_lead"
      while true; do
        prompt_line val "Renewal lead time in days (1-${max_lead})" "$def_lead"
        if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le "$max_lead" ]; then
          CONF[GUARDIAN_RENEWAL_LEAD_DAYS]="$val"; break
        fi
        warn "must be a whole number between 1 and ${max_lead}"
      done
      while true; do
        prompt_line val "Console node control (on | off)" "${CONF[GUARDIAN_CONSOLE_CONTROL]:-on}"
        case "$val" in
          on|off) CONF[GUARDIAN_CONSOLE_CONTROL]="$val"; break ;;
          *) warn "GUARDIAN_CONSOLE_CONTROL must be on or off" ;;
        esac
      done
      prompt_line val "Keycloak bootstrap admin username" "${CONF[KC_BOOTSTRAP_ADMIN_USERNAME]:-bootstrap-admin}"
      [ -n "$val" ] && CONF[KC_BOOTSTRAP_ADMIN_USERNAME]="$val"
      prompt_line val "Keycloak log level" "${CONF[KC_LOG_LEVEL]:-info}"
      [ -n "$val" ] && CONF[KC_LOG_LEVEL]="$val"
      ;;
  esac
}

# wizard_update -- update mode for an existing deployment (secrets/.env exists
# and not --force). Never overwrites existing valid values in secrets/; guides
# the operator ONLY for settings or secret files that are missing or invalid,
# including newly introduced active settings from the template.
wizard_update() {
  step "Update check (existing deployment in secrets/)"
  local prompted=0 val next_kind key

  # 1. Realm credential
  if [ -z "$PENDING_CREDENTIAL_SRC" ]; then
    if [ ! -f "$CREDENTIAL" ] || [ ! -s "$CREDENTIAL" ]; then
      prompted=1
      warn "secrets/guardian_credential is missing"
      while true; do
        prompt_line val "Path to Guardian realm credential file" ""
        [ -n "$val" ] || { warn "a Guardian realm credential file is required"; continue; }
        if stage_credential_from "$val"; then break; fi
      done
    elif [ -z "$SUMMARY" ] && ! SUMMARY="$(validate_credential_file "$CREDENTIAL")"; then
      prompted=1
      warn "secrets/guardian_credential is invalid (see above)"
      while true; do
        prompt_line val "Path to a valid Guardian realm credential file" ""
        [ -n "$val" ] || { warn "a Guardian realm credential file is required"; continue; }
        if stage_credential_from "$val"; then break; fi
      done
    fi
  fi

  # 2. Host address
  HOST="${CONF[GUARDIAN_HOST]:-}"
  HOST_KIND=""
  if ! HOST_KIND="$(classify_host "$HOST" 2>/dev/null)"; then
    prompted=1
    warn "GUARDIAN_HOST is missing or invalid (${HOST:-<empty>})"
    while true; do
      prompt_line val "Guardian host (DNS name or IPv4 address)" "$(detect_host)"
      if next_kind="$(classify_host "$val")"; then
        HOST_KIND="$next_kind"
        HOST="$val"
        CONF[GUARDIAN_HOST]="$HOST"
        UPDATED_KEYS+=(GUARDIAN_HOST)
        break
      fi
    done
  fi

  # 3. Optional second IP (only prompt if currently set to an invalid value)
  EDGE_IP="${CONF[GUARDIAN_HOST_IP]:-}"
  if [ -n "$EDGE_IP" ] && ! validate_host_ip_val "$EDGE_IP" "$HOST" 2>/dev/null; then
    prompted=1
    warn "GUARDIAN_HOST_IP=${EDGE_IP} is invalid"
    while true; do
      prompt_line val "Optional second IPv4 address (Enter to clear)" ""
      if validate_host_ip_val "$val" "$HOST"; then
        EDGE_IP="$val"
        CONF[GUARDIAN_HOST_IP]="$val"
        UPDATED_KEYS+=(GUARDIAN_HOST_IP)
        break
      fi
    done
  fi

  # 4. How browsers and nodes reach it. An ingress or edge certificate that is
  # missing, invalid or no longer fits the host asks the four ways again.
  [ -n "${CONF[GUARDIAN_INGRESS]:-}" ] || CONF[GUARDIAN_INGRESS]="direct"
  INGRESS="${CONF[GUARDIAN_INGRESS]}"
  local tls="${CONF[GUARDIAN_TLS]:-}" reach_bad=0
  case "$INGRESS" in direct|cloudflare) ;; *) reach_bad=1 ;; esac
  case "$tls" in
    internal|own) ;;
    acme) [ "$INGRESS" = direct ] && [ "$HOST_KIND" = dns ] && [ -z "$EDGE_IP" ] || reach_bad=1 ;;
    *) reach_bad=1 ;;
  esac
  if [ "$reach_bad" -eq 1 ]; then
    prompted=1
    warn "GUARDIAN_INGRESS=${INGRESS:-<empty>} with GUARDIAN_TLS=${tls:-<empty>} is invalid or no longer fits ${HOST}"
    choose_reach
    tls="${CONF[GUARDIAN_TLS]}"
  fi
  if [ "$INGRESS" = cloudflare ] && [ "$HOST_KIND" != dns ]; then
    prompted=1
    require_dns_host "a Cloudflare tunnel"
  fi

  # 5. What the edge certificate needs
  if [ "$tls" = own ]; then
    local c_path="${CONF[GUARDIAN_TLS_CERT]:-}" k_path="${CONF[GUARDIAN_TLS_KEY]:-}" own_ok=0
    case "$c_path" in ""|/*) ;; *) c_path="${ROOT}/${c_path}" ;; esac
    case "$k_path" in ""|/*) ;; *) k_path="${ROOT}/${k_path}" ;; esac
    if [ -n "$c_path" ] && [ -f "$c_path" ] && [ -r "$c_path" ]; then
      if [ -n "$k_path" ] && [ -f "$k_path" ] && [ -r "$k_path" ] \
         && cert_matches_key "$c_path" "$k_path" \
         && [ -z "$(own_cert_problem "$c_path" "$c_path")" ]; then
        own_ok=1
      fi
    elif [ -s "${TLS}/edge/server.crt" ] && [ -s "${TLS}/edge/server.key" ] \
         && [ -z "$(own_cert_problem "${TLS}/edge/server.crt" "secrets/tls/edge/server.crt")" ]; then
      own_ok=1
    fi
    if [ "$own_ok" -eq 0 ]; then
      prompted=1
      warn "GUARDIAN_TLS=own needs a valid certificate and private key covering ${HOST}"
      prompt_own_tls
      UPDATED_KEYS+=(GUARDIAN_TLS_CERT GUARDIAN_TLS_KEY GUARDIAN_TLS_CA)
    elif [ -n "${CONF[GUARDIAN_TLS_CA]:-}" ]; then
      local ca_p="${CONF[GUARDIAN_TLS_CA]}" ca_bad=0
      case "$ca_p" in /*) ;; *) ca_p="${ROOT}/${ca_p}" ;; esac
      if [ -f "$ca_p" ] && [ -r "$ca_p" ]; then
        if ! openssl x509 -in "$ca_p" -noout >/dev/null 2>&1 \
           || ! grep -q 'CA:TRUE' < <(openssl x509 -in "$ca_p" -noout -ext basicConstraints 2>/dev/null); then
          ca_bad=1
        fi
      elif [ ! -s "${TLS}/ca-public/edge-ca.crt" ]; then
        ca_bad=1
      fi
      if [ "$ca_bad" -eq 1 ]; then
        prompted=1
        warn "GUARDIAN_TLS_CA=${CONF[GUARDIAN_TLS_CA]} is missing or not a valid CA PEM"
        prompt_own_tls_ca
        UPDATED_KEYS+=(GUARDIAN_TLS_CA)
      fi
    fi
  elif [ "$tls" = acme ] && [ -z "${CONF[GUARDIAN_ACME_EMAIL]:-}" ]; then
    prompted=1
    warn "GUARDIAN_TLS=acme requires GUARDIAN_ACME_EMAIL"
    while true; do
      prompt_line val "ACME expiry notice email" ""
      [ -n "$val" ] && { CONF[GUARDIAN_ACME_EMAIL]="$val"; UPDATED_KEYS+=(GUARDIAN_ACME_EMAIL); break; }
      warn "GUARDIAN_ACME_EMAIL is required"
    done
  fi

  # The tunnel's token, once the edge certificate's CA is settled: the
  # dashboard steps printed before it name that CA as the CA Pool.
  if [ "$INGRESS" = cloudflare ] && [ -z "$PENDING_CF_TOKEN" ] && { [ ! -f "${SECRETS}/cloudflared_token" ] || [ ! -s "${SECRETS}/cloudflared_token" ] || ! validate_cf_token_str "$(tr -d '\r\n' < "${SECRETS}/cloudflared_token")"; }; then
    prompted=1
    warn "GUARDIAN_INGRESS=cloudflare requires a valid tunnel token at secrets/cloudflared_token"
    [ "$CF_STEPS_SHOWN" -eq 1 ] || { cloudflare_steps; CF_STEPS_SHOWN=1; }
    prompt_cf_token
  fi

  # 6. Compliance profile & optional report marking
  local prof="${CONF[GUARDIAN_PROFILE]:-}"
  if [ -z "$prof" ] || ! [[ "$prof" =~ ^[a-z0-9-]+$ ]] || [ ! -r "${PROFILES_DIR}/${prof}.env" ]; then
    prompted=1
    local prof_list
    prof_list="$(available_profiles)"
    warn "GUARDIAN_PROFILE=${prof:-<empty>} is missing or invalid"
    while true; do
      prompt_line val "Compliance profile (${prof_list// / | })" "us-dod"
      if [[ "$val" =~ ^[a-z0-9-]+$ ]] && [ -r "${PROFILES_DIR}/${val}.env" ]; then
        CONF[GUARDIAN_PROFILE]="$val"
        UPDATED_KEYS+=(GUARDIAN_PROFILE)
        break
      fi
      warn "GUARDIAN_PROFILE must be one of: ${prof_list}"
    done
  fi
  if [ -n "${CONF[GUARDIAN_REPORT_MARKING]:-}" ] && ! validate_report_marking_val "${CONF[GUARDIAN_REPORT_MARKING]}"; then
    prompted=1
    warn "GUARDIAN_REPORT_MARKING is invalid"
    while true; do
      prompt_line val "Custom readiness-report marking (Enter for profile default)" ""
      if [ -z "$val" ] || validate_report_marking_val "$val"; then
        CONF[GUARDIAN_REPORT_MARKING]="$val"
        UPDATED_KEYS+=(GUARDIAN_REPORT_MARKING)
        break
      fi
      warn "GUARDIAN_REPORT_MARKING wants at most 64 printable characters, none of <, \" or \\"
    done
  fi

  # 7. Identity mode & missing brokered IdP settings
  local mode="${CONF[GUARDIAN_MODE]:-}"
  case "$mode" in
    standalone|brokered) ;;
    *)
      prompted=1
      warn "GUARDIAN_MODE=${mode:-<empty>} is missing or invalid"
      while true; do
        prompt_line val "Identity mode (standalone | brokered)" "standalone"
        case "$val" in
          standalone|brokered)
            mode="$val"
            CONF[GUARDIAN_MODE]="$val"
            UPDATED_KEYS+=(GUARDIAN_MODE)
            break ;;
          *) warn "GUARDIAN_MODE must be standalone or brokered" ;;
        esac
      done ;;
  esac
  if [ "$mode" = brokered ]; then
    local -a broker_missing=()
    for key in "${AGENCY_KEYS[@]}"; do
      [ -n "${CONF[$key]:-}" ] || broker_missing+=("$key")
    done
    if [ "${#broker_missing[@]}" -gt 0 ]; then
      prompted=1
      warn "brokered mode is missing: ${broker_missing[*]}"
      prompt_brokered_settings 1
      UPDATED_KEYS+=("${broker_missing[@]}")
    fi
  fi

  # 8. Missing/invalid required base settings, lifetimes (with cross-field checks),
  #    optional invalid values, and any newly added active settings in template
  declare -A TPL_CONF=()
  [ ! -r "$TEMPLATE" ] || load_conf "$TEMPLATE" TPL_CONF
  for key in GUARDIAN_BIND_ADDR KC_BOOTSTRAP_ADMIN_USERNAME KC_LOG_LEVEL NODE_BASE; do
    if [ -z "${CONF[$key]:-}" ]; then
      prompted=1
      warn "${key} is missing from secrets/.env"
      while true; do
        prompt_line val "Set ${key}" "${TPL_CONF[$key]:-}"
        [ -n "$val" ] && { CONF[$key]="$val"; UPDATED_KEYS+=("$key"); break; }
        warn "${key} cannot be empty"
      done
    fi
  done

  local n_val="${CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]:-}"
  if ! [[ "$n_val" =~ ^[1-9][0-9]*$ ]] || [ "$n_val" -lt 1 ] || [ "$n_val" -gt 90 ]; then
    prompted=1
    warn "GUARDIAN_NODE_CREDENTIAL_DAYS=${n_val:-<empty>} is missing or invalid (must be 1-90)"
    while true; do
      prompt_line val "Node credential lifetime in days (1-90)" "${TPL_CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]:-90}"
      if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le 90 ]; then
        CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]="$val"
        UPDATED_KEYS+=(GUARDIAN_NODE_CREDENTIAL_DAYS)
        break
      fi
      warn "must be a whole number between 1 and 90"
    done
  fi
  local min_deleg="${CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]}"
  [ "$min_deleg" -lt 2 ] && min_deleg=2
  local d_val="${CONF[GUARDIAN_DELEGATION_DAYS]:-}"
  if ! [[ "$d_val" =~ ^[1-9][0-9]*$ ]] || [ "$d_val" -lt "$min_deleg" ] || [ "$d_val" -gt 3650 ]; then
    prompted=1
    warn "GUARDIAN_DELEGATION_DAYS=${d_val:-<empty>} is missing or invalid (must be ${min_deleg}-3650)"
    local def_deleg="${TPL_CONF[GUARDIAN_DELEGATION_DAYS]:-180}"
    [[ "$def_deleg" =~ ^[1-9][0-9]*$ ]] || def_deleg=180
    [ "$def_deleg" -lt "$min_deleg" ] && def_deleg="$min_deleg"
    [ "$def_deleg" -gt 3650 ] && def_deleg=3650
    while true; do
      prompt_line val "Sub-realm delegation lifetime in days (${min_deleg}-3650)" "$def_deleg"
      if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge "$min_deleg" ] && [ "$val" -le 3650 ]; then
        CONF[GUARDIAN_DELEGATION_DAYS]="$val"
        UPDATED_KEYS+=(GUARDIAN_DELEGATION_DAYS)
        break
      fi
      warn "must be a whole number between ${min_deleg} and 3650"
    done
  fi
  local max_lead=$((CONF[GUARDIAN_DELEGATION_DAYS] - 1))
  [ "$max_lead" -gt 365 ] && max_lead=365
  local l_val="${CONF[GUARDIAN_RENEWAL_LEAD_DAYS]:-}"
  if ! [[ "$l_val" =~ ^[1-9][0-9]*$ ]] || [ "$l_val" -lt 1 ] || [ "$l_val" -gt "$max_lead" ]; then
    prompted=1
    warn "GUARDIAN_RENEWAL_LEAD_DAYS=${l_val:-<empty>} is missing or invalid (must be 1-${max_lead})"
    local def_lead="${TPL_CONF[GUARDIAN_RENEWAL_LEAD_DAYS]:-14}"
    [[ "$def_lead" =~ ^[1-9][0-9]*$ ]] || def_lead=14
    [ "$def_lead" -gt "$max_lead" ] && def_lead="$max_lead"
    while true; do
      prompt_line val "Renewal lead time in days (1-${max_lead})" "$def_lead"
      if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le "$max_lead" ]; then
        CONF[GUARDIAN_RENEWAL_LEAD_DAYS]="$val"
        UPDATED_KEYS+=(GUARDIAN_RENEWAL_LEAD_DAYS)
        break
      fi
      warn "must be a whole number between 1 and ${max_lead}"
    done
  fi

  # Repair any optional non-empty settings that hold invalid values
  if [ -n "${CONF[GUARDIAN_RECORD_RETENTION_DAYS]:-}" ] \
     && { ! [[ "${CONF[GUARDIAN_RECORD_RETENTION_DAYS]}" =~ ^[1-9][0-9]*$ ]] \
          || [ "${CONF[GUARDIAN_RECORD_RETENTION_DAYS]}" -lt 1 ] \
          || [ "${CONF[GUARDIAN_RECORD_RETENTION_DAYS]}" -gt 90 ]; }; then
    prompted=1
    warn "GUARDIAN_RECORD_RETENTION_DAYS=${CONF[GUARDIAN_RECORD_RETENTION_DAYS]} is invalid (must be 1-90)"
    while true; do
      prompt_line val "Flow record retention in days (1-90)" "14"
      if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 1 ] && [ "$val" -le 90 ]; then
        CONF[GUARDIAN_RECORD_RETENTION_DAYS]="$val"
        UPDATED_KEYS+=(GUARDIAN_RECORD_RETENTION_DAYS)
        break
      fi
      warn "must be a whole number between 1 and 90"
    done
  fi
  if [ -n "${CONF[GUARDIAN_INBAND_INTERVAL_SECONDS]:-}" ] \
     && { ! [[ "${CONF[GUARDIAN_INBAND_INTERVAL_SECONDS]}" =~ ^[1-9][0-9]*$ ]] \
          || [ "${CONF[GUARDIAN_INBAND_INTERVAL_SECONDS]}" -lt 5 ] \
          || [ "${CONF[GUARDIAN_INBAND_INTERVAL_SECONDS]}" -gt 300 ]; }; then
    prompted=1
    warn "GUARDIAN_INBAND_INTERVAL_SECONDS=${CONF[GUARDIAN_INBAND_INTERVAL_SECONDS]} is invalid (must be 5-300)"
    while true; do
      prompt_line val "In-band telemetry interval in seconds (5-300)" "30"
      if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 5 ] && [ "$val" -le 300 ]; then
        CONF[GUARDIAN_INBAND_INTERVAL_SECONDS]="$val"
        UPDATED_KEYS+=(GUARDIAN_INBAND_INTERVAL_SECONDS)
        break
      fi
      warn "must be a whole number between 5 and 300"
    done
  fi
  if [ -n "${CONF[GUARDIAN_METRIC_INTERVAL_SECONDS]:-}" ] \
     && { ! [[ "${CONF[GUARDIAN_METRIC_INTERVAL_SECONDS]}" =~ ^[1-9][0-9]*$ ]] \
          || [ "${CONF[GUARDIAN_METRIC_INTERVAL_SECONDS]}" -lt 5 ] \
          || [ "${CONF[GUARDIAN_METRIC_INTERVAL_SECONDS]}" -gt 3600 ]; }; then
    prompted=1
    warn "GUARDIAN_METRIC_INTERVAL_SECONDS=${CONF[GUARDIAN_METRIC_INTERVAL_SECONDS]} is invalid (must be 5-3600)"
    while true; do
      prompt_line val "OTLP metric export interval in seconds (5-3600)" "60"
      if [[ "$val" =~ ^[1-9][0-9]*$ ]] && [ "$val" -ge 5 ] && [ "$val" -le 3600 ]; then
        CONF[GUARDIAN_METRIC_INTERVAL_SECONDS]="$val"
        UPDATED_KEYS+=(GUARDIAN_METRIC_INTERVAL_SECONDS)
        break
      fi
      warn "must be a whole number between 5 and 3600"
    done
  fi
  # An install from before the console's products has neither: ask them by
  # name, as the first install does.
  for key in GUARDIAN_PROTECT GUARDIAN_AUDIT GUARDIAN_DATA; do
    if [ -z "${CONF[$key]:-}" ]; then
      prompted=1
      prompt_product "$key" new
      UPDATED_KEYS+=("$key")
    fi
  done
  for key in GUARDIAN_CONSOLE_CONTROL GUARDIAN_CONFLUX_UPDATES GUARDIAN_IDP_CONNECTORS GUARDIAN_PROTECT GUARDIAN_AUDIT GUARDIAN_DATA; do
    if [ -n "${CONF[$key]:-}" ]; then
      case "${CONF[$key]}" in
        on|off) ;;
        *)
          prompted=1
          warn "${key}=${CONF[$key]} is invalid (must be on or off)"
          while true; do
            local def="on"
            [ "$key" = "GUARDIAN_IDP_CONNECTORS" ] && def="off"
            prompt_line val "Set ${key} (on | off)" "$def"
            case "$val" in
              on|off) CONF[$key]="$val"; UPDATED_KEYS+=("$key"); break ;;
              *) warn "${key} must be on or off" ;;
            esac
          done ;;
      esac
    fi
  done
  if [ -n "${CONF[GUARDIAN_IMAGE_NAMESPACE]:-}" ] && ! validate_image_ns "${CONF[GUARDIAN_IMAGE_NAMESPACE]}"; then
    prompted=1
    warn "GUARDIAN_IMAGE_NAMESPACE=${CONF[GUARDIAN_IMAGE_NAMESPACE]} is invalid"
    while true; do
      prompt_line val "Container image namespace" "ghcr.io/veil-net/guardian"
      if validate_image_ns "$val"; then
        CONF[GUARDIAN_IMAGE_NAMESPACE]="$val"
        UPDATED_KEYS+=(GUARDIAN_IMAGE_NAMESPACE)
        break
      fi
      warn "must be a valid image namespace (lowercase letters, digits, '.', '_', '-', ':', '/')"
    done
  fi
  if [ -n "${CONF[GUARDIAN_IMAGE_TAG]:-}" ] && ! validate_image_tag "${CONF[GUARDIAN_IMAGE_TAG]}"; then
    prompted=1
    warn "GUARDIAN_IMAGE_TAG=${CONF[GUARDIAN_IMAGE_TAG]} is invalid"
    while true; do
      prompt_line val "Container image tag" "latest"
      if validate_image_tag "$val"; then
        CONF[GUARDIAN_IMAGE_TAG]="$val"
        UPDATED_KEYS+=(GUARDIAN_IMAGE_TAG)
        break
      fi
      warn "must be a valid image tag (letters, digits, '.', '_' and '-')"
    done
  fi
  if [ -n "${CONF[GUARDIAN_VOLUME_PREFIX]:-}" ] && ! validate_volume_prefix "${CONF[GUARDIAN_VOLUME_PREFIX]}"; then
    prompted=1
    warn "GUARDIAN_VOLUME_PREFIX=${CONF[GUARDIAN_VOLUME_PREFIX]} is invalid"
    while true; do
      prompt_line val "TLS volume prefix" "guardian"
      if validate_volume_prefix "$val"; then
        CONF[GUARDIAN_VOLUME_PREFIX]="$val"
        UPDATED_KEYS+=(GUARDIAN_VOLUME_PREFIX)
        break
      fi
      warn "must be lowercase letters, digits, '.', '_' and '-'"
    done
  fi

  # Detect any newly introduced active setting in .env.example absent from secrets/.env
  local k_sorted
  local -a tpl_keys=()
  if [ "${#TPL_CONF[@]}" -gt 0 ]; then
    mapfile -t tpl_keys < <(printf '%s\n' "${!TPL_CONF[@]}" | sort)
    for k_sorted in "${tpl_keys[@]}"; do
      [ -n "$k_sorted" ] || continue
      [ -z "${CONF[$k_sorted]+set}" ] || continue
      case " ${DERIVED_KEYS[*]} " in *" ${k_sorted} "*) continue ;; esac
      # Skip optional settings whose template default is blank or deliberately empty-allowed.
      [ -n "${TPL_CONF[$k_sorted]}" ] || continue
      [ "$k_sorted" != GUARDIAN_PROMETHEUS_URL ] || continue
      prompted=1
      info "new setting in template: ${k_sorted}"
      prompt_line val "Set ${k_sorted}" "${TPL_CONF[$k_sorted]}"
      CONF[$k_sorted]="$val"
      UPDATED_KEYS+=("$k_sorted")
    done
  fi

  if [ "$prompted" -eq 0 ]; then
    info "secrets/ configuration is complete; proceeding with update"
  fi
}

FIRST_INSTALL=0
if [ -f "$CONFIG" ] && [ "$FORCE" -eq 0 ]; then
  SOURCE="$CONFIG"
else
  [ -r "$TEMPLATE" ] || die "no .env.example in ${ROOT}"
  SOURCE="$TEMPLATE"
  FIRST_INSTALL=1
fi
SRC="${SOURCE#"${ROOT}/"}"

step "Settings, from ${SRC}"

declare -A CONF=()
load_conf "$SOURCE" CONF
UPDATED_KEYS=()
# Whether the stack this run updates was already behind the tunnel: only then
# is a cloudflared running that holds what this run changes (TLS_RELOAD). Read
# from the deployment's own settings: --force starts the settings over from
# the template, but leaves the stack running.
WAS_TUNNEL=0
[ "$(prior GUARDIAN_INGRESS)" != cloudflare ] || WAS_TUNNEL=1

# Explicit --credential PATH is validated and staged before settings checks so
# both interactive and unattended runs can point straight at a credential while
# keeping secrets/ untouched if preflight fails.
SUMMARY=""
if [ -n "$CREDENTIAL_FROM" ]; then
  stage_credential_from "$CREDENTIAL_FROM" \
    || die "--credential ${CREDENTIAL_FROM} was refused -- see above"
fi

# Apply explicit CLI overrides for image namespace/tag before validation,
# keeping GUARDIAN_IMAGE_TAG in sync with --tag / --channel.
if [ -n "$NAMESPACE_FLAG" ] && [ "${CONF[GUARDIAN_IMAGE_NAMESPACE]:-}" != "$NAMESPACE_FLAG" ]; then
  CONF[GUARDIAN_IMAGE_NAMESPACE]="$NAMESPACE_FLAG"
  UPDATED_KEYS+=(GUARDIAN_IMAGE_NAMESPACE)
fi
WANT_TAG=""
if [ -n "$TAG_FLAG" ]; then
  WANT_TAG="$TAG_FLAG"
elif [ -n "$CHANNEL_FLAG" ]; then
  WANT_TAG="$CHANNEL_FLAG"
elif [ "$CONFLUX_CHANNEL" = dev-latest ] && [ -z "${CONF[GUARDIAN_IMAGE_TAG]:-}" ]; then
  WANT_TAG="dev-latest"
fi
if [ -n "$WANT_TAG" ] && [ "${CONF[GUARDIAN_IMAGE_TAG]:-}" != "$WANT_TAG" ]; then
  CONF[GUARDIAN_IMAGE_TAG]="$WANT_TAG"
  UPDATED_KEYS+=(GUARDIAN_IMAGE_TAG)
fi

# What setup derives, and writes into the block at the bottom of secrets/.env
# (below). Read back as settings, the last run's would be exported over what
# this run derives -- into the realm it renders and the shell compose runs in,
# where compose prefers them to secrets/.env -- so a moved GUARDIAN_HOST would
# render, re-point and start everything at the old address. Recomputed, never
# read as a setting: the block's writer checks it names nothing outside this
# list. One is read back on purpose, by `prior` above: the conflux channel,
# which a run that names none keeps.
DERIVED_KEYS=(KC_IMPORT_REALM_FILE GUARDIAN_APP_URL GUARDIAN_API_URL KEYCLOAK_PUBLIC_URL
  GUARDIAN_OTLP_ENDPOINT GUARDIAN_OTLP_CA_FILE COMPOSE_PROFILES CONFLUX_CHANNEL CONFLUX_RELEASE NODE_UID
  GUARDIAN_LOGIN_BANNER)
for key in "${DERIVED_KEYS[@]}"; do
  unset "CONF[$key]"
done

# On interactive first install (or --force), guide the operator through every
# needed setting; on interactive update runs, ask only for missing or invalid
# settings/files without touching existing values in secrets/.
WIZARD_RAN=0
if [ "$INTERACTIVE" -eq 1 ]; then
  if [ "$FIRST_INSTALL" -eq 1 ]; then
    wizard_first_install
    WIZARD_RAN=1
  else
    wizard_update
  fi
fi

# What the last run derived, before this one replaces it: an address that moved
# strands nodes and leaves Keycloak's client naming the old one.
PRIOR_APP_URL="$(prior GUARDIAN_APP_URL)"
PRIOR_API_URL="$(prior GUARDIAN_API_URL)"
PRIOR_OTLP_ENDPOINT="$(prior GUARDIAN_OTLP_ENDPOINT)"

# Every problem is collected and reported together, so a first run is one round
# of edits rather than one per missing value.
problems=()
problem() { problems+=("$*"); }

for key in GUARDIAN_PROFILE GUARDIAN_MODE GUARDIAN_TLS \
           GUARDIAN_BIND_ADDR KC_BOOTSTRAP_ADMIN_USERNAME KC_LOG_LEVEL NODE_BASE \
           GUARDIAN_NODE_CREDENTIAL_DAYS GUARDIAN_DELEGATION_DAYS GUARDIAN_RENEWAL_LEAD_DAYS; do
  [ -n "${CONF[$key]:-}" ] || problem "${key} is not set"
done

PROFILE="${CONF[GUARDIAN_PROFILE]:-}"
PROFILE_FILE="${PROFILES_DIR}/${PROFILE}.env"
if [ -n "$PROFILE" ]; then
  case "$PROFILE" in
    *[!a-z0-9-]*) PROFILE_FILE="" ;;
  esac
  if [ -z "$PROFILE_FILE" ] || [ ! -r "$PROFILE_FILE" ]; then
    problem "GUARDIAN_PROFILE=${PROFILE} is not a profile; one of: $(available_profiles)"
  fi
fi

MODE="${CONF[GUARDIAN_MODE]:-}"
case "$MODE" in
  ""|standalone|brokered) ;;
  *) problem "GUARDIAN_MODE=${MODE} must be standalone or brokered" ;;
esac
REALM_TEMPLATE="${MODE}.json"

HOST="${CONF[GUARDIAN_HOST]:-}"
HOST_KIND=""
if [ -z "$HOST" ]; then
  problem "GUARDIAN_HOST is not set. It is the one address operators' browsers and every node use: a DNS name you control, or this machine's IP address ($(detect_host)). It need not be public, but nodes must reach it on 443, and every manifest carries it -- so it cannot change later without re-issuing them."
elif ! HOST_KIND="$(classify_host "$HOST" 2>&1)"; then
  problem "$HOST_KIND"
  HOST_KIND=""
fi
# For messages about other settings: never an address that was itself refused.
SHOW_HOST="${HOST_KIND:+${HOST}}"
SHOW_HOST="${SHOW_HOST:-<GUARDIAN_HOST>}"

# A second address for the same caddy: this host's IP, named on the edge
# certificate beside GUARDIAN_HOST and answered on. Optional with both direct
# and cloudflare ingress (OTLP always targets GUARDIAN_HOST:443). EDGE_IP is it
# once it passes, so that a refused one is not checked against a certificate as
# well.
HOST_IP="${CONF[GUARDIAN_HOST_IP]:-}"
EDGE_IP=""
if [ -n "$HOST_IP" ]; then
  if host_ip_err="$(validate_host_ip_val "$HOST_IP" "$HOST" 2>&1)"; then
    EDGE_IP="$HOST_IP"
  else
    problem "$host_ip_err"
  fi
fi

# The certificate caddy presents for GUARDIAN_HOST.
TLS_MODE="${CONF[GUARDIAN_TLS]:-}"
TLS_CERT="${CONF[GUARDIAN_TLS_CERT]:-}"
TLS_KEY="${CONF[GUARDIAN_TLS_KEY]:-}"
TLS_CA="${CONF[GUARDIAN_TLS_CA]:-}"
ACME_EMAIL="${CONF[GUARDIAN_ACME_EMAIL]:-}"
# Relative to this directory, wherever setup was run from.
case "$TLS_CERT" in ""|/*) ;; *) TLS_CERT="${ROOT}/${TLS_CERT}" ;; esac
case "$TLS_KEY" in ""|/*) ;; *) TLS_KEY="${ROOT}/${TLS_KEY}" ;; esac
case "$TLS_CA" in ""|/*) ;; *) TLS_CA="${ROOT}/${TLS_CA}" ;; esac
INSTALL_EDGE=0
INSTALL_EDGE_CA=0
HAVE_EDGE_CA=0
case "$TLS_MODE" in
  ""|internal) ;;
  own)
    if [ -n "$TLS_CERT" ] && [ -f "$TLS_CERT" ] && [ -r "$TLS_CERT" ]; then
      if [ -z "$TLS_KEY" ] || [ ! -f "$TLS_KEY" ] || [ ! -r "$TLS_KEY" ]; then
        problem "GUARDIAN_TLS=own needs GUARDIAN_TLS_KEY, the private key for ${TLS_CERT}$([ -n "$TLS_KEY" ] && echo " -- cannot read ${TLS_KEY}")"
      elif ! cert_matches_key "$TLS_CERT" "$TLS_KEY"; then
        problem "GUARDIAN_TLS_KEY ${TLS_KEY} is not the key for ${TLS_CERT}"
      elif [ -n "$HOST_KIND" ]; then
        why="$(own_cert_problem "$TLS_CERT" "GUARDIAN_TLS_CERT ${TLS_CERT}")"
        if [ -n "$why" ]; then problem "$why"; else INSTALL_EDGE=1; fi
      fi
    elif [ -s "${TLS}/edge/server.crt" ] && [ -s "${TLS}/edge/server.key" ]; then
      # Installed into ./secrets/ by an earlier run; the files it came from need
      # not still be there -- on a host restored from a backup they will not be.
      # Held to the same checks: kept, it is what caddy goes on presenting.
      [ -z "$TLS_CERT" ] || warn "cannot read GUARDIAN_TLS_CERT ${TLS_CERT}; keeping the certificate an earlier run installed"
      why="$(own_cert_problem "${TLS}/edge/server.crt" "The certificate an earlier run installed (secrets/tls/edge/server.crt)")"
      [ -z "$why" ] || problem "${why}. Name the current one in GUARDIAN_TLS_CERT and GUARDIAN_TLS_KEY."
    else
      problem "GUARDIAN_TLS=own needs GUARDIAN_TLS_CERT and GUARDIAN_TLS_KEY: your certificate for ${SHOW_HOST}, PEM with its chain, and its private key$([ -n "$TLS_CERT" ] && echo " -- cannot read ${TLS_CERT}")"
    fi
    if [ -n "$TLS_CA" ]; then
      if [ ! -f "$TLS_CA" ] || [ ! -r "$TLS_CA" ]; then
        if [ -s "${TLS}/ca-public/edge-ca.crt" ]; then
          warn "cannot read GUARDIAN_TLS_CA ${TLS_CA}; keeping the CA certificate an earlier run installed"
          HAVE_EDGE_CA=1
        else
          problem "GUARDIAN_TLS_CA ${TLS_CA} cannot be read"
        fi
      else
        ca_err=""
        if ! ca_err="$(validate_ca_pem_file "$TLS_CA" 2>&1)"; then
          problem "GUARDIAN_TLS_CA ${ca_err}"
        else
          INSTALL_EDGE_CA=1
          HAVE_EDGE_CA=1
        fi
      fi
    elif [ "$INSTALL_EDGE" -eq 0 ] && [ -z "${CONF[GUARDIAN_TLS_CA]+set}" ] && [ -s "${TLS}/ca-public/edge-ca.crt" ]; then
      HAVE_EDGE_CA=1
    fi ;;
  acme)
    case "$HOST_KIND" in
      ip|local) problem "GUARDIAN_TLS=acme needs a DNS name in GUARDIAN_HOST; ${HOST} cannot be given a public certificate" ;;
    esac
    [ -n "$ACME_EMAIL" ] || problem "GUARDIAN_TLS=acme needs GUARDIAN_ACME_EMAIL, where the certificate authority sends expiry notices"
    # caddy would ask for one naming the IP too, and TLS-ALPN on 443 cannot
    # prove an address the way it proves a name.
    [ -z "$HOST_IP" ] || problem "GUARDIAN_TLS=acme fetches a certificate for GUARDIAN_HOST alone. GUARDIAN_HOST_IP wants internal or own, which name both addresses." ;;
  *) problem "GUARDIAN_TLS=${TLS_MODE} must be internal, own or acme" ;;
esac

# How browsers and nodes reach caddy: directly, on the published 443, or through
# a Cloudflare tunnel. The tunnel is compose's `tunnel` profile, derived into
# secrets/.env below, so a `docker compose` typed by hand runs it too. Unset is
# direct.
INGRESS="${CONF[GUARDIAN_INGRESS]:-direct}"
PROFILES=""
TUNNEL_TOKEN="${SECRETS}/cloudflared_token"
case "$INGRESS" in
  direct) ;;
  cloudflare)
    PROFILES=tunnel
    # The deployer's, like the credential. Checked for shape only -- base64 of
    # the JSON the dashboard issues -- which is enough to catch the whole
    # `docker run ... --token <t>` line pasted in its place. Whether Cloudflare
    # accepts it is the tunnel's to say, in its log.
    if [ -n "$PENDING_CF_TOKEN" ]; then
      : # already validated interactively; written after preflight
    elif [ ! -f "$TUNNEL_TOKEN" ] || [ ! -s "$TUNNEL_TOKEN" ]; then
      problem "GUARDIAN_INGRESS=cloudflare needs the tunnel's token at secrets/cloudflared_token: one line, from the Cloudflare dashboard's connector page"
    elif ! validate_cf_token_str "$(tr -d '\r\n' < "$TUNNEL_TOKEN")"; then
      problem "secrets/cloudflared_token is not a tunnel token. It is the one string after --token on the dashboard's connector page, and nothing else."
    fi
    # The tunnel routes a hostname in a Cloudflare zone, and nothing else.
    [ "$HOST_KIND" != ip ] && [ "$HOST_KIND" != local ] \
      || problem "GUARDIAN_INGRESS=cloudflare wants GUARDIAN_HOST to be the tunnel's public DNS name; ${HOST} is not a name Cloudflare can route."
    # TLS-ALPN is answered by whoever terminates TLS for the name, and behind the
    # tunnel that is Cloudflare's edge, never caddy: every attempt would fail.
    [ "$TLS_MODE" != acme ] \
      || problem "GUARDIAN_TLS=acme cannot be validated behind the tunnel: the certificate authority reaches Cloudflare's edge, not caddy. Use internal, and name /etc/cloudflared/ca/ca.crt as the route's CA pool." ;;
  *) problem "GUARDIAN_INGRESS=${INGRESS} must be direct or cloudflare" ;;
esac

# Every manifest carries an export block: the collector is part of the stack,
# so there is nothing to turn off. Both direct Caddy ingress and Cloudflare
# Tunnel (with Zone gRPC and HTTP/2 origin enabled on https://caddy:8444)
# carry OTLP/gRPC on GUARDIAN_HOST:443.
OTLP_ENDPOINT="${HOST}:443"
# And the CA nodes verify the edge certificate with, carried in that block, so
# a machine needs nothing installed to export. Behind a Cloudflare tunnel nodes
# meet Cloudflare's public edge certificate, so caCert MUST stay empty (setting
# it replaces anchor's system root pool and would reject Cloudflare's cert).
if [ "$INGRESS" = cloudflare ]; then
  OTLP_CA_FILE=""
else
  case "$TLS_MODE" in
    ""|internal) OTLP_CA_FILE=/srv/app/tls/ca.crt ;;
    own)
      if [ "$HAVE_EDGE_CA" -eq 1 ]; then
        OTLP_CA_FILE=/srv/app/tls/edge-ca.crt
      else
        OTLP_CA_FILE=""
      fi ;;
    *) OTLP_CA_FILE="" ;;
  esac
fi


# The windows and intervals, each optional, in the ranges the API takes. It
# refuses a value outside one at boot; said here first, where nobody has to read
# a restarting container's log.
check_range() {
  local key="$1" min="$2" max="$3" unit="$4" value="${CONF[$1]:-}"
  [ -z "$value" ] && return 0
  if ! [[ "$value" =~ ^[1-9][0-9]*$ ]] || [ "$value" -lt "$min" ] || [ "$value" -gt "$max" ]; then
    problem "${key}=${value} must be a whole number of ${unit} between ${min} and ${max}"
  fi
}
check_range GUARDIAN_NODE_CREDENTIAL_DAYS 1 90 days
check_range GUARDIAN_DELEGATION_DAYS 1 3650 days
check_range GUARDIAN_RENEWAL_LEAD_DAYS 1 365 days
check_range GUARDIAN_INBAND_INTERVAL_SECONDS 5 300 seconds
check_range GUARDIAN_METRIC_INTERVAL_SECONDS 5 3600 seconds
check_range GUARDIAN_RECORD_RETENTION_DAYS 1 90 days

# And against each other, at the API's defaults where unset. Both are settings
# that run, and neither does what it says: a lead as long as the delegation has
# every sub-realm due, and re-signed, at every pass; a delegation shorter than
# the node window clamps every member credential to it, so the node window
# never applies. The API refuses both at boot; setup says so first, before
# anything changes.
node_days="${CONF[GUARDIAN_NODE_CREDENTIAL_DAYS]:-90}"
delegation_days="${CONF[GUARDIAN_DELEGATION_DAYS]:-180}"
lead_days="${CONF[GUARDIAN_RENEWAL_LEAD_DAYS]:-14}"
if [[ "${node_days}${delegation_days}${lead_days}" =~ ^[0-9]+$ ]]; then
  [ "$lead_days" -lt "$delegation_days" ] \
    || problem "GUARDIAN_RENEWAL_LEAD_DAYS=${lead_days} must be shorter than GUARDIAN_DELEGATION_DAYS=${delegation_days}, or every sub-realm is due, and re-signed, at every pass"
  [ "$delegation_days" -ge "$node_days" ] \
    || problem "GUARDIAN_DELEGATION_DAYS=${delegation_days} is shorter than GUARDIAN_NODE_CREDENTIAL_DAYS=${node_days}: every member credential would be clamped to the delegation, and the node window would never apply"
fi

# Console control, optional and on unless turned off. The API refuses anything
# else at boot, as it does a bad interval.
case "${CONF[GUARDIAN_CONSOLE_CONTROL]:-on}" in
  on | off) ;;
  *) problem "GUARDIAN_CONSOLE_CONTROL=${CONF[GUARDIAN_CONSOLE_CONTROL]} must be on or off" ;;
esac

# Whether the API asks GitHub for a newer conflux of its channel, on unless
# turned off. The API refuses anything else at boot.
case "${CONF[GUARDIAN_CONFLUX_UPDATES]:-on}" in
  on | off) ;;
  *) problem "GUARDIAN_CONFLUX_UPDATES=${CONF[GUARDIAN_CONFLUX_UPDATES]} must be on or off" ;;
esac

# Optional external IdP, posture, CAE, PIM, workload JWT, and SIEM connectors:
# off unless explicitly enabled. The API refuses anything else at boot.
case "${CONF[GUARDIAN_IDP_CONNECTORS]:-off}" in
  on | off) ;;
  *) problem "GUARDIAN_IDP_CONNECTORS=${CONF[GUARDIAN_IDP_CONNECTORS]} must be on or off" ;;
esac

# Whether the console shows Protect and Audit, each on unless turned off. The
# app reads them; the API never does.
for key in GUARDIAN_PROTECT GUARDIAN_AUDIT GUARDIAN_DATA; do
  case "${CONF[$key]:-on}" in
    on | off) ;;
    *) problem "${key}=${CONF[$key]} must be on or off" ;;
  esac
done

# Optional readiness-report marking, validated against the API's boot rule
# (/^[^\p{C}<"\\]{1,64}$/u after trimming).
if [ -n "${CONF[GUARDIAN_REPORT_MARKING]:-}" ]; then
  if ! validate_report_marking_val "${CONF[GUARDIAN_REPORT_MARKING]}"; then
    problem "GUARDIAN_REPORT_MARKING wants at most 64 printable characters, none of them <, \" or \\"
  fi
fi

# What this stack's images and TLS volumes are called. Images default to the
# published GHCR packages (ghcr.io/veil-net/guardian/<svc>:<tag>); volumes
# default to `guardian_*`. Override for a private registry mirror or a second
# stack on the same host -- the system suite does (ci/system/) -- because
# neither is scoped by the compose project: an image tag and an external volume
# are the host's.
IMAGE_NAMESPACE="${CONF[GUARDIAN_IMAGE_NAMESPACE]:-ghcr.io/veil-net/guardian}"
if [ -n "${CONF[GUARDIAN_IMAGE_TAG]:-}" ]; then
  IMAGE_TAG="${CONF[GUARDIAN_IMAGE_TAG]}"
elif [ "$CONFLUX_CHANNEL" = dev-latest ]; then
  IMAGE_TAG="dev-latest"
else
  IMAGE_TAG="latest"
fi
VOLUME_PREFIX="${CONF[GUARDIAN_VOLUME_PREFIX]:-guardian}"
if [ -n "${CONF[GUARDIAN_IMAGE_NAMESPACE]:-}" ]; then
  if ! validate_image_ns "${CONF[GUARDIAN_IMAGE_NAMESPACE]}"; then
    problem "GUARDIAN_IMAGE_NAMESPACE=${CONF[GUARDIAN_IMAGE_NAMESPACE]} must be a valid image namespace (lowercase letters, digits, '.', '_', '-', ':', '/')"
  fi
fi
if [ -n "${CONF[GUARDIAN_IMAGE_TAG]:-}" ]; then
  if ! validate_image_tag "${CONF[GUARDIAN_IMAGE_TAG]}"; then
    problem "GUARDIAN_IMAGE_TAG=${CONF[GUARDIAN_IMAGE_TAG]} must be a valid image tag (letters, digits, '.', '_' and '-')"
  fi
fi
if [ -n "${CONF[GUARDIAN_VOLUME_PREFIX]:-}" ]; then
  if ! validate_volume_prefix "${CONF[GUARDIAN_VOLUME_PREFIX]}"; then
    problem "GUARDIAN_VOLUME_PREFIX=${CONF[GUARDIAN_VOLUME_PREFIX]} must be lowercase letters, digits, '.', '_' and '-'"
  fi
fi

# Brokered: what the agency's identity provider gave you. Refused rather than
# rendered with a gap, because Keycloak would import a realm with a literal
# placeholder where a URL or a group name should be.
if [ "$MODE" = brokered ]; then
  missing=()
  for key in "${AGENCY_KEYS[@]}"; do
    [ -n "${CONF[$key]:-}" ] || missing+=("$key")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    problem "brokered mode needs these from your agency's identity provider: ${missing[*]}. It registers this guardian with the redirect URI https://${SHOW_HOST}/auth/realms/guardian/broker/agency-idp/endpoint."
  fi
fi

# Refused rather than ignored in brokered mode. There the agency IdP is the user
# store and local accounts are the break-glass exception -- four unmanaged ones
# sitting outside the agency's joiner/leaver process is the opposite of what
# brokering is for, and they would be invisible to whoever believes the IdP is
# the only way in.
if [ "$SEED_TEST_USERS" = "1" ] && [ "$MODE" = brokered ]; then
  problem "--seed-test-users is standalone only; in brokered mode the agency IdP holds the users"
fi

# The same rules the API applies to every account it creates.
if [ -n "$FIRST_ADMIN" ]; then
  [ "$MODE" != brokered ] || problem "--first-admin is standalone only; in brokered mode the agency IdP holds the users and its groups grant the roles"
  [ "$START" -eq 1 ] || problem "--first-admin needs the stack up, so it cannot be combined with --no-start"
  is_valid_admin_username "$FIRST_ADMIN" \
    || problem "--first-admin ${FIRST_ADMIN} wants 2-63 lowercase letters, digits, '.', '_' or '-', starting with a letter or digit"
fi

# --------------------------------------------------------------------------
# The realm credential
# --------------------------------------------------------------------------
#
# One base64 artifact, put in ./secrets/ by hand or via --credential. It carries
# this deployment's own realm root -- the private half -- the delegation proving
# that root was blessed, and where to come back for a fresh one. With it this
# guardian admits its own machines and delegates its own sub-realms, offline, at
# whatever lifetime it chooses, and never asks anybody about any of them.
#
# A file rather than an upload to a running API, and that is deliberate: the
# material in it is a realm root seed, and a file placed once is a smaller
# surface than a route accepting it over HTTP for the life of the deployment. The
# API reads it at boot, seals the seed into Postgres, and never returns it.
#
# Validated here rather than at the API's first boot. An operator running this is
# present to read a message; a container restarting every five seconds is not a
# diagnosis.
#
# formatVersion and kind are compared for EQUALITY and refused on mismatch, which
# is the rule anchor's own loader applies. `kind` matters more than it looks: a
# realm manifest and an anchor manifest are both base64 of JSON holding a private
# key, so handing over the wrong one is indistinguishable at a glance -- and an
# anchor manifest ingested here would report thirty missing fields rather than
# the one true thing.
if [ -n "$PENDING_CREDENTIAL_SRC" ]; then
  : # already validated into SUMMARY; installed after preflight
elif [ ! -f "$CREDENTIAL" ] || [ ! -s "$CREDENTIAL" ]; then
  problem "no realm credential at secrets/guardian_credential. Pass --credential /path/to/guardian.credentials, or put the credential at secrets/guardian_credential."
elif [ -z "$SUMMARY" ] && ! SUMMARY="$(validate_credential_file "$CREDENTIAL")"; then
  problem "secrets/guardian_credential was refused -- see above"
fi

# The system-use notice (AC-8) Keycloak's sign-in pages show, which the realm
# render below writes in, and which the console's sign-in page lists consenting
# to only when it is on. Each of the three from secrets/.env, else the profile,
# else this shell; the switch false where none sets it. Turned on with no text,
# it would claim the control and show nothing.
#
# banner_setting KEY: that value, or status 1 where none sets KEY.
banner_setting() {
  if [ -n "${CONF[$1]+set}" ]; then printf '%s' "${CONF[$1]}"
  elif [ -n "${PROFILE_CONF[$1]+set}" ]; then printf '%s' "${PROFILE_CONF[$1]}"
  elif [ -n "${!1+set}" ]; then printf '%s' "${!1}"
  else return 1
  fi
}
# The profile, read as the settings are: for this and for the realm's render.
declare -A PROFILE_CONF=()
[ -z "$PROFILE_FILE" ] || [ ! -r "$PROFILE_FILE" ] || load_conf "$PROFILE_FILE" PROFILE_CONF
BANNER_ENABLED="$(banner_setting GUARDIAN_LOGIN_BANNER_ENABLED || echo false)"
BANNER_TITLE="$(banner_setting GUARDIAN_LOGIN_BANNER_TITLE || true)"
BANNER_TEXT="$(banner_setting GUARDIAN_LOGIN_BANNER_TEXT || true)"
LOGIN_BANNER=off
case "$BANNER_ENABLED" in
  true)
    LOGIN_BANNER=on
    [[ "$BANNER_TITLE" =~ [^[:space:]] ]] && [[ "$BANNER_TEXT" =~ [^[:space:]] ]] \
      || problem "GUARDIAN_LOGIN_BANNER_ENABLED=true wants GUARDIAN_LOGIN_BANNER_TITLE and GUARDIAN_LOGIN_BANNER_TEXT -- a login banner with nothing in it is no AC-8 notice" ;;
  false) ;;
  *) problem "GUARDIAN_LOGIN_BANNER_ENABLED=${BANNER_ENABLED} must be true or false" ;;
esac

if [ "${#problems[@]}" -gt 0 ]; then
  printf '%sfatal%s nothing was changed. Fix these and run setup again:\n' "$R" "$N" >&2
  printf '  - %s\n' "${problems[@]}" >&2
  if [ "$SOURCE" = "$TEMPLATE" ] && [ -f "$CONFIG" ]; then
    printf '  (--force rebuilds secrets/.env from %s, so the settings above are that file'"'"'s.)\n' "${TEMPLATE#"${ROOT}/"}" >&2
  fi
  exit 1
fi

IFS='|' read -r GUARDIAN_NAME GUARDIAN_DELEGATION GUARDIAN_REALM GUARDIAN_RENEWAL \
  GUARDIAN_NOTAFTER GUARDIAN_CUT GUARDIAN_PATHLEN GUARDIAN_PAIR_MISMATCH GUARDIAN_PIN <<<"$SUMMARY"

# One address for everything: the app at /, Keycloak at /auth, the renewal route
# and OTLP alongside -- caddy routes by path.
GUARDIAN_APP_URL="https://${HOST}"
GUARDIAN_API_URL="https://${HOST}"
KEYCLOAK_PUBLIC_URL="https://${HOST}/auth"
KC_BOOTSTRAP_ADMIN_USERNAME="${CONF[KC_BOOTSTRAP_ADMIN_USERNAME]}"
# An exported NODE_BASE wins over the settings', as it does for compose itself
# when it builds, so `NODE_BASE=... ./setup.sh` checks and measures the base the
# images are then built on.
NODE_BASE_IMAGE="${NODE_BASE:-${CONF[NODE_BASE]}}"

# secrets/.env is kept, so a change made in .env.example after the first run
# goes nowhere. Said, rather than left to be discovered -- but only once that
# file has been filled in: a fresh checkout's template differs from every
# deployment, and a host restored from a backup has exactly that.
if [ "$SOURCE" = "$CONFIG" ] && [ -r "$TEMPLATE" ]; then
  declare -A EXAMPLE=()
  load_conf "$TEMPLATE" EXAMPLE
  if [ -n "${EXAMPLE[GUARDIAN_HOST]:-}" ]; then
    differ=()
    for key in "${!EXAMPLE[@]}"; do
      [ "${EXAMPLE[$key]}" = "${CONF[$key]:-}" ] || differ+=("$key")
    done
    if [ "${#differ[@]}" -gt 0 ]; then
      warn ".env.example differs from secrets/.env in $(printf '%s\n' "${differ[@]}" | sort | paste -sd ' ' -). secrets/.env is this deployment's configuration and is not overwritten; make the change there. (--force would rebuild it from .env.example, and regenerate every secret with it.)"
    fi
  fi
fi

info "credential   ${GUARDIAN_NAME} -- ${GUARDIAN_DELEGATION}, realm ${GUARDIAN_REALM}, delegated until ${GUARDIAN_NOTAFTER}, renewal ${GUARDIAN_RENEWAL}"
info "pin          ${GUARDIAN_PIN}: the genesis it descends from, which the conflux's anchord must be pinned to (the API checks at boot)"
# Adopted, never refused for expiry alone: existing anchors keep exchanging
# data, revocations still propagate, and telemetry keeps collecting, while
# commissioning, sub-realm delegation and credential renewal beneath the lapsed
# link are refused until a fresh credential for the same realm is adopted.
[ -z "$GUARDIAN_CUT" ] || warn "the credential is cut from the genesis tree: ${GUARDIAN_CUT}. Existing anchors keep running and revocations still propagate, but commissioning, sub-realm delegation and credential renewal are refused until a fresh credential for the same realm is adopted."
[ -z "$GUARDIAN_PAIR_MISMATCH" ] || warn "the credential's renewal pair disagrees with itself: ${GUARDIAN_PAIR_MISMATCH}. The issuer will refuse every renewal until it is re-issued; nothing else here is affected."
info "profile      ${PROFILE}"
info "accounts     ${MODE}"
info "address      https://${HOST} -- the app, sign-in at /auth, node renewal"
[ -z "$HOST_IP" ] || info "also at      ${HOST_IP}:443 -- named on caddy's certificate beside ${HOST}"
info "certificate  ${TLS_MODE}"
if [ "$INGRESS" = cloudflare ]; then
  info "ingress      a Cloudflare tunnel to caddy:8444, as ${HOST}; local 443 on ${CONF[GUARDIAN_BIND_ADDR]:-0.0.0.0}"
  [ "$CF_STEPS_SHOWN" -eq 1 ] || cloudflare_steps
else
  info "ingress      direct, 443 published on ${CONF[GUARDIAN_BIND_ADDR]:-0.0.0.0}"
fi
info "telemetry    every manifest exports to ${OTLP_ENDPOINT}${OTLP_CA_FILE:+, carrying ${OTLP_CA_FILE##*/} to verify it with}"
[ "${IMAGE_NAMESPACE}:${IMAGE_TAG}|${VOLUME_PREFIX}" = "ghcr.io/veil-net/guardian:latest|guardian" ] \
  || info "names        images ${IMAGE_NAMESPACE}/*:${IMAGE_TAG}, TLS volumes ${VOLUME_PREFIX}_*"

if [ "$HOST_KIND" = local ]; then
  warn "${HOST} is reachable from this machine only: fine for trying the app, but no node can renew against it"
fi

# Said at setup rather than discovered when an operator has already designed a
# tree they cannot build. A pathLen of 0 is the common case, not an edge one.
if [ "$GUARDIAN_PATHLEN" = "0" ]; then
  warn "this credential is delegated with pathLen 0: this guardian may admit machines and delegate no further, so SUB-REALMS ARE NOT AVAILABLE. Every node lives in the guardian realm itself, which means every node can exchange data with every other. Separating them needs a credential delegated with pathLen >= 1."
fi

# --------------------------------------------------------------------------
# Container images (pull published GHCR by default; build locally on --build,
# --conflux, or a FIPS NODE_BASE; use loaded images on --skip-build)
# --------------------------------------------------------------------------
step "Container images"

BUILD_IMAGES=0
if [ "$SKIP_BUILD" -eq 1 ]; then
  BUILD_IMAGES=0
elif [ "$BUILD_FLAG" -eq 1 ] || [ "$CONFLUX_CHANNEL" = local ] || is_fips_node_base "$NODE_BASE_IMAGE"; then
  BUILD_IMAGES=1
fi

if [ "$BUILD_IMAGES" -eq 1 ] && [ "$IN_REPO" -eq 0 ]; then
  die "building images locally (--build, --conflux, or a FIPS NODE_BASE) requires a Guardian repository checkout"
fi

# When building the API image from a GitHub conflux channel, read the channel's
# SHA256SUMS digest as the Docker stage cache key (not needed when pulling a
# prebuilt GHCR image or under --skip-build).
if [ "$BUILD_IMAGES" -eq 1 ] && { [ "$CONFLUX_CHANNEL" = latest ] || [ "$CONFLUX_CHANNEL" = dev-latest ]; }; then
  if CONFLUX_RELEASE="$(conflux_release "$CONFLUX_CHANNEL")"; then
    info "conflux      ${CONFLUX_CHANNEL} is the release whose SHA256SUMS is ${CONFLUX_RELEASE#sha256:}"
  elif [ "$START" -eq 1 ]; then
    die "could not read conflux's ${CONFLUX_CHANNEL} release from GitHub, which the API image is built from. Check this host reaches github.com and run ./setup.sh again, or hand a conflux over with --conflux."
  else
    CONFLUX_RELEASE=""
    warn "could not read conflux's ${CONFLUX_CHANNEL} release from GitHub. Nothing is built now (--no-start); run ./setup.sh again once this host reaches github.com, before the stack is built."
  fi
fi
[ -z "$CONFLUX_RELEASE" ] || export CONFLUX_RELEASE
export GUARDIAN_IMAGE_NAMESPACE="$IMAGE_NAMESPACE" GUARDIAN_IMAGE_TAG="$IMAGE_TAG"

# Run compose with the non-secret variables docker-compose.yml interpolates so
# first-install `config` and `pull` emit zero "variable is not set" warnings
# before secrets/.env and ./.env exist.
compose_preflight() {
  (cd "$ROOT" && \
    GUARDIAN_HOST="$HOST" \
    GUARDIAN_APP_URL="$GUARDIAN_APP_URL" \
    GUARDIAN_API_URL="$GUARDIAN_API_URL" \
    KEYCLOAK_PUBLIC_URL="$KEYCLOAK_PUBLIC_URL" \
    GUARDIAN_PROFILE="$PROFILE" \
    GUARDIAN_MODE="$MODE" \
    GUARDIAN_LOGIN_BANNER="$LOGIN_BANNER" \
    GUARDIAN_IMAGE_NAMESPACE="$IMAGE_NAMESPACE" \
    GUARDIAN_IMAGE_TAG="$IMAGE_TAG" \
    COMPOSE_PROFILES="$PROFILES" \
    docker compose "$@")
}

# Named from the settings being set up, which on a first run are not yet in
# secrets/.env for compose to read.
STACK_IMAGES="$(compose_preflight config --images 2>/dev/null || true)"
API_IMAGE="$(grep '/api:' <<<"$STACK_IMAGES" || true)"
UID_IMAGE="$NODE_BASE_IMAGE"

if [ "$SKIP_BUILD" -eq 1 ]; then
  missing=()
  while IFS= read -r image; do
    [ -z "$image" ] || docker image inspect "$image" >/dev/null 2>&1 || missing+=("$image")
  done <<<"$STACK_IMAGES"
  [ -n "$STACK_IMAGES" ] || die "docker compose config names no images; run docker compose config to see why"
  [ "${#missing[@]}" -eq 0 ] \
    || die "--skip-build given, and these images are not loaded: ${missing[*]}. See docs/deployment.md#air-gapped-install."
  UID_IMAGE="$API_IMAGE"
  skip "images (--skip-build: using loaded images; reading uid from ${UID_IMAGE:-the API image})"
  # The conflux it carries, which it was built with and keeps: written into
  # secrets/.env below, so a later build by hand takes the same channel.
  CONFLUX_CHANNEL="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$UID_IMAGE" 2>/dev/null \
    | sed -n 's/^CONFLUX_CHANNEL=//p' | head -n 1)"
  case "$CONFLUX_CHANNEL" in
    latest|dev-latest|local) info "conflux      ${CONFLUX_CHANNEL}, as the loaded API image was built" ;;
    *) die "the loaded API image ${UID_IMAGE} carries no conflux channel, so this checkout's api/Dockerfile did not build it. Build it from this checkout (./setup.sh --build, or --conflux on a host with no way out), save it, and load that." ;;
  esac
  export CONFLUX_CHANNEL
elif [ "$BUILD_IMAGES" -eq 0 ]; then
  [ -n "$STACK_IMAGES" ] || die "docker compose config names no images; run docker compose config to see why"
  info "mode         pull published images (${IMAGE_NAMESPACE}/*:${IMAGE_TAG}; pass --build in a repo checkout to build locally)"
  UID_IMAGE="$API_IMAGE"
  if [ "$START" -eq 1 ]; then
    info "pulling stack images from ${IMAGE_NAMESPACE}/*:${IMAGE_TAG}"
    compose_preflight pull \
      || die "failed to pull Guardian images from ${IMAGE_NAMESPACE}/*:${IMAGE_TAG}. Sign in to the registry (e.g. docker login ghcr.io), or pass --build inside a repository checkout."
    if [ -n "$API_IMAGE" ]; then
      pulled_channel="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$API_IMAGE" 2>/dev/null \
        | sed -n 's/^CONFLUX_CHANNEL=//p' | head -n 1)"
      if [ -n "$pulled_channel" ] && [ "$pulled_channel" != "$CONFLUX_CHANNEL" ]; then
        warn "pulled API image ${API_IMAGE} carries CONFLUX_CHANNEL=${pulled_channel} (requested ${CONFLUX_CHANNEL})"
        CONFLUX_CHANNEL="$pulled_channel"
        export CONFLUX_CHANNEL
      fi
    fi
  fi
else
  info "mode         build locally from source (${NODE_BASE_IMAGE})"
  if is_fips_node_base "$NODE_BASE_IMAGE"; then
    # By tag or by digest, as docs/fips.md says to reference it.
    # Pulled only from a registry the name says: one without a host is Docker
    # Hub's, and guardian/node-fips there is a namespace this project does not
    # own -- the base of the process that holds the realm root.
    registry="${NODE_BASE_IMAGE%%/*}"
    if docker image inspect "$NODE_BASE_IMAGE" >/dev/null 2>&1; then
      skip "${NODE_BASE_IMAGE} (present)"
    elif ! case "$registry" in *.* | *:* | localhost) true ;; *) false ;; esac; then
      die "${NODE_BASE_IMAGE} is not loaded here, and its name has no registry host, so pulling it would fetch whatever Docker Hub holds under that name. Build it on this host with ./build-node-fips.sh --tag ${NODE_BASE_IMAGE}, or name the registry you pushed it to (NODE_BASE=registry.example/node-fips:<v>)."
    elif docker pull "$NODE_BASE_IMAGE" >/dev/null 2>&1; then
      info "pulled ${NODE_BASE_IMAGE}"
    else
      die "${NODE_BASE_IMAGE} is neither present locally nor pullable.

    NODE_BASE opts this deployment into the FIPS base. Producing that image
    compiles OpenSSL and Node from source and takes 30-60 minutes, so it is a
    release job rather than a deployment step:

      ./build-node-fips.sh --tag ${NODE_BASE_IMAGE} --push

    Or drop the opt-in: set NODE_BASE=node:26-trixie-slim in ${SRC}. Nothing
    Guardian does changes with the base -- what changes is whether its crypto
    runs inside a CMVP-validated module, which matters only where the
    deployment has to assert that. See docs/fips.md."
    fi
  else
    info "${NODE_BASE_IMAGE} (FIPS not enabled -- see docs/fips.md)"
  fi
fi

# A credential with no renewal pair is the one handed over for a deployment with
# no egress, and the API's updater would still ask GitHub for a newer conflux
# of its channel every hour. Each ask that fails changes nothing, but it is a
# call out of a deployment meant to make none. Said rather than refused: a host
# may reach GitHub and not traveller. A local conflux is never updated.
if [ "$GUARDIAN_RENEWAL" = offline ] && [ "$CONFLUX_CHANNEL" != local ] \
   && [ "${CONF[GUARDIAN_CONFLUX_UPDATES]:-on}" = on ]; then
  warn "the credential carries no renewal pair, as one for a deployment with no egress does, and GUARDIAN_CONFLUX_UPDATES is on: the API asks GitHub for a newer conflux ${CONFLUX_CHANNEL} every hour. If this host is to reach nothing outside, set GUARDIAN_CONFLUX_UPDATES=off in secrets/.env and run setup again."
fi

# Read off the configured base (or pulled API image) and written into
# secrets/.env, because compose reads it in two places and both fail in ways
# nobody notices.
if [ -n "$UID_IMAGE" ] \
   && NODE_UID="$(docker run --rm --pull never --entrypoint id "$UID_IMAGE" -u node 2>/dev/null)" \
   && [ -n "$NODE_UID" ]; then
  info "node runs as uid ${NODE_UID} in ${UID_IMAGE}"
elif [ "$SKIP_BUILD" -eq 0 ] \
     && { { [ "$BUILD_IMAGES" -eq 0 ] && [ "$IMAGE_NAMESPACE" = "ghcr.io/veil-net/guardian" ]; } \
          || [[ "$UID_IMAGE" == node:* ]]; }; then
  # Stock Node images (and official GHCR stock images not yet pulled under
  # --no-start) run `node` as uid 1000.
  NODE_UID=1000
  info "node runs as uid 1000 in ${UID_IMAGE:-the API image}"
else
  NODE_UID=""
  warn "could not read the 'node' uid from ${UID_IMAGE:-the API image}; compose will assume 1000"
fi

# --------------------------------------------------------------------------
# secrets/.env (and deferred credential / tunnel token installation)
# --------------------------------------------------------------------------
#
# The first change in ./secrets/. Every preflight check above has passed.
step "Settings file"

umask 077
mkdir -p "$SECRETS" "$TLS"
chmod 700 "$SECRETS"

# What --force or --credential replaces is moved aside rather than lost, as
# secrets/.env is: the seal key above all, without which every sealed column --
# the realm root among them -- is unreadable, and the old database passwords,
# which the databases keep. Moving also clears the way: the file there is 0444,
# which its owner cannot write either.
FORCE_STAMP="$(date +%Y%m%dT%H%M%S)"
keep_replaced() {
  local path="$1" backup n=0
  [ -e "$path" ] || return 0
  backup="${path}.${FORCE_STAMP}.bak"
  while [ -e "$backup" ]; do n=$((n + 1)); backup="${path}.${FORCE_STAMP}-${n}.bak"; done
  mv "$path" "$backup"
  info "kept the one it replaces as ${backup#"${SECRETS}/"}"
}

# Install validated realm credential and Cloudflare tunnel token now that every
# preflight check has passed.
if [ -n "$PENDING_CREDENTIAL_SRC" ]; then
  if [ ! -e "$CREDENTIAL" ] || [ ! "$PENDING_CREDENTIAL_SRC" -ef "$CREDENTIAL" ]; then
    if [ -e "$CREDENTIAL" ] && ! cmp -s "$PENDING_CREDENTIAL_SRC" "$CREDENTIAL"; then
      keep_replaced "$CREDENTIAL"
    fi
    cred_tmp="$(mktemp "${SECRETS}/.guardian_credential.XXXXXX")"
    CLEANUP_PATHS+=("$cred_tmp")
    cp -- "$PENDING_CREDENTIAL_SRC" "$cred_tmp"
    chmod 444 "$cred_tmp"
    mv -f "$cred_tmp" "$CREDENTIAL"
    info "installed realm credential into secrets/guardian_credential"
  fi
fi
if [ -n "$PENDING_CF_TOKEN" ]; then
  cf_tmp="$(mktemp "${SECRETS}/.cloudflared_token.XXXXXX")"
  CLEANUP_PATHS+=("$cf_tmp")
  printf '%s\n' "$PENDING_CF_TOKEN" > "$cf_tmp"
  chmod 444 "$cf_tmp"
  mv -f "$cf_tmp" "$TUNNEL_TOKEN"
  info "saved validated Cloudflare tunnel token to secrets/cloudflared_token"
fi

# write_env_file <create|update> <src> <dst> -- writes or updates secrets/.env
# atomically (0600), reading NUL-delimited KEY=VALUE pairs from stdin so no
# secret value ever appears in argv. Quotes values containing inline comment
# markers, leading/trailing whitespace, or outer quotes, and only uncomments
# single-space `# KEY=...` lines whose key is not already active in the file.
write_env_file() {
  local mode="$1" src="$2" dst="$3"
  python3 -c '
import datetime, os, re, sys, tempfile

mode, src, dst = sys.argv[1:4]
raw_in = sys.stdin.buffer.read()
values = {}
for rec in raw_in.split(b"\0"):
    if not rec:
        continue
    item = rec.decode("utf-8")
    k, sep, v = item.partition("=")
    if not sep:
        continue
    if "\n" in v or "\r" in v:
        sys.exit(f"refusing multi-line value for {k}")
    values[k] = v

def fmt_val(v):
    if v == "":
        return ""
    sq, dq = chr(39), chr(34)
    needs_quote = (
        v != v.strip()
        or v[0] == "#"
        or "$" in v
        or bool(re.search(r"[ \t]#", v))
        or v[0] in (sq, dq)
        or v[-1] in (sq, dq)
    )
    if not needs_quote:
        return v
    if sq not in v and not v.endswith("\\"):
        return sq + v + sq
    esc = v.replace("\\", "\\\\").replace(dq, "\\" + dq).replace("$", "\\$")
    return dq + esc + dq

ACTIVE_RE = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
COMMENTED_RE = re.compile(r"^# ?([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
MARK = "# --- derived by setup.sh "

if mode == "create":
    lines = open(src, encoding="utf-8").read().splitlines()
    # The template opening comment block is addressed to somebody filling it in.
    body = next((i for i, l in enumerate(lines) if not l.startswith("#")), len(lines))
    body_lines = lines[body:]
    header = [
        "# Guardian -- this deployment\x27s settings.",
        "#",
        "# Written by setup.sh on %s. This is the configuration now: the containers" % datetime.date.today().isoformat(),
        "# read it (./.env is a link here), a backup of ./secrets/ carries it, and",
        "# setup.sh never overwrites it without --force. To change a setting, edit",
        "# it here and run ./setup.sh again.",
    ]
    active_keys = {m.group(1) for l in body_lines if (m := ACTIVE_RE.match(l))}
    seen = set()
    rendered = []
    for line in body_lines:
        m_act = ACTIVE_RE.match(line)
        if m_act:
            key = m_act.group(1)
            if key in values:
                rendered.append(f"{key}={fmt_val(values[key])}")
                seen.add(key)
            else:
                rendered.append(line)
            continue
        m_com = COMMENTED_RE.match(line)
        if m_com:
            key = m_com.group(1)
            if key in values and values[key] != "" and key not in active_keys and key not in seen:
                rendered.append(f"{key}={fmt_val(values[key])}")
                seen.add(key)
            else:
                rendered.append(line)
            continue
        rendered.append(line)

    extra = [f"{k}={fmt_val(values[k])}" for k in sorted(values) if k not in seen and values[k] != ""]
    if extra:
        rendered.extend(["", "# Additional settings", *extra])

    if os.path.exists(dst):
        stamp = datetime.datetime.now().strftime("%Y%m%dT%H%M%S")
        backup, n = f"{dst}.{stamp}.bak", 0
        while os.path.exists(backup):
            n += 1
            backup = f"{dst}.{stamp}-{n}.bak"
        os.link(dst, backup)
        print(os.path.basename(backup))

    new_text = "\n".join(header + rendered) + "\n"
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(dst), prefix=".env.", suffix=".tmp")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(new_text)
        os.replace(tmp, dst)
    except BaseException:
        os.unlink(tmp)
        raise
else:
    old = open(dst, encoding="utf-8").read()
    lines = old.splitlines()
    # Pre-scan active keys across the whole file (operators sometimes append
    # settings below the derived block, which DERIVE then moves above it).
    active_keys = {m.group(1) for l in lines if (m := ACTIVE_RE.match(l))}

    seen = set()
    out = []
    insert_at = None
    for line in lines:
        if insert_at is None and line.startswith(MARK):
            insert_at = len(out)
        m_act = ACTIVE_RE.match(line)
        if m_act and m_act.group(1) in values:
            k = m_act.group(1)
            if k not in seen:
                out.append(f"{k}={fmt_val(values[k])}")
                seen.add(k)
            continue
        m_com = COMMENTED_RE.match(line)
        if m_com and insert_at is None:
            k = m_com.group(1)
            if k in values and k not in active_keys and k not in seen:
                out.append(f"{k}={fmt_val(values[k])}")
                seen.add(k)
                continue
        out.append(line)

    missing_lines = [f"{k}={fmt_val(values[k])}" for k in sorted(values) if k not in seen]
    if missing_lines:
        if insert_at is not None:
            out[insert_at:insert_at] = missing_lines + [""]
        else:
            out.extend(missing_lines)

    new_text = "\n".join(out) + "\n"
    if new_text != old:
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(dst), prefix=".env.", suffix=".tmp")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(new_text)
            os.replace(tmp, dst)
        except BaseException:
            os.unlink(tmp)
            raise
' "$mode" "$src" "$dst"
}

# The settings, written from .env.example on the first run -- with its comments
# preserved and every value collected by the wizard or CLI flags substituted in
# -- under a header saying what this file is now. Never rewritten after that
# without --force (except appending/updating missing keys in update mode).
if [ "$SOURCE" = "$TEMPLATE" ]; then
  BACKUP="$({
    for k in "${!CONF[@]}"; do
      printf '%s=%s\0' "$k" "${CONF[$k]}"
    done
  } | write_env_file create "$TEMPLATE" "$CONFIG")" || die "could not write secrets/.env"
  [ -z "$BACKUP" ] || info "kept the settings it replaces as secrets/${BACKUP}"
  if [ "$WIZARD_RAN" -eq 1 ]; then
    info "wrote secrets/.env from guided setup"
  else
    info "wrote secrets/.env from ${TEMPLATE#"${ROOT}/"}"
  fi
elif [ "${#UPDATED_KEYS[@]}" -gt 0 ]; then
  {
    for k in $(printf '%s\n' "${UPDATED_KEYS[@]}" | sort -u); do
      printf '%s=%s\0' "$k" "${CONF[$k]:-}"
    done
  } | write_env_file update "$CONFIG" "$CONFIG" || die "could not update secrets/.env"
  info "updated missing settings in secrets/.env: $(printf '%s\n' "${UPDATED_KEYS[@]}" | sort -u | paste -sd ' ' -)"
else
  skip "secrets/.env (exists)"
fi

# The block at the bottom is setup's: what follows from the settings above, and
# what compose needs spelled out -- the realm file for the mode, the three URLs
# built from the address, the OTLP endpoint and the CA nodes verify it with, the
# compose profile for the ingress, the conflux channel the API image is built
# with, the uid read off the base image, whether the sign-in pages show the
# use notice. It is
# recomputed on every run -- the channel from the last run's, where this one
# names none -- and written only when it comes out different, so a
# run over an unchanged file leaves it untouched. Every key in DERIVED_KEYS is
# taken out first, wherever it is, so one this run derives nothing for -- a
# CONFLUX_RELEASE with no channel to read, a NODE_UID it could not -- is taken
# away rather than left for compose to build with.
DERIVED=(
  "KC_IMPORT_REALM_FILE=${REALM_TEMPLATE}"
  "GUARDIAN_APP_URL=${GUARDIAN_APP_URL}"
  "GUARDIAN_API_URL=${GUARDIAN_API_URL}"
  "KEYCLOAK_PUBLIC_URL=${KEYCLOAK_PUBLIC_URL}"
  "GUARDIAN_OTLP_ENDPOINT=${OTLP_ENDPOINT}"
  "GUARDIAN_OTLP_CA_FILE=${OTLP_CA_FILE}"
  "COMPOSE_PROFILES=${PROFILES}"
  "CONFLUX_CHANNEL=${CONFLUX_CHANNEL}"
  "GUARDIAN_LOGIN_BANNER=${LOGIN_BANNER}"
)
[ -z "$NODE_UID" ] || DERIVED+=("NODE_UID=${NODE_UID}")
[ -z "$CONFLUX_RELEASE" ] || DERIVED+=("CONFLUX_RELEASE=${CONFLUX_RELEASE}")
for pair in "${DERIVED[@]}"; do
  [[ " ${DERIVED_KEYS[*]} " == *" ${pair%%=*} "* ]] ||
    die "setup.sh derives ${pair%%=*} but DERIVED_KEYS does not name it, so a re-run would read the last run's value as a setting"
done

rc=0
python3 - "$CONFIG" "${DERIVED_KEYS[*]}" "${DERIVED[@]}" <<'DERIVE' || rc=$?
import os, sys, tempfile

path, derived, pairs = sys.argv[1], sys.argv[2], sys.argv[3:]
MARK = "# --- derived by setup.sh "
NOTE = "# Recomputed from the settings above on every run; edit those, not these."
keys = tuple(k + "=" for k in derived.split())

old = open(path, encoding="utf-8").read()
lines = old.splitlines()

# Only the block's own lines go -- its heading and every derived key, written
# this run or not, wherever they are. A setting added below the block is the
# operator's, and is kept: it ends up above the block, which goes back at the
# bottom.
kept, i = [], 0
while i < len(lines):
    if lines[i].startswith(MARK):
        if kept and not kept[-1].strip():
            kept.pop()
        i += 1
        while i < len(lines) and lines[i] in ("#", NOTE):
            i += 1
        continue
    if not lines[i].startswith(keys):
        kept.append(lines[i])
    i += 1
while kept and not kept[-1].strip():
    kept.pop()
lines = kept + ["", MARK + "-" * (79 - len(MARK)), "#", NOTE, *pairs]

new = "\n".join(lines) + "\n"
if new == old:
    sys.exit(10)
# Beside it and renamed over it, as the first write is: never half a file.
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".env.", suffix=".tmp")
try:
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(new)
    os.replace(tmp, path)
except BaseException:
    os.unlink(tmp)
    raise
DERIVE
case "$rc" in
  0)  info "derived the URLs, OTLP endpoint, compose profile, conflux channel, node uid and use-notice flag into secrets/.env" ;;
  10) skip "derived settings (unchanged)" ;;
  *)  die "could not write the derived settings into secrets/.env" ;;
esac

# A given conflux, copied into the API's build context: the image's conflux-local
# stage takes it from api/conflux-local/ (gitignored), and checks it there as it
# would a fetched one. Replaced by a conflux given now; cleared for a channel
# build, which never reads it, so a conflux given once is not left behind; kept
# by a run that names neither, which builds from it again. Untouched by
# --skip-build, which builds nothing.
if [ "$SKIP_BUILD" -eq 0 ] && { [ "$CONFLUX_CHANNEL" != local ] || [ -n "$CONFLUX_FROM" ]; }; then
  rm -rf "$CONFLUX_LOCAL"
  if [ "$CONFLUX_CHANNEL" = local ]; then
    mkdir -p "$CONFLUX_LOCAL"
    if [ -f "$CONFLUX_FROM" ]; then
      cp -- "$CONFLUX_FROM" "${CONFLUX_LOCAL}/conflux"
    else
      cp -- "${CONFLUX_FROM}/SHA256SUMS" "${CONFLUX_LOCAL}/"
      for name in "${CONFLUX_BUILDS[@]}"; do
        cp -- "${CONFLUX_FROM}/${name}" "${CONFLUX_LOCAL}/"
      done
    fi
    chmod -R a+rX "$CONFLUX_LOCAL"
    info "copied the conflux given into api/conflux-local/ for the image build"
  fi
fi

# Nodes renew against the address their manifest names, so a new one strands
# every node already out there until it is given a fresh manifest. Said by the
# run that records the new address, since the next one reads it back as prior.
if [ -n "$PRIOR_API_URL" ] && [ "$PRIOR_API_URL" != "$GUARDIAN_API_URL" ]; then
  warn "the address changed from ${PRIOR_API_URL#https://} to ${HOST}. Nodes commissioned before now renew against ${PRIOR_API_URL#https://}; download each one's manifest again from the app and re-enrol it."
fi
# The same for telemetry, and quieter in its consequences: conflux copies the
# export block into conflux.json at enrolment and never reads it again.
if [ -n "$PRIOR_OTLP_ENDPOINT" ] && [ "$PRIOR_OTLP_ENDPOINT" != "$OTLP_ENDPOINT" ]; then
  warn "nodes now export to ${OTLP_ENDPOINT}, not ${PRIOR_OTLP_ENDPOINT}. One commissioned before now keeps ${PRIOR_OTLP_ENDPOINT}: change the export endpoint in its conflux.json and restart it, or re-enrol it."
fi

# Relative, so the link survives the directory being moved or restored.
if [ "$(readlink "${ROOT}/.env" 2>/dev/null || true)" != "secrets/.env" ]; then
  ln -sfn secrets/.env "${ROOT}/.env"
  info "linked ./.env to secrets/.env, for docker compose"
fi

# --------------------------------------------------------------------------
# secrets
# --------------------------------------------------------------------------
step "Secrets"

# 32 bytes of CSPRNG output, base64url encoded. No shell-special characters, so
# these are safe to embed in a JDBC URL or a JSON document without escaping.
#
# Mode is 0444, not 0400, and that is deliberate. Compose outside swarm ignores
# the uid/gid/mode fields on file-based secrets: the file is bind-mounted into
# the container carrying the *host's* ownership. Our services run as uid 999
# (postgres), 1000 (keycloak) and 10001 (node), none of which match the host
# user, so a 0400 file is unreadable to every one of them.
#
# The host-side control is the containing directory, which is 0700 -- another
# user on the host cannot traverse into ./secrets at all. Inside a container,
# "world" is that single-purpose container's own processes.
gen_secret() {
  local name="$1" path="${SECRETS}/$1" value
  if [ -s "$path" ] && [ "$FORCE" -eq 0 ]; then
    skip "${name} (exists)"
    return 0
  fi
  value="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')" || value=""
  [ "${#value}" -ge 43 ] || die "could not generate ${name}: openssl rand gave nothing usable"
  keep_replaced "$path"
  printf '%s' "$value" > "$path"
  chmod 444 "$path"
  info "generated ${name}"
}

# A secret drawn by this run -- the first, or --force -- has to reach Keycloak's
# guardian-accounts client too: reconcile_keycloak sets it once the stack is up.
ACCOUNTS_SECRET_NEW=0
if [ ! -s "${SECRETS}/keycloak_accounts_client_secret" ] || [ "$FORCE" -eq 1 ]; then
  ACCOUNTS_SECRET_NEW=1
fi
# And guardian-audit's, which a Keycloak whose realm was imported before the
# client existed does not have at all: reconcile_keycloak creates it.
AUDIT_SECRET_NEW=0
if [ ! -s "${SECRETS}/keycloak_audit_client_secret" ] || [ "$FORCE" -eq 1 ]; then
  AUDIT_SECRET_NEW=1
fi
# And guardian-service-accounts's, which manages dynamic guardian-sa-* clients
# and ships alongside the two-branch role hierarchy and guardian-service-account role.
SA_SECRET_NEW=0
if [ ! -s "${SECRETS}/keycloak_service_accounts_client_secret" ] || [ "$FORCE" -eq 1 ]; then
  SA_SECRET_NEW=1
fi

# inventory_token is the bearer the collector hands observed flows to the API
# with; compose mounts it into those two and nothing else.
for s in \
  postgres_superuser_password \
  keycloak_db_password \
  guardian_db_password \
  keycloak_bootstrap_password \
  keycloak_keystore_password \
  keycloak_truststore_password \
  keycloak_app_client_secret \
  keycloak_accounts_client_secret \
  keycloak_audit_client_secret \
  keycloak_service_accounts_client_secret \
  guardian_seal_key \
  inventory_token
do
  gen_secret "$s"
done

# The API receives a complete DSN rather than assembling one from parts, so the
# connection parameters that enforce TLS cannot be dropped by a missing variable.
GUARDIAN_DB_PASSWORD="$(cat "${SECRETS}/guardian_db_password")"
DSN="postgresql://guardian:${GUARDIAN_DB_PASSWORD}@postgres:5432/guardian?sslmode=verify-full&sslrootcert=/srv/app/tls/ca.crt"
if [ ! -s "${SECRETS}/guardian_database_url" ] || [ "$FORCE" -eq 1 ]; then
  keep_replaced "${SECRETS}/guardian_database_url"
  printf '%s' "$DSN" > "${SECRETS}/guardian_database_url"
  chmod 444 "${SECRETS}/guardian_database_url"
  info "generated guardian_database_url"
else
  skip "guardian_database_url (exists)"
fi

# --------------------------------------------------------------------------
# internal PKI
# --------------------------------------------------------------------------
step "Internal PKI"

mkdir -p "${TLS}/ca" "${TLS}/postgres" "${TLS}/keycloak"

if [ -s "${TLS}/ca/ca.crt" ] && [ "$FORCE" -eq 0 ]; then
  skip "CA (exists)"
  # Not replaced here: a new CA has to reach every node and browser that trusts
  # this one, which is an operator's job, not setup's.
  openssl x509 -in "${TLS}/ca/ca.crt" -noout -checkend $((90 * 86400)) >/dev/null 2>&1 \
    || warn "the internal CA expires $(openssl x509 -in "${TLS}/ca/ca.crt" -noout -enddate | cut -d= -f2): every service certificate under it, and the edge's in internal mode, stops verifying then. Replacing it is --force, and handing secrets/tls/ca-public/ca.crt to every node and browser again"
else
  # P-384 rather than RSA: smaller, faster, and unambiguously in the
  # FIPS-approved set. pathlen:0 stops this CA from minting sub-CAs.
  #
  # The old pair is moved aside first, as every secret --force replaces is: every
  # node and browser that trusts ca-public/ca.crt trusts this one. (0400 and
  # 0444: its owner cannot write either in place.)
  keep_replaced "${TLS}/ca/ca.key"
  keep_replaced "${TLS}/ca/ca.crt"
  openssl ecparam -name secp384r1 -genkey -noout -out "${TLS}/ca/ca.key"
  chmod 400 "${TLS}/ca/ca.key"
  openssl req -x509 -new -key "${TLS}/ca/ca.key" \
    -sha384 -days "$CA_DAYS" \
    -subj "/O=Guardian Control Plane/OU=Internal PKI/CN=Guardian Internal CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -out "${TLS}/ca/ca.crt"
  chmod 444 "${TLS}/ca/ca.crt"
  info "generated internal CA (P-384, ${CA_DAYS}d)"
fi

# covers <crt> <SAN list> -- whether a certificate already names every entry.
covers() {
  local have entry entries
  have="$(openssl x509 -in "$1" -noout -ext subjectAltName 2>/dev/null | tail -n +2 | tr -d ' ')" || return 1
  IFS=',' read -ra entries <<< "$2"
  for entry in "${entries[@]}"; do
    entry="${entry/#IP:/IPAddress:}"
    case ",${have}," in *",${entry},"*) ;; *) return 1 ;; esac
  done
}

# issue_cert <dir> <basename> <CN> <SAN list>
#
# An existing certificate is kept unless it is missing a name it now needs --
# the host in KEYCLOAK_PUBLIC_URL changing is the case that happens -- or has
# less than 30 days left, when it is reissued under the same CA. Either way the
# service holding it is told to load it once the stack is up (TLS_RELOAD).
TLS_RELOAD=()
issue_cert() {
  local dir="$1" base="$2" cn="$3" san="$4" service="$5"
  # A running service holds only a certificate that existed before this run.
  [ ! -s "${dir}/${base}.crt" ] || TLS_RELOAD+=("$service")
  if [ -s "${dir}/${base}.crt" ] && [ "$FORCE" -eq 0 ]; then
    if ! covers "${dir}/${base}.crt" "$san"; then
      info "reissuing ${base} certificate: it does not name all of ${san}"
    elif ! openssl x509 -in "${dir}/${base}.crt" -noout -checkend "$RENEW_SECONDS" >/dev/null 2>&1; then
      info "reissuing ${base} certificate: it expires within 30 days"
    else
      skip "${base} certificate (exists)"
      unset 'TLS_RELOAD[-1]'
      return 0
    fi
  fi
  # Removed first: 0400 and 0444, which their owner cannot write either.
  rm -f "${dir}/${base}.key" "${dir}/${base}.crt"
  openssl ecparam -name prime256v1 -genkey -noout -out "${dir}/${base}.key"
  chmod 400 "${dir}/${base}.key"
  openssl req -new -key "${dir}/${base}.key" \
    -subj "/O=Guardian Control Plane/CN=${cn}" \
    -out "${dir}/${base}.csr"
  openssl x509 -req -in "${dir}/${base}.csr" \
    -CA "${TLS}/ca/ca.crt" -CAkey "${TLS}/ca/ca.key" -CAcreateserial \
    -sha384 -days "$CERT_DAYS" \
    -extfile <(printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth,clientAuth\nsubjectAltName=%s\n' "$san") \
    -out "${dir}/${base}.crt" 2>/dev/null
  rm -f "${dir}/${base}.csr"
  chmod 444 "${dir}/${base}.crt"
  info "issued ${base} certificate (CN=${cn})"
}

# SANs cover the compose service name, which is how peers inside the stack
# resolve it. Neither is reachable from outside: the browser sees caddy's.
issue_cert "${TLS}/postgres" "server"   "postgres" "DNS:postgres,DNS:localhost,IP:127.0.0.1" postgres
issue_cert "${TLS}/keycloak" "keycloak" "keycloak" "DNS:keycloak,DNS:localhost,IP:127.0.0.1" keycloak

# The one certificate a browser or a node ever sees: caddy's, for the address
# every manifest carries. Issued by the stack's CA, or the deployer's own, or
# none at all when caddy fetches one by ACME.
mkdir -p "${TLS}/edge"
chmod 700 "${TLS}/edge"
case "$TLS_MODE" in
  internal)
    case "$HOST_KIND" in
      ip)    EDGE_SANS="IP:${HOST}" ;;
      local) EDGE_SANS="DNS:localhost,IP:127.0.0.1" ;;
      *)     EDGE_SANS="DNS:${HOST}" ;;
    esac
    # Both addresses, so a node or a browser reaching caddy at either verifies it.
    [ -z "$EDGE_IP" ] || EDGE_SANS="${EDGE_SANS},IP:${EDGE_IP}"
    issue_cert "${TLS}/edge" "server" "$HOST" "$EDGE_SANS" caddy
    ;;
  own)
    # Copied into ./secrets/ so the backup carries it. Replaced only when the
    # files GUARDIAN_TLS_CERT and GUARDIAN_TLS_KEY name have changed -- a renewed
    # certificate is new input, not an overwrite of anything setup made.
    if [ "$INSTALL_EDGE" -eq 0 ]; then
      skip "edge certificate (keeping the one installed)"
    elif cmp -s "$TLS_CERT" "${TLS}/edge/server.crt" && cmp -s "$TLS_KEY" "${TLS}/edge/server.key"; then
      skip "edge certificate (yours, installed)"
    else
      [ ! -s "${TLS}/edge/server.crt" ] || TLS_RELOAD+=(caddy)
      rm -f "${TLS}/edge/server.crt" "${TLS}/edge/server.key"
      install -m 444 "$TLS_CERT" "${TLS}/edge/server.crt"
      install -m 400 "$TLS_KEY" "${TLS}/edge/server.key"
      info "installed your certificate for ${HOST}"
    fi
    ;;
  acme)
    rm -f "${TLS}/edge/server.crt" "${TLS}/edge/server.key"
    skip "edge certificate (caddy fetches one for ${HOST} by ACME)"
    ;;
esac

# --------------------------------------------------------------------------
# stage TLS material into volumes with correct in-container ownership
# --------------------------------------------------------------------------
step "Staging TLS into volumes"

# PostgreSQL refuses to start unless the server key is mode 0600 and owned by
# the database uid. A host bind-mount carries the host's ownership, which will
# not match, so the material is copied into named volumes by a throwaway
# container that can chown. This is why the compose file mounts volumes rather
# than ./secrets/tls directly.
#
# The throwaway container is one of the stack's own images on an air-gapped
# install, where --skip-build has found every one loaded and nothing may be
# pulled; otherwise the Debian every image here is built on, pinned by digest.
if [ "$SKIP_BUILD" -eq 1 ]; then
  STAGE_IMAGE="$(grep '/postgres:' <<<"$STACK_IMAGES")"
  STAGE_PULL=never
elif [ "$BUILD_IMAGES" -eq 0 ] && PG_STAGE="$(grep '/postgres:' <<<"$STACK_IMAGES" || true)" && [ -n "$PG_STAGE" ] && docker image inspect "$PG_STAGE" >/dev/null 2>&1; then
  STAGE_IMAGE="$PG_STAGE"
  STAGE_PULL=never
else
  STAGE_IMAGE="${DEBIAN_BASE:-debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979}"
  STAGE_PULL=missing
fi
# stage_volumes VOL:SRC:UID:GID ... -- populates one or more Docker TLS volumes
# in a single throwaway root container so every file carries the target uid/gid
# and safe modes regardless of host umask.
stage_volumes() {
  local spec vol src uid gid i=0
  local -a mounts=() cmds=() names=()
  for spec in "$@"; do
    IFS=: read -r vol src uid gid <<<"$spec"
    docker volume create "$vol" >/dev/null
    mounts+=(-v "${vol}:/dst/${i}" -v "${src}:/src/${i}:ro")
    cmds+=("
      rm -rf /dst/${i}/* 2>/dev/null || true
      cp -a /src/${i}/. /dst/${i}/
      chown -R ${uid}:${gid} /dst/${i}
      chmod 0755 /dst/${i}
      find /dst/${i} -type d -exec chmod 0755 {} +
      find /dst/${i} -name '*.key' -exec chmod 600 {} +
      find /dst/${i} -name '*.crt' -exec chmod 644 {} +
      find /dst/${i} -name '*.p12' -exec chmod 640 {} + 2>/dev/null || true
      find /dst/${i} -name '*.bcfks' -exec chmod 640 {} + 2>/dev/null || true
    ")
    names+=("$vol")
    i=$((i + 1))
  done
  # As root, whatever the image's own user (postgres's is uid 999): it reads the
  # host-owned sources and chowns. Nothing it does needs a network.
  docker run --rm --pull "$STAGE_PULL" --user 0:0 --network none \
    "${mounts[@]}" \
    --entrypoint /bin/sh \
    "$STAGE_IMAGE" -c "set -e; ${cmds[*]}" >/dev/null
  for vol in "${names[@]}"; do
    info "staged ${vol}"
  done
}

# Each service's TLS directory needs the CA alongside its own key pair:
# postgres for ssl_ca_file, keycloak for the JDBC verify-full connection.
#
# Copied only when it differs, so a re-run leaves ./secrets/ untouched.
copy_ca() { cmp -s "${TLS}/ca/ca.crt" "$1" || cp -f "${TLS}/ca/ca.crt" "$1"; }
copy_ca "${TLS}/postgres/ca.crt"
copy_ca "${TLS}/keycloak/ca.crt"

# The trust bundle handed to the application containers holds the CA
# CERTIFICATE ONLY. ${TLS}/ca also contains ca.key -- the private key that signs
# every certificate in this deployment -- and staging that whole directory would
# mount the signing key into two internet-facing services that have no use for
# it. A separate directory makes that impossible to do by accident.
mkdir -p "${TLS}/ca-public"
copy_ca "${TLS}/ca-public/ca.crt"
chmod 444 "${TLS}/ca-public/ca.crt"
if [ "$INSTALL_EDGE_CA" -eq 1 ]; then
  if ! cmp -s "$TLS_CA" "${TLS}/ca-public/edge-ca.crt"; then
    # A running service holds only a file that existed before this run: the
    # API when its OTLP export verifies with it (direct ingress alone), and
    # cloudflared, whose CA Pool names it, when the stack was already behind
    # the tunnel.
    if [ -f "${TLS}/ca-public/edge-ca.crt" ]; then
      [ "$OTLP_CA_FILE" != /srv/app/tls/edge-ca.crt ] || TLS_RELOAD+=(api)
      [ "$INGRESS" != cloudflare ] || [ "$WAS_TUNNEL" -eq 0 ] || TLS_RELOAD+=(cloudflared)
    fi
    install -m 444 "$TLS_CA" "${TLS}/ca-public/edge-ca.crt"
    if [ "$INGRESS" = cloudflare ]; then
      info "installed edge CA certificate for the tunnel's CA Pool (edge-ca.crt)"
    else
      info "installed edge CA certificate for OTLP export (edge-ca.crt)"
    fi
  fi
elif [ "$HAVE_EDGE_CA" -eq 0 ]; then
  rm -f "${TLS}/ca-public/edge-ca.crt"
fi

# uid 999 is postgres in the official image; 1000 is keycloak in the Keycloak
# image; 10080 is the unprivileged user caddy/Dockerfile creates.
# The trust bundle is staged root-owned and world-readable rather than chowned
# to an application uid (10001 in FIPS Node vs 1000 in stock Node).
stage_volumes \
  "${VOLUME_PREFIX}_pgtls:${TLS}/postgres:999:999" \
  "${VOLUME_PREFIX}_catls:${TLS}/ca-public:0:0" \
  "${VOLUME_PREFIX}_edgetls:${TLS}/edge:10080:10080"

# --------------------------------------------------------------------------
# Keycloak image (needed before keystore generation)
# --------------------------------------------------------------------------
step "Keycloak image"

KEYSTORES_NEEDED=1
if [ "$FORCE" -eq 0 ] \
  && [ -s "${TLS}/keycloak/keycloak.bcfks" ] \
  && [ -s "${TLS}/keycloak/truststore.bcfks" ] \
  && [ -s "${TLS}/keycloak/truststore.p12" ] \
  && [ ! "${TLS}/keycloak/keycloak.crt" -nt "${TLS}/keycloak/keycloak.bcfks" ] \
  && [ ! "${TLS}/keycloak/ca.crt" -nt "${TLS}/keycloak/keycloak.bcfks" ] \
  && [ ! "${TLS}/keycloak/ca.crt" -nt "${TLS}/keycloak/truststore.bcfks" ] \
  && [ ! "${TLS}/keycloak/ca.crt" -nt "${TLS}/keycloak/truststore.p12" ]; then
  KEYSTORES_NEEDED=0
fi

# The tag compose gives it, which GUARDIAN_IMAGE_NAMESPACE names. Reuse
# STACK_IMAGES computed above when present (first runs before .env existed
# fall back to compose config).
KC_IMAGE="$(grep '/keycloak:' <<<"$STACK_IMAGES" || true)"
[ -n "$KC_IMAGE" ] || KC_IMAGE="$(cd "$ROOT" && docker compose config --images 2>/dev/null | grep '/keycloak:' || true)"
[ -n "$KC_IMAGE" ] || die "docker compose config names no keycloak image; run docker compose config to see why"
if [ "$SKIP_BUILD" -eq 1 ]; then
  skip "build (--skip-build: every image is loaded)"
elif [ "$BUILD_IMAGES" -eq 0 ]; then
  if [ "$KEYSTORES_NEEDED" -eq 0 ] && [ "$START" -eq 0 ]; then
    skip "${KC_IMAGE} (keystores are current and --no-start was given)"
  elif docker image inspect "$KC_IMAGE" >/dev/null 2>&1; then
    skip "${KC_IMAGE} (present)"
  else
    info "pulling ${KC_IMAGE} (needed for BCFKS keystore generation)"
    docker pull "$KC_IMAGE" >/dev/null || die "failed to pull ${KC_IMAGE}"
  fi
else
  info "building ${KC_IMAGE} (fetches and verifies BC-FIPS jars)"
  (cd "$ROOT" && docker compose build keycloak)
fi

# --------------------------------------------------------------------------
# BCFKS keystores
# --------------------------------------------------------------------------
step "BCFKS keystores"

# Strict FIPS mode requires BCFKS keystores; JKS and PKCS12 are rejected. The
# conversion runs inside the Keycloak image because that is where the BC-FIPS
# provider jar lives -- the host's keytool has no such provider.
KS_PASS="$(cat "${SECRETS}/keycloak_keystore_password")"
TS_PASS="$(cat "${SECRETS}/keycloak_truststore_password")"

# Rebuilt whenever any of the three stores is missing/empty or older than
# keycloak.crt or ca.crt.
if [ "$KEYSTORES_NEEDED" -eq 0 ]; then
  skip "keystores (exist)"
else
  # Remove any leftover intermediate PKCS12 even if openssl or docker fails, so
  # a private-key PKCS12 is never left behind or staged into guardian_kctls.
  rm -f "${TLS}/keycloak/keycloak.p12"
  ks_ok=0
  if KS_PASS="$KS_PASS" openssl pkcs12 -export \
      -inkey "${TLS}/keycloak/keycloak.key" \
      -in "${TLS}/keycloak/keycloak.crt" \
      -certfile "${TLS}/ca/ca.crt" \
      -name keycloak \
      -passout env:KS_PASS \
      -out "${TLS}/keycloak/keycloak.p12" \
    && KS_PASS="$KS_PASS" TS_PASS="$TS_PASS" docker run --rm --pull never --network none \
      --user "$(id -u):$(id -g)" \
      -e HOME=/tmp \
      -v "${TLS}/keycloak:/work" \
      -e KS_PASS \
      -e TS_PASS \
      --entrypoint /bin/bash \
      "$KC_IMAGE" -c '
        set -euo pipefail
        BCJAR=$(ls /opt/keycloak/providers/bc-fips-*.jar | head -1)
        BCPROV=org.bouncycastle.jcajce.provider.BouncyCastleFipsProvider

        # All three: keytool -importcert adds to a store that exists, and refuses
        # an alias already in it.
        rm -f /work/keycloak.bcfks /work/truststore.bcfks /work/truststore.p12

        keytool -importkeystore \
          -srckeystore /work/keycloak.p12 -srcstoretype PKCS12 \
          -srcstorepass:env KS_PASS \
          -destkeystore /work/keycloak.bcfks -deststoretype BCFKS \
          -deststorepass:env KS_PASS \
          -providername BCFIPS \
          -providerclass "$BCPROV" \
          -providerpath "$BCJAR" \
          -noprompt

        keytool -importcert \
          -alias guardian-ca -file /work/ca.crt \
          -keystore /work/truststore.bcfks -storetype BCFKS \
          -storepass:env TS_PASS \
          -providername BCFIPS \
          -providerclass "$BCPROV" \
          -providerpath "$BCJAR" \
          -noprompt

        # A second truststore in PKCS12, for the kcadm CLI only. kcadm does not
        # register the BC-FIPS provider and cannot read a BCFKS store, so it
        # would otherwise be unable to reach the server over TLS at all. This
        # file holds a public CA certificate and no private key, so it is not a
        # FIPS-relevant cryptographic module -- the server itself continues to
        # use the BCFKS stores exclusively.
        keytool -importcert \
          -alias guardian-ca -file /work/ca.crt \
          -keystore /work/truststore.p12 -storetype PKCS12 \
          -storepass:env TS_PASS \
          -noprompt
      ' >/dev/null; then
    ks_ok=1
  fi
  rm -f "${TLS}/keycloak/keycloak.p12"
  [ "$ks_ok" -eq 1 ] || die "failed to generate BCFKS keystores"
  chmod 400 "${TLS}/keycloak/keycloak.bcfks" "${TLS}/keycloak/truststore.bcfks" "${TLS}/keycloak/truststore.p12"
  info "generated keycloak.bcfks and truststore.bcfks"
fi

# Staged after generation so the keystores are included.
stage_volumes "${VOLUME_PREFIX}_kctls:${TLS}/keycloak:1000:0"

# --------------------------------------------------------------------------
# render realm
# --------------------------------------------------------------------------
step "Keycloak realm (${MODE}, profile ${PROFILE})"

# The profile, then the settings over it -- each as load_conf read it, and the
# settings as the checks above validated them, never sourced: compose's env
# format is not shell.
# Only the families the realm templates draw on, so nothing in either file
# reaches this shell's PATH or the like. export_conf ARRAY.
export_conf() {
  local -n from="$1"
  local key
  for key in "${!from[@]}"; do
    case "$key" in
      GUARDIAN_*|AGENCY_*|KC_*) export "${key}=${from[$key]}" ;;
    esac
  done
}
export_conf PROFILE_CONF
export_conf CONF
export GUARDIAN_APP_URL GUARDIAN_API_URL KEYCLOAK_PUBLIC_URL
# The notice as the preflight checked it, from the same three places.
export GUARDIAN_LOGIN_BANNER_ENABLED="$BANNER_ENABLED" GUARDIAN_LOGIN_BANNER_TITLE="$BANNER_TITLE" \
  GUARDIAN_LOGIN_BANNER_TEXT="$BANNER_TEXT"
# Assigned, then exported: `export X="$(…)"` would report export's success and
# hide a failed read.
KC_APP_CLIENT_SECRET="$(cat "${SECRETS}/keycloak_app_client_secret")"
export KC_APP_CLIENT_SECRET
KC_ACCOUNTS_CLIENT_SECRET="$(cat "${SECRETS}/keycloak_accounts_client_secret")"
export KC_ACCOUNTS_CLIENT_SECRET
KC_AUDIT_CLIENT_SECRET="$(cat "${SECRETS}/keycloak_audit_client_secret")"
export KC_AUDIT_CLIENT_SECRET
KC_SERVICE_ACCOUNTS_CLIENT_SECRET="$(cat "${SECRETS}/keycloak_service_accounts_client_secret")"
export KC_SERVICE_ACCOUNTS_CLIENT_SECRET

# Rendered beside the current one and swapped in only if it differs, so an
# unchanged realm is left exactly as it was.
mkdir -p "$REALMS"
RENDERED="${REALMS}/.${REALM_TEMPLATE}.new"
rm -f "$RENDERED"

# Substitution is done in Python rather than envsubst so that an unresolved
# placeholder is a hard error. A realm silently imported with a literal
# "${KC_SSO_IDLE_TIMEOUT}" in it would be a compliance defect that no test
# catches until an assessor reads the config.
python3 - "${REALMS_SRC}/${REALM_TEMPLATE}" "$RENDERED" <<'PY'
import json, os, re, sys

src, dst = sys.argv[1], sys.argv[2]
raw = open(src, encoding="utf-8").read()

missing = set()
def sub(m):
    key = m.group(1)
    val = os.environ.get(key)
    if val is None or val == "":
        missing.add(key)
        return m.group(0)
    # Escaped as the inside of a JSON string, which is where every placeholder
    # but a bare number or boolean sits -- and those escape to themselves. An
    # agency's secret or group name with a quote or a backslash in it is then
    # imported as given, not refused late or read as something else.
    return json.dumps(val)[1:-1]

rendered = re.sub(r"\$\{([A-Z0-9_]+)\}", sub, raw)

if missing:
    print("unresolved placeholders in %s:" % os.path.basename(src), file=sys.stderr)
    for k in sorted(missing):
        print("  - %s" % k, file=sys.stderr)
    sys.exit(1)

# Validate before writing. A malformed realm makes Keycloak fail late, during
# import, after migrations have already run.
try:
    parsed = json.loads(rendered)
except json.JSONDecodeError as e:
    print("rendered realm is not valid JSON: %s" % e, file=sys.stderr)
    sys.exit(1)

# Keycloak deserialises the realm with Jackson configured to reject unknown
# fields, so the _comment keys that document the templates must not survive
# into the rendered output. They are stripped here rather than omitted from the
# templates, because the rationale for each setting is worth keeping next to it.
def strip_comments(node):
    if isinstance(node, dict):
        return {k: strip_comments(v) for k, v in node.items()
                if not k.startswith("_comment")}
    if isinstance(node, list):
        return [strip_comments(v) for v in node]
    return node

parsed = strip_comments(parsed)

# "0 disables forced expiry" is the profiles' language. It is not Keycloak's:
# forceExpiredPasswordChange(0) expires every password the instant it is set, so
# evaluateRequiredActionTriggers re-adds UPDATE_PASSWORD on every single
# authentication and the account can never complete one. A standalone
# deployment rendered that way has no working local login at all -- including
# the break-glass account, in the emergency it exists for.
#
# Disabling it means removing the term, which is what this does. It is here
# rather than in the template because "0 means off" is how the profiles speak
# and Keycloak's policy string is what they are being translated into.
policy = parsed.get("passwordPolicy")
if policy:
    terms = [t.strip() for t in policy.split(" and ") if t.strip()]
    kept = [t for t in terms if t != "forceExpiredPasswordChange(0)"]
    parsed["passwordPolicy"] = " and ".join(kept)

# AC-8: the system-use notice the realm's login theme shows before anybody signs
# in (keycloak/themes/guardian/login/login.ftl), as the preflight checked it.
# Set here rather than through a placeholder because it is prose: a quote in it
# would end the JSON string.
banner = os.environ["GUARDIAN_LOGIN_BANNER_ENABLED"]
title = os.environ["GUARDIAN_LOGIN_BANNER_TITLE"].strip()
text = os.environ["GUARDIAN_LOGIN_BANNER_TEXT"].strip()
attributes = parsed.setdefault("attributes", {})
attributes["guardianLoginBannerTitle"] = title if banner == "true" else ""
attributes["guardianLoginBannerText"] = text if banner == "true" else ""

for field in ("realm", "clients", "roles"):
    if field not in parsed:
        print("rendered realm is missing required field: %s" % field, file=sys.stderr)
        sys.exit(1)

# A required action is resolved by providerId, not by alias, and the field is
# not defaulted from the alias on import. A realm that declares one without it
# imports cleanly, starts cleanly, passes every health check -- and then throws
# a 500 out of AuthenticationManager.evaluateRequiredActionTriggers on every
# authentication it ever sees, browser logins included. It shipped that way
# once. This is the cheapest place to make it impossible.
for action in parsed.get("requiredActions", []):
    if not action.get("providerId"):
        print("required action %r has no providerId -- every login against this "
              "realm would fail with a 500" % action.get("alias"), file=sys.stderr)
        sys.exit(1)

# When a realm export declares any clientScopes, Keycloak skips creating its
# built-in default client scopes (basic, profile, email, roles, kc-admin-api,
# etc.) unless attributes.CreateDefaultClientScopes is "true". Without
# kc-admin-api every internal API service client fails with 401/503; without
# basic/profile logins and service-account tokens break.
if parsed.get("clientScopes") and parsed.get("attributes", {}).get("CreateDefaultClientScopes") != "true":
    print("rendered realm defines clientScopes without attributes.CreateDefaultClientScopes='true' -- "
          "Keycloak would omit all built-in scopes (basic, profile, kc-admin-api, ...)", file=sys.stderr)
    sys.exit(1)

with open(dst, "w", encoding="utf-8") as fh:
    json.dump(parsed, fh, indent=2)
    fh.write("\n")
PY

# --------------------------------------------------------------------------
# test operators
# --------------------------------------------------------------------------
#
# One local account per tier, so the four-tier model can be signed in as rather
# than only reasoned about. Without them a standalone deployment has exactly one
# human -- the bootstrap admin, in the master realm -- and no way to see what a
# manager or a user actually gets.
#
# **Seeded into the rendered realm, never the template.** secrets/ is gitignored
# and rendered into; keycloak/realms/*.json is the shipped artifact and must stay
# free of accounts. That also means the seeding cannot reach a deployment by
# being committed, only by somebody typing the flag.
# The realm's password policy is length(14|15) and upperCase(1) and lowerCase(1)
# and digits(1) and specialChars(1), varying by jurisdiction profile. Drawing at
# random from a mixed alphabet satisfies it with overwhelming probability but not
# certainty, and a setup that fails one run in a few hundred is worse than none.
# One character of each class is placed deliberately and the rest is entropy.
generate_passwords() {
  python3 - "${1:-1}" <<'PWPY'
import secrets, string, sys
upper, lower = string.ascii_uppercase, string.ascii_lowercase
digits, special = string.digits, "!@#$%^&*-_=+"
pool = upper + lower + digits + special
for _ in range(int(sys.argv[1])):
    chars = [secrets.choice(s) for s in (upper, lower, digits, special)]
    chars += [secrets.choice(pool) for _ in range(24)]
    secrets.SystemRandom().shuffle(chars)
    print("".join(chars))
PWPY
}

if [ "$SEED_TEST_USERS" = "1" ]; then
  step "Test operators"

  # The passwords are kept once written, like every other secret here: a
  # Keycloak that has imported its realm ignores a re-seed, so fresh ones would
  # only make ./secrets/test-users.env stop matching the accounts it describes.
  # --force draws new ones, keeping the file it replaces beside it as it keeps
  # every secret.
  [ "$FORCE" -eq 0 ] || keep_replaced "${SECRETS}/test-users.env"
  SEED_PWS="$(generate_passwords 4)"
  SEEDED="$(SEED_PWS="$SEED_PWS" python3 - "$RENDERED" "${SECRETS}/test-users.env" "$FORCE" <<'SEEDPY'
import json, os, sys

realm_path, secrets_path, force = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
fresh = iter(os.environ["SEED_PWS"].splitlines())

kept = {}
if not force and os.path.exists(secrets_path):
    for line in open(secrets_path, encoding="utf-8"):
        key, sep, value = line.strip().partition("=")
        if sep and not key.startswith("#") and value:
            kept[key] = value

TIERS = [
    ("test-admin",   "guardian-admin",   "Every tier. Shapes the overlay realm tree."),
    ("test-manager", "guardian-manager", "Runs the fleet. No overlay realm writes."),
    ("test-auditor", "guardian-auditor", "Reads everything, including the renewal record."),
    ("test-user",    "guardian-user",    "Deploys machines with a manifest handed to them."),
]

realm = json.load(open(realm_path, encoding="utf-8"))

declared = {r["name"] for r in realm.get("roles", {}).get("realm", [])}
for _, role, _desc in TIERS:
    if role not in declared:
        print("realm declares no %s -- cannot seed a user for it" % role, file=sys.stderr)
        sys.exit(1)

users, lines, drawn = [], [], False
for username, role, desc in TIERS:
    key = "%s_PASSWORD" % username.upper().replace("-", "_")
    pw = kept.get(key)
    if not pw:
        pw, drawn = next(fresh), True
    users.append({
        "username": username,
        "enabled": True,
        "emailVerified": True,
        "email": "%s@guardian.invalid" % username,
        "firstName": username.split("-")[1].capitalize(),
        "lastName": "(test)",
        # No CONFIGURE_TOTP. The realm makes it a default action for accounts
        # created after import, and leaving it on here would mean enrolling four
        # authenticators before the tiers could be compared at all. It is the one
        # control these accounts do not satisfy, which is why they are refused in
        # brokered mode and shouted about at the end of this block.
        "requiredActions": [],
        "credentials": [{"type": "password", "value": pw, "temporary": False}],
        # One role each. The composites confer the tiers below, so an account
        # granted two of these would be saying something the model does not mean
        # -- and would hide a broken hierarchy rather than expose it.
        "realmRoles": [role],
    })
    lines.append("# %s -- %s" % (role, desc))
    lines.append("%s=%s" % (key, pw))

# Appended: the template already holds guardian-accounts' service account, and
# a realm imported without it has a client that can do nothing.
realm.setdefault("users", []).extend(users)

with open(realm_path, "w", encoding="utf-8") as fh:
    json.dump(realm, fh, indent=2)
    fh.write("\n")

if drawn:
    # The one there is 0400, which its owner cannot open for writing either.
    if os.path.exists(secrets_path):
        os.unlink(secrets_path)
    fd = os.open(secrets_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o400)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("# Seeded by setup.sh --seed-test-users. Test accounts for a standalone\n")
        fh.write("# dev deployment; delete them before an assessment sees this stack.\n")
        fh.write("# Each holds ONE Keycloak realm role -- the composites supply the\n")
        fh.write("# tiers below it, which is the thing worth checking by hand.\n\n")
        fh.write("\n".join(lines) + "\n")

print("drawn" if drawn else "kept")
SEEDPY
)"

  info "seeded test-admin, test-manager, test-auditor, test-user"
  if [ "$SEEDED" = drawn ]; then
    info "passwords in ./secrets/test-users.env"
  else
    skip "passwords (kept from ./secrets/test-users.env)"
  fi
  warn "these accounts skip the realm's CONFIGURE_TOTP policy -- never accredit a deployment carrying them"
  warn "a Keycloak that has already imported its realm will ignore them; see docs/deployment.md#upgrades"
fi

# 0444 in a 0755 directory, inside the 0700 ./secrets/ -- the pattern every
# secret here follows, for the same reason. Keycloak reads it through a bind
# mount as uid 1000, which is not the host user's uid on most hosts, and the
# mount skips the 0700 parent: that stays the host-side control.
chmod 444 "$RENDERED"
chmod 755 "$REALMS"

# Whether the login banner, profile security policies, or the built-in admin-cli
# disablement moved since the realm last rendered: a Keycloak that has already
# imported its realm takes these only from the reconcile further down, and an
# administrator is told by hand when that cannot run (or under --no-start).
POLICY_KEYS="bruteForceProtected permanentLockout maxFailureWaitSeconds minimumQuickLoginWaitSeconds
  waitIncrementSeconds quickLoginCheckMilliSeconds maxDeltaTimeSeconds failureFactor
  ssoSessionIdleTimeout ssoSessionMaxLifespan clientSessionIdleTimeout clientSessionMaxLifespan
  eventsEnabled eventsExpiration adminEventsEnabled adminEventsDetailsEnabled passwordPolicy"
BANNER_MOVED=0
ADMIN_CLI_MOVED=0
POLICY_MOVED=""
if [ -r "${REALMS}/${REALM_TEMPLATE}" ]; then
  {
    IFS= read -r BANNER_MOVED
    IFS= read -r ADMIN_CLI_MOVED
    IFS= read -r POLICY_MOVED
  } < <(python3 - "${REALMS}/${REALM_TEMPLATE}" "$RENDERED" "$POLICY_KEYS" <<'MOVED'
import json, sys
old, new = (json.load(open(p, encoding="utf-8")) for p in sys.argv[1:3])
def banner(realm):
    attrs = realm.get("attributes", {})
    return realm.get("loginTheme"), [attrs.get(k, "") for k in ("guardianLoginBannerTitle", "guardianLoginBannerText")]
def admin_cli_disabled(realm):
    for c in realm.get("clients", []):
        if c.get("clientId") == "admin-cli":
            return c.get("enabled") is False and c.get("directAccessGrantsEnabled") is False
    return False
show = lambda v: v if isinstance(v, str) else json.dumps(v)
print("0" if banner(old) == banner(new) else "1")
print("1" if admin_cli_disabled(new) and not admin_cli_disabled(old) else "0")
print(", ".join("%s=%s" % (k, show(new.get(k))) for k in sys.argv[3].split() if old.get(k) != new.get(k)))
MOVED
  )
fi

if cmp -s "$RENDERED" "${REALMS}/${REALM_TEMPLATE}"; then
  rm -f "$RENDERED"
  skip "secrets/realms/${REALM_TEMPLATE} (unchanged)"
else
  mv -f "$RENDERED" "${REALMS}/${REALM_TEMPLATE}"
  info "rendered and validated secrets/realms/${REALM_TEMPLATE}"
fi

# --------------------------------------------------------------------------
# The realm credential
# --------------------------------------------------------------------------
#
# Validated with the settings, before anything changed. The file is the
# deployer's and is never rewritten -- only made readable to the API, whose uid
# is not the host user's. 0444 inside a 0700 directory, like every secret above.
step "Realm credential"

# Readable by the API's user, as every file the stack mounts is: what it holds was
# printed at the start, and is again in the summary at the end.
chmod 444 "$CREDENTIAL"
info "secrets/guardian_credential is read-only (0444), as every secret here is"

# The tunnel's token likewise: cloudflared runs as uid 65532, and compose mounts
# the host file with the host's mode.
if [ "$INGRESS" = cloudflare ]; then
  chmod 444 "$TUNNEL_TOKEN"
  info "secrets/cloudflared_token is read-only (0444), for the tunnel's uid"
fi

# --------------------------------------------------------------------------
# start
# --------------------------------------------------------------------------

# Keycloak reads its realm once, on first start, so what setup decides later
# reaches it through the admin CLI instead, as the bootstrap admin, on every run
# -- idempotently, each step saying whether it changed anything:
#
#   - app: the app's client names the current address. Only its URLs name it --
#     Keycloak's own comes from KC_HOSTNAME -- and an address that moved leaves
#     sign-in failing with "invalid redirect_uri". And it holds the profile's
#     idle timeout (client.session.idle.timeout), which overrides the realm's
#     for the console's sessions.
#   - accounts: guardian-accounts holds the secret in ./secrets/, its service
#     account exactly view-users, query-users, manage-users and view-clients,
#     and its client exactly the kc-admin-api scope: a secret --force drew is
#     set, and a role or scope somebody added by hand is taken away.
#   - banner_guardian, banner_master: both realms sign in through guardian's
#     theme, with the profile's banner.
#   - master_policy, guardian_policy: both realms hold the profile's lockout,
#     password rules, session lifetimes and events, and master guardian's TOTP
#     policy.
#   - master_mfa: every administrator created in master sets up a one-time code
#     at first sign-in (CONFIGURE_TOTP a default action), as every account in a
#     standalone guardian realm does. Keycloak's own defaults ask for none.
#   - first_admin: with --first-admin, that account exists.
#   - audit: guardian-audit exists -- made here in a realm imported before it
#     did -- with the secret in ./secrets/, its service account exactly
#     view-events, and its client exactly the kc-admin-api scope.
#   - external_role: guardian-external-auditor exists, outside the ladder.
#
# Each step runs on its own, so a failure costs that step alone: it prints
# <step>=failed, and what it said on stderr as "<step>! <line>". Only signing
# in stops the run, which then prints "signin! <line>" and fails.
#
# Secrets reach the container through the environment and kcadm through stdin,
# never a command line. kcadm cannot read the BCFKS truststore (it does not
# register BC-FIPS), which is why setup emits a PKCS12 copy holding only the CA
# certificate.
reconcile_keycloak() {
  local banner
  # BANNER, BANNER_TITLE and BANNER_TEXT, as the rendered realm has them.
  banner="$(python3 - "${REALMS}/${REALM_TEMPLATE}" "$POLICY_KEYS" <<'BANNER'
import json, shlex, sys
realm = json.load(open(sys.argv[1], encoding="utf-8"))
attributes = {k: realm.get("attributes", {}).get(k, "")
              for k in ("guardianLoginBannerTitle", "guardianLoginBannerText")}
print("BANNER=%s" % shlex.quote(json.dumps({"loginTheme": realm["loginTheme"], "attributes": attributes})))
print("BANNER_TITLE_JSON=%s" % shlex.quote(json.dumps(attributes["guardianLoginBannerTitle"], ensure_ascii=False)))
print("BANNER_TEXT_JSON=%s" % shlex.quote(json.dumps(attributes["guardianLoginBannerText"], ensure_ascii=False)))
# The profile's lockout, password rules, session lifetimes and events, for the
# master realm too -- where bootstrap-admin and the break-glass administrator
# sign in, at /auth/admin, and which Keycloak's defaults leave with none of
# them. Less the password's forced expiry: setup signs in there itself, with
# no person to choose a new one.
import re
keys = [k for k in sys.argv[2].split() if k != "passwordPolicy"]
master = {k: realm[k] for k in keys if k in realm}
policy = re.sub(r"\s*and\s+forceExpiredPasswordChange\(\d+\)|forceExpiredPasswordChange\(\d+\)\s*and\s*", "",
                realm.get("passwordPolicy", ""))
if policy:
    master["passwordPolicy"] = policy
# And the one-time code its administrators set up: guardian's TOTP policy, not
# Keycloak's default HMAC-SHA1.
master.update({k: v for k, v in realm.items() if k.startswith("otpPolicy")})
print("MASTER=%s" % shlex.quote(json.dumps(master)))
print("MASTER_CHECK=%s" % shlex.quote("\n".join(
    "%s=%s" % (k, str(v).lower() if isinstance(v, bool) else v) for k, v in master.items())))
# And guardian's own, where operators sign in: the realm is imported once, at
# the first start, so a profile changed later reached master alone. The same
# keys, with the password policy whole (its forced expiry included).
own = {k: realm[k] for k in keys if k in realm}
if realm.get("passwordPolicy"):
    own["passwordPolicy"] = realm["passwordPolicy"]
print("OWN=%s" % shlex.quote(json.dumps(own)))
print("OWN_CHECK=%s" % shlex.quote("\n".join(
    "%s=%s" % (k, str(v).lower() if isinstance(v, bool) else v) for k, v in own.items())))
# The console's client idle timeout, which the realm's import alone set.
app = next((c for c in realm["clients"] if c.get("clientId") == "guardian-app"), {})
print("APP_IDLE=%s" % shlex.quote(app.get("attributes", {}).get("client.session.idle.timeout", "")))
# The pre-defined token-claim client scope attached to dynamic guardian-sa-* clients.
sa_scope = next((s for s in realm.get("clientScopes", []) if s.get("name") == "guardian-sa-tokens"), None)
if not sa_scope:
    raise SystemExit("rendered realm is missing client scope guardian-sa-tokens")
print("SA_TOKEN_SCOPE_JSON=%s" % shlex.quote(json.dumps(sa_scope)))
cfg_keys = (
    "claim.name", "claim.value", "included.client.audience", "jsonType.label",
    "multivalued", "access.token.claim", "id.token.claim", "userinfo.token.claim",
)
mapper_rows = []
for m in sa_scope.get("protocolMappers", []):
    cfg = m.get("config", {})
    sig = ",".join([m["name"], m["protocol"], m["protocolMapper"]] + [str(cfg.get(k, "")) for k in cfg_keys])
    mapper_rows.append("%s\t%s\t%s" % (m["name"], sig, json.dumps(m)))
print("SA_TOKEN_MAPPERS=%s" % shlex.quote("\n".join(mapper_rows)))
BANNER
)" || return 1
  local BANNER BANNER_TITLE_JSON BANNER_TEXT_JSON MASTER MASTER_CHECK OWN OWN_CHECK APP_IDLE SA_TOKEN_SCOPE_JSON SA_TOKEN_MAPPERS
  eval "$banner"
  (cd "$ROOT" \
    && KC_PW="$(cat "${SECRETS}/keycloak_bootstrap_password")" \
       KC_TS="$(cat "${SECRETS}/keycloak_truststore_password")" \
       KC_ADMIN="${KC_BOOTSTRAP_ADMIN_USERNAME:-bootstrap-admin}" \
       APP_URL="$GUARDIAN_APP_URL" APP_IDLE="$APP_IDLE" \
       ACCOUNTS_SECRET="$(cat "${SECRETS}/keycloak_accounts_client_secret")" \
       AUDIT_SECRET="$(cat "${SECRETS}/keycloak_audit_client_secret")" \
       SA_SECRET="$(cat "${SECRETS}/keycloak_service_accounts_client_secret")" \
       FIRST_ADMIN="$FIRST_ADMIN" \
       FIRST_ADMIN_PW="$FIRST_ADMIN_PW" \
       BANNER="$BANNER" BANNER_TITLE_JSON="$BANNER_TITLE_JSON" BANNER_TEXT_JSON="$BANNER_TEXT_JSON" \
       MASTER="$MASTER" MASTER_CHECK="$MASTER_CHECK" OWN="$OWN" OWN_CHECK="$OWN_CHECK" \
       SA_TOKEN_SCOPE_JSON="$SA_TOKEN_SCOPE_JSON" SA_TOKEN_MAPPERS="$SA_TOKEN_MAPPERS" \
       docker compose exec -T -e KC_PW -e KC_TS -e KC_ADMIN -e APP_URL -e APP_IDLE \
         -e ACCOUNTS_SECRET -e AUDIT_SECRET -e SA_SECRET -e FIRST_ADMIN -e FIRST_ADMIN_PW \
         -e BANNER -e BANNER_TITLE_JSON -e BANNER_TEXT_JSON -e MASTER -e MASTER_CHECK \
         -e OWN -e OWN_CHECK -e SA_TOKEN_SCOPE_JSON -e SA_TOKEN_MAPPERS keycloak bash -s) <<'KCADM'
# No errexit here: each step below has its own (run), and a failure costs that
# step alone.
set -uo pipefail
shopt -s inherit_errexit
kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
trap 'rm -f /tmp/kcadm.config /tmp/kcadm.err' EXIT
# The two passwords through kcadm's own environment variables, never its
# arguments: a process's arguments are readable by every user on the host, the
# container's processes included. Nor does the truststore's go into the config.
export KC_CLI_TRUSTSTORE_PASSWORD="$KC_TS" KC_CLI_PASSWORD="$KC_PW"

# Signing in is what every step needs, so it alone stops the run, saying what
# Keycloak answered -- less kcadm's own "Logging into" line.
if ! { kc config truststore /opt/keycloak/tls/truststore.p12 \
       && kc config credentials --server https://localhost:8443/auth --realm master --user "$KC_ADMIN"; } \
     >/dev/null 2>/tmp/kcadm.err; then
  while IFS= read -r line; do
    case "$line" in "Logging into "*) ;; *) printf 'signin! %s\n' "$line" ;; esac
  done </tmp/kcadm.err
  exit 1
fi

# run STEP COMMAND...: the command in a subshell with errexit of its own, so its
# first failure ends it, and then STEP=failed and what it said on stderr. Run
# as a plain command, never as `( … ) || …`: bash ignores errexit inside
# anything whose status is tested, and the step would carry on past a failure.
run() {
  ( set -e; "${@:2}" ) 2>/tmp/kcadm.err
  [ "$?" -eq 0 ] && return 0
  echo "$1=failed"
  while IFS= read -r line; do printf '%s! %s\n' "$1" "$line"; done </tmp/kcadm.err
}

# field REALM FIELDS: the realm's fields (a comma-separated list) as one line,
# their values in the order asked, joined by commas. Every kcadm call starts a
# JVM, so step_policy and step_app read what they compare in one; the banner's
# text has commas of its own, so step_banner reads it a field at a time.
field() { kc get "realms/$1" --fields "$2" --format csv --noquotes; }

# A client's id in realm guardian, or a failure naming it.
client_id() {
  local id
  id="$(kc get clients -r guardian -q "clientId=$1" --fields id --format csv --noquotes)"
  [ -n "$id" ] || { echo "realm guardian has no $1 client: it was imported from another template" >&2; return 1; }
  echo "$id"
}

# A client's service account holding exactly these realm-management roles:
# service_roles CLIENT "ROLE..." RECORD.
service_roles() {
  local sa="service-account-$1" want="$2" have role changed=0
  have="$(kc get-roles -r guardian --uusername "$sa" --cclientid realm-management \
    --fields name --format csv --noquotes | tr '\n' ' ')"
  for role in $want; do
    case " $have " in *" $role "*) ;; *)
      kc add-roles -r guardian --uusername "$sa" --cclientid realm-management --rolename "$role"
      changed=1 ;;
    esac
  done
  for role in $have; do
    case " $want " in *" $role "*) ;; *)
      kc remove-roles -r guardian --uusername "$sa" --cclientid realm-management --rolename "$role"
      changed=1 ;;
    esac
  done
  [ "$changed" -eq 1 ] && echo "$3=set" || echo "$3=unchanged"
}

# A client's default scopes: kc-admin-api, and no other: admin_scope ID RECORD.
# Keycloak's admin API takes only a token carrying it. Plain bash: Keycloak's
# image has no awk. KC_ADMIN_SCOPE_ID is resolved once below and inherited by
# every step subshell.
KC_ADMIN_SCOPE_ID=""
SA_TOKEN_SCOPE_ID=""
admin_scope() {
  local scopes have scope="$KC_ADMIN_SCOPE_ID" sid sname changed=0 has_admin=0
  if [ -z "$scope" ]; then
    scopes="$(kc get client-scopes -r guardian --fields id,name --format csv --noquotes)"
    while IFS=, read -r sid sname; do
      [ "$sname" = kc-admin-api ] && scope="$sid"
    done <<< "$scopes"
  fi
  [ -n "$scope" ] || { echo "realm guardian has no kc-admin-api client scope, which Keycloak's admin API requires" >&2; return 1; }
  have="$(kc get "clients/$1/default-client-scopes" -r guardian --fields id,name --format csv --noquotes)"
  while IFS=, read -r sid sname; do
    [ -n "$sid" ] || continue
    if [ "$sname" = kc-admin-api ]; then
      has_admin=1
    else
      kc delete "clients/$1/default-client-scopes/${sid}" -r guardian
      changed=1
    fi
  done <<< "$have"
  if [ "$has_admin" -eq 0 ]; then
    kc update "clients/$1/default-client-scopes/${scope}" -r guardian
    changed=1
  fi
  [ "$changed" -eq 1 ] && echo "$2=set" || echo "$2=unchanged"
}

# The app's client, at the current address, with the profile's idle timeout.
step_app() {
  local id have
  id="$(client_id guardian-app)"
  # Both in one get, as field reads: the timeout, a number, after the last comma.
  have="$(kc get "clients/${id}" -r guardian --fields 'rootUrl,attributes(client.session.idle.timeout)' --format csv --noquotes)"
  if [ "${have%,*}" = "$APP_URL" ]; then
    echo "app=unchanged"
  else
    kc update "clients/${id}" -r guardian \
      -s "rootUrl=${APP_URL}" \
      -s "redirectUris=[\"${APP_URL}/api/auth/callback/*\"]" \
      -s "webOrigins=[\"${APP_URL}\"]" \
      -s "attributes.\"post.logout.redirect.uris\"=${APP_URL}/*" >/dev/null
    echo "app=updated"
  fi
  if [ "${have##*,}" = "$APP_IDLE" ]; then
    echo "app_idle=unchanged"
  else
    kc update "clients/${id}" -r guardian -s "attributes.\"client.session.idle.timeout\"=${APP_IDLE}" >/dev/null
    echo "app_idle=set"
  fi
}

# Reconciles one internal service-account client's secret, realm-management
# roles, and kc-admin-api scope: reconcile_service_client CLIENT_ID DISPLAY_NAME
# SECRET ROLES PREFIX [create].
reconcile_service_client() {
  local cid="$1" label="$2" secret="$3" roles="$4" prefix="$5" allow_create="${6:-0}" id have
  if [ "$allow_create" -eq 1 ]; then
    id="$(kc get clients -r guardian -q "clientId=${cid}" --fields id --format csv --noquotes)"
  else
    id="$(client_id "$cid")"
  fi
  if [ -z "$id" ]; then
    printf '{"clientId":"%s","name":"%s","enabled":true,"protocol":"openid-connect","publicClient":false,"secret":"%s","standardFlowEnabled":false,"implicitFlowEnabled":false,"directAccessGrantsEnabled":false,"serviceAccountsEnabled":true,"defaultClientScopes":["kc-admin-api"],"optionalClientScopes":[],"attributes":{"access.token.lifespan":"300"}}' \
      "$cid" "$label" "$secret" | kc create clients -r guardian -f - >/dev/null
    id="$(client_id "$cid")"
    echo "${prefix}_client=created"
  else
    have="$(kc get "clients/${id}/client-secret" -r guardian --fields value --format csv --noquotes)"
    if [ "$have" != "$secret" ]; then
      printf '{"secret":"%s"}' "$secret" | kc update "clients/${id}" -r guardian --merge -f - >/dev/null
      echo "${prefix}_client=secret"
    else
      echo "${prefix}_client=unchanged"
    fi
  fi
  service_roles "$cid" "$roles" "${prefix}_roles"
  admin_scope "$id" "${prefix}_scope"
}

step_accounts() {
  reconcile_service_client guardian-accounts "Guardian API (accounts)" "$ACCOUNTS_SECRET" \
    "view-users query-users manage-users view-clients" accounts 0
}

# The login theme and its system-use notice (AC-8), in a realm anybody signs in
# to: guardian's, and master's, where Keycloak's own administrators do. Merged
# into what the realm holds, because a realm update drops every custom attribute
# it is not given -- guardian's acr.loa.map among them.
step_banner() {
  local got title_ok=0 text_ok=0
  got="$(kc get "realms/$1" --fields 'loginTheme,attributes(guardianLoginBannerTitle,guardianLoginBannerText)')"
  if grep -qF "\"guardianLoginBannerTitle\" : ${BANNER_TITLE_JSON}" <<<"$got" \
     || { [ "$BANNER_TITLE_JSON" = '""' ] && ! grep -qF '"guardianLoginBannerTitle"' <<<"$got"; }; then
    title_ok=1
  fi
  if grep -qF "\"guardianLoginBannerText\" : ${BANNER_TEXT_JSON}" <<<"$got" \
     || { [ "$BANNER_TEXT_JSON" = '""' ] && ! grep -qF '"guardianLoginBannerText"' <<<"$got"; }; then
    text_ok=1
  fi
  if grep -qF '"loginTheme" : "guardian"' <<<"$got" && [ "$title_ok" -eq 1 ] && [ "$text_ok" -eq 1 ]; then
    echo "banner_$1=unchanged"
  else
    printf '%s' "$BANNER" | kc update "realms/$1" --merge -f - >/dev/null
    echo "banner_$1=set"
  fi
}

# A realm held to the profile's lockout, password rules, session lifetimes and
# events (AC-7, IA-5, AC-11/12, AU-2), set when any one differs: master, where
# the bootstrap and break-glass administrators sign in, and guardian's own, so
# a profile changed after the first start applies where operators sign in too,
# with no re-import and so no account lost. step_policy REALM CHECK JSON. The
# realm's line against CHECK's values joined alike: each is a number, a
# boolean, a fixed word or the password policy, none with a comma in it, so the
# lines agree only where every value does.
step_policy() {
  local key want keys="" line="" have
  while IFS='=' read -r key want; do
    [ -n "$key" ] || continue
    keys+=",${key}"
    line+=",${want}"
  done <<<"$2"
  have="$(field "$1" "${keys#,}")"
  if [ "$have" = "${line#,}" ]; then
    echo "$1_policy=unchanged"
  else
    printf '%s' "$3" | kc update "realms/$1" --merge -f - >/dev/null
    echo "$1_policy=set"
  fi
}

# Keycloak's own administrators, in master, set up a one-time code at first
# sign-in: CONFIGURE_TOTP a default action there, as in a standalone guardian
# realm. Default actions are given to an account when it is made, so
# bootstrap-admin, made at Keycloak's first start, and setup's sign-in as it,
# are untouched.
step_master_mfa() {
  local have
  have="$(kc get authentication/required-actions/CONFIGURE_TOTP -r master --fields enabled,defaultAction --format csv --noquotes)"
  if [ "$have" = "true,true" ]; then
    echo "master_mfa=unchanged"
  else
    kc update authentication/required-actions/CONFIGURE_TOTP -r master -s enabled=true -s defaultAction=true >/dev/null
    echo "master_mfa=set"
  fi
}

# The first admin, if not there yet. The default required action adds
# CONFIGURE_TOTP; the temporary password adds UPDATE_PASSWORD. An account made
# but left without its password or role is taken away again, so the next run
# makes it whole rather than finding it there.
step_first_admin() {
  local uid
  uid="$(kc get users -r guardian -q "username=${FIRST_ADMIN}" -q exact=true --fields id --format csv --noquotes)"
  if [ -n "$uid" ]; then
    echo "first_admin=exists"
    return 0
  fi
  uid="$(printf '{"username":"%s","enabled":true,"requiredActions":["CONFIGURE_TOTP","UPDATE_PASSWORD"]}' \
    "$FIRST_ADMIN" | kc create users -r guardian -f - -i)"
  if ! { printf '{"type":"password","value":"%s","temporary":true}' "$FIRST_ADMIN_PW" \
           | kc update "users/${uid}/reset-password" -r guardian -f - >/dev/null \
         && kc add-roles -r guardian --uid "$uid" --rolename guardian-admin; }; then
    kc delete "users/${uid}" -r guardian || true
    return 1
  fi
  echo "first_admin=created"
}

step_audit() {
  reconcile_service_client guardian-audit "Guardian API (audit records)" "$AUDIT_SECRET" \
    "view-events" audit 1
}

step_service_accounts() {
  reconcile_service_client guardian-service-accounts "Guardian API (service accounts)" "$SA_SECRET" \
    "manage-clients view-users manage-users" sa 1
}

# Out-of-ladder realm roles: each holds no role, and no role holds it -- a
# ladder role holding one would hand it to every holder of that tier. A realm
# imported before one existed lacks it; one where it was given composites, or
# put into one, is put back. Uses ROLES_LIST / COMPOSITE_REALM_ROLES cached
# once per reconcile run to avoid redundant kcadm JVM startups.
ROLES_LIST=""
ROLES_LIST_OK=0
declare -A COMPOSITE_REALM_ROLES=()
declare -A COMPOSITE_FETCHED=()

# Fetches realm roles list from cache, or live inside `run()` (failing closed
# under `set -e` if the pre-cache failed).
get_roles_list() {
  if [ "$ROLES_LIST_OK" -eq 1 ]; then
    printf '%s\n' "$ROLES_LIST"
  else
    kc get roles -r guardian --fields name,composite --format csv --noquotes
  fi
}

# Fetches composite realm roles for `$1` from cache, or live inside `run()`.
get_composite_members() {
  local rname="$1"
  if [ "${COMPOSITE_FETCHED[$rname]:-0}" -eq 1 ]; then
    printf '%s\n' "${COMPOSITE_REALM_ROLES[$rname]}"
  else
    kc get "roles/${rname}/composites/realm" -r guardian --fields name --format csv --noquotes | tr '\n' ' '
  fi
}

ensure_isolated_role() {
  local role="$1" desc="$2" tag="$3" roles held name client container holder composite members found=0 role_comp=false changed=0
  roles="$(get_roles_list)"
  while IFS=, read -r name composite; do
    if [ "$name" = "$role" ]; then
      found=1
      role_comp="$composite"
      break
    fi
  done <<< "$roles"
  if [ "$found" -eq 0 ]; then
    kc create roles -r guardian -s "name=${role}" -s composite=false \
      -s "description=${desc}" >/dev/null
    echo "${tag}=created"
    return 0
  fi
  if [ "$role_comp" = true ]; then
    held="$(kc get "roles/${role}/composites" -r guardian --fields name,clientRole,containerId --format csv --noquotes)"
    while IFS=, read -r name client container; do
      [ -n "$name" ] || continue
      if [ "$client" = true ]; then
        kc remove-roles -r guardian --rname "$role" --cid "$container" --rolename "$name"
      else
        kc remove-roles -r guardian --rname "$role" --rolename "$name"
      fi
      changed=1
    done <<< "$held"
  fi
  while IFS=, read -r holder composite; do
    [ "$composite" = true ] && [ "$holder" != "$role" ] || continue
    members="$(get_composite_members "$holder")"
    case " $members " in *" $role "*)
      kc remove-roles -r guardian --rname "$holder" --rolename "$role"
      changed=1 ;;
    esac
  done <<< "$roles"
  [ "$changed" -eq 1 ] && echo "${tag}=set" || echo "${tag}=unchanged"
}

step_external_role() {
  ensure_isolated_role guardian-external-auditor \
    'An auditor from outside the organisation: outside the ladder, it reads the audits its holder is a member of, for their period, and nothing else. Granted here or by the identity provider, never by guardian' \
    external_role
}

step_role_hierarchy() {
  local changed=0 members
  # guardian-admin holds guardian-manager and guardian-auditor
  members="$(get_composite_members guardian-admin)"
  for want in guardian-manager guardian-auditor; do
    case " $members " in *" $want "*) ;; *)
      kc add-roles -r guardian --rname guardian-admin --rolename "$want"
      changed=1 ;;
    esac
  done
  # guardian-manager holds guardian-user and NOT guardian-auditor
  members="$(get_composite_members guardian-manager)"
  case " $members " in *" guardian-auditor "*)
    kc remove-roles -r guardian --rname guardian-manager --rolename guardian-auditor
    changed=1 ;;
  esac
  case " $members " in *" guardian-user "*) ;; *)
    kc add-roles -r guardian --rname guardian-manager --rolename guardian-user
    changed=1 ;;
  esac
  # guardian-auditor is standalone (no guardian-user composite)
  members="$(get_composite_members guardian-auditor)"
  case " $members " in *" guardian-user "*)
    kc remove-roles -r guardian --rname guardian-auditor --rolename guardian-user
    changed=1 ;;
  esac
  [ "$changed" -eq 1 ] && echo "role_hierarchy=set" || echo "role_hierarchy=unchanged"
}

step_service_account_role() {
  ensure_isolated_role guardian-service-account \
    'Confidential Keycloak client_credentials service account for MCP and external automation: outside the ladder, authorised strictly by service_accounts scopes and realm boundary' \
    service_account_role
}

# Pre-defined client scope attached to every dynamic guardian-sa-* client.
# Holds the three token claim mappers and the guardian-service-account realm
# scope mapping so guardian-service-accounts never needs manage-realm.
step_sa_token_scope() {
  local sid="$SA_TOKEN_SCOPE_ID" scopes s_id s_name changed=0 meta have_mappers
  local line mid sig mname msig mjson have_sm rid rname has_sa_role=0 role_json
  if [ -z "$sid" ]; then
    scopes="$(kc get client-scopes -r guardian --fields id,name --format csv --noquotes)"
    while IFS=, read -r s_id s_name; do
      [ "$s_name" = guardian-sa-tokens ] && sid="$s_id"
    done <<< "$scopes"
  fi
  if [ -z "$sid" ]; then
    sid="$(printf '%s' "$SA_TOKEN_SCOPE_JSON" | kc create client-scopes -r guardian -f - -i)"
    role_json="$(kc get roles/guardian-service-account -r guardian)"
    printf '[%s]' "$role_json" | kc create "client-scopes/${sid}/scope-mappings/realm" -r guardian -f - >/dev/null
    echo "sa_token_scope=created"
    return 0
  fi

  meta="$(kc get "client-scopes/${sid}" -r guardian --fields 'protocol,attributes(include.in.token.scope,display.on.consent.screen)' --format csv --noquotes)"
  if [ "$meta" != "openid-connect,false,false" ]; then
    kc update "client-scopes/${sid}" -r guardian \
      -s protocol=openid-connect \
      -s 'attributes."include.in.token.scope"=false' \
      -s 'attributes."display.on.consent.screen"=false' >/dev/null
    changed=1
  fi

  local -A want_sig=() have_id=() have_sig=()
  while IFS=$'\t' read -r mname msig mjson; do
    [ -n "$mname" ] || continue
    want_sig["$mname"]="$msig"
  done <<< "$SA_TOKEN_MAPPERS"

  have_mappers="$(kc get "client-scopes/${sid}/protocol-mappers/models" -r guardian \
    --fields 'id,name,protocol,protocolMapper,config(claim.name,claim.value,included.client.audience,jsonType.label,multivalued,access.token.claim,id.token.claim,userinfo.token.claim)' \
    --format csv --noquotes)"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    mid="${line%%,*}"
    sig="${line#*,}"
    mname="${sig%%,*}"
    if [ -z "$mname" ] || [ -z "${want_sig[$mname]+x}" ] || [ -n "${have_id[$mname]+x}" ]; then
      kc delete "client-scopes/${sid}/protocol-mappers/models/${mid}" -r guardian
      changed=1
    else
      have_id["$mname"]="$mid"
      have_sig["$mname"]="$sig"
    fi
  done <<< "$have_mappers"

  while IFS=$'\t' read -r mname msig mjson; do
    [ -n "$mname" ] || continue
    if [ -z "${have_id[$mname]+x}" ]; then
      printf '%s' "$mjson" | kc create "client-scopes/${sid}/protocol-mappers/models" -r guardian -f - >/dev/null
      changed=1
    elif [ "${have_sig[$mname]}" != "$msig" ]; then
      kc delete "client-scopes/${sid}/protocol-mappers/models/${have_id[$mname]}" -r guardian
      printf '%s' "$mjson" | kc create "client-scopes/${sid}/protocol-mappers/models" -r guardian -f - >/dev/null
      changed=1
    fi
  done <<< "$SA_TOKEN_MAPPERS"

  have_sm="$(kc get "client-scopes/${sid}/scope-mappings/realm" -r guardian --fields id,name --format csv --noquotes)"
  while IFS=, read -r rid rname; do
    [ -n "$rid" ] || continue
    if [ "$rname" = guardian-service-account ]; then
      has_sa_role=1
    else
      printf '[{"id":"%s","name":"%s"}]' "$rid" "$rname" \
        | kc delete "client-scopes/${sid}/scope-mappings/realm" -r guardian -f - >/dev/null
      changed=1
    fi
  done <<< "$have_sm"
  if [ "$has_sa_role" -eq 0 ]; then
    role_json="$(kc get roles/guardian-service-account -r guardian)"
    printf '[%s]' "$role_json" | kc create "client-scopes/${sid}/scope-mappings/realm" -r guardian -f - >/dev/null
    changed=1
  fi

  [ "$changed" -eq 1 ] && echo "sa_token_scope=set" || echo "sa_token_scope=unchanged"
}

# Disable Keycloak's built-in admin-cli in realm guardian so it cannot accept
# direct-access password grants (master's admin-cli stays enabled for kcadm and
# bootstrap-admin replacement).
step_admin_cli() {
  local row id en dag
  row="$(kc get clients -r guardian -q "clientId=admin-cli" --fields id,enabled,directAccessGrantsEnabled --format csv --noquotes | head -n 1)"
  if [ -z "$row" ]; then
    echo "admin_cli=unchanged"
    return 0
  fi
  IFS=, read -r id en dag <<<"$row"
  if [ "$en" = "false" ] && [ "$dag" = "false" ]; then
    echo "admin_cli=unchanged"
    return 0
  fi
  kc update "clients/${id}" -r guardian -s enabled=false -s directAccessGrantsEnabled=false >/dev/null
  echo "admin_cli=disabled"
}

# Pre-cache kc-admin-api and guardian-sa-tokens scope IDs once for the steps below.
while IFS=, read -r _sid _sname; do
  [ "$_sname" = kc-admin-api ] && KC_ADMIN_SCOPE_ID="$_sid"
  [ "$_sname" = guardian-sa-tokens ] && SA_TOKEN_SCOPE_ID="$_sid"
done < <(kc get client-scopes -r guardian --fields id,name --format csv --noquotes 2>/dev/null || true)

run app step_app
run admin_cli step_admin_cli
run accounts step_accounts
for realm in guardian master; do
  run "banner_${realm}" step_banner "$realm"
done
run master_policy step_policy master "$MASTER_CHECK" "$MASTER"
run guardian_policy step_policy guardian "$OWN_CHECK" "$OWN"
run master_mfa step_master_mfa
if [ -n "$FIRST_ADMIN" ]; then
  run first_admin step_first_admin
fi
run audit step_audit
run service_accounts step_service_accounts

# Pre-cache realm roles and their composite members once for all three role steps;
# failures leave *_OK / COMPOSITE_FETCHED unset so each step falls back to a live
# query under set -e and fails closed rather than silently reporting unchanged.
if ROLES_LIST="$(kc get roles -r guardian --fields name,composite --format csv --noquotes 2>/dev/null)"; then
  ROLES_LIST_OK=1
  while IFS=, read -r _rname _rcomp; do
    [ -n "$_rname" ] || continue
    if [ "$_rcomp" != true ]; then
      COMPOSITE_REALM_ROLES["$_rname"]=""
      COMPOSITE_FETCHED["$_rname"]=1
      continue
    fi
    if _cmem="$(kc get "roles/${_rname}/composites/realm" -r guardian --fields name --format csv --noquotes 2>/dev/null)"; then
      COMPOSITE_REALM_ROLES["$_rname"]="$(printf '%s' "$_cmem" | tr '\n' ' ')"
      COMPOSITE_FETCHED["$_rname"]=1
    fi
  done <<< "$ROLES_LIST"
fi

run external_role step_external_role
run role_hierarchy step_role_hierarchy
run service_account_role step_service_account_role
run sa_token_scope step_sa_token_scope
KCADM
}

# What a Keycloak administrator does by hand for a step setup could not do.
APP_BY_HAND="In Keycloak's admin console, realm guardian, Clients, guardian-app: set Root URL to ${GUARDIAN_APP_URL}, Valid redirect URIs to ${GUARDIAN_APP_URL}/api/auth/callback/*, Valid post logout redirect URIs to ${GUARDIAN_APP_URL}/*, and Web origins to ${GUARDIAN_APP_URL}; and under Advanced, Client Session Idle to the realm's SSO Session Idle."
ACCOUNTS_BY_HAND="Until it is right, the console's People page answers 503, or that Keycloak refused the client. In Keycloak's admin console, realm guardian, Clients, guardian-accounts: Credentials: the client secret is the contents of ./secrets/keycloak_accounts_client_secret; Service accounts roles: realm-management view-users, query-users, manage-users and view-clients, and nothing else; Client scopes: kc-admin-api the only Default. See docs/identity.md#accounts-in-the-console."
BANNER_BY_HAND="Until a Keycloak administrator puts it there, the sign-in pages show the old one, or none. See docs/deployment.md#the-login-banner."
POLICY_BY_HAND="In Keycloak's admin console, for each realm: Realm settings: Security defenses, Brute force detection; Sessions; Events, user and admin events with details; and Authentication, Policies, Password policy -- master's without the forced expiry, since setup signs in there with nobody to choose a new password. In realm guardian also Clients, guardian-app, Advanced: Client Session Idle, the realm's SSO Session Idle. The values are secrets/realms/${REALM_TEMPLATE}'s. See docs/deployment.md#upgrades."
MFA_BY_HAND="Until it is, an administrator created in master signs in with a password alone. In Keycloak's admin console, realm master: Authentication, Required actions, Configure OTP: on, and Set as default action on; and Authentication, Policies, OTP policy: the values secrets/realms/${REALM_TEMPLATE}'s otpPolicy* hold. Any administrator made there before it has Configure OTP added under Users, Required user actions. See docs/identity.md#break-glass."
AUDIT_BY_HAND="Until it is right, the console's sign-in and Keycloak change records answer 503 and accounts show no last sign-in. In Keycloak's admin console, realm guardian: Clients, Create client, Client ID guardian-audit, Client authentication on, Service accounts roles the only flow; then Credentials: the client secret is the contents of ./secrets/keycloak_audit_client_secret; Service accounts roles: assign realm-management view-events and nothing else; Client scopes: remove every default and add kc-admin-api as Default. See docs/identity.md#keycloaks-own-records."
ROLE_BY_HAND="Until it exists no outside auditor can be admitted to an audit. In Keycloak's admin console, realm guardian, Realm roles: guardian-external-auditor, with no associated roles, and among no other role's -- not guardian-admin's, guardian-manager's, guardian-auditor's, guardian-user's or default-roles-guardian's. See docs/audit.md#the-auditor-workspace."
SA_BY_HAND="Until it is right, managing MCP service accounts answers 503. In Keycloak's admin console, realm guardian: Clients, Create client, Client ID guardian-service-accounts, Client authentication on, Service accounts roles the only flow; then Credentials: the client secret is the contents of ./secrets/keycloak_service_accounts_client_secret; Service accounts roles: assign realm-management manage-clients, view-users and manage-users and nothing else; Client scopes: remove every default and add kc-admin-api as Default. See docs/mcp.md."
SA_ROLE_BY_HAND="Until it exists no MCP service account can be created. In Keycloak's admin console, realm guardian, Realm roles: guardian-service-account, with no associated roles, and among no other role's. See docs/mcp.md."
SA_TOKEN_SCOPE_BY_HAND="Until it exists with its three mappers and guardian-service-account scope mapping, creating MCP service accounts answers 503. In Keycloak's admin console, realm guardian, Client scopes: create guardian-sa-tokens (OpenID Connect, Type None, Include in token scope off, Display on consent screen off), add protocol mappers realm-roles-to-claim (claim guardian_roles), audience-guardian-api (included client audience guardian-api), and principal-type (hardcoded guardian_principal_type=service_account), and under Scope assign the guardian-service-account realm role. See docs/mcp.md."
ROLE_HIERARCHY_BY_HAND="Until updated, guardian-manager still inherits guardian-auditor. In Keycloak's admin console, realm guardian, Realm roles: guardian-admin holds guardian-manager and guardian-auditor; guardian-manager holds guardian-user alone (remove guardian-auditor); guardian-auditor holds no associated roles (remove guardian-user). See docs/identity.md."
ADMIN_CLI_BY_HAND="Until it is disabled, realm guardian's built-in admin-cli accepts password grants. In Keycloak's admin console, realm guardian, Clients, admin-cli: turn Enabled off and Direct access grants off (leave master's admin-cli untouched). See docs/identity.md#clients."

# reconcile_keycloak's output, a line each: a step's result (app=updated), or
# what a failed step said on stderr (audit! <line>).
got() { grep -qxF -- "$1" <<<"$RECONCILED"; }
reported() { grep -qE "^$1(_[a-z]+)?=" <<<"$RECONCILED"; }
joined() { local line out=""; while IFS= read -r line; do [ -z "$line" ] || out="${out:+${out}; }${line}"; done; printf '%s' "$out"; }
said() {
  local out
  out="$(sed -n "s/^$1! //p" <<<"$RECONCILED" | joined)"
  printf '%s' "${out:-it gave no reason}"
}

# Each step's result: what changed, and for a step that failed, what it said
# and what a Keycloak administrator does instead.
report_reconciled() {
  got app=updated && info "re-pointed Keycloak's guardian-app client at https://${HOST}"
  got app_idle=set && info "held Keycloak's guardian-app client to the ${PROFILE} idle timeout"
  got app=failed && warn "could not make sure Keycloak's guardian-app client names ${GUARDIAN_APP_URL} and holds the ${PROFILE} idle timeout ($(said app)). ${APP_BY_HAND}"
  got admin_cli=disabled && info "disabled Keycloak's built-in admin-cli client in realm guardian (no password grants)"
  got admin_cli=failed && warn "could not disable Keycloak's built-in admin-cli client in realm guardian ($(said admin_cli)). ${ADMIN_CLI_BY_HAND}"
  got accounts_client=secret && info "set guardian-accounts' secret to ./secrets/keycloak_accounts_client_secret"
  got accounts_roles=set && info "set guardian-accounts' service account to view-users, query-users, manage-users and view-clients"
  got accounts_scope=set && info "set guardian-accounts' client scope to kc-admin-api, which Keycloak's admin API requires"
  got accounts=failed && warn "could not hold Keycloak's guardian-accounts client to its secret, service account roles and scope ($(said accounts)). ${ACCOUNTS_BY_HAND}"
  if got banner_guardian=set || got banner_master=set; then
    if [ "$LOGIN_BANNER" = on ]; then
      info "Keycloak's sign-in pages show the ${PROFILE} login banner, and the form waits for consent"
    else
      info "Keycloak's sign-in pages show no login banner (GUARDIAN_LOGIN_BANNER_ENABLED=false)"
    fi
  fi
  for realm in guardian master; do
    got "banner_${realm}=failed" && warn "could not put the ${PROFILE} login banner on Keycloak's ${realm} realm ($(said "banner_${realm}")). ${BANNER_BY_HAND}"
  done
  for realm in master guardian; do
    got "${realm}_policy=set" && info "held Keycloak's ${realm} realm to the ${PROFILE} lockout, password rules, session lifetimes and events"
    got "${realm}_policy=failed" && warn "could not hold Keycloak's ${realm} realm to the ${PROFILE} lockout, password rules, session lifetimes and events ($(said "${realm}_policy")). ${POLICY_BY_HAND}"
  done
  got master_mfa=set && info "made every administrator created in Keycloak's master realm set up a one-time code at first sign-in"
  got master_mfa=failed && warn "could not make Keycloak's master realm ask the administrators created in it for a one-time code ($(said master_mfa)). ${MFA_BY_HAND}"
  got audit_client=created && info "created Keycloak's guardian-audit client, which reads its sign-in and change records into guardian"
  got audit_client=secret && info "set guardian-audit's secret to ./secrets/keycloak_audit_client_secret"
  got audit_roles=set && info "set guardian-audit's service account to view-events alone"
  got audit_scope=set && info "set guardian-audit's client scope to kc-admin-api, which Keycloak's admin API requires"
  got audit=failed && warn "could not make sure Keycloak has the guardian-audit client with this run's secret ($(said audit)). ${AUDIT_BY_HAND}"
  got sa_client=created && info "created Keycloak's guardian-service-accounts client, which manages guardian-sa-* clients"
  got sa_client=secret && info "set guardian-service-accounts's secret to ./secrets/keycloak_service_accounts_client_secret"
  got sa_roles=set && info "set guardian-service-accounts's service account to manage-clients, view-users and manage-users"
  got sa_scope=set && info "set guardian-service-accounts's client scope to kc-admin-api"
  got service_accounts=failed && warn "could not make sure Keycloak has the guardian-service-accounts client ($(said service_accounts)). ${SA_BY_HAND}"
  got external_role=created && info "created Keycloak's guardian-external-auditor role, for auditors from outside the organisation"
  got external_role=set && info "put Keycloak's guardian-external-auditor role back outside the ladder: it holds no role, and no role holds it"
  got external_role=failed && warn "could not make sure Keycloak has the guardian-external-auditor role, outside the ladder ($(said external_role)). ${ROLE_BY_HAND}"
  got role_hierarchy=set && info "reconciled Keycloak role hierarchy (admin -> manager + auditor; manager -> user; auditor standalone)"
  got role_hierarchy=failed && warn "could not reconcile Keycloak role composites ($(said role_hierarchy)). ${ROLE_HIERARCHY_BY_HAND}"
  got service_account_role=created && info "created Keycloak's guardian-service-account role, for MCP/automation service accounts"
  got service_account_role=set && info "put Keycloak's guardian-service-account role back outside the ladder"
  got service_account_role=failed && warn "could not make sure Keycloak has the guardian-service-account role ($(said service_account_role)). ${SA_ROLE_BY_HAND}"
  got sa_token_scope=created && info "created Keycloak's guardian-sa-tokens client scope for dynamic guardian-sa-* service accounts"
  got sa_token_scope=set && info "reconciled Keycloak's guardian-sa-tokens client scope mappers and scope mapping"
  got sa_token_scope=failed && warn "could not make sure Keycloak has the guardian-sa-tokens client scope ($(said sa_token_scope)). ${SA_TOKEN_SCOPE_BY_HAND}"
  # Written only when this run made the account; a file an earlier one wrote is
  # kept beside it, as --force keeps what it replaces.
  if got first_admin=created; then
    keep_replaced "${SECRETS}/first-admin.env"
    (umask 377 && printf '# The first guardian admin, created by setup.sh --first-admin. A temporary\n# password: Keycloak asks for a one-time code setup and a new password at\n# first sign-in. Delete this file once that is done.\nFIRST_ADMIN_USERNAME=%s\nFIRST_ADMIN_PASSWORD=%s\n' \
      "$FIRST_ADMIN" "$FIRST_ADMIN_PW" > "${SECRETS}/first-admin.env")
    info "created ${FIRST_ADMIN}, a guardian admin; its temporary password is in ./secrets/first-admin.env"
  fi
  got first_admin=exists && skip "${FIRST_ADMIN} (exists)"
  got first_admin=failed && die "could not create ${FIRST_ADMIN} ($(said first_admin)); run setup again once that is put right."
  return 0
}

# Behind a Cloudflare tunnel, every node's telemetry is OTLP/gRPC through
# Cloudflare's edge, which answers gRPC with a 403 of its own unless the zone
# has gRPC turned on (Network > gRPC in the dashboard): a setting nothing here
# can see or change, and with it off no node's telemetry arrives. So it is
# asked, as a node asks but with no credential, and only a gRPC refusal from
# the collector (any grpc-status) that came through Cloudflare (a cf-ray) says
# the way is open. Over HTTP/2 or not at all: Cloudflare passes a gRPC request
# over HTTP/1.1 through whether the zone's gRPC is on or off. The status and
# version are curl's own (-w), never a proxy's CONNECT reply, and the headers
# read are the final answer's. A tunnel still connecting is answered with a
# 502, 503, 504 or 530, or not at all, and is asked again for about a minute.
# It warns and never stops the run, and a host with no curl, or a curl without
# HTTP/2, is told the check was not made.
check_tunnel_grpc() {
  local host="$1" url out last code ver head err tries=0 deadline=$((SECONDS + 60))
  local docs="See docs/deployment.md#through-a-cloudflare-tunnel."
  url="https://${host}/opentelemetry.proto.collector.metrics.v1.MetricsService/Export"
  local curl_ver=""
  if command -v curl >/dev/null 2>&1; then
    curl_ver="$(curl -V 2>/dev/null || true)"
  fi
  if ! grep -qw HTTP2 <<<"$curl_ver"; then
    warn "could not check that Cloudflare passes OTLP/gRPC to this guardian: there is no curl with HTTP/2 here. Make sure the zone has gRPC on (Network > gRPC). ${docs}"
    return 0
  fi
  while :; do
    out="$(curl -sS --http2 --connect-timeout 5 --max-time 15 -o /dev/null -D - \
      -w '\n@@ %{http_code} %{http_version}\n' -X POST \
      -H 'content-type: application/grpc' -H 'te: trailers' --data-binary '' "$url" 2>&1 || true)"
    out="$(printf '%s\n' "$out" | tr -d '\r')"
    last="$(printf '%s\n' "$out" | sed -n 's/^@@ //p' | tail -n 1)"
    code="${last%% *}"
    ver="${last#* }"
    code="${code:-000}"
    case "$code" in
      000|502|503|504|530)
        tries=$((tries + 1))
        if [ "$tries" -ge 12 ] || [ "$SECONDS" -ge "$deadline" ]; then break; fi
        [ "$tries" -gt 1 ] || info "waiting for the Cloudflare tunnel to connect"
        sleep 5 ;;
      *) break ;;
    esac
  done
  head="$(printf '%s\n' "$out" | awk '/^HTTP\// { h = "" } { h = h $0 "\n" } END { printf "%s", h }')"
  err="$(printf '%s\n' "$out" | sed -n 's/^curl: ([0-9]*) //p' | tail -n 1)"
  if [ "$code" = 000 ]; then
    warn "could not check that Cloudflare passes OTLP/gRPC to this guardian: https://${host} did not answer (${err:-no reason given}). ${docs}"
  elif [ "$ver" != 2 ]; then
    warn "could not check that Cloudflare passes OTLP/gRPC to this guardian: https://${host} answered over HTTP/${ver}, and only HTTP/2 shows it. ${docs}"
  elif [ "$code" = 200 ] && grep -qi '^grpc-status:' <<<"$head"; then
    if grep -qi '^cf-ray:' <<<"$head"; then
      info "Cloudflare passes OTLP/gRPC through the tunnel to the collector"
    else
      warn "could not check that Cloudflare passes OTLP/gRPC to this guardian: ${host} reached the collector without going through Cloudflare, so it resolves to this host here. ${docs}"
    fi
  elif [ "$code" = 403 ] && grep -qi '^server: *cloudflare' <<<"$head"; then
    warn "Cloudflare refuses OTLP/gRPC for ${host} with a 403 of its own, so no node's telemetry reaches this guardian. Most likely the zone's gRPC is off: turn it on (Network > gRPC) and run setup again. A WAF or Access rule that refuses it does the same. ${docs}"
  elif [ "$code" = 530 ]; then
    warn "Cloudflare could not reach this guardian through the tunnel (530): see docker compose logs cloudflared. ${docs}"
  else
    warn "could not confirm that Cloudflare passes OTLP/gRPC to this guardian: https://${host} answered ${code}, not the collector's gRPC refusal. ${docs}"
  fi
  return 0
}

APP_URL_MOVED=0
if [ -n "$PRIOR_APP_URL" ] && [ "$PRIOR_APP_URL" != "$GUARDIAN_APP_URL" ]; then
  APP_URL_MOVED=1
fi

if [ "$START" -eq 1 ]; then
  step "Starting the stack"
  if [ "$SKIP_BUILD" -eq 1 ]; then
    up=(--no-build --pull never)
    info "starting every service from the loaded images"
  elif [ "$BUILD_IMAGES" -eq 0 ]; then
    up=(--no-build)
    info "starting every service from the pulled images (${IMAGE_NAMESPACE}/*:${IMAGE_TAG})"
  else
    up=(--build)
    info "building the images and starting every service -- the first run takes several minutes"
  fi
  (cd "$ROOT" && docker compose up -d "${up[@]}" --remove-orphans --wait --wait-timeout 900) \
    || die "the stack did not come up healthy. See: docker compose ps; docker compose logs <service>"
  info "every service is up"

  # Going back to direct does not stop the tunnel on its own: compose leaves a
  # container whose profile is no longer active running, --remove-orphans and
  # all. Named, the service is removed with its profile off.
  if [ "$INGRESS" = direct ]; then
    removed="$(cd "$ROOT" && docker compose rm -sf cloudflared 2>&1 || true)"
    case "$removed" in *Removed*) info "stopped the Cloudflare tunnel: GUARDIAN_INGRESS is direct" ;; esac
  fi

  # A certificate this run reissued or installed over one a running service
  # holds is in its volume now, and compose recreates nothing whose
  # configuration did not change: so the service is told. caddy and Keycloak
  # restart; Postgres re-reads its TLS files on SIGHUP, connections and all.
  if [ "${#TLS_RELOAD[@]}" -gt 0 ]; then
    for svc in $(printf '%s\n' "${TLS_RELOAD[@]}" | sort -u); do
      case "$svc" in
        postgres) (cd "$ROOT" && docker compose kill -s HUP postgres >/dev/null) ;;
        # Healthy again before anything below talks to it.
        *) (cd "$ROOT" && docker compose restart "$svc" >/dev/null && docker compose up -d --no-build --wait "$svc" >/dev/null) ;;
      esac
      info "${svc} loaded its new certificate"
    done
  fi

  # Once caddy holds the certificate the tunnel will meet.
  if [ "$INGRESS" = cloudflare ]; then
    check_tunnel_grpc "$HOST"
  fi

  # Drawn here, and written down only if the account is created by this run.
  FIRST_ADMIN_PW=""
  if [ -n "$FIRST_ADMIN" ]; then
    FIRST_ADMIN_PW="$(generate_passwords 1)"
  fi

  # Checked against Keycloak itself rather than the last secrets/.env, which a
  # run that failed after writing it would have already moved on.
  if RECONCILED="$(reconcile_keycloak 2>&1)"; then
    report_reconciled
  else
    # The run stopped -- signing in failed, almost always -- so what got through
    # is reported, and each thing this run needed of Keycloak that did not is
    # left to a Keycloak administrator. Quiet when nothing needed it: with the
    # bootstrap admin disabled, as it should be, that is every ordinary run.
    report_reconciled
    WHY="$(sed -n 's/^signin! //p' <<<"$RECONCILED" | joined)"
    if [ -n "$WHY" ]; then
      NOT_SIGNED_IN="setup could not sign in to Keycloak as ${KC_BOOTSTRAP_ADMIN_USERNAME} (${WHY}) -- usually because that account has been disabled, as it should be"
    else
      WHY="$({ grep -vE '^[a-z_]+(=|! )' <<<"$RECONCILED" || true; } | joined)"
      NOT_SIGNED_IN="setup could not run Keycloak's admin CLI in its container (${WHY:-no answer})"
    fi
    [ "$APP_URL_MOVED" -eq 0 ] || reported app \
      || warn "Keycloak's guardian-app client still names ${PRIOR_APP_URL}: ${NOT_SIGNED_IN}. ${APP_BY_HAND}"
    [ "$ACCOUNTS_SECRET_NEW" -eq 0 ] || reported accounts \
      || warn "Keycloak's guardian-accounts client does not have the secret this run drew: ${NOT_SIGNED_IN}. ${ACCOUNTS_BY_HAND}"
    [ "$BANNER_MOVED" -eq 0 ] || { reported banner_guardian && reported banner_master; } \
      || warn "the login banner changed, and Keycloak's sign-in pages do not show it: ${NOT_SIGNED_IN}. ${BANNER_BY_HAND}"
    [ -z "$POLICY_MOVED" ] || { reported master_policy && reported guardian_policy; } \
      || warn "the ${PROFILE} profile changed ${POLICY_MOVED}, and Keycloak's master and guardian realms keep what they had: ${NOT_SIGNED_IN}. ${POLICY_BY_HAND}"
    [ "$ADMIN_CLI_MOVED" -eq 0 ] || reported admin_cli \
      || warn "Keycloak's built-in admin-cli client in realm guardian may still be enabled: ${NOT_SIGNED_IN}. ${ADMIN_CLI_BY_HAND}"
    # Neither can be seen without signing in, so both are named on a run that
    # drew guardian-audit's secret: the first, --force, or the first run on a
    # deployment older than guardian-audit.
    if [ "$AUDIT_SECRET_NEW" -eq 1 ]; then
      reported audit \
        || warn "Keycloak may have no guardian-audit client with this run's secret: ${NOT_SIGNED_IN}. ${AUDIT_BY_HAND}"
      reported external_role \
        || warn "Keycloak may have no guardian-external-auditor role, outside the ladder, as a realm imported before the role existed has none: ${NOT_SIGNED_IN}. ${ROLE_BY_HAND}"
    fi
    if [ "$SA_SECRET_NEW" -eq 1 ]; then
      { reported sa || reported service_accounts; } \
        || warn "Keycloak may have no guardian-service-accounts client with this run's secret: ${NOT_SIGNED_IN}. ${SA_BY_HAND}"
      reported service_account_role \
        || warn "Keycloak may have no guardian-service-account role, outside the ladder: ${NOT_SIGNED_IN}. ${SA_ROLE_BY_HAND}"
      reported sa_token_scope \
        || warn "Keycloak may have no guardian-sa-tokens client scope for MCP service accounts: ${NOT_SIGNED_IN}. ${SA_TOKEN_SCOPE_BY_HAND}"
      reported role_hierarchy \
        || warn "Keycloak's role composites may still use the old linear hierarchy: ${NOT_SIGNED_IN}. ${ROLE_HIERARCHY_BY_HAND}"
    fi
    [ -z "$FIRST_ADMIN" ] || reported first_admin \
      || die "could not create ${FIRST_ADMIN}: ${NOT_SIGNED_IN}, in which case there is an admin already and they can create ${FIRST_ADMIN} on the console's People page."
  fi
else
  [ "$APP_URL_MOVED" -eq 0 ] || warn "the app moved from ${PRIOR_APP_URL} to ${GUARDIAN_APP_URL}. Keycloak's client still names the old address; run setup again without --no-start and it is re-pointed once the stack is up."
  [ "$BANNER_MOVED" -eq 0 ] || warn "the login banner changed. A Keycloak that has imported its realm keeps showing the old one, or none; run setup again without --no-start and it is put on its sign-in pages once the stack is up."
  [ -z "$POLICY_MOVED" ] || warn "the ${PROFILE} profile changed ${POLICY_MOVED}. A Keycloak that has imported its realm keeps what it had, in master and guardian; run setup again without --no-start and both are held to it once the stack is up."
  [ "$ADMIN_CLI_MOVED" -eq 0 ] || warn "realm guardian now disables Keycloak's built-in admin-cli client. A Keycloak that has imported its realm keeps it enabled; run setup again without --no-start to disable it, or do it by hand: ${ADMIN_CLI_BY_HAND}"
fi

# --------------------------------------------------------------------------
# summary
# --------------------------------------------------------------------------
if [ "$SEED_TEST_USERS" = "1" ]; then
  OPERATORS="test-admin / test-manager / test-auditor / test-user -- passwords in ./secrets/test-users.env${N}${Y} NOT FOR AN ACCREDITED DEPLOYMENT${N}"
elif [ -n "$FIRST_ADMIN" ]; then
  OPERATORS="${FIRST_ADMIN}, the first admin -- see step 2"
else
  OPERATORS="made by an admin on the console's People page"
fi
cat <<EOF

${B}$([ "$START" -eq 1 ] && echo "Guardian is running." || echo "Setup complete.")${N}

  address     https://${HOST}
  profile     ${PROFILE} (${MODE}), $([ "$LOGIN_BANNER" = on ] && echo "its login banner before every sign-in" || echo "no login banner")
  credential  ${GUARDIAN_NAME} (${GUARDIAN_DELEGATION})
  certificate ${TLS_MODE}
  conflux     $([ "$CONFLUX_CHANNEL" = local ] && echo "local, the one given; never replaced" || echo "${CONFLUX_CHANNEL}, $([ "${CONF[GUARDIAN_CONFLUX_UPDATES]:-on}" = on ] && echo "kept current hourly" || echo "the image's; updates off")"), pinned to ${GUARDIAN_PIN}
  telemetry   ${OTLP_ENDPOINT}, flows on unless turned off per node
  console     Discover$([ "${CONF[GUARDIAN_PROTECT]:-on}" = on ] && echo ", Protect")$([ "${CONF[GUARDIAN_DATA]:-on}" = on ] && echo ", Data"), Manage$([ "${CONF[GUARDIAN_AUDIT]:-on}" = on ] && echo ", Audit")
  secrets     ./secrets/ -- the settings (secrets/.env), the credential, every
              generated secret and the PKI. Back it up, apart from the database.
  operators   ${OPERATORS}

${B}Next${N}
$([ "$START" -eq 1 ] || printf '\n  0. Start it:  docker compose up -d %s --wait\n' "$(if [ "$SKIP_BUILD" -eq 1 ]; then echo '--no-build --pull never'; elif [ "$BUILD_IMAGES" -eq 1 ]; then echo '--build'; else echo '--no-build'; fi)")
  1. Open https://${HOST} -- the app. Keycloak is at /auth on the same address.
$([ "$TLS_MODE" = internal ] && [ "$INGRESS" != cloudflare ] && printf '\n     The certificate is from this stack'"'"'s own CA. Install\n     secrets/tls/ca-public/ca.crt as trusted on operators'"'"' machines and on every\n     node, or browsers warn and nodes refuse to renew.\n')
  2. Sign in to the app as the first guardian admin$([ -n "$FIRST_ADMIN" ] && printf ', %s, with the\n     temporary password in ./secrets/first-admin.env' "$FIRST_ADMIN" || printf ' -- ./setup.sh\n     --first-admin <name> makes one, with a temporary password in\n     ./secrets/first-admin.env'). Passwords are not
     printed here, because terminal scrollback, session recordings and CI logs
     all keep them. Everyone after it is made on the console's People page.

${Y}  3. Rotate immediately.${N} The bootstrap admin
     ('${KC_BOOTSTRAP_ADMIN_USERNAME}', ./secrets/keycloak_bootstrap_password)
     is a setup artefact, not the break-glass account. Create the documented
     break-glass admin in Keycloak's master realm at https://${HOST}/auth/admin,
     verify you can sign in as it, then disable the bootstrap account. See
     docs/identity.md.

  To change a setting later, edit secrets/.env and run ./setup.sh again.

${D}  This deployment assumes the host provides FIPS mode, encrypted volumes, time
  sync, and log shipping. Those are prerequisites, not defaults -- confirm them
  against docs/deployment.md before treating this as accredited.${N}

EOF
