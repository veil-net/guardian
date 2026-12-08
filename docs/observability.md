# Observability

**A realm tree has no server to ask.** A node holds a credential and talks to
its peers; nothing in the middle holds a connection whose existence answers "who
is here". So a node is up or down and, without what follows, nothing in the
deployment knows which.

anchor implements the answer twice, in two mechanisms with different properties.
Getting the difference wrong is how a privacy claim ends up being false, so it is
tabulated before anything is configured.

---

## Two mechanisms, and both are here

| | **In-band telemetry** | **OTLP export** |
|---|---|---|
| What | one anchor orders a **member of its realm** to report on itself | `anchord` ships metrics to a collector |
| Carries | uptime, peers known, connections, reachability, MTU, the routes it serves and accepts, and its own counters, which name a peer only where a metric does (`anchor_frames_dropped_total`, by the peer's short id). **Never** the peer list, events, traffic, or the names of its compartments | the `anchor_*` metrics, and **flow records** — who it talks to, on what port, how much, and how each handshake agreed its keys — unless turned off for the node; optionally control-plane spans and daemon logs |
| Path | over the **overlay**, on a connection the asker holds or along a relayed route | over the **IP network**, straight out of the daemon |
| Gate | a signed **order**, same realm only, from a credential whose whole chain grants `CAPABILITY_TELEMETRY`. The member asked cannot opt out | none from the realm policy. The operator configures it |
| History | none: a snapshot of now | Prometheus, 90 days as shipped; the post-quantum inventory in Postgres, 90 days from a service's last sighting |
| Used here | **yes**: the console's "now" | **yes**: history, and the fallback |

### In-band, through each realm's admin node

**A telemetry order reaches only the asker's own realm** — ancestors are refused as
surely as strangers — so the asker has to be a member of each realm it reads. And one
`anchord` hosts one anchor. Guardian therefore runs **an admin node per realm** inside
the api container: a second `anchord` per realm under `/var/lib/anchor/admin/`, started
with `-allow-credentials=false` so it issues no credential — what it signs, with its
own identity, is its orders, blocks and taint records — holding an anchor credential
guardian issued itself under that realm's root
(`api/src/observability/admin-node.service.ts`).

- **It is made with its realm.** `RealmService` admits a realm's admin node in the
  transaction that creates the realm — the guardian realm's at adoption — and the API
  starts every one when it boots and keeps it running.
- **It is nobody's node.** It has no manifest, no address, no renewal bearer and no
  collector credential, it is in no bootstrap list, and it lives in its own
  `admin_nodes` table rather than among the nodes.
- **It carries no data.** It runs under one taint of its own,
  `guardian-admin-<random>`, which no member's taints contain — so it exchanges no data
  with anything.
  Orders pass regardless: taints gate peer-to-peer data, not control traffic.
- **It is passive.** No TUN device, no relaying for others, no port-mapping requests,
  no LAN discovery. It dials **this guardian's own genesis nodes**, outbound UDP from
  the api container, and nobody else's — so it adds no dependency on the issuer's
  network, and **no port is published** for it. It keeps a directory of its own inside
  its daemon's credentials directory, so the realm's knowledge it holds — the blocks
  in force — outlives a restart of the API.
- **Its standing credential is short, and reads.** A week, renewed daily into the
  running anchor with `SetRealmCred`, carrying `CAPABILITY_TELEMETRY` and nothing
  else, so a deployment that stops renewing it loses its admin nodes within days
  rather than leaving a capability-bearing credential alive for months.
- **A power that acts is held for one action.** For an operator's block, taint move
  or subnets change, `AdminNodeService.withPower` mints a credential carrying that one
  power as well, ten minutes long and in the node's own compartment, installs it,
  acts, and puts the standing credential back — whether the action worked or not, and
at the next reconcile if that put-back itself failed.
  anchor reads an order's power from the credential installed at the moment it signs,
  and members check a block or a taint record as of when it was signed, so what was
  done stands once the power is gone. See [overlay.md](overlay.md#realm-control).

A poller asks every active node in every realm every 30 seconds (10-second order
lifetime, all at once, its first round as soon as the admin nodes are up) and keeps
the last answer per node; the routes read those answers and never fan out per
request. A member with no path yet answers
`unreachable`, and the admin node is asked to connect so the next round finds one. An
answer counts as now for three rounds; after that the node's figures come from OTLP.

The round is `GUARDIAN_INBAND_INTERVAL_SECONDS` (5–300, default 30), and a node's
OTLP export interval is `GUARDIAN_METRIC_INTERVAL_SECONDS` (5–3600, default 60,
anchor's own), written into the export block as `metricIntervalNanos` when it is not
the default — seeded at enrolment like the rest of the block. The defaults suit a
fleet. The system suite runs both at 5, with Prometheus scraping every 5 seconds
(`ci/system/prometheus.yml`), so a run sees a node's telemetry within seconds.

**The power has to survive the whole chain.** anchor intersects capabilities down a
chain, so the guardian realm can grant telemetry only if its own delegation does —
traveller delegates every power; a credential handed over for an offline deployment
carries what its minter chose — and a sub-realm only if its delegation does.
Sub-realms are delegated every power — telemetry, block, taint and subnets — so each
realm's admin node can be given them. Members are still issued with no power at
all. If the guardian's own delegation withholds telemetry, the admin nodes run on a
credential carrying no power, the console says telemetry is withheld, and the fleet is
read over OTLP only.

**It works below a cut.** A tree cut above the guardian realm goes on ordering within
each realm "as if the guardian were the root" (anchor's `docs/hierarchy.md`), so an
expired delegation from above stops nothing here.

### And OTLP, over the IP network, beside the API

Nodes already reach guardian over HTTPS to renew. The collector is one more port on
a host they must already be able to talk to, which adds no reachability requirement
at all.

**The alternative, for a deployment that cannot do that**: one collector node per
sub-realm, forwarding upward over the IP network. It is worth it when sub-realm
nodes have no route to the guardian host but do have one to each other — a field
deployment behind a single uplink is the shape — and it costs one more node per
sub-realm and a second place to configure retention. Nothing in guardian is in the
way: point those nodes' `export.endpoint` at their local collector instead.

---

## The privacy claim, stated narrowly because the wide one is false

It is tempting to write that the genesis tier cannot surveil the realms beneath it.

**Of traffic that is true, and it is enforced.** A genesis node relays a sub-realm's
circuits without being able to read them or send any; the onion hides the
destination from the relay; `MayExchangeData` is checked at both ends of every
session. A sub-realm's data does not reach the tier above it under any
configuration.

**Of operational metrics it is false**, and the reason is structural rather than a
mistake anyone made: **OTLP export leaves the daemon over the IP network and the
realm policy never sees it.** anchor's own proto calls Observability "the one
interface here that tells the daemon to dial an arbitrary network address and ship
it this realm's operational detail".

The true, narrower claim:

> A genesis node carries a sub-realm's traffic without being able to read it or send
> any. What the operator learns about a sub-realm is what its nodes report about
> themselves: in-band, through the admin node guardian runs in that realm, and over OTLP,
> whatever those nodes are configured to export — both of which the operator set up,
> because the operator commissioned them.
>
> In-band carries no node's peers and none of its traffic: its own counters can name a
> peer by **short ID** where the metric does — dropped frames per peer, for one — and
> include what it relayed for others in total, never whose traffic it was.
>
> **OTLP flow records do carry traffic metadata**, and are on by default: for each flow
> a node carries, the peer's AnchorID, both overlay addresses (and their IPv4 images),
> the transport, the destination port, and bytes and packets each way. Never a payload,
> and never anything about traffic it relays for others but the two hops and the bytes.
> Excluded from `guardian-user`, they are read only by `guardian-auditor`,
> `guardian-manager` (for their permitted realms), and `guardian-admin`, kept as
> long as every other series (90 days as shipped), and can be turned off per node
> at commissioning. The observer that records them also records the node's own
> traffic beyond the overlay — the servers it reaches, the process that reached
> each, and each handshake's cryptography — which guardian keeps as the
> post-quantum inventory: restricted to the same roles, 90 days from a service's
> last sighting ([below](#the-post-quantum-inventory)).

That is honest, and for this product it is also fine: there is one operator here.
The narrower claim would only be a problem in a multi-tenant guardian, which this is
not — and if one is ever built, this is the paragraph that has to be rewritten
first.

---

## What was chosen, and what it was chosen against

| Candidate | Licence | Why not |
|---|---|---|
| **OpenTelemetry Collector** (contrib) | Apache 2.0, CNCF | **chosen** — receives OTLP/gRPC and authenticates per node |
| **Prometheus** | Apache 2.0, CNCF graduated | **chosen** — stores the `anchor_*` metrics under their own names |
| Grafana | **Relicensed Apache 2.0 → AGPLv3 in 2021** | AGPL's network clause is restricted or prohibited in much defence procurement |
| Loki | **AGPLv3** | Same. Also a second store, for logs already on each node's own journal |
| Tempo | **AGPLv3** | Same |
| Jaeger | Apache 2.0, CNCF graduated | Fine, and not now: it stores control-plane spans operators rarely read, for a third container and a third retention policy |
| VictoriaMetrics | Apache 2.0 | Better retention and disk behaviour at fleet scale, and the right swap if a deployment outgrows Prometheus. Shorter accreditation track record and its own operational idiom |
| Perses | Apache 2.0, CNCF sandbox | A real dashboard product, and a fourth container with a second UI to authenticate and accredit — for something guardian's own app has to do anyway |

**Grafana, Loki and Tempo are named so that nobody re-proposes them.** This is the
same argument [architecture.md](architecture.md) already made against Zitadel, and
the paragraph under it — that a permissive licence held by one company can change —
turned out to apply to Grafana Labs as exactly as it applied to Zitadel.

`contrib` rather than the core collector distribution, for one extension:
`bearertokenauth`, which takes a file of per-node tokens and re-reads it as
guardian rewrites it. Core ships no server-side authenticator that can tell two
callers apart.

**The `anchor_*` names reach Prometheus unchanged**, and that is configured, not
the default. The collector's Prometheus exporter appends a unit suffix unless
told otherwise, and anchor declares unit `1` on every name without `_seconds` or
`_bytes` — so by default `anchor_connections` is stored as
`anchor_connections_ratio`, guardian's queries match nothing, and every node that
is reporting reads as silent. `translation_strategy:
UnderscoreEscapingWithoutSuffixes` in `collector/config.yaml` is what keeps the
names anchor's documentation uses.

---

## Per-node credentials, and why they are not hashed

Every node gets its own collector secret, **separate from its renewal bearer**. The
collector is the edge-facing service every node in the fleet talks to; one secret
for both would mean a compromise of it yields credentials that mint anchor chains.

Per node rather than per realm, because per realm makes revoking one node mean
rotating every node in its realm — and rotating means editing `conflux.json` on
each of them and **restarting** conflux, which writes the export block into its
anchor's configuration as it starts it (anchor itself would take a new one live).

Guardian writes one line per active node — `base64(nodeId:secret)` — into a token
file in a volume the collector reads, rewritten whole from the database whenever a
node is commissioned or revoked. The collector's `bearertokenauth` compares it
under the scheme `Basic`, so what a node sends is the same
`Authorization: Basic …` header its manifest has always carried, and it **watches
the file**: a node commissioned a minute ago reports with no restart, and a revoked
node's line disappears and the collector refuses it on its next export. That is
the half of revocation that bites immediately; the other half — its anchor
credential — lapses on its own schedule.

**The token is also what says which node a report is from.** A node writes its own
resource attributes, so a node an operator has lost control of could otherwise
report as another node and put its numbers and its flows on that node's page. The
collector deletes the `guardian_node` a report carries and stamps the one in the
`Authorization` header it has just accepted (`resource/identity` and
`transform/identity` in `collector/config.yaml`), on metrics, flow counters and
inventory records alike. The header is read into a scratch attribute that a last
processor deletes whatever happened before it, since every resource attribute
becomes a Prometheus label. A realm is never read from a report: the API finds a
realm's series by its nodes as the database lists them, and the inventory takes
each record's realm from its node's row.

`basicauth`, the obvious choice, reads its htpasswd once at start. Under it every
node commissioned after the collector started would be refused, and every node
revoked after it would go on reporting, until something restarted the collector —
and nothing in this stack does.

**The secrets are stored unhashed, and that is a decision rather than an omission.**
The hashes htpasswd-style collectors understand are bcrypt, md5crypt and SHA-1. In
a deployment built to the FIPS bar all three are *worse than no hash at all*: none
is an approved password-storage function, so each would be an exception to register
in the compliance package in exchange for defending a threshold nothing else in this
design assumes. And what is stored is not a password — it is 256 bits of CSPRNG
output, so there is no dictionary to run and nothing to guess. The file is `0600` in a volume
exactly two containers see, and the same value exists in plaintext in the node's own
manifest and in the `conflux.json` on its disk. An attacker who can read that volume
already has the collector, which is the thing these credentials authenticate to.

It is recorded in [compliance.md](compliance.md) as a design position rather than as
a gap.

---

## The metric names are anchor's, unchanged

anchor exports them under its own names and the collector renames nothing, so the
OTLP-to-Prometheus mapping is the identity and
[anchor's own observability documentation](https://github.com/veil-net/anchor/blob/main/docs/observability.md)
describes what an operator is looking at. A renaming processor here would make every
one of those pages wrong for this deployment only.

A note for whoever tries to count them: anchor's docs have given counts that its
metrics registry (`metrics.go`) had already outgrown, and it keeps adding names.
**Do not assert a number.** The node panel's history catalogue charts every one, and
this repository's maintenance diffs the two each pass.

The resource attributes a node was commissioned with — its realm and its name —
become labels, which is what makes a fleet readable rather than a wall of
indistinguishable series.

---

## Retention, sizing, and what stays the operator's

Prometheus is configured for **90 days** at `--storage.tsdb.retention.time`, on a
compose-managed volume. That is a starting point rather than a recommendation:

- **Disk is the operator's.** Prometheus keeps one point per series per 30-second
  scrape, whatever a node's export interval, so a node's `anchor_*` set is on the
  order of a few megabytes a month before compression; a hundred of them for
  ninety days is comfortably inside a small volume, and a thousand is not. Size it
  against the fleet, and put it on the encrypted storage the rest of the deployment
  assumes ([deployment.md](deployment.md)).
- **Backup is the operator's.** Nothing here is authoritative: every metric can be
  re-collected, and losing the volume costs history rather than state.
- **Shipping to a SIEM is the operator's**, exactly as audit log forwarding already is. The
  collector can fan out to a second exporter; that is a config edit and a rebuilt
  image, because the configuration is baked in rather than mounted.
- **Cardinality.** anchor's `cardinality_limit` defaults to 2000 attribute sets per
  instrument. A large realm should raise it deliberately or not at all.

---

## Flows

A **flow** is one protocol, two addresses and two ports between a node and one peer,
counted both ways. A flow is recorded by conflux's **observer**, which runs beside the
anchor when the node was brought up with `conflux up --observe`: anchor exports one
OTLP **log record** per interval of each flow it sees (`anchor.observed_flow`) — every
60 s while it runs, and one as it ends — and one for each circuit it relays
(`anchor.circuit`: the hops either side and the bytes and envelopes carried, no
addresses). The observer sees two sources: the anchor's **overlay**, which is what this
section is about, and the node's own **interfaces**, its traffic beyond the overlay
with the cryptography of each handshake, which the
[post-quantum inventory](#the-post-quantum-inventory) keeps. A record also carries the
source port, the flow id, the relays the traffic took and the handshake's facts, which
the counters leave out (below).

- **On by default.** Every node guardian commissions carries the export block with
  `flows: true`, unless "Observe traffic" was unticked when it was commissioned, and
  the console's commands for it bring the node up with `--observe`. The block is
  seeded on the node at enrolment and never again; turning flows off later is
  `conflux up --no-observe` on the node, and on again `conflux up --observe`. A
  node commissioned with it unticked needs `--export` too, naming the collector
  (`conflux up --observe --export <GUARDIAN_OTLP_ENDPOINT>`): conflux turns flows on in
  its export block only for `--export`, keeping the block's headers and TLS settings.
  That is the command the console's PQC inventory gives, which changes nothing on a
  node that already sends them.
- **Into Prometheus, as counters.** The collector's `logs/flows` pipeline takes the
  overlay's records, puts each in the terms of the node's own side (`transform/overlay`:
  anchor records a flow by its client and server and which of the two the node was; the
  source here is the client, the destination the server), and sums their bytes and
  packets into `anchor_flow_{out,in}_{bytes,packets}_total` and
  `anchor_circuit_bytes_total` (`signal_to_metrics`, then `delta_to_cumulative`), keyed by
  the peer, both addresses, the transport and the **destination** port — never the source
  port, the flow id or the relay path, each of which would make a series per connection —
  and labelled with the node's role in the flow (`anchor_flow_role`: `client`, `server`,
  `forwarded` or `unknown`), which is fixed for a node's flow and so adds no series.
  Nothing else in a log record is kept, and no daemon log line is accepted.
- **Read by managers (for their realms), auditors and admins**, in the node's panel: the flows seen in a window, each
  with its total since the collector first saw it — a short flow is a series that appears
  at its final value, which `increase()` would read as zero — largest first, at most 500,
  which the panel filters by peer, protocol and text and sorts by bytes either way.
- **Both ends count a flow**, each from its own side; "sent" is what this node sent the
  peer.
- **A realm's largest flows, in one read** (`GET /realms/:realmId/flows?window&top`,
  managers for their realms, auditors and admins): `topk` in PromQL over every active member's series, by bytes both
  ways, so the answer is bounded however large the realm — `top` from 1 to 500, 100 by
  default — and says nothing of the flows past them, which `topk` does not count. Each row
  names the member that reported it, and `client`, the AnchorID of the node at the end that
  opened it: the member where it was the client, its peer where it served it (a peer may carry
  it for a host behind it), null where no report says (a flow a member routed, or one counted
  only before the role was kept). The flows are ranked whole and then read by role, so a
  flow counted both before and after the role was kept is one row, its bytes summed. A flow between two
  members is reported by both and counted once, under the member with the lower AnchorID,
  at the larger of the two counts, its opener from whichever report says. The map's trail
  for a pair moves from the node that opened it.

Prometheus cardinality grows with each node's distinct peers, address pairs and
destination ports. `delta_to_cumulative` drops a flow's series after fifteen minutes with
no record, and stops tracking new flows past 200,000 at once.

---

## The post-quantum inventory

The same `anchor.observed_flow` records, from both sources, kept whole enough to say
**how each service a node reached agreed its keys**: post-quantum, hybrid, classical,
or with no cryptographic protocol at all, with what group, and which side held it back.
Each flow is rated by its own cryptography: an overlay flow is recorded as it is, not as
the tunnel that carries it. The console's PQC
inventory page reads it; anchor's observer decides each verdict
(`internal/inspect/facts.go`), and guardian decides nothing about a handshake but its
risk.

**The pipeline.** The collector's second logs pipeline, `logs/inventory`
(`collector/config.yaml`), takes every record from the same receiver, keeps only
observed flows (`filter/inventory`: a circuit or a daemon line is dropped), drops the
one list the inventory never reads — every cipher suite the client offered — and
batches five seconds or 512 records into one request: OTLP over HTTP, as JSON,
uncompressed, to `http://api:3001/otlp/v1/logs` on the compose network, sent again
with backoff, from a queue bounded at 64 batches, when the API cannot be reached or
answers 503. It presents `Authorization: Bearer` and
`secrets/inventory_token`, which `setup.sh` draws and compose mounts into the collector
and the API and nothing else; the API refuses to boot without it. The flows pipeline
beside it is unchanged.

**The route is not reachable from outside the stack.** caddy forwards nothing under
`/otlp` (its OTLP paths are the collector's gRPC ones), and the console's
backend-for-frontend forwards no `otlp` path. The API compares the bearer in constant
time — 401 for anything else — reads the body with a parser of its own, at most 4 MiB,
gzip accepted and bounded once inflated too, while every other route keeps the 100 KB
it had, and answers `{}`. A row the database refuses for what it holds (SQLSTATE class 22
or 23) is dropped and the rest of the batch kept, even when it is the batch's only row or
every row is: sent again, it would be refused again. A batch it could not write at all --
Postgres down, restarting or out of connections -- is a 503 with none of it written, which
the collector sends again and which is counted then, as if never seen. It is not throttled: its one caller
batches, and a fleet's flows are its volume.

**What is kept**, in `inventory_flows`: a row per node and handshake shape — the
node, the source, the host's part (client, server, forwarded), the server's name or
address, its port and transport, the protocol, the application (the process that owned
the host's end), the key exchange, its group, which side held it back, the TLS version
and the cipher — holding flows (each counted once, from its first record, as anchor's
own inventory counts them), bytes and packets each way, whether the client offered
post-quantum, the group's standing, the class of the server's authentication, the
overlay peer, the systemd unit, the first and last sightings, and the latest record's
handshake facts as evidence: the groups offered and key-shared, signature schemes,
ALPN, ECH, the server name the client asked for, the certificate's key and signature
algorithms where TLS 1.2 shows them, SSH's methods, host key and software banners, the
QUIC version. A batch is one `INSERT … ON CONFLICT DO UPDATE`.

**What is not:** the client's address and port, the user and process id, the flow id,
the relays, the offered cipher suites, and any payload. A record from a node this
guardian does not know, or has revoked, is dropped; so is one older than the retention.
A record is attributed by the `guardian_node` the collector stamps from the token the
node authenticated with, as the Prometheus series are, and its realm is that node's,
never what the record says.

**Kept 90 days from a service's last sighting**, then deleted, hourly from the API's
start — the retention the flow counters have in Prometheus.

**Risk is decided on every read, never stored** (`api/src/inventory/inventory.risk.ts`),
so a policy is a query parameter and a change to the rules applies to everything kept:

| Risk | When |
|---|---|
| Critical risk | exposed now, no quantum computer needed: a NULL cipher suite, TLS 1.1 or older, TLS 1.2 or older with RSA key transport or without forward secrecy, an SHA-1 SSH key exchange (RFC 9142) |
| High risk | any other classical key exchange: harvest now, decrypt later |
| Medium risk | post-quantum, but not NIST's (sntrup761, the Kyber drafts); under CNSA 2.0, a NIST group below ML-KEM-1024 |
| Quantum-safe | hybrid or post-quantum with ML-KEM (FIPS 203) |
| Not assessed | no key exchange seen: a resumed session, a handshake not seen whole, or encryption the observer does not read (an application with an encryption of its own, named with no protocol it reads: SQL Server's, Oracle's, or one that may encrypt: OPC UA under a security policy, PostgreSQL after GSSAPI (or a TLS request whose handshake went unseen, which its opening cannot tell apart), RDP under its own security, SNMPv3 under its user model; MySQL is not one, since it goes on to TLS, so one with no protocol is a handshake not seen) |
| No cryptography | a protocol with no cryptography of its own (ICMP, DNS, service discovery, plain HTTP): no key exchange to rate, so neither at risk nor quantum-safe; left out of the quantum-safe share |

Each verdict carries a stable code beside its words (`riskCode` beside `riskReason`):
`null-cipher`, `legacy-tls`, `rsa-key-transport`, `no-forward-secrecy`, `anonymous`,
`ssh-sha1`, `classical`, `not-nist`, `below-cnsa`, `hybrid`, `pqc`, `resumed`,
`not-observed`, `unreadable`, `none`. The words cannot be read back, since an old TLS version is said
as its own label, so whatever counts verdicts reads the code. The same file rates the
TLS endpoints guardian probes and the certificates its authorities issued, on the same
tiers: an endpoint whose last probe agreed a classical key exchange is High
(`endpoint-classical`), and is the one outcome that fails its probe; one that held,
under a classical signature, Medium (`classical-signature`), as is a certificate on a
classical key; the rest are quantum-safe.

A **service pair** — an application reaching a service — is at its worst assessed row's
risk across the nodes that saw it in the window, and Not assessed only when none was
assessed; any cryptography a pair was seen to use outranks No cryptography. At critical or high risk it has a **blocker**: `replace`, for a protocol
with one key exchange and nothing to negotiate (WireGuard, x25519 alone), which neither
end can upgrade and the plan moves to VeilNet; the server, when the client offered
post-quantum and it chose otherwise; the client, when it offered none; unclear
otherwise. A WireGuard tunnel with a pre-shared key mixed in reads the same on the wire,
so it is rated as any x25519 flow. A client-blocked pair is **server-ready** when its server was seen
quantum-safe with another application or from another node.

A pair carries the **application protocol** anchor named (`network.protocol.name`:
PostgreSQL inside TLS, Modbus/TCP or SQL Server on bare TCP), read from its worst row's
evidence, which every row has kept, so the rows already stored name it too; it is the CSV's
last column and is in the report's examples, and the console shows it in a column of its own
beside the protocol (the application that ran the pair has its own column too, after the
service, and the table scrolls sideways in a panel too narrow for them all), lists it in the Protocol filter (a pair is under its protocol and under
its application protocol), and finds a pair by it in a search.

Flows, bytes and the rest are each row's since it was made, not the window's: the
window chooses which rows are read, by their last sighting, as the flows panel's does.
The trend counts a row on every day between its first and last sighting, since nothing
finer is kept.

---

## Reading it back

Prometheus is on `guardian-internal` and nothing outside the stack reaches it: it
holds every node's operational detail and has no authentication of its own. The
API is the only thing that queries it, and the only thing that asks the admin nodes,
over these routes — `guardian-user` (strictly scoped to owned nodes),
`guardian-manager` (all realms or allocated sub-realms), `guardian-auditor`
and `guardian-admin`, except flows, which exclude `guardian-user`:

```
GET /realms/:realmId/telemetry                every active node, and what it reports
GET /realms/:realmId/telemetry/hour           the realm's last hour, summed across nodes
GET /realms/:realmId/telemetry/series         each node's connections, ?range=1h|6h|24h|7d, by node id
GET /realms/:realmId/nodes/:id/telemetry      one node, as the listing has it
GET /realms/:realmId/nodes/:id/in-band        the admin node's last answer, whole
GET /realms/:realmId/nodes/:id/metrics        every metric's history, ?range=1h|6h|24h|7d
GET /realms/:realmId/nodes/:id/flows          its flows, ?window=15m|1h|24h — manager / auditor / admin
GET /realms/:realmId/flows                    the realm's largest, ?window&top=1..500 — manager / auditor / admin
```

The node panel draws the last three under the node's facts, which stay in view. Its
**Metrics** tab shows every sample of the in-band answer as a gauge tile, then every
metric anchor exports as a line chart over time; its **Flows** tab, for managers
(in their realms) and admins, is the flows in a table of their own.
**Every query is one the API wrote** — a fixed catalogue (`node-metrics.catalogue.ts`)
filled with nothing but the node's id, escaped — so the panel draws a node's whole
history without guardian proxying an expression language.

The post-quantum inventory is read from Postgres, by managers (for their realms),
auditors and admins, over these:

```
GET /realms/:realmId/inventory                coverage, summary, services worst first, changes, trend
GET /realms/:realmId/inventory/services/:id   one service pair: why, evidence, who saw it
GET /realms/:realmId/inventory/machines       which nodes observe, and how ready each is
GET /realms/:realmId/inventory/plan           the migration plan, and what the other policy moves
GET /realms/:realmId/inventory/cbom           a CycloneDX 1.6 CBOM, to save
GET /realms/:realmId/inventory/csv            one line per service pair, to save
GET /realms/:realmId/inventory/report         the readiness report, recorded
GET /inventory/cbom                           every realm's CBOM in one file, to save
GET /inventory/report                         every active realm's readiness report in one, recorded
```

The all-realm CBOM is the realms' own merged: one `platform` component per realm, each
service's `bom-ref` qualified by its realm (`realm/<id>/service/<pair>`) so two realms'
never collide, and a cryptographic asset two realms both use listed once, with every
cipher suite and algorithm either saw. Its metadata names how many realms, and the
window, source and policy they were read under, as a realm's own does. The realms are read
at once. It is checked against the bundled CycloneDX 1.6 schema like the realm's.

The plan gathers the at-risk pairs into the changes that fix them: every pair at critical
or high risk, one change per server that must change, one per application that must and one per
tunnel to replace,
those with a critical pair (exposed now) first, then each by the at-risk flows it fixes.
It is worked out over every pair in scope, not the 1,000 an inventory lists, and each
step names its pairs by id, so a pair's sheet names its step. Its `deadlines` are the
deployment's profile's (`GUARDIAN_PROFILE`, `api/src/config/deadlines.ts`), soonest
first: us-dod's OMB M-26-15 and EO 14412 dates (TLS 1.3 by 2 January 2030,
post-quantum key establishment by the end of 2030, signatures by the end of 2031,
the migration done by 2035), with CNSA 2.0's 2033 under that policy; au-ism's ISM,
traditional asymmetric cryptography gone by the end of 2030; uk-mod's NCSC 2028,
2031 and 2035. Beside the steps, `other`
compares the same rows under the policy not asked for: the pairs quantum-safe under NIST
and not under CNSA 2.0, by the group NIST read.

The **readiness report** is one realm's, or every active realm's, as one document for an
assessor (`api/src/inventory/report.ts`, built from what the routes above already answer,
over the same query): who it is for (the deployment, its profile, the handling marking,
who opened it), its scope and what it left out and why (a node not reporting or not
observing, the pairs with no cryptography, the network not asked for, the realms outside
it, an endpoint unreachable or not yet probed), the overall rating (`posture`: the worst
open finding and the quantum-safe share, nothing weighed or scored; each level's count is
its pairs, as the summary counts them, plus guardian's own endpoints and certificates),
the findings, the plan's steps
against the profile's deadlines, what already holds, the catalogue's controls that call on
the inventory, the probes, the certificates or the coverage (the profile's framework
first), the changes and the trend, and an appendix of node coverage, endpoints and
certificates with the names of the CBOM and CSV that hold the full pair list.

Its **findings** are numbered by the risk function's codes (`findings.ts`, which also holds
each one's words, as the document names them: description, risk, recommendation, how to
verify, and who must change, which "Change needed on" shows where no pair's side is known;
and, as `LEFT_OUT`, why the report leaves something out):

| Finding | Codes | Severity |
|---|---|---|
| PQ-01 to PQ-06 | `null-cipher`, `legacy-tls`, `rsa-key-transport`, `no-forward-secrecy`, `anonymous`, `ssh-sha1` | Critical |
| PQ-07 | `classical` | High |
| PQ-08 | `endpoint-classical`: a probed TLS endpoint, guardian-wide | High |
| PQ-09 | `not-nist` | Medium |
| PQ-10 | `below-cnsa`, under that policy alone | Medium |
| PQ-11 | `classical-signature`: live issued certificates and endpoints that hold, guardian-wide | Medium |
| PQ-12 | `resumed`, `not-observed` | Informational |
| PQ-13 | `unreadable`: to check on the server by hand | Informational |

Each names its pairs, endpoints or certificates, the nodes and realms that saw them, who
must change (each pair's blocker; the issuer for a certificate), its steps, when it is
due (critical now; the rest by the profile's first deadline for its change), and up to
three of its busiest pairs as the detail sheet reads them. A failing endpoint whose server
the flows already put in PQ-07 is named at PQ-08 and counted at PQ-07 alone. The steps
are each realm's plan, unchanged, then a step for a failing endpoint no plan step names
and one to re-issue what PQ-11 found, all in the plan's order and numbered S-01 on.

**Each read is recorded before it is answered**, in `evidence_downloads` as
`readiness-report` with its period and realm (none for every realm), by the evidence
items' one writer (`recordDownload`); the row's id is the report's ID and its time the
report's. A record that fails answers nothing. Nothing hashes the answer: nobody could
recompute a digest from a printed page, and the printout is unsigned
([gap 21](compliance.md#21-the-readiness-report-is-unsigned)).

Each takes `?window=24h|7d|30d|90d` (7d), `source=interfaces|overlay|all` (interfaces)
and `policy=nist|cnsa` (nist), and is scoped as the realm's telemetry is: the realm's
own active nodes, not its sub-realms'. A `guardian-user` is refused them all.

Three things about the shape are deliberate.

**Nodes come from the database and telemetry is joined onto them**, never the
other way round. A node that has never reported has to appear — it is the one an
operator is looking for — and a listing built from the metrics store would
contain exactly the nodes that are fine.

**Every field is nullable and a silent node reads as `null`, not zero.** "Zero
connections" and "we have not heard from it" look identical on a dashboard and
mean opposite things.

**One answer per node, from whichever path has one.** A fresh in-band answer (under
90 seconds) wins, because it is the node's own report of now; otherwise the node's
OTLP export, as Prometheus last sampled it. Each node says which it came from
(`source`), when its export was last seen regardless (`otlpLastSeen`, so neither path
can hide the other going quiet), and why the admin node's last order failed if it did.

**"No store configured" and "the store is down" are different answers**, and
neither fails the route any more: the response says `prometheus: ok | down | none`
beside `inBand: running | starting | withheld | failed | off`, and in-band figures
stand on their own. Collapsing them would eventually tell an operator their fleet is
dark when the truth is that the metrics store is.

Seven figures are read — connections, peers known, neighbours, reachability,
overlay MTU, routes served, relay circuits — plus uptime in-band, because those
answer "what is this node doing now". Reachability and MTU may be missing over
OTLP: each is recorded when it changes, and a value the anchor settled on before
its export attached never reaches the collector. Over OTLP reachability counts from
0, the daemon's own numbering, and guardian moves it up one to the proto's, which an
in-band reading uses. The rest are counters that answer "how often" and belong on
a graph, and they are all in Prometheus reachable with PromQL. **Guardian does
not proxy queries**: a passthrough endpoint would put an unauthenticated
expression language behind an authenticated route.

### The labels that make any of it possible

anchor exports the `anchor_*` series under its own names and nothing else, so
the only thing saying which node a series came from is the resource
attributes guardian writes into each node's export block: `guardian_node`,
`guardian_node_name`, `guardian_realm`, `guardian_realm_name`, `guardian_role`.
The collector replaces `guardian_node` with the node its token names, so that one
is the collector's word, not the node's; the rest are labels for a reader, and
guardian decides nothing by them.

Underscored rather than the dotted convention OpenTelemetry prefers, because
they become Prometheus label names directly and a dot is not one — letting the
exporter sanitise them would mean the name an operator queries is not the name
written in the manifest.

Without them a whole fleet is one time series per metric, overwritten by
whichever node reported last. That looks like working telemetry right up until
somebody asks about a specific node.

## The conflux side

An export set over the socket — `conflux anchorctl export -endpoint …` — configures
the running daemon and **dies with it**. A reboot, a crash, or a restart after a
credential renewal comes back silent, and the only symptom is a node quietly
missing from a dashboard.

So the durable configuration is an `export` block in `conflux.json`, rendered to
`anchord`'s own `-config` file on every spawn. Guardian seeds it into the manifest,
`conflux enrol` copies it into the configuration **once**, and from then on it is
ordinary configuration the operator can see and change.

Three surfaces can set export and they disagree by design:

| | Lasts |
|---|---|
| `conflux.json`, rendered on every spawn | until the operator changes it |
| `conflux anchorctl export -endpoint …` | until the next restart or SIGHUP |
| a SIGHUP | re-reads the file, discarding the call above |

`conflux status` prints the endpoint the file names and, beneath it, which surface
the daemon is actually obeying — so an override is visible rather than inferred.
anchor made that visible on purpose: `ExportSource` exists, in its own words,
because "an operator looking at a daemon that is not exporting what they asked for
has no way to find out who asked otherwise".

---

## Related

- [overlay.md](overlay.md) — the realm tree, and what a genesis node can and cannot do
- [architecture.md](architecture.md) — the licence position these choices sit inside
- [compliance.md](compliance.md) — what the published collector costs
