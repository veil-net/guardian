import type { APIRequestContext } from "@playwright/test"

import { call } from "./support/bff"
import { BASE } from "./support/env"
import { expect, test } from "./support/fixtures"

/**
 * End-to-end service account lifecycle against the live Keycloak 26.8.2 realm,
 * Guardian API, and MCP edge server:
 *   - Admin provisions a dynamic `guardian-sa-*` client via `guardian-service-accounts`
 *     (exercising the pre-defined `guardian-sa-tokens` scope + `basic` without `manage-realm`).
 *   - Exchanging `client_credentials` at Keycloak produces a minimal JWT carrying
 *     `sub`, `aud: guardian-api`, `guardian_roles: ["guardian-service-account"]`,
 *     and `guardian_principal_type: "service_account"`.
 *   - Both Bearer JWT and HTTP Basic work against `/mcp` and expose strictly the
 *     account's granted tools.
 *   - Secret rotation invalidates the previous secret, disabling rejects active
 *     tokens immediately, and revoking deletes the Keycloak client and records the
 *     full audit trail.
 *
 * No secret or token value ever reaches an assertion message or log line.
 */

test.describe.configure({ mode: "serial" })

interface CreatedResponse {
  serviceAccount: {
    id: string
    name: string
    clientId: string
    subject: string
    enabled: boolean
    revoked: boolean
  }
  clientSecret: string
  mcpUrl: string
  tokenUrl: string
}

interface JwtClaims {
  sub?: string
  aud?: string | string[]
  guardian_roles?: string[]
  guardian_principal_type?: string
  realm_access?: unknown
}

/** RFC 6749 §2.3.1 client_secret_basic for Keycloak's OAuth2 token endpoint. */
function keycloakBasicAuth(clientId: string, clientSecret: string): string {
  const encoded = Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")
  return `Basic ${encoded}`
}

/** RFC 7617 raw HTTP Basic for Guardian's `/mcp` edge endpoint. */
function mcpBasicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`
}

function decodeJwtPayload(token: string): JwtClaims {
  const segment = token.split(".")[1] ?? ""
  const padded = segment + "=".repeat((4 - (segment.length % 4)) % 4)
  return JSON.parse(Buffer.from(padded, "base64url").toString("utf8")) as JwtClaims
}

function parseSseOrJson<T>(text: string): { result: T } {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as { result: T }
  for (const line of trimmed.split("\n")) {
    if (line.startsWith("data:")) return JSON.parse(line.slice(5).trim()) as { result: T }
  }
  throw new Error("MCP response carried neither JSON nor an SSE data line")
}

async function exchangeToken(
  request: APIRequestContext,
  tokenUrl: string,
  clientId: string,
  clientSecret: string
): Promise<{ status: number; accessToken: string | null }> {
  const res = await request.post(tokenUrl, {
    headers: {
      Authorization: keycloakBasicAuth(clientId, clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    data: "grant_type=client_credentials",
    failOnStatusCode: false,
  })
  if (res.status() !== 200) return { status: res.status(), accessToken: null }
  const body = (await res.json()) as { access_token?: unknown }
  return {
    status: 200,
    accessToken: typeof body.access_token === "string" ? body.access_token : null,
  }
}

async function mcpToolsList(
  request: APIRequestContext,
  mcpUrl: string,
  authorization: string
): Promise<{ status: number; tools: string[] }> {
  const res = await request.post(mcpUrl, {
    headers: {
      Authorization: authorization,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    failOnStatusCode: false,
  })
  if (res.status() !== 200) return { status: res.status(), tools: [] }
  const parsed = parseSseOrJson<{ tools: Array<{ name: string }> }>(await res.text())
  return { status: 200, tools: parsed.result.tools.map((t) => t.name) }
}

test("creates a live service account in Keycloak, authenticates to MCP, rotates, disables, and revokes it", async ({
  as,
  request,
}) => {
  // An auditor makes none; a manager makes one only within the realms they operate and the
  // privileges they hold, so not one that reshapes realms.
  const auditor = await as("aud")
  const refused = await call(auditor, "POST", "/service-accounts", {
    name: "sys-mcp-denied",
    scopes: ["realms:read"],
    realmScope: "all",
    expiresInDays: 7,
  })
  expect(refused.status, "an auditor cannot create service accounts").toBe(403)
  const mgr = await as("mgr")
  const denied = await call(mgr, "POST", "/service-accounts", {
    name: "sys-mcp-denied",
    scopes: ["realms:write"],
    realmScope: "all",
    expiresInDays: 7,
  })
  expect(denied.status, "a manager cannot give a privilege they do not hold").toBe(403)
  expect(JSON.stringify(denied.body)).toMatch(/the privileges they hold/)

  const admin = await as("sysadmin")
  const createdRes = await call(admin, "POST", "/service-accounts", {
    name: "sys-mcp-probe",
    description: "System suite MCP service account verification",
    scopes: ["realms:read", "telemetry:read"],
    realmScope: "all",
    expiresInDays: 7,
  })
  expect(createdRes.status, "admin creates service account cleanly").toBe(201)

  const created = createdRes.body as CreatedResponse
  const { id, clientId, subject } = created.serviceAccount
  expect(clientId.startsWith("guardian-sa-")).toBe(true)
  expect(typeof created.clientSecret === "string" && created.clientSecret.length > 0).toBe(true)
  expect(created.mcpUrl).toBe(`${BASE}/mcp`)

  try {
    // 1. Exchange client_credentials at Keycloak and verify emitted claims.
    const firstToken = await exchangeToken(request, created.tokenUrl, clientId, created.clientSecret)
    expect(firstToken.status, "Keycloak issues client_credentials token").toBe(200)
    expect(Boolean(firstToken.accessToken)).toBe(true)

    const claims = decodeJwtPayload(firstToken.accessToken!)
    const aud = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : []
    expect(claims.sub).toBe(subject)
    expect(aud).toContain("guardian-api")
    expect(claims.guardian_roles).toEqual(["guardian-service-account"])
    expect(claims.guardian_principal_type).toBe("service_account")
    expect(claims.realm_access).toBeUndefined()

    // 2. Call /mcp with both Bearer JWT and HTTP Basic; verify tool surface matches scopes.
    const viaBearer = await mcpToolsList(request, created.mcpUrl, `Bearer ${firstToken.accessToken!}`)
    expect(viaBearer.status, "/mcp accepts Bearer JWT").toBe(200)
    expect(viaBearer.tools).toContain("list_realms")
    expect(viaBearer.tools).toContain("get_realm_flows")
    expect(viaBearer.tools).not.toContain("create_sub_realm")
    expect(viaBearer.tools).not.toContain("issue_pki_certificate")

    const viaBasic = await mcpToolsList(request, created.mcpUrl, mcpBasicAuth(clientId, created.clientSecret))
    expect(viaBasic.status, "/mcp accepts HTTP Basic").toBe(200)
    expect(viaBasic.tools).toContain("list_realms")

    // 3. Rotate secret: previous secret fails, rotated secret works.
    const rotateRes = await call(admin, "POST", `/service-accounts/${id}/rotate`)
    expect(rotateRes.status).toBe(200)
    const rotatedSecret = (rotateRes.body as { clientSecret: string }).clientSecret
    expect(typeof rotatedSecret === "string" && rotatedSecret.length > 0 && rotatedSecret !== created.clientSecret).toBe(true)

    const oldExchange = await exchangeToken(request, created.tokenUrl, clientId, created.clientSecret)
    expect(oldExchange.status, "old secret rejected after rotation").toBe(401)

    const newExchange = await exchangeToken(request, created.tokenUrl, clientId, rotatedSecret)
    expect(newExchange.status, "rotated secret accepted").toBe(200)
    expect(Boolean(newExchange.accessToken)).toBe(true)

    // 4. Disable: active JWT and new token exchanges are rejected immediately.
    const disableRes = await call(admin, "PATCH", `/service-accounts/${id}`, { enabled: false })
    expect(disableRes.status).toBe(200)

    const blockedMcp = await mcpToolsList(request, created.mcpUrl, `Bearer ${newExchange.accessToken!}`)
    expect(blockedMcp.status, "disabled service account JWT rejected by /mcp").toBe(401)

    const disabledExchange = await exchangeToken(request, created.tokenUrl, clientId, rotatedSecret)
    expect(disabledExchange.status, "disabled client rejected by Keycloak").toBeGreaterThanOrEqual(400)
  } finally {
    // 5. Revoke and verify clean audit trail even if an assertion above failed.
    const revokeRes = await call(admin, "DELETE", `/service-accounts/${id}`)
    expect(revokeRes.status).toBe(204)
  }

  const eventsRes = await call(admin, "GET", "/service-accounts/events?limit=20")
  expect(eventsRes.status).toBe(200)
  const actions = (eventsRes.body.items as Array<{ clientId: string; action: string; outcome: string }>)
    .filter((e) => e.clientId === clientId && e.outcome === "done")
    .map((e) => e.action)
  expect(actions).toEqual(expect.arrayContaining(["created", "secret-rotated", "disabled", "revoked"]))
})
