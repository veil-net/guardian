# The overlay

Guardian operates a self-hosted subtree of an [anchor](https://github.com/veil-net/anchor) overlay realm tree: holding the private key for its own guardian realm, delegating sub-realms beneath it, and commissioning and renewing member nodes without external runtime dependencies once bootstrapped.

For the wire-level manifest and renewal specification shared with `conflux`, see [contracts/guardian-node.md](contracts/guardian-node.md).

---

## Two words called "realm"

| Term | Meaning |
|---|---|
| **Keycloak realm** | `guardian` inside Keycloak — operator authentication and RBAC roles ([identity.md](identity.md)). |
| **Overlay realm** | A cryptographic root key and its signed delegation tree — isolates groups of network nodes (this document). |

---

## The three tiers

```
                        ┌──────────────────────────────────────┐
   upstream issuer      │   parent realm                       │
   (optional renewal)   │   ── the only outbound delegation    │
                        └──────────────────┬───────────────────┘
                                           │  delegation (HTTPS renewal,
                                           │  or offline file update)
                                           ▼
   ┌─────────────────────────────────────────────────────────────────────────┐
   │  GUARDIAN REALM            root key held here, private half sealed      │
   │                                                                          │
   │  genesis nodes             publicly reachable · bootstrap list in        │
   │  ● ● ●                     every manifest · relay for sub-realms         │
   │                            beneath · carry no sub-realm user data        │
   └───────┬─────────────────────────┬──────────────────────────┬────────────┘
           │ delegation              │ delegation               │ delegation
           │ (renewed locally)       │                          │
           ▼                         ▼                          ▼
   ┌───────────────┐        ┌───────────────┐          ┌───────────────┐
   │ SUB-REALM     │        │ SUB-REALM     │          │ SUB-REALM     │
   │ "office"      │        │ "field"       │          │ "lab"         │
   │  ● ● ● ●      │        │  ● ● ●        │          │  ● ●          │
   │ member nodes  │        │ member nodes  │          │ member nodes  │
   └───────────────┘        └───────────────┘          └───────────────┘
      devices and gateways connecting their networks
```

### What may talk to what

`anchor` enforces every rule per frame in [`internal/realm/policy.go`](https://github.com/veil-net/anchor/blob/main/internal/realm/policy.go), `orders.go`, and `block.go`:

| Operation | Policy |
|---|---|
| **Connect** | Same realm, or one realm is an ancestor of the other along the same lineage (never across a lapsed delegation) |
| **Relay** | Same realm, or the relay is in an ancestor realm (never across a lapsed delegation) |
| **Data** | **Same realm only** |
| **Telemetry** | Same realm only, via a signed order carrying `CAPABILITY_TELEMETRY` across the full chain — issued only to Guardian's per-realm admin node ([observability.md](observability.md)) |
| **Block** | Same realm only, carrying `CAPABILITY_BLOCK` — held only during an operator action ([Realm control](#realm-control)) |
| **Taint / Subnets** | Same realm only, carrying `CAPABILITY_TAINT` or `CAPABILITY_SUBNETS` — held the same way |

Key architectural consequences:

- **Genesis nodes cannot read or inject sub-realm traffic:** Relaying flows down the hierarchy while end-to-end data sessions strictly require same-realm membership.
- **Sub-realms are flat data domains:** Any gateway and the devices using it must belong to the same sub-realm. Moving a node to another sub-realm requires re-commissioning it, so plan sub-realm boundaries before rolling out nodes.
- **IPv4 ranges can overlap across sub-realms:** Because overlay addresses are resolved only between peers allowed to exchange data, two sub-realms may safely reuse `10.20.0.0/24`.

### Who renews what

```
  upstream issuer  ──renews──▶  this Guardian's delegation (optional outbound HTTPS)
                                POST <renewalUrl>  ·  Bearer <guardianId>.<secret>

  this Guardian    ──renews──▶  its own genesis node credentials
                   ──renews──▶  every sub-realm delegation
                   ──renews──▶  every sub-realm node credential
```

Fleet nodes communicate only with this Guardian for renewal.

**Resilience to upstream expiry:** If Guardian's own delegation from its upstream issuer expires, `anchor` cuts the tree at that link rather than revoking existing anchors (`Chain.CutDepth`). Already-issued nodes in a sub-realm continue exchanging data with each other using this Guardian's genesis nodes as bootstraps and relays. Only upstream peering/relays and issuing/renewing new credentials beneath the expired link pause (`realm.CanIssue`) until a refreshed guardian credential is adopted.

Accordingly, member node credentials are clamped to their **sub-realm's** delegation expiry rather than Guardian's upstream delegation (`api/src/conflux-node/conflux-node.credential.ts`). If Guardian's current credential has `pathLen = 0` (so existing sub-realms can no longer be re-signed), nodes in those sub-realms receive the standard configured window rather than being clamped to an expired sub-realm date; once a delegation with `pathLen >= 1` is restored, Guardian re-signs sub-realms and resumes clamping on the next renewal.

---

## The credential this guardian is given

Guardian bootstraps from a single base64-encoded `anchor` realm manifest placed at `secrets/guardian_credential` (validated by `setup.sh`). At startup the API verifies it, seals the realm root private key into PostgreSQL, and never returns it over the API.

| Field | Purpose |
|---|---|
| `formatVersion` | Must equal `1` |
| `kind` | Must equal `"realm"` |
| `pub`, `key` | Public and private halves of this Guardian's root key (`key` is sealed immediately on ingestion) |
| `genesis` | Genesis public key pinned by every anchor in the tree |
| `parent` | Parent realm that issued this delegation |
| `chain`, `notAfter` | Signed delegation chain and expiry |
| `severedAt` | Optional earlier expiry of an ancestor link (informational; unaffected by local renewal) |
| `bootstrap` | Upstream bootstrap peers appended after this Guardian's own genesis nodes and updated on renewal |
| `fallbackPeers` | Optional fallback bootstrap peers carried in the manifest when primary peers are unreachable |
| `renewalUrl`, `renewalToken` | Optional HTTPS renewal pair (both present for online renewal, or both omitted for air-gapped/offline operation) |
| `realmId` | Optional realm ID (verified against the chain when present) |
| `guardianId`, `guardianName` | Optional upstream issuer metadata (for example from VeilNet's `traveller` issuer) |
| `issuedAt` | Issuance timestamp; a newer file for the same realm triggers re-adoption |
| `release` | Optional upstream release note (ignored; Guardian pins its own `conflux` release and verifies `anchord` matches `genesis` at boot; see [deployment.md](deployment.md#conflux-and-the-anchor-pair)) |

### Online, offline, and expired delegations

- **Online renewal:** When `renewalUrl` and `renewalToken` are present, Guardian renews its delegation in the background ahead of `notAfter`. Renewal failures are logged and do not interrupt active nodes. On adoption of a renewed chain, `RealmService.replaceRootChain` calls `renewDelegations({ all: true })` immediately so sub-realm delegations pick up the fresh chain; the root admin node re-signs on `AdminNodeService.reconcile`'s next round, and fleet nodes adopt it on their next scheduled renewal.
- **Offline operation:** Without a renewal pair, Guardian never makes outbound renewal calls and reports renewal status as `offline`. To update an offline delegation, replace `secrets/guardian_credential` with a newly issued credential for the same realm and run `docker compose restart api`. Guardian adopts credentials with a newer `issuedAt` and re-signs sub-realm delegations while preserving the root seed, telemetry secret, sub-realms, and nodes. A credential for a different realm is rejected (`credentialRefused`) while keeping the running realm intact.
- **Expired delegations:** Fresh adoption requires a live (unexpired) credential; `anchord` refuses expired links. Once already adopted, if a delegation later expires while running, existing nodes continue operating in-realm while new commissioning and renewals pause until a valid delegation is adopted.

### Delegation depth (`pathLen`)

Delegation depth is governed strictly by the signed `pathLen` inside the verified chain. If `pathLen` is `0`, sub-realms cannot be created and all nodes live in the guardian realm itself (Guardian surfaces this during `setup.sh`, at ingestion, and on the status API).

Because `anchor`'s `CheckChain` verifies chains ending in an anchor subject rather than bare realm delegations, Guardian mints an ephemeral throwaway anchor credential under the realm and verifies it against the pinned genesis key on every ingestion, renewal, and sub-realm delegation.

---

## Nodes

### Commissioned, never enrolled

Guardian exposes no self-service enrolment endpoint. Every node is commissioned ahead of time by an authorised operator: Guardian generates the identity, signs its credential, allocates its overlay IP, and outputs a single manifest file. Unlike public self-service realms where anonymous hosts can mint unattributed identities, every Guardian node has a known commissioner and revocable record.

**Node ownership:** Every commissioned node has an `owner_subject` — defaulting to the commissioning operator and reassignable by a manager (`PATCH /realms/:realmId/nodes/:id`, logged in `control_events`, filterable via `?owner=`, and exported in `machine-inventory`). For `guardian-user` accounts, ownership is their exact access boundary (read-only view plus manifest download for owned active nodes; `404` on unowned nodes). Revoked nodes retain their historical owner.

### What a node does follows from where it sits

| Property | Guardian realm | Sub-realm |
|---|---|---|
| Role | `genesis` | `member` |
| `publicAddr` | **Required** | **Rejected** |
| Included in manifests' `bootstrap` | Yes | No |
| Relays traffic for | All sub-realms beneath | Own realm only |
| Exchanges data with | Other genesis nodes only | Own sub-realm only |
| Carries application data | No | Yes |

Roles are derived automatically from the target realm rather than passed as flags, preventing invalid combinations such as a member node in the genesis tier.

### The manifest

A base64-encoded JSON file containing the node's raw identity seed, credential chain, bootstrap list, renewal URL, and per-node renewal bearer. **Treat it like an SSH private host key** — anyone possessing it can impersonate and renew the node. See [contracts/guardian-node.md](contracts/guardian-node.md) for the complete schema.

### Renewal and revocation

Nodes renew automatically via `POST /nodes/<id>/credential` with `Authorization: Bearer <nodeId>.<secret>` and `{"anchorId": "anchor…", "taints": […]}`. Renewals succeed even after a credential has expired (a machine powered off for weeks renews on boot and keeps its AnchorID and overlay IP).

Permanent revocation works by refusing future renewals, so access ends at credential expiry (`GUARDIAN_NODE_CREDENTIAL_DAYS`, default and maximum 90 days). For immediate removal within minutes, pair revocation with a realm block (below).

### Realm control

`anchor` provides seven same-realm control capabilities: `telemetry` (read status), `block` (exclude/unblock a peer), `taint` (move a peer's compartments dynamically), `subnets` (update advertised routes), `policy` (replicated realm policies, quarantines, and JIT grants), `data` (data-node bucket ACLs and write freezes), and `defense` (active-defense policies such as canaries, tarpits, mirages, egress freezes, and redirects).

With console control enabled (the default), only Guardian's per-realm admin nodes ever receive control capabilities:

- **Standing read capability:** `CAPABILITY_TELEMETRY` on a 7-day credential renewed daily.
- **Short-lived write capabilities:** `AdminNodeService.withPower` mints a 10-minute credential adding the single required capability, executes the operator's action, and immediately restores the standing read-only credential. Because peers validate blocks and taint records as of their signing timestamp, actions persist after the temporary credential expires.
- **No cross-node control capabilities on fleet nodes:** Fleet nodes carry only their local runtime mode bits (`CAPABILITY_PROTECT`, `CAPABILITY_DISCOVERY`, `CAPABILITY_DATA_NODE`), plus `CAPABILITY_DEFENSE` when commissioned with `defense: true` (following `anchor`'s design, where `CAPABILITY_DEFENSE` enables `conflux host-defense` telemetry and the active-defense RPCs; DNS canary `PublishDNS`/`DeleteDNS` additionally require `CAPABILITY_POLICY`). Fleet node credentials never carry `TELEMETRY`, `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, or `ALL`.

Sub-realms are delegated the capabilities Guardian holds (subject to what Guardian's own upstream delegation grants).

| Action | Location | Role | Behaviour |
|---|---|---|---|
| **Block** | Node sheet, or *Also block it now* during revocation | `guardian-admin` | Publishes a realm block with reason and optional expiry. Requires the admin node to have met the target node at least once; offline nodes not yet met cannot be blocked until seen. |
| **Unblock** | Node sheet or realm **Blocks** card | `guardian-admin` | Lifts an active block across the realm regardless of who issued it. |
| **Incident response** (`quarantine`, `unquarantine`, `kill-flows`, `rekey`, `snapshot`, `quarantines`) | Node sheet / API | `guardian-admin` and service accounts with `node-control:write` (`quarantine`, `unquarantine`, `kill-flows`, `rekey`); `admin`/`manager`/`auditor` and non-`owned-nodes` service accounts with `telemetry:read` + `flow-records:read`, plus `inventory:read` for `includeCbom` (`snapshot`); `node-control:read`/`policies:read`/`nodes:read`/`telemetry:read` (`GET quarantines`) | Soft-quarantines a member (`POST .../nodes/:id/quarantine`), lifts a quarantine (`DELETE .../nodes/:id/quarantine`), terminates active flows (`POST .../nodes/:id/kill-flows`), triggers peer key rotation (`POST .../nodes/:id/rekey`), collects a point-in-time node snapshot (`POST .../nodes/:id/snapshot`), or lists active quarantines (`GET .../quarantines`). |
| **Compartments** | Node sheet | `guardian-admin` | Sends a `Taints` order replacing the node's active compartments (`[]` = realm default). Persists across node restarts via signed taint records even though renewals keep the commissioned taint set. |
| **Networks** | Node sheet | `guardian-manager` | Queries and updates advertised routes (interface names, private CIDRs, `*`, optionally compartment-bound such as `lan0@finance`). Persists across restarts until overridden by `conflux up --subnet`. |
| **Blocks in force** | Realm page | `user` (owned) / `manager` / `auditor` / `admin` | Lists active blocks held by the realm's admin node. |
| **Control activity** | Realm page | `manager` (permitted) / `auditor` / `admin` | Audit log of all control actions and refusals (actor, target, source IP, error text). |
| **Access grid** | Realm page | `guardian-admin` | Overview of every active node's commissioned and moved compartments (`GET /realms/:realmId/compartments`). |

Setting `GUARDIAN_CONSOLE_CONTROL=off` keeps admin nodes strictly read-only (`CAPABILITY_TELEMETRY` only) and moves write actions to short-lived CLI control manifests.

#### From the CLI, with console control off

When `GUARDIAN_CONSOLE_CONTROL=off`, the Console remains read-only for blocks, compartments, and subnets, and exposes **Control from the CLI** on each realm page (`POST /realms/:id/control-credentials`):

- **Ephemeral fixed-term manifest:** Guardian generates a fresh identity seed, signs a 1–24 hour credential carrying the requested capabilities (role-gated: `guardian-admin` for `block`/`taint`/`policy`/`data`, `guardian-manager` for `subnets`), returns it once, and stores neither the seed nor credential.
- **Isolated and non-relaying:** Assigned a unique compartment (`guardian-cli-<32 hex>`) and `"relay": false` so it exchanges no application data and relays no traffic.
- **Audited:** Every issuance and refusal is logged as `credential-issued` in `control_events`.

Run the control manifest on an operator workstation that does not already hold a `conflux` node credential (never overwrite a managed node's credential):

```console
$ sudo conflux enrol --manifest <realm>-control.b64 && rm <realm>-control.b64
$ sudo conflux up --no-ipv4           # add --lan-discovery no if needed

# Connect first so the control anchor meets the target node before blocking:
$ sudo conflux connect -to <AnchorID>
$ sudo conflux block -target <AnchorID> -reason 'reported lost'
$ sudo conflux unblock -target <AnchorID>
$ sudo conflux taints -peer <AnchorID> -set finance
$ sudo conflux subnets -peer <AnchorID> -set lan0

# Clean up when finished (manifest also expires automatically):
$ sudo conflux uninstall --yes
```

`conflux` forwards unrecognised subcommands (`connect`, `block`, `unblock`, `taints`, `subnets`) directly to its embedded `anchorctl`. Changes applied via CLI take effect on the overlay immediately; Guardian's database compartment grid reflects console-initiated moves only.

### Replicated policies, active defense, and temporary access (JIT)

On top of `CAPABILITY_POLICY`, Guardian manages replicated realm policies and time-bounded JIT grants under `/realms/:realmId/policies` and `/realms/:realmId/jit-grants` (Console: **Network › Policies** and **Network › Temporary access**, with active deception and traps under **Defence**):

| Kind / Endpoint | Role & scope | Behaviour |
|---|---|---|
| **Network rules, rate limits, residency, canary, crypto gate, DNS** (`GET/POST/PUT/DELETE /realms/:realmId/policies`) | `policies:read` (`auditor`, `manager`, `admin`); `policies:write` (`manager` operator on realm, `admin`) | Published through the realm's admin node with short-lived `CAPABILITY_POLICY`. Callers without `policies:write` + realm `operator` access receive redacted compartment labels (`taintRedacted: true`, `taintsRedacted: true`). `scrubBindings` strips raw taint labels from error messages/logs, and `control_events.details` records `taintCount` only (no raw taint labels). |
| **Rule simulator** (`POST /realms/:realmId/policies/rules/simulate`) | `policies:read` (simulating `sourceKind: "taint"` requires `policies:write` + realm `operator` access) | Evaluates a hypothetical packet in canonical `anchor` order (`priority DESC`, `deny` before `allow`, `id ASC`), returns the verdict, trace, and shadowed rules (skipping taint-to-taint shadowing for non-operators to prevent equality oracles). Unknown `targetNodeId` returns `404`. |
| **Reversible active defense** (`tarpit`, `mirage`, `freeze-egress`) | `policies:write` | New or updated canary and active-defense policies require `defense: true` on target nodes (pre-upgrade active rows keep renewing and reconciling). Optional finite TTL accepted up to `MAX_WIRE_TIME_MS` (year 2116), or persistent (`notAfter: null`); `notAfter: null` and finite windows exceeding `7d - 5m` are backed by a rolling `7d - 5m` wire lease renewed periodically while active (while finite windows `<= 7d - 5m` fit in a single wire lease and are not renewed). `Tarpit`, `Mirage`, and `Redirect` specs carry no `reason` field on the wire; only `FreezeEgress` carries `reason`. |
| **Redirect & promote-to-block** (`kind: "redirect"`, `POST .../policies/:id/promote-to-block`) | `policies:write` **and** `node-control:write` (`guardian-admin`, realm `operator`) | Redirects matched traffic to a distinct honeypot node (new or updated policies require `defense: true` on both target and honeypot nodes; pre-upgrade active rows keep renewing and reconciling). Promoting an active defense policy replaces it with a realm-wide peer block and retires the temporary policy. |
| **Offline JIT grants** (`GET .../jit-grants`, `POST .../requests`, `POST .../:id/{approve,deny,extend,revoke}`) | `jit-grants:read` (`user` owned-node, `auditor` read-only, `manager`, `admin`); `requests` is `@HumanOnly()` + `jit-grants:read` (non-auditor); `approve`/`deny`/`extend` are `@HumanOnly()` + `jit-grants:write`; `revoke` allows service accounts with `jit-grants:write` | **Strict two-person separation of duties:** there is no direct self-grant endpoint (`POST .../jit-grants` does not exist). Every requester — including `guardian-admin` — submits a request (`POST .../requests`); a different human operator approves or denies it. Self-approval and self-extension return `403` for every role. Viewer-only `guardian-manager` and `guardian-user` accounts may request only when owning the target or client node. Revoking an active grant severs flows carrying its `grantId`. |

### Encrypted object storage & overlay S3 gateway

Storage nodes commissioned with `dataNode: true` run an erasure-coded object store and an optional dual-stack S3 gateway listening across the VeilNet overlay:

- **Dual-stack overlay S3 gateway (`--s3-listen overlay:<port>`):** Resolves over both overlay IPv6 (`http://[<overlayIpv6>]:<port>`) and static overlay IPv4 (`http://<address>:<port>`), plus local loopback (`127.0.0.1:<port>`) on the node itself. Hints are stored post-commission via `PATCH /realms/:realmId/nodes/:id` (`dataZone`, `dataS3Endpoint`, `dataMaxSize`; `409` on non-data or revoked nodes).
- **Quotas (`--data-max-size` / `--no-data-max-size`):** Bounded by the operator-configured node quota (e.g. `500GiB`, `2TiB`) or free disk when omitted. Guardian stores `dataMaxSize` as an informational hint alongside live Prometheus capacity metrics.
- **Persistent host credentials (`conflux s3 export` / `rotate`):** S3 SigV4 credentials live on the storage node host (`/var/lib/conflux-s3/s3.ini`). Operators may opt in to sealing a node's keypair in PostgreSQL (`PUT/DELETE /realms/:realmId/data/nodes/:id/s3-credentials`, AES-256-GCM via `SealService`, `nodes.data_s3_secret_sealed`, never echoed in plaintext) for one-click Explorer reconnects and scoped MCP agents.
- **Ephemeral `StartForward` S3 explorer:** The console and MCP server open short-lived userspace VeilNet bridges using `anchor`'s `StartForward`/`StopForward` RPCs (`POST /realms/:realmId/data/s3/sessions`, `DELETE .../:sessionId`) to list, inspect (`HEAD`), upload (single-PUT streaming for objects `<= 32 MiB`, automatic 32 MiB chunked S3 multipart uploads via `POST .../uploads`, `PUT .../uploads/:uploadId/parts/:partNumber`, `POST .../uploads/:uploadId/complete` with a 2 MiB JSON cap for up to 10,000 parts, and `DELETE .../uploads/:uploadId` so large files pass reverse-proxy upload limits; streaming PUTs bypass the 100 KB JSON body cap), and delete objects/buckets without storing credentials in the browser or exposing storage ports outside the overlay. At the BFF edge, upstream JSON `502`/`504` responses are remapped to wire HTTP `503` with `X-Guardian-Upstream-Status` (restored onto `ApiError.status` by `read()`) so Cloudflare Tunnel preserves Guardian's structured JSON error body. Human sessions always require `data-nodes:write` and realm `operator` access (`guardian-user` and `guardian-auditor` cannot open any S3 session, even read-only, or manage saved credentials); scoped service accounts may open saved-credential read sessions with `data-nodes:read` and realm `viewer` access (supplying keys, `save: true`, or `taints` requires `data-nodes:write`).

---

## The operator flow, end to end

```console
# 1. Run the setup wizard (imports secrets/guardian_credential, writes secrets/.env, starts the stack):
$ ./setup.sh

# 2. Commission at least one publicly reachable genesis node in the guardian realm:
POST /realms/<guardian-realm-id>/nodes
     { "name": "genesis-1", "publicAddr": "guardian.example.gov:4700" }

# 3. Create a sub-realm (requires pathLen >= 1):
POST /realms  { "name": "office", "cidr": "10.20.0.0/24" }

# 4. Commission member nodes (optional taints and static overlay IP):
POST /realms/<office-realm-id>/nodes
     { "name": "gateway-1", "taints": ["office"] }

POST /realms/<office-realm-id>/nodes
     { "name": "gateway-2", "taints": ["office"], "address": "10.20.0.50" }

# 5. Or commission an observer: a member that runs no anchor and records flows only:
POST /realms/<office-realm-id>/nodes
     { "name": "scan-01", "observer": true }
```

Install the matching `conflux` binary (`GET /conflux` lists the release pinned by this Guardian) on each target machine and enrol its manifest:

```console
$ sudo install -m 0755 conflux /usr/local/bin/conflux
$ sudo conflux enrol --manifest gateway-1.b64
$ sudo conflux up --observe --subnet 192.168.20.0/24
```

Omit `--observe` if the node was commissioned with `"flows": false` ([observability.md](observability.md#flows)). Once started, the node renews its credential automatically, exports telemetry, and keeps a stable overlay IP across reboots.

### Common `conflux` launch modes

| Use case | Command |
|---|---|
| Standard overlay host | `sudo conflux up` (TUN device, requires `CAP_NET_ADMIN`) |
| Private subnet gateway | `sudo conflux up --subnet 10.0.0.0/24` (repeatable, private CIDRs only) |
| Internet exit node / client | `--serve-exit` / `--use-exit` (explicit CLI flags only; never inherited from manifest) |
| Unprivileged userspace proxy | `sudo conflux proxy 8080=127.0.0.1:3000` (also supports `--subnet` and exit flags) |
| Genesis relay node | `sudo conflux seed` (or `conflux up`) on the host matching `publicAddr` |
| Observer (commissioned with `"observer": true`) | `sudo conflux observe --yes`: records flows for this Guardian with no anchor, no TUN device and no overlay address (`--yes` because `conflux enrol` leaves the machine set to run an anchor, which `observe` asks before replacing) |
| Serial / radio uplink | Add `--uplink /dev/ttyUSB0:115200` |

Remember: a subnet gateway and every peer accessing its advertised subnet must reside in the same sub-realm.

---

## Ports

| Service | Host Port | Reachable by | Docker Network |
|---|---|---|---|
| Caddy | **443** (only published port) | Browsers, renewing/exporting nodes, CRL clients, MCP clients | host, `guardian-edge` |
| Console (`app`) | — | Caddy (all UI routes) | `guardian-edge` |
| Keycloak | — | Caddy (`/auth/*`) | `guardian-edge`, `guardian-internal` |
| API (`api`) | — | Caddy (`POST /nodes/:id/credential`, `GET /ca/*`); Console & MCP internally | `guardian-edge`, `guardian-internal` |
| MCP (`mcp`) | — | Caddy (`/mcp`) | `guardian-edge` |
| OTel Collector | — | Caddy (OTLP/gRPC paths) | `guardian-edge`, `guardian-internal` |
| PostgreSQL, Prometheus | — | Internal stack services only | `guardian-internal` |
| Admin nodes (in `api`) | Ephemeral outbound UDP | Dials this Guardian's genesis nodes, then the issuer's bootstrap addresses; accepts no inbound connections | `guardian-edge` |

Genesis node UDP ports live on the operator's genesis hosts, not on the Guardian control-plane host. Guardian stores their `publicAddr` values for manifests and connects to them outbound from its admin nodes, along with the issuer's bootstrap addresses from its credential, so admin nodes reach members through the tree above when no genesis node of Guardian's own is commissioned.

---

## Related

- [contracts/guardian-node.md](contracts/guardian-node.md) — manifest and renewal protocol specification
- [observability.md](observability.md) — in-band telemetry, OTLP metrics, flows, and PQC inventory
- [deployment.md](deployment.md) — host prerequisites, installation, and upgrades
- [compliance.md](compliance.md) — security review of exposed edge endpoints
