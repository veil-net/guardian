#!/usr/bin/env bash
#
# Guardian VeilNet callout test.
#
# Starts a throwaway nats-server configured the way the traveller renders a
# node's config, runs the assertions in scripts/e2e-veilnet-test.mjs against it,
# and removes it again -- including on failure, via a trap.
#
# Deliberately self-contained: it needs no enrolment bundle, no traveller, and
# no running Guardian stack. What it exercises is the half that cannot be
# checked by reading the code -- whether nats-server accepts the user JWT this
# API signs, and where the connection it accepts ends up.
#
#   ./scripts/e2e-veilnet-test.sh
#
# Requires docker and a built API (cd api && pnpm run build).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NATS_IMAGE="nats:${NATS_VERSION:-2.14}-alpine"
CONTAINER="guardian-veilnet-e2e"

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

WORK="$(mktemp -d)"
cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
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
# assertions
# ---------------------------------------------------------------------------
step "Running assertions"

# API_DIR is how the assertions resolve the NATS client libraries the API itself
# depends on, rather than needing a second copy of them.
API_DIR="${ROOT}/api" \
NATS_URL="nats://127.0.0.1:${CLIENT_PORT}" \
NATS_MONITOR="http://127.0.0.1:${MONITOR_PORT}" \
TEST_ACCOUNT="$ACCOUNT" \
TEST_LOCAL_PASSWORD="$LOCAL_PASSWORD" \
  node "${ROOT}/scripts/e2e-veilnet-test.mjs"
