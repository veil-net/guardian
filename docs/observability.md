# Observability

Because an `anchor` overlay has no central connection broker, Guardian combines two telemetry mechanisms built into `anchor`: **in-band telemetry** for live node status, and **OTLP export** for time-series history, flow visibility, and post-quantum cryptographic inventory.

---

## Two telemetry paths

| Aspect | In-band telemetry | OTLP export |
|---|---|---|
| Mechanism | An anchor orders a member of its own realm to report live status | `anchord` pushes OTLP metrics and flow records to the Collector |
| Payload | Uptime, known peers, connections, reachability, MTU, advertised/accepted routes, and daemon counters (peers appear only by short ID where a counter includes them; never peer lists, traffic, or taint names) | `anchor_*` metrics plus flow records (peers, addresses, destination ports, byte/packet counts, and handshake cryptography unless disabled per node) |
| Transport | Over the overlay (direct or relayed) | Outbound HTTPS/gRPC over IP to Caddy → Collector |
| Authorisation | Signed overlay order requiring same-realm membership and `CAPABILITY_TELEMETRY` across the full chain; members cannot opt out | Configured in `conflux.json` at enrolment (`export` block) |
| Retention | Point-in-time snapshot only | Prometheus (90 days default) and PostgreSQL `inventory_flows` (90 days from last sighting) |
| Role in Guardian | Primary source for live node status | Historical charts, flows, PQC inventory, and live fallback |

### In-band polling via per-realm admin nodes

Because telemetry orders only cross within the same overlay realm and each `anchord` hosts one anchor, the `api` container runs one lightweight **admin node** per active realm under `/var/lib/anchor/admin/` (`api/src/observability/admin-node.service.ts`). Each daemon runs with `-allow-credentials=false` so it can never mint credentials and signs only its own orders, blocks, and taint records.

Key properties of admin nodes:

- **Automatic lifecycle:** Created in the same transaction as its overlay realm (stored in `admin_nodes`, separate from fleet `nodes`) and kept running by the API.
- **No user data:** Assigned a unique taint (`guardian-admin-<random>`) that no fleet node shares, preventing peer-to-peer data exchange while still permitting control orders.
- **Outbound-only:** No TUN interface, no relaying, no port mapping, and no LAN discovery. Dials the fleet's bootstrap peers over outbound UDP without publishing any port: this Guardian's own genesis nodes first, then the issuer's addresses from its credential, as every member does, so a Guardian with no genesis node of its own still reaches its members through the tree above. Persists realm block state across API restarts.
- **Short-lived read credential:** Holds a 7-day credential renewed daily via `SetRealmCred` carrying only `CAPABILITY_TELEMETRY`.
- **On-demand control capabilities:** For a block, taint move, subnet update, policy push, data-plane action, or active-defense action (`block`, `taint`, `subnets`, `policy`, `data`, `defense`), `AdminNodeService.withPower` mints a 10-minute credential adding the requested capability or capability array, executes the action, and immediately restores the standing read-only credential (with reconciliation if restoration fails). See [overlay.md](overlay.md#realm-control).

A background poller queries all active nodes every `GUARDIAN_INBAND_INTERVAL_SECONDS` (default 30 s, range 5–300 s; 10 s order timeout) and caches the latest response per node so API reads never fan out per request. Unreachable nodes trigger a connect attempt for the next round. Cached in-band readings remain authoritative for three intervals before falling back to OTLP. Node OTLP export intervals default to 60 s (`GUARDIAN_METRIC_INTERVAL_SECONDS`, range 5–3600 s).

Because `anchor` intersects capabilities down the delegation chain, Guardian can grant `CAPABILITY_TELEMETRY` only when its own upstream delegation includes it. Sub-realms receive the realm capabilities Guardian holds for their admin nodes (`telemetry`, `block`, `taint`, `subnets`, `policy`, `data`, `defense`) and runtime mode bits (`protect`, `discovery`, `data_node`); fleet nodes carry only their commissioned runtime mode bits, plus `CAPABILITY_DEFENSE` when commissioned with `defense: true` (following `anchor`'s design for `host-defense` metrics and active-defense RPCs; DNS canary writes additionally require `CAPABILITY_POLICY`), and never `TELEMETRY`, `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, or `ALL`. If the upstream delegation withholds telemetry, admin nodes run without it and the Console falls back to OTLP. Once issued, in-band telemetry continues working even if the upstream delegation above Guardian expires.

### OTLP export alongside renewal

Nodes already reach Guardian over HTTPS port 443 to renew credentials, so routing OTLP/gRPC through Caddy requires no additional firewall rules. For isolated sites where sub-realm nodes cannot reach Guardian directly over IP, point their `export.endpoint` to a local OTel Collector that forwards upstream.

---

## Privacy boundaries

Overlay data privacy and operational telemetry have distinct boundaries:

- **Overlay traffic privacy is enforced cryptographically:** Genesis nodes relay sub-realm circuits without being able to decrypt them or inject traffic. Onion routing hides destinations from relays, and `MayExchangeData` enforces same-realm boundaries at both endpoints.
- **Operational telemetry leaves nodes over IP:** OTLP export bypasses overlay realm policy because `anchord` sends metrics and flow records directly to the configured Collector endpoint.

Specifically:

> Genesis nodes relay sub-realm traffic without reading or injecting payloads. Operators see only what commissioned nodes report about themselves — live status via the realm's admin node, and OTLP metrics/flows as configured at commissioning.
>
> In-band telemetry carries no traffic or peer lists (only aggregate counters, with peer short IDs where a metric labels them).
>
> **OTLP flow records contain traffic metadata** (enabled by default, opt-out per node at commissioning): peer AnchorID, overlay addresses, transport, destination port, and byte/packet counts (no payloads; relayed circuits report only adjacent hops and byte counts). For non-overlay interfaces, the observer records destination endpoints, local process/systemd unit, and handshake cryptography for the post-quantum inventory. Both Prometheus `/flows` (via `@DenyUserOnly()`) and the PQC inventory (via `@RequirePermission('inventory:read')`) are excluded from `guardian-user` and restricted to `guardian-auditor`, `guardian-manager` (permitted realms), and `guardian-admin`, retained for 90 days. Each record is also kept whole in the flow store ([below](#the-flow-store)): client addresses and ports, process IDs, user ids and names included, which the inventory leaves out. The store keeps a record `GUARDIAN_RECORD_RETENTION_DAYS` (14 days by default, at most 90), not the 90 days above; a finding copies the records it cites whole into `finding_evidence`, kept 90 days from citing whatever the store's retention. Both are read only with `flow-records:read`: `guardian-auditor`, `guardian-manager` (permitted realms), `guardian-admin`, `guardian-user` (strictly scoped to owned nodes via `nodeOwnerOf`), and service accounts granted it (including a user's `owned-nodes` AI agent). An agent linked to a hosted AI client (ChatGPT, claude.ai, or any other cloud model) sends the records it queries to that client's provider, outside the deployment.

Guardian is operated as a single-authority deployment (with optional delegation of individual sub-realms to scoped managers or service accounts); the stack administrator controls both the Collector and database.

---

## What was chosen, and what it was chosen against

| Component | Licence | Decision |
|---|---|---|
| **OpenTelemetry Collector (contrib)** | Apache 2.0 (CNCF) | **Chosen** — ingests OTLP/gRPC with live-reloading per-node auth (`bearertokenauth`) |
| **Prometheus** | Apache 2.0 (CNCF) | **Chosen** — stores `anchor_*` time series under their native names |
| Grafana / Loki / Tempo | AGPLv3 | **Rejected** — AGPL network clause conflicts with defence and regulated procurement (see [architecture.md](architecture.md#licence-position)) |
| Jaeger | Apache 2.0 (CNCF) | Deferred — adds a third container and retention policy for low-demand control-plane spans |
| VictoriaMetrics | Apache 2.0 | Viable replacement if fleet scale outgrows Prometheus, though less familiar to assessors |
| Perses | Apache 2.0 (CNCF) | Unnecessary — Guardian's Console already provides authenticated dashboards |

The `contrib` Collector distribution is used specifically for the `bearertokenauth` extension, which hot-reloads per-node credentials from disk.

`collector/config.yaml` sets `translation_strategy: UnderscoreEscapingWithoutSuffixes` on the Prometheus exporter so `anchor_*` metric names (which declare unit `1`) are stored verbatim without appended `_ratio` suffixes, matching [anchor's observability documentation](https://github.com/veil-net/anchor/blob/main/docs/observability.md).

---

## Per-node credentials, and why they are not hashed

Each node receives a dedicated 256-bit `collectorSecret` separate from its renewal secret so compromising the Collector cannot yield credential-minting tokens. Credentials are issued per node rather than per realm so revoking one node does not require updating and restarting every peer in the realm.

Whenever a node is commissioned or revoked, Guardian rewrites a `0600` token file (one `base64(nodeId:secret)` line per active node) on a volume shared exclusively between `api` and `collector`. `bearertokenauth` watches the file under the `Basic` scheme, so new nodes report immediately and revoked nodes are cut off on their next export without restarting the Collector. (Standard `basicauth` reads `htpasswd` only at startup and would miss live revocations.)

**Server-side identity stamping:** Because nodes supply their own OTLP resource attributes, `collector/config.yaml` (`resource/identity` and `transform/identity`) strips any client-supplied `guardian_node` attribute and overwrites it with the authenticated node ID from the `Authorization` header (clearing the scratch header attribute before export). The API resolves realm membership from PostgreSQL rather than trusting node-supplied labels.

**Why tokens are stored unhashed:** Standard `htpasswd` hashes (`bcrypt`, `md5crypt`, `SHA-1`) are not FIPS-approved password-storage functions. Because each token is 256 bits of CSPRNG output rather than a human password, hashing with non-approved functions would introduce a FIPS compliance exception without providing dictionary-attack protection. The file is mode `0600` in a volume accessible only to `api` and `collector`, and the same secret is already stored in plaintext in each node's `conflux.json`. See [compliance.md](compliance.md#8-collector-credentials-are-stored-unhashed--by-design).

---

## Native `anchor` metric names

Guardian passes `anchor_*` metrics straight through without renaming so queries and charts match [anchor's observability documentation](https://github.com/veil-net/anchor/blob/main/docs/observability.md). Resource attributes (`guardian_node`, `guardian_node_name`, `guardian_realm`, `guardian_realm_name`, `guardian_role`) are underscored rather than dotted so they map cleanly to Prometheus label names without exporter mangling.

---

## Retention, sizing, and what stays the operator's

Prometheus ships with `--storage.tsdb.retention.time=90d` on a Docker Compose volume:

- **Disk sizing:** Prometheus scrapes every 30 s regardless of node export interval. Each node's `anchor_*` metrics use a few megabytes per month; size the volume for your fleet count and host it on encrypted storage ([deployment.md](deployment.md#2-encrypted-volumes-sc-28)).
- **Backups:** Prometheus data is non-authoritative historical telemetry; losing it drops charts, not control-plane state.
- **SIEM forwarding:** To forward OTLP telemetry off-host, add a second exporter to `collector/config.yaml` and rebuild the Collector image.
- **Cardinality:** `anchor`'s `cardinality_limit` defaults to 2,000 attribute sets per instrument; adjust deliberately for very large realms.

---

## Flows

When a node runs with `conflux up --observe` (enabled by default unless "Observe traffic" is unchecked at commissioning), `anchor`'s observer emits `anchor.observed_flow` log records every 60 s and on flow completion, plus `anchor.circuit` records for relayed circuits. An anchor from its 2026-12-13 release on also says how each flow went (`outcome`, `icmp_error`, the TCP flags each end sent), folds what it calls a probe (a connection attempt that carried no payload and was refused or went unanswered: a scan) into `anchor.observed_probe` summaries instead of flow records, and reports what it turned away itself as `anchor.refused` rows, a minute at a time, whether its observer runs or not, while the node exports records (anchor's docs/observe.md, "Probes" and "Refusals").

- **Toggling on a node:** Disable with `conflux up --no-observe`, or enable with `conflux up --observe` (add `--export <GUARDIAN_OTLP_ENDPOINT>` if the node was commissioned without flows enabled).
- **Prometheus aggregation (`logs/flows`):** The Collector normalises overlay flow records (`transform/overlay`) and converts them into `anchor_flow_{out,in}_{bytes,packets}_total` and `anchor_circuit_bytes_total` counters keyed by peer, overlay addresses, transport, destination port, and node role (`anchor_flow_role`: `client`, `server`, `forwarded`, `unknown`). Source ports, flow IDs, relay paths, and daemon logs are dropped to keep cardinality bounded. `delta_to_cumulative` expires idle series after 15 minutes and caps active tracked flows at 200,000.
- **Node and realm queries:** Readable by `guardian-manager` (permitted realms), `guardian-auditor`, and `guardian-admin`:
  - `GET /realms/:realmId/nodes/:id/flows?window=15m|1h|24h`: up to 500 largest flows seen on that node.
  - `GET /realms/:realmId/flows?window&top=1..500`: realm-wide `topk` (default 100) deduplicated across both endpoints of an intra-realm flow (keeping the larger byte count and the initiating `client` AnchorID).

---

## The post-quantum inventory

The Collector's second log pipeline (`logs/inventory` in `collector/config.yaml`) forwards `anchor.observed_flow` records from both overlay and host interfaces, plus `anchor.observed_probe`, `anchor.refused`, and `anchor.data.op` records, to `http://api:3001/otlp/v1/logs` over the internal Docker network, cutting every list a client offers (cipher suites, groups, key shares, signature schemes, ALPN protocols, SSH key exchanges) to its first 64 entries, and an ALPN or SSH key-exchange list still past 1 KB as JSON further to its first 16, 4 or 1, and then its one entry to 1,020 bytes or, if still past, to 170 (on a UTF-8 boundary), so no list is ever dropped, a probe summary's address sample to its first 16 and port sample to its first 32, and a flow's TCP flags each way to their 6, each as anchor writes them, dropping only one still past what anchor could write (`transform/records`), stripping control characters from every string attribute (not a list's entries, which the API cleans) before cutting it to 1 KB (`transform/inventory`), and batching every 5 s or 256 records (up to 64 queued batches with backoff). The same batches feed the flow store and the probe and refusal stores ([below](#the-flow-store)); the inventory folds flow records alone, and never a probe summary, a refusal, or a data-operation record.

- **Internal-only authentication:** Caddy and the Console BFF do not route `/otlp/*`. The API validates `secrets/inventory_token` in constant time, parses JSON/gzip bodies up to 24 MiB, about three times a full batch of the worst records anchor can write (about 8.2 MiB, `otlp.budget.spec.ts`), skips malformed individual rows (SQLSTATE 22/23) without dropping valid batch peers, and returns `503` on transient database outages so the Collector retries.
- **Stored fields (`inventory_flows`):** Upserted per `(node, source, role, server, port, transport, protocol, application, key exchange, group, blocker, TLS version, cipher)` with flow/byte/packet totals, PQ offer flag, authentication class, systemd unit, overlay peer, first/last seen timestamps, and the latest handshake metadata (offered/selected groups, signature schemes, ALPN, ECH, SNI, TLS 1.2 leaf algorithms, SSH methods/banners, QUIC version).
- **Excluded fields:** Client IP/port, UID, PID, flow ID, relay paths, offered cipher lists, and packet payloads (the flow store keeps all but the last, an offered cipher list up to 64 entries). Records from unknown/revoked nodes or older than retention are discarded.
- **Retention:** Rows are pruned hourly once 90 days have elapsed since `last_seen`.

### The flow store

The same batches are also kept record by record in `flow_records`, before the inventory folds them, so an AI agent linked over MCP can query what each flow did rather than what the flows add up to.

- **One row per record:** every field anchor exports for an interval of a flow: both ends (client address and port, server name, address and port, the TLS server name), the interface, the application protocol, payload class, joined midway and cut-short handshakes, the verdict, the owner (process, PID, user id and name, systemd unit), on the overlay the peer, the relays taken and the IPv4 addresses the ends stand for, an ESP flow's SPIs, how the flow went (`outcome`: `answered`, `refused` by a TCP reset or an ICMP destination unreachable, `unanswered` by its answer deadline, or `unknown`; the ICMP error that refused it; null from an anchor that sends none), the TCP flags each end sent, bytes and packets each way, and the handshake facts the inventory keeps as evidence that have no column of their own (`details`; each list a client offers at its first 64, as the Collector cuts it), with the cipher suites the client offered (`tls.client.supported_ciphers`, its first 64, as the Collector also cuts it, [above](#the-post-quantum-inventory)), which the inventory never reads. Where the Collector cut a list a client offered (cipher suites, groups, key shares, signature schemes, ALPN protocols, SSH key exchanges), the row's `details` also say how many entries the client offered, beside the list: `<list>.offered`, for example `tls.client.supported_ciphers.offered: 4000` beside its first 64. The Collector counts the list before cutting it (`guardian.offered.<attribute>`, an integer only it writes: a sender's own is deleted), and only when it cuts it; a list whose one entry was cut short keeps its count too, so the entry is known not to be whole. The inventory does not keep the count. Each row carries the realm its node was in.
- **Once per record:** a record is keyed by node, flow id, interval start and interval end: the record that ends a flow idle starts and ends where its last `active` record ended, and is kept beside it. The store is written first and skips a record it already holds, so a batch the Collector sends again after a `503` is stored once here and counted once in the inventory. A batch the store cannot take is a `503` and is not folded into the inventory either, until the Collector's retry is taken.
- **Dropped:** records from unknown or revoked nodes, as the inventory drops them, records already older than the retention, and records ending more than 5 minutes after the API's clock (a host's clock ahead), which would outlive the retention. Circuit records are not stored.
- **Retention:** `GUARDIAN_RECORD_RETENTION_DAYS` in `secrets/.env`, 14 days by default and at most 90, counted from each record's end; a value outside that range stops the API at boot. Records past it are deleted hourly from boot, 5,000 rows a statement until none are left. Settings › Telemetry shows the value in force. Deleting a revoked node keeps its records until retention expires (avoiding cascading deletes across high-volume telemetry tables); records a finding cited stay in its evidence, and reads fall back to `nodeName: null`.
- **Size:** measured on CI's system suite, which runs real machines through a sealed stack (`68-agent` prints the figures every run, before and after its staged traffic). Each record took about 660 bytes on disk with its nine indexes: the 111 records the run added grew the table by 73,728 bytes, a small sample counted in whole 8 KB pages. The table's own index pages, about 150 KB once it holds a row, come on top, once. On average a node of the seven wrote about 60,000 to 70,000 records a day at that run's rates (measured over about a minute and a half of records a node on average, the staged traffic on two of them included in the higher one), so about 38 to 44 MiB a node a day on average, or 0.5 to 0.6 GiB a node over the default 14 days. Those nodes are quiet; a node with more flows writes more records in proportion, and a record carrying more (a TLS client's offered lists) takes more room.
- **Queries** (`flow-records:read`: `guardian-auditor`, `guardian-manager` in permitted realms, `guardian-admin`, `guardian-user` strictly scoped to owned nodes via `nodeOwnerOf`, and service accounts granted it), one realm each, by its own nodes' records:
  - `POST /realms/:realmId/flow-records/search`: matching records, newest first or largest first, the fields asked for, at most 500 a page with a cursor. With `kind` `probes` or `refusals`, the probe summaries or refusals instead ([below](#probe-summaries-and-refusals)), newest first.
  - `POST …/summarize`: grouped by up to three of node, process, unit, user, client or server address, server name (the server as its record names it: the name its client asked for, else its address), port, protocol, application, peer, outcome or a time bucket (in ISO 8601); each group's distinct flows, records, bytes each way, distinct servers, first and last seen. With `kind`, a probe or refusal summary, by that kind's groupings.
  - `POST …/compare`: the groups of a window that never appear in a baseline window ending by the window's start (one that does not is refused), such as a process reaching a server for the first time; a missing key matches a missing key.
  - `GET …/:id`: one record whole. `GET …/coverage`: each active node observing, silent for the last hour, or not commissioned to send flows, with its last record, its records in the last hour, and the packet copies its capture lost in the last hour (`anchor_observe_capture_dropped_total` from Prometheus, one query a realm; unknown where the node exported none or no metrics store answers; `prometheus`, `ok`, `down` or `none`, says which, so a store that is down is not read as a capture that lost nothing). Beside them, whether its newest record says how its flow went (`outcomes`: an anchor that does also sends probe summaries and refusals, so one that does not is not a node that was never scanned; null with no record), and when its last probe summary and refusal ended (`lastProbeAt`, `lastRefusalAt`). Coverage does not say whether a node hides names (`hide_names`): guardian is not told.
  - Filters: window (`from`, `to`, RFC 3339 instants, the last hour by default; a cursor carries the first page's window to the next), nodes, source, role, process, unit, user, transport, protocol, application, key exchange, peer, end reason, client or server address or network (CIDR), server name exactly or `*.` and every name under it, ports, minimum bytes, joined midway, outcome (a record with none matches no outcome), `ruleId`, `grantId`, and `jitElevated` (policy and JIT attribution from `anchor` v2).
  - Limits: a window spans at most 7 days (each of a comparison's two windows, so one comparison may read 14), a statement runs at most 10 s, read only, a service account makes at most 60 queries a minute across these routes (a person is held by the route throttle alone), and at most 4 searches, summaries or comparisons run at once for one account and 10 across the API (each a `429` with `Retry-After`); a refusal says which limit and how to narrow the query. A search page names the record fields, and a summary or comparison the group keys, whose words a remote party or a host's user chose (`untrusted`).

### Probe summaries and refusals

Two stores beside `flow_records`, fed from the same batches and written before the inventory folds them, which never reads either: `probe_records` and `refusal_records`. Each row carries the realm its node was in.

- **A probe summary** (`probe_records`) is one prober's probes one way, over one protocol, on one interface (outbound, from one owner), over an interval: anchor reports each every 60 s while probes go on and once more when none came for 60 s, so a scan sent within a minute is one row, not a flow a port (outbound, probes counted before anchor has found their owner go into a summary of no owner beside the owner's). It keeps the direction, the prober, the peer on the overlay, the interface, the transport, how many distinct addresses and ports the probes reached (exact up to the sample, an estimate past it, which it says), the first 16 addresses and 32 ports reached, the probes and how many of them were refused or unanswered, and outbound, the owner (process, PID, user id and name, unit). An overflow summary, of every prober past the 8,192 summaries anchor holds for each source it observes (its interfaces, and its overlay), names no prober, transport or ports. Kept once per node, summary id, interval start and end.
- **A refusal** (`refusal_records`) is what one node's anchor turned away in a minute, by stage (`knock`, `gate`, `handshake`, `introduction`, `resource`, `switch`, `translation`, `send`, `circuit`, `relay`, `order`, `policy`, `host_defense`), the stage's reason, the source address, the peer and the destination, plus optional `rule_id` and `grant_id` attribution, with the count; a stage's overflow row, past 4,096 keys a minute, names only its stage. These are the anchor's own and need no observer. Kept once per node, minute and key (`UNIQUE NULLS NOT DISTINCT`, including `rule_id` and `grant_id`, so absent parts compare equal). An address is kept without its IPv6 zone, which Postgres's `inet` has no room for, so two keys that differ only in a link-local source's zone are kept as one, the first count of the minute. A source address is what the packet said: an underlay UDP source can be spoofed, and the switch's `forwarding-refused` names whatever source the packet carried, unchecked, which a member can forge.
- **Dropped, kept and pruned** as flow records are: from unknown or revoked nodes, older than the retention or more than 5 minutes ahead, and deleted hourly past `GUARDIAN_RECORD_RETENTION_DAYS` from each row's end. Deleting a revoked node keeps its probe summaries and refusals until retention expires (defence views fall back to the short `nodeId`). A probe summary's owner names and a refusal's destination are words a host's user or a remote party chose: a page or a summary names them `untrusted`.
- **Size:** measured on Postgres 16 (the stack runs 18, whose row and index layout is the same), a probe summary took about 660 bytes on disk with its indexes for an inbound scan (one address, 32 ports), and about 830 for an outbound sweep with its owner and 16 addresses; a refusal about 550. A quiet node writes none of either. Each grows with what happens to the node, not with its traffic: a probe summary a prober, direction, protocol and interface a minute while it probes, a refusal row a key a minute. At worst, under a flood from more sources than anchor holds, a node writes about 8,200 probe summaries a minute for each source it observes (about 8 GB a day each, so twice that observing both its interfaces and its overlay) and 4,100 refusals a minute (about 3 GB a day): retention is the bound an operator sets.
- **Queries:** `search` and `summarize` take `kind` (`flows`, the default, `probes` or `refusals`), and each kind takes its own fields, filters, groupings and sorts; a query naming another kind's is refused with what the kind takes. Probe summaries filter by nodes, source, direction, prober (an address or a network), process, unit, user, transport, peer, end reason and overflow, and group by node, direction, prober, process, unit, user, transport, peer or time, each group's records, probes, refused, unanswered and the most addresses and ports one record reached. Refusals filter by nodes, stage, reason, source address (an address or a network), peer, destination, `ruleId`, `grantId`, and overflow, and group by node, stage, reason, source address, peer, destination or time, each group's records and refusals. Both sort a search by end, and a summary by their size (probes, refusals), records, first or last. `compare` and `GET …/:id` read flow records alone, and a probe summary's or refusal's id is answered as `probe:7` or `refusal:7`, which neither takes for a flow record's (nor does a finding's `records`). Groups that tie in a summary's sort follow their keys. The limits are the flow store's, and another realm's rows are never read.

### Findings

What an AI agent concluded from the flow store, with the records it rests on and the steps it suggests; people decide what happens to it. Three tables of their own: `findings`, `finding_evidence` and `finding_events`.

- **The agent reports; people decide.** Only a service account with `findings:write` reports (`POST /realms/:realmId/findings`) and updates (`POST …/findings/:id/updates`: evidence, a note, severity, or closing a finding it judges benign). A person's own agent, bounded to their nodes (`owned-nodes`), names the nodes a finding is about, theirs alone, cites only their records, and adds only to the findings their agent reported; a report of the same key from any other agent opens a finding of its own. Only a person with `findings:write` (`guardian-manager` in permitted realms or `guardian-admin`; a `guardian-user`'s `findings:write` is solely for their `owned-nodes` AI agent) acknowledges, marks not a threat, resolves or opens one again (`POST …/:id/status`) and ticks a suggested step done (`POST …/:id/actions/:index/done`); a note given with the status a finding already has is kept on its timeline. The agent never closes a finding whose status a person set, nor changes the severity of one a person marked not a threat, which only a more severe report of its key reopens.
- **Evidence is required:** a report cites at least one flow record or one saved query the console can run again; probe summaries and refusals are cited by a saved query, with its `kind`, since a finding's records are flow records. At most 200 record ids a finding, over all its reports and updates (a record it already holds is not counted again), each the realm's and still in the store; a refusal names the first that is not. Each record is copied whole into `finding_evidence` when cited, so it outlives the store's retention. A saved query names its tool (`search_flow_records`, `summarize_flow_records`, `compare_flow_windows`) and its arguments exactly as that tool's route takes them, without `realmId` (the finding names its realm), and with the window it ran over: `from` and `to` (and a comparison's `baselineFrom` and `baselineTo`, ending by `from`), in order and at most 7 days each, so a rerun shows what the agent saw; one the route would refuse is refused, naming why. At most 20 a call and 50 a finding, the same query (whatever order its arguments come in) counted once.
- **Steps and span:** a block, unblock or revoke names its node, one of the report's `nodes` or of the finding it adds to (not a resolved one's: its key opens a new finding). A finding holds each kind of step once for each node, an `other` step once for each reason, and at most 20 steps; a report that would add past that is refused. `firstSeen` and `lastSeen`, when given, are in order and not in the future (a clock up to five minutes ahead is allowed for, as a check-in's is).
- **A key for "the same thing":** a report whose `key` names an open or acknowledged finding of the realm that its agent may add to (for an agent bounded to a user's nodes, `owned-nodes`, one reported for that user, `reported_for`, whichever account their agent is now, and still about their nodes alone; for any other agent, one no such agent reported) adds to it (its title, summary and confidence become the latest report's, its severity is raised and never lowered, its nodes, steps and queries are added to). After Not a threat, a report with the key is "seen again" without reopening it, unless it is more severe: its timeline, its evidence and its first and last seen take the report, and nothing else of the finding changes (it keeps its place in the list). After Resolved, the key opens a new finding linked to the old one. Should a person open an older finding of the key again, reports add to it while it is open. Reports of one key are taken one at a time, and each reads the finding as a person's change made meanwhile left it.
- **Nothing is carried out.** A suggested block, unblock or revoke is a button for a person whose role allows it; the step is ticked once they have made it where it is made, and the block itself is logged in `control_events` as any block. An agent blocks a node only by calling `block_node` itself, with `node-control:write`.
- **The timeline:** every report (with its title, summary, severity, category and confidence, so earlier text is kept; a severity a repeat report raised as its `from` and `to`), update, status change and step ticked, with who: the service account or the person, in the order they were made.
- **Reads** (`findings:read`: `guardian-auditor`, `guardian-manager` in permitted realms, `guardian-admin`, `guardian-user` strictly scoped to owned nodes via `nodeOwnerOf`, and service accounts granted it): `GET /findings` (the caller's realms, most recently changed first, by status, severity, category, realm or node, `{ items, next }` up to 200 a page, paged as every log is; an archived realm's findings only with `realm=` naming it) `GET /findings/summary` (the same realms' in figures, or one realm's: open and acknowledged by severity and by category, an archived realm's only when `realm=` names it; each day's opened by severity over up to 90 days from the reader's midnight, each day midnight to midnight in the reader's zone when `tz` names it (an IANA name such as `Europe/London`), else 24 hours each; new and closed by the agent over the chart's last seven days, a close counted from when the agent made it and while it stands; and the median minutes to acknowledge over the last 30 days; what the Agent page's tiles and charts draw) and `GET /realms/:realmId/findings/:id` (one whole, with its latest 500 timeline entries and how many it has). Its evidence records only with `flow-records:read` as well.
- **Retention:** a finding is deleted with its timeline 365 days after its last change or its latest timeline entry, whichever is later (a "seen again" moves only its timeline, so a finding the agent still sees is kept), and each timeline entry 365 days after it was written; its copied records 90 days after they were cited. Each hourly from boot.

### The agent's runs

Each person's AI agent ([mcp.md](mcp.md#the-agent-account)) does up to two tasks on schedules of its owner's: `hunt` (intrusions, hourly by default) and `quantum-safety` (Discover's plan and report, weekly by default). Each run ends with a check-in, kept 365 days in `agent_runs` with the person whose agent ran it. Runs, schedules and overdue state are each agent's own.

- **Check-in** (`POST /agent/check-ins`, by a person's agent alone, holding the task's privilege: `findings:write` for the hunt, `inventory:write` for quantum-safety): the span of records the run covered (ending no later than now), the realms (each one the account may see), records examined, findings written and a summary in the agent's words. Any other service account is refused.
- **Reads** (`findings:read` for the hunt's runs, `inventory:read` for quantum-safety's; a scoped manager sees the runs that covered one of their realms): `GET /agent/runs?task=` (a page at a time as every log is, `{ items, next }`, newest first, each marked when longer than twice the cadence passed since the run before it; a reader limited to some realms sees only runs over one of theirs), `GET /agent/runs/last?task=` (where the next scheduled run starts, `{ task, from, behind, run }`: `from` the earliest, over the realms the agent covers that the caller sees, of where each realm's latest checked-in span ended, a realm never named in one counting one of the task's cadence back, so no realm's span is skipped; `behind` the realm furthest behind, a realm never named first, then the one checked in longest ago; `run` its last check-in, the newest run naming it, whose span may end before `from`, null if never named; `null` only with no agent or no such realm; with `&realm=`, that realm's alone) and `GET /agent/tasks` (each task's cadence, last check-in, `behind` as above (null while the task is off or has never checked in), and state: `never` before the first check-in, `on-time`, or `overdue` once twice the cadence has passed since the earliest of when each covered realm was last checked in, a realm never named counting from when it was made, so no findings never passes for no intrusions). Each reads the caller's own agent; an agent reads itself; `owner=<subject>` names another person's, for an admin or an auditor (`service-accounts:read`).
- **Cadence:** `PUT /agent/tasks/:task` with `cadenceMinutes` (5 minutes to 30 days), the agent's owner's.

### Risk classification

Risk tiers are computed dynamically at read time (`api/src/inventory/inventory.risk.ts`) so policy switches (`?policy=nist|cnsa`) apply immediately to historical data:

| Tier | Criteria | Stable `riskCode` values |
|---|---|---|
| **Critical** | Immediately broken/weak: NULL ciphers, TLS ≤ 1.1, TLS ≤ 1.2 with RSA key transport or no forward secrecy, anonymous suites, SHA-1 SSH key exchange (RFC 9142) | `null-cipher`, `legacy-tls`, `rsa-key-transport`, `no-forward-secrecy`, `anonymous`, `ssh-sha1` |
| **High** | Classical key exchange vulnerable to harvest-now-decrypt-later; also probed TLS endpoints negotiating classical key exchange | `classical`, `endpoint-classical` |
| **Medium** | Non-NIST PQ groups (`sntrup761`, Kyber drafts), NIST groups below `ML-KEM-1024` under CNSA 2.0, classical signatures on PQ-capable endpoints, or classical issued certificates | `not-nist`, `below-cnsa`, `classical-signature` |
| **Quantum-safe** | Hybrid or pure ML-KEM (FIPS 203) meeting the active policy | `hybrid`, `pqc` |
| **Not assessed** | Resumed session, incomplete handshake, or opaque application-layer encryption (SQL Server, Oracle, OPC UA, PostgreSQL GSSAPI, RDP, SNMPv3) | `resumed`, `not-observed`, `unreadable` |
| **No cryptography** | Cleartext protocols with no key exchange (ICMP, DNS, plain HTTP); excluded from quantum-safe percentage | `none` |

A **service pair** (application → destination service) inherits its worst assessed risk across observing nodes (any observed cryptography outranks *No cryptography*), plus the application protocol (`network.protocol.name`, e.g., PostgreSQL over TLS or Modbus/TCP). Critical and High pairs also carry a **blocker**: `replace` (fixed classical protocols such as WireGuard/x25519), `server` (client offered PQ but server chose classical), `client` (client offered no PQ; flagged `server-ready` if the same server negotiated PQ elsewhere), or `unclear`.

---

## API endpoints and query design

Prometheus runs exclusively on `guardian-internal` with no authentication; only the API queries it using fixed, parameterised PromQL templates (`node-metrics.catalogue.ts`) rather than proxying arbitrary PromQL.

Telemetry routes (`guardian-user` scoped to owned nodes; `guardian-manager` scoped to permitted realms; `guardian-auditor` and `guardian-admin` across all realms; flow routes exclude `guardian-user`):

```
GET /realms/:realmId/telemetry                All active nodes with live status
GET /realms/:realmId/telemetry/hour           Realm aggregate counters (last hour)
GET /realms/:realmId/telemetry/series         Per-node connection series (?range=1h|6h|24h|7d)
GET /realms/:realmId/nodes/:id/telemetry      Single node summary
GET /realms/:realmId/nodes/:id/in-band        Latest raw in-band snapshot
GET /realms/:realmId/nodes/:id/metrics        Full metric history (?range=1h|6h|24h|7d)
GET /realms/:realmId/nodes/:id/flows          Node flows (?window=15m|1h|24h) — manager / auditor / admin
GET /realms/:realmId/flows                    Top realm flows (?window&top=1..500) — manager / auditor / admin
```

Post-quantum inventory routes (`guardian-manager` for permitted realms, `guardian-auditor`, and `guardian-admin`; accepts `?window=24h|7d|30d|90d`, `source=interfaces|overlay|all`, `policy=nist|cnsa`):

```
GET /realms/:realmId/inventory                Coverage, summary, ranked service pairs, changes, trend
GET /realms/:realmId/inventory/services/:id   Single service pair detail and evidence
GET /realms/:realmId/inventory/machines       Per-node observer coverage and readiness
GET /realms/:realmId/inventory/plan           Prioritised migration steps and policy diff
GET /realms/:realmId/inventory/plan/agent     An AI agent's newest analysis of the plan, or null
PUT /realms/:realmId/inventory/plan/agent     An agent publishes its analysis (inventory:write)
GET /realms/:realmId/inventory/report/narrative   An agent's newest report sections, or null
PUT /realms/:realmId/inventory/report/narrative   An agent publishes them (inventory:write)
GET /realms/:realmId/inventory/cbom           CycloneDX 1.6 CBOM for one realm
GET /realms/:realmId/inventory/csv            CSV export (one row per service pair)
GET /realms/:realmId/inventory/report         Readiness report for one realm (logged)
GET /inventory/cbom                           Merged CycloneDX 1.6 CBOM across all active realms
GET /inventory/report                         Combined readiness report across all active realms (logged)
GET /inventory/report/narrative               An agent's newest sections for it, or null
PUT /inventory/report/narrative               An agent publishes them (inventory:write, all realms)
```

### Readiness reports and migration plans

- **Migration plan (`/plan`):** Groups all Critical and High service pairs into deduplicated remediation steps (one per server, client application, or protocol replacement), ordered with Critical findings first and then by affected flow volume, mapped against the active profile's regulatory deadlines (`us-dod` OMB M-26-15 / EO 14412 / CNSA 2.0, `au-ism` end of 2030, `uk-mod` NCSC 2028/2031/2035). Also returns `other` comparing results under the alternate policy (`nist` vs `cnsa`).
- **Merged CBOM (`/inventory/cbom`):** Combines all active realms into a single schema-validated CycloneDX 1.6 document with realm-qualified `bom-ref` identifiers (`realm/<id>/service/<pair>`) and deduplicated cryptographic assets.
- **Readiness report (`/report`):** Aggregates posture, coverage exclusions, numbered findings (`PQ-01`–`PQ-13` mapping directly to `riskCode`), migration steps (`S-01`+), control catalogue links, and appendices for print/PDF export. Every read is recorded in `evidence_downloads` (`readiness-report`) before returning; the report ID matches that audit record (see [gap 21](compliance.md#21-the-readiness-report-is-unsigned)).
- **An AI agent's plan and report sections (`/plan/agent`, `/report/narrative`):** on top of the computed plan and report, never in their place. A service account holding `inventory:write` publishes (an admin's agent is given it with the quantum-safety task, since only `guardian-admin` holds it among people; an admin may grant it to another service account too; a person, an admin included, is refused), for one realm's plan, a summary and, for each computed step named by its `key`, an order and reason, an owner, a target day, guidance with its https sources, a group, or why it is blocked; a key the plan Discover shows (the same window, every network's traffic, under NIST: `source=all`, `policy=nist`) does not have, or one named twice, is refused. For a report, one realm's or every realm's (all realms only), it publishes four sections: summary, what changed, top risks, recommendations. Each publication is kept (`agent_plans`, `agent_narratives`) and the newest is shown, with `changedSince`: the services, over every network's traffic and whatever the window, with a row first seen after the inventory moment it was based on (`basedOn`; one later than now is kept as now), so new, seen on another machine or with another handshake (which is how one becomes safe or regresses), or still observed at that moment (seen in the day before it, or since) and quiet for a day now; counted in the database on each read, so the console can offer the computed version. A readiness report carries its realm's (or every realm's) newest sections as `narrative`, labelled as the agent's, and its `evidence_downloads` record names them (`narrative_id`); `?narrative=none` on either report route asks for the computed report alone, which carries none and is recorded with none. Counts, tables and the CBOM stay computed.

### Telemetry response guarantees

- **Database-driven node list:** Nodes are loaded from PostgreSQL first and joined with telemetry so silent or never-seen nodes are always visible.
- **Explicit `null` for missing readings:** Silent nodes report `null` rather than `0`, distinguishing "zero connections" from "no telemetry received".
- **Dual-source merge:** Fresh in-band readings (< 90 s) take precedence over Prometheus OTLP samples. Responses include `source`, `otlpLastSeen`, and any in-band error so neither path masks a failure in the other.
- **Explicit backend health:** Responses report `prometheus: ok | down | none` alongside `inBand: running | starting | withheld | failed | off` so a Prometheus outage is never mistaken for a dark fleet.

Seven live summary metrics are surfaced per node (connections, known peers, neighbours, reachability, overlay MTU, advertised routes, relay circuits, plus in-band uptime). Over OTLP, reachability and MTU emit on change only and Guardian normalises OTLP's 0-based reachability enum to match the protobuf enum used in-band.

---

## Node-side `conflux` configuration

Setting export over the daemon socket (`conflux anchorctl export -endpoint …`) lasts only until daemon restart or `SIGHUP`. Durable configuration lives in the `export` block of `conflux.json`, which `conflux enrol` imports once from Guardian's manifest and renders into `anchord`'s config on every start:

| Source | Persistence |
|---|---|
| `conflux.json` `export` block | Persists across restarts until edited |
| `conflux anchorctl export -endpoint …` | Temporary until next restart or `SIGHUP` |
| `SIGHUP` | Reloads `conflux.json`, discarding runtime overrides |

`conflux status` displays both the configured endpoint and the active `ExportSource` so runtime overrides are immediately visible.

---

## Data plane telemetry and Policy/Data metrics (`anchor` v2)

When storage nodes (`dataNode: true`) emit encrypted object-storage audit records (`anchor.data_op`, carrying `attributes["anchor.data.op"]`), the Collector's `logs/inventory` pipeline forwards them to `POST /otlp/v1/logs` without adding a separate `signal_to_metrics` connector:

- **PostgreSQL store (`data_op_records`):** Deduplicated deterministically on `dedupe_key` (SHA-256 of the record identity) so retries after `503` are idempotent. Valid bucket names auto-register in `data_buckets`; `KEY_ROTATE` records with `outcome = "ok"` increment `last_key_epoch` only on newly inserted rows. Recognised operations include `DELETE_BUCKET` and `HEAD_BUCKET` alongside object CRUD, `KEY_ROTATE`, and `CANARY_HIT`. Exportable as RFC-4180 CRLF CSV (`GET /data/audit.csv` and `GET /realms/:realmId/data/audit.csv`). Pruned hourly in bounded 5,000-row slices.
- **Native Prometheus metrics:** Guardian charts 114 total `anchor_*` metrics in `node-metrics.catalogue.ts` and `metric-format.ts`, including 4 `Policy` series (`anchor_policy_*`) and 16 `Data` series (`anchor_data_*`, including `anchor_data_max_bytes`, `anchor_data_available_bytes`, `anchor_data_disk_free_bytes`, and `anchor_data_disk_total_bytes`).
- **Section gating:** Access to **Data** (`/data`, `/data/buckets`, `/data/audit`) follows the guardian credential's capabilities rather than an installation flag. See [deployment.md](deployment.md#console-sections-and-capabilities).
- **Access scoping:** `guardian-admin`, `guardian-manager` (permitted realms), and `guardian-auditor` read cluster health and bucket metadata; `guardian-user` sees only **Data › Activity** (`/data/audit`), strictly scoped to nodes they own.

---

## Related

- [overlay.md](overlay.md) — overlay realm hierarchy and genesis relaying
- [architecture.md](architecture.md) — licence policy and stack topology
- [compliance.md](compliance.md) — security review of the Collector and flow metadata
