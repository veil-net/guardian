# Evaluation: guardian against the anchor realm tree

September 2026. Written before any code changed, and kept afterwards as the record
of what was believed at the start and why.

Guardian today is a control plane for a NATS fabric. What it is being made into is
a control plane for an [anchor](https://github.com/veil-net/anchor) realm tree that
the operator runs themselves. Those are not the same product with a different
transport underneath: the unit of isolation changes, the unit of identity changes,
revocation changes from a callout refusing a connection to a signature being allowed
to expire, and the thing an operator buys changes from *our fabric, with an account
on it* to *their own subtree of a certificate tree, which we cannot switch off*.

This document walks what exists, what it costs to remove, and what has to be built.
It is deliberately long in the places where the obvious answer is wrong.

---

## 1. What guardian is today

Four services in a Docker Compose stack, plus one profile-gated fifth. ~4,000 lines
of TypeScript in `api/src`, ~2,000 lines of documentation, a 908-line `setup.sh`,
and a 1,777-line container test suite.

### `api/src/auth/` — 366 lines

A Keycloak OIDC resource server and nothing more. `JwtAuthGuard` and `RolesGuard`
are registered globally in that order (`app.module.ts:42-48`); `@Public()` opts a
route out of the first, `@Roles()` narrows the second, and the roles are
`guardian-admin`, `guardian-user`, `guardian-auditor` read from a `guardian_roles`
claim and **filtered against a known set** (`jwt.strategy.ts:76`) so a token cannot
introduce a role by naming one.

There is no session state and no session guard — `auth.module.ts:7-9` says why, and
the reason still holds: server-side session state would be a second source of truth
Keycloak does not know about. The BFF owns the cookie.

**This survives unchanged.** Every operator-facing route stays authenticated exactly
this way. What is added beside it is a machine caller, and the important thing about
that addition is that it does not touch this module.

### `api/src/realm/` — 533 lines

A realm is a name, a CIDR, a sealed 32-byte secret and a status. There is no parent,
no key, no chain and no expiry. Address arithmetic is Postgres's — a usability probe
using `family()` and `masklen()` (`realm.service.ts:146-150`), and
`lockForAllocation` taking a `FOR UPDATE` row lock so the allocator in
`conflux.service.ts` can run inside a transaction.

Two things in it are the NATS model wearing a realm's clothes. The doc comment at
`realm.service.ts:17-39` says a realm *is* a NATS subject and that "isolation is per
guardian, and the NATS account provides it" — which is an honest admission that the
realm separates nothing. And `realms.secret` is a group key handed to every node in
the realm so they can encrypt message headers between themselves.

### `api/src/conflux/` — 465 lines, `api/src/conflux-node/` — 1,046 lines

A conflux is one address in a realm; a conflux node is one machine holding it. The
split is real and worth keeping in some form: the upper row is an identity, the
lower rows are machines, and each machine is revocable without touching the others.

The allocator (`conflux.service.ts:147-182`) is a gap-filling lowest-free-address CTE
that works in host space for both address families, with a comment explaining why
`host(x)::inet` normalisation is load-bearing — both ways of getting it wrong are
silent. **This is worth keeping and this evaluation recommends keeping it**, for
reasons in §3.

Everything else in `conflux-node/` is NATS. `conflux-node.subjects.ts` is a subject
convention; `conflux-node.credentials.ts` builds a document whose payload is a NATS
token, a `.creds` file and a CA; `conflux-node.service.ts` mints a NATS user with
`@nats-io/jwt`; `resolveToken` is the callout's hot path.

### `api/src/transmat/` — 494 lines

The NATS authorization callout. Subscribes to `$SYS.REQ.USER.AUTH` on two
connections — the local leaf and, on the relay tier, the traveller — decrypts the
request with an xkey when the server sent one, resolves the presented token to a
node, and answers with a signed user JWT valid for that one connection.

It is careful code. The jittered downward expiry (`transmat.service.ts:337-339`) so
the configured TTL stays a ceiling; the silent refusal with no error reply; the
scoped-user path that carries no permissions because the server refuses a scoped
user that does. None of it survives, because the thing it authenticates does not.

### `api/src/crypto/` — 167 lines

`seal`/`unseal`/`toSealKey` over AES-256-GCM, a fresh 96-bit IV per seal, a key
version carried in the sealed value so a mismatch is *named* rather than merely
undecryptable. Rotation is not implemented.

**This survives and gets four more callers**, so its doc comment — which currently
says "Today that is one thing: a realm's secret" — has to be rewritten rather than
left describing a column that will not exist.

### `api/src/database/` — 444 lines

Drizzle, schema-as-TypeScript, generated SQL committed beside it. The pairing is the
reason for the choice and `architecture.md:103-109` argues it well: an accreditation
reviewer reads the SQL that will run rather than trusting a generator.

Two Postgres features have no Drizzle builder and are hand-written into the migration:
the `host(address)` projection, and

```sql
ALTER TABLE "realms" ADD CONSTRAINT "realms_active_ranges_disjoint"
  EXCLUDE USING gist ("cidr" inet_ops WITH &&) WHERE ("status" = 'active');
```

The boot migrator at `database.module.ts:125` refuses to serve against an
unprovisioned database and throws a message naming the Dockerfile if `drizzle/` was
not copied beside `dist/`. **That stays.**

### `api/src/guardian/` — 95 lines, `api/src/health/` — 169 lines

One read-only route over boot configuration, and liveness/readiness. `/health/ready`
checks Postgres and the JWKS endpoint and returns 503 when either is down, stripping
per-check error strings on the way out.

### `api/src/config/` — 695 lines

`fromEnvOrFile` **throws when both `NAME` and `NAME_FILE` are set** rather than
picking one, which is the right instinct and is worth preserving verbatim into the
new configuration. `guardian.config.ts` parses the current credential artifact:
`formatVersion` compared for equality and refused before any field check, then every
missing field collected and reported at once rather than one per run.

### `docker-compose.yml`, `setup.sh`

Two networks: `guardian-internal` (`internal: true`, Postgres has no route off the
host) and `guardian-edge`. Keycloak and the BFF are published; **the API is not**,
and `architecture.md:25-26` states that as a deliberate control: "every legitimate
caller is in-stack". §7 is about that sentence ceasing to be true.

`setup.sh` generates an internal CA (P-384, 825 days) and leaf certs for **postgres
and keycloak only**; it builds BCFKS keystores by running `keytool` inside the
Keycloak image with the BouncyCastle FIPS provider named explicitly; it renders a
Keycloak realm from a profile and fails on any unresolved placeholder; and it
unpacks the guardian credential into `runtime/nats/`.

### `app/`

**An unmodified `create-next-app` scaffold.** No auth, no session handling, no route
handlers, no calls to the API, and `layout.tsx` still says `title: "Create Next
App"`. Compose and the Keycloak realm both already declare the wiring it would need —
`/api/auth/callback/*` is in the client's `redirectUris` — but nothing implements it.

This matters for scoping: "surface per-node state to operators in guardian's own app"
means building the app's first real page, not adding one to an existing set.

---

## 2. Where NATS is load-bearing, and what replaces each part

| What NATS does today | Replacement |
|---|---|
| Carries node traffic | **Nothing here.** anchor is the data plane, and it is on the node. Guardian is not in the path and gains no relay role. |
| Authenticates a node per connection (the callout) | **Nothing.** A node is admitted by a credential chain verified at the anchor handshake, against a root guardian holds. There is no connection for guardian to authorise. |
| Isolates one guardian from another (the account) | **The realm tree.** `MayExchangeData` is same-realm-and-nothing-else and is enforced at both ends of every session by anchor itself. |
| Separates realms within one guardian (it does not) | **The realm tree, and this is a gain rather than a swap.** Sub-realms genuinely cannot exchange data; the subject convention never could. |
| Names a node (`realm.<id>.node.<id>`) | **The AnchorID**, derived from the identity seed, and an overlay address derived from that. `conflux-node.subjects.ts` has no successor and is deleted. |
| Revokes a node (refuse the callout) | **Refusing to renew.** Slower — bounded by the credential window rather than immediate — and that trade is stated in the docs rather than hidden. |
| Bridges to us (the leaf node) | **The genesis tier.** The operator's own publicly-reachable nodes bootstrap and relay for everything beneath, and they go on doing it when our delegation lapses. |
| Carries a shared group key (`realms.secret`) | **Nothing.** anchor has no realm secret: `hierarchy.md` — *"the ALPN tag and the address space are derived from the genesis root identifier, which is public, and membership is the credential chain."* |

Two of those deserve emphasis because they are the product argument.

**The account was the isolation boundary, and it was per guardian.** Realms inside
one deployment shared it; `schema.ts:57-62` and `realm.service.ts` both say so
plainly. Under the tree, a sub-realm is a signed boundary anchor enforces per frame.
That is not a migration of a feature, it is a feature arriving.

**The leaf node pointed at us.** A guardian whose bootstrap is a leaf bridged to
traveller stops working when we stop answering. A guardian whose bootstrap is its own
genesis nodes does not. That is the whole reason the genesis tier exists, and it is
why the replacement is not "the same thing with anchor underneath".

### The inventory, and what happens to each file

Deleted outright: `nats/`, `api/src/transmat/`,
`api/src/conflux-node/conflux-node.subjects{,.spec}.ts`, the `nats` compose service
and the `guardian_natsconf` volume, and the three `@nats-io/*` dependencies.

Reworked: 20 further files, led by `api/test/app.e2e-spec.ts` (38 references),
`docs/veilnet.md` (33), `api/test/support/deployment.ts` (27) and `setup.sh` (18).

`setup.sh` additionally writes `runtime/nats/{nats-server.conf,veilnet.creds,
veilnet-ca.pem}` and asserts that the credential's `credsPath` and `caPath` both sit
in `/etc/nats`. All of that goes. **It does not generate NATS PKI** — a claim worth
correcting, because the brief says it does: the NATS CA and leaf credentials arrive
*inside* the guardian credential and are written out verbatim. The CA `setup.sh`
generates covers Postgres and Keycloak, and it stays.

---

## 3. The flat realm model against the tree

A realm today has a name, a range and a status. A realm in the tree has a **parent**,
a **root key**, a **chain**, a **`notAfter`** and a **depth**, and its identity is its
whole path rather than its last link (`policy.go:152-156` — the last-link comparison
that preceded it called two realms on different branches the same realm whenever one
key had been delegated on both).

So the schema gains: `parentRealmId`, a sealed `rootSeed`, `chain`, `notAfter`,
`depth`, and the remaining `pathLen`. And it loses `secret`, which had no meaning
left once the group key went.

### The exclusion constraint has to go, and this is the subtle one

`realms_active_ranges_disjoint` makes overlapping ranges impossible. Under NATS that
was correct and the comment at `schema.ts:122-127` argues it correctly: *"two virtual
networks sharing addresses would make an address ambiguous, and every question asked
of it afterwards would have two answers."*

Under the tree it is false. `hierarchy.md`:

> **Two realms may use the same address range.** `10.128.0.5` can exist in two
> guardian realms and mean a different anchor in each. Nothing had to be carved up
> for this. An anchor only ever resolves the addresses of anchors it may exchange
> data with, so the address book of one realm simply does not contain the other's
> entries — they are not merely unused, they are absent.

An address is only ambiguous among anchors that may resolve it, and `MayExchangeData`
means that set is exactly one realm. Keeping the constraint would forbid an
arrangement anchor's own container tests exercise on purpose — two sibling realms
sending to `10.128.0.6` across the same two NAT routers, each arriving at its own.

The per-realm active-address unique index stays. That one is still true.

### Why keep the address arithmetic at all

anchor derives an overlay IPv6 address from the AnchorID and needs no allocator. An
IPv4 address is **operator-assigned** (`anchorctl start -ipv4`, `conflux.json`'s
`ipv4`), and nothing assigns it for you.

So guardian's CIDR and its gap-filling allocator are not vestigial — they are the only
thing in the system that gives an operator planned IPv4 addressing, which is what
makes a subnet gateway's routing table writable in advance. Keeping them is a
deliberate choice, and the cost is one field in the manifest and one line in conflux's
import verb (§5).

### A flat sub-realm is not a simplification, it is a constraint

`MayExchangeData` allows one realm and nothing else, so **a device and the gateway
that connects its network must be in the same sub-realm**. There is no arrangement in
which a sub-realm's gateway sits one level up and serves the devices below: it could
relay for them and it could not talk to them, and a subnet gateway that cannot talk to
the devices it routes for is not a gateway.

That is what decides how an operator carves sub-realms up — not guardian policy, and
not preference. It belongs in the deployment documentation as a rule, stated early,
because an operator who designs the tree first and reads this second has to start over.

### `pathLen` is the bound, and most guardians have none to spend

`pathLen` is not in the credential. It is implied by `tier`
(`traveller/api/src/guardian/guardian.tier.ts:61-70`):

| tier | `pathLen` | Can create sub-realms? |
|---|---|---|
| tier0 | 0 | No — and the delegation is expired on arrival by design |
| tier1 | 0 | **No** |
| tier2 | 1 | One level |
| tier3 | 2 | Two levels |

**A tier1 guardian cannot create a sub-realm at all**, and that is the ordinary case
rather than an edge one. Guardian must say so before an operator designs a tree it
cannot build — at ingestion, in the UI, and in the deployment doc.

It must also read the bound from the **chain** rather than from `tier`.
`InspectCredential` returns the verified chain and the signed `pathLen`; `tier` is a
number in a JSON document guardian was handed, and it is not the number anchor will
enforce. Treat it as corroboration and log a mismatch loudly — a disagreement between
the two means the artifact and the signature disagree, which is worth knowing.

Depth budget, for the record: `genesis → ghost-alpha → guardian → sub-realm → anchor`
is four links of anchor's `MaxChainDepth` of eight, and every link costs one ML-DSA
verification on every connection.

---

## 4. The observability gap

Guardian has no collector, no metrics store, no dashboards and no per-node state.
`KC_METRICS_ENABLED: "true"` on the Keycloak service is the entire current surface,
and nothing scrapes it.

That was defensible while NATS was the fabric — a node's health was visible as a
connection on a server the operator ran, and `/connz` answered "who is here". Under
the tree there is no such server. A node is up or down and nothing in the deployment
knows which.

anchor implements both halves of the answer, and they are different mechanisms with
different properties. This is the part most likely to be described wrongly, so it is
tabulated rather than summarised.

| | **In-band telemetry** | **OTLP export** |
|---|---|---|
| What | one anchor asks a *peer* for its own report | `anchord` ships metrics, traces and logs to a collector |
| Carries | uptime, peers known, connections, reachability, MTU, routes, taints. **Never** the peer list, never events, nothing about traffic carried for others | the `anchor_*` metrics, control-plane gRPC spans, daemon logs |
| Path | over the overlay | over the **IP network**, straight out of the daemon |
| Gate | `MayCollectTelemetryFrom` (same-or-above) **and** proof of the operator's telemetry secret | none from the realm policy; the operator configures it |
| Reaches | anything at or below the asker, on one line of descent | wherever the endpoint points |

### The privacy claim, stated narrowly because the wide one is false

It is tempting to write that the genesis tier cannot surveil the realms beneath it.
Of traffic, that is true and it is enforced: a genesis node relays a sub-realm's
circuits without being able to read them or send any, and the onion hides the
destination from the relay.

Of *operational* metrics it is false, and the reason is structural rather than a
configuration mistake: **OTLP export leaves the daemon over the IP network and the
realm policy never sees it.** anchor's own proto calls Observability "the one
interface here that tells the daemon to dial an arbitrary network address and ship it
this realm's operational detail."

The true, narrower claim, and the one that goes in the documentation:

> A genesis node carries a sub-realm's traffic without being able to read it or send
> any, and in-band telemetry additionally requires the operator's own secret. What
> the operator learns about a sub-realm through OTLP is whatever that sub-realm's
> nodes are configured to export — which the operator configured, because the
> operator commissioned them.

That is honest, and it is also fine: there is one operator here. The claim would only
be a problem in a multi-tenant guardian, which this is not.

### Reachability decides the topology

A sub-realm node **cannot reach a guardian-realm collector over the overlay**. Same
rule again — the collector would be an anchor in the realm above, and data is
same-realm-only.

**Option A, taken: publish the OTLP endpoint on the IP network, beside the guardian
API.** Nodes already reach guardian over HTTPS to renew, so this adds a port to a
host they must already reach and no new reachability requirement at all.

**Option B, documented as the alternative: one collector node per sub-realm**,
forwarding upward over the IP network. It is worth it when sub-realm nodes have no
route to guardian's OTLP endpoint but do have one to each other — a field deployment
behind a single uplink, typically — and it costs one more machine per sub-realm and a
second place to configure retention.

### Candidates

Judged on licence first, because that has already disqualified a component here.

| Candidate | Licence | Why not |
|---|---|---|
| **OpenTelemetry Collector** | Apache 2.0, CNCF | **chosen** — receives OTLP/gRPC, terminates TLS, authenticates per node |
| **Prometheus** | Apache 2.0, CNCF graduated | **chosen** — stores the `anchor_*` metrics under their own names |
| **Grafana** | **Relicensed Apache 2.0 → AGPLv3 in 2021** | AGPL's network clause is restricted or prohibited in much defence procurement — the same argument that rejected Zitadel |
| **Loki** | **AGPLv3** | Same. Also a second store for logs the daemon already ships to the host's journal |
| **Tempo** | **AGPLv3** | Same |
| Jaeger | Apache 2.0, CNCF graduated | Fine, and not now: it stores control-plane gRPC spans that operators rarely read, for a third container and a third retention policy |
| VictoriaMetrics | Apache 2.0 | Better retention and disk behaviour at fleet scale, and a real candidate if a deployment outgrows Prometheus. Smaller accreditation track record, and its own operational idiom to learn |
| Perses | Apache 2.0, CNCF sandbox | A genuine dashboard product, and a fourth container with a second UI to authenticate and accredit. Guardian's own app has to exist anyway |

**Grafana, Loki and Tempo are named here so that nobody re-proposes them.** The
argument is not a preference: `architecture.md:42` already rejected Zitadel for
exactly this, and the paragraph beneath it — that a permissive licence held by one
company can change — applies to Grafana Labs as precisely as it applied to Zitadel.

So: **OpenTelemetry Collector + Prometheus, rendered by guardian's own app.** Three
fewer containers than the obvious stack, all Apache-2.0, all air-gap installable as
images, and no second thing to log in to.

### Collector authentication

`ExportConfig.headers` is how a node identifies itself, and **anything in there is a
credential**. Per-node rather than per-realm, because per-realm makes revoking one
machine mean rotating every machine in its realm — and rotation means restarting each
of them, since the export block is start-time configuration.

Implemented with the collector's `basicauthextension` against an htpasswd file
guardian regenerates on every commission and revoke: username is the node id, password
is a **separate** sealed per-node secret. Separate from the renewal secret
deliberately: the collector is the edge-facing service that every node in the fleet
talks to, and a compromise of it must not yield credentials that mint anchor chains.

The `anchor_*` metric names are carried through **unchanged**, so the
OTLP-to-Prometheus mapping is the identity and anchor's own documentation describes
what an operator is looking at. (A note for whoever counts them: `docs/observability.md`
says fifty-one, `docs/operations.md` says fifty-six, and `internal/.../metrics.go`
defines sixty-six. Do not assert a number.)

---

## 5. What conflux assumes today

Conflux is built around one issuer and one realm, and says so in its own
documentation rather than merely implying it. `docs/credentials.md`: *"`POST
https://api.veilnet.com.au/ghosts/alpha` takes no body, needs no account, and returns
a base64 anchor manifest… There is no sign-up, no session and no record. That is the
product rather than an omission — the free tier is free *of* us, not merely free of
charge."*

Enumerated, with what §7 of the brief must loosen:

| Assumption | Where | Loosen? |
|---|---|---|
| Enrolment is one unauthenticated POST to `/ghosts/alpha` | `enrol/client.go:33`, `Enrol()` | **No.** Guardian serves no enrolment endpoint; the seeded-manifest path replaces it |
| Renewal is unauthenticated | `client.go:163-220` — `Renew()` sends `{"anchorId": …}` and **no header** | **Yes**, and it is the whole of §7.1 |
| `renewalAuth` exists and is ignored | listed among "fields conflux has no opinion about", `manifest.go:34`; present in the fixture at `manifest_test.go:28` | **Yes** — read it, honour two modes, refuse a third |
| The renewal URL defaults to `<base>/ghosts/alpha/renew` | `client.go:34` | **No** — and this is exactly why guardian must always emit `renewalUrl`. A guardian that omits it sends its own nodes to a ghost route on its own host |
| `renewalUrl`'s host must equal `apiBaseUrl`'s | `sameHostAsBase`, `client.go:355` | **No.** This is the check that stops a stored field redirecting a POST, and the import verb must not defeat it by deriving one from the other |
| Enrolment happens exactly once, only when `manifest.b64` is absent | `daemon/bringup.go` `credential()`, on `fs.ErrNotExist` | **No** — and the import verb must not become the loophole |
| A failed renewal never falls back to enrolling | `renewInPlace`, `bringup.go:162` | **No.** *"Enrolling again draws a different identity, a different AnchorID and a different overlay address, and orphans every peer that had the old one"* |
| Nothing is stored server-side | `docs/credentials.md` | Guardian's model is the opposite, and both accounts must stay true of their own deployment |
| The manifest round-trips unknown fields | `Manifest{raw map[string]json.RawMessage}`, `manifest.go:38` | **No** — and it is what lets guardian add fields at all |
| Export is not conflux's | `export` is absent from `verbs()`, so it reaches `anchorctl` | **Yes**, §8: an RPC-set export dies with the daemon |
| `ipv4` is operator-set in `conflux.json` | `config.go:72` | Seeded once at import (§6 of the plan) |

Two corrections to the brief while here. **`EXPORT_SOURCE_RPC` appears nowhere in
conflux** — `export` has no conflux code at all. And the verb map has **twelve**
entries, not nine; the counts in `docs/commands.md:3`, `README.md`, `cli.go:36` and
`help.go:28` already disagree with each other by three different numbers, which is
worth fixing in the same commit that adds a thirteenth.

---

## 6. What guardian needs from anchor at runtime

**Not what the brief assumes.** Guardian does not shell out to `anchorctl`.

Traveller's `api/src/anchor/` is the worked answer and it is a gRPC client:
`anchor.daemon.ts` spawns `anchord -socket … -token-file …` as a supervised child,
`anchor.client.ts` holds one channel and four service stubs over that Unix socket,
and the generated TypeScript lives in `api/src/anchor/gen/anchor/v1/` — committed,
516 KB, regenerated by `scripts/proto-{gen,sync,check}.mjs`.

`anchorctl` needs the same daemon anyway: `-socket`/`ANCHOR_SOCKET` is on *every*
credential subcommand, including `keygen`, `issue` and `mint-anchor`. There is no
argv-only mode to prefer. anchor's own `cmd/anchorctl/main.go` says the tool is a
client of the same contract — *"anything anchorctl cannot express is a gap in the
gRPC interface rather than a missing flag."*

So guardian ports `AnchorDaemon` and `AnchorClient`, takes the generated stubs, and
adds `@grpc/grpc-js`, `@bufbuild/protobuf` and `ts-proto`.

### The daemon guardian runs is a signer, not an anchor

`anchord` has two relevant switches: `-allow-credentials` (default on, serves the
service that issues realm and anchor credentials) and `-allow-observability`. An
anchor only exists once something calls `Start` over the socket.

**Guardian never calls `Start`.** Its daemon signs and nothing else: no UDP listener,
no realm membership, no peers, no presence in any tree. Traveller's does join — its
compose publishes `4700/udp` — because traveller *is* the top of the tree and has to
be dialable. Guardian has no such need: nodes reach it over HTTPS, and telemetry
arrives by OTLP over IP.

The cost of that choice, stated: guardian cannot use in-band telemetry
(`CollectTelemetry`, `ListChildren`), because both need a connection to the anchor
being asked. Option A above is what makes that acceptable, and the decision is
reversible — starting the daemon later adds a listener and a bootstrap requirement
and changes nothing already built.

Also worth recording, because it cost traveller a bug: `ListChildren` is **one link
only**. Two levels down it returns nothing. Anything that wants the whole subtree
walks `ListPeers` and tests the realm path prefix.

### Getting the binaries in, and what it costs the two stories

Traveller's `api/Dockerfile` is the pattern, and it is more careful than it looks:

- A named build context, `additional_contexts: anchorbin: ./bin`, rather than widening
  the primary context to the repository root — which would sweep `./secrets` into
  every build upload.
- Two build-time proofs. `anchord -h | grep -q -- '-socket'`, so a binary that cannot
  run here fails at build rather than presenting as a supervisor that cannot spawn its
  daemon. And `anchorctl -h` must **not** have a `root` command, because the
  unrestricted `anchoradmin` renamed to `anchorctl` would ship a realm-root minting
  tool to every guardian — "the one mistake with no way back".
- Installed root-owned `0755`, so the process that supervises the daemon cannot
  rewrite it. An RCE in the API otherwise gets a persistent foothold for free.

Guardian takes all three. It installs `anchord` because it needs it, and `anchorctl`
because an operator inside the container debugging a chain wants it and the lockdown
assertion is worth having either way.

**The air-gap story is unchanged and slightly improved.** Binaries arrive as files in
`./bin` and are baked into an image; an air-gapped site loads images. There is no
fetch on the deployment host, which was already the rule. The connected alternative
is new and is a genuine improvement: the credential's `release` block carries
`manifestUrl`, a `pin`, and a `sha256` per binary, so a connected guardian can fetch
and verify its own. `pin` is the genesis realm id compiled into every `anchord` we
ship — a stack finding it different from the realm its own delegation descends from
has been handed binaries for another tree and must refuse before starting anything.

**The FIPS story takes a real hit, and it is the largest single change in this
document.** The `node-fips` base is Node linked against a validated OpenSSL. `anchord`
is a **Go** binary. Its crypto is Go's, and its signature algorithm is ML-DSA.

That is not a footnote. Two existing exceptions disappear with NATS —
`compliance.md` gap 6 (Ed25519 through `@nats-io/nkeys`) and gap 7 (no audit of
admissions) — and one larger one arrives:

> ML-DSA is approved as an algorithm under FIPS 204. anchor's implementation of it is
> not a validated module, and it does not run inside one: `anchord` is a statically
> linked Go binary and the image's validated OpenSSL is Node's, not its.

It is the same shape as the exception it replaces — approved algorithm, unvalidated
implementation — and it is larger, because these signatures are what admit a machine
to a realm rather than what authenticates a transport session. It cannot be contained
the way gap 6 was ("the transport underneath remains TLS through the validated
provider"), because here the signature *is* the control.

What contains it instead: the algorithm is FIPS 204; the implementation is an upstream
release rather than a local fork; the key material is sealed at rest with AES-256-GCM
through the validated provider; and the alternative — reimplementing ML-DSA to route
through OpenSSL — would swap a reviewed implementation for a bespoke one against the
mechanism the whole overlay's authentication rests on. That is a worse position on
every axis but this one, which is the argument gap 6 already makes and which survives
intact.

**Ask an accreditor about this early.** It is the one item in the stack where the
answer genuinely might be no.

---

## 7. Network posture

Today: Keycloak and the BFF are published to the host; the API is not, and
`compliance.md`'s AC-6 row cites "API not published to host" as an implemented
control.

After: **guardian's API is a published, internet-facing listener.** It has to be.
Provisioning, renewal and telemetry are all inbound calls from deployed machines, and
a node in the field renewing a credential that has already expired has no other route
— it cannot come in over the overlay, because an already-cut fleet's every reachable
peer is equally stale.

What moves to `guardian-edge`:

| | Port | Why |
|---|---|---|
| API | 443 | node renewal (`POST /nodes/:id/credential`) and the operator UI's backend |
| OTLP/gRPC | 4317 | `anchord` export, TLS, per-node credentials in headers |

What stays on `guardian-internal`: Postgres, and the `anchord` Unix socket, which is
not a network listener at all.

**Genesis-node UDP listeners are not guardian's.** They are on the operator's own
machines, wherever those are. Guardian records a `publicAddr` for each and hands it
out as the bootstrap list; it does not carry the traffic and opens no port for it.
Worth stating explicitly because the brief groups the three together, and conflating
them would put a data-plane listener on the control plane.

### What it costs the compliance story

The AC-6 row loses one of its three clauses and has to be rewritten rather than left
standing. Two controls get harder and both should be recorded as such:

- **SC-7 (boundary protection).** The attack surface reachable from an untrusted
  network goes from one BFF to a BFF, an API and a collector. The API's authenticated
  surface is a JWT resource server plus exactly one `@Public()` machine route; the
  collector's is an OTLP receiver behind per-node credentials. Both are narrow and
  neither is zero.
- **SC-8 (transmission confidentiality).** Unchanged in kind and wider in scope. The
  known gap — `app → api` over plaintext HTTP on the internal network — is untouched
  by any of this and stays recorded.

One control gets easier. The old gap 7 — an admission recorded as one timestamp with
no record of which address, which server, or from where — disappears, because there is
no admission event. What replaces it is a commissioning record and a renewal record,
both carrying the Keycloak subject or the node id, and both durable.

---

## 8. Risks and open questions

**1. `pathLen` 0 is the common case.** Most guardians will be tier1 and will not be
able to create a sub-realm. Everything in this design that says "sub-realm" degrades
to "the guardian realm only" for them, and the genesis/member distinction collapses.
Guardian must handle that as a supported configuration rather than an error state, and
must say so at ingestion. *Open:* whether a tier1 guardian should be offered the
single-realm arrangement in the UI at all, or told to upgrade.

**2. The renewal response carries a `link` guardian cannot install.**
`renewDelegation` returns `chain` **and** `link` — the renewed edge alone, for
installing on one running anchor so it spreads by gossip. Guardian has no running
anchor. The plan is to store `chain` and ignore `link`, relying on each node's own
renewal to carry the fresher delegation in its new chain; that works because node
credentials are clamped to the sub-realm delegation guardian itself keeps fresh, so
every node returns on a schedule guardian controls. *Risk:* a node switched off for
longer than its window comes back with a stale chain and renews immediately, which is
fine — but a node switched off for longer than *guardian's* delegation window comes
back cut from us until it renews, and renewal is an HTTPS call rather than an overlay
one, so it recovers. This is believed sound and is worth a test.

**3. Credential lifetime is capped at 90 days by the daemon** (`MaxCredLifetime`),
and an absent `not_after` is refused. Several doc comments in both reference repos
still say the cap was removed. Guardian must pick a window inside 90 and not rely on
the prose.

**4. The telemetry secret cannot be rotated.** It is start-time configuration with no
`renew`, so a second value means restarting every node that has to answer, and the
only symptom of getting it wrong is a fleet that silently reports nothing. It is
created once, enforced by a unique constraint rather than by a code path that
remembers.

**5. `app/` is a scaffold.** Per-node state in guardian's own UI means building the
BFF's auth callback, session handling and first pages. That is real work and it is not
a refinement of something existing.

**6. The database is reset, not migrated.** One bootstrap migration, regenerated in
place, means a rewritten `0000` has a new hash in `__drizzle_migrations` and will be
applied over tables that already exist and fail. Guardian is pre-release and this is
the right call, but it must be stated in `deployment.md` in as many words — an
operator should not discover it during an accreditation.

**7. Ship order is load-bearing.** Conflux must carry `renewalAuth` and the import
verb before guardian issues manifests that depend on them. A guardian-issued manifest
presented to today's conflux is refused, and there is no way to install one at all.

**8. Not asked, and worth asking.** anchor's `mint-anchor` writes an anchor manifest
but has no `-ipv4` and no export block — guardian appends both. If anchor grew them,
guardian would stop post-processing a document anchor produced. Neither repo is
writable here, so this is recorded rather than done.

---

## Related

- [architecture.md](architecture.md) — the stack, and what each piece was chosen against
- [compliance.md](compliance.md) — control mapping and the gap register
- [fips.md](fips.md) — what is and is not inside a validated module
