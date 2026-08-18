#!/usr/bin/env bash
#
# Guardian control plane -- first-run setup.
#
# Generates secrets, the internal PKI, the BCFKS keystores Keycloak requires
# under strict FIPS, and renders the realm for the chosen jurisdiction profile.
# With --credential it also unpacks a guardian credential, which is what joins
# this deployment to VeilNet: the leaf node's config and its credential.
#
# Idempotent: existing secrets and certificates are left alone unless --force is
# given. Re-running after a profile change re-renders only the realm.
#
#   ./setup.sh --profile us-dod --mode standalone
#   ./setup.sh --profile au-ism --mode brokered
#   ./setup.sh --profile us-dod --mode standalone --credential ./guardian-credential.b64
#
# See docs/deployment.md.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SECRETS="${ROOT}/secrets"
TLS="${SECRETS}/tls"
RUNTIME="${ROOT}/runtime"

PROFILE=""
MODE=""
FORCE=0
SKIP_BUILD=0
CREDENTIAL=""
NODE_URL=""
TRAVELLER_URL=""

# Certificate lifetime. Deliberately short-ish: an internal CA that outlives the
# system it protects is a liability, and rotation should be exercised.
CERT_DAYS=825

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
Usage: ./setup.sh --profile <name> --mode <brokered|standalone> [options]

Required:
  --profile <name>     Jurisdiction profile from profiles/ (us-dod | au-ism | uk-mod)
  --mode <mode>        Identity mode:
                         standalone -- Keycloak holds the user store
                         brokered   -- Keycloak federates to an agency IdP

Options:
  --credential <path>      Guardian credential, as issued by the traveller when a node
                       is enrolled. Unpacks the leaf node's config and its
                       credential and turns on the `guardian` compose profile.
                       Re-run with a new credential to re-enrol this node.
                       Accepts the base64 artifact or its decoded JSON.
  --node-url <url>     How a CONFLUX reaches this deployment's own leaf node --
                       the address this Guardian publishes, written into .env as
                       VEILNET_NODE_PUBLIC_URL. It cannot be derived: `nats` is
                       a compose service name that resolves inside the stack and
                       nowhere else, and only the deployer knows which of this
                       host's addresses its clients use. Without it, conflux
                       credentials offer the traveller path only.
                         e.g. --node-url nats://guardian.example.gov:14222
  --traveller-url <url>  How a CONFLUX reaches the traveller. Read out of the
                       credential when not given, which is almost always right;
                       set it where the traveller's client endpoint is not the
                       one its credential names.
  --force              Regenerate secrets and PKI even if they already exist.
                       DESTRUCTIVE: invalidates existing sessions and any data
                       encrypted with the current keys.
  --skip-build         Do not build the Keycloak image. Requires that
                       guardian/keycloak already exists locally, because the
                       BCFKS keystores are generated using its BC-FIPS jars.
  -h, --help           This message.
EOF
}

# --------------------------------------------------------------------------
# argument parsing
# --------------------------------------------------------------------------
while [ $# -gt 0 ]; do
  case "$1" in
    --profile)    PROFILE="${2:-}"; shift 2 ;;
    --mode)       MODE="${2:-}"; shift 2 ;;
    --credential)     CREDENTIAL="${2:-}"; shift 2 ;;
    --node-url)       NODE_URL="${2:-}"; shift 2 ;;
    --traveller-url)  TRAVELLER_URL="${2:-}"; shift 2 ;;
    --force)      FORCE=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    -h|--help)    usage; exit 0 ;;
    *)            usage >&2; die "unknown argument: $1" ;;
  esac
done

[ -n "$PROFILE" ] || { usage >&2; die "--profile is required"; }
[ -n "$MODE" ]    || { usage >&2; die "--mode is required"; }

PROFILE_FILE="${ROOT}/profiles/${PROFILE}.env"
[ -r "$PROFILE_FILE" ] || die "no such profile: ${PROFILE_FILE}"

[ -z "$CREDENTIAL" ] || [ -r "$CREDENTIAL" ] || die "no such credential: ${CREDENTIAL}"

case "$MODE" in
  brokered)   REALM_TEMPLATE="brokered.json" ;;
  standalone) REALM_TEMPLATE="standalone.json" ;;
  *) die "--mode must be 'brokered' or 'standalone', got '${MODE}'" ;;
esac

# --------------------------------------------------------------------------
# preflight
# --------------------------------------------------------------------------
step "Preflight"

for cmd in docker openssl python3; do
  command -v "$cmd" >/dev/null 2>&1 || die "required command not found: ${cmd}"
done
docker compose version >/dev/null 2>&1 || die "docker compose plugin not available"
docker info >/dev/null 2>&1 || die "cannot talk to the docker daemon"
info "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?'), compose $(docker compose version --short 2>/dev/null || echo '?')"
info "openssl $(openssl version | awk '{print $2}')"

umask 077
mkdir -p "$SECRETS" "$TLS" "$RUNTIME/realms"
chmod 700 "$SECRETS"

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
  local name="$1" path="${SECRETS}/$1"
  if [ -s "$path" ] && [ "$FORCE" -eq 0 ]; then
    skip "${name} (exists)"
    return 0
  fi
  openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$path"
  chmod 444 "$path"
  info "generated ${name}"
}

for s in \
  postgres_superuser_password \
  keycloak_db_password \
  guardian_db_password \
  keycloak_bootstrap_password \
  keycloak_keystore_password \
  keycloak_truststore_password \
  keycloak_app_client_secret \
  session_secret \
  guardian_seal_key
do
  gen_secret "$s"
done

# The API receives a complete DSN rather than assembling one from parts, so the
# connection parameters that enforce TLS cannot be dropped by a missing variable.
GUARDIAN_DB_PASSWORD="$(cat "${SECRETS}/guardian_db_password")"
DSN="postgresql://guardian:${GUARDIAN_DB_PASSWORD}@postgres:5432/guardian?sslmode=verify-full&sslrootcert=/srv/app/tls/ca.crt"
if [ ! -s "${SECRETS}/guardian_database_url" ] || [ "$FORCE" -eq 1 ]; then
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
else
  # P-384 rather than RSA: smaller, faster, and unambiguously in the
  # FIPS-approved set. pathlen:0 stops this CA from minting sub-CAs.
  openssl ecparam -name secp384r1 -genkey -noout -out "${TLS}/ca/ca.key"
  chmod 400 "${TLS}/ca/ca.key"
  openssl req -x509 -new -key "${TLS}/ca/ca.key" \
    -sha384 -days "$CERT_DAYS" \
    -subj "/O=Guardian Control Plane/OU=Internal PKI/CN=Guardian Internal CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -out "${TLS}/ca/ca.crt"
  chmod 444 "${TLS}/ca/ca.crt"
  info "generated internal CA (P-384, ${CERT_DAYS}d)"
fi

# issue_cert <dir> <basename> <CN> <SAN list>
issue_cert() {
  local dir="$1" base="$2" cn="$3" san="$4"
  if [ -s "${dir}/${base}.crt" ] && [ "$FORCE" -eq 0 ]; then
    skip "${base} certificate (exists)"
    return 0
  fi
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

# SANs cover the compose service name (how peers inside the stack resolve it)
# and localhost (how an operator reaches it through a published port).
issue_cert "${TLS}/postgres" "server"   "postgres" "DNS:postgres,DNS:localhost,IP:127.0.0.1"
issue_cert "${TLS}/keycloak" "keycloak" "keycloak" "DNS:keycloak,DNS:localhost,IP:127.0.0.1"

# --------------------------------------------------------------------------
# stage TLS material into volumes with correct in-container ownership
# --------------------------------------------------------------------------
step "Staging TLS into volumes"

# PostgreSQL refuses to start unless the server key is mode 0600 and owned by
# the database uid. A host bind-mount carries the host's ownership, which will
# not match, so the material is copied into named volumes by a throwaway
# container that can chown. This is why the compose file mounts volumes rather
# than ./secrets/tls directly.
stage_volume() {
  local vol="$1" src="$2" uid="$3" gid="$4"
  docker volume create "$vol" >/dev/null
  docker run --rm \
    -v "${vol}:/dst" \
    -v "${src}:/src:ro" \
    --entrypoint /bin/sh \
    docker.io/library/alpine:3.22 -c "
      set -e
      rm -rf /dst/* 2>/dev/null || true
      cp -a /src/. /dst/
      chown -R ${uid}:${gid} /dst
      # Directory modes are set explicitly. cp -a preserves the source mode, and
      # the source lives under ./secrets which setup.sh creates with umask 077 --
      # so without this the volume root stays 0700 and the owning uid is the only
      # one that can traverse it, regardless of how readable the files inside are.
      chmod 0755 /dst
      find /dst -type d -exec chmod 0755 {} +
      find /dst -name '*.key' -exec chmod 600 {} +
      find /dst -name '*.crt' -exec chmod 644 {} +
      find /dst -name '*.p12' -exec chmod 640 {} + 2>/dev/null || true
      find /dst -name '*.bcfks' -exec chmod 640 {} + 2>/dev/null || true
    " >/dev/null
  info "staged ${vol}"
}

# Each service's TLS directory needs the CA alongside its own key pair:
# postgres for ssl_ca_file, keycloak for the JDBC verify-full connection.
cp -f "${TLS}/ca/ca.crt" "${TLS}/postgres/ca.crt"
cp -f "${TLS}/ca/ca.crt" "${TLS}/keycloak/ca.crt"

# The trust bundle handed to the application containers holds the CA
# CERTIFICATE ONLY. ${TLS}/ca also contains ca.key -- the private key that signs
# every certificate in this deployment -- and staging that whole directory would
# mount the signing key into two internet-facing services that have no use for
# it. A separate directory makes that impossible to do by accident.
mkdir -p "${TLS}/ca-public"
cp -f "${TLS}/ca/ca.crt" "${TLS}/ca-public/ca.crt"
chmod 444 "${TLS}/ca-public/ca.crt"

# uid 999 is postgres in the official image; 1000 is keycloak in the Keycloak
# image. These are properties of the upstream images, not choices made here.
stage_volume guardian_pgtls "${TLS}/postgres" 999 999

# The trust bundle is staged root-owned and world-readable rather than chowned
# to an application uid. A CA certificate is public by definition, and the
# application uid is not fixed: it is 10001 in the FIPS base image but 1000 in
# the stock node image used for development builds. Ownership that matched one
# would break the other.
stage_volume guardian_catls "${TLS}/ca-public" 0 0

# --------------------------------------------------------------------------
# Keycloak image (needed before keystore generation)
# --------------------------------------------------------------------------
step "Keycloak image"

KC_IMAGE="guardian/keycloak:26.7.1"
if [ "$SKIP_BUILD" -eq 1 ]; then
  docker image inspect "$KC_IMAGE" >/dev/null 2>&1 \
    || die "--skip-build given but ${KC_IMAGE} is not present locally"
  skip "build (--skip-build)"
else
  info "building ${KC_IMAGE} (fetches and verifies BC-FIPS jars)"
  docker compose build keycloak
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

if [ -s "${TLS}/keycloak/keycloak.bcfks" ] && [ "$FORCE" -eq 0 ]; then
  skip "keystores (exist)"
else
  # Intermediate PKCS12 -- keytool cannot import a bare PEM key pair directly.
  openssl pkcs12 -export \
    -inkey "${TLS}/keycloak/keycloak.key" \
    -in "${TLS}/keycloak/keycloak.crt" \
    -certfile "${TLS}/ca/ca.crt" \
    -name keycloak \
    -passout "pass:${KS_PASS}" \
    -out "${TLS}/keycloak/keycloak.p12"

  docker run --rm \
    -v "${TLS}/keycloak:/work" \
    -v "${TLS}/ca:/ca:ro" \
    -e KS_PASS="$KS_PASS" \
    -e TS_PASS="$TS_PASS" \
    --entrypoint /bin/bash \
    "$KC_IMAGE" -c '
      set -euo pipefail
      BCJAR=$(ls /opt/keycloak/providers/bc-fips-*.jar | head -1)
      BCPROV=org.bouncycastle.jcajce.provider.BouncyCastleFipsProvider

      rm -f /work/keycloak.bcfks /work/truststore.bcfks

      keytool -importkeystore \
        -srckeystore /work/keycloak.p12 -srcstoretype PKCS12 \
        -srcstorepass "$KS_PASS" \
        -destkeystore /work/keycloak.bcfks -deststoretype BCFKS \
        -deststorepass "$KS_PASS" \
        -providername BCFIPS \
        -providerclass "$BCPROV" \
        -providerpath "$BCJAR" \
        -noprompt

      keytool -importcert \
        -alias guardian-ca -file /ca/ca.crt \
        -keystore /work/truststore.bcfks -storetype BCFKS \
        -storepass "$TS_PASS" \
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
        -alias guardian-ca -file /ca/ca.crt \
        -keystore /work/truststore.p12 -storetype PKCS12 \
        -storepass "$TS_PASS" \
        -noprompt
    ' >/dev/null
  rm -f "${TLS}/keycloak/keycloak.p12"
  chmod 400 "${TLS}/keycloak/keycloak.bcfks" "${TLS}/keycloak/truststore.bcfks" "${TLS}/keycloak/truststore.p12"
  info "generated keycloak.bcfks and truststore.bcfks"
fi

# Staged after generation so the keystores are included.
stage_volume guardian_kctls "${TLS}/keycloak" 1000 0

# --------------------------------------------------------------------------
# render realm
# --------------------------------------------------------------------------
step "Realm (${MODE}, profile ${PROFILE})"

set -a
# shellcheck disable=SC1090
. "$PROFILE_FILE"
[ -r "${ROOT}/.env" ] && . "${ROOT}/.env"
set +a

: "${GUARDIAN_PUBLIC_URL:=https://localhost:3002}"
: "${KEYCLOAK_PUBLIC_URL:=https://localhost:8443}"
export GUARDIAN_PUBLIC_URL KEYCLOAK_PUBLIC_URL
export KC_APP_CLIENT_SECRET="$(cat "${SECRETS}/keycloak_app_client_secret")"

if [ "$MODE" = "brokered" ]; then
  missing=()
  for v in AGENCY_IDP_DISPLAY_NAME AGENCY_IDP_CLIENT_ID AGENCY_IDP_CLIENT_SECRET \
           AGENCY_IDP_AUTH_URL AGENCY_IDP_TOKEN_URL AGENCY_IDP_JWKS_URL \
           AGENCY_IDP_ISSUER AGENCY_GROUP_ADMIN AGENCY_GROUP_USER AGENCY_GROUP_AUDITOR; do
    [ -n "${!v:-}" ] || missing+=("$v")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    printf '%s\n' "brokered mode needs these set in .env (from your agency IdP):" >&2
    printf '  - %s\n' "${missing[@]}" >&2
    die "incomplete brokered configuration"
  fi
fi

# Substitution is done in Python rather than envsubst so that an unresolved
# placeholder is a hard error. A realm silently imported with a literal
# "${KC_SSO_IDLE_TIMEOUT}" in it would be a compliance defect that no test
# catches until an assessor reads the config.
python3 - "$ROOT/keycloak/realms/${REALM_TEMPLATE}" "$RUNTIME/realms/${REALM_TEMPLATE}" <<'PY'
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
    return val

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

for field in ("realm", "clients", "roles"):
    if field not in parsed:
        print("rendered realm is missing required field: %s" % field, file=sys.stderr)
        sys.exit(1)

with open(dst, "w", encoding="utf-8") as fh:
    json.dump(parsed, fh, indent=2)
    fh.write("\n")
PY

chmod 600 "$RUNTIME/realms/${REALM_TEMPLATE}"
info "rendered and validated runtime/realms/${REALM_TEMPLATE}"

# --------------------------------------------------------------------------
# VeilNet: guardian credential and leaf node
# --------------------------------------------------------------------------
#
# The guardian credential is issued by the traveller when this node is enrolled, and
# it is the only artifact that carries the node's identity. It is unpacked here
# rather than uploaded to a running API for one reason: the material in it is
# what a leaf node authenticates with, and a deployment step that writes it to
# disk once is a smaller surface than a route that accepts it over HTTP for the
# lifetime of the deployment.
#
# **There is no second copy of a credential.** The traveller mints a fresh secret
# into a fresh credential every time one is issued, so losing this file costs a
# re-enrolment -- a new credential id, a new token, and a revocation of the old
# one -- rather than a re-download.
step "VeilNet"

VEILNET_ENABLED=0

# Always present, even when this deployment does not join VeilNet: compose
# refuses to start when a declared secret's file is missing, and the API reads
# an empty one as "not enrolled".
if [ ! -e "${SECRETS}/guardian_credential" ]; then
  : > "${SECRETS}/guardian_credential"
  chmod 444 "${SECRETS}/guardian_credential"
fi

if [ -n "$CREDENTIAL" ]; then
  mkdir -p "${RUNTIME}/nats"

  # Accepts either form. The traveller returns base64 of a JSON document, but an
  # operator who has already decoded one to read it should not have to encode it
  # again -- and the check is one command.
  # `validate=True` is what makes this a test rather than a guess: JSON contains
  # characters outside the base64 alphabet, so a decoded credential can never be
  # mistaken for an encoded one. Whitespace is stripped first, because a file
  # saved from a browser or a terminal almost always ends in a newline and that
  # alone would fail the check.
  if python3 -c '
import base64, sys
raw = b"".join(open(sys.argv[1], "rb").read().split())
sys.stdout.buffer.write(base64.b64decode(raw, validate=True))
' "$CREDENTIAL" > "${SECRETS}/guardian_credential.tmp" 2>/dev/null; then
    :
  else
    cp -f "$CREDENTIAL" "${SECRETS}/guardian_credential.tmp"
  fi

  # Validated before anything is written. A credential that is missing a field is a
  # node that starts and cannot authenticate, which is a much slower thing to
  # diagnose than a setup run that stops here and names the field.
  CREDENTIAL_SUMMARY="$(python3 - "${SECRETS}/guardian_credential.tmp" "${RUNTIME}/nats" <<'PY'
import json, os, sys

src, natsdir = sys.argv[1], sys.argv[2]

try:
    credential = json.load(open(src, encoding="utf-8"))
except json.JSONDecodeError as e:
    sys.exit("guardian credential is not valid JSON: %s" % e)

# Version 2 added server.ca / server.caPath, and that was a break rather than an
# addition: the traveller's leaf listener is TLS, so a reader that ignored those
# fields would write no CA file and render a node that cannot verify the
# endpoint it dials. It would enrol successfully and never attach.
if credential.get("formatVersion") != 2:
    sys.exit(
        "guardian credential has formatVersion %r; this Guardian reads 2. "
        "Enrol this node again against a current traveller."
        % credential.get("formatVersion")
    )

REQUIRED = [
    ("guardian", ("id", "name", "accountPublicKey", "tier")),
    ("node", ("nodeId", "name", "token", "creds")),
    ("server", ("leafUrl", "credsPath", "ca", "caPath", "config")),
    ("conflux", ("entryAccountPublicKey", "serviceCreds", "responseSigningSeed",
                 "xkeySeed", "localPassword", "clientEntryCreds")),
    ("clientSigningKey", ("publicKey", "seed")),
]

missing = []
for section, fields in REQUIRED:
    body = credential.get(section)
    if not isinstance(body, dict):
        missing.append(section)
        continue
    for field in fields:
        # leafUrl is blank on a tier that does not relay, and that is a valid
        # credential describing a node with no bridge into VeilNet.
        if field == "leafUrl":
            if not isinstance(body.get(field), str):
                missing.append("%s.%s" % (section, field))
        elif not body.get(field):
            missing.append("%s.%s" % (section, field))

if missing:
    sys.exit("guardian credential is missing:\n  - " + "\n  - ".join(missing))

# The config's own credentials path decides where the credential is written, and
# the compose mount decides where that directory is. They have to agree, and the
# traveller owns one half -- so this is checked rather than assumed.
for field in ("credsPath", "caPath"):
    path = credential["server"][field]
    if os.path.dirname(path) != "/etc/nats":
        sys.exit(
            "guardian credential expects server.%s at %s, but the leaf node mounts "
            "its config directory at /etc/nats. docker-compose.yml and this "
            "credential disagree; the mount has to move." % (field, path)
        )

with open(os.path.join(natsdir, "nats-server.conf"), "w", encoding="utf-8") as fh:
    fh.write(credential["server"]["config"])

with open(os.path.join(natsdir, os.path.basename(credential["server"]["credsPath"])), "w",
          encoding="utf-8") as fh:
    fh.write(credential["node"]["creds"])

# Writing this is not optional. The traveller's leaf listener is TLS, served
# with a certificate signed by a CA that is in no root store, and the rendered
# config names this file in its `leafnodes` remote. A node that skips it starts
# a server which cannot verify the endpoint and never attaches -- which presents
# as a connection failure rather than as a missing file.
with open(os.path.join(natsdir, os.path.basename(credential["server"]["caPath"])), "w",
          encoding="utf-8") as fh:
    fh.write(credential["server"]["ca"])

# The last field is how a CONFLUX reaches the traveller, and it is in the
# credential rather than derivable from it: `server.leafUrl` is where a *node*
# bridges, and the two endpoints need not share a host. Empty on a tier with no
# bridge, which is a credential describing no traveller path at all.
print("%s|%s|%s|%s|%s" % (
    credential["guardian"]["id"],
    credential["guardian"]["name"],
    credential["guardian"]["tier"],
    credential["node"]["name"],
    credential.get("conflux", {}).get("url", ""),
))
PY
)"
  GUARDIAN_ID="${CREDENTIAL_SUMMARY%%|*}"
  GUARDIAN_TIER="$(printf '%s' "$CREDENTIAL_SUMMARY" | cut -d'|' -f3)"
  NODE_NAME="$(printf '%s' "$CREDENTIAL_SUMMARY" | cut -d'|' -f4)"
  CREDENTIAL_CONFLUX_URL="$(printf '%s' "$CREDENTIAL_SUMMARY" | cut -d'|' -f5)"

  # An explicit --traveller-url wins; otherwise the credential's own answer is
  # taken. Left to itself the API derives one by swapping the port on the leaf
  # URL, which is a guess that happens to be right when the traveller serves
  # both endpoints from one host and silently wrong when it does not.
  [ -n "$TRAVELLER_URL" ] || TRAVELLER_URL="$CREDENTIAL_CONFLUX_URL"

  mv -f "${SECRETS}/guardian_credential.tmp" "${SECRETS}/guardian_credential"
  chmod 444 "${SECRETS}/guardian_credential"
  chmod 600 "${RUNTIME}/nats/"*

  # uid 10002 is the account nats/Dockerfile creates. Changing one without the
  # other leaves the server unable to read its own config.
  stage_volume guardian_natsconf "${RUNTIME}/nats" 10002 10002

  VEILNET_ENABLED=1
  info "enrolled as guardian ${GUARDIAN_ID} (${GUARDIAN_TIER}), node '${NODE_NAME}'"
  if [ "$GUARDIAN_TIER" = "free" ]; then
    warn "tier is 'free': this node has no bridge into VeilNet. Conflux clients"
    warn "     still connect to it and still reach each other, but not this"
    warn "     guardian's other nodes. Upgrade, then enrol this node again."
  fi
elif [ -s "${SECRETS}/guardian_credential" ]; then
  # Already enrolled by an earlier run. Re-staged rather than skipped, so a
  # deleted volume is rebuilt by re-running setup.sh.
  stage_volume guardian_natsconf "${RUNTIME}/nats" 10002 10002
  VEILNET_ENABLED=1
  skip "guardian credential (already enrolled; pass --credential to re-enrol)"
else
  skip "guardian credential (none given; VeilNet services will not start)"
fi

# --------------------------------------------------------------------------
# Node base image
# --------------------------------------------------------------------------
#
# FIPS is **opt-in**. The default base is stock Node, so this deployment builds
# on any host without first compiling one; set NODE_BASE=guardian/node-fips:<v>
# in .env to opt in, and build that image with ./build-node-fips.sh.
#
# The check here is present-or-pullable and nothing more. Building the FIPS base
# takes 30-60 minutes, and a setup script that could silently start doing that
# is a setup script nobody can time.
step "Node base image"

NODE_BASE_IMAGE="${NODE_BASE:-node:24-bookworm-slim}"

case "$NODE_BASE_IMAGE" in
  guardian/node-fips:*|*/node-fips:*)
    if docker image inspect "$NODE_BASE_IMAGE" >/dev/null 2>&1; then
      skip "${NODE_BASE_IMAGE} (present)"
    elif docker pull "$NODE_BASE_IMAGE" >/dev/null 2>&1; then
      info "pulled ${NODE_BASE_IMAGE}"
    else
      die "${NODE_BASE_IMAGE} is neither present locally nor pullable.

    NODE_BASE opts this deployment into the FIPS base. Producing that image
    compiles OpenSSL and Node from source and takes 30-60 minutes, so it is a
    release job rather than a deployment step:

      ./build-node-fips.sh --tag ${NODE_BASE_IMAGE} --push

    Or drop the opt-in: set NODE_BASE=node:24-bookworm-slim in .env. Nothing
    Guardian does changes with the base -- what changes is whether its crypto
    runs inside a CMVP-validated module, which matters only where the
    deployment has to assert that. See docs/fips.md."
    fi
    ;;
  *)
    info "${NODE_BASE_IMAGE} (FIPS not enabled -- see docs/fips.md)"
    ;;
esac

# Exported because compose reads it as ${NODE_UID} for the app's cache tmpfs.
# `node` is uid 1000 in the stock image and 10001 in the FIPS one, and a mount
# owned by the wrong uid fails every Next.js cache write silently -- serving
# does not depend on it, so the healthcheck stays green.
if NODE_UID="$(docker run --rm --entrypoint id "$NODE_BASE_IMAGE" -u node 2>/dev/null)" \
   && [ -n "$NODE_UID" ]; then
  export NODE_UID
  info "node runs as uid ${NODE_UID} in ${NODE_BASE_IMAGE}"
else
  warn "could not read the 'node' uid from ${NODE_BASE_IMAGE}; compose will assume 1000"
fi

# --------------------------------------------------------------------------
# .env
# --------------------------------------------------------------------------
step "Deployment configuration"

GUARDIAN_COMPOSE_PROFILE=""
[ "$VEILNET_ENABLED" -eq 1 ] && GUARDIAN_COMPOSE_PROFILE="guardian"

# Writes one key into an existing .env.
#
#   env_put KEY VALUE default|set COMMENT
#
# `default` appends the key only when it is absent, so an operator's own value
# -- including one deliberately emptied -- is never touched. `set` also rewrites
# an existing line, and is used only where this run was told the answer: a flag,
# or a field read out of the credential. Exit status says whether anything
# changed, so the caller can report only what it actually did.
env_put() {
  python3 - "${ROOT}/.env" "$1" "$2" "$3" "$4" <<'ENVPUT'
import sys

path, key, value, mode, comment = sys.argv[1:6]
lines = open(path, encoding="utf-8").read().splitlines()

for i, line in enumerate(lines):
    if line.startswith(key + "="):
        if mode != "set" or line == "%s=%s" % (key, value):
            sys.exit(1)          # present already, and not ours to rewrite
        lines[i] = "%s=%s" % (key, value)
        break
else:
    if lines and lines[-1].strip():
        lines.append("")
    if comment:
        lines.append("# " + comment)
    lines.append("%s=%s" % (key, value))

open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
ENVPUT
}

if [ -s "${ROOT}/.env" ]; then
  skip ".env (exists; edit by hand)"

  # One exception to "edit by hand". An operator who has just handed this script
  # a credential should not then have to discover that the services it
  # configures are gated behind a variable they have never heard of, nor that
  # the endpoints inside it want copying somewhere by hand. So enrolment writes
  # what it knows and nothing else -- see env_put above for what "writes" means.
  if [ "$VEILNET_ENABLED" -eq 1 ]; then
    env_put COMPOSE_PROFILES guardian default \
      "Set by setup.sh on enrolment: starts the leaf node." \
      && info "enabled the guardian compose profile in .env"

    env_put NATS_BIND_ADDR 0.0.0.0 default \
      "The leaf node's client port. Conflux clients connect here, so it binds to every interface rather than to loopback -- a node nobody can reach is not one." || true
    env_put NATS_PORT 14222 default "" || true
    env_put VEILNET_CONFLUX_AUTH_TTL_SECONDS 300 default \
      "Worst case for how long revoking a conflux credential takes to bite: a client already connected keeps its connection until its user JWT expires." || true

    # From the credential, so re-enrolling against a traveller that has moved
    # its client endpoint updates this rather than leaving the old one behind.
    if [ -n "$TRAVELLER_URL" ]; then
      env_put VEILNET_TRAVELLER_URL "$TRAVELLER_URL" set \
        "How a CONFLUX reaches the traveller. Read out of the credential." \
        && info "traveller endpoint ${TRAVELLER_URL}"
    fi

    # Only ever from --node-url: nothing in the credential knows which of this
    # host's addresses this deployment's own clients use.
    if [ -n "$NODE_URL" ]; then
      env_put VEILNET_NODE_PUBLIC_URL "$NODE_URL" set \
        "How a CONFLUX reaches this deployment's own leaf node." \
        && info "node endpoint      ${NODE_URL}"
    else
      env_put VEILNET_NODE_PUBLIC_URL "" default \
        "How a CONFLUX reaches this deployment's own leaf node. Cannot be derived -- pass --node-url, or set it here." || true
    fi
  fi
else
  cat > "${ROOT}/.env" <<EOF
# Generated by setup.sh on first run. Safe to edit and re-run setup.sh.
# Contains no secrets -- those live in ./secrets/ as 0400 files.

GUARDIAN_PROFILE=${PROFILE}
GUARDIAN_MODE=${MODE}
KC_IMPORT_REALM_FILE=${REALM_TEMPLATE}

GUARDIAN_PUBLIC_URL=${GUARDIAN_PUBLIC_URL}
KEYCLOAK_PUBLIC_URL=${KEYCLOAK_PUBLIC_URL}

# Bind to loopback by default. Publishing to 0.0.0.0 is a deployment decision
# that belongs to whoever owns the host firewall -- see docs/deployment.md.
#
# 3002 and 14222 rather than 3000 and 4222: a traveller on the same host holds
# 3000, 3001, 4222 and 7422. Only the published side moves, and the API is
# never published.
GUARDIAN_BIND_ADDR=127.0.0.1
GUARDIAN_PORT=3002
KEYCLOAK_BIND_ADDR=127.0.0.1
KEYCLOAK_PORT=8443

KC_BOOTSTRAP_ADMIN_USERNAME=bootstrap-admin
KC_LOG_LEVEL=info

# Set when running behind a reverse proxy that terminates TLS: xforwarded
KC_PROXY_HEADERS=

# FIPS is opt-in. The default builds on any host; set the line below and run
# ./build-node-fips.sh to opt in. See docs/fips.md.
#
#   NODE_BASE=guardian/node-fips:24.19.0
NODE_BASE=node:24-bookworm-slim

# --- VeilNet ---------------------------------------------------------------
# Empty unless setup.sh was given --credential. 'guardian' starts the leaf node;
# without it the control plane runs on its own.
COMPOSE_PROFILES=${GUARDIAN_COMPOSE_PROFILE}

# The leaf node's client port. Conflux clients connect here, so it binds to
# every interface rather than to loopback -- a node nobody can reach is not one.
NATS_BIND_ADDR=0.0.0.0
NATS_PORT=14222

# How a CONFLUX reaches the leaf node -- the address this deployment publishes.
# Cannot be derived: only the deployer knows which of this host's addresses its
# clients use. Set it here, or re-run setup.sh with --node-url.
VEILNET_NODE_PUBLIC_URL=${NODE_URL}

# How a CONFLUX reaches the traveller. Read out of the credential on enrolment;
# --traveller-url overrides it where the traveller's client endpoint is not the
# one its credential names.
VEILNET_TRAVELLER_URL=${TRAVELLER_URL}

# Worst case for how long revoking a conflux credential takes to bite: a client
# already connected keeps its connection until its user JWT expires.
VEILNET_CONFLUX_AUTH_TTL_SECONDS=300

EOF
  chmod 600 "${ROOT}/.env"
  info "wrote .env"
fi

# --------------------------------------------------------------------------
# summary
# --------------------------------------------------------------------------
BOOTSTRAP_PW="$(cat "${SECRETS}/keycloak_bootstrap_password")"

cat <<EOF

${B}Setup complete.${N}

  profile     ${PROFILE}
  mode        ${MODE}
  realm       runtime/realms/${REALM_TEMPLATE}
  secrets     ./secrets/ (0400, gitignored)
  veilnet     $([ "$VEILNET_ENABLED" -eq 1 ] && echo "enrolled -- the leaf node will start" || echo "not enrolled -- pass --credential to join")
  conflux     $([ "$VEILNET_ENABLED" -ne 1 ] && echo "--" || { \
                  printf 'node %s' "$(grep '^VEILNET_NODE_PUBLIC_URL=' "${ROOT}/.env" | cut -d= -f2- | grep . || echo '(unset -- traveller path only)')"; \
                  printf ', traveller %s' "$(grep '^VEILNET_TRAVELLER_URL=' "${ROOT}/.env" | cut -d= -f2- | grep . || echo '(none)')"; })

${B}Next${N}

  1. Build the FIPS Node base. This compiles OpenSSL and Node from source and
     takes 30-60 minutes. It is needed once, not per deploy:

       docker build -t guardian/node-fips:24.19.0 ./node-fips

     For local development where FIPS is not relevant, skip it and set
     NODE_BASE=node:24-bookworm-slim in .env instead.

  2. Bring the stack up:

       docker compose up -d --build

  3. Open ${KEYCLOAK_PUBLIC_URL} and sign in as
     '${KC_BOOTSTRAP_ADMIN_USERNAME:-bootstrap-admin}'.
     Bootstrap password: ${BOOTSTRAP_PW}

${Y}  4. Rotate immediately.${N} The bootstrap admin is a setup artefact, not the
     break-glass account. Create the documented break-glass admin, verify you
     can sign in as it, then disable the bootstrap account.
     See docs/identity.md.

  5. For CAC / PIV / smartcard authentication, configure the x509 browser flow:

       ./keycloak/scripts/configure-x509.sh

${D}  This deployment assumes the host provides FIPS mode, encrypted volumes, time
  sync, and log shipping. Those are prerequisites, not defaults -- confirm them
  against docs/deployment.md before treating this as accredited.${N}

EOF
