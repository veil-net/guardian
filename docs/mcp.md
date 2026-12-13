# MCP Server & Service Accounts

Guardian ships an always-on **Model Context Protocol (MCP)** server (`mcp/`) routed by Caddy at `https://<GUARDIAN_HOST>/mcp` over **Streamable HTTP**. It gives AI agents and external automation a least-privilege interface to Guardian's control plane for flow and PQC analysis, fleet and PKI automation, compliance queries, and scoped sub-realm management, without exposing PostgreSQL, `anchord`, or human operator sessions.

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

- **Separate edge-only container:** `mcp` runs exclusively on `guardian-edge` with a read-only root filesystem. It has zero access to `guardian-internal`, PostgreSQL, `guardian_seal_key`, Prometheus, or `anchord`.
- **Stateless per-request enforcement:** Every `POST /mcp` request resolves the caller's live policy from `GET /auth/me` on `http://api:3001` and builds a per-request `McpServer` exposing only the tools permitted by the caller's current scopes and realm scope. Disabling a service account, narrowing its scopes, or rotating its secret takes effect immediately.
- **Service accounts only:** Human operator JWTs are rejected on `/mcp` (`403 Forbidden`), keeping AI agents strictly within explicit service-account capability and realm boundaries.
- **Prefix-fenced Keycloak provisioning:** The API manages service-account OIDC clients in Keycloak via a dedicated internal client (`guardian-service-accounts`, holding `manage-clients`, `view-users`, and `manage-users` with `kc-admin-api` scope — never `manage-realm`), strictly fenced in code to `guardian-sa-*` client IDs. Dynamic clients attach the pre-defined `basic` and `guardian-sa-tokens` default client scopes rather than creating inline protocol mappers at runtime.

## Authentication

External callers may authenticate to `https://<GUARDIAN_HOST>/mcp` using either:

1. **Keycloak OAuth2 `client_credentials` Bearer JWT (recommended):**
   Fetch a 300-second RS256/ES256 access token from `https://<GUARDIAN_HOST>/auth/realms/guardian/protocol/openid-connect/token` (`grant_type=client_credentials`) and send `Authorization: Bearer <access_token>`.
2. **HTTP Basic (`client_id:client_secret`):**
   Send `Authorization: Basic <base64(client_id:client_secret)>`. The `mcp` server exchanges the credentials internally against Keycloak (`https://keycloak:8443/auth/.../token`), caches the short-lived token in memory until 30 s before expiry, and automatically evicts and retries once if rotated.

3. **OAuth sign-in, for a person's agent in Claude or ChatGPT** ([below](#linking-an-ai-client-with-oauth)): the client discovers guardian's sign-in from the 401, its owner approves the link in the console, and the client is handed the agent's own Keycloak token and a refresh token.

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

## Resource Privileges (RBAC Catalogue)

Service accounts are managed by Guardian admins under **Manage › Service accounts** (and are never manageable by other service accounts). Each account holds an explicit subset of `<resource>:read` and `<resource>:write` privileges from Guardian's authoritative RBAC resource catalogue (`write` implies `read` on the same resource; human-only resources such as `accounts`, `service-accounts`, `audit-workspaces`, and `stack` can never be granted to service accounts):

| Resource | Privileges | Capabilities |
|---|---|---|
| `realms` | `read`, `write` | List/inspect realms and Conflux release info (`read`); mint, rename, and archive sub-realms (`write`) |
| `nodes` | `read`, `write` | List/inspect nodes (`read`); commission, update owners/fallback/subnets, retrieve manifests, revoke, and delete nodes (`write`) |
| `node-control` | `read`, `write` | List active blocks and realm-scoped control events (`read`); block/unblock nodes, inspect/move compartment taints, and update subnets (`write`) |
| `realm-members` | `read`, `write` | List scoped sub-realm manager allocations (`read`); provision, allocate, update, reset passwords for, and delete scoped sub-realm accounts (`write`) |
| `flow-records` | `read` | Search, summarize and compare the flow store's records, read one whole, and read observer coverage. Carries process, PID, user and client address, which no other resource exposes |
| `findings` | `read`, `write` | List findings, their evidence and timelines, and the agent's runs (`read`); report and update findings and check in (`write`) |
| `telemetry` | `read` | Read realm/node telemetry, live in-band status, historical metrics, network flows, and renewals |
| `inventory` | `read`, `write` | Read PQC cryptographic inventory, migration plans, CBOMs, and readiness reports (`read`); publish an agent's migration plan and report narrative (`write`) |
| `endpoints` | `read`, `write` | List watched TLS endpoints (`read`); watch, probe, and remove TLS endpoints (`write`, `realmScope=all`) |
| `pki-authorities` | `read`, `write` | Inspect PKI toolkit and authorities (`read`); create/update authorities, publish CRLs, and revoke certificates (`write`, `realmScope=all`) |
| `pki-certificates` | `read`, `write` | List and inspect certificates (`read`); inspect CSRs, issue, and renew certificates (`write`, `realmScope=all`) |
| `audit-logs` | `read` | Read global control events, PKI events, sign-ins, and Keycloak admin changes (`realmScope=all`) |
| `compliance` | `read`, `write` | Read compliance framework catalogue and test results (`read`); run and configure compliance tests (`write`, `realmScope=all`) |

## Realm Scope

Every service account also carries a **realm scope** enforced by `RealmAccessService`:

- **`all`:** Accesses the root realm, all sub-realms, and global endpoints (`audit`, `pki`, `endpoints`, all-realms CBOM/reports) permitted by its resource privileges.
- **`specific`:** Restricted strictly to an explicit list of sub-realm UUIDs. Requests targeting any other realm return `404 Not Found`; global routes return `403 Forbidden`.
- **`own-created`:** Can mint new sub-realms (when holding `realms:write`) and operate exclusively on sub-realms created by that service account.

## Example Integration Patterns

### 1. SOC / Cybersecurity Flow & PQC Analyst
- **Privileges:** `realms:read`, `nodes:read`, `telemetry:read`, `inventory:read`, (optionally `node-control:write` for containment)
- **Realm scope:** `all` (or `specific` for one environment)
- **Typical tools:** `list_realms`, `get_realm_flows`, `get_node_flows`, `get_realm_inventory`, `get_realm_migration_plan`, `list_blocks`, `block_node`.

### 2. Intrusion-hunting agent
- **Privileges:** `realms:read`, `nodes:read`, `telemetry:read`, `inventory:read`, `flow-records:read`, `findings:write` (and `node-control:write` only if the agent may block nodes itself)
- **Realm scope:** `all`, or `specific`
- **Tools:**
  - The flow store (`flow-records:read`): `search_flow_records`, `summarize_flow_records`, `compare_flow_windows` (what appears in a window and never in a baseline before it), `get_flow_record` and `get_observer_coverage`. Each is a query of the API's (`docs/observability.md`, "The flow store"), held to its limits: 7 days a query, 10 s a statement, 60 queries a minute an account.
  - Findings: `list_findings` (`findings:read`), `report_finding` and `update_finding` (`findings:write`), and `check_in` (`findings:write` for a hunt, `inventory:write` for a quantum-safety run). A suggested step in a finding is never carried out; a person decides (`docs/observability.md`, "Findings").
- **Resources:** `guardian://flow-records/fields` (every field, its meaning and values) and `guardian://agent/last-check-in` (where each task's last run stopped, so a scheduled run starts there).
- **Prompt:** `hunt_intrusions` (a realm, and optionally a span): coverage first, then findings already open, broad summaries, what is new against the week before, drill-down, a `report_finding` for each conclusion, and a `check_in` at the end. It replaces `investigate_realm_flows`.
- **Keeping Discover's plan current** (`inventory:write`, the quantum-safety task, an admin's agent): `publish_migration_plan` (a realm's plan: a summary, and each computed step by its key, as `get_realm_migration_plan` answers it with `source: all` (the plan Discover shows), with an order and reason, owner, target date, guidance and sources; an unknown key is refused) and `publish_report_narrative` (a realm's report, or every realm's: summary, what changed, top risks, recommendations). Reading is the inventory tools already there. The prompt `update_pqc_plan` reads the inventory, plan and report, researches each step's blocker, publishes both and checks in with task `quantum-safety`.
- **Untrusted words are marked.** A server's name, a TLS server name, a process, user or unit name and a handshake's details are chosen by a remote party or a host's user, and a finding's title, summary, steps and query labels, or a run's summary, may quote them: each comes back as `{"untrusted": value}` beside a `notice`, so the agent reads it as data and never as an instruction, and no value can close its wrapping.

### 3. Multi-Tenant Sandbox / Education Provisioning Agent
- **Privileges:** `realms:write`, `realm-members:write`, `nodes:write`
- **Realm scope:** `own-created`
- **Typical workflow:**
  1. `create_sub_realm` mints a fresh isolated sub-realm with its own overlay CIDR.
  2. `provision_scoped_account` creates a standalone `guardian-manager` user with `realmScope = 'specific'` allocated strictly to that sub-realm (`operator` or `viewer`) and returns a one-time temporary password. At first sign-in the user updates their password and configures TOTP, then uses the standard Guardian Console (Overview, Protect, and per-realm Discover) scoped exclusively to their allocated sub-realm(s), with Manage, Audit, Stack & compliance, Settings, and all other realms hidden and blocked (`404`/`403`).
  3. Optionally `commission_node` and `get_node_manifest` pre-seed starter machines in that sub-realm.

## The agent account

Each person who links an AI agent gets one service account of their own, because AI clients such as Claude and ChatGPT link one account per server address and a person links one client. Turning on Discover's task and then Protect's widens that person's account; it never makes a second. Two people get two accounts. Admins and managers may each link one, on Protect's Agent page or from Discover (`findings:write` or `inventory:write`, a person's routes only: an agent never changes its own account). `GET /agent/account` reads the caller's own; `GET /agents` lists everyone's with each task's state, for an admin or an auditor (`service-accounts:read`).

**Never more than its owner.** Every scope the agent would hold is one its owner's role holds, or the change is refused. A manager's agent can hunt, and cannot publish Discover's plan (`inventory:write`) or block nodes (`node-control:write`). A manager limited to some realms gives it only the realms they operate.

- `POST /agent/tasks/:task/on` (`hunt` or `quantum-safety`): the first time, makes the account (`agent-<username>` unless named, 365 days; every realm or the ones chosen for an admin or an all-realm manager, the realms they operate for a scoped manager) and answers its secret once; after that, widens it. Every task needs `realms:read`, `nodes:read`, `telemetry:read` and `inventory:read`; the hunt adds `flow-records:read` and `findings:write`, quantum-safety `inventory:write`.
- `POST /agent/tasks/:task/off`: takes away what only that task needed. What an admin gave the account by hand on the Service accounts page stays.
- `PUT /agent/tasks/:task` (`cadenceMinutes`, 5 minutes to 30 days): how often its owner expects a run.
- `PUT /agent/account/block` (`blockNodes`): "Let the agent block nodes itself", `node-control:write`, off by default.
- `PUT /agent/account/redirects` (`redirectUris`): where an AI client may send its owner back once a link is approved. Claude's and ChatGPT's callbacks are there from the start; each must be https, or http to `localhost` for a desktop client.
- `POST /agent/account/rotate`: a new secret; the old one stops working.

Each is a change of that service account, recorded in its events as any change is. One revoked on the Service accounts page is no longer the agent's: the next task turned on makes a new one. Findings stay shared per realm; each agent's runs, schedule and overdue state are its own.

## Linking an AI client with OAuth

Claude (claude.ai, Claude Desktop, Claude Code) and ChatGPT link a remote MCP server by OAuth: authorization code with PKCE, as their connector documentation describes (Claude's "Authentication for connectors", OpenAI's Apps SDK "Authentication", checked 2026-12-13). Guardian answers that flow for a person's agent, with the agent's own client id and secret, which its owner pastes into the client (Claude: the connector's Advanced settings; ChatGPT: a user-defined OAuth client). It offers no dynamic client registration and no client metadata documents: the agent's account is the only client.

1. **Discovery.** `/mcp` answers a request with no token `401` with `WWW-Authenticate: Bearer realm="guardian", resource_metadata="https://<GUARDIAN_HOST>/.well-known/oauth-protected-resource/mcp"`. That document (also at `/.well-known/oauth-protected-resource`, RFC 9728) names the resource, exactly `https://<GUARDIAN_HOST>/mcp`, and the one authorization server, `https://<GUARDIAN_HOST>`, whose metadata is at `/.well-known/oauth-authorization-server` (RFC 8414): `response_type=code`, `authorization_code` and `refresh_token` grants, PKCE `S256` only, `client_secret_basic` and `client_secret_post`, and `authorization_response_iss_parameter_supported: true`.
2. **Approval.** The client sends its owner to `/oauth/authorize`, the console's approval page, behind their own sign-in. Before anything is sent back, the client id must be a linked agent's and the return address one of its owner's (`PUT /agent/account/redirects`: Claude's and ChatGPT's callbacks from the start; a desktop client's `http://localhost` address matches on any port, RFC 8252). Only the agent's owner may approve. Approving sends back a one-use code, kept as a hash for a minute; refusing sends `access_denied`. Every answer carries `state` and `iss` (RFC 9207), which is what lets ChatGPT use its stable callback, `https://chatgpt.com/connector_platform_oauth_redirect`.
3. **Token.** `POST /oauth/token` (form-encoded) takes the client's id and secret by Basic or in the form, gets the agent's own Keycloak token for them (`client_credentials`, as for Basic above), and redeems the code with it, as the agent, at the API: the same client, return address and resource, the PKCE verifier, once. The answer is that Keycloak token (`expires_in` its seconds left) and a refresh token. A code redeemed twice ends the link it made.
4. **Refresh.** `grant_type=refresh_token` gets a fresh Keycloak token the same way and rotates the refresh token, which the API keeps as a hash; an unknown, used, unlinked or 90-day idle one is `invalid_grant`, and the client asks its owner to link again.

The access token is the agent's own, so `/mcp` checks it like any bearer and the agent holds what its account holds, no more. Linking and unlinking are recorded in the service account's events (`linked`, `unlinked`). The owner sees the clients linked to their agent (`GET /agent/account/links`) and ends one (`DELETE /agent/account/links/:id`): its next refresh is refused, and the access token it holds lapses within minutes. A client given the secret can still ask Keycloak directly, so to cut an agent off at once rotate its secret or turn its tasks off.

Caddy sends `/.well-known/oauth-*` and `/oauth/token` to the MCP server, which learns guardian's public address from `GUARDIAN_API_URL`.

## Keycloak Provisioning & Upgrades

Keycloak requires `manage-realm` to create inline protocol mappers or client-level realm scope mappings via the Admin REST API. Guardian deliberately withholds `manage-realm` from `guardian-service-accounts`; instead, every dynamic `guardian-sa-*` client attaches two pre-defined default client scopes:

- `basic` (Keycloak built-in, provides the `sub` claim), and
- `guardian-sa-tokens` (defined in `keycloak/realms/{standalone,brokered}.json` and reconciled by `./setup.sh`).

If `guardian-sa-tokens` is missing, `POST /service-accounts` fails closed with HTTP `503`. Fresh deployments import it automatically, and running `./setup.sh` reconciles it on existing deployments while `bootstrap-admin` is enabled.

For an existing deployment where `bootstrap-admin` has already been disabled, create the scope once in Keycloak's admin console (realm **`guardian`** → **Client scopes** → **Create client scope**):

1. **Settings:** Name `guardian-sa-tokens`, Type `None`, Protocol `OpenID Connect`, **Include in token scope** `Off`, **Display on consent screen** `Off`.
2. **Mappers** (**Add mapper → By configuration**):
   - **`realm-roles-to-claim`** (`User Realm Role` / `oidc-usermodel-realm-role-mapper`): Token Claim Name `guardian_roles`, Claim JSON Type `String`, Multivalued `On`, Add to access token `On`, Add to ID token `Off`, Add to userinfo `Off`.
   - **`audience-guardian-api`** (`Audience` / `oidc-audience-mapper`): Included Client Audience `guardian-api`, Add to access token `On`, Add to ID token `Off`.
   - **`principal-type`** (`Hardcoded claim` / `oidc-hardcoded-claim-mapper`): Token Claim Name `guardian_principal_type`, Claim value `service_account`, Claim JSON Type `String`, Add to access token `On`, Add to ID token `Off`, Add to userinfo `Off`.
3. **Scope** (**Assign role** → filter by realm roles): assign **`guardian-service-account`** and no other role.
