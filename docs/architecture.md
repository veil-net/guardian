# Architecture

Guardian is a self-hosted control plane deployed as a Docker Compose stack. It
is built to be deployable into defence and government environments under US DoD,
Australian ISM, and UK NCSC baselines simultaneously, using only permissively
licensed open-source components with no paid tier anywhere in the stack.

## The stack

```
[ host: FIPS mode, encrypted volumes, PKI, time sync, log sink ]
│                                          (deployer's responsibility)
├── keycloak     26.7.1, upstream + BC-FIPS jars, --fips-mode=strict
│                OIDC issuer, x509 CAC/PIV, brokered or standalone realm
├── postgres     18.6 stock + pgaudit + pgcrypto, TLS enforced
├── api          NestJS 11 on FIPS Node — OIDC resource server
├── app          Next.js 16 BFF — auth code + PKCE, httpOnly cookies
│
└── profile: veilnet          (only when the deployment has been enrolled)
    ├── nats     2.14 leaf node, config mode — the local VeilNet fabric
    └── coturn   4.7 STUN/TURN — so no session needs a third party to form
```

Four services, plus two more when the deployment joins VeilNet. Two networks:
`guardian-internal` (`internal: true`, carries Postgres and has no route off the
host) and `guardian-edge` (carries what a browser must reach). The API is
deliberately not published to the host — every legitimate caller is in-stack.

The VeilNet pair is profile-gated rather than optional-by-configuration: a
deployment that does not join never starts them, and the control plane is
unaffected either way. See [veilnet.md](veilnet.md).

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

`pgcrypto` covers the residual case: column-level encryption for the few fields
that genuinely need protection from a privileged OS reader, which volume
encryption does not provide.

Percona would only become correct if an accreditor rules **in writing** that
LUKS is insufficient and database-level TDE is required. Ask that question early;
do not assume the answer is yes.

### Application layer: NestJS + Next.js

The API is a pure OIDC resource server. It validates JWTs against Keycloak's
JWKS and reads claims. It holds no credentials, hashes no passwords, stores no
keys. Its entire cryptographic surface is TLS plus signature verification —
see [fips.md](fips.md) for why that smallness is load-bearing.

The frontend is a backend-for-frontend: it terminates the authorization-code +
PKCE flow server-side and keeps the session in an httpOnly cookie. Tokens never
reach client JavaScript. This is both a security property and a practical
necessity — Next.js server components cannot read `localStorage`.

## Licence position

| Component | Licence | Paid tier |
|---|---|---|
| Keycloak (upstream) | Apache 2.0 | No |
| BC-FIPS jars | MIT | No |
| OpenSSL + FIPS provider | Apache 2.0 | No |
| PostgreSQL | PostgreSQL | No |
| pgaudit / pgcrypto | PostgreSQL | No |
| NestJS / Next.js | MIT | No |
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
browser ──TLS──> app (BFF)  ──http, internal net──> api
   │                                                 │
   └────────────TLS─────────> keycloak <──TLS(verify-full)──┘
                                  │
                                  └──TLS(verify-full)──> postgres

conflux ──token──> nats (leaf) ──callout, internal net──> api
                     │
                     └──outbound leaf, token in the URL──> the traveller
```

- Postgres accepts **only** `hostssl` with SCRAM-SHA-256; plaintext network
  connections are explicitly rejected in `pg_hba.conf` rather than left to an
  implicit deny, so refusals appear in the audit log.
- Keycloak reaches Postgres with `sslmode=verify-full` against the internal CA.
- The API and BFF trust the internal CA via `NODE_EXTRA_CA_CERTS`.
- **A conflux client presents no NATS credential of its own.** It presents a
  token, and the API answers the server's authorization callout with a user JWT
  valid for that one connection. The account is the isolation boundary and the
  server enforces it; nothing durable is issued, so nothing has to be revoked.
- The leaf node's bridge is **outbound only** and authenticated by a token in
  its own config. Nothing at the traveller can reach into this deployment.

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
- [veilnet.md](veilnet.md) — the leaf node, STUN/TURN, and conflux credentials
