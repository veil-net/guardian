#!/usr/bin/env bash
#
# Removes what ./script-mint-test-conflux-nodes.sh left behind: the test realm,
# the confluxes in it, and every node enrolled against those.
#
#   ./script-clear-test-conflux-nodes.sh --dry-run    say what would go
#   ./script-clear-test-conflux-nodes.sh              revoke and remove it
#
# **Scoped to a fixed realm name.** The mint script files everything under
# `test-realm`, so cleanup targets that realm directly — no query across the
# database, no heuristic, and no way to match a real realm by accident.
#
# The work is done by api/scripts/clear-test-conflux-nodes.ts, which drives the
# real services in the order the domain requires: the conflux first, which
# revokes its nodes in the same transaction, then the realm, which refuses to
# archive while an active conflux is still in it. The rows are deleted
# afterwards because test leftovers are not records — `--keep-records` stops
# after the revocation and leaves the archived rows in place.
#
# Same plumbing as the mint script, and for the same reason: Postgres is on
# `guardian-internal`, which has no route off the host, so the TypeScript runs
# in a throwaway container joined to that network with ./secrets mounted where
# the API expects them.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SECRETS="${ROOT}/secrets"
API="${ROOT}/api"

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=""; G=""; Y=""; R=""; D=""; N=""
fi

step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '%swarn%s %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./script-clear-test-conflux-nodes.sh [options]

Revokes and removes the test realm, its confluxes, and their nodes.

Options:
  --realm NAME     Which realm to clear. Default: test-realm -- the fixed name
                   script-mint-test-conflux-nodes.sh files everything under.
  --dry-run        List what would go. Changes nothing.
  --keep-records   Revoke and archive, but do not delete the rows.
  -h, --help       This message.

Not reversible. A revoked node is a dead node: its token stops resolving, and
the credential file naming it is waste paper -- which is the point, for test
leftovers.

Nothing outside that one realm is reachable from here, because the name is
fixed rather than searched for.
EOF
}

FORWARD=()
REALM_ARG="test-realm"
DRY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --realm)
      [ $# -ge 2 ] || die "--realm needs a value"
      REALM_ARG="$2"; FORWARD+=("$1" "$2"); shift 2 ;;
    --dry-run)      DRY=1; FORWARD+=("$1"); shift ;;
    --keep-records) FORWARD+=("$1"); shift ;;
    -h|--help)      usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

# --------------------------------------------------------------------------
# preflight
# --------------------------------------------------------------------------
step "Preflight"

command -v docker >/dev/null 2>&1 || die "docker not found"
command -v python3 >/dev/null 2>&1 || die "python3 not found"

[ -d "${API}/node_modules" ] \
  || die "api/node_modules not found. Run: (cd api && pnpm install)"
[ -s "${SECRETS}/guardian_database_url" ] \
  || die "secrets/guardian_database_url not found. Run ./setup.sh first."
[ -s "${SECRETS}/guardian_seal_key" ] \
  || die "secrets/guardian_seal_key not found. Run ./setup.sh first."

# No credential check, unlike the mint script: revoking a node and deleting its
# row need nothing from VeilNet. A deployment that was enrolled and then was
# not can still be cleaned up.

docker volume inspect guardian_catls >/dev/null 2>&1 \
  || die "the guardian_catls volume does not exist. Run ./setup.sh first."

docker compose -f "${ROOT}/docker-compose.yml" ps postgres \
  --format '{{.Status}}' 2>/dev/null | grep -q healthy \
  || die "postgres is not running, or is not healthy yet.

      docker compose up -d postgres

    This writes to the deployment's own database, so an unreachable one has to
    fail here rather than half way through."

info "postgres healthy"

# A non-default realm is very likely one somebody meant to keep, and revoking
# every node in it is not what this script is for. Asking is cheap; the mistake
# is not.
if [ "$REALM_ARG" != "test-realm" ] && [ "$DRY" -eq 0 ]; then
  warn "--realm ${REALM_ARG} is not the test realm."
  warn "This revokes every conflux in it and every node enrolled against those,"
  warn "then archives the realm. Permanently."
  printf '    Type %s%s%s to continue: ' "$B" "$REALM_ARG" "$N"
  read -r confirmation
  [ "$confirmation" = "$REALM_ARG" ] || die "not confirmed; nothing was changed"
fi

# --------------------------------------------------------------------------
# the environment, translated to where the deployment actually is
# --------------------------------------------------------------------------
step "Environment"

set -a
# shellcheck disable=SC1091
[ -r "${ROOT}/.env" ] && . "${ROOT}/.env"
set +a

# Read back rather than assembled: a project renamed with -p or
# COMPOSE_PROJECT_NAME would otherwise send this container to a network that
# does not exist.
NETWORK="$(docker compose -f "${ROOT}/docker-compose.yml" config --format json \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["networks"]["guardian-internal"]["name"])')"
[ -n "$NETWORK" ] || die "could not resolve the guardian-internal network name"

info "network   ${NETWORK}"

# --------------------------------------------------------------------------
# clear
# --------------------------------------------------------------------------
step "Clearing"

# The CA path is not arbitrary. `secrets/guardian_database_url` carries
# `sslmode=verify-full&sslrootcert=/srv/app/tls/ca.crt`, and node-postgres reads
# both out of the connection string — so the anchor has to be at exactly the
# path the DSN names, which in the API's container is where compose mounts
# guardian_catls. The repo goes somewhere else for the same reason: mounted over
# /srv/app it would hide that directory, and the first query would fail with an
# ENOENT naming a file nobody asked for.
docker run --rm -i \
  --network "$NETWORK" \
  --user "$(id -u):$(id -g)" \
  --workdir /srv/api \
  -e HOME=/tmp \
  -e NODE_ENV=production \
  -e DATABASE_URL_FILE=/run/secrets/guardian_database_url \
  -e SEAL_KEY_FILE=/run/secrets/guardian_seal_key \
  -e "SEAL_KEY_VERSION=${SEAL_KEY_VERSION:-1}" \
  -e GUARDIAN_CREDENTIAL_FILE=/run/secrets/guardian_credential \
  -e NODE_EXTRA_CA_CERTS=/srv/app/tls/ca.crt \
  -e "OIDC_ISSUER_URL=${KEYCLOAK_PUBLIC_URL:-https://localhost:8443}/realms/guardian" \
  -e OIDC_AUDIENCE=guardian-api \
  -e "VEILNET_LOCAL_URL=${VEILNET_LOCAL_URL:-nats://nats:4222}" \
  -v "${API}:/srv/api" \
  -v "${SECRETS}:/run/secrets:ro" \
  -v "guardian_catls:/srv/app/tls:ro" \
  "${NODE_BASE:-node:24-bookworm-slim}" \
  node_modules/.bin/ts-node --project tsconfig.json \
    scripts/clear-test-conflux-nodes.ts "${FORWARD[@]}"

cat <<EOF

${D}  Revocation bites when a connected client's user JWT expires and it comes back
  through the callout -- VEILNET_CONFLUX_AUTH_TTL_SECONDS, 300 by default. A
  node holding an open connection stays on the fabric until then.${N}

EOF
