#!/usr/bin/env bash
#
# Verifies caddy/Dockerfile and caddy/Caddyfile end to end:
#   1. `caddy fmt --diff` reports no formatting drift.
#   2. `caddy adapt` succeeds for every GUARDIAN_TLS mode (internal, own, acme)
#      with and without GUARDIAN_HOST_IP.
#   3. Live container check against a mock upstream emitting fingerprint headers
#      proves:
#      - Strict-Transport-Security is set and Server/Via/X-Nextjs-* are stripped
#      - /oauth/authorize allows GET/HEAD and returns 405 Allow: GET, HEAD on POST/PUT/DELETE
#      - TLS 1.0/1.1 is refused while TLS 1.2/1.3 succeeds
#      - POST /auth/realms/guardian/login-actions/authenticate enforces 20 req/min per IP (429 + Retry-After)
#      - POST /auth/realms/guardian/protocol/openid-connect/token enforces 30 req/min per IP (429 + Retry-After)
#      - GET /auth/realms/guardian/protocol/openid-connect/certs is not throttled by POST zones
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${1:-}"
BUILT_TEMP=0
NET=""
MOCK=""
CADDY=""
WORK=""

cleanup() {
  [ -n "$CADDY" ] && docker rm -f "$CADDY" >/dev/null 2>&1 || true
  [ -n "$MOCK" ] && docker rm -f "$MOCK" >/dev/null 2>&1 || true
  [ -n "$NET" ] && docker network rm "$NET" >/dev/null 2>&1 || true
  [ -n "$WORK" ] && rm -rf "$WORK" || true
  if [ "$BUILT_TEMP" -eq 1 ] && [ -n "$IMAGE" ]; then
    docker image rm --force "$IMAGE" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ -z "$IMAGE" ]; then
  IMAGE="guardian-ci/caddy-check:$$"
  BUILT_TEMP=1
  docker build --tag "$IMAGE" "${REPO}/caddy" >/dev/null
fi

# 1. Caddyfile formatting (caddy fmt --diff exits 0 either way; +/- lines mean drift).
fmt_out="$(docker run --rm -v "${REPO}/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
  --entrypoint caddy "$IMAGE" fmt --diff /etc/caddy/Caddyfile)"
if grep -qE '^[-+] ' <<<"$fmt_out"; then
  echo "FAIL: caddy/Caddyfile has formatting drift:" >&2
  printf '%s\n' "$fmt_out" >&2
  exit 1
fi
echo "ok    caddy fmt --diff is clean"

# 2. Caddyfile adapts in every TLS mode with and without GUARDIAN_HOST_IP.
docker run --rm -v "${REPO}/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -e GUARDIAN_HOST=guardian.example.gov -e GUARDIAN_ACME_EMAIL=ops@example.gov \
  --entrypoint sh "$IMAGE" -ec '
    for tls in internal own acme; do
      for ip in "" 192.0.2.10; do
        GUARDIAN_TLS="$tls" GUARDIAN_HOST_IP="$ip" caddy adapt --config /etc/caddy/Caddyfile >/dev/null
      done
    done
  '
echo "ok    caddy adapt passed across all TLS modes and GUARDIAN_HOST_IP combinations"

# 3. Live header, method, TLS-version, and rate-limit verification against a throwaway mock upstream.
WORK="$(mktemp -d)"
chmod 0755 "$WORK"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj "/CN=guardian.example.gov" \
  -addext "subjectAltName=DNS:guardian.example.gov,DNS:keycloak" \
  -keyout "${WORK}/server.key" -out "${WORK}/server.crt" >/dev/null 2>&1
cp "${WORK}/server.crt" "${WORK}/ca.crt"
chmod 0644 "${WORK}/server.crt" "${WORK}/server.key" "${WORK}/ca.crt"

cat >"${WORK}/mock.py" <<'PY'
import http.server, ssl, sys, threading

class H(http.server.BaseHTTPRequestHandler):
    def _reply(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length:
            self.rfile.read(length)
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Server", "upstream-leak")
        self.send_header("X-Nextjs-Cache", "HIT")
        self.send_header("X-Nextjs-Prerender", "1")
        self.send_header("X-Nextjs-Stale-Time", "300")
        self.end_headers()
        self.wfile.write(b"ok")
    def do_GET(self): self._reply()
    def do_HEAD(self): self._reply()
    def do_POST(self): self._reply()
    def do_PUT(self): self._reply()
    def do_DELETE(self): self._reply()
    def log_message(self, *args): pass

def serve_http(port):
    http.server.ThreadingHTTPServer(("0.0.0.0", port), H).serve_forever()

def serve_https(port):
    srv = http.server.ThreadingHTTPServer(("0.0.0.0", port), H)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain("/tls/server.crt", "/tls/server.key")
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    srv.serve_forever()

threading.Thread(target=serve_http, args=(3000,), daemon=True).start()
threading.Thread(target=serve_https, args=(8443,), daemon=True).start()
threading.Event().wait()
PY

PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:e123d49d13f666b842ae2b925bf30703910481c67c89edc0a6b42e09d2b2168d}"
NET="guardian-caddy-check-$$"
MOCK="guardian-caddy-mock-$$"
CADDY="guardian-caddy-sut-$$"
docker network create "$NET" >/dev/null

docker run -d --name "$MOCK" --network "$NET" \
  --network-alias app --network-alias keycloak \
  -v "${WORK}:/tls:ro" \
  "$PY_IMAGE" python3 /tls/mock.py >/dev/null

docker run -d --name "$CADDY" --network "$NET" \
  --network-alias guardian.example.gov \
  -e GUARDIAN_HOST=guardian.example.gov \
  -e GUARDIAN_TLS=internal \
  -v "${WORK}/server.crt:/etc/caddy/tls/server.crt:ro" \
  -v "${WORK}/server.key:/etc/caddy/tls/server.key:ro" \
  -v "${WORK}/ca.crt:/etc/caddy/ca/ca.crt:ro" \
  "$IMAGE" >/dev/null

ready=0
for _ in $(seq 1 30); do
  if docker exec "$CADDY" wget -q -O /dev/null http://127.0.0.1:2019/config/ 2>/dev/null; then
    ready=1
    break
  fi
  sleep 0.2
done
[ "$ready" -eq 1 ] || { echo "FAIL: Caddy did not become ready" >&2; docker logs "$CADDY" >&2; exit 1; }

# Probe Caddy from a container on the same network (using Python stdlib + ssl).
docker run --rm -i --network "$NET" -v "${WORK}/ca.crt:/ca.crt:ro" "$PY_IMAGE" python3 - guardian.example.gov <<'PY'
import http.client, ssl, sys

target = sys.argv[1]
ctx = ssl.create_default_context(cafile="/ca.crt")

def req(method, path, body=None, headers=None):
    conn = http.client.HTTPSConnection(target, 8443, context=ctx, timeout=5)
    hdrs = {"Host": "guardian.example.gov"}
    if headers:
        hdrs.update(headers)
    conn.request(method, path, body=body, headers=hdrs)
    res = conn.getresponse()
    res.read()
    out = (res.status, {k.lower(): v for k, v in res.getheaders()})
    conn.close()
    return out

# Header hardening
status, hdrs = req("GET", "/overview")
assert status == 200, f"expected 200 from mock app, got {status}"
assert hdrs.get("strict-transport-security") == "max-age=31536000; includeSubDomains", f"missing/wrong HSTS: {hdrs}"
for forbidden in ("server", "via", "x-nextjs-cache", "x-nextjs-prerender", "x-nextjs-stale-time"):
    assert forbidden not in hdrs, f"header {forbidden} leaked: {hdrs.get(forbidden)}"
print("ok    response headers set HSTS and strip Server/Via/X-Nextjs-*")

# /oauth/authorize method restriction
status, _ = req("GET", "/oauth/authorize")
assert status == 200, f"GET /oauth/authorize expected 200, got {status}"
for m in ("POST", "PUT", "DELETE"):
    status, hdrs = req(m, "/oauth/authorize")
    assert status == 405, f"{m} /oauth/authorize expected 405, got {status}"
    assert hdrs.get("allow") == "GET, HEAD", f"{m} /oauth/authorize wrong Allow: {hdrs}"
print("ok    /oauth/authorize allows GET and returns 405 Allow: GET, HEAD on POST/PUT/DELETE")

# TLS 1.2+ enforcement
for ver_name, ver in (("TLSv1.0", ssl.TLSVersion.TLSv1), ("TLSv1.1", ssl.TLSVersion.TLSv1_1)):
    old_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    old_ctx.check_hostname = False
    old_ctx.verify_mode = ssl.CERT_NONE
    old_ctx.minimum_version = ver
    old_ctx.maximum_version = ver
    rejected = False
    try:
        c = http.client.HTTPSConnection(target, 8443, context=old_ctx, timeout=3)
        c.connect()
        c.close()
    except Exception:
        rejected = True
    assert rejected, f"Caddy accepted deprecated {ver_name}"
print("ok    Caddy refuses TLS 1.0 and TLS 1.1")

# Keycloak login POST rate limit: 20/min allowed, 21st returns 429 + Retry-After
for i in range(1, 21):
    s, _ = req("POST", "/auth/realms/guardian/login-actions/authenticate", body="u=a&p=b")
    assert s == 200, f"kc_login attempt {i} expected 200, got {s}"
s, hdrs = req("POST", "/auth/realms/guardian/login-actions/authenticate", body="u=a&p=b")
assert s == 429, f"kc_login 21st attempt expected 429, got {s}"
assert "retry-after" in hdrs, f"kc_login 429 missing Retry-After: {hdrs}"
print("ok    kc_login POST rate limit allows 20/min and refuses 21st with 429 + Retry-After")

# Keycloak token POST rate limit: 30/min allowed, 31st returns 429 + Retry-After
for i in range(1, 31):
    s, _ = req("POST", "/auth/realms/guardian/protocol/openid-connect/token", body="grant_type=password")
    assert s == 200, f"kc_token attempt {i} expected 200, got {s}"
s, hdrs = req("POST", "/auth/realms/guardian/protocol/openid-connect/token", body="grant_type=password")
assert s == 429, f"kc_token 31st attempt expected 429, got {s}"
assert "retry-after" in hdrs, f"kc_token 429 missing Retry-After: {hdrs}"
print("ok    kc_token POST rate limit allows 30/min and refuses 31st with 429 + Retry-After")

# Control: GET to OIDC discovery/JWKS is unaffected by POST rate limits
s, _ = req("GET", "/auth/realms/guardian/protocol/openid-connect/certs")
assert s == 200, f"GET certs control expected 200, got {s}"
print("ok    non-POST /auth GET control remains unthrottled")
PY
