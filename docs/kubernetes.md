# Deploying Guardian on Kubernetes

The Helm chart in [`charts/guardian/`](../charts/guardian/) deploys the full Guardian control plane on Kubernetes (1.28+) using the published GHCR images (`ghcr.io/veil-net/guardian/<service>`).

**Prerequisites:**

- Kubernetes 1.28+ with a default StorageClass (or explicit `*.persistence.storageClass` values).
- **cert-manager** already installed in the cluster with an existing `ClusterIssuer` or `Issuer`. You only pass the issuer reference (`tls.issuerRef.name` and `tls.issuerRef.kind`); the chart requests the edge TLS `Certificate` from it and uses cert-manager's self-signed `Issuer` to provision Guardian's namespace-local internal PKI (Postgres TLS, strict-FIPS Keycloak BCFKS keystores, and internal CA trust).
- Your Guardian realm credential (`guardian.credentials`).
- A dedicated namespace per Guardian deployment (the chart's internal Service names match the DNS names baked into Guardian's stock images).

## Quick start (guided via `setup.sh`, no repo clone required)

You do not need to clone this repository or install Docker on your Kubernetes workstation. Place your realm credential in `./secrets/guardian_credential` (or pass `--credential PATH`) and run `setup.sh` with `kubectl` and `helm` on your `PATH`:

```bash
curl -fsSLO https://raw.githubusercontent.com/veil-net/guardian/main/setup.sh
chmod +x setup.sh
./setup.sh --target k8s --credential /path/to/guardian.credentials
```

Running `./setup.sh` interactively without `--target` also lets you choose between `1) Docker Compose` and `2) Kubernetes (Helm)`.

`setup.sh` walks you through the required settings (kubeconfig context, namespace, Helm release name, hostname, exposure via LoadBalancer / Ingress / Cloudflare Tunnel, existing cert-manager `ClusterIssuer` or `Issuer`, compliance profile, identity mode, and optional StorageClass / Reloader), then:

1. Writes `./secrets/values.yaml` (`0600`, containing **zero plaintext secrets**) and `./secrets/k8s.env` (`0600`).
2. Creates the namespace if absent and reconciles all required Kubernetes Secrets directly via `kubectl apply -f -` over stdin (`<fullname>-credential`, `<fullname>-secrets` preserving existing keys across upgrades, optional `<fullname>-cloudflared-token`, and optional CA Secrets).
3. Deploys the published OCI chart (`oci://ghcr.io/veil-net/guardian/charts/guardian`, or `./charts/guardian` inside a repo checkout / `--chart PATH` for air-gapped `.tgz` installs) via `helm upgrade --install --wait --timeout 10m`.

Pass `--no-start` to validate inputs and generate `./secrets/values.yaml` without touching the cluster. Re-running `./setup.sh` in the same directory auto-detects the Kubernetes deployment, preserves existing values and cluster Secrets, and upgrades via Helm.

## Manual Helm install

1. Create a dedicated namespace and store your realm credential in a Kubernetes Secret:

```bash
kubectl create namespace guardian
kubectl -n guardian create secret generic guardian-credential \
  --from-file=guardian_credential=./guardian.credentials
```

2. Install the chart (from the published OCI registry or a local `./charts/guardian` checkout), indicating your existing cert-manager issuer:

```bash
helm upgrade --install guardian oci://ghcr.io/veil-net/guardian/charts/guardian \
  --namespace guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=letsencrypt-prod \
  --set tls.issuerRef.kind=ClusterIssuer \
  --set secrets.guardianCredentialExistingSecret=guardian-credential
```

For the `dev-latest` channel chart and images, pass `--version 0.0.0-dev --set image.tag=dev-latest`. For a namespace-scoped `Issuer` instead of a `ClusterIssuer`, set `--set tls.issuerRef.kind=Issuer`.

## TLS and cert-manager

- **Edge TLS (`<fullname>-edge-tls`):** Requested as a `cert-manager.io/v1` `Certificate` for `hostname` (and optional `hostIp`) from `tls.issuerRef` and mounted into Caddy (`GUARDIAN_TLS=own`) as `/etc/caddy/tls/{server.crt,server.key}`.
- **Private enterprise CA:** If `tls.issuerRef` is backed by a private CA that nodes do not trust by default, set `--set tls.embedEdgeCaForOtlp=true` (or pass `--set tls.otlpCaSecretName=<secret>` containing `ca.crt`) so commissioned node manifests embed the CA for OTLP/gRPC export.
- **Internal PKI (`<fullname>-internal-ca`, `<fullname>-postgres-tls`, `<fullname>-keycloak-tls`):** Created automatically via a namespace-scoped cert-manager self-signed CA. Postgres enforces TLS 1.2+/1.3 with FIPS suites; Keycloak's `initContainer` converts cert-manager's PKCS12 keystore (`Modern2023` by default) into strict-FIPS `BCFKS` stores in memory using Keycloak's bundled BC-FIPS jars.
- **Certificate renewal rollouts:** Caddy (`GUARDIAN_TLS=own`) and the Postgres/Keycloak `initContainer` TLS staging steps read their TLS Secrets at Pod startup. When cert-manager rotates `<fullname>-edge-tls` or internal TLS Secrets, roll those workloads (e.g. via [Stakater Reloader](https://github.com/stakater/Reloader) using `workloadAnnotations`, such as `--set-string 'workloadAnnotations.reloader\.stakater\.com/auto=true'`, or a scheduled `kubectl rollout restart`).

## Routing and Ingress

- **Default (`edge.service.type=LoadBalancer`):** Caddy exposes TCP 443 directly, carrying HTTPS, HTTP/2, OTLP/gRPC (`/opentelemetry.proto.collector.*`), MCP (`/mcp`), Keycloak (`/auth`), public CRLs (`/ca/*`), and node renewal (`POST /nodes/<uuid>/credential`) while keeping Postgres, Prometheus, and operator API routes unreachable from outside the cluster.
- **Kubernetes Ingress (`ingress.enabled=true`):** When routing through an existing Ingress controller, set `edge.service.type=ClusterIP`, `ingress.enabled=true`, and configure TLS passthrough (recommended so Caddy handles HTTP/2 + OTLP/gRPC and exact method/path filtering) via `ingress.annotations`.
- **Cloudflare Tunnel (`cloudflared.enabled=true`):** Create a Secret with key `cloudflared_token`, set `cloudflared.tokenExistingSecret`, and set `edge.service.type=ClusterIP` if you do not want a direct public LoadBalancer. The chart runs `cloudflared` with `--protocol http2` (requires outbound **TCP 7844** to Cloudflare so OTLP/gRPC `grpc-status` trailers reach nodes). In the Cloudflare dashboard (**Networking → Tunnels → Routes → Published application**), configure:
  - **Service URL:** `https://caddy-tunnel:8444` (internal-only Service restricted by `NetworkPolicy` to `cloudflared` pods alone, preserving `CF-Connecting-IP`)
  - **Additional application settings → TLS:**
    - **Origin Server Name:** your `hostname`
    - **CA Pool:** `/etc/cloudflared/ca/ca.crt` if Caddy's edge certificate is issued by a private CA (with `cloudflared.originCaSecretName` set), or empty if publicly trusted
    - **Disable TLS certificate verification:** **Off**
    - **Match SNI to host:** **Off**
    - **Use HTTP/2 to origin:** **On**
  - **Per-domain gRPC toggle:** go to **Account home → your domain → Network → gRPC: On** (not under Tunnels; DNS record must be proxied). `GUARDIAN_OTLP_CA_FILE` is automatically omitted in Cloudflare mode so nodes validate Cloudflare's public edge certificate.
  - **Edge hardening** (also printed by `./setup.sh --target k8s`): under **SSL/TLS → Edge Certificates**, set **Minimum TLS Version** to **TLS 1.2** (or **1.3**), **Always Use HTTPS: On**, **Automatic HTTPS Rewrites: On**, and **HSTS: On** (12 months, include subdomains). Under **Security → WAF → Custom rules**, block Cloudflare's alternate/orbit ports with `(http.host eq "<hostname>" and not (cf.edge.server_port in {80 443}))` → **Block** (or `cf.edge.server_port ne 443` to refuse port 80 outright). Under **Security → WAF → Rate limiting rules**, rate-limit `POST`s to `/auth/realms/*/login-actions/authenticate`, `/auth/realms/*/protocol/openid-connect/token`, and `/oauth/token`. Optionally restrict `/auth/admin*` and `/auth/realms/master*` (and the console) with Cloudflare Access or IP allowlists while keeping `/nodes/*/credential`, `/ca/*`, and `/opentelemetry.proto.collector.*` reachable by nodes.

## Profiles, identity modes, and secrets

- **Profiles:** Set `profile` to `us-dod` (default), `au-ism`, or `uk-mod`, matching [`profiles/`](../profiles/).
- **Brokered SSO:** Set `mode=brokered` and populate `brokered.*` (`idpIssuer`, `idpAuthUrl`, `idpTokenUrl`, `idpJwksUrl`, `idpClientId`, `idpClientSecret`, and `group*`).
- **Offline / air-gapped clusters:** Mirror the GHCR images into your private registry, set `image.namespace` and `image.tag`, set `overlay.confluxUpdates=false`, and point `tls.issuerRef` at your internal cert-manager CA issuer.
- **Secrets persistence:** When `secrets.existingSecret` is empty, the chart generates all internal credentials once (annotated `helm.sh/resource-policy: keep` so `helm uninstall` does not destroy `guardian_seal_key` for retained Postgres PVCs) and preserves them across `helm upgrade` via Helm's `lookup`. For GitOps (Argo CD / Flux) where `lookup` is disabled, pre-create a Secret (e.g. via External Secrets Operator or Sealed Secrets) with all keys listed in `charts/guardian/values.yaml` and pass `secrets.existingSecret`.

## Architecture notes

- **API + OTel Collector sidecar:** The OTel Collector runs as a sidecar in the `api` Pod sharing an in-memory `emptyDir` for `/srv/app/collector/nodes.tokens` (`0600`, seeded with a random unissued token by an `initContainer` and overwritten atomically by the API at bootstrap), with `hostAliases` routing `api` over pod loopback to avoid kube-proxy hairpin NAT while exposing separate `api` (`3001`) and `collector` (`4317`/`8889`) Services.
- **Upgrading existing clusters & Keycloak `master` realm hardening:** Fresh installs import the chart's realm template with realm `guardian`'s built-in `admin-cli` disabled. Because Keycloak only runs `--import-realm` against an empty database, clusters upgraded in place from an earlier release should also disable `admin-cli` in realm `guardian` (**Clients → `admin-cli` → Enabled: Off, Direct access grants: Off**; leave `master`'s `admin-cli` enabled; see [identity.md](identity.md#clients)). Unlike Docker Compose (`reconcile_keycloak` in `setup.sh`), the Kubernetes chart does not automatically reconcile Keycloak's `master` realm or re-apply profile/hostname changes onto an existing `guardian` realm on upgrade — after initial install, harden `master` in the Keycloak Admin Console (AC-8 login banner, `CONFIGURE_TOTP` default required action, OTP policy, lockout/password/session/event policies matching your compliance profile).
- **NetworkPolicies (`networkPolicy.enabled=true`):** Mirror Docker Compose's `guardian-internal` and `guardian-edge` isolation: Postgres accepts TLS connections only from Keycloak and API; Prometheus only from API; MCP, App, and Caddy restrict egress strictly to their required internal backends and DNS; Caddy's tunnel port `8444` accepts ingress solely from `cloudflared`.
