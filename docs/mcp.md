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

External callers may authenticate to `https://<GUARDIAN_HOST>/mcp` using one of:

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
  - The flow store (`flow-records:read`): `search_flow_records`, `summarize_flow_records`, `compare_flow_windows` (what appears in a window and never in a baseline before it), `get_flow_record` and `get_observer_coverage`. Each is a query of the API's (`docs/observability.md`, "The flow store"), held to its limits: 7 days a query, 10 s a statement, 60 queries a minute and 4 in flight a service account (10 in flight across guardian), so an agent runs them one after another. A summary's `serverName` group is a record's `server` (the name its client asked for, else its address). `compare_flow_windows` takes a baseline that ends no later than the window's start, each at most 7 days; a search's next page passes the first page's `sort` and `order` with its cursor, which carries its window (a `from` or `to` given again must be the same).
  - Findings: `list_findings` (`findings:read`; a page, `{ items, next }`), `report_finding` and `update_finding` (`findings:write`), `check_in` (`findings:write` for a hunt, `inventory:write` for a quantum-safety run), and `get_last_check_in` (`findings:read` or `inventory:read`; optionally a realm), which answers what the last check-in resource below does, for a client that reads no resources (ChatGPT). A finding's saved queries keep each tool's arguments as it ran them, its window among them (`from` and `to` are required, since the window a query ran over cannot be known later), without the realm (the finding's) or a search's cursor; arguments the tool would refuse, or no window, are refused before anything is written. A block, unblock or revoke step names its node, or the MCP refuses it; a saved window out of order or over 7 days, and a `firstSeen` after `lastSeen` or either more than five minutes in the future, are the API's 400 on the same call. A suggested step in a finding is never carried out; a person decides (`docs/observability.md`, "Findings").
  - Runs and check-ins are a person's agent's, made on Protect's Agent page: an account made by hand on the Service accounts page can hunt and report findings, but its `check_in` is refused, and the last check-in answers `null` for it with a note saying why.
- **Resources:** `guardian://flow-records/fields` (every field, its meaning and the values the store holds; under `details`, beside a list the Collector cut, how many entries the client offered, `<list>.offered`, so an agent reads "offered 4,000, kept 64") and `guardian://agent/last-check-in` (for each task, where the next run over every realm the account sees starts, `from`: the earliest of where each realm's latest checked-in span ended and, for a realm never named in one, one of the task's cadence back; with the realm furthest behind, `behind`, and the newest check-in that named it, `run`, whose span may end before `from`, null if it has none; `null` only when the account is no one's agent or covers no realm), with `guardian://agent/last-check-in/{realmId}` for one realm (where the latest span of a check-in that named it ended, or one cadence back, with its newest check-in; a realm the account may not see is refused). A run starts there.
- **Prompt:** `hunt_intrusions` (a realm, or every realm the account can see, and optionally a span): one span for every realm of the run, from the last check-in resource's `from` (or `get_last_check_in`'s) (that realm's when one is named, else every realm's; the last hour if it is `null`) but no more than the 7 days a query spans (a run that starts later than the check-in says in its check-in what it did not hunt); for each realm, coverage first, then findings already open, broad summaries, what is new against the week before, drill-down and a `report_finding` for each conclusion; then one `check_in` naming every realm hunted. A check-in moves where the next run starts for each realm it names, so a run over every realm names every realm it covered. It replaces `investigate_realm_flows`.
- **Keeping Discover's plan current** (`inventory:write`, the quantum-safety task, an admin's agent): `publish_migration_plan` (a realm's plan: a summary, and each computed step by its key, as `get_realm_migration_plan` answers it with `source: all` (the plan Discover shows), with an order and reason, owner, target date, guidance and sources; an unknown key is refused) and `publish_report_narrative` (a realm's report, or, for an account scoped to all realms, every realm's: summary, what changed, top risks, recommendations). Reading is the inventory tools already there. The prompt `update_pqc_plan` reads the inventory, plan and report, researches each step's blocker, publishes both and checks in with task `quantum-safety`, over the inventory's window up to its last record; it never blocks a node.
- **Untrusted words are marked.** A server's name, a TLS server name, a process, user or unit name, an SSH key exchange's name (`group`, which the far end may choose) and a handshake's details are chosen by a remote party or a host's user, and a finding's key, title, summary, steps, query labels and query arguments, or a run's summary, may quote them: from the flow-store, findings and run tools and the last check-in, each comes back as `{"untrusted": value}` beside a `notice`, so the agent reads it as data and never as an instruction, and no value can close its wrapping. The marks replace the API's own `untrusted` list, which is not passed on. For an agent (an account holding `inventory:write`), `get_realm_inventory`, `get_realm_migration_plan`, `get_realm_inventory_service` and both readiness reports mark the same way every server name (and the `name:port` a report's example, or a step's subject and key, makes of it), application, TLS server name, key-exchange group, a pair's handshake evidence and the `why` built from it, and an agent's report sections (not when or from what it wrote them, nor the report's compliance catalogue and what it left out, which are guardian's); a step's key is passed back to `publish_migration_plan` as the string inside its mark. Other clients read those answers unchanged, and certificate names, the CBOM and the machine list are never marked.

### 3. Multi-Tenant Sandbox / Education Provisioning Agent
- **Privileges:** `realms:write`, `realm-members:write`, `nodes:write`
- **Realm scope:** `own-created`
- **Typical workflow:**
  1. `create_sub_realm` mints a fresh isolated sub-realm with its own overlay CIDR.
  2. `provision_scoped_account` creates a standalone `guardian-manager` user with `realmScope = 'specific'` allocated strictly to that sub-realm (`operator` or `viewer`) and returns a one-time temporary password. At first sign-in the user updates their password and configures TOTP, then uses the standard Guardian Console (Overview, Protect, and per-realm Discover) scoped exclusively to their allocated sub-realm(s), with Manage, Audit, Stack & compliance, Settings, and all other realms hidden and blocked (`404`/`403`).
  3. Optionally `commission_node` and `get_node_manifest` pre-seed starter machines in that sub-realm.

## The agent account

Each person who links an AI agent gets one service account of their own, because AI clients such as Claude and ChatGPT link one account per server address and a person links one client. Turning on Discover's task and then Protect's widens that person's account; it never makes a second. Two people get two accounts. Admins and managers may each link one, on Protect's Agent page or from Discover (`findings:write` or `inventory:write`, a person's routes only: an agent never changes its own account). `GET /agent/account` reads the caller's own; `GET /agents` lists everyone's with each task's state, for an admin or an auditor (`service-accounts:read`).

**Never more than its owner.** Every scope the agent would hold is one its owner's role holds, or the change is refused. A manager's agent can hunt, and cannot publish Discover's plan (`inventory:write`) or block nodes (`node-control:write`). A manager limited to some realms gives it only the realms they operate. It stays so when the owner changes: when an admin changes a person's role, limits them to some realms, disables or deletes them (Accounts), or gives a manager of every realm one realm, removes them from a realm or lowers them to viewer (a realm's members), their agent comes down to what they now hold in the same change, recorded in its events under that admin: a task their role no longer allows goes off, blocking goes when they may not block, a scope their role lacks goes, its realms narrow to those they still operate, and with no realm left, nothing their role lets it read, or no task on, it is disabled, holding only what an agent with no task holds (the base reads, and blocking where it was on and they may still block; a person left no role keeps the base reads on the disabled account). It is never widened back: the owner turns a task on again. The same check also takes back the scopes of a task that is off, or of blocking that is off, should a change have stopped half way. Keycloak is asked for the person's role only when they have an agent; if the agent cannot follow, the change is still made and answered 503: disable the agent on Service accounts, or guardian brings it down within the hour. Guardian also checks every agent against its owner's role and realms when the API starts and each hour after, recorded under `guardian`, so a role the agency IdP changes in brokered mode, or one changed in Keycloak directly, reaches the agent within the hour. On the Service accounts page an admin may disable or revoke an agent's account, enable it while a task is on, or set its expiry or its realms (a realm it already holds may be sent back unchanged; one added must be one its owner operates, for a manager of some realms), but not change its scopes, which follow its owner's tasks, nor add a realm its owner does not operate, nor enable it with every task off (the answer asks the admin to have its owner turn a task on from their Agent page): each is a 409, after a body that is not valid (400) or names a realm that does not exist (404) has been answered so.

- `POST /agent/tasks/:task/on` (`hunt` or `quantum-safety`): the first time, makes the account (`agent-<username>` unless named, with a short suffix when another account has that name; 365 days; every realm or the ones chosen for an admin or an all-realm manager, the realms they operate for a scoped manager; `realmIds` only with `realmScope: "specific"`) and answers its secret once; after that, widens it, and enables it again if guardian disabled it because every task went off or its owner was left nothing (one an admin disabled stays disabled). A `name` is taken only when the account is made. Each time, a scoped manager's agent keeps only the realms they still operate (those they operate now, if none of its own is left), and an account ending within 30 days is renewed for 365 days: that is how its owner renews it (rotating the secret does not). An expired account is renewed only with a new secret, rotated before it is valid again and answered once as `clientSecret`, so a task turned on never brings back the secret it gave up (an admin who extends an expired agent on Service accounts keeps its secret: Rotate secret on the Agent page makes a new one). Guardian renews only the end it gave the account (kept in `agent_accounts.expires_at`, written in the same transaction as the renewal): an end an admin set on Service accounts is theirs, never moved by a task turned on, and the agent's view says so (`expiryByAdmin`). Every task needs `realms:read`, `nodes:read`, `telemetry:read` and `inventory:read`; the hunt adds `flow-records:read` and `findings:write`, quantum-safety `inventory:write`.
- `POST /agent/tasks/:task/off`: takes away what only that task needed; with no task left on, the account is disabled, so every token it holds is refused. The task goes off before its account changes: should that change fail, the request is answered with an error and the agent keeps what the task needed until the request is sent again, which finishes it, or guardian's hourly check takes it back; disable the agent on Service accounts to stop it at once. Only its tasks set its scopes (an admin's change of them is the 409 above).
- `PUT /agent/tasks/:task` (`cadenceMinutes`, 5 minutes to 30 days): how often its owner expects a run. A task that is off is never overdue, nor one that has never checked in (`never`); one on is overdue once twice its cadence has passed since the earliest of when each covered realm was last checked in (its newest run's `at`, not where its span ended; a realm never named counting from when it was made), and `GET /agent/tasks` and `GET /agents` name the realm furthest behind (a realm never named first, then the one checked in longest ago) as the task's `behind` (null while the task is off or has never checked in).
- `PUT /agent/account/block` (`blockNodes`): "Let the agent block nodes itself", `node-control:write`, off by default.
- `PUT /agent/account/redirects` (`redirectUris`): where an AI client may send its owner back once a link is approved. Claude's and ChatGPT's callbacks are there from the start; each must be https, or http to `localhost` for a desktop client, with no fragment, user name or password.
- `POST /agent/account/rotate`: a new secret; the old one stops working.

Each is a change of that service account, recorded in its events as any change is (a schedule or return addresses as `updated`). One revoked on the Service accounts page is no longer the agent's: the next task turned on makes a new one from nothing, with only that task on and blocking off unless asked. Findings stay shared per realm; each agent's runs, schedule and overdue state are its own. `GET /agent/runs?task` pages a task's runs as every log does (`from`, `to`, `limit`, and the `next` a page gave as `cursor`; `{ items, next }`); a reader limited to some realms sees only runs over one of theirs, each naming only theirs. `GET /agent/runs/last?task` is where the next run starts, `{ task, from, behind, run }`: for a run of every realm the agent covers that the caller sees, `from` is the earliest of where each realm's latest checked-in span ended and, for a realm never named in one, one of the task's cadence back; `behind` is the realm furthest behind, as `GET /agent/tasks` names it, and `run` its last check-in, the newest run naming it, whose span may end before `from` (null if never named); with `&realm=<id>`, that realm's alone. It is `null` only with no agent, or no realm it covers that the caller sees.

## Linking an AI client with OAuth

Claude (claude.ai, Claude Desktop, Claude Code) and ChatGPT link a remote MCP server by OAuth: authorization code with PKCE, as their connector documentation describes (Claude's "Authentication for connectors", OpenAI's Apps SDK "Authentication", checked 2026-12-13). Guardian answers that flow for a person's agent, with the agent's own client id and secret, which its owner pastes into the client (Claude: the connector's Advanced settings; ChatGPT: a user-defined OAuth client). It offers no dynamic client registration and no client metadata documents: the agent's account is the only client.

1. **Discovery.** `/mcp` answers a request with no token `401` with `WWW-Authenticate: Bearer realm="guardian", resource_metadata="https://<GUARDIAN_HOST>/.well-known/oauth-protected-resource/mcp"`. That document (also at `/.well-known/oauth-protected-resource`, RFC 9728) names the resource, exactly `https://<GUARDIAN_HOST>/mcp`, and the one authorization server, `https://<GUARDIAN_HOST>`, whose metadata is at `/.well-known/oauth-authorization-server` (RFC 8414): `response_type=code`, `authorization_code` and `refresh_token` grants, PKCE `S256` only, `client_secret_basic` and `client_secret_post`, and `authorization_response_iss_parameter_supported: true`.
2. **Approval.** The client sends its owner to `/oauth/authorize`, the console's approval page, behind their own sign-in. A request longer than any client's (a parameter over the API's limit, or more than 2 KB in all) is refused on the page, signed in or not. Before anything is sent back, the client id must be a linked agent's and the return address one of its owner's (`PUT /agent/account/redirects`: Claude's and ChatGPT's callbacks from the start; a desktop client's `http://localhost` address matches on any port, RFC 8252). Only the agent's owner may approve. Approving sends back a one-use code, kept as a hash for a minute; refusing sends `access_denied`. Every answer carries `state` and `iss` (RFC 9207), which is what lets ChatGPT use its stable callback, `https://chatgpt.com/connector_platform_oauth_redirect`.
3. **Token.** `POST /oauth/token` (form-encoded) takes the client's id and secret by Basic or in the form, gets a new Keycloak token for the agent's account (`client_credentials`, asked of Keycloak each time, never the Basic cache), and redeems the code with it, as the agent, at the API: the same client, return address and resource, the PKCE verifier, once. The answer is that Keycloak token (`expires_in` its whole life: five minutes, as for every service account) and a refresh token. A code redeemed twice ends the link it made, even when the second arrives while the first is still being redeemed.
4. **Refresh.** `grant_type=refresh_token` gets a new Keycloak token the same way. The refresh token is not rotated and the answer carries none, so the client keeps the one it holds (RFC 6749 6): the client is confidential, and a refresh token is worth nothing without the agent's secret. Claude refreshes up to five minutes before a token expires, which for a five-minute token is before most calls; a rotated token would end the link whenever two of those refreshes crossed. An unknown, unlinked or 90-day idle refresh token is `invalid_grant`, and the client asks its owner to link again. `invalid_grant` is answered only when the API says so: a throttled request is `503 temporarily_unavailable`, a malformed one `invalid_request`.

The access token is the agent's own, so `/mcp` checks it like any bearer and the agent holds what its account holds, no more. It is not bound to `/mcp` as its audience, which the MCP authorization specification asks for: it is the token the same secret gets by Basic, `/mcp` passes it on to the API, and guardian's MCP server and API are one resource behind one Keycloak realm. `/mcp` refuses a bearer token that is not a guardian service account's.

The owner sees the clients linked to their agent (`GET /agent/account/links`: only links a refresh would still take) and ends one (`DELETE /agent/account/links/:id`). **Unlinking stops the client's refresh at once; an access token it already holds lasts until it expires, at most five minutes.** A client given the secret can still ask Keycloak directly, so to cut an agent off from every client at once, rotate its secret, or turn all its tasks off, which disables its account; either refuses every token it holds on its next call.

Each owner's answer is recorded in the service account's events as it is made, under the owner and from their own address: an approval as `linked` with `approved: true`, a refusal as `linked` with `approved: false` and outcome `failed`, an unlink as `unlinked`. The link a redemption makes is `linked` under the agent's own account, with the link's id, and a redemption refused is `linked`, `failed`, under the account that redeemed it, with the reason; neither is under the owner's name. A link guardian ends itself, a code redeemed twice or a link whose agent now holds another account, is `unlinked` under `guardian`. Refreshes are not recorded.

Caddy sends `/.well-known/oauth-protected-resource` (and below it), `/.well-known/oauth-authorization-server` and `/oauth/token` to the MCP server, which learns guardian's public address from `GUARDIAN_API_URL` and, like the API, refuses to start without it or with more than an origin. Both name the issuer as that origin with its host in lower case, as a client normalises it, so a host written with capitals is not refused as another resource.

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
