#!/usr/bin/env bash
#
# Verifies caddy/Dockerfile and caddy/Caddyfile end to end:
#   1. With --fmt (local check): `caddy fmt --diff` reports no formatting drift.
#   2. `caddy adapt` succeeds for every GUARDIAN_TLS mode (internal, own, acme)
#      with and without GUARDIAN_HOST_IP.
#   3. Live hardened container check against a mock upstream emitting fingerprint
#      headers proves:
#      - Strict-Transport-Security is set and Server/Via/X-Nextjs-* are stripped
#      - :8443 ignores forged CF-Connecting-IP while :8444 trusts it
#      - /oauth/authorize allows GET/HEAD and returns 405 Allow: GET, HEAD on
#        POST/PUT/DELETE (with and without trailing slash), with HSTS and no Server
#      - TLS 1.2 succeeds while TLS 1.0/1.1 is refused by Caddy
#      - POST /auth/realms/guardian/login-actions/authenticate[/] enforces
#        20 req/min per client_ip (429 + Retry-After + HSTS, no Server)
#      - POST /auth/realms/guardian/protocol/openid-connect/token[/] enforces
#        30 req/min per client_ip (429 + Retry-After + HSTS, no Server)
#      - GET /auth/realms/guardian/protocol/openid-connect/certs is not throttled
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK_FMT=0
IMAGE=""
for arg in "$@"; do
  case "$arg" in
    --fmt) CHECK_FMT=1 ;;
    *)
      if [ -n "$IMAGE" ]; then
        echo "usage: $0 [--fmt] [IMAGE]" >&2
        exit 2
      fi
      IMAGE="$arg"
      ;;
  esac
done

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

# 1 & 2. Caddyfile formatting (when --fmt is passed) and adapt across all TLS modes
# and GUARDIAN_HOST_IP combinations in one container invocation.
docker run --rm -v "${REPO}/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -e CHECK_FMT="$CHECK_FMT" \
  -e GUARDIAN_HOST=guardian.example.gov -e GUARDIAN_ACME_EMAIL=ops@example.gov \
  --entrypoint sh "$IMAGE" -ec '
    if [ "$CHECK_FMT" -eq 1 ]; then
      fmt_out="$(caddy fmt --diff /etc/caddy/Caddyfile)"
      if printf "%s\n" "$fmt_out" | grep -qE "^[-+] "; then
        echo "FAIL: caddy/Caddyfile has formatting drift:" >&2
        printf "%s\n" "$fmt_out" >&2
        exit 1
      fi
      echo "ok    caddy fmt --diff is clean"
    fi
    for tls in internal own acme; do
      for ip in "" 192.0.2.10; do
        GUARDIAN_TLS="$tls" GUARDIAN_HOST_IP="$ip" caddy adapt --config /etc/caddy/Caddyfile >/dev/null
      done
    done
    echo "ok    caddy adapt passed across all TLS modes and GUARDIAN_HOST_IP combinations"
  '

# 3. Live header, method, TLS-version, CF-Connecting-IP, and rate-limit verification
# against a throwaway mock upstream, using only Docker containers (no host openssl).
PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:e123d49d13f666b842ae2b925bf30703910481c67c89edc0a6b42e09d2b2168d}"
WORK="$(mktemp -d)"
chmod 0755 "$WORK"
docker run --rm -v "${WORK}:/work" "$PY_IMAGE" sh -ec '
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -subj "/CN=guardian.example.gov" \
    -addext "subjectAltName=DNS:guardian.example.gov,DNS:keycloak" \
    -keyout /work/server.key -out /work/server.crt >/dev/null 2>&1
  cp /work/server.crt /work/ca.crt
  chmod 0644 /work/server.crt /work/server.key /work/ca.crt
'

cat >"${WORK}/mock.py" <<'PY'
import http.server, ssl, threading

class H(http.server.BaseHTTPRequestHandler):
    def _reply(self, head=False):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length:
            self.rfile.read(length)
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Server", "upstream-leak")
        self.send_header("Via", "1.1 upstream-proxy")
        self.send_header("X-Nextjs-Cache", "HIT")
        self.send_header("X-Nextjs-Prerender", "1")
        self.send_header("X-Nextjs-Stale-Time", "300")
        self.send_header("X-Mock-XFF", self.headers.get("X-Forwarded-For", ""))
        self.end_headers()
        if not head:
            self.wfile.write(b"ok")
    def do_GET(self): self._reply()
    def do_HEAD(self): self._reply(head=True)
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

NET="guardian-caddy-check-$$"
MOCK="guardian-caddy-mock-$$"
CADDY="guardian-caddy-sut-$$"
docker network create "$NET" >/dev/null

docker run -d --name "$MOCK" --network "$NET" \
  --network-alias app --network-alias keycloak \
  -v "${WORK}:/tls:ro" \
  "$PY_IMAGE" python3 /tls/mock.py >/dev/null

# Match docker-compose.yml hardening on the Caddy SUT container.
docker run -d --name "$CADDY" --network "$NET" \
  --network-alias guardian.example.gov \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /data:uid=10080,gid=10080 --tmpfs /config:uid=10080,gid=10080 --tmpfs /tmp:mode=1777 \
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
import http.client, socket, ssl, sys, time

target = sys.argv[1]
ctx = ssl.create_default_context(cafile="/ca.crt")
HSTS = "max-age=31536000; includeSubDomains"

# Wait for mock upstream ports (app:3000 and keycloak:8443) before probing Caddy.
for host, port in (("app", 3000), ("keycloak", 8443)):
    ok = False
    for _ in range(30):
        try:
            with socket.create_connection((host, port), timeout=1):
                ok = True
                break
        except OSError:
            time.sleep(0.1)
    assert ok, f"mock upstream {host}:{port} did not become ready"

def req(method, path, body=None, headers=None, port=8443):
    conn = http.client.HTTPSConnection(target, port, context=ctx, timeout=5)
    hdrs = {"Host": "guardian.example.gov"}
    if headers:
        hdrs.update(headers)
    conn.request(method, path, body=body, headers=hdrs)
    res = conn.getresponse()
    payload = res.read()
    out = (res.status, {k.lower(): v for k, v in res.getheaders()}, payload)
    conn.close()
    return out

# Header hardening
status, hdrs, _ = req("GET", "/overview")
assert status == 200, f"expected 200 from mock app, got {status}"
assert hdrs.get("strict-transport-security") == HSTS, f"missing/wrong HSTS: {hdrs}"
for forbidden in ("server", "via", "x-nextjs-cache", "x-nextjs-prerender", "x-nextjs-stale-time"):
    assert forbidden not in hdrs, f"header {forbidden} leaked: {hdrs.get(forbidden)}"
print("ok    response headers set HSTS and strip Server/Via/X-Nextjs-*")

# Listener trust boundary: :8443 ignores forged CF-Connecting-IP; :8444 trusts it.
forged = "198.51.100.42"
s, h8443, _ = req("GET", "/overview", headers={"CF-Connecting-IP": forged}, port=8443)
assert s == 200 and h8443.get("x-mock-xff") != forged, f":8443 trusted forged CF-Connecting-IP: {h8443}"
s, h8444, _ = req("GET", "/overview", headers={"CF-Connecting-IP": forged}, port=8444)
assert s == 200 and h8444.get("x-mock-xff") == forged, f":8444 did not honour CF-Connecting-IP: {h8444}"
s, h8444_no, _ = req("GET", "/overview", port=8444)
assert s == 200 and h8444_no.get("x-mock-xff") != forged and h8444_no.get("x-mock-xff"), f":8444 fallback XFF wrong: {h8444_no}"
print("ok    :8443 ignores CF-Connecting-IP while :8444 trusts it")

# /oauth/authorize method restriction (with and without trailing slash)
for m in ("GET", "HEAD"):
    status, _, _ = req(m, "/oauth/authorize")
    assert status == 200, f"{m} /oauth/authorize expected 200, got {status}"
for path in ("/oauth/authorize", "/oauth/authorize/"):
    for m in ("POST", "PUT", "DELETE"):
        status, hdrs, body = req(m, path)
        assert status == 405, f"{m} {path} expected 405, got {status}"
        assert body == b"", f"{m} {path} 405 unexpected body: {body!r}"
        assert hdrs.get("allow") == "GET, HEAD", f"{m} {path} wrong Allow: {hdrs}"
        assert hdrs.get("strict-transport-security") == HSTS, f"{m} {path} missing HSTS: {hdrs}"
        assert "server" not in hdrs, f"{m} {path} leaked Server: {hdrs}"
print("ok    /oauth/authorize[/] allows GET/HEAD and returns 405 Allow: GET, HEAD on POST/PUT/DELETE")

# TLS 1.2+ enforcement: explicit TLS 1.2 positive control, then TLS 1.0/1.1 refusal
tls12_ctx = ssl.create_default_context(cafile="/ca.crt")
tls12_ctx.minimum_version = ssl.TLSVersion.TLSv1_2
tls12_ctx.maximum_version = ssl.TLSVersion.TLSv1_2
c12 = http.client.HTTPSConnection(target, 8443, context=tls12_ctx, timeout=5)
c12.connect()
assert c12.sock.version() == "TLSv1.2", f"expected TLSv1.2, got {c12.sock.version()}"
c12.close()

for ver_name, ver in (("TLSv1.0", ssl.TLSVersion.TLSv1), ("TLSv1.1", ssl.TLSVersion.TLSv1_1)):
    old_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    old_ctx.check_hostname = False
    old_ctx.verify_mode = ssl.CERT_NONE
    old_ctx.set_ciphers("DEFAULT:@SECLEVEL=0")
    old_ctx.minimum_version = ver
    old_ctx.maximum_version = ver
    err = None
    try:
        c = http.client.HTTPSConnection(target, 8443, context=old_ctx, timeout=3)
        c.connect()
        c.close()
    except ssl.SSLError as exc:
        err = exc
    assert err is not None, f"Caddy accepted deprecated {ver_name}"
    assert "NO_PROTOCOLS_AVAILABLE" not in str(err), f"{ver_name} was not sent by client: {err}"
print("ok    Caddy accepts TLS 1.2 and refuses TLS 1.0 and TLS 1.1")

# Keycloak login POST rate limit: 20/min allowed, 21st + trailing-slash return 429 + Retry-After + HSTS, no Server
for i in range(1, 21):
    s, _, _ = req("POST", "/auth/realms/guardian/login-actions/authenticate", body="u=a&p=b")
    assert s == 200, f"kc_login attempt {i} expected 200, got {s}"
for path in ("/auth/realms/guardian/login-actions/authenticate", "/auth/realms/guardian/login-actions/authenticate/"):
    s, hdrs, body = req("POST", path, body="u=a&p=b")
    assert s == 429, f"kc_login {path} expected 429, got {s}"
    assert body == b"", f"kc_login {path} 429 unexpected body: {body!r}"
    assert "retry-after" in hdrs, f"kc_login {path} 429 missing Retry-After: {hdrs}"
    assert hdrs.get("strict-transport-security") == HSTS, f"kc_login {path} 429 missing HSTS: {hdrs}"
    assert "server" not in hdrs, f"kc_login {path} 429 leaked Server: {hdrs}"
# Distinct client IP via :8444 CF-Connecting-IP gets its own bucket
s, _, _ = req("POST", "/auth/realms/guardian/login-actions/authenticate", body="u=a&p=b", headers={"CF-Connecting-IP": "203.0.113.9"}, port=8444)
assert s == 200, f"distinct client_ip on :8444 expected 200, got {s}"
print("ok    kc_login POST rate limit allows 20/min per client_ip and refuses 21st[/] with 429 + Retry-After + HSTS")

# Keycloak token POST rate limit: 30/min allowed, 31st + trailing-slash return 429 + Retry-After + HSTS, no Server
for i in range(1, 31):
    s, _, _ = req("POST", "/auth/realms/guardian/protocol/openid-connect/token", body="grant_type=password")
    assert s == 200, f"kc_token attempt {i} expected 200, got {s}"
for path in ("/auth/realms/guardian/protocol/openid-connect/token", "/auth/realms/guardian/protocol/openid-connect/token/"):
    s, hdrs, body = req("POST", path, body="grant_type=password")
    assert s == 429, f"kc_token {path} expected 429, got {s}"
    assert body == b"", f"kc_token {path} 429 unexpected body: {body!r}"
    assert "retry-after" in hdrs, f"kc_token {path} 429 missing Retry-After: {hdrs}"
    assert hdrs.get("strict-transport-security") == HSTS, f"kc_token {path} 429 missing HSTS: {hdrs}"
    assert "server" not in hdrs, f"kc_token {path} 429 leaked Server: {hdrs}"
print("ok    kc_token POST rate limit allows 30/min per client_ip and refuses 31st[/] with 429 + Retry-After + HSTS")

# Control: GET to OIDC discovery/JWKS is unaffected by POST rate limits
s, _, _ = req("GET", "/auth/realms/guardian/protocol/openid-connect/certs")
assert s == 200, f"GET certs control expected 200, got {s}"
print("ok    non-POST /auth GET control remains unthrottled")
PY
