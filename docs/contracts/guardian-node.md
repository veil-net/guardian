# The guardian ⇄ node contract

**Three repositories work to this document and none of them owns it.** `guardian` issues
the artifacts described here; `conflux`, on a machine, and KyberSpace, on a phone, consume
them. A change to any field below is a change to all three, released in the order at the
bottom of this page, or it is a fleet that cannot be provisioned or cannot be renewed.

It exists because the alternative was a shape agreed in two commit messages. The
`renewalAuth` value, the name of the secret beside it, the request and response bodies
and the `export` block are each written down once, here, and every side is read
against this rather than against another.

| | |
|---|---|
| guardian | `api/src/conflux-node/` issues; `api/src/conflux-node/conflux-node.machine.controller.ts` renews |
| conflux | `internal/enrol/{manifest,auth,client}.go`, `internal/cli/enrol.go`, `internal/config/{export,spec}.go`, `internal/daemon/{bringup,supervisor,renew,renewal}.go` (branch `version3`, which its `latest` release is built from and guardian's `main` follows) |
| KyberSpace | the VeilNet phone app (`veil-net/kyberspace`): a person loads the manifest under Kyber Veil › Your servers, and the app starts a tunnel under it, renews it, and exports once its anchor module can. §9 is its side, as its authors state it: guardian reads none of its source |
| upstream | [`anchor/cmd/anchorctl/manifest.go`](https://github.com/veil-net/anchor) defines the envelope every side sits inside |

---

## 1. The envelope

A guardian-issued node manifest is **anchor's anchor manifest**: padded standard
base64 of a JSON object. Both anchor and conflux refuse any other variant. Guardian does
not invent the format — it is the shape `anchorctl mint-anchor` writes — and the fields
below are the ones guardian adds or constrains.

`conflux` compares two of them for equality and refuses on mismatch. Neither is
negotiated, and neither ever will be:

| Field | Value | On mismatch |
|---|---|---|
| `formatVersion` | `1` | `"the credential is format version N and this conflux understands 1; upgrade conflux"` |
| `kind` | `"anchor"` | refused by name — a `realm` manifest mints anchors and does not start one |

Everything else conflux does not recognise is **round-tripped untouched**. That is
structural rather than polite: `enrol.Manifest` holds the document as
`map[string]json.RawMessage`, and the only mutation is `WithRenewal`, which rewrites
`chain`, `notAfter` and `issuedAt`, and `bootstrap` when the renewal carries a usable
one, and drops `severedAt`, which a renewal answers with none of (guardian writes no
`severedAt` into a node's manifest, so this changes nothing here). So guardian may add
fields, and a renewal will not delete them. The phone keeps the whole document and
round-trips what it does not rewrite in the same way (§9).

**Guardian must never require a consumer to understand a new field.** A field conflux
or the phone ignores is fine; a field either must read to function is a coordinated
release, and a phone's release reaches people only as fast as they update an app.

### Fields guardian is responsible for

| Field | Required | Notes |
|---|---|---|
| `identity` | yes | the **inline raw seed**, hex, never a path. Decomposed to a file it fails as `identity: file is corrupt` |
| `genesis` | yes | hex, the genesis public key every anchor in the tree pins |
| `realm` | yes | the node's realm, as guardian names it: its realm ID. anchor's own `mint-anchor` writes the issuing realm's public key here instead; neither anchor nor conflux reads the field, which takes the realm from the chain |
| `chain` | yes | base64. conflux rewrites this in place on renewal |
| `notAfter`, `issuedAt` | yes | `2006-01-02T15:04:05.000Z`; conflux parses RFC 3339 |
| `renewalUrl` | **yes, always** | see §2 |
| `renewalAuth` | yes | `"node-secret"`; see §3 |
| `renewalSecret` | yes | the bearer; see §3 |
| `bootstrap` | yes | the guardian realm's genesis nodes, as `host:port`, then the issuer's above it as the issuer gave them (traveller's may be `anchorId@host:port`, which conflux and anchor also take) |
| `taints` | yes | may be empty, which is the realm's default compartment; the chain commits to it, see §4 |
| `ipv4` | no | see §4 |
| `export` | no | see §5 |
| `useExit` | yes | always `false`. conflux passes its exit flags itself and obeys no document's |
| `listenPort` | genesis nodes only | the port of the node's `publicAddr`, which it is dialled at; anchor's field, and `conflux up --port` overrides it |
| `relay` | phones only | `false`: anchor's field, which keeps the anchor from carrying circuits for other members. A machine's manifest does not say, and its anchor decides from its own reachability. §9 |

Guardian never writes `exit`. conflux reads it only to tell whoever runs `conflux enrol`
that `up` needs `--serve-exit`, and never obeys it.

---

## 2. `renewalUrl` is mandatory on a machine's manifest, and the reason is not tidiness

```
https://<guardian host>/nodes/<nodeId>/credential
```

**A manifest without it never renews.** conflux treats a manifest with no renewal
fields as fixed-term (`internal/enrol/auth.go`, `internal/cli/enrol.go`) and lets it
lapse at the end of its first window, and refuses one that names `renewalAuth` or
`renewalSecret` but no URL at import. There is no default route to fall back on.

Guardian asserts the field is present in a test. It is not a default and it is not
conditional. A phone's manifest carries it as a machine's does, and the phone renews
against it as written (§9). The one document guardian writes without it is an
operator's control manifest (§8), which is meant to lapse.

**This field is where `apiBaseUrl` comes from.** `conflux enrol` reads the origin out
of it — scheme, host and port — and writes that into `conflux.json`, so the ordinary
invocation is `conflux enrol --manifest FILE` and nothing else. `--api` remains as an
override for a guardian reached under a different name from the machine's vantage
point, and when it is given the two must agree: the document must renew against that
host or the import is refused naming both.

That is a change. `--api` used to be required, on the argument that a field stored on
disk must not decide where a credential is POSTed. The argument does not survive being
written down next to the rest of this document: the same file carries the identity seed
and the renewal bearer, so anybody able to rewrite `renewalUrl` already holds everything
a redirect would steal. `enrol.SameHost` is still enforced at every renewal against the
configured base, which is the check that was doing the work.

Absolute, therefore, and guardian asserts that too: `GUARDIAN_API_URL` must be an
origin with no path, refused at boot otherwise, because conflux keeps nothing after the
host and caddy routes `/nodes/<id>/credential` from the root.

https is required. conflux refuses anything else, `CONFLUX_ALLOW_INSECURE_API=1`
excepted, which is for tests.

---

## 3. Authentication: `renewalAuth: "node-secret"`

### The value

`"node-secret"`. Not `"anchor-id"`, and not `"firebase-id-token"` — the two values
traveller already declares, which mean "the AnchorID is the whole of the claim" and "a
signed-in person's session is the credential". Guardian's machines have neither: no
session, no person, and an AnchorID that is public.

It is named for **what is presented**, which is the convention the existing two follow.

### The field

```json
"renewalAuth": "node-secret",
"renewalSecret": "<nodeId>.<secret>"
```

`renewalSecret` is the **complete bearer value**, sent verbatim:

```
Authorization: Bearer <renewalSecret>
```

Whole, rather than two halves for conflux to join with a dot. One side composes the
format and the other carries it, so there is exactly one implementation of the shape.
Two implementations of one format eventually disagree, and the more permissive of them
is the way in.

`<nodeId>` is guardian's UUID for the node and must equal the `:id` in `renewalUrl`;
`<secret>` is 32 bytes of CSPRNG output, base64url, with no `.` in either half. The
split is on the **first** dot.

### What each side does

**conflux** (`internal/enrol/auth.go`):

| `renewalAuth` | behaviour |
|---|---|
| absent, or `"anchor-id"` | no `Authorization` header at all — byte for byte what every deployed alpha machine already does |
| `"node-secret"` | the bearer above; refused if `renewalSecret` is empty |
| anything else | **refused, naming the value.** Never a silent fallback to unauthenticated |

**guardian**: parses the header, requires the token's id to equal the path's id,
compares the secret in **constant time** against the sealed per-node value, requires
the request body's `anchorId` to equal the row's stored AnchorID, and requires the node
and its realm to be active.

A request that is malformed — a header that is not `Bearer <id>.<secret>`, a token
naming another node than the path, a body that is not the one below — is a `400`.
Every refusal of a well-formed request is the same `403` with the same body, whoever
did the refusing: a node that does not exist, a wrong secret, a revoked node, an archived
realm, or a signer that would not sign. Which nodes exist, and why one stopped being
renewable, are not things a token holder learns from the answer; the reason is in the
node's renewal record, for an operator. What guardian could not do at all, a signer that
is down among it, is a `5xx`, a failure and no refusal.

### Revocation

**Guardian refusing to renew is the entire revocation mechanism.** Nothing is pushed,
no list is distributed, and the credential lapses on its own schedule. The window is
therefore the revocation latency and the only dial on it.

---

## 4. The renewal exchange

```http
POST /nodes/<nodeId>/credential
Authorization: Bearer <renewalSecret>
Content-Type: application/json

{"anchorId": "anchor<52 base32 characters>", "taints": []}
```

```json
{ "chain": "<base64>", "notAfter": "2026-11-13T04:12:00.000Z", "bootstrap": ["genesis-1.example.gov:4700"] }
```

conflux always sends `taints`, the set its current credential grants, `[]` when it
grants none. Guardian accepts it and does not act on it: the renewed credential commits
to the set the node was commissioned with.

`chain` arrives base64 and conflux decodes it once, because the file
`anchorctl renew -cred` reads wants raw bytes. `notAfter` is RFC 3339 in whole seconds,
as anchor signs it; conflux refuses an answer whose `notAfter` has already passed by the
issuer's clock, as no renewal. `bootstrap` is optional, and conflux writes it into the manifest only
when **every** entry is one anchor dials (`ValidatePeers`: `[anchorId@]host:port`, no
comma, a decimal port) — one bad entry and it keeps the list it had. So a change to the
genesis tier reaches the fleet at its next renewal, and guardian refuses a genesis
`publicAddr` that would spoil the list for everyone and leaves out any entry from the
issuer above that would.

conflux's client: https only (`CONFLUX_ALLOW_INSECURE_API=1` excepted, for tests), the
same host as its configured API base, at most two same-host redirects, 30 seconds and
1 MiB. It renews at two thirds of `issuedAt..notAfter`; at a start, only when that is
due or its clock was last found more than ten minutes off. A running machine retries a
failure a minute later; one starting on an expired credential renews before each try of
its restart loop, which backs off from a second to thirty. Every answer but a 2xx is a
failure to conflux, a refusal included.

**The throttle** is sized so those retries stay inside it, and no consumer has to read
its headers:

| Limit | Counted by | Its `429` carries |
|---|---|---|
| ten a minute | the node the path names, from one address | `Retry-After` |
| a hundred a minute | the address, whatever nodes it names | `Retry-After-address` |

By the node, because the callers share addresses: machines behind one NAT, an office of
phones, a carrier's handful of addresses for all its subscribers. By the address as
well, and first, so that a caller writing a fresh node id each time is stopped at a
hundred. An IPv6 address counts as its /64, the network one subscriber is given. A
count that is spent is refused for the next minute, so a node that waits a minute after
any failure, as a running conflux does and the phone is asked to (§9), never meets
either limit by itself; nor does a conflux starting on a lapsed credential, which asks
about six times in its first minute.

conflux reads the `Date` header of every renewal answer and will not start an anchor on
a clock more than ten minutes from it, so **the guardian host's clock is part of this
exchange**. The API's HTTP server writes the header on every answer, a refusal's
included, and caddy passes it on.

Three properties this exchange must have, each of which is a bug if lost:

- **It works after the credential has expired.** A machine switched off for a month
  renews on its next start and keeps its AnchorID and its overlay address. There is no
  window to miss. conflux names the anchor by the AnchorID it recorded when the anchor
  first started, so this holds once a machine has started on its manifest: one whose
  credential lapsed before it ever started is refused by conflux for good, and is given
  its manifest again, which guardian re-signs for the same identity when it has lapsed.
  A machine that has lost its `manifest.b64` while its state still names the anchor it
  was is refused for good too, naming the file: the manifest is put back, as its
  guardian downloads it again, and `conflux start` brings it back as configured.
- **It never falls back to enrolment.** A new enrolment is a new identity, a new
  AnchorID and a new overlay address, and every peer that had the old one is orphaned
  with nothing said. conflux will not do it; guardian must not offer a route that
  invites it.
- **It admits the same anchor to the same realm.** anchor refuses a replacement
  credential that would move an anchor's realm path — *"re-delegating an anchor is a
  restart, not a renewal"* — so guardian re-issues from the same sub-realm root, always.

### `ipv4`

Guardian allocates overlay IPv4 addresses out of a per-sub-realm range and puts the
result here, as a prefix (`10.20.0.7/24`).

It has to travel in the document because nothing else carries it: `anchorctl start`
documents `-ipv4` as a flag *"which no manifest describes"*, and `mint-anchor` has no
such option.

**conflux reads it once, at import**, and writes it into `conflux.json`. It is not
re-read on a later start, and `conflux enrol --ipv4` overrides it. Empty means the node
uses only the IPv6 address derived from its identity, which is the alpha realm's
arrangement and is not an error.

conflux refuses an address a host does not send from — loopback, link-local, multicast,
broadcast — a `/0`, and one in `198.18.0.0/15`, where anchor answers the IPv4 peers it
translates for (`ParseOverlayIPv4` in `internal/config/spec.go`). Guardian refuses a realm
range that overlaps any of them, or `0.0.0.0/8`, when the realm is created, rather than
every manifest in it failing at import.

Guardian picks the lowest free address in the range unless the commissioning request
names one, in which case containment in the realm's range and collision with an active
node are both checked before the row is written — a 400 for the first, a 409 for the
second, because they are different mistakes with different fixes.

---

### `taints`

The compartments the machine belongs in, inside its realm. A list of labels, possibly
empty, and **guardian decides it**: the credential it issues commits to exactly this
set (`IssueAnchorCredRequest.taints`), at commissioning and at every renewal, and an
anchor may start under no other.

anchor's rule is containment, not overlap: two anchors exchange data only if one carries
every taint the other does. A realm is the outer fence — `MayExchangeData` is
same-realm-only — and taints are the finer one inside it.

**Empty is the realm's default compartment.** For a credential an issuer granted with
no taints, conflux takes that as it is and mints nothing (`importedTaints` in
`internal/cli/enrol.go`); only an alpha credential granting none is refused. So an
untainted sub-realm is one flat network, which is what a sub-realm usually is, and
taints divide it further. conflux writes the list into `conflux.json` at import; there
is no flag to override it, because the chain commits to it.

**Grammar.** Guardian refuses at commissioning what conflux would refuse at import
(`ValidateTaint` in `internal/config/spec.go`): non-empty, at most 64 bytes, no comma —
which would split one label into two compartments — no `+` or `@`, which bind a served
network to compartments, no whitespace or non-printing character, and at most 32 of
them, which is anchor's limit. conflux collapses a repeated label; guardian refuses one.
Guardian is a shade stricter and confines a label to printable ASCII, so that its 64 is
the same 64 conflux counts in bytes.

Guardian seals this column, and answers it to nobody but a `guardian-admin`, one node at
a time, on the node's compartments route — absent from every other response body, as the
identity seed and the renewal bearer are. Read across a fleet it is the deployment's
compartment map, which is the one question the overlay exists to make unanswerable from
outside.

---

## 5. The `export` block

Optional, and when present it is `anchor.v1.ExportConfig` — **field for field and name
for name**, including `metricIntervalNanos` and the other nanosecond durations.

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
    "guardian_node": "<node uuid>", "guardian_node_name": "gateway-2",
    "guardian_realm": "realm…", "guardian_realm_name": "field", "guardian_role": "member",
    "guardian_kind": "machine"
  }
}
```

`guardian_node` is written here for a collector that does not check it, and the one in
a guardian stack does: it replaces it with the node named in the `authorization`
header it accepted, so a node cannot report as another. The other attributes are
display labels; guardian maps a node to its realm from its own records. `guardian_kind`
is `machine` or `phone`, and is what tells a phone's series from a machine's:
`serviceName` is `anchord` on both.

The exactness is the point. conflux renders this straight into `anchord`'s own
`-config` file, `anchord` parses that as protojson, and **an unknown field there is an
error** — so any friendlier spelling either side invented would be a second schema able
to drift from the one `anchord` enforces, presenting as a daemon that refuses to start
over a field name nobody typed.

`caCert` is the CA the node verifies the endpoint against: the stack's own under
`GUARDIAN_TLS=internal`, so a machine exports with nothing installed, and absent
otherwise, which leaves `anchord` on the system pool. It is anchor's `Secret`, and
protojson makes `inline` bytes: base64 of the PEM, never the PEM text. A plaintext
block (`insecure`) has no certificate to verify and carries none. The pinned
`anchord` was run against an endpoint signed by a private CA: with `caCert` it
verified and exported, and without it every export failed as
`x509: certificate signed by unknown authority`.

`flows` sends the records of anchor's observer, which runs only under a credential:
conflux starts it under the machine's manifest (`conflux up --observe`, or `conflux
observe` with no anchor) and installs every renewal on it. While that credential has
lapsed the observer goes on recording, and exports none of it until a renewal is
installed, so a node whose renewals fail falls silent in the inventory too.

`headers` are credentials. Guardian issues a **collector secret per node**, distinct
from the renewal secret, so that a compromise of the edge-facing collector — which
every node in the fleet talks to — does not yield credentials that mint anchor chains.

conflux validates the block at import (`Validate` in `internal/config/export.go`): an
unknown or repeated field, `enabled` with no endpoint or with a URL rather than
`host:port`, no signal selected, a negative duration, a `traceSampleRatio` outside 0–1,
an empty header name or half an mTLS pair — and **an invalid block refuses the whole
`conflux enrol`**, not just the export. What guardian writes passes: `metrics` always on,
and an endpoint checked as `host:port` when the API boots.

**conflux copies this into `conflux.json` once, at import**, and never re-reads it.
An `export` block already in `conflux.json` wins over the manifest's. From then on it is
ordinary configuration, visible in `conflux status`. That is
deliberate and is argued in `conflux/internal/enrol/manifest.go`: a document making a
suggestion once at commissioning time is a different thing from one that keeps deciding
on every boot, which is why the exit flags are refused outright and this is not.

**The phone does not copy it.** It keeps the whole document and reads the block from it
at every start (§9), so the block a phone runs on is the one in the manifest it last
loaded. A phone's block is the same message, with `flows` `false` unless the operator
asked for flow records at commissioning, since a phone's observer cannot yet run beside
its tunnel; and a phone may be commissioned with no block at all.

---

## 6. No telemetry secret in a manifest

Guardian keeps one telemetry secret for the **whole tree**, generated when the
guardian realm is created and never regenerated (a uniqueness constraint in the
database, not a code path that remembers), because its design names one. It is
written into **no manifest**: anchor and conflux read no such field. In-band
telemetry is gated by `CAPABILITY_TELEMETRY`, which guardian grants no node: its own
admin node in each realm orders every member's report, and nothing on the node is
configured for it. The fleet also reports over the OTLP `export` block in §5.

---

## 7. What guardian must never do

- **Omit `renewalUrl` from a node's manifest**, a machine's or a phone's. §2.
- **Clamp a node credential to guardian's own delegation from us.** A member node's
  `notAfter` is `min(the configured window, the sub-realm delegation)`, a genesis node's
  is the configured window, and nothing else. Clamping
  to the upstream delegation would let a lapse in *our* relationship with the operator
  stop the operator renewing their own fleet, which is the opposite of what self-hosting
  is for. anchor cuts rather than revokes; see `anchor/internal/realm/policy.go`.
- **Serve an enrolment route.** Machines are commissioned; `conflux enrol` installs.
- **Require conflux or the phone to read a new field.** §1. A phone runs whatever build
  its owner last installed, so a field a phone must understand is a field some phones
  do not.
- **Issue a phone's manifest that relays or listens.** `relay` is `false` and there is no
  `listenPort`, at commissioning and at every later download. §9.
- **Return the identity seed, the renewal secret or the collector secret in any
  response body** other than the manifest: the commissioning response,
  `GET /realms/:id/nodes/:id/manifest`, and the one answer to a phone's manifest link
  (§10), which is that same document, once, to the bearer of a link a manager issued in
  the last ten minutes. An operator's control manifest (§8) carries a seed of its own,
  minted for it, in the one response that issues it.
- **Issue a node's manifest carrying a power.** Powers go to guardian's admin nodes
  and to an operator's control manifest, never to a node, machine or phone.

---

## 8. An operator's control manifest

With `GUARDIAN_CONSOLE_CONTROL=off`, `POST /realms/:id/control-credentials` answers
with a second kind of document, for an operator to act on a realm's machines from
conflux on a machine of their own. It is the same envelope, read by the same
`conflux enrol`, and conflux needs nothing new for it: it is a **fixed-term** manifest,
the kind conflux already installs and runs to its expiry.

| Field | |
|---|---|
| `formatVersion`, `kind` | `1`, `"anchor"` |
| `identity` | a seed guardian minted for this one issue, hex. Stored nowhere: the response is the only copy |
| `genesis`, `realm`, `bootstrap` | as a machine's |
| `chain` | base64: a credential under the realm's own root carrying the powers asked for — `CAPABILITY_BLOCK`, `_TAINT`, `_SUBNETS` — for an hour, or up to a day |
| `notAfter`, `issuedAt` | the credential's window |
| `taints` | `["guardian-cli-<32 hex>"]`, a compartment nobody else's contains: it exchanges data with nothing, and orders pass regardless |
| `relay` | `false`, anchor's own field: it carries nothing for other members |
| `useExit` | `false` |
| `renewalUrl`, `renewalAuth`, `renewalSecret` | **absent, all three.** conflux reads that as fixed-term (`FixedTerm` in `internal/enrol/auth.go`) and renews nothing; a `renewalAuth` or `renewalSecret` with no URL is refused |
| `ipv4`, `export`, `listenPort`, `lanDiscovery` | absent. Nobody reaches, reads or dials it; whether it searches its LAN is the operator's `conflux up --lan-discovery` |

The operator installs it on a machine holding no conflux credential — `conflux enrol`
refuses a second — and sends anchorctl's orders through conflux, which passes every word
it does not own to the anchorctl it embeds: `conflux connect`, `block`, `unblock`,
`taints`, `subnets`. `conflux uninstall --yes` removes it when they are done.

---

## 9. The phone

KyberSpace, the VeilNet phone app, is the other consumer. A person in an organisation is
handed the manifest guardian issued for their phone, the same base64 document a machine
is handed, and loads it under Kyber Veil › Your servers, from the file or by scanning a
link for it (§10); the app starts a tunnel under it and keeps it current.

**This section is the phone's side as its authors state it.** Guardian reads none of
KyberSpace's source, so what the phone does is written down here and not checked from
here, where the conflux column of this page is checked against conflux at every
maintenance pass.

### What guardian writes for a phone

A node is commissioned as a phone, which guardian keeps on its own record. Its manifest
is a machine's, with three differences, each derived from that and none of them a
field the phone must read to function:

| Field | On a phone's manifest | Why |
|---|---|---|
| `relay` | `false` | anchor's own field, as §8 writes it: a phone on mobile data, on a battery, carries no circuits for the rest of the fleet. Whatever starts the anchor from the document applies it |
| `listenPort` | absent | a phone is always a member, never a genesis node: nobody dials it |
| `export` | optional | there unless the operator commissioned the phone without it; `flows` is `false` unless they asked for flow records; `resourceAttributes.guardian_kind` is `"phone"` (§5) |

`useExit` is `false` as on every manifest, the chain carries no capability, and `taints`,
`ipv4`, `bootstrap` and the three renewal fields are exactly a machine's. `lanDiscovery`
is not written: whether an anchor searches the network it is on is that host's call.

### What the phone reads

| | conflux | the phone |
|---|---|---|
| The document | copies what it needs into `conflux.json` at import, and keeps `manifest.b64` | **keeps the whole document** |
| `ipv4`, `export` | once, at import (§4, §5) | **from the stored document at every start** |
| `useExit`, `exit`, `listenPort` | passes its own exit flags; `listenPort` reaches anchor | ignores all three |
| `relay` | does not read it: the document goes to `anchorctl start`, which applies it | **not stated to guardian.** Applied where the phone starts its anchor from the document; a build that composes its anchor's configuration itself carries `relay: false` across, or the phone may carry others' circuits |
| `renewalUrl` | its origin becomes `apiBaseUrl`, which `--api` may override (§2) | **as written**: https, and the manifest's own host only |
| Renewal | §4 | §4, the same exchange: `POST` with `Authorization: Bearer <renewalSecret>` and `{"anchorId", "taints"}`, at two thirds of `issuedAt..notAfter` |
| After a renewal | rewrites `chain`, `notAfter`, `issuedAt`, and `bootstrap` when the answer carries a usable one (§1) | the same four, and **round-trips every other field** |

A phone sleeps, changes networks and is switched off for long stretches, and the exchange
of §4 holds through all of it. Renewal works after the credential has lapsed, from
whatever address the phone has that day, for a phone that has started on its manifest
before; one whose credential lapsed before it ever started is handed its manifest again,
which guardian re-signs for the same identity.

A `403` says "not now" and nothing more (§3). Some of its causes pass, a sub-realm
whose delegation lapsed and was renewed among them, so a refused phone keeps its manifest
and asks again at its ordinary pace; it does not discard the document, and it does not
ask faster. After any failure it waits at least a minute (§4).

---

## 10. A phone's manifest by a link

A manifest is tens of kilobytes holding an identity seed and two bearers, and a phone
has nowhere to take a file from but mail and file sync, which keep what passes through
them. So a manager may hand a phone its manifest by a link instead, which the console
shows as a QR code and the phone scans. **Optional on both sides:** the file is still
issued, and a phone build that cannot fetch a link loads the file.

### The link

```
https://<guardian host>/nodes/<nodeId>/manifest#<nodeId>.<token>
```

`POST /realms/:realmId/nodes/:id/manifest-links`, a manager's, issues one for a phone in
service and answers it once. The fragment is the **complete bearer**, as `renewalSecret`
is (§3): the node's id, a dot, and 32 bytes of CSPRNG output in base64url. A browser
never sends a fragment, so the address a server or a proxy logs is no credential; a
browser handed the whole link keeps the fragment in its own history, which is what the
ten minutes and the single use bound. Guardian keeps the token's SHA-256 and nothing
else of it.

It can be redeemed **once**, for **ten minutes**, and a newer link for the same node
ends it.

### The exchange

```http
POST /nodes/<nodeId>/manifest
Authorization: Bearer <nodeId>.<token>
```

```json
{ "manifest": "<base64: the document of §1>" }
```

No body, over https, to the host in the link and no other. The manifest answered is the
one `GET /realms/:id/nodes/:id/manifest` would answer at that moment, re-signed first if
its credential had lapsed.

A `POST` carrying a header, never a `GET` of the address: whatever fetches a link on the
way, a camera's preview or a mail scanner, sends neither, so it spends nothing and is
told nothing.

Refusals are the renewal route's (§3), under the same throttle (§4). A header that is
not `Bearer <id>.<token>`, or one naming another node than the path, is a `400`.
**Every refusal of a well-formed request is the same `403`**: a bearer nobody issued,
one already collected, one whose time is up, one a newer link ended, a node revoked
since, a manifest guardian can no longer hand out (a lapsed one in a realm whose own
delegation has lapsed, which the API's log says). What became of a link is the
manager's to read, in the console that showed it: pending, expired (its time up, a
newer link, or its node revoked), or collected, when and from which address. An auditor
reads the same of the link a control record names. A manager who sees it collected
before their phone has scanned it revokes the node.

Where the manifest cannot be built, a lapsed credential and a signer that is down, the
answer is a `5xx` and the link is not spent: the phone asks again inside its ten
minutes.

---

## A sample

[`samples/phone.manifest.b64`](samples/phone.manifest.b64) is a phone's manifest as
guardian writes one today, for a consumer's tests to load: the complete document, base64
as it is handed over, with every field of §1, §5 and §9 that guardian writes for a
phone (so no `listenPort`, and no `metricIntervalNanos`, which §5 writes only where
the interval is not anchor's own).

**It is a real document, and nobody's.** Its chain is signed beneath guardian's CI tree
(`ci/tree/`), a realm tree whose keys are committed because nothing real trusts them, to
just before that tree's own end in 2036, where a deployment signs ninety days. Its
identity seed was drawn for it, its node id is in no database, its renewal bearer and
collector secret open nothing, its `caCert` is a certificate whose key was never kept,
and its `renewalUrl` and export endpoint name `guardian.example.gov`, which is nobody's
host.

So a consumer can decode it, read every field, rewrite `chain`, `notAfter`, `issuedAt`
and `bootstrap` as a renewal does, and check that the rest round-trips. **It cannot
start an anchor under it with a released build:** every `anchord` anchor and conflux
publish, and any phone build pinned to the production or the dev genesis, refuses a
chain beneath another genesis. A build pinned to the CI tree (`ci/tree/genesis.pin`)
starts under it, and that is a test build.

Guardian's suite holds the file to what it writes (`conflux-node.sample.spec.ts`): the
same fields, the very bytes its builder produces for the sample's contents, and a chain
its pinned signer verifies. A change to a phone's manifest fails there until the sample
is made again, so the file follows the code and not the other way round.

---

## What conflux must never do

- **Fall back to unauthenticated** on an unrecognised `renewalAuth`. §3.
- **Overwrite an existing manifest.** That is re-enrolment by another name.
- **Re-read `ipv4` or `export` from the document after import.** §4, §5.
- **Change what a manifest with no `renewalAuth`, or `"anchor-id"`, sends.** Pinned by
  `internal/enrol/alpha_test.go`.

## What the phone must never do

- **Renew against any host but its manifest's own, or over anything but https.** §9.
- **Drop a field it does not know** when it rewrites the document after a renewal. That
  is what lets guardian add one. §1.
- **Fall back** to an unauthenticated renewal on an unrecognised `renewalAuth`, or to a
  new enrolment when a renewal is refused: a new identity is a new AnchorID and a new
  overlay address. §3, §4.
- **Keep, log or pass on a manifest link.** Until it is collected or its ten minutes
  are up it is the manifest. §10.

---

## Ship order

**The consumers first, always, and guardian last.** A change to this document ships in
three parts:

1. **conflux**, to its release channel, and from there to the machines being
   commissioned.
2. **KyberSpace**, through the app stores: a review on the way out, and then only as
   fast as people update. Old builds stay on phones for months, which is the strongest
   reason for §7's rule that guardian never issues a field a phone must understand.
3. **guardian**, once the builds that carry the change are the ones in the field.

A manifest carrying `renewalAuth: "node-secret"` is refused by a conflux that does not
implement it, and without `conflux enrol` there is no way to install one at all. So a
guardian release that issues these manifests is only usable once a conflux carrying
both has shipped and reached the machines being commissioned. A guardian that
commissions phones is likewise only useful once a KyberSpace that loads this document is
on them.

The reverse order is safe: a conflux that implements this and never meets a guardian
behaves exactly as it did before, which is what `alpha_test.go` exists to prove, and a
KyberSpace that implements it and is handed no manifest has nothing to do.

What guardian adds for a consumer to ignore, a label or a field the other consumer
reads, needs no order at all (§1). Nor does the manifest link of §10, which replaces
nothing: a guardian that offers it to a phone that cannot scan it has offered a file as
well.
