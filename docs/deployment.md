# Deployment

## Scope boundary

Guardian ships a **stack**, not a host. The division is deliberate and stated
here so nothing falls between the two.

| Guardian provides | The deployer provides |
|---|---|
| Container images and their crypto | FIPS-mode kernel with a validated module |
| Application-layer TLS and audit emission | Encrypted volumes (LUKS/dm-crypt) |
| Realm configuration and RBAC | PKI trust chain for smartcard issuers |
| Compose topology and network isolation | NTP / time sync |
| Jurisdiction profiles | SIEM / syslog endpoint |
| Secrets generation and internal PKI | Host firewall and ingress TLS |

Everything in the right-hand column is a **prerequisite**, not a default. The
stack cannot verify most of them. An accreditation that assumes they are handled
because the stack starts cleanly is mistaken.

## Host prerequisites

### 1. FIPS mode — read this before deploying

Containers inherit the host kernel's FIPS mode but carry their **own** userspace
OpenSSL. A container landing on a FIPS-mode host without FIPS modules inside the
image will have OpenSSL try to load a provider that is not there, and
cryptographic operations **fail outright**.

This stack's Node images carry their own validated provider **when built on the
FIPS base**, which is opt-in — see `NODE_BASE` below. On the default stock base
they do not, which is fine on an ordinary host and is exactly the case to test
before deploying onto a FIPS-mode one. Any image you add must either carry a
provider or be explicitly opted out with `OPENSSL_FORCE_FIPS_MODE=0` plus a
documented justification.

**Test on a FIPS-mode host before declaring the deployment ready.** See
[fips.md](fips.md#containers-do-not-inherit-host-crypto).

### 1a. The `/tmp` mount must allow execution

Related, and found the hard way. BouncyCastle FIPS 2.x extracts a native JNI
probe library (`libbc-probe.so`) into `/tmp` and `dlopen()`s it during provider
self-test. Docker tmpfs mounts default to `noexec`, which makes Keycloak fail at
startup with:

```
Unexpected error when configuring the crypto provider:
  org.keycloak.crypto.fips.Fips1402StrictCryptoProvider
/tmp/bc-fips-jni.../libbc-probe.so: failed to map segment from shared object
```

`docker-compose.yml` therefore mounts Keycloak's `/tmp` as
`mode=1777,exec`. Removing `exec` there silently disables strict FIPS by
preventing the container from starting at all. If your host or runtime enforces
`noexec` on all tmpfs, Keycloak cannot run in strict FIPS mode there.

### 2. Encrypted volumes (SC-28)

Every named volume holds something that must be encrypted at rest:

| Volume | Contents |
|---|---|
| `pgdata` | Both databases — the identity store, and control-plane state with its sealed columns, the certificate authorities with their encrypted keys and everything they issued, and the post-quantum inventory, which is traffic metadata |
| `pgaudit` | Audit records |
| `keycloak-data` | Keycloak's working directory. The rendered realm it imports, client secrets among it, is staged on a tmpfs and never lands here |
| `guardian_anchor` | The signer's socket and token, and each admin node's anchor state |
| `guardian_conflux` | The conflux releases the updater fetched since the image was built, and those it refused. No secret; losing it costs a boot on the image's release |
| `guardian_collector` | The collector's per-node credentials (unhashed, by design — compliance gap 8) |
| `promdata` | Every node's metrics and flow records — traffic metadata |
| `caddy-data` | caddy's certificates and their keys, an ACME account's included |
| `guardian_{pg,kc,ca,edge}tls` | The internal PKI's keys and Keycloak's BCFKS keystores, staged from `secrets/tls/` |

LUKS/dm-crypt with AES-XTS satisfies SC-28 and runs through the kernel's
validated crypto module. This is the normal way the control is met, and the
reason the stack does not use database-level TDE — see
[architecture.md](architecture.md#database-stock-postgresql).

Confirm with your accreditor **in writing** that volume encryption is accepted.
If they require database-level TDE instead, the design changes.

### 3. Time sync

JWT `exp` validation and certificate validity both depend on accurate time.
Drift produces intermittent authentication failures that are miserable to
diagnose. NTP is not optional.

### 4. PKI trust

For smartcard authentication, the issuing CA chain for your cards must be
imported into the Keycloak truststore. Agency-supplied.

### 5. Log shipping

Audit records are written to the `pgaudit` volume and Keycloak's event store with
restrictive modes. Shipping them to a SIEM, and the tamper-evidence that
implies, is your integration.

### 6. Ingress

**One port: caddy on 443/tcp**, the only thing this stack publishes. It
terminates TLS for `GUARDIAN_HOST`, and for `GUARDIAN_HOST_IP` beside it when that
is set, and routes by path:

| Path | To | Reached by |
|---|---|---|
| `/auth/*` | Keycloak | operators' browsers — sign-in, and the admin console |
| `/mcp`, `/mcp/*` | mcp | AI agents and external automation using scoped Guardian service accounts ([mcp.md](mcp.md)) |
| `POST /nodes/<id>/credential` | api | every node, to renew — including one whose credential has already expired, which has no other way in: anchor will not start on an expired credential, so the node has no overlay to come over |
| `GET /ca/<authority>/{ca.crl,root.crl,chain.pem,root.pem}` | api, with no session | anyone relying on a certificate this guardian issued: each authority's revocation lists and CA certificates, public by design ([certificates.md](certificates.md)) |
| `/opentelemetry.proto.collector.*` | collector | nodes that export telemetry |
| everything else | the app, which forwards operator routes to the API | operators' browsers |

Nothing else is published. The API's operator routes are reached only through
the app, and the route the collector hands observed flows to (`/otlp/v1/logs`)
only by the collector, on the compose network; Postgres and Prometheus are not
even on caddy's network. Genesis-node UDP is not this host's — those listeners
are on the operators' own machines (see
[overlay.md](overlay.md#ports)). The admin nodes inside the api container send UDP
**out** to those genesis nodes and are dialled by nobody, so they need no published
port either.

`GUARDIAN_BIND_ADDR` — `0.0.0.0` by default — is the host address 443 is
published on. A control plane its own fleet cannot reach is not one; whether that
means the internet or one private network is the host firewall's decision.

`GUARDIAN_INGRESS` decides how browsers and nodes reach caddy: `direct`, on that
published 443, the default; or `cloudflare`, through a Cloudflare tunnel —
[below](#through-a-cloudflare-tunnel).

`GUARDIAN_HOST_IP` is an optional second IPv4 address caddy answers on beside
`GUARDIAN_HOST` (named on its certificate under `internal` or `own` TLS). It is
optional in both `direct` and `cloudflare` modes: OTLP/gRPC telemetry exports to
`GUARDIAN_HOST:443` in both modes (via Caddy's `:8444` HTTP/2 tunnel listener
when deployed with `cloudflared`). Browsers and renewal always use
`GUARDIAN_HOST`. Keycloak's redirects are built from the name, so a browser that
starts at the IP ends up at the name when it signs in.

**The address need not be public, or even in DNS.** Sign-in redirects happen in
the browser, never between servers, so only the operators' browsers and the
nodes have to reach it — but they have to use exactly `GUARDIAN_HOST`, because
Keycloak's redirect URIs and issuer, and the renewalUrl in every manifest, are
built from it:

- An **IP address** works as it is.
- A **DNS name** needs a record the deployer makes — internal DNS, or a hosts
  entry on each operator's workstation and on each node.
- With `GUARDIAN_HOST=localhost` and the port kept off the network, an operator
  elsewhere tunnels in — `sudo ssh -L 443:localhost:443 <host>` — and opens
  `https://localhost`. No node can renew against that; it is for trying the
  app.

**The certificate** comes from one of three places (`GUARDIAN_TLS`):

| | |
|---|---|
| `internal` | Issued by this stack's own CA for `GUARDIAN_HOST`, and `GUARDIAN_HOST_IP` when it is set. Works offline. Install `secrets/tls/ca-public/ca.crt` as trusted on operators' workstations and on every node, or browsers warn and nodes refuse to renew. Telemetry needs no install: every manifest's export block carries the CA as `caCert`. The default. |
| `own` | The deployer's, named by `GUARDIAN_TLS_CERT`/`GUARDIAN_TLS_KEY`. setup.sh checks the key matches and the certificate names both addresses, and copies both into `secrets/tls/edge/` — again whenever the files it names change, which is how a renewed certificate goes in. If the certificate is signed by a private CA, also set `GUARDIAN_TLS_CA` to that CA's PEM bundle (validated for `CA:TRUE`) so manifests carry it as `caCert` for direct-ingress OTLP telemetry. |
| `acme` | Fetched and renewed by caddy over TLS-ALPN on 443. Needs `GUARDIAN_HOST` in public DNS pointing here, and internet access. Names `GUARDIAN_HOST` alone, so setup refuses it with `GUARDIAN_HOST_IP` set. |

**Changing the address** means editing `GUARDIAN_HOST` in `secrets/.env` and
re-running `setup.sh`. It issues a new certificate and re-points Keycloak's
`guardian-app` client at the new address, as the bootstrap admin;
once that account is disabled, as it should be, setup says which four client
URLs to change by hand. Nodes already
commissioned keep renewing against the old address until they are given a fresh
manifest.

**Smartcard sign-in does not pass through caddy yet** — see
[compliance.md](compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy).

**Outbound**: one call to the credential's `renewalUrl`, to renew the delegation,
over HTTPS with no redirect followed. It is allowed to fail, and a credential with
no renewal pair never makes it. The conflux updater, unless
`GUARDIAN_CONFLUX_UPDATES=off`: once an hour, HTTPS to GitHub for the newest
conflux release of the image's channel (`api.github.com`, then `github.com` and
the host its release files redirect to); it too is allowed to fail, and the
release running goes on running
([below](#conflux-and-the-anchor-pair)). And the admin nodes' overlay traffic, UDP
from the api container to **this guardian's own** genesis nodes and nowhere else —
wherever those are, which is a route the operator already provides for the fleet.
Nothing in the stack needs the internet: with `GUARDIAN_TLS` at `internal` or
`own`, a standalone or in-infrastructure brokered identity provider, and
`GUARDIAN_CONFLUX_UPDATES=off`, a deployment with no egress at all sets up, boots,
commissions, issues, renews, revokes and collects telemetry.

**Online, offline, expired:**

- **Online** — the credential carries a renewal pair. Guardian renews its
  delegation in the background as it nears `notAfter`; a failure is recorded on
  the status route and stops nothing. A credential traveller issues before the
  guardian is subscribed is `tier0`, already expired as it is issued: the stack
  deploys and runs its own tree, and renewal is refused (`403`) until a
  subscription is in place, then picked up by the next attempt.
- **Offline** — it carries none. Guardian never calls traveller, and the status
  route reports renewal as `offline`, which is a state rather than an error. A
  fresh credential is handed over before the old one lapses. The conflux updater
  is the one call out left: unless `GUARDIAN_CONFLUX_UPDATES=off`, or the
  conflux was handed over with `--conflux`, the API asks GitHub for a newer
  release every hour, each failed ask changing nothing. Setup warns when it
  sets up a credential with no renewal pair and updates on.
- **Expired** — the delegation passed `notAfter`, or the link above was severed.
  The status route reports the tree as **cut**: every anchor already issued
  before the lapse keeps exchanging data within its sub-realm, and revocation
  and telemetry continue. Because `anchor` (`realm.CanIssue`) freezes new
  issuance beneath an expired delegation, commissioning new nodes, minting
  sub-realms, and renewing credentials pause — along with reachability to the
  tree above (its link, bootstrap nodes, relays and external peers) — until a
  fresh credential arrives. An expired credential is still ingested, with a
  warning.

**A fresh credential** for the same realm — renewed, or re-issued for an offline
deployment — replaces `secrets/guardian_credential`; `./setup.sh` checks it as it
checked the first, and it is adopted at the API's next start:
`docker compose restart api`. Nothing is re-commissioned: sub-realms,
nodes and the telemetry secret stay as they are. One for another realm is refused,
and the realm already held goes on running; a credential refused at start, for that
or any other reason, is named with why on Settings, and on the first-run page while
none is adopted (`GET /guardian` `credentialRefused`), as well as in the API's log.
A signer that does not answer refuses nothing: the API reads the credential again,
at its daemon's backoff, until the signer does, and Settings and the first-run page
say it is being checked (`credentialUnchecked`) rather than missing.

**Genesis-node UDP listeners are not this host's.** They are on the operator's
own machines, and this stack opens no port for them. The admin nodes dial them
outbound. See [overlay.md](overlay.md#ports).

#### Through a Cloudflare tunnel

`GUARDIAN_INGRESS=cloudflare` is the second ingress mode, for a `GUARDIAN_HOST`
that is a Cloudflare hostname. A `cloudflared` service carries the app,
sign-in, node renewal, MCP, and OTLP/gRPC telemetry over `GUARDIAN_HOST:443`.
That service dials out to Cloudflare and publishes nothing, so no host port
needs to be exposed (`GUARDIAN_BIND_ADDR=127.0.0.1` is supported and
`GUARDIAN_HOST_IP` is optional). With `direct`, the default, it is not started:

1. Put the tunnel's token at `secrets/cloudflared_token`: the one string after
   `--token` on the dashboard's connector page.
2. Set `GUARDIAN_INGRESS=cloudflare` and `GUARDIAN_HOST` to the tunnel's public
   DNS name — in `.env.example` before the first run, in `secrets/.env` after —
   and run `./setup.sh`. It derives `COMPOSE_PROFILES=tunnel`, which is what
   starts the service, sets `GUARDIAN_OTLP_ENDPOINT=${GUARDIAN_HOST}:443`, and
   leaves `GUARDIAN_OTLP_CA_FILE` empty (so nodes verify Cloudflare's public
   edge certificate with their OS trust store). It refuses a missing or
   malformed token, a `GUARDIAN_HOST` that is an address, and
   `GUARDIAN_TLS=acme`: TLS-ALPN would reach Cloudflare's edge, never caddy.
   Setting `direct` again and re-running removes the tunnel.
3. In the Cloudflare dashboard, enable **Network → gRPC** on the zone, and give
   the tunnel one public hostname, `GUARDIAN_HOST`, to the service
   `https://caddy:8444` — caddy's door for the tunnel, which no port publishes —
   with these Origin Request settings:

| Setting | Value | Why |
|---|---|---|
| Origin Server Name | `GUARDIAN_HOST` | caddy holds a certificate for that one name; without it the tunnel asks for `caddy` and the handshake fails |
| CA Pool | `/etc/cloudflared/ca/ca.crt` | the stack's CA, mounted into the tunnel for `GUARDIAN_TLS=internal`. Empty for `own`, whose certificate the system roots verify |
| HTTP2 connection | **On** (`http2Origin: true`) | OTLP telemetry is gRPC, which requires HTTP/2 end-to-end; `cloudflared` defaults to HTTP/1.1 to the origin unless enabled, while caddy's `:8444` listener already serves `h2` |

Leave No TLS Verify off. The hop is inside the host, but it is the one that
would then take any certificate at all.

The route lives in the dashboard, not in this repository, so no edit here fixes
it if it stops pointing at `https://caddy:8444`. What changes behind it:

- **TLS for browsers, renewal, MCP, and telemetry ends at Cloudflare's edge.**
  It presents Cloudflare's certificate, and sees each request unencrypted before
  the tunnel re-encrypts it to caddy. Where a deployment has to assert that TLS
  ends inside its own boundary (SC-8, see [compliance.md](compliance.md)),
  Cloudflare is now inside it.
- **Telemetry travels over the tunnel at `GUARDIAN_HOST:443`.** Every manifest's
  export endpoint is `GUARDIAN_HOST:443` with no embedded `caCert`, so nodes
  verify Cloudflare's public edge certificate against their OS root store and
  need no `ca-public/ca.crt` installed (even when `GUARDIAN_TLS=internal` is
  used on the internal `cloudflared → caddy:8444` hop). conflux copies the
  export block into `conflux.json` at enrolment and never reads it again: a node
  enrolled before switching ingress keeps its previous endpoint until
  `conflux.json` is edited or the node is re-enrolled. `setup.sh` warns when the
  endpoint changes.
- **Every request arrives from the tunnel**, and the client's address with it,
  in the `CF-Connecting-IP` header Cloudflare's edge writes. caddy believes that
  header on 8444 alone, the listener only containers on the stack's networks
  reach, and passes the address on as `X-Forwarded-For`, so the API's records
  (renewals, account changes, control actions) and Keycloak's sign-ins keep the
  client's address. On the published 443, where anybody can send that header,
  it is ignored. The API counts each operator's requests by their own token,
  so operators behind the tunnel do not share a throttle either.
- **No public port 443 is required.** You may set `GUARDIAN_BIND_ADDR=127.0.0.1`
  and leave `GUARDIAN_HOST_IP` empty when all traffic enters through the tunnel.

### Resource minimums

| Service | Reserved | Limit |
|---|---|---|
| postgres | 512M | 2G |
| keycloak | 768M | 2G |
| api *(plus `anchord` and one admin node `anchord` per realm)* | 512M | 2G |
| app | 256M | 1G |
| mcp | 128M | 512M |
| collector | 128M | 1G |
| prometheus | 512M | 2G |
| caddy | 64M | 256M |
| cloudflared *(only with the tunnel)* | 64M | 256M |

The limits are a control (SC-6, see [compliance.md](compliance.md)) rather than a
budget: they are set well above each service's working set, so they contain a
fault in one container rather than slow any of them. Roughly 2.9 GB reserved,
10.5 GB ceiling, plus host overhead. Keycloak in strict
FIPS is noticeably heavier at startup than in default mode, and the API now
carries a Go daemon beside Node — and one more per overlay realm for the
admin nodes, around 50 MB each, which the 2G limit covers for any realm count a
guardian is likely to hold.

**Prometheus wants disk rather than memory.** It is configured for 90 days on a
compose-managed volume; size that against the fleet and put it on the encrypted
storage this page already assumes. See
[observability.md](observability.md#retention-sizing-and-what-stays-the-operators).

## First run

### Standalone installer (recommended — no repository clone required)

Copy `setup.sh` into your deployment directory (e.g. `/opt/guardian/`), sign in
to GitHub Container Registry (`docker login ghcr.io`) if the packages are
private, and point `setup.sh` at your Guardian realm credential:

```bash
./setup.sh --credential /path/to/guardian.credentials
```

`setup.sh` detects that it is running outside a repository checkout, pulls the
`ghcr.io/veil-net/guardian/deploy` bundle image to stage `docker-compose.yml`
and templates under `.guardian/`, creates `secrets/` (`0700`), validates and
installs `secrets/guardian_credential`, walks you through every required
setting interactively (re-prompting on invalid input), writes `secrets/.env`,
pulls the published stack images (`ghcr.io/veil-net/guardian/<service>:latest`),
and brings the stack up. Use `--tag <tag>` to pin a specific published release
tag, `--namespace <registry/path>` for a private mirror, or `--channel
dev-latest` for dev builds.

### Unattended or source-build install

When stdin or stdout is not a terminal (or with `--non-interactive`), `setup.sh` never
prompts and fails fast listing every missing or invalid setting. To build
images locally from a repository checkout instead of pulling published GHCR
images, pass `--build` (`--conflux` and a FIPS `NODE_BASE` build locally
automatically):

```bash
# Unattended install from a repository checkout:
$EDITOR .env.example
./setup.sh --non-interactive --credential ~/guardian.credentials --build
```

**`secrets/` is the deployment.** Setup writes everything the containers take
from the host there, beside the credential:

| In `secrets/` | What it is |
|---|---|
| `guardian_credential` | the realm credential — yours, validated and never rewritten |
| `.env` | the settings: `.env.example` as you filled it in, with what setup derives from it (the three URLs, the OTLP endpoint, the realm template to import, the `node` uid, the conflux channel this deployment runs, whether the sign-in pages show the use notice) in a block at the bottom. compose reads it through `./.env`, a link setup makes |
| `postgres_superuser_password` … `inventory_token` | twelve generated secrets and the database URL, mounted as docker secrets, each into the services that use it and no other |
| `inventory_token` | among them, the bearer the collector presents when it hands observed flows to the API for the post-quantum inventory (`POST /otlp/v1/logs`, which caddy does not forward); mounted into those two alone |
| `tls/` | the internal CA, the service certificates and Keycloak's BCFKS keystores; staged from here into named volumes, because Postgres will not take a key a bind mount could give it |
| `realms/` | the Keycloak realm rendered for the profile and mode |
| `test-users.env` | only with `--seed-test-users` |
| `first-admin.env` | only with `--first-admin`: that admin's temporary password, 0400 |
| `<name>.<time>.bak` | what was replaced: after `--force`, each secret, the settings and `test-users.env`; and a `first-admin.env` an earlier `--first-admin` wrote, once another account is made |

From the first run on, `secrets/.env` is the configuration and `.env.example`
is not read again. **To change a setting, edit `secrets/.env` and run
`./setup.sh` again.** If `.env.example` has been filled in and differs, setup
says which settings differ and leaves `secrets/.env` alone. `git checkout
.env.example` puts the template back — worth doing if you wrote the agency
client secret into it.

**Re-running is always safe.** Nothing already in `secrets/` is overwritten
without `--force`: a run fills in what is missing, re-derives what follows from
the settings — a certificate that no longer names the address, the rendered
realm, the derived block — and leaves the rest byte for byte as it was.
`--force` regenerates every secret and the PKI and rebuilds `secrets/.env` from
`.env.example`, keeping each secret and the settings it replaces beside them as
`<name>.<time>.bak`; on a deployment that has run, that strands the databases on
the passwords they were created with, and leaves everything sealed unreadable
until `guardian_seal_key` is put back, so it is for starting over. Either way `secrets/.env` is written
beside itself and renamed into place, so an interrupted run leaves the old file or
the new one, never half of either.

Then commission the genesis tier and carve up sub-realms:
[overlay.md](overlay.md#the-operator-flow-end-to-end).

**FIPS is opt-in and the default base is stock Node**, so the stack builds on
any host without first compiling one. Opting in is a separate release job,
because it compiles OpenSSL and Node from source and takes 30-60 minutes:

```bash
./build-node-fips.sh --tag registry.example/node-fips:24.23.0 --push   # your registry
```

Then set `NODE_BASE` in `secrets/.env` (in `.env.example` before the first run)
and re-run setup.sh. It checks the image is present or pullable and stops if it
is not — and pulls only a name with a registry host in it, since one without is
Docker Hub's; it never builds one, so a deployment can be timed. On the host that
built it, the local name (`--tag guardian/node-fips:24.23.0`, no `--push`) does
too. Keycloak runs in strict FIPS regardless of this choice.

**Behind a proxy that inspects TLS**, the image builds fetch over a connection
whose certificate is the proxy's, which no stock base trusts. Give the builds
bases that do, rather than editing a Dockerfile: an image `FROM` the stock base
with the proxy's CA added -- `NODE_EXTRA_CA_CERTS` set to it for Node, the
certificate in `/usr/local/share/ca-certificates/` for Debian, which Keycloak's
build stages pick up when they install `ca-certificates`. Name them in the shell
that runs setup: `NODE_BASE` for the API, MCP server, and console (or in `secrets/.env`),
`DEBIAN_BASE` for Keycloak's Debian stages, which compose passes on only when it
is set, leaving the Dockerfile's pinned digest otherwise. The images still check
every jar and release they fetch against the digests they carry.

### conflux and the anchor pair

Nothing anchor-related is built or copied in by hand. The API image takes
**conflux**, the tool every node this guardian commissions runs, from one of
conflux's two channels. It is `latest` unless setup is told otherwise:

| conflux channel | Setup takes it | Its `anchord` is pinned to |
|---|---|---|
| `latest`, conflux's production release, with anchor's | when no channel has been named | the production genesis |
| `dev-latest`, conflux's dev build, with anchor's | with `--channel dev-latest` | the dev genesis |

A channel once named stays: a later `./setup.sh` that names none pulls (or,
under `--build`, builds for) the channel the deployment already runs, and
`--channel latest` goes back.

Every conflux build carries the pinned `anchord` and the lockdown `anchorctl`.
Published GHCR API images already carry the channel's verified release (checked
when published); under `--build`, setup reads which release the channel names --
the SHA-256 of its `SHA256SUMS`, written into `secrets/.env` as
`CONFLUX_RELEASE` -- and the image stages that release and no other: a tag that
moved since is refused, so run `./setup.sh --build` again. GitHub's release downloads answer a 5xx often enough that every fetch,
setup's and the image's, is tried again for about half a minute before it gives
up. The image holds every file to its digest and
to the release's `SHA256SUMS`, refuses one that carries an `anchoradmin` or whose
`anchorctl` answers `root`, and keeps the release in `/opt/conflux`; the API runs
its `anchord` as the signer and as each realm's admin node, and hands each
platform's build to operators (`GET /conflux`, and `GET /conflux/<name>` for one
build or `SHA256SUMS`, to any signed-in tier).

**The credential has to descend from the genesis the channel is pinned to**: a
production credential on `latest`, one under the dev genesis on `dev-latest`. Setup prints
the pin the credential needs, and the API proves at boot that its `anchord` is
pinned there — it asks the daemon to sign beneath this guardian's realm — and
will not start on one pinned elsewhere, naming both realm ids. When the signer
cannot answer at start, the proof waits for it, and a release then found pinned
elsewhere stops the API, whose next start refuses it the same way.

**Kept current.** Once an hour, and when an admin asks (`POST /conflux/check`),
the API asks GitHub for the newest release of its channel. A new one is fetched
and checked as the image's was, into the `guardian_conflux` volume; when its
`anchord` differs, the signer is restarted onto it on trial and put back if it
will not start or will not sign here. `GUARDIAN_CONFLUX_UPDATES=off` (in
`secrets/.env`, then `./setup.sh`) turns this off: the API never reaches out, and
runs the image's release until the next build.

**A conflux handed over**, for a host that cannot reach GitHub to build:
`./setup.sh --conflux FILE` takes one linux/amd64 build, `--conflux DIR` a release
directory — `SHA256SUMS` and every build it lists, so the console serves every
platform. It is checked as a fetched one is, marked `local`, and never replaced by
the updater. A later `./setup.sh` that names neither `--conflux` nor `--channel`
builds from it again (the copy in `api/conflux-local/`), and refuses, naming
both, when that copy is gone.

### What setup.sh does

1. Outside a repository checkout (standalone mode), extracts `docker-compose.yml`
   (with service `build:` blocks stripped) and the templates (`.env.example`,
   `profiles/`, `keycloak/realms/`) into `.guardian/` from the published
   `deploy` bundle image (or from the already-loaded image / existing `.guardian/`
   under `--skip-build`).
2. Checks, changing nothing in `./secrets/`: docker, compose, openssl and python3;
   the conflux channel, from `--channel`, `--conflux`, the conflux or the channel
   an earlier run was given, or `latest` ([above](#conflux-and-the-anchor-pair)) —
   or, with `--skip-build`, the one the loaded API image was built with; every
   setting, from `secrets/.env` or, before the first run, the template
   (`.env.example` or `.guardian/.env.example`), interactively guiding the
   operator when stdin and stdout are TTYs (all required settings on first
   install, missing or invalid settings only on update) or failing fast listing
   every problem when non-interactive — the login banner among them, `true` or
   `false` and, on, with a title and text ([below](#the-login-banner)); the realm
   credential — `formatVersion` and `kind` by **equality**, then every required
   field, and its `genesis`, `pub` and `key` as hex, as the API reads them; and,
   with `GUARDIAN_INGRESS=cloudflare`, that `secrets/cloudflared_token` is a
   tunnel token. Prints the pin the credential needs conflux's `anchord` to
   carry. Warns loudly when the tier's `pathLen` is 0, because sub-realms are
   then unavailable and that is better learned now than after a tree has been
   designed. Pulls published GHCR stack images by default (unless `--build`,
   `--conflux`, a FIPS `NODE_BASE`, `--skip-build`, or `--no-start` is active);
   under `--build` with a FIPS `NODE_BASE`, checks that image is present or
   pullable and never builds it — see `build-node-fips.sh`. Reads the `node` uid
   off the API or base image.
3. Writes `secrets/.env` (0600) — on the first run from the template, or in
   update mode inserting/repairing only missing or invalid keys without touching
   existing valid values — installs any staged `--credential` (backing up a
   replaced credential) and Cloudflare tunnel token, and writes the block of
   derived settings at the bottom only when it differs. `GUARDIAN_APP_URL`,
   `GUARDIAN_API_URL` and `KEYCLOAK_PUBLIC_URL` are derived from `GUARDIAN_HOST`,
   `COMPOSE_PROFILES` from `GUARDIAN_INGRESS`, and `GUARDIAN_LOGIN_BANNER` from
   `GUARDIAN_LOGIN_BANNER_ENABLED` ([below](#the-login-banner)). Links `./.env`
   to `secrets/.env` for compose.
4. Generates twelve secrets under `./secrets/`, and from one of them the API's
   database URL (never environment variables —
   anything that can inspect the container or read a crash dump can read env).
   Files are mode 0444 inside a 0700 directory. Compose outside swarm ignores
   the `uid`/`gid`/`mode` fields on file-based secrets, so a 0400 file arrives
   in the container still owned by the host user and is unreadable to uid 999
   (postgres), 1000 (keycloak) or 10001 (node). The directory mode is the
   host-side control.
5. Builds an internal CA (P-384, `pathlen:0`) and issues server certificates —
   Postgres and Keycloak for their compose names, and caddy's for
   `GUARDIAN_HOST` and `GUARDIAN_HOST_IP` unless the deployer brings one or
   chooses ACME. A certificate that no longer names what it must is reissued.
6. Stages TLS material into named volumes with correct **in-container**
   ownership — Postgres refuses to start unless its key is mode 0600 owned by
   the database uid, which a host bind-mount cannot satisfy.
7. Ensures the Keycloak image is available (already pulled, built under `--build`,
   or skipped when BCFKS keystores are current under `--no-start`) and generates
   BCFKS keystores using its BC-FIPS provider (the host's `keytool` has no such
   provider). Also emits a PKCS12 copy of the truststore for the `kcadm` CLI,
   which does not register the BC-FIPS provider and cannot read a BCFKS store.
8. Renders the Keycloak realm from the chosen profile into `secrets/realms/`,
   replacing the one there only if it differs, failing hard on any
   unresolved placeholder, validating the JSON before writing it, refusing a
   required action with no `providerId` — which Keycloak resolves the action
   factory by, and which makes every login against the realm a 500 when it is
   absent — and dropping `forceExpiredPasswordChange(0)`, because a profile
   saying "0" means never and Keycloak reads it as "already expired". Writes
   the profile's login banner into it ([below](#the-login-banner)).
   With `--seed-test-users`, also seeds one local account per operator tier;
   standalone only, and see [identity.md](identity.md#seeded-test-operators)
   for what that costs.
9. Ensures the realm credential and (under Cloudflare ingress) tunnel token are
   mode 0444 for the containers' uids.
10. Starts the stack (with `--no-build`, `--no-build --pull never` under
   `--skip-build`, or `--build` when building locally) and waits for every
   service to be healthy (`--no-start` stops before this). With `direct`, it
   removes a tunnel an earlier `cloudflare` run left, since compose leaves a
   container whose profile is off running. Then, as the bootstrap admin, it
   brings Keycloak in line with what setup decided since its realm was imported:
   the `guardian-app` client names the current address and holds the profile's
   idle timeout; the `guardian-accounts` client holds the secret in `./secrets/`
   and exactly the `kc-admin-api` client scope, without which Keycloak's admin
   API refuses its tokens; its service account holds exactly `view-users`,
   `query-users`, `manage-users` and `view-clients`; both realms sign in through
   guardian's login theme with the profile's banner; both realms, master and
   guardian, hold the profile's lockout, password, session and event settings;
   every administrator created in master sets up a one-time code at first
   sign-in, under guardian's TOTP policy; the `guardian-audit` client exists
   with the secret in `./secrets/`, its service account holding exactly
   `view-events` and its client exactly `kc-admin-api`; the
   `guardian-service-accounts` client exists with the secret in `./secrets/`,
   holding `manage-clients`, `view-users`, `manage-users` and `kc-admin-api`;
   the `guardian-sa-tokens` client scope exists with its three token mappers and
   `guardian-service-account` scope mapping; the two-branch role composites
   (`guardian-admin` → `guardian-manager` + `guardian-auditor`;
   `guardian-manager` → `guardian-user`; `guardian-auditor` standalone) are
   reconciled; and `guardian-external-auditor` and `guardian-service-account`
   exist alongside them. Each is changed only when it differs, and each step
   stands alone: one that fails is named with what Keycloak said and what to set
   by hand, and the rest still run. With `--first-admin <name>` it also creates
   that guardian admin, if there is no account by that name, with a temporary
   password in `./secrets/first-admin.env` (0400) — never printed; a file an
   earlier run left there is kept beside it as `first-admin.env.<time>.bak`.

It is idempotent. Re-running after a profile change re-renders the realm and,
with the stack up, holds Keycloak's master and guardian realms, the
`guardian-app` client's idle timeout and both realms' banner to the new profile
(step 10). The app is recreated with the new `GUARDIAN_PROFILE`, and with the
`GUARDIAN_LOGIN_BANNER` setup derives (step 3), which moves where the new
profile turns the notice on or off; the API is recreated with it too, which
dates the migration plan and marks the readiness report by the new profile
(unless `GUARDIAN_REPORT_MARKING` names a marking). Nothing else changes.
`--force` regenerates secrets and PKI and rebuilds `secrets/.env`, which
invalidates existing sessions and strands a database created with the old
passwords.

### More than one stack on a host

Containers, networks and compose-managed volumes are scoped by the compose
project, but an image tag and an external volume are the host's. A second stack
on the same host — the system suite runs one beside whatever else is there
(`ci/system/`) — sets all three in its own checkout's `secrets/.env`:

```
COMPOSE_PROJECT_NAME=guardian-two
GUARDIAN_IMAGE_NAMESPACE=guardian-two     # images guardian-two/<service>:<tag>
GUARDIAN_IMAGE_TAG=latest
GUARDIAN_VOLUME_PREFIX=guardian-two       # TLS volumes guardian-two_pgtls, …
```

compose reads `COMPOSE_PROJECT_NAME` from `./.env` like any other setting, so
every `docker compose` command run in that checkout — setup's included — acts on
that stack alone. Only one stack can publish 443 on an address; set
`GUARDIAN_BIND_ADDR` apart, or publish nothing, as the system suite does.

### The login banner

Before anybody signs in — to the console, to Keycloak's account pages, or as one
of Keycloak's own administrators — Keycloak's sign-in page shows the profile's
system-use notice (AC-8). The sign-in form, and in brokered mode the agency's
sign-in, appear only once the person ticks that they have read it and consent.

Each profile turns it on and words it: `GUARDIAN_LOGIN_BANNER_ENABLED`,
`GUARDIAN_LOGIN_BANNER_TITLE` and `GUARDIAN_LOGIN_BANNER_TEXT` in
`profiles/*.env`, which the same three in `secrets/.env` override. Setup refuses
one turned on with no title or text, or a switch neither `true` nor `false`,
before it changes anything.

The console's own sign-in page lists what Keycloak will ask for, and lists
consenting to the notice first only when the notice is on. It learns that from
`GUARDIAN_LOGIN_BANNER`, `on` or `off`, which setup derives into `secrets/.env`
from `GUARDIAN_LOGIN_BANNER_ENABLED` as the realm is rendered from it -- the
profile's, with `secrets/.env`'s over it -- and compose hands to the app. So the
two cannot disagree, and there is nothing else to set: the override is
`GUARDIAN_LOGIN_BANNER_ENABLED` in `secrets/.env`, and a re-run of setup. It
discloses nothing: Keycloak's own page shows the notice to anyone, before
sign-in.

The words live in the Keycloak realm, as the attributes `guardianLoginBannerTitle`
and `guardianLoginBannerText`, which guardian's login theme
(`keycloak/themes/guardian/`) reads. So a change needs no rebuild and no
re-import: setup applies it to both realms once the stack is up (step 10). With
`bootstrap-admin` disabled, a Keycloak administrator applies it, to each of
`realms/guardian` and `realms/master`:

```bash
kcadm.sh update realms/guardian --merge \
  -s loginTheme=guardian \
  -s 'attributes.guardianLoginBannerTitle=<the title>' \
  -s 'attributes.guardianLoginBannerText=<the text>'
```

`--merge` is not optional: a realm update without it drops every custom
attribute it does not name, guardian's `acr.loa.map` among them.

### Realm control: console or CLI

`GUARDIAN_CONSOLE_CONTROL`, `on` unless set, decides where operators block,
unblock, move and route nodes from. Setup accepts `on` or `off` and nothing
else.

- **`on`:** from the console. Each realm's admin node is given the one power an
  action needs, for ten minutes, and its standing credential is put back.
- **`off`:** from conflux. No admin node is ever given a power that acts on
  members. Instead, a realm's page issues a control credential of up to a day — a
  fixed-term conflux manifest for an anchor guardian mints, handed over once and
  kept nowhere — and the console shows what is in force and acts on nothing. The
  runbook is in [overlay.md](overlay.md#from-the-cli-with-console-control-off).

Either way, every action and every credential issued is in the realm's Control
activity (`control_events`). To change it, edit `secrets/.env` and run
`./setup.sh` again: the api is recreated with the new value, and its admin nodes
come back with it.

## After first run

1. Standalone: run `./setup.sh --first-admin <name>` once, and sign in to the
   app as that admin with the temporary password in `./secrets/first-admin.env`
   — Keycloak has it set up a one-time code and choose a new password, then
   delete the file. Everyone after it is made on the console's **People**
   page ([identity.md](identity.md#accounts-in-the-console)). Brokered: the
   agency identity provider holds the accounts, and its groups the roles
2. Open **Stack & compliance** (`/deployment`) as a `guardian-admin` and click
   **Replace bootstrap-admin** to create the permanent break-glass administrator
   (with TOTP required on first sign-in) and disable `bootstrap-admin` directly
   inside Guardian using the one-time password in
   `./secrets/keycloak_bootstrap_password` — no separate trip to Keycloak's
   admin console is required. Setup signs in as `bootstrap-admin` to keep
   Keycloak in line (step 10 above), so with it disabled a later change of
   address, account-management secret, login banner or profile setting is
   applied by hand; setup names each one and what to set
3. Forward audit logs to your SIEM
4. In brokered mode, exercise the break-glass path with the IdP unreachable and
   record the drill directly on **Stack & compliance** (`/deployment`)

Smartcard sign-in is not available behind caddy yet; see
[compliance.md](compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy).

## Air-gapped install

The stack is built to run with no outbound network, but **the build is not**.
Building pulls base images (Docker Hub, and quay.io for Keycloak's), Debian
packages (Debian's mirrors for Keycloak's build stages and the FIPS base, and
PGDG, `apt.postgresql.org`, for pgaudit in the Postgres image), BC-FIPS jars
from Maven Central, packages from the npm registry, the console's two typefaces
from Google Fonts (`next/font/google`, at `next build`), the channel's conflux
release from GitHub unless `setup.sh --conflux` hands one over, and, for the
FIPS base, OpenSSL's tarballs from GitHub and Node's from nodejs.org.

Build on a connected host, then transfer:

```bash
docker save \
  ghcr.io/veil-net/guardian/deploy:latest \
  ghcr.io/veil-net/guardian/keycloak:latest \
  ghcr.io/veil-net/guardian/postgres:latest \
  ghcr.io/veil-net/guardian/api:latest \
  ghcr.io/veil-net/guardian/app:latest \
  ghcr.io/veil-net/guardian/mcp:latest \
  ghcr.io/veil-net/guardian/caddy:latest \
  ghcr.io/veil-net/guardian/collector:latest \
  ghcr.io/veil-net/guardian/prometheus:latest \
  | zstd -19 -o guardian-images.tar.zst
```

`guardian/node-fips` is not among them even where the deployment opts into FIPS:
it is the base `api`, `app`, and `mcp` are built on, so it travels inside them,
and nothing is built on the target. Include `ghcr.io/veil-net/guardian/deploy:latest`
in the archive whenever the target host deploys with standalone `setup.sh` (no
repository checkout); if you use a custom `--namespace` or `--tag`, save and
load those image names instead.

On the target, with `--skip-build`, setup extracts `docker-compose.yml` and
templates from the loaded `deploy` bundle image (in standalone mode), checks
every stack image is loaded before changing `./secrets/`, stages the TLS volumes
with the loaded `postgres` image rather than pulling a helper, and starts the
stack with `--no-build --pull never`.

**conflux travels inside `ghcr.io/veil-net/guardian/api`**, every platform's build of the channel's
release, checked when the image was built; setup reads the channel off the loaded
image. Set `GUARDIAN_CONFLUX_UPDATES=off` on the target, so the API never asks
GitHub for a newer one. A build host that cannot reach GitHub either builds
with a conflux release directory carried in by hand (`./setup.sh --conflux DIR`),
then saves the images as above. Nothing is fetched on the target host; the
credential's `release` block, the issuer's anchor release, is not read.

On the target: `zstd -d -c guardian-images.tar.zst | docker load`, then
`./setup.sh --skip-build`, which builds and pulls nothing, refuses with the
names of any image that is not loaded, and starts the stack from the loaded
images. Every compose image must be in the list above.

**The realm credential transfers separately, and by hand**, into
`secrets/guardian_credential`. It carries this deployment's realm root — the private half — so it belongs with the secrets
rather than with the images. Whoever issued it has held it at least once, and
once it is handed over it cannot be taken back: revocation is the delegation
expiring, never the key. See
[overlay.md](overlay.md#the-credential-this-guardian-is-given).

Generate an SBOM per image at build time and transfer it with the credential —
`syft` (or `docker buildx build --sbom=true`). An air-gapped site cannot regenerate it later.

## Verifying a deployment

```bash
# FIPS active in the Node layer: 1 on the FIPS base (NODE_BASE), 0 on stock Node
docker compose exec api node -e "console.log(require('crypto').getFips())"

# Validated provider loaded -- the FIPS base only: stock Node has no /opt/openssl
docker compose exec api /opt/openssl/bin/openssl list -providers

# Keycloak in strict FIPS
docker compose logs keycloak | grep -i fips

# Postgres TLS enforced
docker compose exec postgres psql -U postgres -c "SHOW ssl;"                 # on

# Plaintext rejected (should fail)
docker compose exec postgres psql "postgresql://guardian@postgres/guardian?sslmode=disable"

# Audit is producing records
docker compose exec postgres ls -la /var/log/postgresql/
```

## Backup

Both databases live in `pgdata`. At minimum:

```bash
docker compose exec postgres pg_dumpall -U postgres | gzip > backup.sql.gz
```

Back up `./secrets/` **separately and under different custody**. It is the
whole of the deployment's configuration — the settings (`secrets/.env`), the
realm credential, every generated secret, the internal CA — and nothing the
stack needs from the host lives anywhere else. Losing the internal CA means
reissuing all service certificates; losing `keycloak_keystore_password` means
the keystore is unreadable; losing `guardian_seal_key` makes everything sealed
in the database unreadable. A backup that contains both the database and the
keys protecting it is a single point of compromise.

**Restoring** onto a fresh host is a checkout of `main`,
`./secrets/` copied back (the conflux channel it runs is in `secrets/.env`), and the dump loaded **before** anything else starts —
an API that boots on an empty database ingests the credential afresh and
generates a telemetry secret, and Keycloak imports its realm, both of which the
dump would then land on top of:

```bash
./setup.sh --no-start                      # finds every secret in place, stages the TLS volumes
docker compose up -d --wait postgres
gunzip -c backup.sql.gz | docker compose exec -T postgres psql -U postgres -d postgres
./setup.sh                                 # brings the rest up on the restored databases
```

Setup overwrites nothing in `secrets/` and does not read `.env.example`. The dump
recreates the roles and databases the first start already made, so psql's
`already exists` for those is expected.

## Upgrades

> ### The checkout is `main`
>
> guardian has one branch. A deployment whose checkout is the former `dev`
> branch moves to `main` (`git switch main && git pull --ff-only origin main`)
> and keeps the conflux channel it runs: `./setup.sh` no longer reads the
> channel off the branch, and a run that names none builds for the one in
> `secrets/.env`, which for such a deployment is `dev-latest`.
> `./setup.sh --channel latest` moves it to the production release, whose
> `anchord` runs only beneath the production genesis: for a deployment whose
> realm credential descends from it
> ([above](#conflux-and-the-anchor-pair)).

> ### Re-run `./setup.sh` to update
>
> Re-running `./setup.sh` on an existing deployment (`secrets/.env` already
> present, without `--force`) enters **update mode**:
>
> - In standalone mode, it refreshes `docker-compose.yml` and `.guardian/`
>   templates from the published `deploy` bundle image.
> - It never overwrites existing secrets, PKI, or already-valid values in
>   `secrets/.env`.
> - If a new release introduces a required setting or secret file (or if an
>   existing setting/file is missing or invalid), interactive mode prompts
>   **only** for what is missing and updates `secrets/.env` in place. Under
>   `--non-interactive` (or non-TTY stdin/stdout), it fails fast listing every
>   missing item.
> - Pass `--credential /path/to/new.credentials` to validate and rotate
>   `secrets/guardian_credential` during an update.
> - It generates any newly added internal secrets, pulls updated container
>   images (or rebuilds with `--build`), restarts the stack, and applies to
>   Keycloak what its realm, imported once, does not take from a re-render: the
>   app client's address and idle timeout, the account-management
>   client's secret, scope and service account's roles, the login theme and banner,
>   the lockout, password, session and event settings of both realms, master and
>   guardian, the one-time code master asks of each administrator created in it,
>   the `guardian-audit` client, the `guardian-service-accounts` client, the
>   `guardian-sa-tokens` client scope (with its three token mappers and
>   `guardian-service-account` scope mapping; see
>   [mcp.md](mcp.md#keycloak-provisioning--upgrades)), and the
>   `guardian-external-auditor` and `guardian-service-account` roles, plus the
>   two-branch composite role hierarchy. With `bootstrap-admin` disabled, setup cannot sign in to do it: it names
>   each of these that this run changed — the address, a secret it drew, the
>   banner, each profile setting with its new value — for a Keycloak administrator
>   to set by hand, and on a run that draws `guardian-audit`'s or
>   `guardian-service-accounts`'s secret it names those clients, roles, and the
>   `guardian-sa-tokens` scope too, since it cannot see whether Keycloak has them.
>   An existing deployment upgrading from an earlier release with `bootstrap-admin`
>   disabled creates `guardian-sa-tokens` once by hand as documented in
>   [mcp.md](mcp.md#keycloak-provisioning--upgrades) (or temporarily re-enables
>   `bootstrap-admin` for one `./setup.sh` run).

### Schema upgrades run automatically at API start

Guardian applies incremental Drizzle SQL migrations under `api/drizzle/`
automatically at API startup (`0000_initial_schema.sql`, `0001_fallback_gateway.sql`,
and later files in order). Existing deployments upgrade in place without resetting
Guardian's database: all realms, nodes, renewal records, PKI authorities, issued
certificates, and audit history stay intact.

> **Upgrading to `0001_fallback_gateway.sql`:** pre-existing genesis rows are
> backfilled with stream fallback disabled (`carriers: "none"`) so Guardian does
> not advertise a fallback TCP port that running genesis nodes are not listening
> on yet. Enable stream fallback per genesis node from the console when you
> restart those genesis nodes in `conflux seed` mode.

If you ever need to start Guardian's database over from scratch while keeping
Keycloak's database and `secrets/guardian_credential`, export the audit records
first, then drop and recreate the `guardian` database:

```bash
docker compose stop api
docker compose exec -T postgres psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
DROP DATABASE guardian WITH (FORCE);
CREATE DATABASE guardian OWNER guardian ENCODING 'UTF8';
REVOKE ALL ON DATABASE guardian FROM PUBLIC;
GRANT CONNECT ON DATABASE guardian TO guardian;
ALTER DATABASE guardian SET pgaudit.log = 'write, ddl, role, function';
\c guardian
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pgaudit;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO guardian;
SQL
./setup.sh
```

**Keep the records first.** The logs -- account, control and certificate events,
every renewal attempt, and Keycloak's records past its own 90 days -- and the
audit area's -- evidence packs and their signing keys, access reviews, audit
tests' history, audits with their members, requests and comments -- go with the
database, so take them out before it goes. Signed in to the console, open each
under `https://<GUARDIAN_HOST>/api/guardian/`. The logs, each one's whole period
as CSV, its `.csv` route with no range -- `accounts/events.csv`,
`pki/events.csv`, `control-events.csv` (every realm's, archived realms'
included), for each realm `realms/<id>/renewals/history.csv`, and Keycloak's
records as guardian keeps them, `audit/sign-ins.csv?type=` for each kind and
`audit/keycloak-changes.csv`
([architecture](architecture.md#records-any-period-a-page-at-a-time)). The audit
area's as it answers them -- `audit/signing-keys`, every key's public half,
retired ones included; `audit/packs`, and for each pack
`audit/packs/<id>/manifest.json`; for each access review
`audit/reviews/<id>/review.csv`; and for each audit `audit/audits/<id>`
([audit](audit.md)). Then dump the tables as they stand:

```bash
docker compose exec -T postgres pg_dump -U postgres -d guardian --data-only \
  -t account_events -t service_account_events -t control_events -t pki_events -t node_renewals \
  -t keycloak_events -t audit_state \
  -t evidence_packs -t evidence_downloads -t access_reviews -t access_review_items \
  -t audit_test_transitions -t audit_test_settings \
  -t audits -t audit_members -t audit_requests -t audit_request_comments \
  | gzip > guardian-records-$(date -u +%F).sql.gz
```

The dump is a copy to keep, under the custody of your other audit records; it is
not loaded back, since the new schema may differ. `signing_keys` is left out of
it: beside each public half it holds the private one, sealed, which belongs with
nothing but the deployment; the public halves are what `audit/signing-keys`
answered. The CSVs and those answers are what an auditor reads.

**Signed packs outlive their keys.** The keys are made again at the API's next
start, so a pack handed out before the reset no longer matches any key
`GET /audit/signing-keys` lists, and its signature can be checked only against
the keys saved above. An auditor holding packs should keep each with the keys
that signed it before the upgrade.

**What a full reset costs:** the realm root comes back from the credential, and
people's accounts are Keycloak's, so both stay. Everything else guardian held is
gone — every sub-realm, node, renewal record, account and control event, the
post-quantum inventory's ninety days, every certificate authority with what it
issued (relying parties then trust new roots), the audit area's records and its
signing keys, and the telemetry secret — so every node in the fleet is
commissioned again, and the inventory starts empty and fills as their observers
report.

> ### Changing the Keycloak realm needs its database dropped
>
> `--import-realm` imports **once**, into an empty Keycloak store, and does
> nothing at all on a Keycloak realm that already exists. So an edit to
> `keycloak/realms/*.json` — a new role, a new identity-provider mapper, a changed
> password policy — does not reach a deployment that has already run.
>
> Re-running `setup.sh` re-renders `secrets/realms/` and is **not** enough on its
> own. That is the step people stop at, and the symptom is silent: the operator
> tier that was just added does not exist, so everybody who should hold it is
> refused with a 403 and nothing in any log says why.
>
> The Keycloak realm is **not** in the `keycloak-data` volume — that holds the
> image's own working directory. Keycloak keeps its realms, users, clients and
> role assignments in the `keycloak` database on the Postgres service, so this is
> what re-imports it:
>
> ```bash
> docker compose stop keycloak
> docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres <<'SQL'
> DROP DATABASE keycloak;
> CREATE DATABASE keycloak OWNER keycloak ENCODING 'UTF8';
> REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
> GRANT CONNECT ON DATABASE keycloak TO keycloak;
> ALTER DATABASE keycloak SET pgaudit.log = 'write, ddl, role';
> ALTER DATABASE keycloak SET pgaudit.log_parameter = off;
> SQL
> docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d keycloak <<'SQL'
> REVOKE ALL ON SCHEMA public FROM PUBLIC;
> GRANT ALL ON SCHEMA public TO keycloak;
> SQL
> docker compose start keycloak
> ```
>
> Those are the statements `postgres/init/01-init-databases.sh` runs on a first
> boot, the database's audit settings included: they belong to the database, and a
> drop takes them with it. Keycloak rebuilds its schema with Liquibase on the next
> start.
>
> **That database is the local user store.** Brokered deployments keep no users
> in it — the agency identity provider is the store — so there this costs a
> restart and nothing else. Standalone deployments lose their local accounts,
> including the break-glass one: export the Keycloak realm first
> (`kcadm get realms/guardian`) or be ready to recreate those accounts from
> `docs/identity.md`.
>
> The alternative, for a deployment that cannot afford to lose them, is to apply
> the change by hand with `kcadm` — which for a composite role is `create roles`
> followed by `add-roles --rname`, and is easy to get half-right. A composite
> created without its `add-roles` leaves the tier present and conferring nothing.

For everything else:

1. Read the upstream release notes, particularly Keycloak's — realm migrations
   are one-way
2. Back up `pgdata` and `./secrets/`
3. Standalone deployments: run `./setup.sh` (or `./setup.sh --tag <tag>`) to
   refresh the `deploy` bundle, pull the new GHCR images, fill any newly added
   settings, and restart the stack. Source-build checkouts: update pinned digests
   in Dockerfiles if needed, pull `main` (`git pull --ff-only`), and run
   `./setup.sh --build`
4. Verify service health (`docker compose ps`)
5. Regenerate or collect the release SBOM / attestations

Keycloak runs Liquibase migrations on first start after an upgrade. The
healthcheck allows a 120-second start period for this; a large Keycloak realm may
need more.
