# Observability

**A realm tree has no server to ask.** A machine holds a credential and talks to
its peers; nothing in the middle holds a connection whose existence answers "who
is here". So a machine is up or down and, without what follows, nothing in the
deployment knows which.

anchor implements the answer twice, in two mechanisms with different properties.
Getting the difference wrong is how a privacy claim ends up being false, so it is
tabulated before anything is configured.

---

## Two mechanisms, and only one of them is here

| | **In-band telemetry** | **OTLP export** |
|---|---|---|
| What | one anchor asks a **peer** for its own report | `anchord` ships metrics to a collector |
| Carries | uptime, peers known, connections, reachability, MTU, routes, taints. **Never** the peer list, never events, nothing about traffic carried for others | the `anchor_*` metrics, and optionally control-plane spans and daemon logs |
| Path | over the **overlay** | over the **IP network**, straight out of the daemon |
| Gate | an **order**, same realm only, from a credential carrying `CAPABILITY_TELEMETRY` — which guardian grants nobody | none from the realm policy. The operator configures it |
| Used here | **no** | **yes** |

### Why not the in-band one

Two reasons, and the first is structural.

**A telemetry order reaches only the asker's own realm.** So a collector in the
guardian realm could ask nothing of a node in `office`; only a member of `office`
could, and only with a credential carrying `CAPABILITY_TELEMETRY`. Guardian issues no
capability to any credential (see [overlay.md](overlay.md#renewal-and-revocation)),
and the asker would have to be an anchor besides. Guardian's `anchord` hosts none: it
is a signer, with no UDP listener and no membership, for the reasons in
`api/src/anchor/anchor.config.ts`.

None of that is permanent, but using it would mean a power on some credential in
every sub-realm and a data-plane listener on the control plane.

### So: OTLP, over the IP network, beside the API

Nodes already reach guardian over HTTPS to renew. The collector is one more port on
a host they must already be able to talk to, which adds no reachability requirement
at all.

**The alternative, for a deployment that cannot do that**: one collector node per
sub-realm, forwarding upward over the IP network. It is worth it when sub-realm
machines have no route to the guardian host but do have one to each other — a field
deployment behind a single uplink is the shape — and it costs one more machine per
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
> any, and in-band telemetry is same-realm only and needs a power no credential here
> carries. What
> the operator learns about a sub-realm through OTLP is whatever that sub-realm's
> nodes are configured to export — which the operator configured, because the
> operator commissioned them.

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
| Loki | **AGPLv3** | Same. Also a second store, for logs already on each machine's own journal |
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
collector is the edge-facing service every machine in the fleet talks to; one secret
for both would mean a compromise of it yields credentials that mint anchor chains.

Per node rather than per realm, because per realm makes revoking one machine mean
rotating every machine in its realm — and rotating means **restarting** each of
them, since an anchor's export block is start-time configuration with no reload.

Guardian writes one line per active node — `base64(nodeId:secret)` — into a token
file in a volume the collector reads, rewritten whole from the database whenever a
node is commissioned or revoked. The collector's `bearertokenauth` compares it
under the scheme `Basic`, so what a node sends is the same
`Authorization: Basic …` header its manifest has always carried, and it **watches
the file**: a node commissioned a minute ago reports with no restart, and a revoked
node's line disappears and the collector refuses it on its next export. That is
the half of revocation that bites immediately; the other half — its anchor
credential — lapses on its own schedule.

`basicauth`, the obvious choice and the one used until 2026-10, reads its htpasswd
once at start. Under it every node commissioned after the collector started was
refused, and every node revoked after it went on reporting, until something
restarted the collector — and nothing in this stack does.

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

A note for whoever tries to count them: anchor's `docs/observability.md` says
fifty-one, its `docs/operations.md` says fifty-six, and its metrics registry defines
sixty-six. **Do not assert a number.**

The resource attributes a node was commissioned with — its realm and its name —
become labels, which is what makes a fleet readable rather than a wall of
indistinguishable series.

---

## Retention, sizing, and what stays the operator's

Prometheus is configured for **90 days** at `--storage.tsdb.retention.time`, on a
compose-managed volume. That is a starting point rather than a recommendation:

- **Disk is the operator's.** A node reporting the `anchor_*` set every 60 seconds is
  on the order of a few megabytes a month before compression; a hundred of them for
  ninety days is comfortably inside a small volume, and a thousand is not. Size it
  against the fleet, and put it on the encrypted storage the rest of the deployment
  assumes ([deployment.md](deployment.md)).
- **Backup is the operator's.** Nothing here is authoritative: every metric can be
  re-collected, and losing the volume costs history rather than state.
- **Shipping to a SIEM is the operator's**, exactly as audit shipping already is. The
  collector can fan out to a second exporter; that is a config edit and a rebuilt
  image, because the configuration is baked in rather than mounted.
- **Cardinality.** anchor's `cardinality_limit` defaults to 2000 attribute sets per
  instrument. A large realm should raise it deliberately or not at all.

---

## Reading it back

Prometheus is on `guardian-internal` and nothing outside the stack reaches it: it
holds every node's operational detail and has no authentication of its own. The
API is the only thing that queries it, over two routes at the `guardian-user`
tier — which through the composites is every role, and which is the tier they are
for: somebody who deployed a machine needs to see whether it came up.

```
GET /realms/:realmId/telemetry            every active node, and what it reports
GET /realms/:realmId/nodes/:id/telemetry  one of them
```

Three things about the shape are deliberate.

**Nodes come from the database and telemetry is joined onto them**, never the
other way round. A node that has never reported has to appear — it is the one an
operator is looking for — and a listing built from the metrics store would
contain exactly the machines that are fine.

**Every field is nullable and a silent node reads as `null`, not zero.** "Zero
connections" and "we have not heard from it" look identical on a dashboard and
mean opposite things.

**"No store configured" and "the store is down" are different answers.** A
deployment with no collector is supported and says so; a Prometheus that cannot
be reached is a 503. Collapsing them would eventually tell an operator their
fleet is dark when the truth is that the metrics store is.

Seven gauges are read — connections, peers known, neighbours, reachability,
overlay MTU, routes served, relay circuits — because those answer "what is this
machine doing now". The rest are counters that answer "how often" and belong on
a graph, and they are all in Prometheus reachable with PromQL. **Guardian does
not proxy queries**: a passthrough endpoint would put an unauthenticated
expression language behind an authenticated route.

### The labels that make any of it possible

anchor exports the `anchor_*` series under its own names and nothing else, so
the only thing saying which machine a series came from is the resource
attributes guardian writes into each node's export block: `guardian_node`,
`guardian_node_name`, `guardian_realm`, `guardian_realm_name`, `guardian_role`.

Underscored rather than the dotted convention OpenTelemetry prefers, because
they become Prometheus label names directly and a dot is not one — letting the
exporter sanitise them would mean the name an operator queries is not the name
written in the manifest.

Without them a whole fleet is one time series per metric, overwritten by
whichever node reported last. That looks like working telemetry right up until
somebody asks about a specific machine.

## The conflux side

An export set over the socket — `conflux anchorctl export -endpoint …` — configures
the running daemon and **dies with it**. A reboot, a crash, or a restart after a
credential renewal comes back silent, and the only symptom is a machine quietly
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
