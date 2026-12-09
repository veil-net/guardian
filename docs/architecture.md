# Architecture

Guardian is a self-hosted control plane deployed as a Docker Compose stack. It
is built to be deployable into defence and government environments under US DoD,
Australian ISM, and UK NCSC baselines simultaneously, using only permissively
licensed open-source components with no paid tier anywhere in the stack.

## The stack

```
[ host: FIPS mode, encrypted volumes, PKI, time sync, log sink ]
│                                          (deployer's responsibility)
├── keycloak     26.8.2, upstream + BC-FIPS jars, --fips-mode=strict
│                OIDC issuer, x509 CAC/PIV, brokered or standalone Keycloak realm;
│                its sign-in page carries the profile's AC-8 notice
├── postgres     18.7 stock + pgaudit + pgcrypto, TLS enforced
├── api          NestJS 12 — OIDC resource server; overlay realms and nodes;
│   │            the post-quantum inventory, from the collector's observed flows;
│   │            certificate authorities, made and checked by conflux cert
│   ├── anchord  supervised child, gRPC over a 0600 Unix socket. Signs, and
│   │            hosts no anchor: no UDP listener, no membership, no peers
│   └── admin    one more anchord per realm, made with the realm, Credentials
│       node     off, hosting an anchor that orders each member's report and
│                is given block, taint or subnets for one operator's action;
│                outbound UDP to this guardian's genesis nodes only
├── app          Next.js 16 BFF — auth code + PKCE, httpOnly cookies
├── mcp          NestJS 12 — always-on stateless MCP Streamable HTTP wrapper over the API
├── collector    OpenTelemetry Collector (contrib) — OTLP/gRPC 4317, one
│                credential per node; observed flows on to the api
├── prometheus   the anchor_* metrics, under anchor's own names
└── caddy        TLS on 443, the one published port, routing by path
```

Eight services. Two networks: `guardian-internal` (`internal: true`, carrying
Postgres and Prometheus, with no route off the host) and `guardian-edge`. `mcp`
joins `guardian-edge` alone — it has no direct access to Postgres, Prometheus,
`guardian_seal_key`, or `anchord`, and calls only the API's HTTP surface and
Keycloak's token endpoint.

**One port is published: caddy's 443**, and everything reachable from the network
is behind it, by path — the console, Keycloak at `/auth`, the MCP server at
`/mcp` ([mcp.md](mcp.md)), the node renewal
route, each certificate authority's revocation lists and CA certificates at
`/ca/`, and the collector's OTLP endpoint. The renewal route has to be reachable,
because every node this deployment commissions renews over it, and a node
whose credential has already expired has no other route in: anchor will not start
on an expired credential, so the node has no overlay to come over. The
collector is reachable for the same reason. What that costs is set out in
[compliance.md](compliance.md); what contains it is that the API's
unauthenticated surface is two health probes, exactly one node route, which
authenticates in its service against a sealed per-node secret, and the
authorities' distribution point, which serves files published by design (a CRL
and a CA certificate, read from the database and never signed on request). The route the
collector hands observed flows to is not among them: caddy does not forward it,
and it takes a bearer only the collector and the API are given.

Peer connectivity is not this stack's job. anchor does its own NAT traversal and
relaying, and the relaying is done by the operator's **own** genesis nodes rather
than by anything here — which is the point of the tier. The stack's one presence on
the overlay is its **admin nodes**, one per realm, which dial out to those genesis
nodes, carry no data and relay for nobody: they exist to ask each member how it is,
and to act on one when an operator asks — a block, a move to other compartments, a
change to the networks it serves — holding the power that needs for ten minutes.
With `GUARDIAN_CONSOLE_CONTROL=off` they act on nobody, and an operator acts from
conflux on a machine of their own instead, with a fixed-term control manifest this
API mints and hands over once.
See [overlay.md](overlay.md) and [observability.md](observability.md).

## Component choices, and what they were chosen against

### Identity: Keycloak

| Candidate | Licence | Why not |
|---|---|---|
| **Keycloak** | Apache 2.0, CNCF incubating | **chosen** |
| Authentik | MIT core + **separate enterprise licence** for advanced features | Feature gating is a commercial limitation |
| Zitadel | **Relicensed Apache 2.0 → AGPL-3.0 in 2025** | AGPL's network clause is restricted or prohibited in much defence procurement |
| Ory Kratos | Apache 2.0 | No OIDC provider (needs Hydra), no admin UI, more assembly |
| Roll our own in Nest | — | Locally-held credentials fail centralised-identity requirements; every line becomes something to document, pen-test, and defend |

Zitadel's 2025 relicensing is the argument for CNCF governance rather than a
single-vendor project: it is a live demonstration that a permissive licence held
by one company can change. Red Hat sells *support* for Keycloak, not features,
and the upstream build has no gated functionality.

Keycloak also brings audit logging, brokering, and x509 smartcard support that
would otherwise be ours to build and evidence.

### Database: stock PostgreSQL

MongoDB was the original intent and is not viable here. Community MongoDB has no
encryption at rest, no audit logging, and no LDAP — all Enterprise-only — and the
DISA STIG covers *MongoDB Enterprise Advanced*, a commercial licence. Percona
Server for MongoDB satisfies the licensing but has no STIG of its own.

Keycloak requires a relational store regardless (it is JPA/Hibernate; no document
database is supported), and has stated it is narrowing to PostgreSQL and
CockroachDB while phasing out MySQL, MariaDB, SQL Server, and Oracle. Running
Mongo *alongside* the mandatory Postgres would mean two hardening baselines, two
audit pipelines, two CVE feeds, and two backup procedures — roughly double the
database portion of an accreditation, for a control plane whose data is
relational anyway.

Where document flexibility is genuinely wanted, use **JSONB with GIN indexes**
inside the database already present.

**Stock, not a fork.** An earlier iteration of this design specified Percona
Server for PostgreSQL for `pg_tde` transparent data encryption. That was
over-engineering: encryption at rest is normally satisfied at the OS layer with
LUKS/dm-crypt, which runs through the kernel's validated crypto module. Adopting
`pg_tde` would mean running a forked server (Percona describe the fork as
temporary pending upstreaming), tracking Percona's patch cadence instead of
upstream's, and muddying the applicability of the Crunchy Data PostgreSQL STIG —
which is written against community PostgreSQL — for a control satisfiable
elsewhere.

The residual case — the few fields that genuinely need protection from a
privileged OS reader, which volume encryption does not give — is the API's
rather than the database's: it seals the realm roots, every identity seed,
bearer and secret, node compartments and the move each node holds, the CA
passphrases and the evidence signing keys with AES-256-GCM before they reach
Postgres
(`api/src/crypto/seal.ts`), under a key Postgres never holds, each for its own
row and column, so a value copied elsewhere in the database does not open. `pgcrypto` is
installed, and nothing calls it.

Percona would only become correct if an accreditor rules **in writing** that
LUKS is insufficient and database-level TDE is required. Ask that question early;
do not assume the answer is yes.

### Records: any period, a page at a time

Every log guardian keeps -- account, control and certificate events, and renewal
attempts -- is read the same way (`api/src/common/paging.ts`, `csv.ts`):

| Route | Role |
|---|---|
| `GET /accounts/events`, `GET /accounts/events.csv` | auditor |
| `GET /service-accounts/events` | auditor |
| `GET /realms/:realmId/control-events`, `GET /realms/:realmId/control-events.csv` -- every node's; the record, also one node's with `?node=` | manager / auditor / admin |
| `GET /control-events`, `GET /control-events.csv` -- every realm's, archived realms' included, each action naming its realm (the file, by name) | auditor / admin |
| `GET /pki/events`, `GET /pki/events.csv` | auditor / admin |
| `GET /realms/:realmId/renewals/history`, `GET /realms/:realmId/renewals/history.csv` -- every node's, or one node's with `?node=` | manager / auditor / admin |
| `GET /audit/sign-ins`, `GET /audit/keycloak-changes`, and their `.csv` -- Keycloak's records as guardian keeps them ([identity](identity.md#keycloaks-own-records)) | auditor |

- **Any period.** `?from` (inclusive) and `?to` (exclusive) are ISO 8601 instants;
  either may be left open, and one that runs backwards is refused, not emptied.
- **A page at a time.** A page is `{ items, next }`, newest first by `(at, id)`, up to
  `?limit` rows (100 by default, 1,000 at most). `next` is an opaque cursor naming the
  page's last row; passed back as `?cursor`, the next page carries on from that row, so
  rows written meanwhile neither repeat nor shift it. The `at` columns hold milliseconds,
  what the cursor carries, so it names its row exactly. The record across realms reads
  each realm's page through its own index, laterally, and keeps the newest of them all,
  so its cursor is the same `(at, id)` whichever realm its last row is in.
- **The whole period as a file.** The `.csv` beside each route takes the same range and
  streams every row in it, newest first, from one read-only snapshot
  (`REPEATABLE READ`), so a long export is one consistent picture however much is written
  while it runs. It is read a thousand rows at a time and paused while the client is slow;
  a client that goes away stops the read, and a read that fails part way ends the response
  without its last chunk, so the file is seen to be cut short rather than taken as whole. A
  client that takes nothing for a minute is cut short the same way and the transaction
  ended, so its connection goes back to the pool well before Postgres would end it under the
  API (`idle_in_transaction_session_timeout`, five minutes). A connection that fails while
  it is lent out, with no query running, is logged rather than thrown (`guardPool` in
  `database.module.ts`). A read that fails before the first byte answers 503, with none of
  the file's headers.
  A field that a spreadsheet would run as a formula is quoted with a leading `'`.
- **The last day at a glance.** `GET /realms/:realmId/renewals` (manager / auditor / admin) is not a log but
  one object: `hours`, the last 24 hours an hour at a time, oldest first, each with how many
  renewals were `renewed` and `refused`, counted in Postgres over the realm's index, so a
  revoked node retrying every minute counts as every attempt it made; `lastRefusal`, the
  latest refusal in those hours, or null; `latest`, each node's latest attempt, newest
  first; and `counts`, every node's attempts ever by node id, revoked nodes' included and
  a node with none as 0, each counted over the node's own index no further than 1,000, so
  a count of 1,000 means at least that many and a retrying revoked node stays cheap. The
  console's figures and badges read it, and a node sheet's Renewals tab its count; its
  Renewals page reads the history.

### Telemetry: OpenTelemetry Collector + Prometheus

The full table, and why **Grafana, Loki and Tempo are disqualified by the same
argument that rejected Zitadel above**, is in
[observability.md](observability.md#what-was-chosen-and-what-it-was-chosen-against).
It is worth naming here because the obvious stack for this job is all three, and
all three are AGPLv3.

### Application layer: NestJS + Next.js

The API is an OIDC resource server. It validates JWTs against Keycloak's JWKS and
reads claims. It hashes no passwords and stores no user credentials — Keycloak
owns all of that. Its People page changes people through Keycloak's admin API,
as the `guardian-accounts` service account, and the one password the API ever
handles is a temporary one it generates, answers once and keeps nowhere
([identity.md](identity.md#accounts-in-the-console)).

**Its own cryptographic surface is still small**: TLS, JWT signature
verification, AES-256-GCM sealing of the handful of secrets it holds at rest, and
signing evidence packs' manifests with ECDSA P-384, and ML-DSA-87 where the
runtime has it ([audit.md](audit.md#evidence-packs)). The certificate
authorities' keys are used by `conflux cert`, not by Node.
What is not small is the daemon beside it. `anchord` signs realm and anchor
credentials with ML-DSA, in Go, outside the validated OpenSSL this image links
Node against — and that is the largest exception in the register. It cannot be
argued down the way a session-authentication exception can, because these
signatures are what admit a node to a realm rather than what authenticate a
transport session. See [fips.md](fips.md).

The API drives that daemon over gRPC rather than by running `anchorctl`, and
there was no choice to make: every `anchorctl` credential subcommand takes
`-socket`, because `anchorctl` is itself a client of the same interface.

Persistence is **Drizzle**: the schema is TypeScript, the one migration it
generates is plain SQL, and both are committed. That pairing is the reason for
the choice — an accreditation reviewer reads the SQL that will run rather than
trusting a generator, and a drift between the two files is a review finding
rather than a mystery. The Postgres-specific work the schema leans on —
`cidr`/`inet` columns and partial indexes over active rows — is plain SQL in
the generated migration, which is what a reviewer reads.

The frontend is a backend-for-frontend: it terminates the authorization-code +
PKCE flow server-side and keeps the session in an httpOnly cookie. Tokens never
reach client JavaScript. This is both a security property and a practical
necessity — Next.js server components cannot read `localStorage`.

Protect's network map is drawn in WebGL with plain **three.js**, not a React
renderer for it: one render loop that runs only while the map can be seen,
its labels and cards the page's own elements over the canvas, and
@react-three/fiber's scheduler and its ~150 KB buy nothing for that. three is a chunk of its own, about 0.6 MB, that only Protect's
overview fetches, and only once the browser has shown it can draw WebGL2. It
ships inside the console, so an offline deployment fetches nothing from
outside, and the labels are the page's own text, so no font is loaded either.
Without WebGL the map is the realm list it keeps behind List view.

## Licence position

| Component | Licence | Paid tier |
|---|---|---|
| Keycloak (upstream) | Apache 2.0 | No |
| BC-FIPS jars | MIT | No |
| OpenSSL + FIPS provider | Apache 2.0 | No |
| PostgreSQL | PostgreSQL | No |
| pgaudit / pgcrypto | PostgreSQL | No |
| NestJS / Next.js | MIT | No |
| three.js (the console's network view) | MIT | No |
| Drizzle ORM | Apache 2.0 | No |
| anchord / anchorctl | proprietary, ours | No |
| @grpc/grpc-js | Apache 2.0 | No |
| OpenTelemetry Collector (contrib) | Apache 2.0 | No |
| Prometheus | Apache 2.0 | No |
| Caddy | Apache 2.0 | No |
| Docker Engine + Compose | Apache 2.0 | No |

No copyleft, no feature gates, no forks, no paid tiers. Every component shipped
a release in 2026 and has either foundation governance or a named maintainer who
sells support rather than features.

Two things were explicitly rejected on licensing grounds:

- **Chainguard `node-fips`** — FIPS images are an enterprise tier.
- **Better Auth** — ships a telemetry dependency; a non-starter air-gapped,
  regardless of whether it defaults to off.

## Trust boundaries

```
browser ──TLS──> caddy ──http──> app (BFF) ──http, internal net──> api
                   │                                                │
                   ├──http──> mcp (guardian-edge only) ──http──────>│
                   │           └──TLS (internal CA)──> keycloak     │
                   └──TLS (internal CA)──> keycloak <──TLS(verify-full)──┘
                                  │
                                  └──TLS(verify-full)──> postgres

                                                 api ──unix 0600──> anchord
                                                       (signs; hosts no anchor)
                                                 api ──unix 0600──> admin node anchord ×realms
                                                       (no Credentials service)

admin node ──UDP, overlay (QUIC)──> genesis nodes ──> members
          outbound only; telemetry, taint and subnets orders and blocks, same realm only

node ──TLS, Bearer <nodeId>.<secret>──> caddy ──http──> api      renew a credential
node ──OTLP/gRPC, TLS, Basic per node──> caddy ──h2c──> collector ──internal──> prometheus
        TLS ends at caddy; the hops behind it are plaintext (compliance.md, gap 1)

anyone ──TLS, no session──> caddy ──http──> api      GET /ca/<authority>/{ca.crl,root.crl,chain.pem,root.pem}
        each certificate authority's lists and CA certificates, read from the
        database; the distribution point every certificate names (certificates.md)

api ──conflux cert probe, TLS──> any endpoint the operators watch
        a handshake every six hours, nothing sent after it

collector ──http, compose network, Bearer inventory_token──> api ──> postgres
        observed flows, OTLP/HTTP JSON on POST /otlp/v1/logs: the post-quantum
        inventory. caddy does not forward it; the collector is its only caller

api  ──TLS, Bearer <guardianId>.<secret>──> whoever delegated this realm
        renewal, off the overlay, and it is allowed to fail
api  ──HTTPS──> GitHub (api.github.com, github.com and its release files)
        conflux's newest release of the image's channel, hourly; allowed to fail,
        and off with GUARDIAN_CONFLUX_UPDATES=off
api  ──TLS (internal CA), client_credentials──> keycloak admin API
        people, as guardian-accounts: four realm-management roles and the
        kc-admin-api scope, no more; MCP service accounts, as
        guardian-service-accounts: manage-clients/view-users/manage-users,
        prefix-fenced to guardian-sa-* clients
```

- Postgres accepts **only** `hostssl` with SCRAM-SHA-256; plaintext network
  connections are explicitly rejected in `pg_hba.conf` rather than left to an
  implicit deny, so refusals appear in the audit log.
- Keycloak reaches Postgres with `sslmode=verify-full` against the internal CA.
- The API and BFF trust the internal CA via `NODE_EXTRA_CA_CERTS`.
- **A node holds a durable credential.** It is admitted by a signature chain
  anchor checks at every handshake rather than by this API answering a callout
  per connection, so the isolation boundary is the overlay realm and anchor
  enforces it per frame. Two sub-realms are separated by something that does not
  depend on a client following a naming convention.
- **Revocation is refusing to renew.** Nothing is pushed and there is no list to
  distribute, so revocation takes effect when the current credential expires. It is slower
  than a callout that could refuse the next connection, and that trade is stated
  rather than hidden.
- **The daemon's socket is the trust boundary that matters inside the API
  container.** It is `0600` in a `0700` directory with a bearer token regenerated
  on every spawn, and the binaries it runs are root-owned and not writable by the
  uid that supervises them — a supervisor that could rewrite its own daemon hands
  an RCE a persistent foothold for free.
- **The outbound calls off the overlay are allowed to fail.** The conflux updater's
  leaves the release running as it is. A delegation that lapses cuts
  this tree from the one above: existing anchors keep exchanging data within
  their sub-realms and revocation and telemetry continue, while new
  commissioning, delegation and credential renewal beneath the expired link
  pause (`anchor` `realm.CanIssue`) until a fresh delegation is adopted.

### Known gap

The `app → api` hop runs over HTTP on the internal Docker network. Full mTLS
between the Node services requires application code changes (HTTPS server
configuration and client certificate presentation in both NestJS and Next.js)
and is not implemented. On the internal network this is contained, but it is a
real gap against a strict reading of SC-8 and is recorded as such rather than
papered over. See [compliance.md](compliance.md#known-gaps).

## Related

- [compliance.md](compliance.md) — control mapping and known gaps
- [fips.md](fips.md) — how FIPS is achieved without a paid subscription
- [identity.md](identity.md) — brokered vs standalone, break-glass
- [deployment.md](deployment.md) — the host prerequisites contract
- [overlay.md](overlay.md) — the realm tree, the three tiers, and who renews what
- [observability.md](observability.md) — telemetry, and the claim that is narrower than it looks
- [mcp.md](mcp.md) — AI agent MCP server, service accounts, and sub-realm-scoped accounts
- [contracts/guardian-node.md](contracts/guardian-node.md) — the guardian/conflux exchange
