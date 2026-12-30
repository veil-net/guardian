# Deployment

> Deploying on Kubernetes? Run `./setup.sh` and choose Kubernetes (or pass `--target k8s`) — no repo clone or local Docker daemon required. See [docs/kubernetes.md](kubernetes.md) and the [`charts/guardian/`](../charts/guardian/) Helm chart (uses an existing cert-manager installation).

## Scope boundary

Guardian provides the container stack; the deployer provides the hardened host.
The table below defines what each side covers:

| Guardian provides | Deployer provides |
|---|---|
| Container images and application crypto | FIPS-mode kernel with a validated module |
| Application-layer TLS and audit emission | Encrypted volumes (LUKS/dm-crypt) |
| Realm configuration and RBAC | PKI trust chain for smartcard issuers |
| Compose topology and network isolation | NTP / time sync |
| Jurisdiction profiles | SIEM / syslog forwarding |
| Secrets generation and internal PKI | Host firewall and ingress TLS |

Items in the right-hand column are host prerequisites that the stack cannot
verify on its own.

## Host prerequisites

### 1. FIPS mode

Containers inherit the host kernel's FIPS mode but carry their own userspace
OpenSSL. On a FIPS-mode host, any container without a userspace FIPS provider
fails cryptographic operations at runtime.

Guardian's Node images include a validated OpenSSL provider when built on the
opt-in FIPS base (`NODE_BASE` below); stock Node images do not. Any additional
image deployed alongside the stack must carry a provider or explicitly set
`OPENSSL_FORCE_FIPS_MODE=0` with documented justification. Test on a FIPS-mode
host before accreditation (see
[fips.md](fips.md#containers-do-not-inherit-host-crypto)).

### 1a. `/tmp` must allow execution

BouncyCastle FIPS 2.x extracts a native JNI probe (`libbc-probe.so`) into
`/tmp` and loads it with `dlopen()` during provider self-test. Because Docker
tmpfs mounts default to `noexec`, `docker-compose.yml` mounts Keycloak's `/tmp`
as `mode=1777,exec`. If the host runtime enforces `noexec` globally on all tmpfs
mounts, Keycloak cannot start in strict FIPS mode.

### 2. Encrypted volumes (SC-28)

Place all named Docker volumes on encrypted storage (such as LUKS/dm-crypt with
AES-XTS):

| Volume | Contents |
|---|---|
| `pgdata` | PostgreSQL databases (Keycloak identity store and Guardian state, including sealed columns, CAs, certificates, and traffic inventory) |
| `pgaudit` | PostgreSQL audit logs |
| `keycloak-data` | Keycloak working directory (imported realms live on tmpfs and never touch this volume) |
| `guardian_anchor` | `anchord` Unix socket, spawn token, and per-realm admin node state |
| `guardian_conflux` | Auto-updated `conflux` releases cached by the API updater |
| `guardian_collector` | Per-node collector credentials (unhashed by design; see compliance gap 8) |
| `promdata` | Prometheus TSDB holding node metrics and flow counters |
| `caddy-data` | Caddy certificates, keys, and ACME state |
| `guardian_{pg,kc,ca,edge}tls` | Internal PKI keys and Keycloak BCFKS keystores staged from `secrets/tls/` |

Confirm in writing with your accreditor that host-layer volume encryption
satisfies SC-28 (see [architecture.md](architecture.md#database-stock-postgresql)).

### 3. Time sync

JWT expiration checks and certificate validity windows require accurate system
clocks. Run NTP on the host.

### 4. PKI trust

For smartcard authentication, import your agency's issuing CA chain into the
Keycloak truststore.

### 5. Log shipping

Audit logs are written to `pgaudit` and Keycloak's event store with restrictive
file permissions. Shipping them to your SIEM is a host integration.

### 6. Ingress

**Caddy on `443/tcp` is the only published port.** It terminates TLS for
`GUARDIAN_HOST` (and optionally `GUARDIAN_HOST_IP`) and routes by path:

| Path | Target | Callers |
|---|---|---|
| `/auth/*` | Keycloak | Operator browsers (sign-in and admin console) |
| `/mcp`, `/mcp/*` | MCP server | AI agents and automation using scoped service accounts ([mcp.md](mcp.md)) |
| `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/*`, `/.well-known/oauth-authorization-server`, `/oauth/token` | MCP server | AI clients linking a person's agent over OAuth ([mcp.md](mcp.md#linking-an-ai-client-with-oauth)); the approval page, `/oauth/authorize`, is the app's |
| `POST /nodes/<id>/credential` | API | Nodes renewing credentials (including expired nodes unable to join the overlay) |
| `GET /ca/<authority>/{ca.crl,root.crl,chain.pem,root.pem}` | API (public) | Relying parties fetching CRLs and CA certificates ([certificates.md](certificates.md)) |
| `/opentelemetry.proto.collector.*` | Collector | Nodes exporting OTLP/gRPC telemetry |
| Everything else | App (BFF) | Operator browsers |

Nothing else is published. Operator API routes are reached only through the
BFF, observed-flow ingestion (`/otlp/v1/logs`) is reachable only by the
collector on the internal Docker network, and PostgreSQL/Prometheus are not on
Caddy's network. Genesis-node UDP ports live on operator-hosted machines
([overlay.md](overlay.md#ports)); Guardian's per-realm admin nodes dial outbound
UDP only and accept no inbound connections.

**How browsers and nodes reach the stack.** `./setup.sh` asks one question,
with four answers. Each sets `GUARDIAN_INGRESS` and `GUARDIAN_TLS` and asks
only what it needs; to change it later, edit those in `secrets/.env` and run
`./setup.sh` again (an invalid or mismatched pair is asked again).

| Choice | `GUARDIAN_INGRESS` | `GUARDIAN_TLS` | What setup asks |
|---|---|---|---|
| 1. Cloudflare Tunnel: no inbound port, Cloudflare's certificate | `cloudflare` | `internal` (not asked: the tunnel verifies Caddy against the stack's own CA) | a DNS name, the tunnel token, the local bind address (default `127.0.0.1`); prints the dashboard steps ([below](#through-a-cloudflare-tunnel)) |
| 2. Direct, with a Let's Encrypt certificate | `direct` | `acme` | a DNS name if the host is an IP, the expiry email, the bind address |
| 3. Direct, with your own TLS certificate | `direct` | `own` | an optional second IPv4, the bind address, the certificate, key and optional enterprise CA |
| 4. Direct, with this stack's own CA (the default; offline or a private network) | `direct` | `internal` | an optional second IPv4 and the bind address |

Only choice 4 (and 3, with a certificate you bring) works with no internet at
all; it is what an offline install uses.

- `GUARDIAN_BIND_ADDR` (default `0.0.0.0`): host IP address on which port 443
  is published. Control network exposure with your host firewall.
- `GUARDIAN_HOST_IP`: optional second IPv4 address added to Caddy's site and
  edge certificate under `internal` or `own` TLS (useful for LAN access beside
  a DNS name). Browsers, renewals, and OTLP telemetry always use
  `GUARDIAN_HOST`.

`GUARDIAN_HOST` does not need to be publicly routable, but operators' browsers
and all nodes must resolve and reach it on port 443:
- An **IPv4 address** works directly.
- A **DNS name** requires internal DNS or hosts entries on operator workstations
  and nodes.
- `GUARDIAN_HOST=localhost` works for local evaluation (or over SSH port
  forwarding), though remote nodes cannot renew against `localhost`.

**Edge TLS (`GUARDIAN_TLS`):**

| Mode | Behaviour |
|---|---|
| `internal` | Choices 1 and 4. Issued by Guardian's internal CA for `GUARDIAN_HOST` (and `GUARDIAN_HOST_IP`). Works offline. Trust `secrets/tls/ca-public/ca.crt` on operator workstations and nodes; node manifests automatically embed it as `caCert` for OTLP telemetry. |
| `own` | Choice 3. Uses your PEM certificate (`GUARDIAN_TLS_CERT`, with chain) and key (`GUARDIAN_TLS_KEY`). `setup.sh` verifies key matching and SAN coverage and copies both into `secrets/tls/edge/` whenever updated. For a private enterprise CA, set `GUARDIAN_TLS_CA` (validated for `CA:TRUE`): on direct ingress manifests embed it for OTLP export, and behind a Cloudflare tunnel it is the route's CA Pool (`/etc/cloudflared/ca/edge-ca.crt`, cloudflared restarted when it changes). |
| `acme` | Choice 2. Automated TLS-ALPN on port 443 via Caddy, which renews it. Requires public DNS for `GUARDIAN_HOST` pointing at this host, port 443 open to the internet, and `GUARDIAN_ACME_EMAIL`. Incompatible with `GUARDIAN_HOST_IP` and `GUARDIAN_INGRESS=cloudflare`. |

To change `GUARDIAN_HOST`, update `secrets/.env` and re-run `./setup.sh`. It
reissues certificates and updates Keycloak's `guardian-app` client (if
`bootstrap-admin` is disabled, it prints the four URLs to update manually).
Previously commissioned nodes must be given fresh manifests to renew against
the new address.

Smartcard sign-in does not pass through Caddy yet (see
[compliance.md](compliance.md#14-smartcard-sign-in-does-not-reach-keycloak-behind-caddy)).

**Outbound connectivity:** Guardian makes at most three outbound connections:
1. Optional HTTPS delegation renewal to the credential's `renewalUrl` (skipped
   for offline credentials; failures do not stop local operation).
2. Optional hourly HTTPS check to GitHub for newer `conflux` releases on the
   configured channel (disabled with `GUARDIAN_CONFLUX_UPDATES=off`).
3. Outbound UDP from per-realm admin nodes to your own genesis nodes, and to the
   issuer's bootstrap addresses listed in Guardian's credential.

With `GUARDIAN_TLS` set to `internal` or `own`, standalone or internal-IdP
authentication, and `GUARDIAN_CONFLUX_UPDATES=off`, the stack operates with
zero internet egress.

**Realm credential states:**
- **Online:** carries `renewalUrl` and `renewalToken` from an upstream issuer
  (such as VeilNet Traveller) and renews automatically before `notAfter`.
- **Offline:** carries no renewal pair; Guardian never contacts an upstream
  issuer. Replace `secrets/guardian_credential` before expiry. Set
  `GUARDIAN_CONFLUX_UPDATES=off` on air-gapped hosts so the API does not poll
  GitHub.
- **Expired:** once `notAfter` passes or the upstream link is severed, existing
  nodes continue communicating, and revocation and telemetry keep working, but
  commissioning new nodes, creating sub-realms, and renewing credentials pause
  until a fresh credential is installed.

To rotate a realm credential for the same realm, run
`./setup.sh --credential /path/to/new.credentials` (or replace
`secrets/guardian_credential` and restart `api`). Existing sub-realms, nodes,
and telemetry secrets stay intact. Credentials for a different realm are
rejected without disrupting the running realm. If the signer is temporarily
unreachable at startup, the API retries on backoff and reports
`credentialUnchecked`.

#### Through a Cloudflare tunnel

Choice 1, `GUARDIAN_INGRESS=cloudflare`, routes the console, sign-in, node
renewal, MCP, and OTLP/gRPC telemetry through a `cloudflared` container
(`COMPOSE_PROFILES=tunnel`) over `GUARDIAN_HOST:443`. No public port 443 needs
to be exposed (`GUARDIAN_BIND_ADDR=127.0.0.1` is the default it offers).

`./setup.sh` prints these steps, filled in for your `GUARDIAN_HOST`, before it
asks for the token, and again on every later run in Cloudflare mode. In the
Cloudflare dashboard (Zero Trust, Networks, Tunnels):

1. Create a tunnel of type `cloudflared` and name it.
2. On its install page, copy the token: the base64 string after `--token`.
   Paste it (or a file holding it) when setup asks, or place it at
   `secrets/cloudflared_token`.
3. Under the tunnel's **Routes** tab, add a **Published application** for
   `GUARDIAN_HOST` with **Service URL** `https://caddy:8444` (Caddy's internal
   tunnel listener — never `:8443`, or audit logs will record `cloudflared`'s
   container IP instead of the client's `CF-Connecting-IP`). Expand
   **Additional application settings → TLS** and set:

   | Setting | Value | Purpose |
   |---|---|---|
   | Service URL | `https://caddy:8444` | Routes to Caddy's internal tunnel listener, which trusts `CF-Connecting-IP` |
   | Origin Server Name | `GUARDIAN_HOST` | SNI hostname matching Caddy's TLS certificate SAN |
   | CA Pool | `/etc/cloudflared/ca/ca.crt` | The CA that issued Caddy's certificate: the stack's own under `GUARDIAN_TLS=internal`. For an `own` certificate set by hand, `/etc/cloudflared/ca/edge-ca.crt` when `GUARDIAN_TLS_CA` names its private CA, or empty when it is publicly trusted |
   | Disable TLS certificate verification | **Off** | Cloudflare verifies Caddy's certificate |
   | Match SNI to host | **Off** | Leave off when Origin Server Name is set explicitly |
   | Use HTTP/2 to origin | **On** (`http2Origin: true`) | Required for OTLP/gRPC over HTTP/2 to Caddy's `:8444` listener |

4. Enable **gRPC** on the domain (zone) itself — this is a per-domain setting,
   not under Zero Trust / Tunnels: go back to **Account home → click your
   domain → Network → gRPC: On** (the tunnel's DNS record must stay proxied /
   orange-clouded).
5. **Harden edge TLS** under **SSL/TLS → Edge Certificates**:
   - **Minimum TLS Version:** **TLS 1.2** (or **TLS 1.3**). Cloudflare's zone
     default allows TLS 1.0/1.1 and 3DES (SWEET32).
   - **Always Use HTTPS:** **On** and **Automatic HTTPS Rewrites:** **On**.
   - **HTTP Strict Transport Security (HSTS):** **On** (`max-age` 12 months,
     Include subdomains).
6. **Block non-standard/orbit ports** under **Security → WAF → Custom rules**:
   Cloudflare proxies every orange-clouded hostname on alternate ports
   (`8080`, `8443`, `2052`, `2053`, `2082`, `2083`, `2086`, `2087`) as well as
   `80`/`443`. Add a Block rule:
   ```
   http.host eq "<GUARDIAN_HOST>" and not (cf.edge.server_port in {80 443})
   ```
   (Use `cf.edge.server_port ne 443` instead if you want plaintext port 80
   refused outright rather than redirected by Always Use HTTPS.)
7. **Add edge rate limiting** under **Security → WAF → Rate limiting rules**:
   Rate-limit `POST` requests per IP to
   `/auth/realms/*/login-actions/authenticate`,
   `/auth/realms/*/protocol/openid-connect/token`, and `/oauth/token`
   (e.g. 10 requests per 10 seconds → Block or Managed Challenge) in front of
   Caddy's origin rate limiter.
8. **Optional Zero Trust / IP allowlist:** Restrict `/auth/admin*` and
   `/auth/realms/master*` (and optionally the console itself) via Cloudflare
   Access or a WAF IP allowlist, leaving `/nodes/*/credential`, `/ca/*`, and
   `/opentelemetry.proto.collector.*` reachable by nodes.

Setup enables the `tunnel` profile, configures
`GUARDIAN_OTLP_ENDPOINT=${GUARDIAN_HOST}:443`, and leaves
`GUARDIAN_OTLP_CA_FILE` empty so nodes verify Cloudflare's public edge
certificate against their OS trust store. `cloudflared` is pinned to
`--protocol http2` (over TCP) rather than QUIC so successful OTLP/gRPC responses
preserve their `grpc-status` trailers; the host must allow **outbound TCP 7844**
to Cloudflare (QUIC used UDP 7844). `GUARDIAN_TLS=acme` is rejected in this
mode. Switching back to a direct choice and re-running removes `cloudflared`.

The zone's gRPC setting is easy to miss. With it off, Cloudflare's edge answers
every node's OTLP/gRPC export with a 403 of its own (`server: cloudflare`, with
nothing from Caddy), so no telemetry arrives, and a node shows as reporting
only where its realm's admin node reaches it in-band. Once the stack is up,
`./setup.sh` sends a gRPC request with no credential over HTTP/2, as a node
does, asking again for about a minute while the tunnel connects. It says
Cloudflare passes OTLP/gRPC only when the collector's own refusal comes back
through Cloudflare, and otherwise warns with what it got instead. Cloudflare
documents gRPC over Tunnel public hostnames as unsupported; with the zone's
gRPC on, this route carries it (seen on a Cloudflare-mode deployment,
December 2026).

Operational notes for Cloudflare ingress:
- **TLS terminates at Cloudflare's edge** before being re-encrypted over the
  tunnel to Caddy. Consider this if your SC-8 boundary requires TLS termination
  strictly inside your host.
- **Telemetry** exports to `GUARDIAN_HOST:443` with no embedded `caCert` (nodes
  trust Cloudflare's edge cert via OS roots). Nodes enrolled before switching
  ingress keep their previous endpoint in `conflux.json` until updated or
  re-enrolled.
- **Client IP preservation:** Caddy trusts `CF-Connecting-IP` only on its
  internal `:8444` listener (never on port 443) and forwards it as
  `X-Forwarded-For` for audit logs and per-operator rate limiting.

### Resource minimums

| Service | Reserved | Limit |
|---|---|---|
| `postgres` | 512M | 2G |
| `keycloak` | 768M | 2G |
| `api` *(plus `anchord` and per-realm admin nodes)* | 512M | 2G |
| `app` | 256M | 1G |
| `mcp` | 128M | 512M |
| `collector` | 128M | 1G |
| `prometheus` | 512M | 2G |
| `caddy` | 64M | 256M |
| `cloudflared` *(tunnel profile only)* | 64M | 256M |

Limits act as an SC-6 fault-containment control and are sized above typical
working sets (~2.9 GB reserved, 11.0 GB ceiling with `cloudflared`, 10.75 GB
without it, plus host overhead). Keycloak
in strict FIPS uses extra memory at startup, and the API container runs
`anchord` plus one ~50 MB admin node process per overlay realm.

Prometheus retention defaults to 90 days on `promdata`; size disk capacity
according to fleet size ([observability.md](observability.md#retention-sizing-and-what-stays-the-operators)).

## First run

### Standalone installer (recommended — no repository clone required)

Download `setup.sh` into a deployment directory (such as `/opt/guardian/`) and
point it at your Guardian realm credential — all published GHCR images are
public, so no `docker login` is required:

```bash
curl -fsSLO https://raw.githubusercontent.com/veil-net/guardian/main/setup.sh
chmod +x setup.sh
./setup.sh --credential /path/to/guardian.credentials
```

Outside a repository checkout, `setup.sh` pulls
`ghcr.io/veil-net/guardian/deploy:latest` to stage `docker-compose.yml` (with
service `build:` blocks stripped) and `.guardian/` templates, creates
`secrets/` (`0700`), validates and installs `secrets/guardian_credential`,
guides you interactively through every required setting, writes `secrets/.env`,
pulls the published stack images, and starts the stack. Use `--tag <tag>` to
pin a specific dated release (`YYYYMMDD-HHMMSS`), `--namespace <registry/path>`
for a private mirror, or `--channel dev-latest` for dev builds.

### Unattended or source-build install

When stdin or stdout is not a terminal (or with `--non-interactive`),
`setup.sh` never prompts and fails fast listing every missing or invalid
setting. To build images locally from a repository checkout instead of pulling
from GHCR, pass `--build` (`--conflux` and a FIPS `NODE_BASE` enable local
builds automatically):

```bash
$EDITOR .env.example
./setup.sh --non-interactive --credential ~/guardian.credentials --build
```

All deployment state from the host lives under `secrets/`:

| Path under `secrets/` | Purpose |
|---|---|
| `guardian_credential` | Validated realm credential (read-only `0444`) |
| `.env` | Deployment configuration (`0600`) plus derived settings block at the bottom; `./.env` symlinks here for Docker Compose |
| `postgres_superuser_password` … `inventory_token` | Twelve generated secrets and the PostgreSQL DSN (`0444`), mounted per service as Docker secrets |
| `tls/` | Internal CA, service certificates, and Keycloak BCFKS keystores (staged into named TLS volumes) |
| `realms/` | Rendered Keycloak realm JSON for the selected profile and mode |
| `test-users.env` | Created only with `--seed-test-users` |
| `first-admin.env` | Created only with `--first-admin` (`0400`) |
| `<name>.<time>.bak` | Backups of files replaced by `--force`, `--credential`, or `--first-admin` |

After the first run, `secrets/.env` is the source of truth. To change a
setting, edit `secrets/.env` and re-run `./setup.sh`. Re-running is idempotent:
existing secrets and valid settings are preserved without `--force`. `--force`
regenerates all internal secrets and PKI (backing up replaced files as `.bak`)
and rebuilds `secrets/.env`, which invalidates sessions and breaks existing
database passwords and sealed columns — use it only when starting over.

**Opt-in FIPS Node base:** build once with `./build-node-fips.sh --tag registry.example/node-fips:24.24.0 --push`, then set `NODE_BASE` in `secrets/.env` and re-run `./setup.sh`. `setup.sh` pulls only names with an explicit registry host (preventing accidental Docker Hub pulls for `guardian/node-fips:*`) and never compiles the image at deploy time.

**TLS-inspecting proxies:** for local source builds behind a corporate proxy,
pass custom base images that trust your proxy CA via `NODE_BASE` (with
`NODE_EXTRA_CA_CERTS`) and `DEBIAN_BASE` (with the CA in
`/usr/local/share/ca-certificates/`). All downloaded jars and releases are
still verified against pinned checksums.

### conflux and the anchor pair

Anchor binaries are bundled via `conflux` on one of two channels:

| Channel | Selected by | `anchord` genesis pin |
|---|---|---|
| `latest` | Default on first install | Single production genesis |
| `dev-latest` | `--channel dev-latest` | Single production genesis |

Once selected, subsequent runs keep the deployment's channel until overridden
with `--channel latest` or `--channel dev-latest`.

Published GHCR API images already contain the verified `conflux` release for
their channel. Under `--build`, `setup.sh` fetches only the channel's
`SHA256SUMS` digest into `CONFLUX_RELEASE` (retrying transient GitHub 5xx
errors); `api/Dockerfile` (`conflux-github` stage) downloads and verifies the
raw `conflux-*` binaries against it, rejects any release containing
`anchoradmin` or an unlocked `anchorctl`, and installs into `/opt/conflux`.

**Genesis pin match:** your realm credential must descend from the genesis the
selected channel is pinned to (both `latest` and `dev-latest` pin to the single
production genesis). The API verifies the pin at startup and refuses to boot on
a mismatch.

**Automatic hourly updates:** once an hour (and on demand via
`POST /conflux/check`), the API checks GitHub for a newer release on its
channel, verifies checksums into `guardian_conflux`, and tests the new
`anchord` before switching over (rolling back automatically if it fails to
start or sign). Set `GUARDIAN_CONFLUX_UPDATES=off` in `secrets/.env` to disable
outbound GitHub checks.

**Local `conflux` build (offline source build):** pass
`./setup.sh --conflux FILE` (single `linux/amd64` binary) or `--conflux DIR`
(release directory with `SHA256SUMS` and platform builds). It is marked
`local`, copied into `api/conflux-local/`, reused on subsequent runs, and never
auto-updated.

### What setup.sh does

1. **Standalone bundle (outside a repo checkout):** extracts
   `docker-compose.yml` (stripping `build:` blocks) and `.guardian/` templates
   from the published `deploy` image (or uses the loaded image / existing
   `.guardian/` under `--skip-build`).
2. **Preflight & interactive wizard (read-only on `./secrets/`):** verifies
   `docker`, `docker compose`, `openssl`, and `python3`; resolves the conflux
   channel; loads `secrets/.env` (or the template on first run); prompts
   interactively on TTYs (all required settings on first install, among them
   how browsers and nodes reach the stack, one of four ways (Ingress); missing
   or invalid items only on update) or fails fast when non-interactive; prints
   the Cloudflare dashboard steps on every run in Cloudflare mode; validates
   the realm credential, login banner, and Cloudflare token; pulls GHCR images
   by default (unless `--build`, `--conflux`, FIPS `NODE_BASE`, `--skip-build`,
   or `--no-start`); and detects `NODE_UID`.
3. **Settings & credentials:** writes `secrets/.env` (`0600`) and its derived
   block (`GUARDIAN_APP_URL`, `GUARDIAN_API_URL`, `KEYCLOAK_PUBLIC_URL`,
   `COMPOSE_PROFILES`, `GUARDIAN_LOGIN_BANNER`, etc.), installs any staged
   `--credential` (backing up a replaced credential) and Cloudflare token, and
   links `./.env → secrets/.env`.
4. **Secrets:** generates twelve 256-bit random secrets and the API PostgreSQL
   DSN under `./secrets/` (`0444` files inside a `0700` directory so non-root
   container UIDs can read bind-mounted secrets while other host users cannot
   traverse `./secrets/`).
5. **Internal PKI:** creates a P-384 internal CA (`pathlen:0`) and issues or
   reissues certificates for PostgreSQL, Keycloak, and Caddy (when
   `GUARDIAN_TLS=internal`).
6. **TLS volume staging:** stages certificates and keys into external Docker
   volumes with required in-container ownership and permissions (`0600` for
   PostgreSQL's server key).
7. **Keycloak keystores:** ensures the Keycloak image is available (skipping
   pulls under `--no-start` when keystores are already current) and generates
   BCFKS keystores using Keycloak's BC-FIPS provider, plus a PKCS12 CA-only
   truststore for `kcadm`.
8. **Realm rendering:** renders the profile and mode into `secrets/realms/`,
   failing on unresolved placeholders, invalid JSON, or missing `providerId`
   fields, stripping `forceExpiredPasswordChange(0)`, writing the AC-8 login
   banner attributes, and optionally seeding test users (`--seed-test-users`).
9. **Credential permissions:** sets `0444` on `secrets/guardian_credential` and
   (under Cloudflare ingress) `secrets/cloudflared_token`.
10. **Start & Keycloak reconciliation:** starts the stack and waits for health
    checks (`--no-start` stops here), removes any stale `cloudflared` container
    under `direct` ingress, reloads services whose TLS certificates rotated,
    under `cloudflare` ingress checks that Cloudflare passes OTLP/gRPC through
    the tunnel (a warning, never a stop), and reconciles Keycloak idempotently via `kcadm` as `bootstrap-admin`:
    - Updates `guardian-app` redirect URLs and profile idle timeout.
    - Disables Keycloak's built-in `admin-cli` client (`enabled=false`,
      `directAccessGrantsEnabled=false`) in realm `guardian` while leaving
      `master`'s `admin-cli` enabled for `kcadm` and bootstrap-admin
      replacement.
    - Syncs client secrets, `kc-admin-api` scope, and least-privilege roles on
      `guardian-accounts`, `guardian-audit`, and `guardian-service-accounts`.
    - Applies the `guardian` login theme, AC-8 banner, and profile security
      policies (lockout, password policy, sessions, events, TOTP) to both
      `guardian` and `master` realms, and enables `CONFIGURE_TOTP` as a default
      action in `master`.
    - Ensures the `guardian-sa-tokens` scope (mappers + role mapping), the
      two-branch role hierarchy (`admin → manager + auditor`; `manager → user`;
      `auditor` standalone), and isolated `guardian-external-auditor` /
      `guardian-service-account` roles exist.
    - Creates `--first-admin <name>` if requested (writing its temporary
      password to `./secrets/first-admin.env`, mode `0400`).
    - Each step runs independently; if `bootstrap-admin` is disabled or any
      step fails, `setup.sh` prints the exact manual `kcadm`/console steps.

### More than one stack on a host

Docker Compose scopes containers, networks, and compose-managed volumes by
project name, but image tags and external TLS volumes are host-wide. For a
second stack on the same host, set all four in its `secrets/.env` (and bind
port 443 to a separate `GUARDIAN_BIND_ADDR` or omit publishing):

```env
COMPOSE_PROJECT_NAME=guardian-two
GUARDIAN_IMAGE_NAMESPACE=guardian-two
GUARDIAN_IMAGE_TAG=latest
GUARDIAN_VOLUME_PREFIX=guardian-two
```

### The login banner

Keycloak renders the profile's AC-8 system-use notice before sign-in on both
the `guardian` and `master` realms; the sign-in form remains disabled until the
user acknowledges consent. Profiles define `GUARDIAN_LOGIN_BANNER_ENABLED`,
`GUARDIAN_LOGIN_BANNER_TITLE`, and `GUARDIAN_LOGIN_BANNER_TEXT`, which can be
overridden in `secrets/.env`. `setup.sh` derives `GUARDIAN_LOGIN_BANNER`
(`on`/`off`) for the console and reconciles the banner attributes in Keycloak
without requiring a rebuild or realm re-import.

If `bootstrap-admin` is disabled, apply banner updates manually to both
`realms/guardian` and `realms/master` (always include `--merge` to preserve
custom realm attributes such as `acr.loa.map`):

```bash
kcadm.sh update realms/guardian --merge \
  -s loginTheme=guardian \
  -s 'attributes.guardianLoginBannerTitle=<title>' \
  -s 'attributes.guardianLoginBannerText=<text>'
```

### Realm control: console or CLI

`GUARDIAN_CONSOLE_CONTROL` (`on` by default) controls how operators execute
node blocks, compartment moves, and subnet updates:
- **`on`:** executed from the console via per-realm admin nodes holding a
  temporary 10-minute control credential.
- **`off`:** admin nodes never hold control capabilities; operators download a
  short-lived CLI control manifest (max 24 hours) and run commands via
  `conflux` ([overlay.md](overlay.md#from-the-cli-with-console-control-off)).

All actions and issued control credentials are logged in `control_events`. Edit
`secrets/.env` and re-run `./setup.sh` to toggle this setting.

### Console sections and capabilities

The console always shows all six sections: **Discovery**, **Defence**,
**Network**, **Data**, **Manage**, and **Audit** (plus **Overview**).
**Manage** and **Audit** are always enabled; the other four unlock from the
guardian credential's capabilities. Sections whose capability is absent display
a disabled view with a direct **Acquire new credentials** action for online
deployments.

### Optional enterprise IdP & SIEM connectors

`GUARDIAN_IDP_CONNECTORS` (`off` by default) gates external IdP connectors
(Microsoft Entra ID / Intune / PIM and generic SCIM 2.0 / OIDC), HMAC-verified
posture/CAE/PIM webhooks, optional per-realm OIDC workload identity JWT exchange
(`/workload/commission`, `/workload/renew`), and outbound SIEM forwarding
(webhook, Microsoft Sentinel, Splunk HEC). When `off`, the stack performs zero
external IdP/SIEM calls and all `/idp/*` routes (except `GET /idp/status`) plus
`/workload/*` routes return `503`. Operator management lives under **Manage → Integrations**
(`/manage/integrations`), accessible only to human `guardian-admin`
(read/write) and `guardian-auditor` (read-only) sessions — never service
accounts.

## After first run

1. **First admin:** in standalone mode, run `./setup.sh --first-admin <name>`
   (or set it during the wizard), sign in using `./secrets/first-admin.env`,
   configure TOTP and a new password, and delete `first-admin.env`. Create
   subsequent users on the console's **People** page
   ([identity.md](identity.md#accounts-in-the-console)). In brokered mode,
   accounts and groups come from your agency IdP.
2. **Replace `bootstrap-admin`:** open **Stack & compliance** (`/deployment`)
   as a `guardian-admin` and click **Replace bootstrap-admin** using
   `./secrets/keycloak_bootstrap_password` to create a permanent break-glass
   admin (with TOTP) and disable `bootstrap-admin`.
3. **Configure SIEM forwarding** for `pgaudit` and Keycloak audit logs.
4. **In brokered mode**, drill the break-glass admin sign-in with the upstream
   IdP unreachable and record the drill on `/deployment`.

## Air-gapped install

Running the stack requires zero internet access, though building or pulling
images must happen on a connected host. Save all nine images on a connected
host and transfer the archive:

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

`node-fips` does not need to be saved separately because it is baked into `api`,
`app`, and `mcp`. Include `deploy` whenever deploying with standalone
`setup.sh` (or adjust namespace/tag if using a custom mirror or dated tag).

On the air-gapped target host:

```bash
zstd -d -c guardian-images.tar.zst | docker load
./setup.sh --skip-build --credential /path/to/guardian.credentials
```

With `--skip-build`, `setup.sh` extracts templates from the loaded `deploy`
image, verifies all required stack images are loaded before touching
`secrets/`, stages TLS volumes using the loaded `postgres` image, reads the
embedded `conflux` channel off the loaded `api` image, and starts Compose with
`--no-build --pull never`. Set `GUARDIAN_CONFLUX_UPDATES=off` so the API makes
no outbound GitHub checks.

Transfer the realm credential separately from the container archive, as it
contains the realm's private key (revoking a realm relies on delegation expiry
rather than key recall; see
[overlay.md](overlay.md#the-credential-this-guardian-is-given)). Generate
per-image SBOMs (`syft` or `docker buildx build --sbom=true`) on the connected
host before transferring.

## Verifying a deployment

```bash
# FIPS active in Node: 1 on opt-in FIPS base, 0 on stock Node
docker compose exec api node -e "console.log(require('crypto').getFips())"

# OpenSSL FIPS provider loaded (opt-in FIPS base only)
docker compose exec api /opt/openssl/bin/openssl list -providers

# Keycloak strict FIPS mode
docker compose logs keycloak | grep -i fips

# PostgreSQL TLS enforced (should return 'on')
docker compose exec postgres psql -U postgres -c "SHOW ssl;"

# Plaintext rejected (should fail)
docker compose exec postgres psql "postgresql://guardian@postgres/guardian?sslmode=disable"

# Audit logs present
docker compose exec postgres ls -la /var/log/postgresql/
```

## Backup and restore

Dump both PostgreSQL databases:

```bash
docker compose exec postgres pg_dumpall -U postgres | gzip > backup.sql.gz
```

Back up `./secrets/` **separately and under separate custody** from the
database dump. `./secrets/` contains `secrets/.env`, the realm credential,
generated passwords, the internal CA, and `guardian_seal_key`. Storing the
database dump and `guardian_seal_key` together compromises field-level sealing.

To restore onto a fresh host (using standalone `setup.sh` or a `main` checkout),
copy `./secrets/` into place and restore PostgreSQL **before** starting the
remaining services:

```bash
./setup.sh --no-start                      # keeps secrets/, stages TLS volumes
docker compose up -d --wait postgres
gunzip -c backup.sql.gz | docker compose exec -T postgres psql -U postgres -d postgres
./setup.sh                                 # starts the remaining services on restored data
```

(`already exists` messages from `psql` for default roles/databases are expected.)

## Upgrades

### Re-running `./setup.sh`

Re-running `./setup.sh` on an existing deployment (`secrets/.env` present,
without `--force`) enters **update mode**:
- In standalone mode, refreshes `docker-compose.yml` and `.guardian/` templates
  from the `deploy` bundle image.
- Preserves existing secrets, PKI, and valid values in `secrets/.env`.
- Prompts **only** for newly added required settings or missing/invalid items
  (or fails fast under `--non-interactive`).
- Accepts `--credential /path/to/new.credentials` to validate and rotate
  `secrets/guardian_credential` (backing up the previous file as `.bak`).
- Pulls updated GHCR images (or rebuilds with `--build`), restarts changed
  services, and reconciles Keycloak. If `bootstrap-admin` is disabled, prints
  exact manual steps for any newly changed Keycloak settings or clients.

### Automatic schema upgrades

Guardian applies incremental Drizzle SQL migrations under `api/drizzle/`
automatically at API startup. Existing deployments upgrade in place without
resetting PostgreSQL: realms, nodes, renewal history, CAs, certificates, and
audit records remain intact.

`0003_flow_records` adds the flow store's table (`flow_records`,
[observability.md](observability.md#the-flow-store)): empty at the upgrade and
filled from the next collector batch, with no backfill. It grows with the fleet's
flow records and is pruned by age, so size the database volume for it.

`0004_findings` and `0005_agent` add AI agents' findings, their copied
evidence and timeline, each person's agent account, and its runs and schedules
([observability.md](observability.md#findings)): empty until someone links an
agent. `0006_agent_links` adds the AI clients a person linked to their agent
over OAuth and the one-minute codes their approval made
([mcp.md](mcp.md#linking-an-ai-client-with-oauth)). The MCP server now reads
`GUARDIAN_API_URL`, and caddy routes `/.well-known/oauth-protected-resource`
(and below it), `/.well-known/oauth-authorization-server` and `/oauth/token` to
it: redeploy both.

`0007_agent_plans` adds what an AI agent writes for Discover: `agent_plans`
(its analyses of a realm's migration plan, each over one inventory window) and
`agent_narratives` (its sections for a readiness report, one realm's or every
realm's). Both are empty until an agent publishes, and keep every publication.
`evidence_downloads` gains `narrative_id`, the sections a recorded report
carried, null for one without them; its foreign key is `RESTRICT`, so a
narrative a recorded report names cannot be deleted.

`0008_flow_keys_and_agent_pause` keys a flow record by its node, its end, its
flow and its start (a flow that ends idle right after a record of it ended keeps
both records), drops `flow_records.received_at`, and indexes servers and server
names without case for the hunt's searches. It adds the `agent_plans_window_valid`
check, which holds an agent's plan to `24h`, `7d`, `30d` or `90d`; keeps
findings' times to the millisecond; requires a name on every finding event; and
adds `agent_accounts.paused_by_tasks`, set while guardian itself has disabled an
agent's account because every task is off, or its owner was left nothing.

`0011_flow_outcomes` adds to each flow record how the flow went (`outcome`,
`icmp_error`) and the TCP flags each end sent: null on the records already
kept, and on those of an anchor from before its 2026-12-13 release.
`0012_probe_records` and `0013_refusal_records` add the stores of anchor's probe
summaries and refusals ([observability.md](observability.md#probe-summaries-and-refusals)):
empty at the upgrade and filled from the next collector batch, pruned with the
flow records. Redeploy the collector with the API: its filter now passes both.

`0020_drop_guardian_tier` removes the unused `guardian.tier` column in place.
`GET /guardian` no longer includes `tier`, and existing realm credentials that
still carry a legacy `tier` field continue to load cleanly with that field
ignored. Redeploy `caddy`, `mcp`, and `app` together so Caddy's `caddy-ratelimit`
module, HSTS/header stripping, TLS 1.2+ floor, `/oauth/authorize` method and
syntax checks, and `/oauth/token` auth-first rate limiting take effect. On
existing stacks, `./setup.sh` also disables Keycloak's built-in `admin-cli`
client in realm `guardian` (printing manual steps if `bootstrap-admin` has
already been disabled); Cloudflare Tunnel deployments should also apply the
edge TLS, HSTS, orbit-port WAF block, and WAF rate-limiting steps printed by
`./setup.sh`.

`0021_policy_and_jit_tables` adds `realm_policies` and `jit_grants` (empty at
upgrade). `0022_incident_response_control_actions` widens the `control_events`
action check constraint for incident-response actions (`quarantined`,
`unquarantined`, `flows-killed`, `rekeyed`, `snapshot-collected`).
`0023_policy_jit_and_flow_attribution` adds nullable `rule_id` and `grant_id`
columns to `flow_records` and `refusal_records`, plus `jit_elevated boolean
DEFAULT false NOT NULL` to `flow_records`, five partial btree indexes (empty at
upgrade), replaces `refusal_records_record` with a `UNIQUE NULLS NOT DISTINCT`
constraint including `rule_id` and `grant_id` (requires a full unique-index
rebuild on existing `refusal_records` rows), and widens the `control_events`
action check constraint for policy and JIT events. On deployments with large
`flow_records` or `refusal_records` tables, plan a brief maintenance window for
the constraint rebuild and index creation.

`0024_data_plane_and_audit` adds `data_buckets` and `data_op_records` (empty at
upgrade), adds `data_node`, `data_zone`, and `data_s3_endpoint` columns with
constraints to `nodes`, and widens the `control_events` action check constraint
for data-plane ACL, freeze, and bucket actions.
`0025_idp_integrations_and_siem` adds `idp_connectors`, `idp_identity_links`,
`idp_policy_mappings`, `idp_realm_settings`, and `siem_forwarders` (all empty
and unused while `GUARDIAN_IDP_CONNECTORS=off`, the default), and widens the
`control_events` action check constraint for IdP and SIEM actions.
`0026_add_node_defense` adds the `defense` boolean column (`DEFAULT false NOT
NULL`) to `nodes`. New or updated Guardian canary and active-defence policies
require `defense: true` on target and honeypot nodes; existing pre-upgrade
active rows continue to renew and reconcile without being dropped off the wire.
`0027_persistent_active_defense` strictly relaxes the
`realm_policies_active_defense_ttl` check constraint so active-defense kinds
(`tarpit`, `mirage`, `freeze-egress`, `redirect`) may store `not_after = NULL`
for persistent protections (no data backfill required; `PoliciesService` renews
their rolling 7-day wire lease automatically).
`0028_refusal_probe_payload` adds nullable `probe_detail` and `payload_sample`
text columns to `refusal_records` (instant metadata-only DDL; unique index and
minute-bucket cardinality are unchanged).
`0029_idp_enforcement_retry` adds two `boolean NOT NULL DEFAULT false` columns
to `idp_identity_links` for IdP enforcement retry tracking (instant
metadata-only DDL; no backfill required). Pending rows are retried on
subsequent connector syncs even when the sync delta returns no identities.
`0030_preserve_telemetry_on_node_delete` drops the `ON DELETE CASCADE` foreign
keys from `flow_records`, `probe_records`, and `refusal_records` to `realms`
and `nodes` (preserving forensic telemetry until `FlowRecordsService.prune()`
expires it past `GUARDIAN_RECORD_RETENTION_DAYS` and eliminating node-delete
timeouts; `DROP CONSTRAINT` is a fast metadata-only lock while `node_id` and
`realm_id` remain `NOT NULL` and all unique/query indexes stay intact) and adds
four leading FK btree indexes on the remaining small tables referencing
`nodes(id)`: `idp_identity_links_node`, `jit_grants_target_node`,
`jit_grants_client_node`, and `realm_policies_target_node` (the three nullable
FKs use partial `WHERE <col> IS NOT NULL` predicates).
`0031_data_node_s3_and_quota` adds nullable `data_max_size`,
`data_s3_access_key_id`, and `data_s3_secret_sealed` columns to `nodes` (paired
by `nodes_data_s3_creds_paired`) and widens the `control_events_action_valid`
check constraint with `storage-changed`, `data-s3-credentials-saved`, and
`data-s3-credentials-cleared` — purely additive, zero-downtime DDL requiring no
action on existing deployments.
`0032_nodes_data_node_constraints_extend` replaces `nodes_data_node_constraints`
via `DROP CONSTRAINT` + a stricter `ADD CONSTRAINT` validated across existing
rows under an `ACCESS EXCLUSIVE` lock so `data_max_size`,
`data_s3_access_key_id`, and `data_s3_secret_sealed` must also be `NULL` when
`data_node` is `false`. It fails loudly with SQLSTATE `23514` if any
pre-existing `data_node = false` row holds non-null values in those columns.

If you intentionally need to reset Guardian's database while preserving
Keycloak and `secrets/guardian_credential`, export audit CSVs and dump audit
tables first, then recreate the `guardian` database:

```bash
# Optional: archive audit tables before resetting
docker compose exec -T postgres pg_dump -U postgres -d guardian --data-only \
  -t account_events -t service_account_events -t control_events -t pki_events -t node_renewals \
  -t keycloak_events -t audit_state -t signing_keys -t data_op_records \
  -t evidence_packs -t evidence_downloads -t access_reviews -t access_review_items \
  -t audit_test_transitions -t audit_test_settings \
  -t audits -t audit_members -t audit_requests -t audit_request_comments \
  -t findings -t finding_events -t agent_narratives \
  | gzip > guardian-records-$(date -u +%F).sql.gz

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

Note that recreating the `guardian` database regenerates evidence-pack signing
keys; archive public keys (`GET /audit/signing-keys`) alongside any previously
exported signed evidence packs so they remain verifiable.

### Re-importing the Keycloak realm

Keycloak's `--import-realm` runs only on an empty `keycloak` database. For
changes that cannot be reconciled by `setup.sh` or `kcadm`, drop and recreate
the `keycloak` database (in standalone mode, export or plan to recreate local
operator accounts first):

```bash
docker compose stop keycloak
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres <<'SQL'
DROP DATABASE keycloak;
CREATE DATABASE keycloak OWNER keycloak ENCODING 'UTF8';
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE keycloak TO keycloak;
ALTER DATABASE keycloak SET pgaudit.log = 'write, ddl, role';
ALTER DATABASE keycloak SET pgaudit.log_parameter = off;
SQL
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d keycloak <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO keycloak;
SQL
docker compose start keycloak
```

### Standard upgrade checklist

1. Read upstream release notes (especially Keycloak, as Liquibase schema
   migrations are one-way).
2. Back up `pgdata` and `./secrets/`.
3. Standalone deployments: run `./setup.sh` (or `./setup.sh --tag YYYYMMDD-HHMMSS`)
   to refresh the `deploy` bundle, pull updated GHCR images, fill any new
   settings, and restart. Source-build checkouts: `git pull --ff-only` and run
   `./setup.sh --build`.
4. Verify service health (`docker compose ps`).
5. Collect updated SBOMs or build-provenance attestations.

Keycloak runs Liquibase migrations on first boot after an upgrade; the
healthcheck allows a 120-second start period.
