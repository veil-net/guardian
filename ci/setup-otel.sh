#!/usr/bin/env bash
#
# Verifies how setup.sh validates ingress/TLS combinations and derives
# GUARDIAN_OTLP_ENDPOINT and GUARDIAN_OTLP_CA_FILE, and how its check that
# Cloudflare passes OTLP/gRPC through the tunnel reads each answer:
#
#   ci/setup-otel.sh
#
# Runs setup.sh in an isolated scratch copy with stubbed docker, stopping right
# after preflight / settings validation (by omitting secrets/guardian_credential
# only when testing refusal, or stopping at the secrets/TLS boundary with a
# stubbed docker that exits early after secrets/.env is derived).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Generate a self-signed test CA + leaf cert for GUARDIAN_TLS=own tests (local only).
mkdir -p "$WORK/certs"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes \
  -keyout "$WORK/certs/ca.key" -out "$WORK/certs/ca.crt" -days 365 \
  -subj "/CN=Test Enterprise CA" -addext "basicConstraints=critical,CA:TRUE" >/dev/null 2>&1
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes \
  -keyout "$WORK/certs/server.key" -out "$WORK/certs/server.csr" \
  -subj "/CN=guardian.example.gov" >/dev/null 2>&1
openssl x509 -req -in "$WORK/certs/server.csr" \
  -CA "$WORK/certs/ca.crt" -CAkey "$WORK/certs/ca.key" -CAcreateserial \
  -out "$WORK/certs/server.crt" -days 365 \
  -extfile <(printf 'subjectAltName=DNS:guardian.example.gov\n') >/dev/null 2>&1
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes \
  -keyout "$WORK/certs/loopback.key" -out "$WORK/certs/loopback.csr" \
  -subj "/CN=127.0.0.1" >/dev/null 2>&1
openssl x509 -req -in "$WORK/certs/loopback.csr" \
  -CA "$WORK/certs/ca.crt" -CAkey "$WORK/certs/ca.key" -CAcreateserial \
  -out "$WORK/certs/loopback.crt" -days 365 \
  -extfile <(printf 'subjectAltName=IP:127.0.0.1\n') >/dev/null 2>&1
printf 'not a pem cert\n' > "$WORK/certs/bad.pem"

# Valid shape for secrets/cloudflared_token (base64 JSON with a, t, s).
VALID_CF_TOKEN="$(python3 -c 'import base64,json; print(base64.b64encode(json.dumps({"a":"acct","t":"tun","s":"sec"}).encode()).decode())')"

# Stub docker so setup.sh reaches the secrets/.env derivation step and then exits
# before touching real Docker volumes or images.
mkdir "$WORK/bin"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  info) exit 0 ;;
  compose)
    if [ "${2:-}" = "version" ]; then echo "Docker Compose version v2.30.0"; exit 0; fi
    if [ "${2:-}" = "config" ]; then exit 0; fi
    exit 99 ;;
  image) exit 1 ;;
  volume|run) exit 99 ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$WORK/bin/docker"

failed=0

apply_env_overrides() {
  python3 - "$1" "$2" <<'PY'
import sys
path, extra = sys.argv[1], sys.argv[2]
overrides = {}
for line in extra.splitlines():
    if "=" in line:
        k, v = line.split("=", 1)
        overrides[k.strip()] = v.strip()
lines = open(path, encoding="utf-8").read().splitlines()
out, seen = [], set()
for line in lines:
    k = line.split("=", 1)[0] if "=" in line else ""
    if k in overrides:
        out.append(f"{k}={overrides[k]}")
        seen.add(k)
    else:
        out.append(line)
for k, v in overrides.items():
    if k not in seen:
        out.append(f"{k}={v}")
open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY
}

run_case() {
  local name="$1" env_extra="$2" mode="$3" want_ep="$4" want_ca="$5" want_err="${6:-}"
  local tree="$WORK/tree"
  rm -rf "$tree"
  mkdir -p "$tree/secrets" "$tree/api" "$tree/keycloak/realms"
  : > "$tree/api/Dockerfile"
  cp "$ROOT/setup.sh" "$ROOT/.env.example" "$tree/"
  ln -s "$ROOT/profiles" "$tree/profiles"
  cp "$ROOT/ci/tree/guardian.credentials" "$tree/secrets/guardian_credential"
  cp "$ROOT/docker-compose.yml" "$tree/"
  if [ "$mode" = cloudflare ]; then
    printf '%s\n' "$VALID_CF_TOKEN" > "$tree/secrets/cloudflared_token"
  fi

  apply_env_overrides "$tree/.env.example" "$env_extra"

  local out
  out="$(PATH="$WORK/bin:$PATH" bash "$tree/setup.sh" --no-start --conflux "$ROOT/ci/setup-channel.sh" 2>&1 || true)"

  if [ -n "$want_err" ]; then
    if grep -qF -- "$want_err" <<<"$out"; then
      echo "ok    ${name}"
    else
      echo "FAIL  ${name}: expected error containing \"${want_err}\", got:"
      sed 's/^/        /' <<<"$out" | tail -n 30
      failed=1
    fi
    return
  fi

  if [ ! -f "$tree/secrets/.env" ]; then
    echo "FAIL  ${name}: secrets/.env was not written; output:"
    sed 's/^/        /' <<<"$out" | tail -n 30
    failed=1
    return
  fi

  local got_ep got_ca
  got_ep="$(sed -n 's/^GUARDIAN_OTLP_ENDPOINT=//p' "$tree/secrets/.env" | tail -n 1)"
  got_ca="$(sed -n 's/^GUARDIAN_OTLP_CA_FILE=//p' "$tree/secrets/.env" | tail -n 1)"
  if [ "$got_ep" = "$want_ep" ] && [ "$got_ca" = "$want_ca" ]; then
    if [ "$want_ca" = "/srv/app/tls/edge-ca.crt" ] && [ ! -s "$tree/secrets/tls/ca-public/edge-ca.crt" ]; then
      echo "FAIL  ${name}: expected secrets/tls/ca-public/edge-ca.crt to be installed"
      failed=1
      return
    fi
    echo "ok    ${name} (endpoint=${got_ep}, ca=${got_ca:-<empty>})"
  else
    echo "FAIL  ${name}: got endpoint='${got_ep}' ca='${got_ca}', want endpoint='${want_ep}' ca='${want_ca}'"
    failed=1
  fi
}

run_case "cloudflare without GUARDIAN_HOST_IP and with loopback bind uses DNS:443 and empty CA" \
  $'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=cloudflare\nGUARDIAN_TLS=internal\nGUARDIAN_BIND_ADDR=127.0.0.1' \
  cloudflare "guardian.example.gov:443" ""

run_case "cloudflare with optional GUARDIAN_HOST_IP still uses DNS:443 and empty CA" \
  $'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_HOST_IP=203.0.113.10\nGUARDIAN_INGRESS=cloudflare\nGUARDIAN_TLS=internal' \
  cloudflare "guardian.example.gov:443" ""

run_case "direct + internal uses DNS:443 and stack CA" \
  $'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=internal' \
  direct "guardian.example.gov:443" "/srv/app/tls/ca.crt"

run_case "direct + acme uses DNS:443 and empty CA" \
  $'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=acme\nGUARDIAN_ACME_EMAIL=ops@example.gov' \
  direct "guardian.example.gov:443" ""

run_case "direct + own without GUARDIAN_TLS_CA uses DNS:443 and empty CA" \
  "$(printf 'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=own\nGUARDIAN_TLS_CERT=%s\nGUARDIAN_TLS_KEY=%s' "$WORK/certs/server.crt" "$WORK/certs/server.key")" \
  direct "guardian.example.gov:443" ""

run_case "direct + own with GUARDIAN_TLS_CA uses DNS:443 and edge-ca.crt" \
  "$(printf 'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=own\nGUARDIAN_TLS_CERT=%s\nGUARDIAN_TLS_KEY=%s\nGUARDIAN_TLS_CA=%s' "$WORK/certs/server.crt" "$WORK/certs/server.key" "$WORK/certs/ca.crt")" \
  direct "guardian.example.gov:443" "/srv/app/tls/edge-ca.crt"

run_case "direct + own with invalid GUARDIAN_TLS_CA is refused" \
  "$(printf 'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=own\nGUARDIAN_TLS_CERT=%s\nGUARDIAN_TLS_KEY=%s\nGUARDIAN_TLS_CA=%s' "$WORK/certs/server.crt" "$WORK/certs/server.key" "$WORK/certs/bad.pem")" \
  direct "" "" "GUARDIAN_TLS_CA"

run_case "direct + own with non-CA leaf cert in GUARDIAN_TLS_CA is refused" \
  "$(printf 'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=own\nGUARDIAN_TLS_CERT=%s\nGUARDIAN_TLS_KEY=%s\nGUARDIAN_TLS_CA=%s' "$WORK/certs/server.crt" "$WORK/certs/server.key" "$WORK/certs/server.crt")" \
  direct "" "" "CA:TRUE"

run_case "direct + own with GUARDIAN_HOST=127.0.0.1 accepts IP:127.0.0.1 SAN" \
  "$(printf 'GUARDIAN_HOST=127.0.0.1\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=own\nGUARDIAN_TLS_CERT=%s\nGUARDIAN_TLS_KEY=%s' "$WORK/certs/loopback.crt" "$WORK/certs/loopback.key")" \
  direct "127.0.0.1:443" ""

run_case "invalid GUARDIAN_REPORT_MARKING is refused in preflight" \
  $'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=internal\nGUARDIAN_REPORT_MARKING=BAD<MARKING' \
  direct "" "" "GUARDIAN_REPORT_MARKING"

# Verify backup-restore preservation and explicit clearing of GUARDIAN_TLS_CA
run_ca_lifecycle() {
  local tree="$WORK/tree-lifecycle"
  rm -rf "$tree"
  mkdir -p "$tree/secrets" "$tree/api" "$tree/keycloak/realms"
  : > "$tree/api/Dockerfile"
  cp "$ROOT/setup.sh" "$ROOT/.env.example" "$tree/"
  ln -s "$ROOT/profiles" "$tree/profiles"
  cp "$ROOT/ci/tree/guardian.credentials" "$tree/secrets/guardian_credential"
  cp "$ROOT/docker-compose.yml" "$tree/"
  local ca_copy="$WORK/certs/ephemeral-ca.crt"
  cp "$WORK/certs/ca.crt" "$ca_copy"

  apply_env_overrides "$tree/.env.example" "$(printf 'GUARDIAN_HOST=guardian.example.gov\nGUARDIAN_INGRESS=direct\nGUARDIAN_TLS=own\nGUARDIAN_TLS_CERT=%s\nGUARDIAN_TLS_KEY=%s\nGUARDIAN_TLS_CA=%s' "$WORK/certs/server.crt" "$WORK/certs/server.key" "$ca_copy")"
  PATH="$WORK/bin:$PATH" bash "$tree/setup.sh" --no-start --conflux "$ROOT/ci/setup-channel.sh" >/dev/null 2>&1 || true
  rm -f "$ca_copy"

  # Re-run after source file is gone (backup-restore): edge-ca.crt stays installed
  PATH="$WORK/bin:$PATH" bash "$tree/setup.sh" --no-start --conflux "$ROOT/ci/setup-channel.sh" >/dev/null 2>&1 || true
  local got_ca
  got_ca="$(sed -n 's/^GUARDIAN_OTLP_CA_FILE=//p' "$tree/secrets/.env" | tail -n 1)"
  if [ "$got_ca" = "/srv/app/tls/edge-ca.crt" ] && [ -s "$tree/secrets/tls/ca-public/edge-ca.crt" ]; then
    echo "ok    direct + own backup-restore preserves existing edge-ca.crt when source file is absent"
  else
    echo "FAIL  direct + own backup-restore: got ca='${got_ca}'"
    failed=1
  fi

  # Re-run with explicit GUARDIAN_TLS_CA= in secrets/.env: removes edge-ca.crt and clears GUARDIAN_OTLP_CA_FILE
  sed -i 's|^GUARDIAN_TLS_CA=.*|GUARDIAN_TLS_CA=|' "$tree/secrets/.env"
  PATH="$WORK/bin:$PATH" bash "$tree/setup.sh" --no-start --conflux "$ROOT/ci/setup-channel.sh" >/dev/null 2>&1 || true
  got_ca="$(sed -n 's/^GUARDIAN_OTLP_CA_FILE=//p' "$tree/secrets/.env" | tail -n 1)"
  if [ -z "$got_ca" ] && [ ! -e "$tree/secrets/tls/ca-public/edge-ca.crt" ]; then
    echo "ok    direct + own explicit empty GUARDIAN_TLS_CA removes edge-ca.crt and clears CA"
  else
    echo "FAIL  direct + own explicit clear: got ca='${got_ca}', exists=$(test -e "$tree/secrets/tls/ca-public/edge-ca.crt" && echo yes || echo no)"
    failed=1
  fi
}
run_ca_lifecycle

# The check setup.sh makes once a Cloudflare-mode stack is up (#68): what each
# answer from https://GUARDIAN_HOST says about OTLP/gRPC through the tunnel. The
# function is taken from setup.sh as it is and run under set -e, with a curl
# that keeps its arguments and gives canned answers as real curl writes them
# (CRLF headers, then the -w line), and a sleep that does not wait.
run_tunnel_grpc() {
  # name, the line its output must hold, curl's features, then one answer per call (the last repeats).
  local name="$1" want="$2" features="$3" dir="$WORK/grpc" i=0
  shift 3
  rm -rf "$dir" && mkdir -p "$dir/bin"
  for a in "$@"; do i=$((i + 1)); printf '%s' "$a" | sed 's/$/\r/; s/^\(@@ .*\)\r$/\1/' > "$dir/answer.$i"; done
  cat > "$dir/bin/curl" <<STUB
#!/usr/bin/env bash
if [ "\${1:-}" = -V ]; then printf 'curl 8.0.0\nFeatures: SSL %s\n' "${features}"; exit 0; fi
printf '%s\n' "\$@" > "$dir/args"
n=\$((\$(cat "$dir/calls" 2>/dev/null || echo 0) + 1)); echo "\$n" > "$dir/calls"
[ -f "$dir/answer.\$n" ] || n=$i
cat "$dir/answer.\$n"
STUB
  chmod +x "$dir/bin/curl"
  local out
  # Outside `||` and with errexit off here, so the set -e inside holds: on the
  # left of `||`, bash ignores errexit in the substitution whatever it says.
  set +e
  out="$(
    set -euo pipefail
    info() { printf 'info %s\n' "$*"; }
    warn() { printf 'warn %s\n' "$*"; }
    # Each pause moves the clock as a real one would, by PAUSE_TICK seconds.
    sleep() { SECONDS=$((SECONDS + ${PAUSE_TICK:-0})); }
    eval "$(sed -n '/^check_tunnel_grpc() {/,/^}/p' "$ROOT/setup.sh")"
    PATH="$dir/bin:$PATH" check_tunnel_grpc guardian.example.gov 2>&1
    echo "returned $?"
  )"
  set -e
  if grep -qF -- "$want" <<<"$out" && grep -qx 'returned 0' <<<"$out"; then
    echo "ok    ${name}"
  else
    echo "FAIL  ${name}: expected \"${want}\", got: ${out}"
    failed=1
  fi
}
CF_403=$'HTTP/2 403\nserver: cloudflare\ncf-ray: 1-SYD\n\n@@ 403 2'
CF_PASS=$'HTTP/2 200\nserver: cloudflare\ncf-ray: 1-SYD\ncontent-type: application/grpc\ngrpc-status: 16\n\n@@ 200 2'
CONNECT=$'HTTP/1.1 200 Connection Established\n\n'
run_tunnel_grpc "cloudflare: the edge's own 403 says to turn gRPC on for the zone" \
  "Most likely the zone's gRPC is off" HTTP2 "$CF_403"
run_tunnel_grpc "cloudflare: the collector's gRPC refusal through Cloudflare says the way is open" \
  "info Cloudflare passes OTLP/gRPC" HTTP2 "$CF_PASS"
# What is asked: gRPC's content type, over HTTP/2, at the collector's metrics service.
if grep -qx -- --http2 "$WORK/grpc/args" && grep -qx 'content-type: application/grpc' "$WORK/grpc/args" \
  && grep -qx 'https://guardian.example.gov/opentelemetry.proto.collector.metrics.v1.MetricsService/Export' "$WORK/grpc/args" \
  && grep -qF '%{http_code} %{http_version}' "$WORK/grpc/args"; then
  echo "ok    cloudflare: asked as a node asks, over HTTP/2, with gRPC's content type"
else
  echo "FAIL  cloudflare: curl was asked: $(tr '\n' ' ' < "$WORK/grpc/args")"
  failed=1
fi
run_tunnel_grpc "cloudflare: a proxy's CONNECT reply is not taken for the host's answer" \
  "Most likely the zone's gRPC is off" HTTP2 "${CONNECT}${CF_403}"
run_tunnel_grpc "cloudflare: a proxy's CONNECT and nothing after it is no answer" \
  "did not answer (Could not resolve host" HTTP2 $'HTTP/1.1 200 Connection Established\n\ncurl: (6) Could not resolve host: guardian.example.gov\n@@ 000 0'
run_tunnel_grpc "cloudflare: the collector's refusal not through Cloudflare is not the way being open" \
  "without going through Cloudflare" HTTP2 $'HTTP/2 200\ncontent-type: application/grpc\ngrpc-status: 16\n\n@@ 200 2'
run_tunnel_grpc "cloudflare: an answer over HTTP/1.1 is not taken for the way being open" \
  "answered over HTTP/1.1" HTTP2 $'HTTP/1.1 200 OK\nserver: cloudflare\ncf-ray: 1-SYD\ngrpc-status: 16\n\n@@ 200 1.1'
run_tunnel_grpc "cloudflare: a tunnel still connecting is asked again" \
  "info Cloudflare passes OTLP/gRPC" HTTP2 $'HTTP/2 530\nserver: cloudflare\n\n@@ 530 2' "$CF_PASS"
run_tunnel_grpc "cloudflare: a tunnel that never connects points at cloudflared's log" \
  "docker compose logs cloudflared" HTTP2 $'HTTP/2 530\nserver: cloudflare\n\n@@ 530 2'
if [ "$(cat "$WORK/grpc/calls")" = 12 ]; then
  echo "ok    cloudflare: a tunnel that never connects is asked twelve times, no more"
else
  echo "FAIL  cloudflare: a tunnel that never connects was asked $(cat "$WORK/grpc/calls") times, not 12"
  failed=1
fi
PAUSE_TICK=30 run_tunnel_grpc "cloudflare: the wait for the tunnel ends after a minute" \
  "docker compose logs cloudflared" HTTP2 $'HTTP/2 530\nserver: cloudflare\n\n@@ 530 2'
if [ "$(cat "$WORK/grpc/calls")" = 3 ]; then
  echo "ok    cloudflare: with 30 s pauses the tunnel is asked three times in its minute"
else
  echo "FAIL  cloudflare: with 30 s pauses the tunnel was asked $(cat "$WORK/grpc/calls") times, not 3"
  failed=1
fi
run_tunnel_grpc "cloudflare: headers before the final answer's are not read as its own" \
  "without going through Cloudflare" HTTP2 $'HTTP/1.1 200 Connection Established\nserver: cloudflare\ncf-ray: 1-SYD\n\nHTTP/2 200\ncontent-type: application/grpc\ngrpc-status: 16\n\n@@ 200 2'
run_tunnel_grpc "cloudflare: a 403 that is not Cloudflare's is only named" \
  "answered 403, not the collector" HTTP2 $'HTTP/2 403\nserver: other\n\n@@ 403 2'
run_tunnel_grpc "cloudflare: any other answer is not taken for the way being open" \
  "answered 200, not the collector" HTTP2 $'HTTP/2 200\nserver: cloudflare\ncf-ray: 1-SYD\ncontent-type: text/html\n\n@@ 200 2'
run_tunnel_grpc "cloudflare: a curl without HTTP/2 says the check was not made" \
  "no curl with HTTP/2" "" "$CF_403"

[ "$failed" -eq 0 ] || { echo "setup-otel: failed" >&2; exit 1; }
echo "setup-otel: all OTEL ingress and TLS combinations, and the Cloudflare gRPC check, verified"
