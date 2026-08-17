#!/usr/bin/env bash
#
# Guardian end-to-end authentication and authorisation test.
#
# Provisions three short-lived Keycloak clients, runs the assertions in
# scripts/e2e-auth-test.mjs against the live API, and removes the clients again.
#
# The test clients use the client_credentials grant, which the shipped
# guardian-app and guardian-api clients deliberately do not enable. Rather than
# weaken those to make testing possible, this creates separate ones and deletes
# them on exit -- including on failure, via a trap.
#
#   ./scripts/e2e-auth-test.sh
#
# Requires the stack to be running: docker compose up -d postgres keycloak api

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REALM="guardian"

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=""; G=""; R=""; D=""; N=""
fi
step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

[ -r "${ROOT}/.env" ] || die "no .env; run ./setup.sh first"
# shellcheck disable=SC1091
set -a; . "${ROOT}/.env"; set +a

ADMIN_USER="${KC_BOOTSTRAP_ADMIN_USERNAME:-bootstrap-admin}"
ADMIN_PASS="$(cat "${ROOT}/secrets/keycloak_bootstrap_password")"
TRUST_PASS="$(cat "${ROOT}/secrets/keycloak_truststore_password")"

# Three clients, each isolating one variable:
#   operator -- holds guardian-operator, must be denied the admin route
#   admin    -- holds guardian-admin, must be allowed it
#   noaud    -- holds a role but has no guardian-api audience mapper, so its
#               token must be rejected outright regardless of roles
OPERATOR_CLIENT="guardian-e2e-operator"
ADMIN_CLIENT="guardian-e2e-admin"
NOAUD_CLIENT="guardian-e2e-noaud"

cd "$ROOT"

command -v docker >/dev/null || die "docker not found"
docker compose ps api --format '{{.Status}}' 2>/dev/null | grep -q healthy \
  || die "api is not healthy; run: docker compose up -d postgres keycloak api"

# ---------------------------------------------------------------------------
# kcadm helper
# ---------------------------------------------------------------------------
kc() {
  docker compose exec -T keycloak /opt/keycloak/bin/kcadm.sh "$@"
}

step "Authenticating to Keycloak"
# kcadm cannot read the server's BCFKS truststore (it does not register the
# BC-FIPS provider), so setup.sh also emits a PKCS12 copy holding just the CA.
kc config truststore --trustpass "$TRUST_PASS" \
  /opt/keycloak/tls/truststore.p12 >/dev/null 2>&1 || true
kc config credentials \
  --server https://localhost:8443 \
  --realm master \
  --user "$ADMIN_USER" \
  --password "$ADMIN_PASS" >/dev/null \
  || die "could not authenticate to Keycloak as ${ADMIN_USER}"

# ---------------------------------------------------------------------------
# teardown -- registered before anything is created
# ---------------------------------------------------------------------------
cleanup() {
  local rc=$?
  printf '\n%s==>%s %sRemoving test clients%s\n' "$G" "$N" "$B" "$N"
  for c in "$OPERATOR_CLIENT" "$ADMIN_CLIENT" "$NOAUD_CLIENT"; do
    local id
    id="$(kc get clients -r "$REALM" -q "clientId=${c}" --fields id --format csv --noquotes 2>/dev/null | head -1 || true)"
    if [ -n "$id" ]; then
      kc delete "clients/${id}" -r "$REALM" >/dev/null 2>&1 && printf '    removed %s\n' "$c"
    fi
  done
  exit $rc
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# provisioning
# ---------------------------------------------------------------------------

# create_client <clientId> <realmRole> <withAudienceMapper true|false>
create_client() {
  local client="$1" role="$2" with_audience="$3"
  local secret id

  # Deterministic-length random secret, generated on the host rather than
  # letting Keycloak assign one, so it can be handed to the test without a
  # second round trip to read it back.
  secret="$(openssl rand -hex 24)"

  # Remove any leftover from an interrupted previous run before recreating.
  id="$(kc get clients -r "$REALM" -q "clientId=${client}" --fields id --format csv --noquotes 2>/dev/null | head -1 || true)"
  [ -n "$id" ] && kc delete "clients/${id}" -r "$REALM" >/dev/null 2>&1

  kc create clients -r "$REALM" \
    -s "clientId=${client}" \
    -s 'enabled=true' \
    -s 'protocol=openid-connect' \
    -s 'publicClient=false' \
    -s "secret=${secret}" \
    -s 'serviceAccountsEnabled=true' \
    -s 'standardFlowEnabled=false' \
    -s 'implicitFlowEnabled=false' \
    -s 'directAccessGrantsEnabled=false' >/dev/null

  id="$(kc get clients -r "$REALM" -q "clientId=${client}" --fields id --format csv --noquotes | head -1)"
  [ -n "$id" ] || die "failed to create ${client}"

  # Mirrors the realm-roles mapper on the real guardian-app client, so the
  # token shape under test matches the token shape in production.
  kc create "clients/${id}/protocol-mappers/models" -r "$REALM" \
    -s 'name=realm-roles-to-claim' \
    -s 'protocol=openid-connect' \
    -s 'protocolMapper=oidc-usermodel-realm-role-mapper' \
    -s 'config."claim.name"=guardian_roles' \
    -s 'config."jsonType.label"=String' \
    -s 'config.multivalued=true' \
    -s 'config."access.token.claim"=true' >/dev/null

  if [ "$with_audience" = "true" ]; then
    kc create "clients/${id}/protocol-mappers/models" -r "$REALM" \
      -s 'name=audience-guardian-api' \
      -s 'protocol=openid-connect' \
      -s 'protocolMapper=oidc-audience-mapper' \
      -s 'config."included.client.audience"=guardian-api' \
      -s 'config."access.token.claim"=true' >/dev/null
  fi

  if [ -n "$role" ]; then
    kc add-roles -r "$REALM" \
      --uusername "service-account-${client}" \
      --rolename "$role" >/dev/null
  fi

  # Progress goes to stderr: stdout is the function's return channel and the
  # caller captures it with $(...), so anything else printed there ends up
  # concatenated into the secret.
  printf '    %-26s role=%-18s audience=%s\n' "$client" "${role:-none}" "$with_audience" >&2
  printf '%s' "$secret"
}

step "Provisioning test clients"
OPERATOR_SECRET="$(create_client "$OPERATOR_CLIENT" guardian-operator true)"
ADMIN_SECRET="$(create_client "$ADMIN_CLIENT" guardian-admin true)"
NOAUD_SECRET="$(create_client "$NOAUD_CLIENT" guardian-operator false)"

# ---------------------------------------------------------------------------
# run the assertions
# ---------------------------------------------------------------------------
step "Running assertions"

# The API is not published to the host by design, so the test runs inside a
# container attached to the same network, with the internal CA trusted.
NETWORK="$(docker inspect "$(docker compose ps -q api)" \
  --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' \
  | grep edge | head -1)"
[ -n "$NETWORK" ] || die "could not determine the edge network name"

TEST_CLIENTS="$(printf '{"%s":"%s","%s":"%s","%s":"%s"}' \
  "$OPERATOR_CLIENT" "$OPERATOR_SECRET" \
  "$ADMIN_CLIENT" "$ADMIN_SECRET" \
  "$NOAUD_CLIENT" "$NOAUD_SECRET")"

printf '%s    network %s%s\n' "$D" "$NETWORK" "$N"

docker run --rm \
  --network "$NETWORK" \
  -v guardian_catls:/tls:ro \
  -v "${ROOT}/scripts/e2e-auth-test.mjs:/test.mjs:ro" \
  -e NODE_EXTRA_CA_CERTS=/tls/ca.crt \
  -e API_URL=http://api:3001 \
  -e ISSUER_URL="https://keycloak:8443/realms/${REALM}" \
  -e TEST_CLIENTS="$TEST_CLIENTS" \
  node:24-bookworm-slim node /test.mjs
