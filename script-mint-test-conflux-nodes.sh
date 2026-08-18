#!/usr/bin/env bash
#
# Mints conflux node credentials against the locally deployed guardian, for
# testing a conflux implementation without a browser, a token, or the BFF.
#
# The work is done by api/scripts/mint-test-conflux-nodes.ts, which drives the
# real RealmService, ConfluxService and ConfluxNodeService — same sealing, same
# nkey minting, same subject scheme, same artifact the enrolment route returns.
# This script exists to put that somewhere it can run:
#
#   Postgres is on `guardian-internal`, which is `internal: true` and has no
#   route off the host, and the API is never published. Neither is reachable
#   from here. So rather than forward a port or publish a database for a test
#   script, the TypeScript runs in a throwaway container joined to the
#   deployment's own network, with ./secrets bind-mounted at the paths the
#   API's own *_FILE variables name, and on the deployment's Node base — so the
#   runtime running the script is the runtime running the API.
#
#   ./script-mint-test-conflux-nodes.sh
#   ./script-mint-test-conflux-nodes.sh --count 3
#   ./script-mint-test-conflux-nodes.sh --kind traveller --out ~/conflux
#
# It writes up to two files per node, named for it:
#
#   <node>-guardian.cred    connects to this deployment's own leaf node
#   <node>-traveller.cred   connects straight to the traveller
#
# Both carry the same token and land in the same NATS account; what differs is
# what the server on the far end accepts. See docs/veilnet.md.
#
# Everything is filed under one realm with a fixed name, `test-realm`, which is
# what ./script-clear-test-conflux-nodes.sh removes.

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
Usage: ./script-mint-test-conflux-nodes.sh [options]

Enrols conflux nodes against the running guardian and writes their credentials.

Options:
  --count N            How many nodes to enrol. Default: 1. They land on the
                       same conflux and so hold the same address, which is the
                       interesting case: siblings, each with its own token.
  --node NAME          Base name. Enrolled as NAME-1, NAME-2, ... continuing
                       past whatever is already active. Default: test-node.
  --conflux NAME       Which conflux to enrol against, created on first use.
                       Default: test-conflux.
  --realm NAME         Which realm it lives in. Default: test-realm -- the
                       fixed name the clear script targets.
  --cidr CIDR          Range for that realm, used only when creating it.
                       Default: 100.64.0.0/16.
  --kind KIND          guardian | traveller | both. Default: both.
  --out DIR            Where to write the files. Default: the current
                       directory.
  --node-public-url U  How a conflux reaches this deployment's own leaf node,
                       overriding VEILNET_NODE_PUBLIC_URL for this run. It is
                       baked into the guardian credential -- the node dials it
                       forever. Default: nats://localhost:<NATS_PORT>.
  --traveller-url URL  How a conflux reaches the traveller, overriding
                       VEILNET_TRAVELLER_URL. Derived from the guardian
                       credential when unset.
  -h, --help           This message.

The realm and the conflux are reused across runs; only the nodes are new,
because a node *is* the enrolment and there is no re-issue.
EOF
}

# Passed through untouched; the TypeScript owns their defaults. `--out` is the
# one this script also has to know, because it is a mount rather than a path
# the container could resolve on its own.
FORWARD=()
OUT="${PWD}"
NODE_PUBLIC_URL_OVERRIDE=""
TRAVELLER_URL_OVERRIDE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --out)
      [ $# -ge 2 ] || die "--out needs a value"
      # Resolved against the caller's directory: the TypeScript runs with a
      # different working directory, in a different filesystem namespace.
      case "$2" in /*) OUT="$2" ;; *) OUT="${PWD}/$2" ;; esac
      shift 2 ;;
    --count|--node|--conflux|--realm|--cidr|--kind)
      [ $# -ge 2 ] || die "$1 needs a value"
      FORWARD+=("$1" "$2"); shift 2 ;;
    --node-public-url)
      [ $# -ge 2 ] || die "--node-public-url needs a value"
      NODE_PUBLIC_URL_OVERRIDE="$2"; shift 2 ;;
    --traveller-url)
      [ $# -ge 2 ] || die "--traveller-url needs a value"
      TRAVELLER_URL_OVERRIDE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

# --------------------------------------------------------------------------
# preflight
# --------------------------------------------------------------------------
step "Preflight"

command -v docker >/dev/null 2>&1 || die "docker not found"
command -v python3 >/dev/null 2>&1 || die "python3 not found"

[ -d "$OUT" ] || die "no such directory: ${OUT}"
[ -d "${API}/node_modules" ] \
  || die "api/node_modules not found. Run: (cd api && pnpm install)"
[ -s "${SECRETS}/guardian_database_url" ] \
  || die "secrets/guardian_database_url not found. Run ./setup.sh first."
[ -s "${SECRETS}/guardian_seal_key" ] \
  || die "secrets/guardian_seal_key not found. Run ./setup.sh first.

    Without it a realm cannot be created at all: its shared secret is sealed
    before it is ever written."

# A credential is what carries the account this node's NATS user is signed
# against, so there is nothing to mint until the deployment has one.
[ -s "${SECRETS}/guardian_credential" ] \
  || die "this deployment is not enrolled in VeilNet.

      ./setup.sh --profile <profile> --mode <mode> --credential <file>.cred

    Conflux node credentials name the account the traveller gave this guardian."

docker volume inspect guardian_catls >/dev/null 2>&1 \
  || die "the guardian_catls volume does not exist. Run ./setup.sh first."

docker compose -f "${ROOT}/docker-compose.yml" ps postgres \
  --format '{{.Status}}' 2>/dev/null | grep -q healthy \
  || die "postgres is not running, or is not healthy yet.

      docker compose up -d postgres

    This writes to the deployment's own database, so an unreachable one has to
    fail here rather than half way through."

info "postgres healthy"

# --------------------------------------------------------------------------
# the environment, translated to where the deployment actually is
# --------------------------------------------------------------------------
step "Environment"

set -a
# shellcheck disable=SC1091
[ -r "${ROOT}/.env" ] && . "${ROOT}/.env"
set +a

# Compose decides the real network name from the project name, so it is read
# back rather than assembled: a project renamed with -p or COMPOSE_PROJECT_NAME
# would otherwise send this container to a network that does not exist.
NETWORK="$(docker compose -f "${ROOT}/docker-compose.yml" config --format json \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["networks"]["guardian-internal"]["name"])')"
[ -n "$NETWORK" ] || die "could not resolve the guardian-internal network name"

# The address a conflux dials to reach this deployment's own leaf node. Baked
# into the guardian credential, so a test credential should name this machine
# rather than whatever a production deployment publishes — and the published
# port, not the container's 4222.
NODE_PUBLIC_URL="${NODE_PUBLIC_URL_OVERRIDE:-${VEILNET_NODE_PUBLIC_URL:-}}"
if [ -z "$NODE_PUBLIC_URL" ]; then
  NODE_PUBLIC_URL="nats://localhost:${NATS_PORT:-14222}"
fi

TRAVELLER_URL="${TRAVELLER_URL_OVERRIDE:-${VEILNET_TRAVELLER_URL:-}}"

info "network   ${NETWORK}"
info "node      ${NODE_PUBLIC_URL}  (baked in — a conflux dials this forever)"
[ -n "$TRAVELLER_URL" ] && info "traveller ${TRAVELLER_URL}"

# --------------------------------------------------------------------------
# mint
# --------------------------------------------------------------------------
step "Enrolling"

# Run as the caller so the credentials land owned by whoever asked for them,
# rather than by root.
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
  -e "VEILNET_NODE_PUBLIC_URL=${NODE_PUBLIC_URL}" \
  -e "VEILNET_TRAVELLER_URL=${TRAVELLER_URL}" \
  -v "${API}:/srv/api" \
  -v "${SECRETS}:/run/secrets:ro" \
  -v "guardian_catls:/srv/app/tls:ro" \
  -v "${OUT}:/out" \
  "${NODE_BASE:-node:24-bookworm-slim}" \
  node_modules/.bin/ts-node --project tsconfig.json \
    scripts/mint-test-conflux-nodes.ts --out /out "${FORWARD[@]}"

cat <<EOF

${B}Written to${N} ${OUT}

${B}Connecting with one${N}

  Decoded, a .cred file is JSON: \`nats.servers\` is what to dial, \`nats.token\`
  is the auth token to present, and on the traveller kind \`nats.creds\` is the
  user credential proving the connection is the one this guardian minted it for.

      base64 -d < ${OUT}/<node>-guardian.cred | python3 -m json.tool | head -40

${B}Clearing up${N}

      ./script-clear-test-conflux-nodes.sh --dry-run    say what would go
      ./script-clear-test-conflux-nodes.sh              revoke and remove it

${D}  A node is its enrolment: these files are the only copies of what they carry,
  and re-running mints new nodes rather than reissuing these.${N}

EOF
