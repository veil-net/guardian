# Architecture

Guardian is a self-hosted control plane packaged as a Docker Compose stack for
defence and government environments targeting US DoD, Australian ISM, and UK
NCSC baselines. All infrastructure components use permissive open-source
licences (Apache 2.0, MIT, PostgreSQL) with no paid tiers, paired with VeilNet's
`anchord` and `anchorctl` overlay binaries.

## Stack topology

```
[ host: FIPS mode, encrypted volumes, PKI, time sync, log sink ]
│                                          (deployer's responsibility)
├── keycloak     26.8.4, upstream + BC-FIPS jars, --fips-mode=strict
│                OIDC issuer, x509 CAC/PIV, brokered or standalone Keycloak realm;
│                sign-in pages render the profile's AC-8 consent banner
├── postgres     18.7 stock + pgaudit + pgcrypto, TLS enforced
├── api          NestJS 12 — OIDC resource server; overlay realms and nodes;
│   │            post-quantum traffic inventory and flow store from collector records;
│   │            certificate authorities managed via conflux cert
│   ├── anchord  supervised child, gRPC over a 0600 Unix socket (signs credentials;
│   │            no UDP listener, no realm membership, no peers)
│   └── admin    one anchord per realm (credentials off): queries member telemetry
│       node     in-band and applies temporary 10-minute operator actions (blocks,
│                compartments, subnets); outbound UDP to genesis nodes only
├── app          Next.js 16 BFF — auth code + PKCE, httpOnly cookies
├── mcp          NestJS 12 — stateless MCP Streamable HTTP wrapper over the API
├── collector    OpenTelemetry Collector (contrib) — OTLP/gRPC 4317, per-node
│                credentials; forwards observed flows, probe summaries, refusals,
│                and `anchor.data.op` records to the API
├── prometheus   anchor_* metrics under anchor's native metric names
└── caddy        TLS termination on 443 (sole published port), path-based routing
```

The stack runs eight services across two Docker networks: `guardian-internal`
(`internal: true`, hosting PostgreSQL and Prometheus with no route off the host)
and `guardian-edge`. `mcp` attaches only to `guardian-edge` — it has no direct
access to PostgreSQL, Prometheus, `guardian_seal_key`, or `anchord`, and calls
only the API's HTTP surface and Keycloak's token endpoint.

**Caddy on port 443 is the only published port.** All external traffic routes by
path: the console at `/`, Keycloak at `/auth`, the MCP server at `/mcp`
([mcp.md](mcp.md)) and at the OAuth routes an AI client links a person's agent
through (`/.well-known/oauth-protected-resource[/*]`,
`/.well-known/oauth-authorization-server` and `/oauth/token`; the approval page,
`/oauth/authorize`, is the console's), node credential renewal (`POST /nodes/<id>/credential`),
public CA distribution endpoints (`/ca/<authority>/*`), and OTLP/gRPC telemetry.
The renewal endpoint must remain reachable because nodes with expired
credentials cannot join the overlay to renew over it. Security trade-offs are
documented in [compliance.md](compliance.md). The API marks five non-user
surfaces `@Public()`: health probes, the node renewal route (authenticated per
node against a sealed secret), public read-only CRL/CA certificate endpoints,
internal observed-flow ingestion (`POST /otlp/v1/logs`, not forwarded by Caddy,
authenticated by `secrets/inventory_token`), and inbound IdP connector routes
(`api/src/idp/idp-inbound.controller.ts`, not forwarded by Caddy, refused with
`503` when `GUARDIAN_IDP_CONNECTORS=off`).

Guardian does not handle peer NAT traversal or relaying; operator-hosted genesis
nodes perform relaying for sub-realms. The stack's only presence on the overlay
is one per-realm admin node (`anchord`), which dials outbound UDP to genesis
nodes (this Guardian's own, then the issuer's) to query member telemetry and
execute temporary 10-minute operator actions (blocks, compartment moves, subnet
changes). When `GUARDIAN_CONSOLE_CONTROL=off`, admin nodes never receive control
capabilities; operators instead download a short-lived CLI control manifest to
run actions from `conflux`. See
[overlay.md](overlay.md) and [observability.md](observability.md).

## Component choices

### Identity: Keycloak

| Candidate | Licence | Verdict |
|---|---|---|
| **Keycloak** | Apache 2.0, CNCF incubating | **Chosen** |
| Authentik | MIT core + separate enterprise licence | Feature gating conflicts with no-paid-tier requirement |
| Zitadel | Relicensed Apache 2.0 → AGPL-3.0 in 2025 | AGPL network clause is restricted in many defence environments |
| Ory Kratos | Apache 2.0 | No built-in OIDC provider (needs Hydra) or admin UI |
| Custom auth in NestJS | — | Fails centralized-identity requirements and expands audit scope |

CNCF governance reduces single-vendor relicensing risk: Red Hat sells support
for Keycloak, not gated features. Keycloak also provides built-in audit events,
OIDC brokering, and x509 smartcard support.

### Database: stock PostgreSQL

PostgreSQL was chosen over MongoDB because Community MongoDB lacks encryption
at rest, audit logging, and LDAP (all Enterprise-only), and the DISA STIG covers
only commercial MongoDB Enterprise Advanced. Keycloak also requires a relational
database and supports PostgreSQL as a primary backend. Running a single
PostgreSQL instance avoids maintaining two hardening baselines, audit pipelines,
CVE feeds, and backup procedures; JSONB with GIN indexes handles unstructured
fields where needed.

Guardian runs stock PostgreSQL rather than a fork such as Percona Server with
`pg_tde`. Encryption at rest is normally satisfied at the host volume layer
using LUKS/dm-crypt through the kernel's validated crypto module, keeping the
database aligned with upstream releases and the community PostgreSQL STIG.

For sensitive fields that should remain encrypted even against a privileged OS
or database reader, the API seals values at the application layer with
AES-256-GCM (`api/src/crypto/seal.ts`) using `guardian_seal_key` (which
PostgreSQL never sees). Sealed fields include realm roots, identity seeds,
tokens, node compartment assignments and pending moves, CA passphrases, and
evidence signing keys, each bound to its row and column via associated data so
ciphertext cannot be transplanted. `pgcrypto` is installed as an available
extension, though the API performs sealing in application code.

If an accreditor requires database-level TDE in writing in addition to volume
encryption, switching to Percona `pg_tde` is a deployment-level decision.

### Records: any period, a page at a time

All audit and operational logs (account, service-account, control, certificate,
Keycloak, and renewal events) share one pagination and CSV streaming contract
(`api/src/common/paging.ts`, `csv.ts`):

| Route | Allowed roles |
|---|---|
| `GET /accounts/events`, `GET /accounts/events.csv` | auditor |
| `GET /service-accounts/events` | auditor |
| `GET /realms/:realmId/control-events`, `.csv` (optional `?node=`) | manager / auditor / admin |
| `GET /control-events`, `.csv` (all realms, including archived) | auditor / admin |
| `GET /pki/events`, `GET /pki/events.csv` | auditor / admin |
| `GET /realms/:realmId/renewals/history`, `.csv` (optional `?node=`) | manager / auditor / admin |
| `GET /audit/sign-ins`, `GET /audit/keycloak-changes`, `.csv` ([identity](identity.md#keycloaks-own-records)) | auditor |

- **Time filtering:** `?from` (inclusive) and `?to` (exclusive) accept ISO 8601
  timestamps; either may be omitted, and reversed ranges (`from >= to`) return
  `400`.
- **Cursor pagination:** Responses return `{ items, next }` ordered newest first
  by `(at, id)` up to `?limit` rows (default 100, max 1,000). Passing `next` as
  `?cursor` resumes cleanly without duplicates or skipped rows during concurrent
  writes. Cross-realm queries use lateral index scans so the cursor format stays
  consistent across realms.
- **CSV streaming:** `.csv` routes stream matching rows from a single
  `REPEATABLE READ` snapshot in 1,000-row batches with backpressure. Mid-stream
  database errors abort the chunked response so clients detect truncation;
  clients idle for 60 seconds are disconnected cleanly before PostgreSQL's
  5-minute `idle_in_transaction_session_timeout`. Errors before the first byte
  return `503`. Values that spreadsheets could evaluate as formulas are prefixed
  with `'`.
- **24-hour renewal summary:** `GET /realms/:realmId/renewals` returns hourly
  `renewed`/`refused` counts over the last 24 hours, the latest refusal, the
  most recent attempt per node, and per-node attempt counts capped at 1,000 so
  retrying revoked nodes stay inexpensive to query.

### Telemetry: OpenTelemetry Collector + Prometheus

Grafana, Loki, and Tempo are excluded because they are licensed under AGPLv3.
See [observability.md](observability.md#what-was-chosen-and-what-it-was-chosen-against)
for the full telemetry component comparison.

### Application layer: NestJS + Next.js

The API is an OIDC resource server that validates Keycloak JWTs against JWKS
claims. It stores no user passwords: operator accounts are managed through
Keycloak's admin API (`guardian-accounts` service account), and temporary
passwords generated during account creation or reset are returned once and never
persisted ([identity.md](identity.md#accounts-in-the-console)).

Node's cryptographic surface is limited to four operations: TLS, JWT signature
verification, AES-256-GCM sealing of database secrets, and evidence-pack
manifest signing (ECDSA P-384, plus ML-DSA-87 when available; see
[audit.md](audit.md#evidence-packs)). CA key operations are performed by
`conflux cert`. Credential signing for overlay realms and nodes is performed by
the supervised Go daemon `anchord` using Go's `crypto/mldsa`, which sits
outside Node's OpenSSL FIPS provider; see [fips.md](fips.md). The API speaks to
`anchord` directly over gRPC (the same Unix socket interface `anchorctl` uses).

Database persistence uses **Drizzle ORM**: the schema is defined in TypeScript
and generates plain SQL migrations committed under `api/drizzle/`, allowing
reviewers to inspect the exact DDL applied at startup (including PostgreSQL
`cidr`/`inet` columns and partial indexes).

The web console (`app/`) is a Next.js BFF that handles the OIDC authorization
code + PKCE flow server-side and stores session IDs in httpOnly cookies so
tokens are never exposed to browser JavaScript.

The 3D network map uses plain **three.js** directly (no React renderer wrapper)
in a lazy-loaded ~0.6 MB bundle fetched only on WebGL2-capable browsers. All
assets ship inside the container with zero external network requests, and
non-WebGL browsers fall back to the standard list view.

## Licence position

| Component | Licence | Paid tier |
|---|---|---|
| Keycloak (upstream) | Apache 2.0 | No |
| BC-FIPS jars | MIT | No |
| OpenSSL + FIPS provider | Apache 2.0 | No |
| PostgreSQL | PostgreSQL | No |
| `pgaudit` / `pgcrypto` | PostgreSQL | No |
| NestJS / Next.js | MIT | No |
| `three.js` | MIT | No |
| Drizzle ORM | Apache 2.0 | No |
| `conflux` (embeds `anchord` / `anchorctl`) | Proprietary (VeilNet) | No |
| `@grpc/grpc-js` | Apache 2.0 | No |
| OpenTelemetry Collector (contrib) | Apache 2.0 | No |
| Prometheus | Apache 2.0 | No |
| Caddy (`caddy-ratelimit` module) | Apache 2.0 | No |
| Docker Engine + Compose | Apache 2.0 | No |

All third-party infrastructure components are permissively licensed, actively
maintained, and free of copyleft clauses or feature gates. Two evaluated options
were rejected on licensing or air-gap grounds:
- **Chainguard `node-fips`:** FIPS images require a paid enterprise tier.
- **Better Auth:** includes a telemetry dependency unsuitable for air-gapped
  deployments.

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
          outbound only; telemetry, taint/subnet orders, and blocks (same realm only)

node ──TLS, Bearer <nodeId>.<secret>──> caddy ──http──> api      renew credential
node ──OTLP/gRPC, TLS, Basic per node──> caddy ──h2c──> collector ──internal──> prometheus
        TLS terminates at caddy; internal hops are plaintext (compliance.md, gap 1)

anyone ──TLS, no session──> caddy ──http──> api      GET /ca/<authority>/{ca.crl,root.crl,chain.pem,root.pem}
        public CRLs and CA certificates read from Postgres (certificates.md)

api ──conflux cert probe, TLS──> watched endpoints
        periodic TLS handshake probe every 6 hours

collector ──http, compose network, Bearer inventory_token──> api ──> postgres
        observed flows, probe summaries and refusals (POST /otlp/v1/logs) for the
        flow store and the post-quantum inventory; not routed by caddy

api  ──TLS, Bearer <guardianId>.<secret>──> upstream delegation issuer
        delegation renewal off the overlay (optional; failures do not stop local operation)
api  ──HTTPS──> GitHub (api.github.com, github.com)
        hourly conflux release check on configured channel (disabled with GUARDIAN_CONFLUX_UPDATES=off)
api  ──TLS (internal CA), client_credentials──> keycloak admin API
        guardian-accounts (four realm-management roles, kc-admin-api scope) and
        guardian-service-accounts (manage-clients/view-users/manage-users, prefix-fenced to guardian-sa-*)
```

- PostgreSQL accepts only `hostssl` connections with SCRAM-SHA-256; plaintext
  connections are explicitly rejected in `pg_hba.conf` so refusals are logged.
- Keycloak connects to PostgreSQL with `sslmode=verify-full` against the
  internal CA; the API, MCP server, and BFF trust the internal CA via
  `NODE_EXTRA_CA_CERTS`.
- **Durable node credentials:** Nodes authenticate to peers using signed
  ML-DSA credential chains verified by `anchor` on every handshake, enforcing
  sub-realm isolation at the overlay frame layer without calling the API per
  connection.
- **Expiry-based revocation:** Revoking a node blocks renewal so access ends
  when its current credential expires (immediate isolation uses temporary admin
  blocks).
- **Signer isolation:** `anchord` listens on a `0600` Unix socket in a `0700`
  directory protected by a per-spawn bearer token; its binaries are root-owned
  and non-writable by the supervising `node` user.
- **Fault-tolerant outbound calls:** Failed conflux update checks leave the
  running release untouched. If the upstream delegation lapses, existing nodes
  continue communicating within their sub-realms and telemetry/revocations
  continue, while new commissioning, delegation, and renewal pause until a fresh
  credential is adopted.

### Known gap

The `app → api` hop runs over HTTP on the internal Docker network. Adding
service-to-service mTLS requires HTTPS/client-cert support in both NestJS and
Next.js and is currently tracked as an open gap against strict SC-8 in
[compliance.md](compliance.md#known-gaps).

## Related

- [compliance.md](compliance.md) — control mapping and known gaps
- [fips.md](fips.md) — FIPS 140-3 architecture and boundaries
- [identity.md](identity.md) — brokered vs standalone modes, break-glass
- [deployment.md](deployment.md) — host prerequisites and deployment guide
- [overlay.md](overlay.md) — realm hierarchy, delegation tiers, renewal
- [observability.md](observability.md) — telemetry architecture and privacy boundaries
- [mcp.md](mcp.md) — MCP server, service accounts, and sub-realm scoping
- [contracts/guardian-node.md](contracts/guardian-node.md) — `guardian`/`conflux` manifest and renewal contract
