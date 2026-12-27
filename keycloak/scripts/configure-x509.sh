#!/usr/bin/env bash
#
# Configure x509 client-certificate authentication (CAC / PIV / MOD smartcard).
#
# This is a post-import step rather than part of the realm JSON. Keycloak's
# authentication flows are a graph of executions with generated identifiers;
# expressing one in an import file is brittle and fails late. Building it
# through kcadm is verifiable at each step and re-runnable.
#
# Prerequisites:
#   * the stack is up and Keycloak is healthy
#   * the issuing CA chain for your smartcards is in the Keycloak truststore
#     (see docs/deployment.md -- this is agency-supplied material)
#
# Usage:
#   ./keycloak/scripts/configure-x509.sh [--identity-source cn|upn|email|san-email]
#
# The identity source is the field of the certificate matched to a Keycloak
# username or email: cn, the subject's common name (the default); upn, the
# UPN in the subject alternative name, which US DoD CACs commonly key on;
# email, the subject's e-mail; san-email, the alternative name's e-mail.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REALM="guardian"
FLOW="x509 browser"
SOURCE=cn

while [ $# -gt 0 ]; do
  case "$1" in
    --identity-source) SOURCE="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,/^$/{/^#/p}' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

# Keycloak stores the mapping source by its display name, as its admin console
# lists it (AbstractX509ClientCertificateAuthenticator); any other value maps
# no certificate to anybody.
case "$SOURCE" in
  cn)        IDENTITY_SOURCE="Subject's Common Name" ;;
  upn)       IDENTITY_SOURCE="Subject's Alternative Name otherName (UPN)" ;;
  email)     IDENTITY_SOURCE="Subject's e-mail" ;;
  san-email) IDENTITY_SOURCE="Subject's Alternative Name E-mail" ;;
  *) echo "--identity-source ${SOURCE}: one of cn, upn, email or san-email" >&2; exit 1 ;;
esac

[ -r "${ROOT}/secrets/.env" ] || { echo "fatal: ${ROOT}/secrets/.env not found; run ./setup.sh first" >&2; exit 1; }

# Read, not sourced: compose's env format is not shell.
ADMIN_USER="$(sed -n 's/^KC_BOOTSTRAP_ADMIN_USERNAME=//p' "${ROOT}/secrets/.env" | tail -n 1)"
ADMIN_USER="${ADMIN_USER:-bootstrap-admin}"
# The passwords reach kcadm through its own environment variables, passed to
# `docker compose exec` by name: never an argument, which every user on the host
# can read, here or inside the container. The session kcadm keeps is a file of
# its own, removed on the way out.
KC_CLI_PASSWORD="$(cat "${ROOT}/secrets/keycloak_bootstrap_password")"
KC_CLI_TRUSTSTORE_PASSWORD="$(cat "${ROOT}/secrets/keycloak_truststore_password")"
export KC_CLI_PASSWORD KC_CLI_TRUSTSTORE_PASSWORD
KC_CONFIG=/tmp/kcadm-x509.config

kc() {
  (cd "$ROOT" && docker compose exec -T -e KC_CLI_PASSWORD -e KC_CLI_TRUSTSTORE_PASSWORD \
    keycloak /opt/keycloak/bin/kcadm.sh "$@" --config "$KC_CONFIG")
}
trap '(cd "$ROOT" && docker compose exec -T keycloak rm -f "$KC_CONFIG") >/dev/null 2>&1 || true' EXIT

echo "warn: behind caddy the card's certificate does not reach Keycloak yet, so this" >&2
echo "      configures Keycloak's half only. See docs/compliance.md, gap 14." >&2

echo "==> Configuring CLI truststore"
# kcadm does not register the BC-FIPS provider and cannot read the server's
# BCFKS truststore, so setup.sh also emits a PKCS12 copy holding just the public
# CA certificate. Without this, every kcadm call fails PKIX validation against
# the internal CA.
kc config truststore /opt/keycloak/tls/truststore.p12 >/dev/null

echo "==> Authenticating to Keycloak"
kc config credentials \
  --server https://localhost:8443/auth \
  --realm master \
  --user "$ADMIN_USER" >/dev/null

echo "==> Creating '${FLOW}' flow"
# Read whole, then searched: `kc ... | grep -q` fails under pipefail as soon as
# grep stops reading, and would take a flow that exists for one that does not.
flows="$(kc get "authentication/flows" -r "$REALM" --fields alias --format csv --noquotes)"
if grep -qxF "$FLOW" <<<"$flows"; then
  echo "    flow already exists, leaving it alone"
else
  # Copying the built-in browser flow preserves the username/password and OTP
  # path underneath, so a smartcard failure falls through to the break-glass
  # credential rather than locking everyone out.
  kc create "authentication/flows/browser/copy" \
    -r "$REALM" \
    -s "newName=${FLOW}" >/dev/null
  echo "    copied from 'browser'"
fi

# The flow's x509 execution, its config id (if any), and its requirement:
# id,config,requirement.
x509_execution() {
  local rows id provider config requirement
  rows="$(kc get "authentication/flows/${FLOW// /%20}/executions" -r "$REALM" \
    --fields id,providerId,authenticationConfig,requirement --format csv --noquotes)"
  while IFS=, read -r id provider config requirement; do
    [ "$provider" != auth-x509-client-username-form ] || { echo "${id},${config},${requirement}"; return 0; }
  done <<< "$rows"
}

echo "==> Adding x509 execution"
EXEC_CREATED=0
EXECUTION="$(x509_execution)"
if [ -n "$EXECUTION" ]; then
  echo "    execution already present"
else
  kc create "authentication/flows/${FLOW// /%20}/executions/execution" \
    -r "$REALM" \
    -s "provider=auth-x509-client-username-form" >/dev/null
  echo "    added auth-x509-client-username-form"
  EXEC_CREATED=1
  EXECUTION="$(x509_execution)"
fi

echo "==> Enabling and configuring certificate-to-user mapping (${IDENTITY_SOURCE})"
IFS=, read -r EXEC_ID CONFIG_ID EXEC_REQUIREMENT <<<"$EXECUTION"
[ -n "$EXEC_ID" ] || { echo "fatal: could not locate the x509 execution" >&2; exit 1; }

# Newly added executions default to DISABLED in Keycloak; promote only newly
# created or DISABLED executions to ALTERNATIVE so a valid client certificate
# authenticates directly while preserving the forms (password + OTP) fallback
# underneath, without downgrading an operator's hardened REQUIRED setting on
# re-run. Pass -n (--no-merge) because GET .../executions returns a JSON array
# rather than a single execution object.
if [ "$EXEC_CREATED" -eq 1 ] || [ -z "$EXEC_REQUIREMENT" ] || [ "$EXEC_REQUIREMENT" = "DISABLED" ]; then
  kc update "authentication/flows/${FLOW// /%20}/executions" -r "$REALM" \
    -s "id=${EXEC_ID}" -s "requirement=ALTERNATIVE" -n >/dev/null
  EFFECTIVE_REQUIREMENT="ALTERNATIVE"
  echo "    set requirement=ALTERNATIVE"
else
  EFFECTIVE_REQUIREMENT="$EXEC_REQUIREMENT"
  echo "    keeping existing requirement=${EFFECTIVE_REQUIREMENT}"
fi

# canonicalDnEnabled and timestampValidationEnabled matter: without the former,
# DN comparison is string-literal and brittle across issuers; without the
# latter, an expired certificate still authenticates. Each key is quoted:
# kcadm reads an unquoted dot as a nested object, which Keycloak refuses.
SETTINGS=(
  -s 'config."x509-cert-auth.mapper-selection"=Username or Email'
  -s 'config."x509-cert-auth.canonical-dn-enabled"=true'
  -s 'config."x509-cert-auth.serialnumber-hex-enabled"=false'
  -s 'config."x509-cert-auth.timestamp-validation-enabled"=true'
  -s 'config."x509-cert-auth.crl-checking-enabled"=true'
  -s 'config."x509-cert-auth.crldp-checking-enabled"=true'
  -s 'config."x509-cert-auth.ocsp-checking-enabled"=true'
  -s "config.\"x509-cert-auth.mapping-source-selection\"=${IDENTITY_SOURCE}"
  -s 'config."x509-cert-auth.confirmation-page-disallowed"=true'
)
if [ -n "$CONFIG_ID" ]; then
  kc update "authentication/config/${CONFIG_ID}" -r "$REALM" "${SETTINGS[@]}" >/dev/null
  echo "    updated x509-cac-config"
else
  kc create "authentication/executions/${EXEC_ID}/config" -r "$REALM" \
    -s 'alias=x509-cac-config' "${SETTINGS[@]}" >/dev/null
  echo "    created x509-cac-config"
fi

echo "==> Binding '${FLOW}' as the realm browser flow"
kc update "realms/${REALM}" -s "browserFlow=${FLOW}" >/dev/null

if [ "$EFFECTIVE_REQUIREMENT" = "ALTERNATIVE" ]; then
  REQUIREMENT_NOTE="ALTERNATIVE (smartcard with password/OTP fallback)"
else
  REQUIREMENT_NOTE="${EFFECTIVE_REQUIREMENT} (existing requirement preserved)"
fi

cat <<EOF

x509 authentication configured.

  realm            ${REALM}
  flow             ${FLOW}
  requirement      ${REQUIREMENT_NOTE}
  identity source  ${IDENTITY_SOURCE}
  revocation       CRL + CRLDP + OCSP enabled

Remaining, and NOT done by this script because the material is agency-supplied:

  1. Import the smartcard issuing CA chain into the Keycloak truststore.
  2. Set KC_HTTPS_CLIENT_AUTH=request (or 'required' to mandate smartcards)
     in docker-compose.yml, then recreate the keycloak service.
  3. Verify revocation checking actually reaches your CRL/OCSP responders --
     in an air-gapped site it will not, and you must stage a CRL locally
     instead. A silently-failing revocation check is a finding.

Test with a real card before disabling the password fallback.
EOF
