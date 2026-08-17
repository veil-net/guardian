# VeilNet

Guardian runs the VeilNet control plane locally: a NATS leaf node, a STUN/TURN
server, the realms a deployment is divided into, and the credentials its own
conflux clients connect with. With these in place a deployment forms its own
network without reaching anybody else's infrastructure — and, when it is
entitled to, bridges into VeilNet at large.

```
conflux ──▶ this guardian's leaf node ──▶ transmat (in the API)
conflux ──▶ the traveller ─────────────▶ transmat (in the API)
                     ▲
     leaf node ──────┘  outbound only, TLS, authenticated by a token
```

Both paths land in the **same NATS account**, so they are one fabric and one
credential works on either. Nothing inbound is needed for the bridge: the node
dials out.

| | |
|---|---|
| `nats` | the leaf node. Config mode, no operator, no resolver, nothing on disk |
| `coturn` | STUN and TURN, so no session needs a third party to form |
| `realm` | the virtual networks, and the address ranges they own |
| `conflux` | the addresses handed out of those ranges |
| `conflux-node` | the machines holding an address, and the credentials they enrol with |
| `transmat` | the auth callout that admits them, on both paths |
| `turn` | ephemeral ICE credentials |
| `node` | what this deployment is enrolled as |

Each is its own module, and the dependencies run one way: conflux needs realm, a
node needs both, transmat needs nodes, and nothing needs transmat. The two containers live in the
`veilnet` compose profile — a Guardian that does not join never starts them.

## Access control

Three roles, and the line between the first two is additive against
destructive.

| | `admin` | `user` | `auditor` |
|---|---|---|---|
| create / archive a realm | ✓ | | |
| read everything | ✓ | ✓ | ✓ |
| create a conflux (take an address) | ✓ | ✓ | |
| enrol a node against one | ✓ | ✓ | |
| revoke a node | ✓ | | |
| revoke a conflux, and every node on it | ✓ | | |
| mint an ICE credential | ✓ | ✓ | |

Carving up the address space is a decision about the shape of the network; a
`user` brings clients up inside a realm that already exists. `auditor` reads and
nothing else, which is safe everywhere here because no record holds a secret —
tokens are hashed and seeds are never stored.

## The guardian bundle

The deployment's own enrolment. The traveller mints it when this node is
enrolled, and it is the only thing that carries the node's identity.

```
formatVersion: 2
guardian  { id, name, accountPublicKey, tier }
node      { credentialId, name, token, creds }
server    { leafUrl, credsPath, ca, caPath, config }
conflux   { entryAccountPublicKey, serviceCreds, responseSigningSeed,
            xkeySeed, localPassword, clientEntryCreds }
clientSigningKey { publicKey, seed }
issuedAt
```

Ingest it at deploy time:

```bash
./setup.sh --profile us-dod --mode standalone --bundle ./guardian-bundle.b64
```

Either form is accepted — the base64 artifact the traveller returns, or its
decoded JSON. `setup.sh` validates it, writes the rendered `nats-server.conf`,
the leaf credential **and the CA** into the `guardian_natsconf` volume, stores
the whole bundle as a docker secret for the API, and turns on the `veilnet`
profile.

**There is no upload route, and that is deliberate.** The material in a bundle
is what a leaf node authenticates with; a deployment step that writes it once is
a smaller surface than an endpoint that accepts it for the lifetime of the
deployment. Re-enrolling is `setup.sh --bundle` again.

**There is no second copy.** The traveller mints a fresh secret into a fresh
credential every time one is issued, so losing this file costs a re-enrolment —
a new credential id, a new token, and a revocation of the old one.

### Format 2, and why it is a break

Version 2 added `server.ca` and `server.caPath`. The traveller's leaf listener
is now TLS, served with a certificate signed by a CA private to that deployment
— in no root store, so every verifier has to be handed it.

A version 1 reader ignores those fields, writes no CA file, and renders a node
that cannot verify the endpoint it dials. It would enrol successfully and never
attach, which presents as a connection failure rather than as a missing file. So
this Guardian refuses a v1 bundle outright, and refusing is the better failure.

Reissuing the traveller's leaf certificate reaches no node: what a node trusts
is the CA. Replacing the CA re-enrols the fleet.

### `tier`

The bundle records the tier it was **rendered** at, which is not the same as
what the guardian is entitled to now.

| | `free` | `relay` |
|---|---|---|
| `leafnodes` block in the rendered config | absent | present |
| this node bridges into VeilNet | no | yes |
| conflux clients on this node | yes | yes |
| conflux clients direct to the traveller | no | yes |
| nodes of this guardian mesh with each other | no | yes |

A `free` bundle carries no `leafnodes` block at all, so a node enrolled on
`free` has no bridge however the account is later re-signed. After an upgrade,
**enrol the node again**; `GET /node` reports the tier the running node was
configured at.

## Realms

A realm is a virtual network: a name and an address range. Every conflux belongs
to exactly one and consumes one address out of it.

| | | role |
|---|---|---|
| `POST /realms` | create — name, description, cidr | `admin` |
| `GET /realms` | list, archived included | `auditor` |
| `GET /realms/:id` | | `auditor` |
| `PATCH /realms/:id` | name and description only | `admin` |
| `DELETE /realms/:id` | archive | `admin` |

**Address arithmetic is Postgres's.** The range is a `cidr` column, so
containment, the broadcast address and the next free host are the database's
work — for IPv4 and IPv6 alike, without this API reimplementing any of it.

Three rules the database holds rather than the API remembering to check:

- **A range must be a network.** `10.42.0.0/16`, not `10.42.0.1/16`. Postgres
  refuses the second outright; a range that silently normalised would mean the
  realm covered something other than what was asked for.
- **Ranges may not overlap** — an exclusion constraint over active realms. Two
  virtual networks sharing addresses would make an address ambiguous, and every
  question asked of it afterwards would have two answers.
- **A range must hold at least two hosts.** `/30` for IPv4, `/126` for IPv6. A
  network with room for one client is not a network, and finding that out when
  the second conflux fails to get an address is a much worse way to learn it.

**The range is not editable.** Every address already allocated came out of it,
so narrowing one would strand confluxes outside their own realm, and widening
one is indistinguishable from making a second realm.

**Archived, never deleted.** Its confluxes reference it and their rows are the
record of who was admitted to what. Archiving is refused while any conflux in it
is still active, and it frees both the name and the range for reuse — an
archived realm is a record, not a reservation.

### Subjects

A realm is one subject, named by its id, and every **node** in it also has one.

```
realm.<realmId>                  the realm — broadcast
realm.<realmId>.node.<nodeId>    one machine — unicast
_INBOX.<nodeId>.>                that machine's private replies
```

**Nothing is addressed by IP, and nothing is shared between a conflux's nodes.**
An address is what a realm allocates and what the overlay routes on; it is not a
NATS subject. A client wanting the machines behind an address resolves it to
their node subjects over the realm subject — which keeps addressing a matter for
the protocol carried on top rather than for the broker underneath.

**The unicast subject sits under the realm rather than beside it.** A flat
`node.<id>` would need `pub` on `node.*` for a client to reach a peer, and that
wildcard reaches every node in the deployment — other realms' included. Nesting
it means the same wildcard is bounded by the realm, so the subject tree *is* the
isolation rather than something checked on top of it.

Each node is admitted with exactly:

| | |
|---|---|
| `pub.allow` | `realm.<realmId>`, `realm.<realmId>.node.*` |
| `sub.allow` | `realm.<realmId>`, `realm.<realmId>.node.<nodeId>`, `_INBOX.<nodeId>.>` |
| `resp` | `max: 1`, two-minute ttl |

Read the two lists together — the asymmetry is the design. Publish covers *any*
node in the realm, because sending a peer a message is the point. Subscribe
covers only this node's own subject, so a machine receives its own traffic and
the realm's, and nobody else's — including its siblings at the same address.

### Request/reply, and why the inbox prefix is mandatory

A NATS request subscribes to a reply inbox before it publishes, and the default
is the shared `_INBOX.>`. That subject is **not** on any node's subscribe
list, so a client left on the default has every request time out waiting for a
reply it was never permitted to receive.

The credentials therefore carry `nats.subjects.inboxPrefix`, and the client must
set it — `inboxPrefix` in nats.js, `nats.CustomInboxPrefix()` in Go. Scoping the
inbox is also what stops one node reading another's replies.

The replying side needs no publish permission for inboxes, and must not have
one.
`resp` is the mechanism instead — the server remembers the reply subject of each
request a user received and permits exactly that one response, once, within the
ttl.

### The two paths are not equally enforced yet

**On the local node this is enforced today.** The user JWT is signed with the
entry account's key, which is not scoped, so the permissions above are written
into it and the server applies them. `scripts/e2e-veilnet-test.sh` asserts all
of it against a live nats-server: cross-realm publish refused, cross-realm
subscribe refused, a peer's subject not subscribable, another's inbox not
subscribable, **a sibling at the same address not subscribable**, and
request/reply working through `resp`.

**At the traveller it is not, until the traveller's template changes.** There
the user JWT is signed by a **scoped** signing key, and a scoped key's template
overrides whatever permissions a user JWT asks for — the traveller's own testing
against nats-server 2.14 found such a user refused outright rather than clamped.
Its current template grants `pub`/`sub` `>`, so a node reaching the traveller
directly is unrestricted.

Guardian already emits what closes that gap: every traveller-path user carries
tags naming its realm and itself.

```
tags: [ "realm:<realmId>", "node:<nodeId>" ]
```

Tags are not permissions, so a scoped user may hold them, and a scoped signing
key's template can substitute them. The traveller-side change is to register
`clientSigningKey` with a template of:

```
--allow-pub  "realm.{{tag(realm)}}"
--allow-pub  "realm.{{tag(realm)}}.node.*"
--allow-sub  "realm.{{tag(realm)}}"
--allow-sub  "realm.{{tag(realm)}}.node.{{tag(node)}}"
--allow-sub  "_INBOX.{{tag(node)}}.>"
--allow-pub-response
```

which expands, per connection, to exactly what the local path enforces
directly. Nothing in Guardian changes when that happens — the tags are already
there, and a tag nothing substitutes is inert.

> `{{tag(key)}}` resolving from the **user's** tags is worth stating, because
> the NATS documentation's prose says it reads the signing key's tags while its
> own example — `nsc add user pam --tag team:support` producing
> `sales.support.pam.>` — shows otherwise. The example is what the server does.
> See [signing keys](https://docs.nats.io/using-nats/nats-tools/nsc/signing_keys).

## Confluxes and their nodes

The same split the traveller makes one level up, applied here:

```
guardian   is an account   run by many guardian nodes   (the traveller's model)
conflux    is an address   run by many conflux nodes    (this one)
```

A **conflux** is an address in a realm. A **conflux node** is one machine
holding that address. The upper record is the identity; the lower ones are the
machines, each with its own credential and each revocable without touching the
others.

| | | role |
|---|---|---|
| `POST /realms/:realmId/confluxes` | take an address and name it | `user` |
| `GET /realms/:realmId/confluxes` | list, revoked included | `auditor` |
| `GET /realms/:realmId/confluxes/:id` | with a count of the machines on it | `auditor` |
| `DELETE /realms/:realmId/confluxes/:id` | revoke it **and every node on it** | `admin` |
| `POST …/confluxes/:id/nodes` | enrol a machine — returns its credentials, once | `user` |
| `GET …/confluxes/:id/nodes` | list, revoked included | `auditor` |
| `GET …/confluxes/:id/nodes/:nodeId` | | `auditor` |
| `DELETE …/confluxes/:id/nodes/:nodeId` | revoke one machine | `admin` |

The nesting is not decoration: a conflux has no meaning outside a realm and a
node has none outside a conflux, so reaching either through the wrong parent
reports 404 rather than handing it over.

**A conflux holds no credential at all.** It owns a name and an address.
Everything a machine presents belongs to the node: a token whose secret half is
stored only as a SHA-256, and its own NATS user, of which only the public half
is kept. Nothing durable reaches NATS — what a node connects with is a user JWT
`transmat` signs per connection, after resolving the token.

Why the split earns its place, in the same three terms the traveller uses:

- **Blast radius.** A stolen box costs you that node, not the address and not
  the other machines holding it.
- **Rotation without downtime.** Enrol the replacement, install it, revoke the
  old one — nothing drops at either end, and the address never moves.
- **Identity.** `transmat` names the connection from the node record, so the
  server reports back which machine is attached rather than which address.

**Revoking a conflux cascades to its nodes**, in one transaction. That is the
point rather than a convenience: the address returns to the realm, and a node
still presenting a token for it would otherwise be admitted to an address that
may already belong to somebody else. To retire one machine and keep the address,
revoke the node.

### Addresses

Allocated at issue: the **lowest free address** in the realm, skipping the
network address and, for IPv4, the broadcast address.

Gap-filling rather than sequential, because revoking frees an address — a realm
that only counted upwards would exhaust a small range that is mostly empty. The
candidate set is "the first host, plus one past each address in use", so the
work is proportional to the confluxes in the realm rather than to the size of
the range: a `/16` holding four confluxes considers five candidates.

Allocation runs in a transaction with the realm row locked, so two issues racing
on one realm both succeed with different addresses rather than one failing on a
unique index.

A revoked conflux keeps its address **on the record** while freeing it for
reuse: the row still says which address that client held.

## Conflux node credentials

`POST …/confluxes/:id/nodes` returns base64 of a JSON document — **two of them**,
because there are two ways in.

```
formatVersion: 1
kind      'guardian' | 'traveller'
guardian  { id, name }
realm     { id, name, cidr }
conflux   { id, name, address }
node      { id, name }
nats      { servers, subjects, token, creds, ca }
issuedAt
```

Called credentials rather than a bundle, and the distinction is worth keeping:
the **guardian bundle** is what the traveller issues this deployment, once, and
it enrols the whole guardian. These are what this deployment issues a client
machine, and they admit exactly that machine.

**A conflux node calls no API.** It is handed one of these, connects to NATS
with what is inside, and asks for anything further over that connection. The
only thing that has to travel out of band is a way to open one authenticated
connection.

**One per node, not one per conflux.** Two machines holding the same address get
credentials naming the same `conflux.address` and differing in everything else —
token, NATS user, subject, inbox.

| | `guardian` | `traveller` |
|---|---|---|
| server mode | config | operator |
| `nats.servers` | `VEILNET_NODE_PUBLIC_URL` | the traveller's client endpoint |
| `nats.creds` | **null** — there are no account JWTs to present | this node's own user |
| `nats.ca` | null — the local listener is plaintext | required; the listener is TLS |
| identity | the token alone | the token **and** the credential |

Presenting the traveller creds to the local node fails, and connecting to the
traveller without them never reaches the callout — hence `kind`, so a client need
not infer which artifact it is holding.

`credentials.traveller` is null when this deployment does not relay.
`credentials.guardian` is null when `VEILNET_NODE_PUBLIC_URL` is unset, because
nothing else can know the address the deployment publishes.

Both carry the **same token**, the **same subjects** and land in the same
account, so a client using either is on the same fabric as one using the other.
`nats.subjects` is what a client publishes and subscribes on, and it is built
from the same definition as the permissions the callout signs — so a client
using what it was given cannot be refused for using the wrong subject.

### What is deliberately absent

**ICE servers.** A TURN credential expires within the hour and these are issued
once, so baking one in would hand out a credential that is dead before most
clients first use it. Anything with a lifetime shorter than the artifact belongs
on the connection.

**Everything else a conflux eventually wants** — peers, routes, policy. Those
are a request over NATS against a schema, once connected. That service does not
exist yet; the bundle is the part that has to.

## `transmat`

The callout service inside the API. It answers on both paths, and the two
answers are **not** interchangeable:

| | local node | traveller |
|---|---|---|
| server mode | config | operator |
| request | plaintext | encrypted to the account's xkey |
| user JWT signed by | the entry signing key | the guardian's scoped client key |
| user JWT names its account by | name, `CONFLUX` | public key, in `issuer_account` |
| permissions on the user | carried | refused — the account's template rules |
| credential checked | no | **yes** |

Signing the traveller's answer with the wrong key produces a response the
traveller silently drops, which from the client's side is indistinguishable from
`transmat` never having started. That is the most expensive mistake available
here, and it is why the bundle's seed prefixes are checked at boot.

### The credential is a second factor, on one path

A client reaching the traveller presented a `.creds` file for the entry account,
and the server verified two things before routing the request: that the user JWT
was signed by that account, and that the client holds the matching seed. So
`user_nkey` is not something the client asserts — it is what the server proved.
`transmat` requires it to be the key minted for *that node*, so a stolen token
alone admits nobody, and a stolen credential alone admits nobody either — and it
is per machine, so one compromised box cannot impersonate its siblings at the
same address.

Not checked on the local path, and cannot be: config mode has no account JWTs,
the client presents no credential, and the server generates a key for the
connection. There the token is the whole of the identity — which is why the
local listener belongs on a network the deployment trusts.

### Refusal, and revocation

**It refuses by staying silent**, never with an error reply. That costs the
connecting client the server's callout timeout, and it is the same protocol the
traveller's own service uses.

> **Revoking does not drop a live connection.** Authorization is asked when a
> connection opens, so a revoked node stays attached until its user JWT
> expires and it comes back through the callout — at which point it cannot
> return. That wait is bounded by `VEILNET_CONFLUX_AUTH_TTL_SECONDS` (default
> 300), which is therefore a security parameter rather than a tuning one.

**A missing bundle is not an error, and neither is an unreachable node.** The
API logs and carries on: a Guardian that does not join VeilNet is a supported
deployment, and a node outage should not take the control plane with it.

## STUN and TURN

`GET /ice` mints an ICE configuration. coturn runs in `use-auth-secret` mode,
which has no user database: a valid credential is any username of the form
`<expiry>:<name>` paired with its HMAC-SHA1 under the shared secret, so the API
mints one per request with no write anywhere and coturn has never heard of the
client. Declining to mint the next one is the whole of a revocation.

Two variables have to be set before TURN works, and neither can be guessed:

| | |
|---|---|
| `TURN_PUBLIC_HOST` | how clients address this deployment. Goes in the ICE URLs |
| `TURN_PUBLIC_IP` | what coturn advertises in the relay candidates it allocates |

Without the second, coturn advertises its container address and **every relayed
session fails** while STUN keeps working — which looks like an intermittent
connectivity problem rather than a configuration one.

The relay port range is published by compose and set in `turnserver.conf`, from
the same two variables in `.env`. They have to agree; a mismatch shows up as
allocations that succeed and then carry no traffic.

`turns:` uses a certificate from the deployment's internal CA, so a client
reaches it only if it trusts that CA. Plain `turn:` on 3478 is unaffected;
TURN's own message integrity does not depend on TLS.

RFC 1918 space is **not** denied to relayed peers, because an on-premises
deployment's clients are on private networks by construction. Where a
deployment's clients all hold public addresses, adding the three private ranges
to `coturn/turnserver.conf.template` is the single highest-value hardening step
available on that file.

## Ports

| | | who reaches it |
|---|---|---|
| `4222/tcp` | leaf node, clients | conflux clients on the deployment's network |
| `3478/udp+tcp` | STUN and TURN | conflux clients, and their peers |
| `5349/udp+tcp` | TURN over TLS | as above |
| `49160-49200/udp` | TURN relay | as above |
| `7422` outbound | leaf to the traveller, TLS | this node dials out; nothing inbound |

The two browser-facing services bind to loopback by default and these do not: a
leaf node or a STUN server nobody can reach is not one. `NATS_BIND_ADDR` and
`TURN_BIND_ADDR` narrow them where the host firewall is not the control being
relied on.

## Verifying

```bash
cd api && pnpm run build && cd ..

# The callout, end to end against a real nats-server. Needs no bundle,
# no traveller, and no running stack.
./scripts/e2e-veilnet-test.sh

# Realms, addresses, bundles and token resolution against a real Postgres.
./scripts/e2e-realm-test.sh
```

Both start a throwaway container on a port they pick, and remove it on exit
including on failure.

On a running deployment:

```bash
docker compose --profile veilnet ps
docker compose exec nats wget -qO- http://127.0.0.1:8222/healthz
docker compose exec nats wget -qO- http://127.0.0.1:8222/leafz   # the bridge
docker compose exec nats wget -qO- 'http://127.0.0.1:8222/connz?auth=1'
```

`connz` is the useful one: an admitted client appears in the `CONFLUX` account
with `authorized_user` set to its conflux's name — verified by the server rather
than asserted by the client.

## Known rough edges

**Realm isolation is enforced on the local node, not yet at the traveller.**
Covered above, and it is the most likely wrong assumption in this document. The
traveller-side fix is a template change on `clientSigningKey`; Guardian already
emits the tags it needs.

**Nodes cannot be listed live.** `last_admitted_at` is written when the callout
admits one, so it says when a machine was last *authorised*, not whether it is
connected now. The node's `connz` is the live view; nothing joins the two.

**No local audit of admissions.** Issuing and revoking record the Keycloak
subject that did each. An admission writes one timestamp and no record of which
node, which address, or which server.

**The API holds the scoped client signing key in memory** for the life of the
process, because it signs a user JWT per connection. That key cannot mint
anything outside the template in the guardian's account JWT, which only the
traveller's operator can re-sign — but it is a seed in a process, and this is
the one place in Guardian where that is true.

NATS signing is also the one cryptographic operation here that sits outside the
validated FIPS provider, and that is an accepted exception rather than an open
item: the algorithm is fixed by the NATS protocol and the implementation is the
official NATS.io library. See
[fips.md](fips.md#what-veilnet-adds-to-that-surface).

**One guardian bundle runs one leaf node.** `server_name` is rendered from the
credential's name, and two leafs presenting the same account *and* server name
are rejected as duplicates and then flap. Enrol each machine separately. (This
is about *guardian* nodes at the traveller; conflux nodes sharing an address are
a different thing entirely, and supported.)
