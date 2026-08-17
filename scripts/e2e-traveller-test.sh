#!/usr/bin/env bash
#
# Guardian architecture test -- against a temporary traveller.
#
# Stands up the whole shape on real servers and verifies the one claim no
# single-server test can reach: that a conflux node connected to this
# deployment's own leaf node and one connected straight to the traveller are on
# the **same fabric**.
#
#   postgres          the guardian's database
#   traveller-nats    operator mode, TLS, with womb / guardian / paracausal
#                     accounts, exactly as the traveller signs them
#   guardian-nats     config mode, from a rendered node config, bridging into
#                     the guardian account over a TLS leaf connection
#
# and two auth services against it: a stand-in for `ghost` (so a leaf can
# attach at all) and the real `TransmatService` from this repository, answering
# on both paths at once.
#
#   ./scripts/e2e-traveller-test.sh
#
# Requires docker, openssl and a built API. Everything is thrown away on exit,
# including on failure.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NATS_IMAGE="nats:${NATS_VERSION:-2.14}-alpine"
PG_IMAGE="postgres:${PG_MAJOR:-18}-alpine"
NET="guardian-arch-e2e"
TRAVELLER="guardian-arch-traveller"
NODE="guardian-arch-node"
PG="guardian-arch-pg"
PG_PASSWORD="e2e-$(head -c 12 /dev/urandom | base64 | tr -d '=+/')"

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; R=$'\033[31m'; N=$'\033[0m'
else
  B=""; G=""; R=""; N=""
fi
step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

for cmd in docker openssl python3; do
  command -v "$cmd" >/dev/null || die "required command not found: $cmd"
done
[ -r "${ROOT}/api/dist/transmat/transmat.service.js" ] \
  || die "api is not built; run: cd api && pnpm run build"

WORK="$(mktemp -d)"
cleanup() {
  docker rm -f "$TRAVELLER" "$NODE" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

free_port() {
  python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()'
}
TRAVELLER_PORT="$(free_port)"
TRAVELLER_MONITOR="$(free_port)"
NODE_PORT="$(free_port)"
NODE_MONITOR="$(free_port)"
PG_PORT="$(free_port)"

# ---------------------------------------------------------------------------
# the traveller's TLS, which is the whole reason bundle v2 exists
# ---------------------------------------------------------------------------
#
# Its listeners are served with a certificate signed by a CA private to it, so
# the CA has to reach a node out of band -- which is what `server.ca` in the
# bundle is for. SANs cover both names the test uses: `traveller` from inside
# the docker network, and 127.0.0.1 from this process.
step "Issuing the traveller's TLS material"

mkdir -p "${WORK}/tls"
openssl ecparam -name prime256v1 -genkey -noout -out "${WORK}/tls/ca.key" 2>/dev/null
openssl req -x509 -new -key "${WORK}/tls/ca.key" -sha256 -days 1 \
  -subj "/CN=VEILNET Test CA" -out "${WORK}/tls/ca.crt" 2>/dev/null
openssl ecparam -name prime256v1 -genkey -noout -out "${WORK}/tls/server.key" 2>/dev/null
openssl req -new -key "${WORK}/tls/server.key" -subj "/CN=traveller" \
  -out "${WORK}/tls/server.csr" 2>/dev/null
openssl x509 -req -in "${WORK}/tls/server.csr" \
  -CA "${WORK}/tls/ca.crt" -CAkey "${WORK}/tls/ca.key" -CAcreateserial \
  -sha256 -days 1 \
  -extfile <(printf 'subjectAltName=DNS:traveller,DNS:localhost,IP:127.0.0.1\n') \
  -out "${WORK}/tls/server.crt" 2>/dev/null
chmod 644 "${WORK}/tls/"*

# ---------------------------------------------------------------------------
# mint the traveller, and the bundle it would issue
# ---------------------------------------------------------------------------
step "Minting a traveller"

TRAVELLER_CA="$(cat "${WORK}/tls/ca.crt")" \
  node "${ROOT}/scripts/traveller-sim/mint.mjs" "$WORK" "${ROOT}/api"

cp "${WORK}/tls/ca.crt" "${WORK}/veilnet-ca.pem"
cp "${WORK}/node.creds" "${WORK}/veilnet.creds"

# ---------------------------------------------------------------------------
# bring the three servers up
# ---------------------------------------------------------------------------
step "Starting traveller, leaf node and database"

docker network create "$NET" >/dev/null 2>&1 || true

docker run -d --name "$TRAVELLER" --network "$NET" --network-alias traveller \
  -p "127.0.0.1:${TRAVELLER_PORT}:4222" \
  -p "127.0.0.1:${TRAVELLER_MONITOR}:8222" \
  -v "${WORK}/traveller.conf:/etc/nats/nats-server.conf:ro" \
  -v "${WORK}/tls:/etc/nats/tls:ro" \
  "$NATS_IMAGE" >/dev/null

docker run -d --name "$PG" --network "$NET" \
  -e POSTGRES_PASSWORD="$PG_PASSWORD" -e POSTGRES_DB=guardian \
  -p "127.0.0.1:${PG_PORT}:5432" "$PG_IMAGE" >/dev/null

for _ in $(seq 1 40); do
  curl -sf "http://127.0.0.1:${TRAVELLER_MONITOR}/healthz" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:${TRAVELLER_MONITOR}/healthz" >/dev/null \
  || { docker logs "$TRAVELLER"; die "traveller did not start"; }

# The leaf node starts second: its remote dials the traveller, and a leaf that
# starts first simply retries, which makes the logs harder to read.
docker run -d --name "$NODE" --network "$NET" \
  -p "127.0.0.1:${NODE_PORT}:4222" \
  -p "127.0.0.1:${NODE_MONITOR}:8222" \
  -v "${WORK}/guardian-local.conf:/etc/nats/nats-server.conf:ro" \
  -v "${WORK}/veilnet.creds:/etc/nats/veilnet.creds:ro" \
  -v "${WORK}/veilnet-ca.pem:/etc/nats/veilnet-ca.pem:ro" \
  "$NATS_IMAGE" >/dev/null

for _ in $(seq 1 40); do
  curl -sf "http://127.0.0.1:${NODE_MONITOR}/healthz" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:${NODE_MONITOR}/healthz" >/dev/null \
  || { docker logs "$NODE"; die "leaf node did not start"; }

for _ in $(seq 1 60); do
  docker exec "$PG" psql -U postgres -d guardian -c 'SELECT 1' >/dev/null 2>&1 && break
  sleep 0.5
done
docker exec "$PG" psql -q -U postgres -d guardian \
  -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' >/dev/null

# ---------------------------------------------------------------------------
step "Running assertions"

API_DIR="${ROOT}/api" \
WORK="$WORK" \
DATABASE_URL="postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/guardian" \
TRAVELLER_URL="tls://127.0.0.1:${TRAVELLER_PORT}" \
TRAVELLER_MONITOR="http://127.0.0.1:${TRAVELLER_MONITOR}" \
NODE_URL="nats://127.0.0.1:${NODE_PORT}" \
NODE_MONITOR="http://127.0.0.1:${NODE_MONITOR}" \
NODE_CONTAINER="$NODE" \
  node "${ROOT}/scripts/e2e-traveller-test.mjs"
