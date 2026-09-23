# The guardian ⇄ node contract

**Two repositories implement this document and neither owns it.** `guardian` issues
the artifacts described here; `conflux` consumes them. A change to any field below is
a change to both, released in the order at the bottom of this page, or it is a fleet
that cannot be provisioned or cannot be renewed.

It exists because the alternative was a shape agreed in two commit messages. The
`renewalAuth` value, the name of the secret beside it, the request and response bodies
and the `export` block are each written down once, here, and both sides are read
against this rather than against each other.

| | |
|---|---|
| guardian | `api/src/conflux-node/` issues; `api/src/conflux-node/conflux-node.machine.controller.ts` renews |
| conflux | `internal/enrol/auth.go`, `internal/cli/enrol.go`, `internal/config/export.go` |
| upstream | [`anchor/cmd/anchorctl/manifest.go`](https://github.com/veil-net/anchor) defines the envelope both sides sit inside |

---

## 1. The envelope

A guardian-issued node manifest is **anchor's anchor manifest**: base64 (standard or
unpadded) of a JSON object. Guardian does not invent the format — `anchord` writes most
of it — and the fields below are the ones guardian adds or constrains.

`conflux` compares two of them for equality and refuses on mismatch. Neither is
negotiated, and neither ever will be:

| Field | Value | On mismatch |
|---|---|---|
| `formatVersion` | `1` | `"the credential is format version N and this conflux understands 1; upgrade conflux"` |
| `kind` | `"anchor"` | refused by name — a `realm` manifest mints anchors and does not start one |

Everything else conflux does not recognise is **round-tripped untouched**. That is
structural rather than polite: `enrol.Manifest` holds the document as
`map[string]json.RawMessage`, and the only mutation is `SetChain`, which rewrites
`chain` and `notAfter` and nothing else. So guardian may add fields, and a renewal
will not delete them.

**Guardian must never require conflux to understand a new field.** A field conflux
ignores is fine; a field conflux must read to function is a coordinated release.

### Fields guardian is responsible for

| Field | Required | Notes |
|---|---|---|
| `identity` | yes | the **inline raw seed**, never a path. Decomposed to a file it fails as `identity: file is corrupt` |
| `chain` | yes | base64. conflux rewrites this in place on renewal |
| `notAfter`, `issuedAt` | yes | `2006-01-02T15:04:05.000Z`, or plain RFC3339 |
| `renewalUrl` | **yes, always** | see §2 |
| `renewalAuth` | yes | `"node-secret"`; see §3 |
| `renewalSecret` | yes | the bearer; see §3 |
| `bootstrap` | yes | the guardian realm's genesis nodes, as `host:port` |
| `telemetrySecret` | yes | hex, one value for the whole tree, forever; see §6 |
| `taints` | yes | may be empty; empty means the issuer did not decide, **not** "no compartment" |
| `ipv4` | no | see §4 |
| `export` | no | see §5 |

---

## 2. `renewalUrl` is mandatory, and the reason is not tidiness

```
https://<guardian host>/nodes/<nodeId>/credential
```

**A manifest without it points the node at a ghost route on its own host.**
`conflux/internal/enrol/client.go:34` defaults the renewal path to
`<apiBaseUrl>/ghosts/alpha/renew` when the document omits the field — which is correct
for the public realm and catastrophic here, because guardian serves no such route and
never will. The node would renew against a 404 until its credential lapsed.

Guardian asserts the field is present in a test. It is not a default and it is not
conditional.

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

Absolute, therefore, and guardian asserts that too — a relative URL has no origin to
read.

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
compares the secret in **constant time** against the sealed per-node value, and
requires the request body's `anchorId` to equal the row's stored AnchorID. Three
checks, one answer.

Every refusal is the same status with the same body. Which nodes exist, and why one
stopped being renewable, are not things a token holder learns from the answer.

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

{"anchorId": "anchor1qxy…"}
```

```json
{ "chain": "<base64>", "notAfter": "2026-11-13T04:12:00.000Z" }
```

`chain` arrives base64 and conflux decodes it once, because the file
`anchorctl renew -cred` reads wants raw bytes. `notAfter` is parsed as
`2006-01-02T15:04:05.000Z`, RFC3339Nano or RFC3339.

Three properties this exchange must have, each of which is a bug if lost:

- **It works after the credential has expired.** A machine switched off for a month
  renews on its next start and keeps its AnchorID and its overlay address. There is no
  window to miss.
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

Guardian picks the lowest free address in the range unless the commissioning request
names one, in which case containment in the realm's range and collision with an active
node are both checked before the row is written — a 400 for the first, a 409 for the
second, because they are different mistakes with different fixes.

---

### `taints`

The compartments the machine belongs in, inside its realm. A list of labels, possibly
empty, and **guardian now decides it** rather than always sending `[]`.

anchor's rule is containment, not overlap: two anchors exchange data only if one carries
every taint the other does. A realm is the outer fence — `MayExchangeData` is
same-realm-only — and taints are the finer one inside it.

**Empty is not "no restriction", and that is why this field matters.** An anchor with no
taints sits in the realm's shared compartment, and conflux will not put a machine there
silently: `up` mints a fresh label for any machine whose configuration has none, and
says so. For a laptop drawing its own identity from the public realm that is right. For
a fleet commissioned by a guardian it is a disaster — every machine mints a *different*
label, every machine comes up in a compartment of one, and nothing anywhere says why
they cannot reach each other.

So a guardian commissioning more than one machine into the same network sets this, and
conflux writes it into `conflux.json` at import. `conflux enrol --taint T` overrides it,
repeatably. An empty list still means "the issuer did not decide" and still ends with
conflux minting and explaining.

**Grammar.** Guardian refuses at commissioning what conflux would refuse at import:
non-empty, at most 64 bytes, no comma — which would split one label into two
compartments — no whitespace or control character, no duplicates, and at most 32 of
them, which is anchor's limit. Guardian is a shade stricter and confines a label to
printable ASCII, so that its 64 is the same 64 conflux counts in bytes.

Guardian seals this column, so it is absent from every response body, as the identity
seed and the renewal bearer are. Read across a fleet it is the deployment's compartment
map, which is the one question the overlay exists to make unanswerable from outside.

---

## 5. The `export` block

Optional, and when present it is `anchor.v1.ExportConfig` — **field for field and name
for name**, including `metricIntervalNanos` and the other nanosecond durations.

```json
"export": {
  "enabled": true,
  "endpoint": "guardian.example.gov:4317",
  "metrics": true,
  "headers": { "authorization": "Basic <base64 nodeId:collectorSecret>" },
  "resourceAttributes": { "realm": "field", "node": "gateway-2" }
}
```

The exactness is the point. conflux renders this straight into `anchord`'s own
`-config` file, `anchord` parses that as protojson, and **an unknown field there is an
error** — so any friendlier spelling either side invented would be a second schema able
to drift from the one `anchord` enforces, presenting as a daemon that refuses to start
over a field name nobody typed.

`headers` are credentials. Guardian issues a **collector secret per node**, distinct
from the renewal secret, so that a compromise of the edge-facing collector — which
every node in the fleet talks to — does not yield credentials that mint anchor chains.

**conflux copies this into `conflux.json` once, at import**, and never re-reads it.
From then on it is ordinary configuration, visible in `conflux config`. That is
deliberate and is argued in `conflux/internal/enrol/manifest.go`: a document making a
suggestion once at commissioning time is a different thing from one that keeps deciding
on every boot, which is why the exit flags are refused outright and this is not.

---

## 6. `telemetrySecret`: once, and never twice

One value for the **whole tree**, generated when the guardian realm is created and
never regenerated.

It is anchor's gate on in-band telemetry, and it is **start-time configuration with no
`renew`**. A second value does not rotate anything: it leaves every node commissioned
before it answering under a secret nothing proves, until each of them is restarted. The
only symptom is a fleet that silently reports nothing.

Guardian enforces single-generation with a uniqueness constraint in the database rather
than with a code path that remembers.

---

## 7. What guardian must never do

- **Omit `renewalUrl`.** §2.
- **Clamp a node credential to guardian's own delegation from us.** A node's `notAfter`
  is `min(the configured window, the sub-realm delegation)` and nothing else. Clamping
  to the upstream delegation would let a lapse in *our* relationship with the operator
  stop the operator renewing their own fleet, which is the opposite of what self-hosting
  is for. anchor cuts rather than revokes; see `anchor/internal/realm/policy.go`.
- **Serve an enrolment route.** Machines are commissioned; `conflux enrol` installs.
- **Require conflux to read a new field.** §1.
- **Return the identity seed, the renewal secret or the collector secret in any
  response body** other than the one manifest download.

## What conflux must never do

- **Fall back to unauthenticated** on an unrecognised `renewalAuth`. §3.
- **Derive `apiBaseUrl` from the manifest's own `renewalUrl`.** §2.
- **Overwrite an existing manifest.** That is re-enrolment by another name.
- **Re-read `ipv4` or `export` from the document after import.** §4, §5.
- **Change what a manifest with no `renewalAuth`, or `"anchor-id"`, sends.** Pinned by
  `internal/enrol/alpha_test.go`.

---

## Ship order

**conflux first, always.**

A manifest carrying `renewalAuth: "node-secret"` is refused by a conflux that does not
implement it, and without `conflux enrol` there is no way to install one at all. So a
guardian release that issues these manifests is only usable once a conflux carrying
both has shipped and reached the machines being commissioned.

The reverse order is safe: a conflux that implements this and never meets a guardian
behaves exactly as it did before, which is what `alpha_test.go` exists to prove.
