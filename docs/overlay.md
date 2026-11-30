# The overlay

Guardian runs the operator's own subtree of an [anchor](https://github.com/veil-net/anchor)
realm tree: a realm root it holds the private half of, the sub-realms it delegates
beneath that, and the nodes it admits to each. It mints their credentials, it
renews them, and — past the one artifact it is given at deploy time — it does all
of that without asking anybody.

This page is the model, the three tiers, and who renews what. The exchange between
guardian and a node is in [contracts/guardian-node.md](contracts/guardian-node.md),
which conflux, on a machine, and KyberSpace, on a phone, implement on the other side.

---

## Two words called "realm"

This deployment has two of them and they have nothing to do with each other.

| | |
|---|---|
| **Keycloak realm** | `guardian`, in the identity provider. Where operators sign in, where the four roles live. Never mentioned in this file again. |
| **overlay realm** | a root key and the credentials it signs. What separates one set of nodes from another. Everything below. |

Written out in full, both of them, everywhere in this documentation. "Realm" on its
own means neither, and the one place the distinction is easy to lose — an operator
reading about roles and then about sub-realms in the same session — is the one
place it costs the most.

---

## The three tiers

```
                        ┌──────────────────────────────────────┐
   whoever delegated    │   their realm                        │
   this guardian        │   ── the only edge that leaves here  │
                        └──────────────────┬───────────────────┘
                                           │  delegation, renewed by US,
                                           │  over HTTPS, and allowed to fail
                                           ▼
   ┌─────────────────────────────────────────────────────────────────────────┐
   │  GUARDIAN REALM            root key held here, private half sealed      │
   │                                                                          │
   │  genesis nodes             publicly reachable · the bootstrap list in    │
   │  ● ● ●                     every manifest · relay and collect for        │
   │                            everything beneath · carry no user data       │
   └───────┬─────────────────────────┬──────────────────────────┬────────────┘
           │ delegation              │ delegation               │ delegation
           │ (renewed HERE)          │                          │
           ▼                         ▼                          ▼
   ┌───────────────┐        ┌───────────────┐          ┌───────────────┐
   │ SUB-REALM     │        │ SUB-REALM     │          │ SUB-REALM     │
   │ "office"      │        │ "field"       │          │ "lab"         │
   │  ● ● ● ●      │        │  ● ● ●        │          │  ● ●          │
   │ member nodes  │        │ member nodes  │          │ member nodes  │
   └───────────────┘        └───────────────┘          └───────────────┘
      devices, and the gateways that connect their networks
```

### What may talk to what

anchor enforces all of this per frame: the three permissions in
[`internal/realm/policy.go`](https://github.com/veil-net/anchor/blob/main/internal/realm/policy.go),
and the powers an order or a block needs on top in `orders.go` and `block.go`:

| | Rule |
|---|---|
| **Connect** | same realm, or one is *anywhere above* the other on one line of descent, and never across a lapsed delegation |
| **Relay** — carry a circuit | same realm, or I am anywhere above it, and never across a lapsed delegation |
| **Data** — an end-to-end session | **same realm and nothing else** |
| **Telemetry** — read another member's status and metrics | same realm, as an order — **and** a credential whose whole chain carries `CAPABILITY_TELEMETRY`, which guardian issues to one holder per realm: its own admin node ([observability.md](observability.md)) |
| **Block** — make a member an outsider to every other | same realm — **and** a credential carrying `CAPABILITY_BLOCK`, which guardian gives its admin node in that realm for one operator's action ([Realm control](#realm-control)) |
| **Taint**, **Subnets** — move a member's compartments, or change what it serves | same realm, as an order — **and** a credential carrying `CAPABILITY_TAINT` or `CAPABILITY_SUBNETS`, held the same way |

Three consequences run through the whole design:

- **A genesis node carries a sub-realm's traffic without being able to read it or
  send any.** Relaying runs the length of a line of descent; data does not move one
  link. That is the privacy property the tier exists for, and it is enforced rather
  than promised.
- **Every sub-realm is flat.** A device and the gateway that connects its network
  must be in the *same* sub-realm, because a gateway that cannot exchange data with
  the devices it routes for is not a gateway. **That, and not guardian policy, is
  what decides how an operator carves sub-realms up** — so decide it before
  commissioning, because moving a node between realms is a re-commissioning
  rather than an edit.
- **Two sub-realms may reuse one address range.** An address is only ever resolved
  among anchors that may exchange data, so the same `10.20.0.5` in two sub-realms is
  two addresses that never meet.

### Who renews what

```
  them   ──renews──▶  this guardian's delegation          the ONLY inbound edge
                      POST <renewalUrl>  ·  Bearer <guardianId>.<secret>

  this   ──renews──▶  its own genesis node credentials
  one    ──renews──▶  every sub-realm delegation
         ──renews──▶  every sub-realm node credential
```

**An operator's nodes never call anybody but this guardian.** Their `renewalUrl`
names it, and it signs fresh chains from a realm root it holds.

**A lapsed delegation from above does not stop any of that.** It cuts the tree at
that edge and revokes nothing: every anchor beneath keeps its credential, its
address and its realm; `Chain.CutDepth` records where the still-live subtree begins;
and `MayExchangeData` consults nothing above, so two anchors in one realm exchange
data "however badly the tree above them is broken". What a lapse costs is their
bootstrap, their relays and their anchors as peers — which is exactly why this
guardian's own genesis nodes are the bootstrap list in every manifest it writes.

That is why a node credential is clamped to its **sub-realm's** delegation and never
to this guardian's delegation from above. The argument is at the clamp site, in
`api/src/conflux-node/conflux-node.credential.ts`.

**And clamped only while this guardian can re-sign that sub-realm.** A credential
that buys no level of delegation (`pathLen` 0, after a downgrade) leaves the
sub-realms this guardian already has with nothing that renews them. Clamped, every
node in one would stop with its delegation, and renewal could only sign a window
that had closed: an outage where anchor has a cut. So their nodes get the ordinary
window, as a genesis node does. At the sub-realm's date it is cut from the
guardian realm, and its nodes go on exchanging data with each other; the Realms
page says so. A credential that buys a level again re-signs them, and the clamp
returns at each node's next renewal.

---

## The credential this guardian is given

One base64 artifact: **anchor's realm manifest**, plus what traveller adds when it
issues one. The deployer puts it at `secrets/guardian_credential` and setup.sh
validates it there, refusing to go on without one; the API reads it at boot, seals
the root seed into Postgres, and never returns it.

| field | what it is |
|---|---|
| `formatVersion` | `1`. Compared for **equality**, refused on mismatch — a field change is a coordinated release, not a shape to sniff at |
| `kind` | `realm`. Also equality. An `anchor` manifest starts one node; a `realm` manifest mints them, and both are base64 of JSON holding a private key |
| `pub`, `key` | both halves of this realm's root. `key` is sealed the moment it is read |
| `genesis` | the root every anchor in the tree pins, and what every chain is verified against |
| `parent` | the realm this one was delegated from |
| `chain`, `notAfter` | the delegation, and when it lapses |
| `severedAt` | when the link **above** this realm lapses, if sooner. **Renewing does not move it** and nothing here acts on it |
| `bootstrap` | the issuer's bootstrap addresses, listed in every manifest **after** this guardian's own genesis nodes and refreshed by every renewal |
| `renewalUrl`, `renewalToken` | the one outbound call off the overlay. **Both or neither**: a credential handed over for a deployment with no egress carries neither, and renewal is then offline. https only |
| `realmId` | optional; checked against the verified chain, which names the realm when it is absent |
| `guardianId`, `guardianName`, `tier` | traveller's, optional; `tier` is display only — see below |
| `issuedAt` | when it was issued. A later one for the same realm is a fresh credential, and adopted |
| `release` | the issuer's record of the anchor release its tree runs. Not read: this guardian's `anchord` comes out of the conflux release its deployment runs (`latest` unless `setup.sh` was told otherwise), proven at boot to be pinned to `genesis` ([deployment.md](deployment.md#conflux-and-the-anchor-pair)), and the pinned `anchord` itself refuses a tree that is not its genesis |

**Online, offline, expired.** With a renewal pair, guardian renews its delegation in
the background as it nears `notAfter`; a failure is recorded and stops nothing. A
credential traveller issues for an unsubscribed guardian is a `tier0` one, signed with a
window that closed as it was issued: it ingests, the stack runs its own tree, and every
renewal is refused with a `403` until the guardian is subscribed, which the next renewal
then picks up. Before a paid period rolls over, a renewal answers the same `notAfter`
again, and guardian asks once more just after it.
Without one it never calls out, and the status route says renewal is **offline**,
which is a state rather than an error. Past `notAfter`, or once `severedAt` passes,
the realm is **cut** from the genesis tree: it keeps commissioning, issuing,
renewing and revoking everything beneath it, and two anchors in one sub-realm keep
exchanging data. An expired credential is still ingested, with a warning.

**What a renewal installs.** Traveller answers with the fresh `chain` and, beside it,
the `link` it re-signed. Guardian adopts the chain and ignores the link, because the
chain already carries it: anchor takes a fresher link from any peer's renewed
credential, so the moment the chain is adopted the guardian realm's admin node is
signed again under it, and the fresh link spreads to the overlay from there. Every
other admin node, sub-realm delegation and commissioned node picks the chain up
at its own renewal.

**A fresh credential for the same realm** — renewed, or re-issued for an offline
deployment — replaces the file and is adopted at the API's next start
(`docker compose restart api`): its chain, renewal pair and bootstrap replace
the old ones, and every sub-realm delegation is re-signed from the fresh
chain. The root seed, the telemetry secret, every sub-realm and every node stay as
they are, so nothing is re-commissioned. One is adopted only when it was issued
later than the one held, and a credential for **another realm** is refused, leaving
the realm already held running; the console says so, and why (`credentialRefused`).

### `pathLen` is signed, and `tier` is not

A tier implies a delegation budget: `tier0` and `tier1` buy 0, `tier2` buys 1, `tier3`
buys 2. **Guardian does not enforce the tier.** It reads the budget back out of a chain
it verified, as anchor counts it — the last delegation's `pathLen`, never more than a
link above it left — because a number in a JSON document is not the number anchor
checks, and a disagreement is logged naming both.

**A `pathLen` of 0 means sub-realms are not available at all**, and that is the
common case rather than an edge one. Guardian says so at `setup.sh`, at ingestion,
and on the status route — before an operator designs a tree they cannot build. On
such a tier every node lives in the guardian realm itself, which means every node
can exchange data with every other; separating them is what a level of delegation
buys.

### Verifying a chain, which cannot be done directly

`CheckChain` binds a chain to the AnchorID it admits, so **a delegation chain has no
subject and verifies nothing**. It still parses, and it still reports a `pathLen` —
which is the trap. Reading that number would be enforcing a budget the document's
author chose.

So guardian mints one throwaway anchor credential under the realm and inspects
*that* against the pinned genesis. It ends in an anchor credential, so the daemon
runs the same `CheckChain` an inbound handshake runs: every signature, every
issuer-to-subject link, every path-length budget, from the genesis down. One
signature per chain, at ingestion and re-adoption, at every renewal of this
guardian's delegation, and at every sub-realm delegation signed here.

---

## Nodes

### Commissioned, never enrolled

**Guardian serves no enrolment endpoint.** A node is commissioned in advance by a
person holding a role in Keycloak; its identity is drawn here, its credential signed
here, and its operator is handed one file.

That is the opposite of the public alpha realm conflux also runs against, where
anyone may POST and receive an identity nobody records. Both are coherent products
and neither is a configuration of the other: anonymous self-service enrolment has
nobody to hold accountable and nothing to revoke.

**Every node has an owner**, the account that answers for it: whoever commissioned
it, until a manager hands it to another enabled person
(`PATCH /realms/:realmId/nodes/:id {owner}`, an account's Keycloak id, a UUID). The
hand-off is a control event, from and to; the list takes `?owner=`, and the
`machine-inventory` evidence names the owner. Owning a node grants nothing: what anyone may do to it is
their role's. A revoked node keeps the owner it had when it was withdrawn.

### What a node does follows from where it sits

| | guardian realm | sub-realm |
|---|---|---|
| role | `genesis` | `member` |
| `publicAddr` | **required** | **refused** |
| in every manifest's bootstrap | yes | no |
| relays for | everything beneath | its own realm |
| can exchange data with | other genesis nodes only | its own realm only |
| carries user data | no — nothing else is in its realm | yes |

Derived rather than accepted, so the combinations that do not exist cannot be asked
for. A "genesis node" in a sub-realm would be a bootstrap address nothing beneath it
could use; a "member node" in the guardian realm would be a node in the tier that
carries everyone's traffic and can read none of it. Both would mint cleanly and fail
as something else.

### What a node is, is said

Where a node sits says nothing of what device it is, so commissioning states it:
a **machine**, running conflux, unless it is a **phone**, running KyberSpace
(`kind`). It is no second role and moves no power: a phone's credential is a
machine's, with no capability, the same compartments and the same window. What it
changes follows from it and is never asked for beside it:

| | a machine | a phone |
|---|---|---|
| where | either tier | a sub-realm only: nobody dials a phone, so it is never a genesis node |
| relays for others | as its anchor decides from its reachability | never: its manifest says `relay: false` |
| export block | always, where a collector is configured | unless commissioned without it |
| flow records | on unless turned off | off unless asked for: its observer cannot yet run beside its tunnel |
| asleep, or off | not reporting: one to go and look at | away |
| credential lapsed while off | expired, and counted | lapsed: it renews at its next start, and is not counted against the fleet |

A phone that is away is not a node that is failing. It sleeps, changes networks and
is switched off for days, and its renewal works through all of it; what does need
attention on a phone is what needs it on a machine, a block or a refused renewal.

### The manifest

Base64 of JSON, handed over at commissioning. It carries the identity seed inline, the
credential chain, the bootstrap list, the renewal URL and the
per-node renewal bearer — so **anyone holding it is that anchor, and can keep it
current.** Treat it the way you would treat an SSH host key.

A phone has nowhere to take a file from but mail and file sync, so its manifest can
be handed over by a link instead: a manager asks for one, the console shows it as a QR
code, and the phone that scans it is answered with the manifest once, within ten
minutes. Until it is collected or its time is up the link is the manifest, and it is
kept as one: only its hash is stored, who issued it is in the control record, and the
dialog that showed it says when and from where it was collected.

Full field list, what a phone's carries, the link's exchange, and the refusals on every
side: [contracts/guardian-node.md](contracts/guardian-node.md).

### Renewal, and revocation

A node comes back to `POST /nodes/<id>/credential` with
`Authorization: Bearer <nodeId>.<secret>` and `{"anchorId": "anchor…", "taints": […]}`. No session,
no person, and **it works after the credential has expired** — a node left off for
a month renews on its next start and keeps its AnchorID and its overlay
address. There is no window to miss, and that is required rather than convenient:
the alternative is re-enrolment, which is a new identity, a new address, and every
peer orphaned with nothing said.

**Revocation is this guardian refusing to renew.** Nothing is pushed and there is no
list to distribute, so revocation takes effect when the current credential expires, and the only
dial on it — `GUARDIAN_NODE_CREDENTIAL_DAYS`, 90 by default and at most 90, a bound
that is guardian's own: anchor signs any lifetime.

anchor does have something faster: a block makes a member an outsider to every other
member of its realm within minutes rather than within a window. See
[Realm control](#realm-control) for how guardian holds that power.

### Realm control

anchor gives the members of a realm four powers over each other, each a capability a
credential must carry: `telemetry` reads a member's own report; `block` makes a
member an outsider to every other, and lifts that again; `taint` moves a member to
other compartments while it runs; `subnets` changes which networks it forwards for the
realm. An order is same-realm only, so whoever holds one acts on one realm and no
other.

**Every realm has an admin node** — guardian's own anchor in that realm, made with the
realm and run in the api container ([observability.md](observability.md)) — and it is
the only holder of any of them:

- **Telemetry is standing.** Its week-long credential, renewed daily, carries it and
  nothing else.
- **The others are held for one action.** `AdminNodeService.withPower` mints a
  credential carrying the one power an action needs, ten minutes long and in the
  node's own compartment, installs it, acts, and puts the standing credential back
  whether the action worked or not. anchor reads the power from the credential
  installed at the moment it signs, and members check a block or a taint record as of
  when it was signed, so what was done stands after the power is gone.
- **Nodes are issued no power at all.** Revocation is by expiry and lifetimes are not
  bounded, so a node credential carrying a power that acts on other members would let
  whoever stole the node act on every node in its realm for as long as it was
  signed. A power held by the admin node lapses ten minutes after the action at the
  latest.

**Sub-realms are delegated every power**, so their admin nodes can be given them; what
a delegation leaves out is withheld from the whole subtree, and a delegation stored
with less is re-signed once at boot. The guardian realm grants what its own delegation
from above does: traveller delegates every power, and a credential handed over for an
offline deployment carries what its minter chose — Settings says which.

**In the console**, each is an action on a node, taken by the person whose tier
reaches it and recorded whatever it came to:

| Action | Where | Who | What happens |
|---|---|---|---|
| **Block** | the node's sheet, or *Also block it now* when revoking | guardian-admin | A reason, and an end or none. The realm's admin node publishes the block; every member shuts the node out, running or not. anchor takes a block only from a member that has met the node, so the admin node connects first: it meets every running member as it reads them, and a node that is off and that it has not met since it last started is refused, in anchor's words, until it is seen |
| **Unblock** | the node's sheet, or the realm's Blocks card | guardian-admin | Lifted on each member as the unblock reaches it, whoever issued the block |
| **Compartments** | the node's sheet | guardian-admin | The whole set of taints to move it to; empty is the realm's default compartment. A Taints order: the node writes the grant down, moves to it and publishes it as a taint record, and every member holds it there from then on, across restarts — the newest record decides. Its credential and every renewal keep the set it was commissioned with, the only one anchor renews it with; a node rebuilt from its manifest claims that set at first, is held to the record by every member that has it, and moves itself back as soon as the record reaches it. The sheet says where it is — the move of the newest generation, whichever of two moves at once was written down last — and the record says how many compartments, never which |
| **Networks** | the node's sheet | guardian-manager | Asked of the node when opened; then the whole list to serve — interface names, private networks the node is on, or `*` — each bindable to compartments as `lan0@finance`. A Subnets order: the node keeps the list across restarts, in place of what it was started with, and forwards for every member whose compartments are comparable with its own — one set containing the other — and a bound entry only for those comparable with its binding too. One entry it cannot resolve refuses the list, in anchor's words. `conflux up --subnet` on the node replaces it |
| **Blocks in force** | the realm page | any role | What the realm's admin node holds: which node, why, since when, until when |
| **Control activity** | the realm page | guardian-auditor | Every action, refusals included: who, to which node, from where, and anchor's own words when it did not go through |
| **Where every node sits** | the realm's access grid | guardian-admin | Every active node's compartments in one read (`GET /realms/:realmId/compartments`): commissioned, and where an admin last moved it. From guardian's record, so no node is asked |

**`GUARDIAN_CONSOLE_CONTROL=off`** keeps every admin node on its standing credential:
none is ever given a power that acts on members, and an operator does the same things
from conflux, with a short-lived control credential this guardian issues.

#### From the CLI, with console control off

The console still shows what is in force — blocks, where a node was commissioned,
telemetry — and acts on nothing: its Block, Compartments and Networks are gone, and a
node's sheet says where to act from instead. Each realm's page has **Control from the
CLI**, where a manager or an admin issues a control credential:

- **A conflux manifest for an anchor guardian mints**, as it mints every node's —
  conflux installs a whole manifest, identity and all, and nothing else. It is answered
  once and kept nowhere: guardian stores neither the seed nor the credential.
- **In that realm.** Orders and blocks reach their own realm and no other, so the
  credential is the realm's own, issued from its root, clamped to its delegation.
- **With the powers asked for, by role.** Block and Compartments are `guardian-admin`'s
  to hand out, Networks `guardian-manager`'s, as in the console. A power the delegation
  withholds is refused.
- **For an hour, or up to a day, and fixed-term.** The manifest names nowhere to renew:
  conflux runs it to its expiry and renews nothing. Whatever it did — a block, a move, a
  list served — stands after it lapses: members check what was signed as of when it was
  signed.
- **In a compartment of its own** (`guardian-cli-<32 hex>`), so the operator's anchor
  exchanges data with nothing; orders pass regardless. **Relay off** (`"relay": false`),
  so it carries nothing for other members.
- **On record.** Each issue, and each refusal, is a `credential-issued` in Control
  activity: who, which anchor, which powers, until when. Never the manifest.

With console control on, the route refuses: powers reach admin nodes only, for one action.

On a machine of the operator's own — one that holds no conflux credential: conflux keeps
one per machine and `enrol` refuses a second. Never uninstall one of the realm's own
nodes to make room; that discards its identity. With the file the dialog hands over:

```console
$ sudo conflux enrol --manifest <realm>-control.b64 && rm <realm>-control.b64
$ sudo conflux up --no-ipv4           # --lan-discovery no, if this network should not be searched

# A block needs the realm to have seen the node: connect first.
$ sudo conflux connect -to <AnchorID of the node>
$ sudo conflux block -target <AnchorID> -reason 'reported lost'
$ sudo conflux unblock -target <AnchorID>
$ sudo conflux taints -peer <AnchorID> -set finance      # Compartments
$ sudo conflux subnets -peer <AnchorID> -set lan0         # Networks; -clear serves nothing

# Done: remove the anchor. It lapses at the time the dialog showed regardless.
$ sudo conflux uninstall --yes
```

The orders are anchorctl's: conflux passes every word it does not own to the anchorctl
it embeds, over its own daemon's socket, so they need root as conflux does.
A move or a list set from the CLI is the node's and the realm's: guardian's record of
where a node sits shows only what was done from the console.

---

## The operator flow, end to end

```console
# 1-2. Deploy: the realm credential into secrets/, the settings into
#      .env.example (GUARDIAN_PROFILE=uk-mod, GUARDIAN_HOST=guardian.example.gov),
#      then setup, which checks both and brings the stack up.
$ mkdir -m 700 secrets && cp ~/guardian_credential secrets/
$ $EDITOR .env.example
$ ./setup.sh

# 3. Commission the genesis tier, in the guardian realm. Publicly reachable,
#    because every node below is told to bootstrap from them.
POST /realms/<guardian realm>/nodes
     { "name": "genesis-1", "publicAddr": "guardian.example.gov:4700" }

# 4. Create a sub-realm. Needs pathLen >= 1.
POST /realms  { "name": "office", "cidr": "10.20.0.0/24" }

# 5. Commission nodes into it. `taints` puts them in one compartment --
#    without it every node is in the realm's default one, with every other
#    node commissioned without taints there.
POST /realms/<office>/nodes
     { "name": "gateway-1", "taints": ["office"] }

#    `address` is there too, for a node already written into a firewall.
#    Omit it and the realm's range allocates the lowest free one.
POST /realms/<office>/nodes
     { "name": "gateway-2", "taints": ["office"], "address": "10.20.0.50" }
```

Then, on each node, with the conflux build this guardian serves for its
platform (`GET /conflux` lists them; it is the release the API itself runs):

```console
$ sudo install -m 0755 conflux /usr/local/bin/conflux
$ sudo conflux enrol --manifest gateway-1.b64
$ sudo conflux up --observe --subnet 192.168.20.0/24
```

`--observe` because the node exports flow records, the default, and only conflux's
observer records them ([observability.md](observability.md#flows)); a node
commissioned with `"flows": false` comes up without it.

It comes up, renews itself against this guardian on a timer, exports telemetry, and
returns to the same overlay address after a reboot — because the address is derived
from an identity that does not change.

### What each kind of node runs

| Purpose | conflux |
|---|---|
| A device on the overlay | `sudo conflux up` — TUN, the kernel owns the address, needs `CAP_NET_ADMIN` |
| **Connect a network** | `sudo conflux up --subnet 10.0.0.0/24`, repeatable. Private ranges only |
| Internet egress | `--serve-exit` / `--use-exit` — independent, off unless asked, and **never inherited from the manifest** |
| A service, no privileges | `sudo conflux proxy 8080=127.0.0.1:3000` — userspace, with no interface; it takes `--subnet` and the exit flags too, and forwards them from its own process |
| A genesis node | `sudo conflux up`, on a host with the `publicAddr` it was commissioned with |
| Over a cable | `--uplink /dev/ttyUSB0:115200`, on either verb |

**A subnet gateway and every device that reaches that network must be in the same
sub-realm.** `MayExchangeData` allows nothing else.

---

## Ports

| | Port | Reached by | Network |
|---|---|---|---|
| caddy | **443**, the only one published | operators' browsers, every node to renew, every node that exports, whoever checks a certificate issued here | host, `guardian-edge` |
| App (BFF) | — | through caddy: everything not below | `guardian-edge` |
| Keycloak | — | through caddy, at `/auth` | `guardian-edge`, `guardian-internal` |
| API | — | through caddy: `POST /nodes/<id>/credential`, and the four reads under `/ca/<slug>/` ([certificates.md](certificates.md#the-distribution-point)). Operator routes through the app | `guardian-edge`, `guardian-internal` |
| OTLP/gRPC collector | — | through caddy, on the OTLP paths | `guardian-edge`, `guardian-internal` |
| Postgres, Prometheus | — | nothing outside the stack | `guardian-internal` |
| Admin nodes, in the api container | UDP **out**, an ephemeral port | dial this guardian's own genesis nodes; dialled by nobody | `guardian-edge` |

**Genesis-node UDP listeners are not this deployment's.** They are on the operator's
own machines, wherever those are; guardian records a `publicAddr` for each and hands
it out as the bootstrap list. It does not carry that traffic and opens no port for
it. Its admin nodes reach the overlay through those same genesis nodes, outbound.

---

## Related

- [contracts/guardian-node.md](contracts/guardian-node.md) — the exchange, in full
- [observability.md](observability.md) — where telemetry goes, and what it is not
- [deployment.md](deployment.md) — the host contract, and upgrading
- [compliance.md](compliance.md) — what publishing the API costs
