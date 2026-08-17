#!/usr/bin/env bash
#
# Guardian VeilNet enrolment test -- the whole chain, on real servers.
#
# Starts a throwaway PostgreSQL and a throwaway nats-server configured the way
# the traveller renders a node's config, then runs the real services against
# both: create a realm, create a conflux, enrol a node, take the credentials
# that call returns, and connect to NATS with **nothing but what is inside
# them**.
#
# That last step is the point. Two suites that each half-tested this would prove
# the artifact contains plausible strings and that nats-server accepts some JWT,
# and neither would notice if the two disagreed. Here the credential is the only
# input to the connection.
#
# Self-contained: no enrolment bundle from a real traveller, no running Guardian
# stack. What it cannot cover is the traveller path itself -- that needs a
# traveller -- so this exercises the guardian path end to end and the callout's
# answer shape for both.
#
#   ./scripts/e2e-veilnet-test.sh
#
# Requires docker and a built API (cd api && pnpm run build).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NATS_IMAGE="nats:${NATS_VERSION:-2.14}-alpine"
PG_IMAGE="postgres:${PG_MAJOR:-18}-alpine"
CONTAINER="guardian-veilnet-e2e"
PG_CONTAINER="guardian-veilnet-e2e-pg"
PG_PASSWORD="e2e-$(head -c 12 /dev/urandom | base64 | tr -d '=+/')"

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=""; G=""; R=""; D=""; N=""
fi
step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

command -v docker >/dev/null || die "docker not found"
command -v python3 >/dev/null || die "python3 not found"
[ -r "${ROOT}/api/dist/transmat/transmat.service.js" ] \
  || die "api is not built; run: cd api && pnpm run build"
[ -d "${ROOT}/api/drizzle" ] || die "no migrations at api/drizzle"

# Ports are asked for rather than fixed. A developer running this is very likely
# to also have a traveller, a real deployment, or a previous run of this script
# holding whichever number looked free when it was written -- and the failure
# that produces is a docker networking error that says nothing about why.
free_port() {
  python3 -c '
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
'
}

CLIENT_PORT="${CLIENT_PORT:-$(free_port)}"
MONITOR_PORT="${MONITOR_PORT:-$(free_port)}"
PG_PORT="${PG_PORT:-$(free_port)}"

WORK="$(mktemp -d)"
cleanup() {
  docker rm -f "$CONTAINER" "$PG_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# a real account key pair
# ---------------------------------------------------------------------------
#
# nats-server validates the issuer in an auth_callout block as an account public
# key and refuses to start on anything else, so this cannot be a placeholder.
step "Generating a test account"

ACCOUNT="$(cd "${ROOT}/api" && node -e '
const { createAccount } = require("@nats-io/nkeys");
const a = createAccount();
process.stdout.write(JSON.stringify({
  pub: a.getPublicKey(),
  seed: new TextDecoder().decode(a.getSeed()),
}));
')"
ISSUER="$(printf '%s' "$ACCOUNT" | python3 -c 'import json,sys; print(json.load(sys.stdin)["pub"])')"
LOCAL_PASSWORD="e2e-$(head -c 12 /dev/urandom | base64 | tr -d '=+/')"

# ---------------------------------------------------------------------------
# the node's config, as the traveller renders it
# ---------------------------------------------------------------------------
step "Starting ${NATS_IMAGE}"

cat > "${WORK}/nats-server.conf" <<EOF
server_name: veilnet-e2e
listen: 0.0.0.0:4222
monitor_port: 8222

accounts {
    TRANSMAT {
        users = [ { user: transmat, password: "${LOCAL_PASSWORD}" } ]
    }
    CONFLUX {}
}

authorization {
    timeout: 3
    auth_callout {
        issuer: ${ISSUER}
        account: TRANSMAT
        auth_users: [ transmat ]
    }
}
EOF

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" \
  -p "127.0.0.1:${CLIENT_PORT}:4222" \
  -p "127.0.0.1:${MONITOR_PORT}:8222" \
  -v "${WORK}/nats-server.conf:/etc/nats/nats-server.conf:ro" \
  "$NATS_IMAGE" >/dev/null

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${MONITOR_PORT}/healthz" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -sf "http://127.0.0.1:${MONITOR_PORT}/healthz" >/dev/null \
  || { docker logs "$CONTAINER"; die "nats-server did not become healthy"; }

# ---------------------------------------------------------------------------
# the database the services actually read
# ---------------------------------------------------------------------------
step "Starting ${PG_IMAGE} on 127.0.0.1:${PG_PORT}"

docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$PG_CONTAINER" \
  -e POSTGRES_PASSWORD="$PG_PASSWORD" \
  -e POSTGRES_DB=guardian \
  -p "127.0.0.1:${PG_PORT}:5432" \
  "$PG_IMAGE" >/dev/null

for _ in $(seq 1 60); do
  docker exec "$PG_CONTAINER" psql -U postgres -d guardian -c 'SELECT 1' >/dev/null 2>&1 && break
  sleep 0.5
done
docker exec "$PG_CONTAINER" psql -U postgres -d guardian -c 'SELECT 1' >/dev/null 2>&1 \
  || { docker logs "$PG_CONTAINER"; die "postgres did not become ready"; }

# gen_random_uuid() comes from pgcrypto, which the deployment's init script
# installs as superuser.
docker exec "$PG_CONTAINER" psql -q -U postgres -d guardian \
  -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' >/dev/null

# ---------------------------------------------------------------------------
# assertions
# ---------------------------------------------------------------------------
step "Running assertions"

# API_DIR is how the assertions resolve the NATS client libraries the API itself
# depends on, rather than needing a second copy of them.
API_DIR="${ROOT}/api" \
DATABASE_URL="postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/guardian" \
NATS_URL="nats://127.0.0.1:${CLIENT_PORT}" \
NATS_MONITOR="http://127.0.0.1:${MONITOR_PORT}" \
TEST_ACCOUNT="$ACCOUNT" \
TEST_LOCAL_PASSWORD="$LOCAL_PASSWORD" \
  node "${ROOT}/scripts/e2e-veilnet-test.mjs"
