#!/usr/bin/env bash
#
# Guardian control plane -- first-run setup.
#
# Generates secrets, the internal PKI, the BCFKS keystores Keycloak requires
# under strict FIPS, and renders the realm for the chosen jurisdiction profile.
# With --credential it also validates and installs the realm credential, which is
# what gives this deployment its own root of the overlay realm tree.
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
HOST=""
TLS_MODE=""
TLS_CERT=""
TLS_KEY=""
ACME_EMAIL=""
TELEMETRY=""
YES=0
START=1
SEED_TEST_USERS=0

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
Usage: ./setup.sh [options]

Put the realm credential Traveller gave you -- a .cred file -- in this
directory, then run this with no options. It asks for everything else, shows
what it is about to do, and brings the stack up. Every question can also be
answered with an option below, for an unattended install; on a re-run the
answers from last time are the defaults.

What it asks:
  --profile <name>     Jurisdiction profile from profiles/ (us-dod | au-ism | uk-mod)
  --mode <mode>        Who holds the operators' accounts:
                         standalone -- Keycloak itself
                         brokered   -- your agency's identity provider
  --credential <path>  The realm credential issued to this guardian: its own
                       realm root, the delegation proving that root was blessed,
                       and where to renew it. Default: the newest *.cred in this
                       directory. Validated and installed into ./secrets/. A
                       guardian with none still runs -- it just cannot mint
                       anything yet.
  --host <name|ip>     The one address operators' browsers and every node use:
                       a DNS name you control, or this machine's IP address.
                       Caddy answers on it at 443, the only port this stack
                       publishes. It need not be public, but every node must be
                       able to reach it, and it is written into every manifest
                       -- so it cannot change later without re-issuing them.
                       Default: this machine's primary IPv4 address.
  --tls <source>       Where the certificate for https://<host> comes from:
                         internal -- issued now by this stack's own CA (default).
                                     Works offline; browsers and nodes must
                                     trust secrets/tls/ca-public/ca.crt.
                         own      -- one you already have: --tls-cert, --tls-key
                         acme     -- fetched and renewed automatically: needs
                                     <host> in public DNS and internet access.
  --tls-cert <path>    With --tls own: the certificate, PEM, with its chain.
  --tls-key <path>     With --tls own: its private key, PEM.
  --acme-email <addr>  With --tls acme: where the CA sends expiry notices.
  --telemetry <on|off> Whether nodes export telemetry (OTLP/gRPC over 443, kept
                       in Prometheus inside the stack). Default on.

How it runs:
  --yes                Ask nothing: take the default for every question an
                       option did not answer. Also implied with no terminal.
  --no-start           Configure only; do not build and start the stack.
  --force              Regenerate secrets and PKI even if they already exist.
                       DESTRUCTIVE: invalidates existing sessions and any data
                       encrypted with the current keys.
  --skip-build         Do not build the Keycloak image. Requires that
                       guardian/keycloak already exists locally, because the
                       BCFKS keystores are generated using its BC-FIPS jars.
  --seed-test-users    Seed one local account per operator tier -- test-admin,
                       test-manager, test-auditor, test-user -- so each tier can
                       actually be signed in as. Standalone mode only, and NOT
                       FOR AN ACCREDITED DEPLOYMENT: the accounts bypass the
                       realm's CONFIGURE_TOTP requirement and their passwords are
                       written to ./secrets/test-users.env in plaintext.
                       Seeded into runtime/realms/ only, never the template, and
                       only effective on a Keycloak that has not yet imported its
                       realm.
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
    --host)           HOST="${2:-}"; shift 2 ;;
    --tls)            TLS_MODE="${2:-}"; shift 2 ;;
    --tls-cert)       TLS_CERT="${2:-}"; shift 2 ;;
    --tls-key)        TLS_KEY="${2:-}"; shift 2 ;;
    --acme-email)     ACME_EMAIL="${2:-}"; shift 2 ;;
    --telemetry)      TELEMETRY="${2:-}"; shift 2 ;;
    --yes)        YES=1; shift ;;
    --no-start)   START=0; shift ;;
    --force)      FORCE=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --seed-test-users) SEED_TEST_USERS=1; shift ;;
    -h|--help)    usage; exit 0 ;;
    *)            usage >&2; die "unknown argument: $1" ;;
  esac
done

# --------------------------------------------------------------------------
# questions
# --------------------------------------------------------------------------
#
# Every answer comes from an option, else from the .env a previous run wrote,
# else from asking -- with the .env value as the question's default. With --yes,
# or with no terminal to ask on, defaults are taken and nothing is asked.
#
# Nothing on disk changes until the answers are confirmed.

INTERACTIVE=0
if [ "$YES" -eq 0 ] && [ -t 0 ] && [ -t 1 ]; then
  INTERACTIVE=1
fi

# prior <KEY> -- the value an earlier run wrote into .env, or nothing.
prior() {
  [ -r "${ROOT}/.env" ] || return 0
  sed -n "s/^$1=//p" "${ROOT}/.env" | tail -n 1
}

# ask <var> <question> [default] -- one line from the terminal; Enter takes the default.
ask() {
  local reply=""
  if [ "$INTERACTIVE" -eq 1 ]; then
    read -r -p "    $2${3:+ [$3]}: " reply </dev/tty || true
  fi
  printf -v "$1" '%s' "${reply:-${3:-}}"
}

# ask_secret <var> <question> -- as ask, not echoed, and no default is shown.
ask_secret() {
  local reply=""
  if [ "$INTERACTIVE" -eq 1 ]; then
    read -r -s -p "    $2: " reply </dev/tty || true
    printf '\n'
  fi
  printf -v "$1" '%s' "$reply"
}

# choose <var> <question> <default> <value>=<meaning>... -- one of a list.
choose() {
  local var="$1" question="$2" default="$3" reply opt
  shift 3
  if [ "$INTERACTIVE" -eq 0 ]; then
    printf -v "$var" '%s' "$default"
    return 0
  fi
  printf '    %s\n' "$question"
  for opt in "$@"; do
    printf '      %s%-10s%s %s\n' "$B" "${opt%%=*}" "$N" "${opt#*=}"
  done
  while :; do
    read -r -p "    choose [${default}]: " reply </dev/tty || true
    reply="${reply:-$default}"
    for opt in "$@"; do
      if [ "$reply" = "${opt%%=*}" ]; then
        printf -v "$var" '%s' "$reply"
        return 0
      fi
    done
    printf '    %s is not one of those\n' "$reply"
  done
}

# yesno <question> <y|n> -- the answer as a status; the default without a terminal.
yesno() {
  local reply=""
  if [ "$INTERACTIVE" -eq 1 ]; then
    read -r -p "    $1 [$([ "$2" = y ] && echo Y/n || echo y/N)]: " reply </dev/tty || true
  fi
  case "${reply:-$2}" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

# This machine's primary IPv4 address: the source of its default route. A route
# lookup sends nothing, so it is safe on an air-gapped host, where it simply
# finds no default route and falls through.
detect_host() {
  local ip
  ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1 || true)"
  [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  printf '%s' "${ip:-localhost}"
}

step "Questions"
[ "$INTERACTIVE" -eq 1 ] && info "Enter takes the value in brackets. Nothing changes until you confirm."

if [ -z "$CREDENTIAL" ]; then
  FOUND="$(ls -t "${ROOT}"/*.cred 2>/dev/null | head -n 1 || true)"
  if [ -n "$FOUND" ]; then
    if yesno "Install the realm credential ${FOUND#"${ROOT}/"}?" y; then
      CREDENTIAL="$FOUND"
    fi
  elif [ -s "${SECRETS}/guardian_credential" ]; then
    info "keeping the realm credential an earlier run installed"
  elif [ "$INTERACTIVE" -eq 1 ]; then
    info "No realm credential in ${ROOT}. Put the .cred file Traveller gave you here,"
    info "or give its path now. Without one the stack runs but cannot mint anything."
    ask CREDENTIAL "Path to the credential (Enter to go on without one)" ""
  fi
fi

if [ -z "$PROFILE" ]; then
  choose PROFILE "Jurisdiction profile -- password policy, session lengths, audit settings:" \
    "$(prior GUARDIAN_PROFILE | grep . || echo us-dod)" \
    "us-dod=US DoD / FedRAMP: NIST SP 800-53, DISA STIGs, FIPS 140-3" \
    "uk-mod=UK NCSC / MOD: Cyber Assessment Framework, JSP 604" \
    "au-ism=Australian ISM / PSPF: ISM, Essential Eight"
fi

if [ -z "$MODE" ]; then
  choose MODE "Who holds the operators' accounts?" \
    "$(prior GUARDIAN_MODE | grep . || echo standalone)" \
    "standalone=Keycloak itself: accounts, passwords and one-time codes live in this stack" \
    "brokered=your agency's identity provider, which Keycloak federates to over OIDC"
fi

if [ -z "$HOST" ]; then
  if [ "$INTERACTIVE" -eq 1 ]; then
    info ""
    info "The one address operators' browsers and every node use to reach this guardian:"
    info "a DNS name you control, or this machine's IP address. It need not be public,"
    info "but nodes must be able to reach it on 443, and every manifest carries it."
  fi
  ask HOST "Address" "$(prior GUARDIAN_HOST | grep . || detect_host)"
fi
HOST="${HOST#https://}"
HOST="${HOST%/}"
case "$HOST" in
  ""|*[!A-Za-z0-9.-]*)
    die "the address wants a DNS name or an IPv4 address -- no scheme, port or path; got '${HOST}'" ;;
esac
if [ "$HOST" = localhost ] || [ "$HOST" = 127.0.0.1 ]; then
  HOST_KIND=local
  warn "${HOST} is reachable from this machine only: fine for trying the app, but no node can renew against it"
elif printf '%s' "$HOST" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then
  HOST_KIND=ip
else
  HOST_KIND=dns
fi

if [ -z "$TLS_MODE" ]; then
  if [ -n "${TLS_CERT}${TLS_KEY}" ]; then
    TLS_MODE=own
  elif [ -n "$ACME_EMAIL" ]; then
    TLS_MODE=acme
  else
    TLS_OPTIONS=(
      "internal=issued now by this stack's own CA; works offline, and browsers and nodes must trust secrets/tls/ca-public/ca.crt"
      "own=a certificate and key you already have for ${HOST}"
    )
    [ "$HOST_KIND" = dns ] && TLS_OPTIONS+=("acme=fetched and renewed automatically; needs ${HOST} in public DNS pointing here, and internet access")
    TLS_DEFAULT="$(prior GUARDIAN_TLS | grep . || echo internal)"
    [ "$HOST_KIND" = dns ] || [ "$TLS_DEFAULT" != acme ] || TLS_DEFAULT=internal
    choose TLS_MODE "Where does the certificate for https://${HOST} come from?" "$TLS_DEFAULT" "${TLS_OPTIONS[@]}"
  fi
fi
case "$TLS_MODE" in
  internal) ;;
  own)
    if [ -s "${TLS}/edge/server.crt" ] && [ -z "$TLS_CERT" ]; then
      ask TLS_CERT "Certificate file, PEM with its chain (Enter keeps the one installed)" ""
    else
      [ -n "$TLS_CERT" ] || ask TLS_CERT "Certificate file, PEM with its chain" ""
    fi
    if [ -n "$TLS_CERT" ]; then
      [ -n "$TLS_KEY" ] || ask TLS_KEY "Its private key, PEM" ""
      [ -r "$TLS_CERT" ] || die "cannot read the certificate ${TLS_CERT}"
      [ -r "$TLS_KEY" ] || die "cannot read the private key ${TLS_KEY}"
      [ "$(openssl x509 -in "$TLS_CERT" -noout -pubkey 2>/dev/null)" = "$(openssl pkey -in "$TLS_KEY" -pubout 2>/dev/null)" ] \
        || die "${TLS_KEY} is not the key for ${TLS_CERT}"
      if [ "$HOST_KIND" = dns ] || [ "$HOST_KIND" = local ]; then
        CHECK=(-checkhost "$HOST")
      else
        CHECK=(-checkip "$HOST")
      fi
      openssl x509 -in "$TLS_CERT" -noout "${CHECK[@]}" 2>/dev/null | grep -q 'does match' \
        || die "${TLS_CERT} does not name ${HOST}; browsers and nodes would refuse it"
    elif [ ! -s "${TLS}/edge/server.crt" ]; then
      die "--tls own needs --tls-cert and --tls-key"
    fi
    ;;
  acme)
    [ "$HOST_KIND" = dns ] || die "--tls acme needs a DNS name; ${HOST} cannot be given a public certificate"
    [ -n "$ACME_EMAIL" ] || ask ACME_EMAIL "Email the certificate authority sends expiry notices to" "$(prior GUARDIAN_ACME_EMAIL)"
    ;;
  *) die "--tls must be internal, own or acme, got '${TLS_MODE}'" ;;
esac

if [ -z "$TELEMETRY" ]; then
  TELEMETRY_DEFAULT=y
  if [ -r "${ROOT}/.env" ] && grep -q '^GUARDIAN_OTLP_ENDPOINT=$' "${ROOT}/.env"; then
    TELEMETRY_DEFAULT=n
  fi
  if yesno "Collect telemetry from nodes (OTLP over 443, kept in Prometheus inside the stack)?" "$TELEMETRY_DEFAULT"; then
    TELEMETRY=on
  else
    TELEMETRY=off
  fi
fi
case "$TELEMETRY" in
  on)  OTLP_ENDPOINT="${HOST}:443" ;;
  off) OTLP_ENDPOINT="" ;;
  *)   die "--telemetry must be on or off, got '${TELEMETRY}'" ;;
esac

# Brokered: what the agency's identity provider gave you. Asked for the ones
# neither the environment nor .env holds, and written into .env with the rest.
AGENCY_KEYS=(AGENCY_IDP_DISPLAY_NAME AGENCY_IDP_CLIENT_ID AGENCY_IDP_CLIENT_SECRET
             AGENCY_IDP_AUTH_URL AGENCY_IDP_TOKEN_URL AGENCY_IDP_JWKS_URL
             AGENCY_IDP_ISSUER AGENCY_GROUP_ADMIN AGENCY_GROUP_MANAGER
             AGENCY_GROUP_USER AGENCY_GROUP_AUDITOR)
declare -A AGENCY=()
if [ "$MODE" = brokered ]; then
  if [ "$INTERACTIVE" -eq 1 ]; then
    info ""
    info "Your identity provider registers this guardian as an OIDC client with the"
    info "redirect URI https://${HOST}/auth/realms/guardian/broker/agency-idp/endpoint"
  fi
  for key in "${AGENCY_KEYS[@]}"; do
    value="${!key:-$(prior "$key")}"
    if [ -z "$value" ]; then
      case "$key" in
        AGENCY_IDP_DISPLAY_NAME) ask value "Name on the sign-in button" "" ;;
        AGENCY_IDP_CLIENT_ID)    ask value "Client ID the identity provider issued" "" ;;
        AGENCY_IDP_CLIENT_SECRET) ask_secret value "Client secret the identity provider issued" ;;
        AGENCY_IDP_AUTH_URL)     ask value "Authorization endpoint URL" "" ;;
        AGENCY_IDP_TOKEN_URL)    ask value "Token endpoint URL" "" ;;
        AGENCY_IDP_JWKS_URL)     ask value "JWKS (signing keys) URL" "" ;;
        AGENCY_IDP_ISSUER)       ask value "Issuer" "" ;;
        AGENCY_GROUP_ADMIN)      ask value "Group whose members are guardian-admin" "" ;;
        AGENCY_GROUP_MANAGER)    ask value "Group whose members are guardian-manager" "" ;;
        AGENCY_GROUP_USER)       ask value "Group whose members are guardian-user" "" ;;
        AGENCY_GROUP_AUDITOR)    ask value "Group whose members are guardian-auditor" "" ;;
      esac
    fi
    AGENCY[$key]="$value"
  done
fi

# Exported now, so every docker compose call from here on -- the Keycloak image
# build included -- resolves the file with this run's address.
export GUARDIAN_HOST="$HOST" GUARDIAN_TLS="$TLS_MODE" GUARDIAN_ACME_EMAIL="$ACME_EMAIL"
export GUARDIAN_APP_URL="https://${HOST}" GUARDIAN_API_URL="https://${HOST}" KEYCLOAK_PUBLIC_URL="https://${HOST}/auth"

if [ "$INTERACTIVE" -eq 1 ]; then
  printf '\n    %sAbout to set up%s\n' "$B" "$N"
  info "  credential   $([ -n "$CREDENTIAL" ] && echo "$CREDENTIAL" || ([ -s "${SECRETS}/guardian_credential" ] && echo "the one already installed" || echo "none yet"))"
  info "  profile      ${PROFILE}"
  info "  accounts     ${MODE}"
  info "  address      https://${HOST} -- the app, sign-in at /auth, node renewal"
  info "  certificate  ${TLS_MODE}"
  info "  telemetry    ${TELEMETRY}$([ -n "$OTLP_ENDPOINT" ] && echo " (${OTLP_ENDPOINT})")"
  info "  then         $([ "$START" -eq 1 ] && echo "build and start the stack" || echo "stop (--no-start)")"
  yesno "Go ahead?" y || die "stopped; nothing was changed"
fi


PROFILE_FILE="${ROOT}/profiles/${PROFILE}.env"
[ -r "$PROFILE_FILE" ] || die "no such profile: ${PROFILE_FILE}"

[ -z "$CREDENTIAL" ] || [ -r "$CREDENTIAL" ] || die "no such credential: ${CREDENTIAL}"

case "$MODE" in
  brokered)   REALM_TEMPLATE="brokered.json" ;;
  standalone) REALM_TEMPLATE="standalone.json" ;;
  *) die "--mode must be 'brokered' or 'standalone', got '${MODE}'" ;;
esac

# Refused rather than ignored in brokered mode. There the agency IdP is the user
# store and local accounts are the break-glass exception -- four unmanaged ones
# sitting outside the agency's joiner/leaver process is the opposite of what
# brokering is for, and they would be invisible to whoever believes the IdP is
# the only way in.
if [ "$SEED_TEST_USERS" = "1" ] && [ "$MODE" != "standalone" ]; then
  die "--seed-test-users is standalone only; in brokered mode the agency IdP holds the users"
fi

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

# covers <crt> <SAN list> -- whether a certificate already names every entry.
covers() {
  local have entry entries
  have="$(openssl x509 -in "$1" -noout -ext subjectAltName 2>/dev/null | tail -n +2 | tr -d ' ')" || return 1
  IFS=',' read -ra entries <<< "$2"
  for entry in "${entries[@]}"; do
    entry="${entry/#IP:/IPAddress:}"
    case ",${have}," in *",${entry},"*) ;; *) return 1 ;; esac
  done
}

# issue_cert <dir> <basename> <CN> <SAN list>
#
# An existing certificate is kept unless it is missing a name it now needs --
# the host in KEYCLOAK_PUBLIC_URL changing is the case that happens.
issue_cert() {
  local dir="$1" base="$2" cn="$3" san="$4"
  if [ -s "${dir}/${base}.crt" ] && [ "$FORCE" -eq 0 ]; then
    if covers "${dir}/${base}.crt" "$san"; then
      skip "${base} certificate (exists)"
      return 0
    fi
    info "reissuing ${base} certificate: it does not name all of ${san}"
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

# SANs cover the compose service name, which is how peers inside the stack
# resolve it. Neither is reachable from outside: the browser sees caddy's.
issue_cert "${TLS}/postgres" "server"   "postgres" "DNS:postgres,DNS:localhost,IP:127.0.0.1"
issue_cert "${TLS}/keycloak" "keycloak" "keycloak" "DNS:keycloak,DNS:localhost,IP:127.0.0.1"

# The one certificate a browser or a node ever sees: caddy's, for the address
# every manifest carries. Issued by the stack's CA, or the deployer's own, or
# none at all when caddy fetches one by ACME.
mkdir -p "${TLS}/edge"
chmod 700 "${TLS}/edge"
case "$TLS_MODE" in
  internal)
    case "$HOST_KIND" in
      ip)    EDGE_SANS="IP:${HOST}" ;;
      local) EDGE_SANS="DNS:localhost,IP:127.0.0.1" ;;
      *)     EDGE_SANS="DNS:${HOST}" ;;
    esac
    issue_cert "${TLS}/edge" "server" "$HOST" "$EDGE_SANS"
    ;;
  own)
    if [ -n "$TLS_CERT" ]; then
      install -m 444 "$TLS_CERT" "${TLS}/edge/server.crt"
      install -m 400 "$TLS_KEY" "${TLS}/edge/server.key"
      info "installed your certificate for ${HOST}"
    else
      skip "edge certificate (keeping the one installed)"
    fi
    ;;
  acme)
    rm -f "${TLS}/edge/server.crt" "${TLS}/edge/server.key"
    skip "edge certificate (caddy fetches one for ${HOST} by ACME)"
    ;;
esac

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

# uid 10080 is the unprivileged user caddy/Dockerfile creates.
stage_volume guardian_edgetls "${TLS}/edge" 10080 10080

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

# Rebuilt whenever the certificate is newer than the keystore holding it.
if [ -s "${TLS}/keycloak/keycloak.bcfks" ] && [ "$FORCE" -eq 0 ] \
  && [ ! "${TLS}/keycloak/keycloak.crt" -nt "${TLS}/keycloak/keycloak.bcfks" ]; then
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

# The answers above, not whatever an earlier run left in .env. One address for
# everything: the app at /, Keycloak at /auth, the renewal route and OTLP
# alongside -- caddy routes by path.
GUARDIAN_APP_URL="https://${HOST}"
GUARDIAN_API_URL="https://${HOST}"
KEYCLOAK_PUBLIC_URL="https://${HOST}/auth"
export GUARDIAN_APP_URL GUARDIAN_API_URL KEYCLOAK_PUBLIC_URL
for key in "${!AGENCY[@]}"; do
  export "${key}=${AGENCY[$key]}"
done
# Assigned, then exported: `export X="$(…)"` would report export's success and
# hide a failed read.
KC_APP_CLIENT_SECRET="$(cat "${SECRETS}/keycloak_app_client_secret")"
export KC_APP_CLIENT_SECRET

if [ "$MODE" = "brokered" ]; then
  missing=()
  for v in AGENCY_IDP_DISPLAY_NAME AGENCY_IDP_CLIENT_ID AGENCY_IDP_CLIENT_SECRET \
           AGENCY_IDP_AUTH_URL AGENCY_IDP_TOKEN_URL AGENCY_IDP_JWKS_URL \
           AGENCY_IDP_ISSUER AGENCY_GROUP_ADMIN AGENCY_GROUP_MANAGER \
           AGENCY_GROUP_USER AGENCY_GROUP_AUDITOR; do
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

# "0 disables forced expiry" is the profiles' language. It is not Keycloak's:
# forceExpiredPasswordChange(0) expires every password the instant it is set, so
# evaluateRequiredActionTriggers re-adds UPDATE_PASSWORD on every single
# authentication and the account can never complete one. A standalone
# deployment rendered that way has no working local login at all -- including
# the break-glass account, in the emergency it exists for.
#
# Disabling it means removing the term, which is what this does. It is here
# rather than in the template because "0 means off" is how the profiles speak
# and Keycloak's policy string is what they are being translated into.
policy = parsed.get("passwordPolicy")
if policy:
    terms = [t.strip() for t in policy.split(" and ") if t.strip()]
    kept = [t for t in terms if t != "forceExpiredPasswordChange(0)"]
    parsed["passwordPolicy"] = " and ".join(kept)

for field in ("realm", "clients", "roles"):
    if field not in parsed:
        print("rendered realm is missing required field: %s" % field, file=sys.stderr)
        sys.exit(1)

# A required action is resolved by providerId, not by alias, and the field is
# not defaulted from the alias on import. A realm that declares one without it
# imports cleanly, starts cleanly, passes every health check -- and then throws
# a 500 out of AuthenticationManager.evaluateRequiredActionTriggers on every
# authentication it ever sees, browser logins included. It shipped that way
# once. This is the cheapest place to make it impossible.
for action in parsed.get("requiredActions", []):
    if not action.get("providerId"):
        print("required action %r has no providerId -- every login against this "
              "realm would fail with a 500" % action.get("alias"), file=sys.stderr)
        sys.exit(1)

with open(dst, "w", encoding="utf-8") as fh:
    json.dump(parsed, fh, indent=2)
    fh.write("\n")
PY

chmod 600 "$RUNTIME/realms/${REALM_TEMPLATE}"
info "rendered and validated runtime/realms/${REALM_TEMPLATE}"

# --------------------------------------------------------------------------
# test operators
# --------------------------------------------------------------------------
#
# One local account per tier, so the four-tier model can be signed in as rather
# than only reasoned about. Without them a standalone deployment has exactly one
# human -- the bootstrap admin, in the master realm -- and no way to see what a
# manager or a user actually gets.
#
# **Seeded into the rendered realm, never the template.** runtime/ is gitignored
# and regenerated; keycloak/realms/*.json is the shipped artifact and must stay
# free of accounts. That also means the seeding cannot reach a deployment by
# being committed, only by somebody typing the flag.
if [ "$SEED_TEST_USERS" = "1" ]; then
  step "Test operators"

  # The previous one is 0400, which the owner cannot open for writing either.
  rm -f "${SECRETS}/test-users.env"

  python3 - "$RUNTIME/realms/${REALM_TEMPLATE}" "${SECRETS}/test-users.env" <<'SEEDPY'
import json, secrets, string, sys

realm_path, secrets_path = sys.argv[1], sys.argv[2]

TIERS = [
    ("test-admin",   "guardian-admin",   "Every tier. Shapes the overlay realm tree."),
    ("test-manager", "guardian-manager", "Runs the fleet. No overlay realm writes."),
    ("test-auditor", "guardian-auditor", "Reads everything, including the renewal record."),
    ("test-user",    "guardian-user",    "Deploys machines with a manifest handed to them."),
]

# The realm's password policy is length(14|15) and upperCase(1) and lowerCase(1)
# and digits(1) and specialChars(1), varying by jurisdiction profile. Drawing at
# random from a mixed alphabet satisfies it with overwhelming probability but not
# certainty, and a setup that fails one run in a few hundred is worse than none.
# One character of each class is placed deliberately and the rest is entropy.
def password():
    upper, lower = string.ascii_uppercase, string.ascii_lowercase
    digits, special = string.digits, "!@#$%^&*-_=+"
    chars = [secrets.choice(s) for s in (upper, lower, digits, special)]
    pool = upper + lower + digits + special
    chars += [secrets.choice(pool) for _ in range(24)]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)

realm = json.load(open(realm_path, encoding="utf-8"))

declared = {r["name"] for r in realm.get("roles", {}).get("realm", [])}
for _, role, _desc in TIERS:
    if role not in declared:
        print("realm declares no %s -- cannot seed a user for it" % role, file=sys.stderr)
        sys.exit(1)

users, lines = [], []
for username, role, desc in TIERS:
    pw = password()
    users.append({
        "username": username,
        "enabled": True,
        "emailVerified": True,
        "email": "%s@guardian.invalid" % username,
        "firstName": username.split("-")[1].capitalize(),
        "lastName": "(test)",
        # No CONFIGURE_TOTP. The realm makes it a default action for accounts
        # created after import, and leaving it on here would mean enrolling four
        # authenticators before the tiers could be compared at all. It is the one
        # control these accounts do not satisfy, which is why they are refused in
        # brokered mode and shouted about at the end of this block.
        "requiredActions": [],
        "credentials": [{"type": "password", "value": pw, "temporary": False}],
        # One role each. The composites confer the tiers below, so an account
        # granted two of these would be saying something the model does not mean
        # -- and would hide a broken hierarchy rather than expose it.
        "realmRoles": [role],
    })
    lines.append("# %s -- %s" % (role, desc))
    lines.append("%s_PASSWORD=%s" % (username.upper().replace("-", "_"), pw))

realm["users"] = users

with open(realm_path, "w", encoding="utf-8") as fh:
    json.dump(realm, fh, indent=2)
    fh.write("\n")

with open(secrets_path, "w", encoding="utf-8") as fh:
    fh.write("# Seeded by setup.sh --seed-test-users. Test accounts for a standalone\n")
    fh.write("# dev deployment; delete them before an assessment sees this stack.\n")
    fh.write("# Each holds ONE Keycloak realm role -- the composites supply the\n")
    fh.write("# tiers below it, which is the thing worth checking by hand.\n\n")
    fh.write("\n".join(lines) + "\n")
SEEDPY

  chmod 600 "$RUNTIME/realms/${REALM_TEMPLATE}"
  chmod 400 "${SECRETS}/test-users.env"
  info "seeded test-admin, test-manager, test-auditor, test-user"
  info "passwords in ./secrets/test-users.env"
  warn "these accounts skip the realm's CONFIGURE_TOTP policy -- never accredit a deployment carrying them"
  warn "a Keycloak that has already imported its realm will ignore them; see docs/deployment.md#upgrades"
fi

# --------------------------------------------------------------------------
# The realm credential
# --------------------------------------------------------------------------
#
# One base64 artifact, fed in once. It carries this deployment's own realm root
# -- the private half -- the delegation proving that root was blessed, and where
# to come back for a fresh one. With it this guardian admits its own machines and
# delegates its own sub-realms, offline, at whatever lifetime it chooses, and
# never asks anybody about any of them.
#
# It is written to ./secrets/ rather than uploaded to a running API, and that is
# deliberate: the material in it is a realm root seed, and a deployment step that
# writes it once is a smaller surface than a route accepting it over HTTP for the
# life of the deployment. The API reads the file at boot, seals the seed into
# Postgres, and never returns it.
#
# **A guardian with no credential still runs.** The stack comes up, Keycloak
# authenticates, the UI serves, and everything that would mint or renew something
# refuses with a reason. Stand it up first and feed it a credential second.
step "Realm credential"

# Declared unconditionally so compose can name the secret on a deployment that
# has not been given one. An empty file reads as "none" rather than as a parse
# failure -- see api/src/config/guardian.config.ts.
if [ ! -f "${SECRETS}/guardian_credential" ]; then
  : > "${SECRETS}/guardian_credential"
  chmod 444 "${SECRETS}/guardian_credential"
fi

if [ -n "$CREDENTIAL" ]; then
  # Validated here rather than at the API's first boot. An operator running this
  # is present to read a message; a container restarting every five seconds is
  # not a diagnosis.
  #
  # formatVersion and kind are compared for EQUALITY and refused on mismatch,
  # which is the rule anchor's own loader applies. `kind` matters more than it
  # looks: a realm manifest and an anchor manifest are both base64 of JSON
  # holding a private key, so handing over the wrong one is indistinguishable at
  # a glance -- and an anchor manifest ingested here would report thirty missing
  # fields rather than the one true thing.
  if ! SUMMARY="$(python3 - "$CREDENTIAL" <<'PYEOF'
import base64, json, sys

path = sys.argv[1]
raw = open(path, 'rb').read().decode('utf-8', 'replace').strip()

if raw.startswith('{'):
    text = raw
else:
    try:
        text = base64.b64decode(''.join(raw.split()), validate=True).decode('utf-8')
    except Exception as exc:
        sys.exit(f'{path} is neither base64 nor JSON: {exc}')

try:
    doc = json.loads(text)
except Exception as exc:
    sys.exit(f'{path} is not a JSON document: {exc}')

if doc.get('formatVersion') != 1:
    sys.exit(
        f"{path} is format version {doc.get('formatVersion')!r} and this guardian "
        'understands 1. The two sides change together: download the credential '
        'again against a build that knows this version, or upgrade this one.')

if doc.get('kind') != 'realm':
    sys.exit(
        f"{path} is a {doc.get('kind')!r} manifest and this guardian needs a "
        "'realm' one. An 'anchor' manifest starts a single machine; a 'realm' "
        'manifest is what mints them. Both are base64 of JSON holding a private '
        'key, so check which file was downloaded.')

required = ['guardianId', 'guardianName', 'tier', 'realmId', 'genesis', 'parent',
            'pub', 'key', 'renewalUrl', 'renewalToken', 'issuedAt']
missing = [f for f in required if not doc.get(f)]
if missing:
    sys.exit(f"{path} is missing: {', '.join(missing)}. That is usually a "
             'truncated download or the wrong file entirely.')

if not doc.get('chain') or not doc.get('notAfter'):
    sys.exit(f'{path} carries no delegation chain. Without one this guardian '
             'cannot verify where its realm sits and cannot issue anything.')

tier = doc['tier']
print('|'.join([
    doc['guardianName'], tier, doc['realmId'],
    str({'tier0': 0, 'tier1': 0, 'tier2': 1, 'tier3': 2}.get(tier, '?')),
    doc['notAfter'],
]))
PYEOF
  )"; then
    die "the realm credential was refused"
  fi

  GUARDIAN_NAME="$(printf '%s' "$SUMMARY" | cut -d'|' -f1)"
  GUARDIAN_TIER="$(printf '%s' "$SUMMARY" | cut -d'|' -f2)"
  GUARDIAN_REALM="$(printf '%s' "$SUMMARY" | cut -d'|' -f3)"
  GUARDIAN_PATHLEN="$(printf '%s' "$SUMMARY" | cut -d'|' -f4)"
  GUARDIAN_NOTAFTER="$(printf '%s' "$SUMMARY" | cut -d'|' -f5)"

  install -m 444 "$CREDENTIAL" "${SECRETS}/guardian_credential"

  info "guardian     ${GUARDIAN_NAME}"
  info "tier         ${GUARDIAN_TIER}"
  info "realm        ${GUARDIAN_REALM}"
  info "delegation   until ${GUARDIAN_NOTAFTER}"

  # Said at setup rather than discovered when an operator has already designed a
  # tree they cannot build. A pathLen of 0 is the common case, not an edge one.
  if [ "$GUARDIAN_PATHLEN" = "0" ]; then
    warn "tier ${GUARDIAN_TIER} is delegated with pathLen 0: this guardian may admit machines and delegate no further, so SUB-REALMS ARE NOT AVAILABLE. Every node lives in the guardian realm itself, which means every node can exchange data with every other. Separating them needs a tier that buys a level of delegation."
  fi
else
  skip "realm credential (none given; nothing can be minted until one is)"
fi

# --------------------------------------------------------------------------
# Anchor binaries
# --------------------------------------------------------------------------
#
# Given, never built here. `make release` in the anchor repository produces them
# -- garbled, with the genesis realm compiled into anchord -- and they are copied
# into ./bin before the API image is built. docker-compose.yml declares ./bin as
# a named build context so the image can take them without widening the primary
# one to this directory, which would sweep ./secrets into every build upload.
#
# Checked here rather than at `docker compose build`, where the failure is a COPY
# that cannot resolve a context and says nothing about what is missing.
step "Anchor binaries"

ANCHOR_BIN_MISSING=0
for binary in anchord-linux-amd64 anchorctl-linux-amd64; do
  if [ ! -f "${ROOT}/bin/${binary}" ]; then
    warn "bin/${binary} is missing"
    ANCHOR_BIN_MISSING=1
  fi
done

if [ "$ANCHOR_BIN_MISSING" = "1" ]; then
  die "The API image supervises anchord and cannot be built without it. Copy the linux/amd64 pair from the anchor repository's release output into ./bin. anchorctl must be the LOCKDOWN build -- an unrestricted anchoradmin renamed would ship a realm-root minting tool into this deployment, and the image build refuses one that has a 'root' command."
fi

info "anchord      $(du -h "${ROOT}/bin/anchord-linux-amd64" | cut -f1)"
info "anchorctl    $(du -h "${ROOT}/bin/anchorctl-linux-amd64" | cut -f1)"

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

# Read off the configured base and written into .env, because compose reads it in
# two places now and both fail in ways nobody notices.
#
# `node` is uid 1000 in the stock image and 10001 in the FIPS one. The app's
# cache tmpfs owned by the wrong uid fails every Next.js cache write silently --
# serving does not depend on it, so the healthcheck stays green. The collector
# runs as this uid to read a 0600 credential file the API wrote, and gets that
# one wrong loudly: it exits at startup on a file that is there.
#
# **Exporting it is not enough**, which is what this used to do. compose reads
# .env, and this shell exits before the operator runs `docker compose up` -- so
# an exported value reached nothing and the default of 1000 applied, silently
# wrong on a FIPS deployment.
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

# env_del KEY... -- drops keys an earlier layout of this stack used.
env_del() {
  python3 - "${ROOT}/.env" "$@" <<'ENVDEL'
import sys

path, keys = sys.argv[1], sys.argv[2:]
lines = open(path, encoding="utf-8").read().splitlines()
kept = [l for l in lines if not any(l.startswith(k + "=") for k in keys)]
open(path, "w", encoding="utf-8").write("\n".join(kept) + "\n")
ENVDEL
}

PRIOR_HOST="$(prior GUARDIAN_HOST)"
# The app's address as the last run left it -- under its old name, too.
PRIOR_APP_URL="$(prior GUARDIAN_APP_URL | grep . || prior GUARDIAN_PUBLIC_URL)"

if [ -s "${ROOT}/.env" ]; then
  # The answers are this run's to write; everything else in .env is the
  # operator's, and left alone.
  if grep -q '^GUARDIAN_PORT=' "${ROOT}/.env"; then
    # The layout before caddy: every service had its own port, and
    # GUARDIAN_BIND_ADDR held the app to loopback. It binds caddy's 443
    # now, which nodes must reach, so the old value is not carried over.
    env_del GUARDIAN_PUBLIC_URL GUARDIAN_PORT GUARDIAN_BIND_ADDR KEYCLOAK_BIND_ADDR \
      KEYCLOAK_PORT KC_PROXY_HEADERS API_BIND_ADDR API_PORT OTLP_BIND_ADDR OTLP_PORT
    info "dropped the per-service ports of the layout before caddy from .env"
  fi
  env_put GUARDIAN_PROFILE "$PROFILE" set "" || true
  env_put GUARDIAN_MODE "$MODE" set "" || true
  env_put KC_IMPORT_REALM_FILE "$REALM_TEMPLATE" set "" || true
  env_put GUARDIAN_HOST "$HOST" set "The one address operators and nodes use." || true
  env_put GUARDIAN_TLS "$TLS_MODE" set "Where caddy's certificate comes from: internal | own | acme." || true
  env_put GUARDIAN_ACME_EMAIL "$ACME_EMAIL" set "" || true
  env_put GUARDIAN_APP_URL "$GUARDIAN_APP_URL" set "" || true
  env_put GUARDIAN_API_URL "$GUARDIAN_API_URL" set "" || true
  env_put KEYCLOAK_PUBLIC_URL "$KEYCLOAK_PUBLIC_URL" set "" || true
  env_put GUARDIAN_OTLP_ENDPOINT "$OTLP_ENDPOINT" set "" || true
  env_put GUARDIAN_BIND_ADDR 0.0.0.0 default \
    "The host address caddy's 443 is published on. Nodes must reach it." || true
  for key in "${!AGENCY[@]}"; do
    env_put "$key" "${AGENCY[$key]}" set "" || true
  done
  info "updated .env"
else
  cat > "${ROOT}/.env" <<EOF
# Generated by setup.sh. Safe to edit and re-run setup.sh, which rewrites only
# the answers it asked for and leaves everything else here alone.
# Contains no secrets -- those live in ./secrets/ as 0400 files.

GUARDIAN_PROFILE=${PROFILE}
GUARDIAN_MODE=${MODE}
KC_IMPORT_REALM_FILE=${REALM_TEMPLATE}

# --- The address -----------------------------------------------------------

# The one address operators' browsers and every node use. caddy answers on it at
# 443 -- the only port this stack publishes -- and routes by path: the app at
# /, Keycloak at /auth, the node renewal route and OTLP alongside.
#
# It need not be public, but the browser and the nodes have to use exactly this
# address: Keycloak's redirect URIs and issuer, and the renewalUrl in every
# manifest, are built from it. Changing it means re-importing the Keycloak realm
# and re-issuing every manifest.
GUARDIAN_HOST=${HOST}

# Where caddy's certificate comes from: internal (this stack's CA -- browsers and
# nodes trust secrets/tls/ca-public/ca.crt), own (installed by setup.sh), or acme.
GUARDIAN_TLS=${TLS_MODE}
GUARDIAN_ACME_EMAIL=${ACME_EMAIL}

# Derived from GUARDIAN_HOST; kept separate because different services read them.
#   GUARDIAN_APP_URL     the app -- Keycloak's redirect URIs
#   GUARDIAN_API_URL     the renewalUrl in every manifest
#   KEYCLOAK_PUBLIC_URL  the issuer in every token
GUARDIAN_APP_URL=${GUARDIAN_APP_URL}
GUARDIAN_API_URL=${GUARDIAN_API_URL}
KEYCLOAK_PUBLIC_URL=${KEYCLOAK_PUBLIC_URL}

# The host address caddy's 443 is published on. 0.0.0.0 because nodes renew and
# export there; whether that means the internet or one private network is the
# host firewall's decision -- see docs/deployment.md.
GUARDIAN_BIND_ADDR=0.0.0.0

KC_BOOTSTRAP_ADMIN_USERNAME=bootstrap-admin
KC_LOG_LEVEL=info

# FIPS is opt-in. The default builds on any host; set the line below and run
# ./build-node-fips.sh to opt in. See docs/fips.md.
#
#   NODE_BASE=guardian/node-fips:24.19.0
NODE_BASE=node:24-bookworm-slim

# --- The overlay -----------------------------------------------------------

# Where nodes send telemetry: GUARDIAN_HOST:443, which caddy forwards to the
# collector. Empty turns export off in every manifest issued.
GUARDIAN_OTLP_ENDPOINT=${OTLP_ENDPOINT}
GUARDIAN_OTLP_INSECURE=false

# How long a node credential is signed for, which is the revocation latency and
# the only dial on it: revocation here is expiry plus refusing to renew. At most
# 90 -- this guardian's ceiling, since anchor no longer caps a lifetime.
GUARDIAN_NODE_CREDENTIAL_DAYS=30

# How long a sub-realm delegation is signed for, and how early both kinds of
# renewal are attempted. The delegation window is deliberately longer than the
# node window: node credentials are clamped to their realm's delegation, so a
# shorter one here would silently shorten every credential beneath it.
GUARDIAN_DELEGATION_DAYS=90
GUARDIAN_RENEWAL_LEAD_DAYS=14
$(for key in "${!AGENCY[@]}"; do printf '%s=%s\n' "$key" "${AGENCY[$key]}"; done)
EOF
  chmod 600 "${ROOT}/.env"
  info "wrote .env"
fi

if [ -n "$NODE_UID" ]; then
  env_put NODE_UID "$NODE_UID" set \
    "The uid 'node' has in the configured base image. The app's cache mount and the collector both need it -- see docker-compose.yml." || true
fi

# Nodes renew against the address their manifest names, so a new one strands
# every node already out there until it is given a fresh manifest.
if [ -n "$PRIOR_HOST" ] && [ "$PRIOR_HOST" != "$HOST" ]; then
  warn "the address changed from ${PRIOR_HOST} to ${HOST}. Nodes commissioned before now renew against ${PRIOR_HOST}; download each one's manifest again from the app and re-enrol it."
fi

# --------------------------------------------------------------------------
# start
# --------------------------------------------------------------------------

# Keycloak reads its realm once, on first start, so an address that changes
# afterwards leaves the app's client naming the old one, and sign-in fails
# with "invalid redirect_uri". The client's URLs are the only part of the realm
# that names the address -- Keycloak's own comes from KC_HOSTNAME -- so they are
# re-pointed in place through the admin CLI, as the bootstrap admin. Its password
# reaches the container through the environment, never a command line.
#
# Realms imported before this stack moved behind caddy also carry a frontendUrl
# attribute, which overrides KC_HOSTNAME and sends the sign-in form to the old
# address. The templates no longer set it; where one is left, it is corrected.
#
# kcadm cannot read the BCFKS truststore (it does not register BC-FIPS), which
# is why setup emits a PKCS12 copy holding only the CA certificate.
repoint_app_client() {
  (cd "$ROOT" \
    && KC_PW="$(cat "${SECRETS}/keycloak_bootstrap_password")" \
       KC_TS="$(cat "${SECRETS}/keycloak_truststore_password")" \
       KC_ADMIN="${KC_BOOTSTRAP_ADMIN_USERNAME:-bootstrap-admin}" \
       APP_URL="$GUARDIAN_APP_URL" KC_URL="$KEYCLOAK_PUBLIC_URL" \
       docker compose exec -T -e KC_PW -e KC_TS -e KC_ADMIN -e APP_URL -e KC_URL keycloak bash -s) <<'KCADM'
set -euo pipefail
kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
trap 'rm -f /tmp/kcadm.config' EXIT
kc config truststore --trustpass "$KC_TS" /opt/keycloak/tls/truststore.p12 >/dev/null
kc config credentials --server https://localhost:8443/auth --realm master \
  --user "$KC_ADMIN" --password "$KC_PW" >/dev/null
changed=unchanged
frontend="$(kc get realms/guardian --fields 'attributes(frontendUrl)' | sed -n 's/.*"frontendUrl" : "\(.*\)".*/\1/p')"
if [ -n "$frontend" ] && [ "$frontend" != "$KC_URL" ]; then
  kc update realms/guardian -s "attributes.frontendUrl=${KC_URL}" >/dev/null
  changed=updated
fi
id="$(kc get clients -r guardian -q clientId=guardian-app --fields id --format csv --noquotes)"
[ -n "$id" ]
if [ "$(kc get "clients/${id}" -r guardian --fields rootUrl --format csv --noquotes)" = "$APP_URL" ]; then
  echo "$changed"
  exit 0
fi
kc update "clients/${id}" -r guardian \
  -s "rootUrl=${APP_URL}" \
  -s "redirectUris=[\"${APP_URL}/api/auth/callback/*\"]" \
  -s "webOrigins=[\"${APP_URL}\"]" \
  -s "attributes.\"post.logout.redirect.uris\"=${APP_URL}/*" >/dev/null
echo updated
KCADM
}

APP_URL_MOVED=0
if [ -n "$PRIOR_APP_URL" ] && [ "$PRIOR_APP_URL" != "$GUARDIAN_APP_URL" ]; then
  APP_URL_MOVED=1
fi

if [ "$START" -eq 1 ]; then
  step "Starting the stack"
  info "building the images and starting every service -- the first run takes several minutes"
  (cd "$ROOT" && docker compose up -d --build --remove-orphans --wait --wait-timeout 900) \
    || die "the stack did not come up healthy. See: docker compose ps; docker compose logs <service>"
  info "every service is up"

  # Checked against Keycloak itself rather than the last .env, which a run that
  # failed after writing it would have already moved on. Quiet when the bootstrap
  # admin is gone and nothing moved: then there is nothing to re-point.
  if REPOINT="$(repoint_app_client 2>/dev/null)"; then
    [ "$REPOINT" = updated ] && info "re-pointed Keycloak's realm and guardian-app client at https://${HOST}"
  elif [ "$APP_URL_MOVED" -eq 1 ]; then
    warn "could not re-point Keycloak's guardian-app client at ${GUARDIAN_APP_URL} -- usually because the bootstrap admin has been disabled, as it should be. In Keycloak's admin console, realm guardian, Clients, guardian-app: set Root URL to ${GUARDIAN_APP_URL}, Valid redirect URIs to ${GUARDIAN_APP_URL}/api/auth/callback/*, Valid post logout redirect URIs to ${GUARDIAN_APP_URL}/*, and Web origins to ${GUARDIAN_APP_URL}."
  fi
elif [ "$APP_URL_MOVED" -eq 1 ]; then
  warn "the app moved from ${PRIOR_APP_URL} to ${GUARDIAN_APP_URL}. Keycloak's client still names the old address; run setup again without --no-start and it is re-pointed once the stack is up."
fi

# --------------------------------------------------------------------------
# summary
# --------------------------------------------------------------------------
cat <<EOF

${B}$([ "$START" -eq 1 ] && echo "Guardian is running." || echo "Setup complete.")${N}

  address     https://${HOST}
  profile     ${PROFILE} (${MODE})
  credential  $([ -s "${SECRETS}/guardian_credential" ] && echo "installed${GUARDIAN_NAME:+ -- ${GUARDIAN_NAME} at ${GUARDIAN_TIER}}" || echo "none -- put the .cred file here and run setup again")
  certificate ${TLS_MODE}
  telemetry   $([ -n "$OTLP_ENDPOINT" ] && echo "${OTLP_ENDPOINT}" || echo "off in every manifest")
  secrets     ./secrets/ (0400, gitignored)
  operators   $([ "$SEED_TEST_USERS" = "1" ] && echo "test-admin / test-manager / test-auditor / test-user -- passwords in ./secrets/test-users.env${N}${Y} NOT FOR AN ACCREDITED DEPLOYMENT${N}" || echo "none seeded by this run -- they are made in Keycloak (step 3)")

${B}Next${N}
$([ "$START" -eq 1 ] || printf '\n  0. Start it:  docker compose up -d --build --wait\n')
  1. Open https://${HOST} -- the app. Keycloak is at /auth on the same address.
$([ "$TLS_MODE" = internal ] && printf '\n     The certificate is from this stack'"'"'s own CA. Install\n     secrets/tls/ca-public/ca.crt as trusted on operators'"'"' machines and on every\n     node, or browsers warn and nodes refuse to renew.\n')
  2. Sign in to https://${HOST}/auth/admin as
     '${KC_BOOTSTRAP_ADMIN_USERNAME:-bootstrap-admin}'. The password is in
     ./secrets/keycloak_bootstrap_password. It is not printed here, because
     terminal scrollback, session recordings and CI logs all keep it.

${Y}  3. Rotate immediately.${N} The bootstrap admin is a setup artefact, not the
     break-glass account. Create the documented break-glass admin and the
     operators, verify you can sign in as it, then disable the bootstrap
     account. See docs/identity.md.

${D}  This deployment assumes the host provides FIPS mode, encrypted volumes, time
  sync, and log shipping. Those are prerequisites, not defaults -- confirm them
  against docs/deployment.md before treating this as accredited.${N}

EOF
