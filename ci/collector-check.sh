#!/usr/bin/env bash
#
# Verifies collector/Dockerfile and collector/config.yaml end to end:
#   1. `otelcol-contrib validate` accepts collector/config.yaml cleanly.
#   2. Live hardened container check against a mock API `/otlp/v1/logs` sink
#      and Prometheus `/metrics` scrape proves:
#      - Forged `guardian_node` resource attribute is overwritten with the
#        node UUID authenticated via Basic auth, and `guardian.authorization`
#        is scrubbed from both Prometheus and `logs/inventory`.
#      - Prometheus `resource_constant_labels` exports only the allowlisted
#        resource attributes (extra forged resource attributes are dropped).
#      - `logs/flows` swaps `to_server`/`to_client` bytes & packets for
#        `role=server` vs `role=client`, and drops `source=interfaces` from
#        `anchor_flow_*` counters.
#      - `logs/inventory` clears `log.body`, strips non-`guardian_node`
#        resource attributes, caps/guards `anchor.observed_flow.relays`,
#        strips unknown/forged `log.attributes` keys, and preserves valid
#        flow/probe/refusal/data_op keys (including `process.*` and `user.*`).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${1:-}"
if [ "$#" -gt 1 ]; then
  echo "usage: $0 [IMAGE]" >&2
  exit 2
fi

PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f}"
BUILT_TEMP=0
NET=""
MOCK=""
COLLECTOR=""
WORK=""

cleanup() {
  [ -n "$COLLECTOR" ] && docker rm -f "$COLLECTOR" >/dev/null 2>&1 || true
  [ -n "$MOCK" ] && docker rm -f "$MOCK" >/dev/null 2>&1 || true
  [ -n "$NET" ] && docker network rm "$NET" >/dev/null 2>&1 || true
  [ -n "$WORK" ] && rm -rf "$WORK" || true
  if [ "$BUILT_TEMP" -eq 1 ] && [ -n "$IMAGE" ]; then
    docker image rm --force "$IMAGE" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ -z "$IMAGE" ]; then
  IMAGE="guardian-ci/collector-check:$$"
  BUILT_TEMP=1
  docker build --tag "$IMAGE" "${REPO}/collector" >/dev/null
fi

WORK="$(mktemp -d)"
chmod 0755 "$WORK"

NODE_ID="11111111-2222-4333-8444-555555555555"
FORGED_ID="99999999-9999-4999-8999-999999999999"
NODE_SECRET="node-secret-test-value-do-not-leak"
INVENTORY_TOKEN="inventory-secret-test-token"
BASIC_B64="$(printf '%s:%s' "$NODE_ID" "$NODE_SECRET" | base64 | tr -d '\n')"

mkdir -p "$WORK/creds" "$WORK/secrets" "$WORK/out"
printf '%s\n' "$BASIC_B64" > "$WORK/creds/nodes.tokens"
printf '%s' "$INVENTORY_TOKEN" > "$WORK/secrets/inventory_token"
chmod 0644 "$WORK/creds/nodes.tokens" "$WORK/secrets/inventory_token"
chmod 0755 "$WORK/out"

# 1. Config validation via `otelcol-contrib validate`.
docker run --rm \
  -v "${WORK}/creds:/etc/otelcol/credentials:ro" \
  -v "${WORK}/secrets/inventory_token:/run/secrets/inventory_token:ro" \
  "$IMAGE" validate --config /etc/otelcol-contrib/config.yaml >/dev/null
echo "ok    otelcol-contrib validate passed"

# 2. Live end-to-end OTLP gRPC -> Prometheus & mock API /otlp/v1/logs check.
cat > "${WORK}/mock_api.py" <<'PY'
import http.server, json, os, sys

EXPECTED_AUTH = "Bearer " + os.environ["INVENTORY_TOKEN"]
OUT_PATH = "/out/received.jsonl"

class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(length)
        if self.path != "/otlp/v1/logs" or self.headers.get("Authorization") != EXPECTED_AUTH:
            self.send_response(401)
            self.end_headers()
            return
        with open(OUT_PATH, "a", encoding="utf-8") as fh:
            fh.write(body.decode("utf-8") + "\n")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args):
        pass

http.server.ThreadingHTTPServer(("0.0.0.0", 3001), H).serve_forever()
PY

NET="guardian-collector-check-$$"
MOCK="guardian-collector-mock-$$"
COLLECTOR="guardian-collector-sut-$$"
docker network create "$NET" >/dev/null

docker run -d --name "$MOCK" --network "$NET" --network-alias api \
  -e INVENTORY_TOKEN="$INVENTORY_TOKEN" \
  -v "${WORK}/mock_api.py:/mock_api.py:ro" \
  -v "${WORK}/out:/out" \
  "$PY_IMAGE" python3 /mock_api.py >/dev/null

docker run -d --name "$COLLECTOR" --network "$NET" --network-alias collector \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -v "${WORK}/creds:/etc/otelcol/credentials:ro" \
  -v "${WORK}/secrets/inventory_token:/run/secrets/inventory_token:ro" \
  "$IMAGE" >/dev/null

docker run --rm -i --network "$NET" \
  -e NODE_ID="$NODE_ID" \
  -e FORGED_ID="$FORGED_ID" \
  -e NODE_SECRET="$NODE_SECRET" \
  -e BASIC_B64="$BASIC_B64" \
  -v "${WORK}/out:/out:ro" \
  "$PY_IMAGE" python3 - <<'PY'
import json, os, socket, struct, time, urllib.request

NODE_ID = os.environ["NODE_ID"]
FORGED_ID = os.environ["FORGED_ID"]
NODE_SECRET = os.environ["NODE_SECRET"]
BASIC_B64 = os.environ["BASIC_B64"]

# Wait for collector :4317, :8889 and mock api :3001.
for host, port in (("api", 3001), ("collector", 4317), ("collector", 8889)):
    ok = False
    for _ in range(50):
        try:
            with socket.create_connection((host, port), timeout=1):
                ok = True
                break
        except OSError:
            time.sleep(0.1)
    assert ok, f"endpoint {host}:{port} did not become ready"

# Minimal protobuf wire encoder for OTLP Logs & Metrics.
def pb_varint(n):
    if n < 0:
        n &= (1 << 64) - 1
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)

def pb_field_varint(num, val):
    return pb_varint((num << 3) | 0) + pb_varint(val)

def pb_field_fixed64(num, val):
    return pb_varint((num << 3) | 1) + struct.pack("<Q", val)

def pb_field_sfixed64(num, val):
    return pb_varint((num << 3) | 1) + struct.pack("<q", val)

def pb_field_bytes(num, b):
    return pb_varint((num << 3) | 2) + pb_varint(len(b)) + b

def pb_any(v):
    if isinstance(v, bool):
        return pb_field_varint(2, 1 if v else 0)
    if isinstance(v, int):
        return pb_field_varint(3, v)
    if isinstance(v, str):
        return pb_field_bytes(1, v.encode("utf-8"))
    if isinstance(v, list):
        arr = b"".join(pb_field_bytes(1, pb_any(x)) for x in v)
        return pb_field_bytes(5, arr)
    raise TypeError(type(v))

def pb_kv(k, v):
    return pb_field_bytes(1, k.encode("utf-8")) + pb_field_bytes(2, pb_any(v))

def pb_resource(attrs):
    return b"".join(pb_field_bytes(1, pb_kv(k, v)) for k, v in attrs.items())

def pb_log_record(ts_ns, body, attrs):
    out = pb_field_fixed64(1, ts_ns)
    if body is not None:
        out += pb_field_bytes(5, pb_any(body))
    for k, v in attrs.items():
        out += pb_field_bytes(6, pb_kv(k, v))
    return out

def pb_export_logs(res_attrs, records):
    scope_logs = b"".join(pb_field_bytes(2, r) for r in records)
    res_logs = pb_field_bytes(1, pb_resource(res_attrs)) + pb_field_bytes(2, scope_logs)
    return pb_field_bytes(1, res_logs)

def pb_export_metrics(res_attrs, metric_name, val, ts_ns):
    dp = pb_field_fixed64(3, ts_ns) + pb_field_sfixed64(6, val)
    gauge = pb_field_bytes(1, dp)
    metric = pb_field_bytes(1, metric_name.encode("utf-8")) + pb_field_bytes(3, b"1") + pb_field_bytes(5, gauge)
    scope_m = pb_field_bytes(2, metric)
    res_m = pb_field_bytes(1, pb_resource(res_attrs)) + pb_field_bytes(2, scope_m)
    return pb_field_bytes(1, res_m)

# Minimal cleartext HTTP/2 (h2c) unary gRPC client using stdlib sockets.
def hpack_lit(name, val):
    nb, vb = name.encode("ascii"), val.encode("ascii")
    def enc_len(n):
        if n < 127:
            return bytes([n])
        out = bytearray([127])
        n -= 127
        while n >= 128:
            out.append((n & 0x7F) | 0x80)
            n >>= 7
        out.append(n)
        return bytes(out)
    return b"\x00" + enc_len(len(nb)) + nb + enc_len(len(vb)) + vb

def h2_frame(ftype, flags, sid, payload):
    return struct.pack(">I", len(payload))[1:] + bytes([ftype, flags]) + struct.pack(">I", sid) + payload

def recv_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("short read from collector")
        buf.extend(chunk)
    return bytes(buf)

def grpc_export(path, payload_bytes, auth_header):
    s = socket.create_connection(("collector", 4317), timeout=10)
    s.sendall(b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
    s.sendall(h2_frame(0x04, 0x00, 0, b""))  # empty SETTINGS
    hdr_block = b"".join([
        hpack_lit(":method", "POST"),
        hpack_lit(":scheme", "http"),
        hpack_lit(":path", path),
        hpack_lit(":authority", "collector:4317"),
        hpack_lit("content-type", "application/grpc"),
        hpack_lit("te", "trailers"),
        hpack_lit("authorization", auth_header),
    ])
    s.sendall(h2_frame(0x01, 0x04, 1, hdr_block))
    grpc_msg = b"\x00" + struct.pack(">I", len(payload_bytes)) + payload_bytes
    for i in range(0, len(grpc_msg), 16384):
        chunk = grpc_msg[i:i + 16384]
        end = 0x01 if i + 16384 >= len(grpc_msg) else 0x00
        s.sendall(h2_frame(0x00, end, 1, chunk))
    # Drain frames until stream 1 receives END_STREAM.
    while True:
        hdr = recv_exact(s, 9)
        flen = (hdr[0] << 16) | (hdr[1] << 8) | hdr[2]
        ftype, flags = hdr[3], hdr[4]
        sid = struct.unpack(">I", hdr[5:9])[0] & 0x7FFFFFFF
        body = recv_exact(s, flen) if flen else b""
        if ftype == 0x04 and not (flags & 0x01):
            s.sendall(h2_frame(0x04, 0x01, 0, b""))
        elif ftype == 0x06 and not (flags & 0x01):
            s.sendall(h2_frame(0x06, 0x01, 0, body))
        elif ftype == 0x03 and sid == 1:
            raise AssertionError(f"gRPC stream reset: {body.hex()}")
        elif sid == 1 and (flags & 0x01):
            break
    s.close()

now_ns = int(time.time() * 1e9)
auth = f"Basic {BASIC_B64}"

res_attrs = {
    "service.name": "anchord",
    "guardian_node": FORGED_ID,
    "guardian_node_name": "edge-1",
    "guardian_realm": "realm-test",
    "guardian_realm_name": "hq",
    "guardian_role": "member",
    "attacker.extra_resource": "must-be-stripped",
    "host.name": "also-stripped",
}

# Send a metric to test Prometheus identity overwrite + resource_constant_labels allowlist.
m_req = pb_export_metrics(res_attrs, "anchor_connections", 7, now_ns)
grpc_export("/opentelemetry.proto.collector.metrics.v1.MetricsService/Export", m_req, auth)

# Send 6 log records:
#   1. overlay flow, role=client, huge body, 25 relays (cap to 16), forged unknown attr, valid process/user attrs
#   2. overlay flow, role=server (swaps out/in bytes & packets), oversized relays JSON > 1024B (dropped)
#   3. interfaces flow (must NOT produce anchor_flow_* in Prometheus, MUST reach logs/inventory)
#   4. data_op record (must reach logs/inventory)
#   5. observed_probe summary (must reach logs/inventory with address/port samples bounded)
#   6. refused record with probe_detail & payload_sample (must reach logs/inventory)
rec_client = pb_log_record(now_ns, "B" * 8192, {
    "anchor.observed_flow.id": 101,
    "anchor.observed_flow.source": "overlay",
    "anchor.observed_flow.role": "client",
    "anchor.peer": "peer-client",
    "network.transport": "tcp",
    "client.address": "fd00::1",
    "server.address": "srv-client.example",
    "anchor.observed_flow.server.ip": "fd00::2",
    "server.port": 443,
    "anchor.observed_flow.key_exchange": "pqc",
    "anchor.observed_flow.to_server.bytes": 1111,
    "anchor.observed_flow.to_client.bytes": 2222,
    "anchor.observed_flow.to_server.packets": 11,
    "anchor.observed_flow.to_client.packets": 22,
    "anchor.observed_flow.relays": [f"r{i}" for i in range(25)],
    "process.pid": 4242,
    "process.executable.name": "curl",
    "user.id": "1000",
    "user.name": "alice",
    "attacker.forged_key": "X" * 512,
    "guardian.offered.forged": 9999,
})

rec_server = pb_log_record(now_ns, "S" * 4096, {
    "anchor.observed_flow.id": 102,
    "anchor.observed_flow.source": "overlay",
    "anchor.observed_flow.role": "server",
    "anchor.peer": "peer-server",
    "network.transport": "tcp",
    "client.address": "fd00::3",
    "server.address": "srv-server.example",
    "anchor.observed_flow.server.ip": "fd00::4",
    "server.port": 8443,
    "anchor.observed_flow.key_exchange": "hybrid",
    "anchor.observed_flow.to_server.bytes": 3333,
    "anchor.observed_flow.to_client.bytes": 4444,
    "anchor.observed_flow.to_server.packets": 33,
    "anchor.observed_flow.to_client.packets": 44,
    "anchor.observed_flow.relays": ["R" * 200 for _ in range(10)],
})

rec_iface = pb_log_record(now_ns, "I" * 2048, {
    "anchor.observed_flow.id": 103,
    "anchor.observed_flow.source": "interfaces",
    "anchor.observed_flow.role": "client",
    "anchor.peer": "peer-iface",
    "network.transport": "tcp",
    "client.address": "10.0.0.1",
    "server.address": "iface.example",
    "anchor.observed_flow.server.ip": "10.0.0.2",
    "server.port": 443,
    "anchor.observed_flow.key_exchange": "classical",
    "anchor.observed_flow.to_server.bytes": 5555,
    "anchor.observed_flow.to_client.bytes": 6666,
    "anchor.observed_flow.to_server.packets": 55,
    "anchor.observed_flow.to_client.packets": 66,
})

rec_dataop = pb_log_record(now_ns, "D" * 2048, {
    "anchor.data.op": "put_shard",
    "anchor.data.outcome": "ok",
    "anchor.data.bytes": 4096,
    "custom.junk": "drop-me",
})

rec_probe = pb_log_record(now_ns, "P" * 2048, {
    "anchor.observed_probe.id": 201,
    "anchor.observed_probe.direction": "inbound",
    "anchor.observed_probe.targets.address_sample": [f"10.0.0.{i}" for i in range(20)],
    "anchor.observed_probe.targets.port_sample": list(range(1000, 1040)),
    "attacker.forged_key": "drop-probe-junk",
})

rec_refused = pb_log_record(now_ns, "R" * 2048, {
    "anchor.refused.stage": "handshake",
    "anchor.refused.reason": "invalid-probe",
    "anchor.refused.probe_detail": "tls-client-hello",
    "anchor.refused.payload_sample": "16030100",
    "attacker.forged_key": "drop-refusal-junk",
})

l_req = pb_export_logs(res_attrs, [rec_client, rec_server, rec_iface, rec_dataop, rec_probe, rec_refused])
grpc_export("/opentelemetry.proto.collector.logs.v1.LogsService/Export", l_req, auth)

# Scrape Prometheus /metrics and verify metrics + flows invariants.
prom_text = ""
for _ in range(30):
    prom_text = urllib.request.urlopen("http://collector:8889/metrics", timeout=5).read().decode("utf-8")
    if "anchor_connections" in prom_text and "anchor_flow_out_bytes_total" in prom_text:
        break
    time.sleep(0.2)

assert NODE_SECRET not in prom_text, "node secret leaked into Prometheus /metrics!"
assert "guardian_authorization" not in prom_text, "guardian.authorization leaked into Prometheus!"
assert FORGED_ID not in prom_text, f"forged guardian_node {FORGED_ID} survived in Prometheus!"
assert f'guardian_node="{NODE_ID}"' in prom_text, "authenticated guardian_node missing from Prometheus"
assert "attacker_extra_resource" not in prom_text, "non-allowlisted resource attribute leaked into Prometheus!"
assert "host_name=" not in prom_text, "non-allowlisted host.name leaked into Prometheus!"
for allowed in ('guardian_node_name="edge-1"', 'guardian_realm="realm-test"', 'guardian_realm_name="hq"', 'guardian_role="member"', 'service_name="anchord"'):
    assert allowed in prom_text, f"allowlisted resource label {allowed} missing from Prometheus"

# Verify role=client vs role=server byte & packet swap & interfaces exclusion on anchor_flow_*.
lines = prom_text.splitlines()
def find_val(metric, substr):
    for ln in lines:
        if ln.startswith(metric + "{") and substr in ln:
            return float(ln.rsplit(" ", 1)[1])
    return None

assert find_val("anchor_flow_out_bytes_total", 'anchor_peer="peer-client"') == 1111.0, "client out bytes wrong"
assert find_val("anchor_flow_in_bytes_total", 'anchor_peer="peer-client"') == 2222.0, "client in bytes wrong"
assert find_val("anchor_flow_out_bytes_total", 'anchor_peer="peer-server"') == 4444.0, "server out bytes not swapped"
assert find_val("anchor_flow_in_bytes_total", 'anchor_peer="peer-server"') == 3333.0, "server in bytes not swapped"
assert find_val("anchor_flow_out_bytes_total", 'anchor_peer="peer-iface"') is None, "interfaces flow leaked into anchor_flow_*"
assert find_val("anchor_flow_out_packets_total", 'anchor_peer="peer-client"') == 11.0, "client out packets wrong"
assert find_val("anchor_flow_in_packets_total", 'anchor_peer="peer-client"') == 22.0, "client in packets wrong"
assert find_val("anchor_flow_out_packets_total", 'anchor_peer="peer-server"') == 44.0, "server out packets not swapped"
assert find_val("anchor_flow_in_packets_total", 'anchor_peer="peer-server"') == 33.0, "server in packets not swapped"
assert find_val("anchor_flow_out_packets_total", 'anchor_peer="peer-iface"') is None, "interfaces flow packets leaked into anchor_flow_*"
print("ok    Prometheus metrics: identity overwrite, scrub, allowlist, role byte/packet swap, and interfaces exclusion")

# Wait for batch/inventory (5s timeout) to flush to mock API /otlp/v1/logs.
received = []
deadline = time.time() + 15
while time.time() < deadline:
    if os.path.exists("/out/received.jsonl"):
        raw_lines = [ln for ln in open("/out/received.jsonl", encoding="utf-8").read().splitlines() if ln.strip()]
        if raw_lines:
            for ln in raw_lines:
                received.append(json.loads(ln))
            break
    time.sleep(0.25)

assert received, "mock API /otlp/v1/logs received no batch within 15s"
raw_dump = json.dumps(received)
assert NODE_SECRET not in raw_dump, "node secret leaked into logs/inventory!"
assert FORGED_ID not in raw_dump, "forged guardian_node survived in logs/inventory!"

all_records = []
for batch in received:
    for rl in batch.get("resourceLogs", []):
        r_attrs = {kv["key"]: kv["value"] for kv in rl.get("resource", {}).get("attributes", [])}
        assert set(r_attrs.keys()) == {"guardian_node"}, f"logs/inventory resource attributes not stripped to guardian_node only: {sorted(r_attrs.keys())}"
        assert r_attrs["guardian_node"].get("stringValue") == NODE_ID
        for sl in rl.get("scopeLogs", []):
            for lr in sl.get("logRecords", []):
                all_records.append(lr)

assert len(all_records) == 6, f"expected 6 records in logs/inventory, got {len(all_records)}"

def attrs_of(lr):
    return {kv["key"]: kv["value"] for kv in lr.get("attributes", [])}

for lr in all_records:
    body = lr.get("body")
    assert not body or body == {"stringValue": ""}, f"log.body was not cleared: {body!r}"
    a = attrs_of(lr)
    assert "attacker.forged_key" not in a, "unknown log attribute attacker.forged_key was not stripped!"
    assert "custom.junk" not in a, "unknown log attribute custom.junk was not stripped!"
    assert "guardian.offered.forged" not in a, "forged guardian.offered.* key was not stripped!"

by_id = {}
data_ops = []
probes = []
refusals = []
for lr in all_records:
    a = attrs_of(lr)
    if "anchor.observed_flow.id" in a:
        by_id[str(a["anchor.observed_flow.id"]["intValue"])] = a
    elif "anchor.data.op" in a:
        data_ops.append(a)
    elif "anchor.observed_probe.id" in a:
        probes.append(a)
    elif "anchor.refused.stage" in a:
        refusals.append(a)

assert set(by_id.keys()) == {"101", "102", "103"}, f"unexpected flow ids: {by_id.keys()}"
assert len(data_ops) == 1 and data_ops[0]["anchor.data.op"]["stringValue"] == "put_shard"
assert len(probes) == 1 and str(probes[0]["anchor.observed_probe.id"]["intValue"]) == "201", f"unexpected probe records: {probes!r}"
p_addrs = [x["stringValue"] for x in probes[0]["anchor.observed_probe.targets.address_sample"]["arrayValue"]["values"]]
p_ports = [str(x["intValue"]) for x in probes[0]["anchor.observed_probe.targets.port_sample"]["arrayValue"]["values"]]
assert len(p_addrs) == 16 and p_addrs == [f"10.0.0.{i}" for i in range(16)], f"probe address_sample not capped to 16: {len(p_addrs)}"
assert len(p_ports) == 32 and p_ports == [str(p) for p in range(1000, 1032)], f"probe port_sample not capped to 32: {len(p_ports)}"
assert len(refusals) == 1, f"unexpected refusal records: {refusals!r}"
assert refusals[0]["anchor.refused.stage"]["stringValue"] == "handshake", f"unexpected refusal stage: {refusals[0]!r}"
assert refusals[0]["anchor.refused.probe_detail"]["stringValue"] == "tls-client-hello", "anchor.refused.probe_detail missing or altered"
assert refusals[0]["anchor.refused.payload_sample"]["stringValue"] == "16030100", "anchor.refused.payload_sample missing or altered"

c_attrs = by_id["101"]
c_relays = [x["stringValue"] for x in c_attrs["anchor.observed_flow.relays"]["arrayValue"]["values"]]
assert len(c_relays) == 16 and c_relays == [f"r{i}" for i in range(16)], f"relays not capped to 16: {len(c_relays)}"
assert c_attrs["process.executable.name"]["stringValue"] == "curl", "valid process.executable.name dropped!"
assert c_attrs["process.pid"]["intValue"] == "4242", "valid process.pid dropped!"
assert c_attrs["user.name"]["stringValue"] == "alice", "valid user.name dropped!"
assert c_attrs["user.id"]["stringValue"] == "1000", "valid user.id dropped!"

s_attrs = by_id["102"]
assert "anchor.observed_flow.relays" not in s_attrs, "oversized relays (>1024B JSON) was not dropped!"

print("ok    logs/inventory: resource scrub, body cleared, relays bounded, unknown keys stripped, valid keys preserved")
PY

echo "collector-check: all config validation and live pipeline checks passed"
