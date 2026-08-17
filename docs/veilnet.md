# VeilNet

Guardian runs the VeilNet control plane locally: a NATS leaf node, a STUN/TURN
server, and the credentials its own conflux clients connect with. With these in
place a deployment forms its own network without reaching anybody else's
infrastructure — and, when it is entitled to, bridges into VeilNet at large.

```
conflux ──▶ this guardian's leaf node ──▶ transmat (in the API)
conflux ──▶ the traveller ─────────────▶ transmat (in the API)
                     ▲
     leaf node ──────┘  outbound only, authenticated by a token
```

Both paths land in the **same NATS account**, so they are one fabric and one
credential works on either. Nothing inbound is needed for the bridge: the node
dials out.

| | |
|---|---|
| `nats` | the leaf node. Config mode, no operator, no resolver, nothing on disk |
| `coturn` | STUN and TURN, so no packet needs a third party to find its peer |
| `api` | `transmat`, which admits conflux clients, and the credential store |

Both containers live in the `veilnet` compose profile. A Guardian that does not
join VeilNet never starts them, and the rest of the control plane is unaffected.

## The guardian bundle

Everything above is configured by one artifact. The traveller mints it when a
node is enrolled, and it is the only thing that carries the node's identity.

```
formatVersion
guardian  { id, name, accountPublicKey, tier }
node      { credentialId, name, token, creds }
server    { leafUrl, credsPath, config }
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
decoded JSON. `setup.sh` validates it, writes the rendered `nats-server.conf`
and the leaf credential into the `guardian_natsconf` volume, stores the whole
bundle as a docker secret for the API, and turns on the `veilnet` profile.

**There is no upload route, and that is deliberate.** The material in a bundle
is what a leaf node authenticates with; a deployment step that writes it once is
a smaller surface than an endpoint that accepts it for the lifetime of the
deployment. Re-enrolling is `setup.sh --bundle` again.

**There is no second copy of a bundle.** The traveller mints a fresh secret into
a fresh credential every time one is issued, so losing this file costs a
re-enrolment — a new credential id, a new token, and a revocation of the old one
— rather than a re-download.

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
**enrol the node again**: `GET /veilnet` reports the tier the running node was
configured at.

## Conflux credentials

Issued locally, and never seen by anyone else.

| | | role |
|---|---|---|
| `POST /veilnet/conflux` | issue one — returns the token, once | `operator` |
| `GET /veilnet/conflux` | list them, revoked ones included | `auditor` |
| `GET /veilnet/conflux/:id` | | `auditor` |
| `DELETE /veilnet/conflux/:id` | revoke one | `admin` |
| `GET /veilnet` | what this guardian is enrolled as | `auditor` |
| `GET /veilnet/ice` | ICE servers, with a fresh TURN credential | `operator` |

Issuing sits with `operator` and revoking with `admin` because the line worth
drawing is additive against destructive: issuing is what bringing a client up
takes, while revoking cuts a live one off.

**A credential is a secret, not a key pair.** Nothing is signed when one is
issued and nothing reaches NATS. The row holds a SHA-256 of the secret, and a
client authenticates as `<credential id>.<secret>`. There is no durable NATS
credential anywhere to steal, expire, or carry in a revocation list.

The token is returned **once**, by the call that mints it. It is hashed on the
way in, so nothing can reproduce it — replacing a client's credential is a
rotation: issue a second one, install it, then revoke the first.

### Revocation is a row

`DELETE` flips `status` and writes `revoked_at`. That is the whole of it —
nothing is re-signed, nothing is pushed, and no list has to be carried across a
signature. `transmat` reads the row every time a client connects, so the refusal
is simply the next answer it gives.

> **It does not drop a live connection.** Authorization is asked when a
> connection opens, so a revoked client stays attached until its user JWT
> expires and it comes back through the callout — at which point it cannot
> return. That wait is bounded by `VEILNET_CONFLUX_AUTH_TTL_SECONDS` (default
> 300), which is therefore a security parameter rather than a tuning one.

The row is kept rather than deleted, because a deleted one refuses for a
different reason — the token resolves to nothing — and a deliberate revocation
should be readable as one. A revoked name is freed for reuse.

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

Signing the traveller's answer with the wrong key produces a response the
traveller silently drops, which from the client's side is indistinguishable from
`transmat` never having started. That is the single most expensive mistake
available in this area, and it is why the bundle's seed prefixes are checked at
boot.

**It refuses by staying silent**, never with an error reply. That costs the
connecting client the server's callout timeout, and it is the same protocol the
traveller's own service uses.

**A missing bundle is not an error, and neither is an unreachable node.** The
API logs and carries on in both cases: a Guardian that does not join VeilNet is
a supported deployment, and a node outage should not take the control plane with
it.

## STUN and TURN

coturn runs in `use-auth-secret` mode, which has no user database. A valid
credential is any username of the form `<expiry>:<name>` paired with its
HMAC-SHA1 under the shared secret, so the API mints one per request with no
write anywhere and coturn has never heard of the client. Declining to mint the
next one is the whole of a revocation.

Two variables have to be set before TURN works, and neither can be guessed:

| | |
|---|---|
| `TURN_PUBLIC_HOST` | how clients address this deployment. Goes in the ICE URLs |
| `TURN_PUBLIC_IP` | what coturn advertises in the relay candidates it allocates |

Without the second, coturn advertises its container address and **every relayed
session fails** while STUN keeps working — which makes it look like an
intermittent connectivity problem rather than a configuration one.

The relay port range is published by compose and set in `turnserver.conf`, from
the same two variables in `.env`. They have to agree; a mismatch shows up as
allocations that succeed and then carry no traffic.

`turns:` uses a certificate from the deployment's internal CA, so a client
reaches it only if it trusts that CA — which it already must, to reach the API.
Plain `turn:` on 3478 is unaffected; TURN's own message integrity does not
depend on TLS.

### What may be relayed to

RFC 1918 space is **not** denied, because an on-premises deployment's clients
are on private networks by construction. Where a deployment's clients all hold
public addresses, adding the three private ranges to `coturn/turnserver.conf.template`
is the single highest-value hardening step available on that file.

## Ports

| | | who reaches it |
|---|---|---|
| `4222/tcp` | leaf node, clients | conflux clients on the deployment's network |
| `3478/udp+tcp` | STUN and TURN | conflux clients, and their peers |
| `5349/udp+tcp` | TURN over TLS | as above |
| `49160-49200/udp` | TURN relay | as above |
| `7422` outbound | leaf to the traveller | this node dials out; nothing inbound |

The two browser-facing services bind to loopback by default and these do not:
a leaf node or a STUN server nobody can reach is not one. `NATS_BIND_ADDR` and
`TURN_BIND_ADDR` narrow them where the host firewall is not the control being
relied on.

## Verifying

```bash
# The callout, end to end against a real nats-server. Needs no bundle,
# no traveller, and no running stack.
cd api && pnpm run build && cd ..
./scripts/e2e-veilnet-test.sh

# A running deployment
docker compose --profile veilnet ps
docker compose exec nats wget -qO- http://127.0.0.1:8222/healthz
docker compose exec nats wget -qO- http://127.0.0.1:8222/leafz   # the bridge
docker compose exec nats wget -qO- 'http://127.0.0.1:8222/connz?auth=1'
```

`connz` is the useful one: an admitted client appears in the `CONFLUX` account
with `authorized_user` set to its credential's name — verified by the server
rather than asserted by the client.

## Known rough edges

**Conflux clients cannot be listed live.** `last_admitted_at` is written when
the callout admits one, so it says when a client was last *authorised*, not
whether it is connected now. The node's `connz` is the live view; nothing joins
the two yet.

**No local audit of admissions.** An admission writes one timestamp and no
record of which node, which address, or which server. The credential
subcollection is a partial audit trail for issue and revoke only.

**The API holds the scoped client signing key in memory** for the life of the
process, because it signs a user JWT per connection. That key cannot mint
anything outside the template in the guardian's account JWT, which only the
traveller's operator can re-sign — but it is a seed in a process, and this is
the one place in Guardian where that is true.

NATS signing is also the one cryptographic operation here that sits outside the
validated FIPS provider, and that is an accepted exception rather than an open
item: the algorithm is fixed by the NATS protocol and the implementation is the
official NATS.io library. See [fips.md](fips.md#what-veilnet-adds-to-that-surface).

**One bundle runs one node.** `server_name` is rendered from the credential's
name, and two leafs presenting the same account *and* server name are rejected
as duplicates and then flap. Enrol each machine separately.
