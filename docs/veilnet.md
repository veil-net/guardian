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
`guardian` compose profile — a Guardian that does not join never starts them.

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

## The guardian credential

The deployment's own enrolment. The traveller mints it when this node is
enrolled, and it is the only thing that carries the node's identity.

> **Two things are called credentials, and they point in opposite directions.**
> A *guardian credential* comes **in** from the traveller and enrols this whole
> deployment — one per leaf node this guardian runs. *Conflux node credentials*
> go **out** to client machines and admit exactly one each. This section is the
> first; [Conflux node credentials](#conflux-node-credentials) is the second.

```
formatVersion: 2
guardian  { id, name, accountPublicKey, tier }
node      { nodeId, name, token, creds }
server    { leafUrl, credsPath, ca, caPath, config }
conflux   { entryAccountPublicKey, serviceCreds, responseSigningSeed,
            xkeySeed, localPassword, clientEntryCreds }
clientSigningKey { publicKey, seed }
issuedAt
```

Ingest it at deploy time:

```bash
./setup.sh --profile us-dod --mode standalone --credential ./guardian-credential.b64
```

Either form is accepted — the base64 artifact the traveller returns, or its
decoded JSON. `setup.sh` validates it, writes the rendered `nats-server.conf`,
the leaf credential **and the CA** into the `guardian_natsconf` volume, stores
the whole credential as a docker secret for the API, and turns on the `veilnet`
profile.

**There is no upload route, and that is deliberate.** The material in a credential
is what a leaf node authenticates with; a deployment step that writes it once is
a smaller surface than an endpoint that accepts it for the lifetime of the
deployment. Re-enrolling is `setup.sh --credential` again.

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
this Guardian refuses a v1 credential outright, and refusing is the better failure.

Reissuing the traveller's leaf certificate reaches no node: what a node trusts
is the CA. Replacing the CA re-enrols the fleet.

### `tier`

The credential records the tier it was **rendered** at, which is not the same as
what the guardian is entitled to now.

| | `free` | `relay` |
|---|---|---|
| `leafnodes` block in the rendered config | absent | present |
| this node bridges into VeilNet | no | yes |
| conflux clients on this node | yes | yes |
| conflux clients direct to the traveller | no | yes |
| nodes of this guardian mesh with each other | no | yes |

A `free` credential carries no `leafnodes` block at all, so a node enrolled on
`free` has no bridge however the account is later re-signed. After an upgrade,
**enrol the node again**; `GET /guardian` reports the tier the running node was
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

A realm is one subject, named by its id, and every node in it also has one.

```
realm.<realmId>                  the realm — every node in it
realm.<realmId>.node.<nodeId>    one machine
_INBOX.<nodeId>.>                that machine's replies
```

**This is a convention, not a permission boundary.** `transmat` admits every
node with `pub`/`sub` `>`, and does not narrow it. A client that ignores the
scheme is not refused — it is simply talking where nobody is listening.

What a conflux node should do with it:

| | |
|---|---|
| subscribe | `realm.<realmId>` — everything addressed to the realm |
| subscribe | `realm.<realmId>.node.<nodeId>` — everything addressed to this machine |
| publish | `realm.<realmId>` to reach every node in the realm |
| publish | `realm.<realmId>.node.<peerId>` to reach one machine |
| inbox | set the client's inbox prefix to `_INBOX.<nodeId>` |

All five arrive ready-made in `nats.subjects`, so nothing has to be assembled
from ids by the client.

**Nothing is addressed by IP.** An address is what a realm allocates and what
the overlay routes on; it is not a subject. A client wanting the machines behind
an address resolves it to their node subjects over the realm subject — keeping
addressing a matter for the protocol carried on top rather than for the broker
underneath. It also follows that two nodes sharing an address still have
distinct subjects, and a message to one does not reach the other.

The inbox prefix is **recommended rather than required**: with `>` a client
works fine on the NATS default of `_INBOX.>`. Setting it keeps a node's replies
in its own namespace, which is worth having for telemetry and on a busy server.

### What isolation actually rests on

**The NATS account, and only that.** Every node of this deployment lands in the
guardian's own account, which declares no imports and no exports — so `>` means
"everything in this guardian's account" and can never reach another customer's.
That boundary is the server's rather than a naming rule's, and it holds on both
paths with nothing configured.

Which means, stated plainly so nobody assumes otherwise:

| | isolated? |
|---|---|
| one customer's guardian from another's | **yes** — the account, server-enforced |
| one realm from another, in the same guardian | no |
| one node from another, in the same realm | no |
| one node's replies from another's | no |

Realms separate **addressing and membership**. A client that reaches across one
is doing something the design permits, and
`api/test/app.e2e-spec.ts` asserts exactly that — so if it ever stops being
true, a test says so rather than a customer.

### If per-realm enforcement is ever wanted

The mechanism exists and needs no change here. Every user JWT `transmat` mints
already carries:

```
tags: [ "realm:<realmId>", "node:<nodeId>" ]
```

Nothing reads them. They are there because they are the only way the traveller
could enforce this scheme **without learning anything about this deployment's
database**: a scoped signing key's template written as

```
--allow-pub  "realm.{{tag(realm)}}"
--allow-pub  "realm.{{tag(realm)}}.node.*"
--allow-sub  "realm.{{tag(realm)}}"
--allow-sub  "realm.{{tag(realm)}}.node.{{tag(node)}}"
--allow-sub  "_INBOX.{{tag(node)}}.>"
--allow-pub-response
```

expands from those tags **per connection**. One account JWT, signed once, serves
every realm and node created afterwards — creating a realm or enrolling a node
never touches the traveller.

Verified against nats-server 2.14.5: one templated account signed once, three
users minted with differing tags, each confined to its own realm and its own
node subject, with two nodes of one realm still able to talk. Also verified, and
worth knowing before trying anything else: a user JWT signed by a scoped key
that carries permissions of its own is **refused outright**, not clamped — so
`transmat` cannot narrow that path itself.

> The NATS docs say `{{tag(key)}}` reads the *signing key's* tags, while their
> own example — `nsc add user pam --tag team:support` producing
> `sales.support.pam.>` — shows it reads the **user's**. The example is what the
> server does. See [signing keys](https://docs.nats.io/using-nats/nats-tools/nsc/signing_keys).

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
realm     { id, name, cidr, secret }
conflux   { id, name, address }
node      { id, name }
nats      { servers, subjects, token, creds, ca }
ice       { stun }
issuedAt
```

Called credentials rather than a credential, and the distinction is worth keeping:
the **guardian credential** is what the traveller issues this deployment, once, and
it enrols the whole guardian. These are what this deployment issues a client
machine, and they admit exactly that machine.

**A conflux node calls no API.** It is handed one of these, connects to NATS
with what is inside, and asks for anything further over that connection. The
only thing that has to travel out of band is a way to open one authenticated
connection.

**One per node, not one per conflux.** Two machines holding the same address get
credentials naming the same `conflux.address` and the same `realm.secret`, and
differing in everything else — token, NATS user, subject, inbox.

### Issued once

There is no route that reads them back, deliberately, and the database cannot
produce them: the token is stored as a **SHA-256** and the NATS user's seed is
not stored at all. So the response to that one call is the only copy that will
ever exist, and **saving it is the operator's job** — exactly as with the
guardian credential the traveller hands this deployment.

Losing them costs a re-enrolment: enrol a second node, install it, revoke the
first. The address is untouched, because it belongs to the conflux rather than
to the machine, and the siblings holding it never notice. The same rule the
traveller applies to a guardian credential, one level up.

That is the stronger of the two available designs. Sealing the token instead
would make a re-read possible, at the cost of a database plus a key being enough
to reconstruct a working credential. Hashing means there is no path back — not
for an attacker, and not for us.

### The two kinds

| | `guardian` | `traveller` |
|---|---|---|
| server mode | config | operator |
| `nats.servers` | `VEILNET_NODE_PUBLIC_URL` | the traveller's client endpoint |
| `nats.creds` | **null** — there are no account JWTs to present | this node's own user |
| `nats.ca` | null — the local listener is plaintext | required; the listener is TLS |
| `ice.stun` | this deployment's own coturn | a public resolver |
| identity | the token alone | the token **and** the credential |

Presenting the traveller creds to the local node fails, and connecting to the
traveller without them never reaches the callout — hence `kind`, so a client need
not infer which artifact it is holding.

`credentials.traveller` is null when this deployment does not relay.
`credentials.guardian` is null when `VEILNET_NODE_PUBLIC_URL` is unset, because
nothing else can know the address the deployment publishes.

Both carry the **same token**, the **same subjects** and the **same realm
secret**, and land in the same account — so a client using either is on the same
fabric as one using the other.

### `realm.secret`

32 bytes, base64. The **same value for every node in the realm**, which is the
point: it is what they encrypt message headers to each other with, for the
protobuf schema that will ride on top.

Held sealed in the database with AES-256-GCM and unsealed only here — a reader
of the `realms` table has ciphertext, and no read of a realm ever returns it.
Its only exit is a node's credentials, which is the same rule the traveller
applies to the signing seed in a guardian credential.

Two consequences worth stating, because neither is guessable:

- **It is a group key, not an identity.** It says nothing about which node holds
  it and cannot authenticate one. Authentication is the token and, on the
  traveller path, the credential beside it.
- **Revoking a node does not change it.** A leaked copy is a realm-wide event,
  and the remedy is a new realm — the value is baked into credentials that are
  issued once, so rotating it would mean re-enrolling every node.

The seal key is `secrets/guardian_seal_key`, generated by `setup.sh`. Without it
a realm cannot be created at all, which is deliberate: a secret written in clear
would work perfectly and be quietly worthless.

### `ice.stun`

Where to find peers behind NAT, and it differs by kind because the two kinds
describe two positions:

- **`guardian`** — the node is inside the deployment, so it uses the coturn this
  deployment runs: `stun:$TURN_PUBLIC_HOST:$TURN_PORT`. Empty when that host is
  unset.
- **`traveller`** — the node is out on the internet, so it uses a public
  resolver. `VEILNET_TRAVELLER_STUN`, defaulting to Cloudflare, with
  `stun:stun.l.google.com:19302` the usual alternative.

**STUN only, and no TURN.** A TURN credential expires within the hour while
credentials are issued once, so one baked in here would be dead before most
clients first used it. A STUN binding request needs no credential at all, which
is why it can travel in the artifact. Relaying stays available through
`GET /ice`, which mints a short-lived TURN credential on demand — and will move
onto the NATS connection with the rest of the runtime configuration.

Setting `VEILNET_TRAVELLER_STUN` empty offers none, which is the right answer
where reaching a third party at all is unacceptable; clients then fall back to
whatever they ordinarily would.

## `transmat`

The callout service inside the API. It answers on both paths, and the two
answers are **not** interchangeable:

| | local node | traveller |
|---|---|---|
| server mode | config | operator |
| request | plaintext | encrypted to the account's xkey |
| user JWT signed by | the entry signing key | the guardian's scoped client key |
| user JWT names its account by | name, `CONFLUX` | public key, in `issuer_account` |
| permissions on the user | `>`, written directly | none — the account's template rules |
| credential checked | no | **yes** |

Signing the traveller's answer with the wrong key produces a response the
traveller silently drops, which from the client's side is indistinguishable from
`transmat` never having started. That is the most expensive mistake available
here, and it is why the credential's seed prefixes are checked at boot.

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

**`transmat` admits a connection for five minutes at a time**, the same shape
ghost uses for guardian nodes at the traveller. The user JWT it signs carries an
`exp`, jittered downwards so the configured value is a ceiling rather than an
average and a fleet admitted in one window does not all return in one.

> **That expiry is what makes revocation real, and revoking does not drop a live
> connection.** Authorization is asked when a connection opens, so a revoked
> node stays attached until its JWT expires and it comes back through the
> callout — at which point it cannot return. The wait is bounded by
> `VEILNET_CONFLUX_AUTH_TTL_SECONDS` (default 300, floored at 60), which makes
> it a security parameter rather than a tuning one.

**A missing credential is not an error, and neither is an unreachable node.** The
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
| `14222/tcp` | leaf node, clients | conflux clients on the deployment's network |
| `3478/udp+tcp` | STUN and TURN | conflux clients, and their peers |
| `5349/udp+tcp` | TURN over TLS | as above |
| `49160-49200/udp` | TURN relay | as above |
| `7422` outbound | leaf to the traveller, TLS | this node dials out; nothing inbound |

The leaf node listens on `4222` inside the stack and is published on `14222`,
so a traveller on the same host keeps `4222` and `7422` to itself. `NATS_PORT`
moves the published side; the container port is fixed by the config the
traveller rendered.

The two browser-facing services bind to loopback by default and these do not: a
leaf node or a STUN server nobody can reach is not one. `NATS_BIND_ADDR` and
`TURN_BIND_ADDR` narrow them where the host firewall is not the control being
relied on.

## Verifying

Two commands, both from `api/`:

```bash
pnpm test           # units — pure logic, mocked, no containers
pnpm run test:e2e   # one suite, against a deployment it brings up
```

`api/test/app.e2e-spec.ts` deploys a whole Guardian — Postgres, Keycloak in
strict FIPS, the API, and this deployment's own leaf node — on a private docker
network that publishes nothing, and removes it afterwards. Everything it creates
is named `guardian-e2e-*` and labelled `guardian-e2e`; a run killed part-way
leaves containers no teardown will reach, so the next run sweeps them first. By
hand: `docker rm -f $(docker ps -aqf name=guardian-e2e)`.

The suite is a client of that deployment. It holds no service objects and boots
no Nest of its own: it calls the deployed API over HTTP with tokens a real
Keycloak signed, and connects to NATS as conflux nodes with the credentials
those calls returned.

| Section | What it exercises |
|---|---|
| health | Liveness and readiness, the latter reaching Postgres over verified TLS and Keycloak's JWKS |
| authentication | Real tokens — deny-by-default, audience binding, a tampered payload, role mapping |
| realms, authorisation | The HTTP routes through the real `RolesGuard`, against a database that lives for one run |
| conflux nodes | The three scenarios below, plus revocation on both paths and second-factor binding |

Two mechanics are worth knowing. The suite runs on the host and the deployment
publishes nothing, so it reaches in through loopback forwarders it opens itself
— ephemeral, bound to 127.0.0.1, closed at teardown, and TLS still verifies
because every certificate names `localhost` alongside its service. And the leaf
node and the API are given an `/etc/hosts` in which `localhost` is the network
gateway, because a credential issued by a traveller on this machine names
`tls://localhost:7422` and inside a bridge network that would otherwise be the
container itself.

### The three scenarios

Conflux nodes are code rather than containers: a conflux *is* a NATS client, so
what is worth testing is whether the credentials admit it and whether the fabric
carries what it sends. Each scenario ends by proving two nodes can talk — by
realm subject, by node subject, and by request/reply.

| | Where the nodes connect |
|---|---|
| **guardian** | Both to this deployment's own leaf node |
| **traveller** | Both straight to the traveller |
| **hybrid** | One of each — the claim nothing single-server can reach |

### The traveller-path scenarios

They need a real guardian credential and the traveller that credential names to
be reachable. The credential is found without configuration: `GUARDIAN_CREDENTIAL`
if set, else `secrets/guardian_credential`, else a `*.cred` file in the project
root. Without one, the suite mints a `free`-tier credential with genuine nkeys —
the guardian path still runs in full, and only this section skips.

Its central assertion is the one nothing single-server can reach:

> a conflux node on this deployment's own leaf node, and one connected straight
> to the traveller, are on the **same fabric** — in both directions, addressed
> by realm or by node, with request/reply working across the bridge.

The credential is the **only** input to this section. Its rendered config is
used verbatim apart from the two listener ports, which move to free ones so the spec can run beside
a real deployment; everything deciding identity, trust or routing — the callout
issuer, the leaf remote, the token in it, the CA — is exactly what the traveller
wrote. The leaf container runs with host networking, because a credential naming
`localhost:7422` means the host from anywhere except inside a bridge network.

It writes nothing to the traveller: one leaf attaches, some clients connect, and
both go away with the container.

Two things it settled that were assumptions until it ran:

- **`connect_opts.jwt`, not `user_nkey`,** carries the credential a client
  presented. The latter is the key the *server* asks a user to be signed for,
  which on the traveller path is one it generated — binding against it refuses
  every legitimate connection, which is precisely what this caught.
- **The credential is a real second factor.** A valid token paired with another
  node's credential is refused *by the callout*, and a credential whose seed
  does not match its JWT is refused by the server **without the callout being
  asked at all**. Both are asserted by counting callouts, not inferred.

### What is not covered

- **A revoked *guardian* node.** The traveller's own `ghost` admits our leaf, so
  that is a real decision — but the spec never revokes the credential it was
  handed, so that refusal path is unexercised.
- **The BFF.** `app/` is still the generated scaffold, so nothing drives a
  browser session through it; the suite talks to the API directly.
- **coturn.** Its config is verified by booting it, not by relaying a session.

On a running deployment:

```bash
docker compose --profile guardian ps
docker compose exec nats wget -qO- http://127.0.0.1:8222/healthz
docker compose exec nats wget -qO- http://127.0.0.1:8222/leafz   # the bridge
docker compose exec nats wget -qO- 'http://127.0.0.1:8222/connz?auth=1'
```

`connz` is the useful one: an admitted client appears in the `CONFLUX` account
with `authorized_user` set to its conflux's name — verified by the server rather
than asserted by the client.

## Known rough edges

**Realms are not a security boundary.** Covered above, and it is the most likely
wrong assumption in this document: isolation is per guardian, provided by the
NATS account, and realms separate addressing and membership only. The mechanism
for changing that is documented and needs nothing here.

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

**One guardian credential runs one leaf node.** `server_name` is rendered from the
credential's name, and two leafs presenting the same account *and* server name
are rejected as duplicates and then flap. Enrol each machine separately. (This
is about *guardian* nodes at the traveller; conflux nodes sharing an address are
a different thing entirely, and supported.)
