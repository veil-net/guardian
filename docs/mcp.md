# MCP Server & Service Accounts

Guardian ships an always-on **Model Context Protocol (MCP)** server (`mcp/`) routed by Caddy at `https://<GUARDIAN_HOST>/mcp` over **Streamable HTTP**. It gives AI agents and external automation a generic, least-privilege interface to Guardian's control plane—supporting cybersecurity flow and PQC analysis, fleet and PKI automation, compliance queries, and multi-tenant sub-realm sandboxes—without exposing Postgres, `anchord`, or human operator sessions.

## Architecture & Security Boundary

```
External agent / MCP client
   │  HTTPS (Bearer Keycloak JWT or HTTP Basic client_id:client_secret)
   ▼
caddy (:443 / :8444)  ──▶  /mcp  ──▶  mcp (NestJS, guardian-edge only)
                                         │  Bearer JWT + X-Forwarded-For
                                         ▼
                                      api:3001 (JwtStrategy + RolesGuard + RealmAccessService)
```

- **Separate edge-only container:** `mcp` runs exclusively on `guardian-edge` with a read-only root filesystem. It has zero access to `guardian-internal`, Postgres, `guardian_seal_key`, Prometheus, or `anchord`.
- **Stateless per-request enforcement:** Every `POST /mcp` request resolves the caller's live policy from `GET /auth/me` on `http://api:3001` and builds a per-request `McpServer` exposing only the tools permitted by the caller's current scopes and realm scope. Disabling a service account, narrowing its scopes, or rotating its secret takes effect immediately.
- **Service accounts only:** Human operator JWTs are rejected on `/mcp` (`403 Forbidden`), keeping AI agents strictly within explicit service-account capability and realm boundaries.
- **Prefix-fenced Keycloak provisioning:** The API manages service-account OIDC clients in Keycloak via a dedicated internal client (`guardian-service-accounts`) strictly fenced in code to `guardian-sa-*` client IDs.

## Authentication

External callers may authenticate to `https://<GUARDIAN_HOST>/mcp` using either:

1. **Keycloak OAuth2 `client_credentials` Bearer JWT (recommended):**
   Fetch a 300-second RS256/ES256 access token from `https://<GUARDIAN_HOST>/auth/realms/guardian/protocol/openid-connect/token` (`grant_type=client_credentials`) and send `Authorization: Bearer <access_token>`.
2. **HTTP Basic (`client_id:client_secret`):**
   Send `Authorization: Basic <base64(client_id:client_secret)>`. The `mcp` server exchanges the credentials internally against Keycloak (`https://keycloak:8443/auth/.../token`), caches the short-lived token in memory until 30 s before expiry, and automatically evicts and retries once if rotated.

Example MCP client configuration:

```json
{
  "mcpServers": {
    "guardian": {
      "url": "https://guardian.example.gov/mcp",
      "headers": {
        "Authorization": "Basic <base64(guardian-sa-xxxxxxxx:client-secret)>"
      }
    }
  }
}
```

## Capability Scopes

Service accounts are managed by Guardian admins under **Manage › Service accounts** (and are never manageable by other service accounts). Each account holds an explicit subset of these 12 generic scopes:

| Scope | Capabilities |
|---|---|
| `realms:read` | List and inspect overlay realms within realm scope; read Conflux release info |
| `realms:manage` | Mint, rename, and archive sub-realms |
| `accounts:read` | List scoped sub-realm manager allocations (`realm_members`) |
| `accounts:provision-scoped` | Provision, update, reset password, enable/disable, and delete sub-realm-scoped `guardian-manager` accounts |
| `nodes:read` | List and inspect nodes and active blocks in scoped realms |
| `nodes:manage` | Commission nodes, retrieve enrolment manifests, revoke and delete nodes, manage served subnets |
| `nodes:control` | Block/unblock nodes, inspect and move compartment taints, manage served subnets |
| `telemetry:read` | Read realm/node telemetry, live in-band status, historical metrics, network flows, and renewals |
| `inventory:read` | Read PQC cryptographic inventory, migration plans, CBOMs, and readiness reports |
| `audit:read` | Read control events, renewals, compliance test runs, sign-ins, and Keycloak admin changes |
| `pki:read` | List PKI authorities, certificates, watched TLS endpoints, and PKI events (`realmScope=all`) |
| `pki:manage` | Inspect CSRs, issue/renew certificates, watch and probe TLS endpoints (`realmScope=all`) |

## Realm Scope

Every service account also carries a **realm scope** enforced by `RealmAccessService`:

- **`all`:** Accesses the root realm, all sub-realms, and global endpoints (`audit`, `pki`, all-realms CBOM/reports) permitted by its capability scopes.
- **`specific`:** Restricted strictly to an explicit list of sub-realm UUIDs. Requests targeting any other realm return `404 Not Found`; global routes return `403 Forbidden`.
- **`own-created`:** Can mint new sub-realms (when holding `realms:manage`) and operate exclusively on sub-realms created by that service account.

## Example Integration Patterns

### 1. SOC / Cybersecurity Flow & PQC Analyst
- **Scopes:** `realms:read`, `nodes:read`, `telemetry:read`, `inventory:read`, (optionally `nodes:control` for containment)
- **Realm scope:** `all` (or `specific` for one environment)
- **Typical tools:** `list_realms`, `get_realm_flows`, `get_node_flows`, `get_realm_inventory`, `get_realm_migration_plan`, `list_blocks`, `block_node`, plus the `investigate_realm_flows` prompt.

### 2. Multi-Tenant Sandbox / Education Provisioning Agent
- **Scopes:** `realms:manage`, `accounts:provision-scoped`, `nodes:manage`
- **Realm scope:** `own-created`
- **Typical workflow:**
  1. `create_sub_realm` mints a fresh isolated sub-realm with its own overlay CIDR.
  2. `provision_scoped_account` creates a standalone `guardian-manager` user with `realmScope = 'specific'` allocated strictly to that sub-realm (`operator` or `viewer`) and returns a one-time temporary password. At first sign-in the user updates their password and configures TOTP, then uses the standard Guardian Console (Overview, Protect, and per-realm Discover) scoped exclusively to their allocated sub-realm(s), with Manage, Audit, Stack & compliance, Settings, and all other realms hidden and blocked (`404`/`403`).
  3. Optionally `commission_node` and `get_node_manifest` pre-seed starter machines in that sub-realm.
