#!/usr/bin/env bash
#
# Guardian realm and conflux test.
#
# Starts a throwaway PostgreSQL, applies the committed migrations against it,
# and runs the assertions in scripts/e2e-realm-test.mjs -- then removes it
# again, including on failure, via a trap.
#
# What it exercises is the half that cannot be checked by reading the code: the
# address allocator, the constraints that keep realms disjoint and names unique
# among active rows only, and what the callout's token lookup does with a
# revoked conflux or an archived realm. All of that is Postgres behaviour, so a
# mocked database would only prove the mock agrees with itself.
#
#   ./scripts/e2e-realm-test.sh
#
# Requires docker and a built API (cd api && pnpm run build).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

PG_IMAGE="postgres:${PG_MAJOR:-18}-alpine"
CONTAINER="guardian-realm-e2e"
PG_PASSWORD="e2e-$(head -c 12 /dev/urandom | base64 | tr -d '=+/')"

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; R=$'\033[31m'; N=$'\033[0m'
else
  B=""; G=""; R=""; N=""
fi
step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

command -v docker  >/dev/null 2>&1 || die "docker not found"
command -v python3 >/dev/null 2>&1 || die "python3 not found"
[ -d "${ROOT}/api/drizzle" ] || die "no migrations at api/drizzle"
[ -r "${ROOT}/api/dist/conflux/conflux.service.js" ] \
  || die "api is not built; run: cd api && pnpm run build"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Asked for rather than fixed. A developer running this is likely to have a
# Postgres of their own, and the failure a collision produces is a docker
# networking error that says nothing about why.
PG_PORT="${PG_PORT:-$(python3 -c '
import socket
s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()
')}"

step "Starting ${PG_IMAGE} on 127.0.0.1:${PG_PORT}"

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" \
  -e POSTGRES_PASSWORD="$PG_PASSWORD" \
  -e POSTGRES_DB=guardian \
  -p "127.0.0.1:${PG_PORT}:5432" \
  "$PG_IMAGE" >/dev/null

for _ in $(seq 1 60); do
  # A ready socket is not a ready database: the image restarts the server
  # during init, so pg_isready succeeds before initdb has created it.
  if docker exec "$CONTAINER" psql -U postgres -d guardian -c 'SELECT 1' >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
docker exec "$CONTAINER" psql -U postgres -d guardian -c 'SELECT 1' >/dev/null 2>&1 \
  || { docker logs "$CONTAINER"; die "postgres did not become ready"; }

# gen_random_uuid() comes from pgcrypto, which the deployment's init script
# installs as superuser. The same is done here rather than assumed, so the
# migrations run against the extensions they were written for.
docker exec "$CONTAINER" psql -q -U postgres -d guardian \
  -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' >/dev/null

step "Running assertions"

API_DIR="${ROOT}/api" \
DATABASE_URL="postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/guardian" \
  node "${ROOT}/scripts/e2e-realm-test.mjs"
