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
#   ./keycloak/scripts/configure-x509.sh [--identity-source <source>]
#
# Identity sources map a field of the certificate to a Keycloak username.
# Defaults to SUBJECTDN_CN. US DoD CACs commonly key on the UPN in the SAN,
# in which case pass: --identity-source SUBJECTALTNAME_OTHERNAME

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REALM="guardian"
FLOW="x509 browser"
IDENTITY_SOURCE="SUBJECTDN_CN"

while [ $# -gt 0 ]; do
  case "$1" in
    --identity-source) IDENTITY_SOURCE="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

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
if kc get "authentication/flows" -r "$REALM" --fields alias 2>/dev/null | grep -q "\"${FLOW}\""; then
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

echo "==> Adding x509 execution"
if kc get "authentication/flows/${FLOW// /%20}/executions" -r "$REALM" --fields providerId 2>/dev/null \
     | grep -q "auth-x509-client-username-form"; then
  echo "    execution already present"
else
  kc create "authentication/flows/${FLOW// /%20}/executions/execution" \
    -r "$REALM" \
    -s "provider=auth-x509-client-username-form" >/dev/null
  echo "    added auth-x509-client-username-form"
fi

echo "==> Configuring certificate-to-user mapping (${IDENTITY_SOURCE})"
EXEC_ID="$(kc get "authentication/flows/${FLOW// /%20}/executions" -r "$REALM" \
  --format json 2>/dev/null \
  | python3 -c "
import json,sys
for e in json.load(sys.stdin):
    if e.get('providerId') == 'auth-x509-client-username-form':
        print(e['id']); break
")"

[ -n "$EXEC_ID" ] || { echo "fatal: could not locate the x509 execution" >&2; exit 1; }

# canonicalDnEnabled and timestampValidationEnabled matter: without the former,
# DN comparison is string-literal and brittle across issuers; without the
# latter, an expired certificate still authenticates.
kc create "authentication/executions/${EXEC_ID}/config" -r "$REALM" \
  -s 'alias=x509-cac-config' \
  -s "config.x509-cert-auth.mapper-selection=Username or Email" \
  -s "config.x509-cert-auth.canonical-dn-enabled=true" \
  -s "config.x509-cert-auth.serialnumber-hex-enabled=false" \
  -s "config.x509-cert-auth.timestamp-validation-enabled=true" \
  -s "config.x509-cert-auth.crl-checking-enabled=true" \
  -s "config.x509-cert-auth.crldp-checking-enabled=true" \
  -s "config.x509-cert-auth.ocsp-checking-enabled=true" \
  -s "config.x509-cert-auth.mapping-source-selection=${IDENTITY_SOURCE}" \
  -s "config.x509-cert-auth.confirmation-page-disallowed=true" >/dev/null \
  || echo "    (config already present, continuing)"

echo "==> Binding '${FLOW}' as the realm browser flow"
kc update "realms/${REALM}" -s "browserFlow=${FLOW}" >/dev/null

cat <<EOF

x509 authentication configured.

  realm            ${REALM}
  flow             ${FLOW}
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
