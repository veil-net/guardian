# The Guardian ⇄ Node Contract

This specification defines the manifest format, authentication scheme, renewal protocol, and telemetry export block shared between `guardian` (issuer) and `conflux` (node consumer). Any breaking change to the fields or behaviours below must be coordinated across both repositories following the release order at the end of this document.

| Repository | Implementation |
|---|---|
| `guardian` | `api/src/conflux-node/` (issuance), `api/src/conflux-node/conflux-node.machine.controller.ts` (renewal) |
| `conflux` | `internal/enrol/{manifest,auth,client}.go`, `internal/cli/enrol.go`, `internal/config/{export,spec}.go`, `internal/daemon/{bringup,supervisor,renew,renewal}.go` |
| `anchor` (upstream) | [`anchor/cmd/anchorctl/manifest.go`](https://github.com/veil-net/anchor) defines the base manifest envelope |

---

## 1. The envelope

A Guardian node manifest uses `anchor`'s standard anchor manifest format: padded standard base64 encoding of a JSON object (matching `anchorctl mint-anchor`). Both `anchor` and `conflux` reject other base64 variants.

`conflux` checks two envelope fields strictly without negotiation:

| Field | Required value | On mismatch |
|---|---|---|
| `formatVersion` | `1` | Rejected (`"the credential is format version N and this conflux understands 1; upgrade conflux"`) |
| `kind` | `"anchor"` | Rejected (`realm` manifests mint anchors and cannot start a node) |

Unrecognised fields are preserved verbatim across renewals: `enrol.Manifest` stores the document as `map[string]json.RawMessage`, and `WithRenewal` updates only `chain`, `notAfter`, `issuedAt`, valid `bootstrap` entries, and valid `fallbackPeers` entries (including `[]` to clear stale fallback endpoints), while removing `severedAt` if present. Guardian may therefore add informational fields without losing them on renewal, but **must never add a field that `conflux` is required to interpret without a coordinated release**.

### Fields written by Guardian

| Field | Required | Notes |
|---|---|---|
| `identity` | Yes | Inline hex raw seed (never a file path; file paths fail with `identity: file is corrupt`) |
| `genesis` | Yes | Hex genesis public key pinned by every anchor in the tree |
| `realm` | Yes | Guardian's realm ID (`anchor` and `conflux` read the realm from `chain`, not this label) |
| `chain` | Yes | Base64 credential chain, replaced in place on renewal |
| `notAfter`, `issuedAt` | Yes | RFC 3339 timestamps (`2006-01-02T15:04:05.000Z`) |
| `renewalUrl` | **Always (machine manifests)** | See §2 |
| `renewalAuth` | Yes | `"node-secret"`; see §3 |
| `renewalSecret` | Yes | Per-node bearer token; see §3 |
| `bootstrap` | Yes | This Guardian's genesis nodes (`host:port`), followed by upstream issuer bootstrap entries (which may include `anchorId@host:port`) |
| `fallbackPeers` | When non-empty | Stream-fallback endpoints (`<AnchorID>@(tls\|https)://...`) from active genesis nodes, followed by valid upstream entries |
| `taints` | Yes | Compartment labels (may be `[]` for the realm default); committed in `chain`, see §4 |
| `ipv4` | Standard members only | Overlay IPv4 CIDR; omitted on genesis nodes (`conflux seed`), forward-only gateways (`gateway: true`) and observers (`conflux observe`, no anchor) |
| `export` | Optional | OTLP export configuration; see §5 |
| `useExit` | Yes | Always `false`; `conflux` only enables exit routing via explicit CLI flags |
| `relay` | Genesis (`true`) / CLI control (`false`) | `true` on genesis nodes (`conflux seed`), `false` on CLI control manifests |
| `listenPort` | Genesis nodes only | Public listen port from `publicAddr` (overridable via `--port`) |
| `fallbackListen`, `fallbackDomain`, `fallbackPath`, `fallbackAfter` | Genesis nodes with fallback enabled | TCP fallback listener (`:<port>`), optional ACME domain (`tls: "acme"`), HTTPS path when HTTPS carrier is enabled, and optional `fallbackAfter` duration (`seedFallback` in `conflux/internal/cli/enrol.go`, supported by `conflux` at `enrol` and currently omitted by Guardian); imported once at `conflux enrol` |
| `gateway`, `exit` | Gateway members only | `gateway: true` (and `exit: true` for internet exit). Used by `conflux enrol` strictly to print the matching `Next:` command hint (`conflux up --serve-exit --gateway` or `conflux up --gateway --subnet SUBNET`); never applied automatically |
| `dataNode`, `outboundOnly` | Optional boolean hints | `dataNode: true` (commissioned as a PQC RAID data node; `conflux`-only) and `outboundOnly: true` (commissioned as outbound-only; also read directly by `anchorctl start -manifest`). Used by `conflux enrol` strictly to print the matching `Next:` command hint (`conflux datanode`, `--data`, or `--outbound-only`); never applied automatically by `conflux enrol`. When both `outboundOnly: true` and `dataNode: true` are set (without `exit`/`gateway`), `conflux enrol` prints `conflux up --outbound-only --data` rather than `conflux datanode` because `conflux datanode` has no outbound-only mode hint |

---

## 2. `renewalUrl`

```
https://<guardian-host>/nodes/<nodeId>/credential
```

`renewalUrl` is mandatory on every machine manifest (and asserted by Guardian's test suite). `conflux` treats manifests without renewal fields as fixed-term and lets them expire without renewing (`internal/enrol/auth.go`), and rejects manifests that include `renewalAuth` or `renewalSecret` without `renewalUrl`. The only manifests Guardian issues without `renewalUrl` are short-lived CLI control manifests (§8).

`conflux enrol --manifest FILE` extracts the origin (`scheme://host[:port]`) from `renewalUrl` and writes it to `conflux.json` as `apiBaseUrl`. Operators can still pass `--api` when the node reaches Guardian under a different hostname; when provided, `conflux enrol` verifies that `renewalUrl` matches the given host and rejects mismatches. `enrol.SameHost` is enforced on every subsequent renewal against the stored base URL.

Because `conflux` retains only the origin and Caddy routes `/nodes/<id>/credential` at root, Guardian validates at boot that `GUARDIAN_API_URL` is an origin with no path component. HTTPS is mandatory unless `CONFLUX_ALLOW_INSECURE_API=1` is set for local testing.

---

## 3. Authentication (`renewalAuth: "node-secret"`)

Guardian machines have no interactive user session and AnchorIDs are public, so Guardian uses `renewalAuth: "node-secret"` (distinct from `"anchor-id"` and `"firebase-id-token"` used by non-Guardian issuers):

```json
"renewalAuth": "node-secret",
"renewalSecret": "<nodeId>.<secret>"
```

`renewalSecret` is sent verbatim as the bearer token:

```http
Authorization: Bearer <renewalSecret>
```

Guardian formats the full token so `conflux` never has to assemble it. `<nodeId>` is Guardian's UUID for the node (matching `:id` in `renewalUrl`), and `<secret>` is 32 bytes of base64url-encoded CSPRNG output (neither contains `.`; Guardian splits on the first dot).

### Handling by side

**`conflux` (`internal/enrol/auth.go`):**

| `renewalAuth` | Behaviour |
|---|---|
| Absent or `"anchor-id"` | Sends no `Authorization` header (legacy compatibility) |
| `"node-secret"` | Sends `Authorization: Bearer <renewalSecret>`; fails if `renewalSecret` is empty |
| Any other value | Rejected with an error naming the unrecognised scheme (never falls back to unauthenticated) |

**Guardian:** Parses `Bearer <id>.<secret>`, verifies `<id>` equals the path `:id`, compares `<secret>` in constant time against the sealed database value, verifies the body's `anchorId` matches the stored node, and checks that both node and realm are active.

- Malformed requests (invalid header syntax, mismatched path/token ID, invalid JSON body) return `400`.
- All authorisation refusals (unknown node, bad secret, revoked node, archived realm, signer refusal) return a uniform `403` with identical body text to avoid leaking node existence or status; the detailed reason is recorded in `node_renewals`.
- Internal failures (such as an unavailable signer) return `5xx`.

### Revocation

Refusing renewal is Guardian's permanent revocation mechanism. Nothing is pushed to the node; its existing credential expires at `notAfter`. Credential lifetime (`GUARDIAN_NODE_CREDENTIAL_DAYS`) sets the maximum revocation latency (shortened operationally by issuing a realm block; see [compliance.md](../compliance.md#9-a-revoked-node-keeps-overlay-access-until-its-credential-expires)).

---

## 4. The renewal exchange

Request:

```http
POST /nodes/<nodeId>/credential
Authorization: Bearer <renewalSecret>
Content-Type: application/json

{"anchorId": "anchor<52 base32 characters>", "taints": []}
```

Response:

```json
{
  "chain": "<base64>",
  "notAfter": "2026-11-13T04:12:00.000Z",
  "bootstrap": ["genesis-1.example.gov:4700"],
  "fallbackPeers": [
    "anchor...@tls://genesis-1.example.gov:443",
    "anchor...@https://genesis-1.example.gov/anchor"
  ]
}
```

- `taints`: Sent by `conflux` for compatibility, ignored by Guardian; renewals always commit to the node's stored compartment set.
- `chain` and `notAfter`: `conflux` base64-decodes `chain` to raw bytes for `anchorctl renew -cred`, and rejects any response whose `notAfter` (RFC 3339, whole seconds) is already in the past according to the server's clock.
- `bootstrap` and `fallbackPeers`: Optional arrays. `conflux` replaces its stored `bootstrap` list only if every entry passes `ValidatePeers` (`[anchorId@]host:port`, no commas, valid decimal port). `fallbackPeers` uses `ValidateFallbackPeers` (`<AnchorID>@(tls|https)://...`), with an explicit `[]` clearing previously stored fallback endpoints. Guardian strips invalid upstream entries so they cannot prevent updates from propagating.

### Client retry behaviour and rate limits

`conflux` enforces HTTPS, same-host checks (max 2 same-host redirects), a 30-second timeout, and a 1 MiB response cap. It renews at two-thirds of `issuedAt..notAfter` (or earlier when `anchorctl events` emits `cred-renewal-due`, configured via `--cred-renewal-lead` on `up`/`proxy`/`seed`/`datanode`; or on startup if due or if clock skew previously exceeded 10 minutes). Running nodes retry failures once per minute; nodes starting on an expired credential retry with exponential backoff from 1 s to 30 s. Any non-2xx status is treated as a failure.

Guardian's rate limiter accommodates normal retries while capping abuse:

| Limit | Bucket | `429` header |
|---|---|---|
| 10 req/min | Per `(nodeId, client IP)` | `Retry-After` |
| 100 req/min | Per client IP across all nodes (checked first) | `Retry-After-address` |

IPv6 addresses are bucketed by `/64`.

`conflux` reads the HTTP `Date` header on every renewal response (including refusals) and refuses to start an anchor if host clock skew exceeds 10 minutes. Keep the Guardian host synced with NTP.

### Required invariants

- **Works after expiry:** A node powered off past `notAfter` renews on its next boot and retains its AnchorID and overlay IP (provided it started at least once before expiry and still has `manifest.b64`; if a manifest expired before first boot or was lost, re-download it from Guardian — Guardian re-signs lapsed manifests for the same identity).
- **No silent re-enrolment:** Renewal never generates a new identity or overlay address; `conflux` never falls back to enrolment and Guardian exposes no enrolment endpoint.
- **Same realm path:** `anchor` rejects replacement credentials that change a node's realm hierarchy, so Guardian always re-issues from the node's original sub-realm root.

### `ipv4`

Guardian allocates a per-node overlay IPv4 CIDR (for example `10.20.0.7/24`) from the sub-realm's pool and writes it into `ipv4`. `conflux enrol` imports it once into `conflux.json` (overridable via `conflux enrol --ipv4`) and does not re-read it on subsequent boots. If omitted, the node runs IPv6-only using its identity-derived overlay address.

`conflux`'s `ParseOverlayIPv4` (`internal/config/spec.go`) rejects non-IPv4 addresses, non-global-unicast addresses (loopback, link-local, multicast, broadcast), and `/0`. It does **not** reject `198.18.0.0/15`; Guardian rejects sub-realm CIDRs overlapping non-unicast ranges, `0.0.0.0/8`, or `198.18.0.0/15` (reserved for `anchor`'s IPv4 translation) at realm creation. When commissioning, Guardian assigns the lowest free IP unless an explicit address is requested (returning `400` if outside the realm range and `409` if already allocated to an active node).

### `taints`

Compartment labels within a realm, decided exclusively by Guardian and committed into the signed credential chain (`IssueAnchorCredRequest.taints`). Under `anchor`'s policy, two members in the same realm can exchange data only if one's taint set is a superset of the other's.

An empty list (`[]`) places the node in the realm's default flat compartment; `conflux` writes the imported list into `conflux.json` with no CLI override.

Validation rules: Guardian enforces non-empty printable ASCII, max 64 bytes, no commas, `+`, `@`, whitespace, or control characters, max 32 labels per node, and uniqueness (no duplicates); `conflux`'s `ValidateTaint` accepts printable non-space UTF-8 (with the same delimiters and byte/count limits) and collapses duplicate labels.

Guardian seals `taints` in PostgreSQL and returns them only to `guardian-admin` on the per-node compartments endpoint (never in fleet list responses).

---

## 5. The `export` block

Optional; when present, it matches `anchor.v1.ExportConfig` protojson field-for-field (including nanosecond duration fields such as `metricIntervalNanos`):

```json
"export": {
  "enabled": true,
  "endpoint": "guardian.example.gov:443",
  "insecure": false,
  "caCert": { "inline": "<base64 of the stack CA's PEM>" },
  "metrics": true,
  "flows": true,
  "serviceName": "anchord",
  "headers": { "authorization": "Basic <base64 nodeId:collectorSecret>" },
  "resourceAttributes": {
    "guardian_node": "<node uuid>",
    "guardian_node_name": "gateway-2",
    "guardian_realm": "realm…",
    "guardian_realm_name": "field",
    "guardian_role": "member"
  }
}
```

`conflux` writes this block directly into `anchord`'s config file, where unknown fields cause startup failure — so Guardian emits exact protojson names rather than custom aliases.

- **Identity overwrite:** The Guardian Collector replaces `guardian_node` with the authenticated username from the `authorization` header so a node cannot spoof another node's metrics.
- **`caCert`:** Under `GUARDIAN_TLS=internal`, Guardian embeds the stack CA PEM (base64-encoded inside `inline`) so nodes verify the Collector without installing a host CA. Under external/ACME TLS or `insecure: true`, `caCert` is omitted.
- **`flows`:** Controls `anchor`'s flow observer (`conflux up --observe`), probe summaries (`anchor.observed_probe`), relayed circuits (`anchor.circuit`), refusal rollups and host-defense alerts (`anchor.refused` with `stage="host_defense"`), and DataNode operation records (`anchor.data_op`). The observer and OTLP export run under the node's local runtime mode bits (`CAPABILITY_PROTECT`, `CAPABILITY_DISCOVERY`, `CAPABILITY_DATA_NODE`, and `CAPABILITY_DEFENSE` when commissioned with `defense: true` — note `anchor` also checks `CAPABILITY_DEFENSE` on active-defense policy RPCs; realm control powers such as `TELEMETRY`, `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, and `ALL` are never granted to node credentials) and pause export while the credential has expired or the realm chain is isolated/cut (`CredExpired() || RealmIsolated()`), while in-band telemetry pull continues within the realm.
- **Separate collector secret:** Each node receives a distinct `collectorSecret` so compromising the Collector cannot yield renewal credentials.
- **Import-once semantics:** `conflux enrol` validates the entire block (`Validate` in `internal/config/export.go` — rejecting invalid endpoints, unknown fields, missing signals, or malformed mTLS pairs, aborting enrolment on error) and copies it once into `conflux.json` if no `export` block already exists. Subsequent boots use `conflux.json` directly: `conflux` strips any `export` field via `Manifest.WithoutExport` before handing the envelope to `anchorctl start` or `observe -start` (leaving `manifest.b64` untouched on disk), so `anchorctl` never re-applies the manifest's `export` block over `conflux.json`.

---

## 6. Telemetry secrets are excluded from manifests

Guardian generates a single tree-wide telemetry secret when the guardian realm is created and never writes it into any manifest. In-band telemetry requires `CAPABILITY_TELEMETRY`, which is granted only to Guardian's internal admin nodes, never to fleet nodes.

---

## 7. Guardian invariants

Guardian must never:

- **Omit `renewalUrl` from a machine manifest** (§2).
- **Clamp node credential lifetimes to Guardian's own upstream delegation.** Member `notAfter` is `min(configured window, sub-realm delegation)` and genesis `notAfter` is the configured window. An upstream delegation lapse must not stop a self-hosted Guardian from renewing its own fleet (`anchor` handles upstream policy independently in `anchor/internal/realm/policy.go`).
- **Expose an unauthenticated enrolment route.** Nodes are commissioned by operators and installed via `conflux enrol`.
- **Require `conflux` to understand a new manifest field without a coordinated release** (§1).
- **Expose identity seeds, renewal secrets, or collector secrets outside manifest endpoints** (commissioning response, `GET /realms/:id/nodes/:id/manifest`, and the single response creating a CLI control manifest).
- **Grant realm control capabilities (`BLOCK`, `TAINT`, `SUBNETS`, `TELEMETRY`, `POLICY`, `DATA`, `ALL`) to fleet node manifests.** (`CAPABILITY_DEFENSE` is granted only to nodes commissioned with `defense: true`, following `anchor`'s design.)

---

## 8. Operator CLI control manifests

When `GUARDIAN_CONSOLE_CONTROL=off`, `POST /realms/:id/control-credentials` issues a fixed-term manifest for running control commands from an operator's workstation via `conflux`:

| Field | Value |
|---|---|
| `formatVersion`, `kind` | `1`, `"anchor"` |
| `identity` | Ephemeral hex seed generated for this request only; never stored in Guardian |
| `genesis`, `realm`, `bootstrap`, `fallbackPeers` | Same as a machine manifest (`fallbackPeers` omitted when empty) |
| `chain` | Credential under the realm root carrying requested capabilities (`CAPABILITY_BLOCK`, `CAPABILITY_TAINT`, `CAPABILITY_SUBNETS`, `CAPABILITY_POLICY`, `CAPABILITY_DATA`, `CAPABILITY_DEFENSE`) plus `CAPABILITY_PROTECT` for `conflux up --no-ipv4`, for 1–24 hours |
| `notAfter`, `issuedAt` | Validity window |
| `taints` | `["guardian-cli-<32 hex>"]` (isolated compartment that cannot exchange data with member nodes; control orders still pass) |
| `relay`, `useExit` | `false`, `false` |
| `renewalUrl`, `renewalAuth`, `renewalSecret` | **All omitted** so `conflux` treats the manifest as fixed-term |
| `ipv4`, `export`, `listenPort`, `lanDiscovery` | Omitted |

Operators install the manifest on a host without an existing `conflux` credential, run control commands (`conflux connect`, `block`, `unblock`, `blocks`, `quarantine`, `unquarantine`, `quarantines`, `jit`, `revoke-jit`, `jits`, `taints`, `subnets`, `telemetry`, `kill-flows`, `rekey`, `snapshot`, `policy-rules`, `rate-limits`, `residency`, `canary`, `active-defense`, `host-defense`, `crypto-gate`, `dns`, `data`, `data-acl`, `data-freeze`), and clean up with `conflux uninstall --yes`.

---

## Reference sample

[`samples/node.manifest.b64`](samples/node.manifest.b64) contains a complete member manifest fixture signed under the repository's committed test tree (`ci/tree/`) using reserved hostnames (`guardian.example`, RFC 2606) and throwaway keys. Consumers can use it to test base64 decoding, field parsing, renewal rewriting, and round-tripping.

Production `anchord` and `conflux` binaries will not start an anchor with this sample because they pin the single production genesis key; only test builds pinned to `ci/tree/genesis.pin` accept it. `conflux-node.sample.spec.ts` asserts that the fixture matches Guardian's current manifest builder byte-for-byte.

---

## `conflux` invariants

`conflux` must never:

- Fall back to unauthenticated renewal on an unrecognised `renewalAuth` value (§3).
- Overwrite an existing manifest during `conflux enrol`.
- Re-read `ipv4` or `export` from `manifest.b64` after initial import (§4, §5).
- Change request behaviour for manifests with absent `renewalAuth` or `renewalAuth: "anchor-id"` (pinned by `internal/enrol/alpha_test.go`).

---

## Release order

**Ship `conflux` first.** Because older `conflux` builds reject unknown `renewalAuth` values or missing CLI support, any contract addition required on the node must be released in `conflux` and deployed to target hosts before Guardian starts emitting it.
