import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import type { ApiAgentAccountChange, ApiServiceAccount, ApiSignIn } from "@/lib/guardian/api-types"
import { SCOPED_MANAGER_SESSION } from "@/lib/guardian/fixtures"
import { FIXTURE_NOW } from "@/lib/guardian/format"
import { fixtureBackendFor } from "@/lib/server/fixture-backend"
import { fixturePage } from "@/lib/server/fixture-paging"

// The fixture backend itself, not a screen: one project runs it.
test.skip(({ isMobile }) => isMobile, "no screen")

/**
 * The fixtures answer each role as the API does, where round 2 of the audit
 * found them answering otherwise: what a manager may hand to a service account,
 * whose change an agent's is, a change's body, a person's report, the last node
 * keeping a user among a manager's people, whose sign-ins a manager reads, an
 * account's onboarding, a report's left-out line and a finding's evidence count.
 */
type Caller = { role?: string }
const ADMIN: Caller = { role: "admin" }
const MANAGER: Caller = { role: "manager" }
const SCOPED: Caller = { role: "scoped-manager" }
const USER: Caller = { role: "user" }

function backend() {
  const call = fixtureBackendFor(`spec-${randomUUID()}`)
  return (method: string, path: string, body?: unknown, caller: Caller = ADMIN, query = "") =>
    // A fixture answer is read as the API's JSON is, field by field.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    call(method, path, new URLSearchParams(query), body, caller) as { status: number; body: any }
}
type Api = ReturnType<typeof backend>

const listed = (api: Api, caller: Caller) => api("GET", "/service-accounts", undefined, caller).body as { availableScopes: string[]; serviceAccounts: ApiServiceAccount[] }
/** t.chen's agent, made by turning its hunt on. */
const scopedAgent = (api: Api) => (api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body as ApiAgentAccountChange).account!

test.describe("what a manager hands a service account (R2P-1, R2P-11)", () => {
  test("a manager is offered no privilege an admin alone delegates: authorities, certificates, endpoints, audit logs", () => {
    const api = backend()
    const offered = listed(api, SCOPED).availableScopes
    expect(offered).toContain("nodes:read")
    for (const scope of ["pki-authorities:read", "pki-certificates:read", "endpoints:read", "audit-logs:read"])
      expect(offered).not.toContain(scope)
    const made = api(
      "POST",
      "/service-accounts",
      { name: "lab-certs", scopes: ["pki-certificates:read"], realmScope: "specific", realmIds: ["lab"], expiresInDays: 30 },
      SCOPED
    )
    expect(made.status).toBe(403)
    expect(made.body.message).toBe("A manager gives a service account only the realms they operate and the privileges they hold; PKI, TLS endpoints and audit records are an admin’s to give.")
  })

  test("a manager's agent holds nothing their role does not delegate, whoever gives it", () => {
    const api = backend()
    const agent = scopedAgent(api)
    const given = api("PATCH", `/service-accounts/${agent.id}`, { scopes: [...agent.scopes, "pki-certificates:read"] })
    expect(given.status).toBe(409)
    expect(given.body.message).toContain("does not hold pki-certificates:read")
  })

  test("a manager sees no other person's AI agent, even one within their realms", () => {
    const api = backend()
    scopedAgent(api)
    expect(listed(api, ADMIN).serviceAccounts.map((s) => s.name)).toContain("agent-t.chen")
    expect(listed(api, MANAGER).serviceAccounts.map((s) => s.name)).not.toContain("agent-t.chen")
  })
})

test("a manager's change of their own agent on Service accounts is its owner's: the end they set is not an admin's (R2P-2)", () => {
  const api = backend()
  const agent = scopedAgent(api)
  expect(api("PATCH", `/service-accounts/${agent.id}`, { expiresInDays: 10 }, SCOPED).status).toBe(200)
  // An end its owner sets is theirs as guardian's is, so a task turned on renews it; one an admin set is never renewed.
  expect(api("GET", "/agent/account", undefined, SCOPED).body.expiryByAdmin).toBe(false)
  expect(api("PATCH", `/service-accounts/${agent.id}`, { expiresInDays: 20 }).status).toBe(200)
  expect(api("GET", "/agent/account", undefined, SCOPED).body.expiryByAdmin).toBe(true)
})

test("a service account's change is held to the API's body: each field as its DTO says, and no other (R2P-3)", () => {
  const api = backend()
  const id = (listed(api, ADMIN).serviceAccounts.find((s) => !s.revoked && s.name !== "agent-r.okafor"))!.id
  for (const [body, message] of [
    [{ scopes: [] }, "scopes should not be empty"],
    [{ scopes: "nodes:read" }, "scopes must be an array"],
    [{ scopes: ["nodes:read", "nodes:read"] }, "All scopes's elements must be unique"],
    [{ scopes: ["nodes:fly"] }, /^each value in scopes must be one of the following values: /],
    [{ description: "x".repeat(241) }, "description must be shorter than or equal to 240 characters"],
    [{ realmScope: "nowhere" }, "realmScope must be one of the following values: all, specific, own-created, owned-nodes"],
    [{ realmIds: ["lab", "lab"] }, "All realmIds's elements must be unique"],
    [{ enabled: "yes" }, "enabled must be a boolean value"],
    [{ colour: "red" }, "property colour should not exist"],
    [{ "": 1 }, "property  should not exist"],
    [{ description: null }, "description must be a string"],
    [{ scopes: null }, "scopes must be an array"],
    [{ realmScope: null }, "realmScope must be one of the following values: all, specific, own-created, owned-nodes"],
    [{ realmIds: null }, "realmIds must be an array"],
    [{ enabled: null }, "enabled must be a boolean value"],
    [{ expiresInDays: null }, "expiresInDays must be an integer number"],
    [{ expiresInDays: 0 }, "expiresInDays must not be less than 1"],
    [{ expiresInDays: 366 }, "expiresInDays must not be greater than 365"],
    [{}, "Specify at least one field to update."],
    [null, "Specify at least one field to update."],
    [undefined, "Specify at least one field to update."],
    [[], "Validation failed (object is expected)"],
    [42, "Validation failed (object is expected)"],
    [true, "Validation failed (object is expected)"],
    [false, "Validation failed (object is expected)"],
    ["", "Validation failed (object is expected)"],
    ["abc", "Validation failed (object is expected)"],
    [[1], "property 0 should not exist"],
  ] as const) {
    const refused = api("PATCH", `/service-accounts/${id}`, body)
    expect(refused.status, JSON.stringify(body)).toBe(400)
    if (typeof message === "string") expect(refused.body.message, JSON.stringify(body)).toBe(message)
    else expect(refused.body.message, JSON.stringify(body)).toMatch(message)
  }

  // Error precedence: service-accounts checks assertSomeChange (400) before requireRow (404);
  // agent/account checks liveAccount (404) before assertSomeChange (400), after DTO validation (400).
  const missingSa = api("PATCH", "/service-accounts/00000000-0000-4000-8000-000000000000", {})
  expect(missingSa.status).toBe(400)
  expect(missingSa.body.message).toBe("Specify at least one field to update.")
  const unlinkedEmpty = api("PATCH", "/agent/account", {}, USER)
  expect(unlinkedEmpty.status).toBe(404)
  expect(unlinkedEmpty.body.message).toBe("You have no agent linked yet: turn on a task first.")
  const unlinkedBadDto = api("PATCH", "/agent/account", { description: null }, USER)
  expect(unlinkedBadDto.status).toBe(400)
  expect(unlinkedBadDto.body.message).toBe("description must be a string")

  const officeFinding = (api("GET", "/findings", undefined, ADMIN, "limit=200").body.items as { id: string; realmId: string }[]).find(
    (f) => f.realmId === "office"
  )!.id
  for (const [path, body, expected] of [
    ["/realms/office/flow-records/search", { colour: "red" }, "property colour should not exist"],
    ["/realms/office/flow-records/search", { "": 1 }, "property  should not exist"],
    ["/realms/office/flow-records/search", { bucket: "1h" }, "property bucket should not exist"],
    ["/realms/office/flow-records/summarize", { colour: "red" }, "property colour should not exist"],
    ["/realms/office/flow-records/summarize", { "": 1 }, "property  should not exist"],
    ["/realms/office/flow-records/summarize", { cursor: "x" }, "property cursor should not exist"],
    ["/realms/office/flow-records/compare", { colour: "red" }, "property colour should not exist"],
    ["/realms/office/flow-records/compare", { "": 1 }, "property  should not exist"],
    ["/realms/office/flow-records/compare", { cursor: "x" }, "property cursor should not exist"],
    // Array body validation order matches NestJS ValidationPipe (field validation before isCtorNotEqual).
    ["/realms/office/flow-records/search", [], "sort must be one of the following values: end, bytes"],
    ["/realms/office/flow-records/summarize", [], "groupBy must be an array"],
    ["/realms/office/flow-records/compare", [], "groupBy must be an array"],
    ["/realms/office/findings", [], "title must be a string"],
    [`/realms/office/findings/${officeFinding}/status`, [], "status must be one of the following values: open, acknowledged, not-a-threat, resolved"],
    [`/realms/office/findings/${officeFinding}/updates`, [], "Validation failed (object is expected)"],
    // minBytes (@AbsentOrSet()) and whitelisted flow-record DTO filter validation parity.
    ["/realms/office/flow-records/search", { minBytes: null }, "minBytes must be an integer number"],
    ["/realms/office/flow-records/search", { minBytes: -1 }, "minBytes must not be less than 0"],
    ["/realms/office/flow-records/search", { minBytes: 1.5 }, "minBytes must be an integer number"],
    ["/realms/office/flow-records/search", { minBytes: "10" }, "minBytes must be an integer number"],
    ["/realms/office/flow-records/search", { minBytes: 1e300 }, "minBytes must not be greater than 9007199254740991"],
    ["/realms/office/flow-records/search", { source: "bogus" }, "source must be one of the following values: interfaces, overlay"],
    ["/realms/office/flow-records/search", { role: "bogus" }, "role must be one of the following values: client, server, forwarded, unknown"],
    ["/realms/office/flow-records/search", { clientAddress: "fe80::1%eth0" }, "clientAddress must be an IP address or a network in CIDR notation, such as 10.0.0.0/8"],
    ["/realms/office/flow-records/search", { clientAddress: ":::" }, "clientAddress must be an IP address or a network in CIDR notation, such as 10.0.0.0/8"],
    ["/realms/office/flow-records/search", { clientAddress: "1::2::3" }, "clientAddress must be an IP address or a network in CIDR notation, such as 10.0.0.0/8"],
    ["/realms/office/flow-records/search", { clientAddress: "12345::" }, "clientAddress must be an IP address or a network in CIDR notation, such as 10.0.0.0/8"],
    ["/realms/office/flow-records/search", { clientAddress: "01.02.03.04" }, "clientAddress must be an IP address or a network in CIDR notation, such as 10.0.0.0/8"],
    ["/realms/office/flow-records/search", { serverAddress: ":::" }, "serverAddress must be an IP address or a network in CIDR notation, such as 10.0.0.0/8"],
    ["/realms/office/flow-records/search", { serverName: "x".repeat(256) }, "serverName must be shorter than or equal to 255 characters"],
    ["/realms/office/flow-records/search", { ports: ["bad"] }, "each value in ports must be an integer number"],
    ["/realms/office/flow-records/search", { ports: [70000] }, "each value in ports must not be greater than 65535"],
    ["/realms/office/flow-records/search", { ports: Array(51).fill(80) }, "ports must contain no more than 50 elements"],
    ["/realms/office/flow-records/search", { limit: 99999 }, "limit must not be greater than 500"],
    ["/realms/office/flow-records/search", { limit: 0 }, "limit must not be less than 1"],
    ["/realms/office/flow-records/search", { limit: null }, "limit must be an integer number"],
    ["/realms/office/flow-records/search", { cursor: "x".repeat(513) }, "cursor must be shorter than or equal to 512 characters"],
    ["/realms/office/flow-records/search", { outcome: [] }, "outcome must contain at least 1 elements"],
    ["/realms/office/flow-records/search", { outcome: ["answered", "answered"] }, "All outcome's elements must be unique"],
    ["/realms/office/flow-records/search", { outcome: ["answered", "refused", "unanswered", "unknown", "extra"] }, "outcome must contain no more than 4 elements"],
    ["/realms/office/flow-records/search", { fields: [] }, "fields must contain at least 1 elements"],
    ["/realms/office/flow-records/search", { fields: ["id", "id"] }, "All fields's elements must be unique"],
    ["/realms/office/flow-records/search", { fields: Array(75).fill("id") }, "fields must contain no more than 74 elements"],
    ["/realms/office/flow-records/summarize", { groupBy: [] }, "groupBy must contain at least 1 elements"],
    ["/realms/office/flow-records/summarize", { groupBy: ["process", "user", "protocol", "port"] }, "groupBy must contain no more than 3 elements"],
    [
      "/realms/office/flow-records/compare",
      { baselineFrom: "2026-12-06T00:00:00Z", baselineTo: "2026-12-13T00:00:00Z", groupBy: [] },
      "groupBy must contain at least 1 elements",
    ],
    [
      "/realms/office/flow-records/compare",
      { baselineFrom: "2026-12-06T00:00:00Z", baselineTo: "2026-12-13T00:00:00Z", groupBy: ["process", "user", "protocol", "port"] },
      "groupBy must contain no more than 3 elements",
    ],
    [
      "/realms/office/flow-records/summarize",
      { groupBy: ["process"], sort: "bogus" },
      "sort must be one of the following values: bytes, flows, records, first, last, probes, refusals",
    ],
    [
      "/realms/office/flow-records/summarize",
      { groupBy: ["process"], sort: "probes" },
      "A summary of flows sorts by no probes (its sorts: bytes, flows, records, first, last).",
    ],
    [
      "/realms/office/flow-records/compare",
      { baselineFrom: "2026-12-06T00:00:00Z", baselineTo: "2026-12-13T00:00:00Z", groupBy: ["process"], sort: "bogus" },
      "sort must be one of the following values: bytes, flows, records, first, last",
    ],
  ] as const) {
    const refused = api("POST", path, body, ADMIN)
    expect(refused.status, `${path} ${JSON.stringify(body)}`).toBe(400)
    expect(refused.body.message, `${path} ${JSON.stringify(body)}`).toBe(expected)
  }

  // POST /service-accounts DTO validation parity (runs before scoped-manager 403).
  const validSa = { name: "sa-ok", scopes: ["realms:read"], realmScope: "all", expiresInDays: 30 }
  // Fixture realms use slug IDs ("lab", "office") rather than API UUIDv4s, so string type replaces @IsUUID('4').
  for (const [body, expected, role] of [
    [{ ...validSa, description: null }, "description must be a string", ADMIN],
    [{ ...validSa, realmIds: null }, "realmIds must be an array", ADMIN],
    [{ ...validSa, realmIds: [123] }, "each value in realmIds must be a string", ADMIN],
    [{ ...validSa, scopes: null }, "scopes must be an array", ADMIN],
    [null, 'name must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit', ADMIN],
    [{ ...validSa, extra: 1 }, "property extra should not exist", ADMIN],
    [{ ...validSa, name: "sa-scoped", realmScope: "specific", realmIds: null }, "realmIds must be an array", SCOPED],
    [{ ...validSa, realmScope: "specific", realmIds: [] }, 'realmIds must name at least one sub-realm when realmScope is "specific".', ADMIN],
    [{ ...validSa, realmScope: "specific", realmIds: [] }, 'realmIds must name at least one sub-realm when realmScope is "specific".', SCOPED],
    [{ ...validSa, realmScope: "all", realmIds: ["lab"] }, 'realmIds may only be provided when realmScope is "specific".', ADMIN],
    [{ ...validSa, realmScope: "all", realmIds: ["lab"] }, 'realmIds may only be provided when realmScope is "specific".', SCOPED],
    [
      { ...validSa, scopes: ["compliance:read"], realmScope: "specific", realmIds: ["lab"] },
      'compliance:read and compliance:write require realmScope "all".',
      ADMIN,
    ],
  ] as const) {
    const refused = api("POST", "/service-accounts", body, role)
    expect(refused.status, JSON.stringify(body)).toBe(400)
    expect(refused.body.message, JSON.stringify(body)).toBe(expected)
  }
  // Padded 240-char description trims before length check, matching @trim() + @Length(0, 240).
  const paddedSa = api("POST", "/service-accounts", { ...validSa, name: "sa-pad", description: "  " + "a".repeat(240) + "  " }, ADMIN)
  expect(paddedSa.status).toBe(201)
  expect((paddedSa.body.serviceAccount as { description: string }).description.length).toBe(240)

  // Resending realmScope: "specific" without realmIds preserves existing realmIds (PATCH /service-accounts/:id and /agent/account).
  const saAgent = scopedAgent(api)
  const keepSa = api("PATCH", `/service-accounts/${saAgent.id}`, { realmScope: "specific" }, SCOPED)
  expect(keepSa.status).toBe(200)
  expect(keepSa.body.realmIds).toEqual(["lab"])
  expect(listed(api, SCOPED).serviceAccounts.some((s) => s.id === saAgent.id)).toBe(true)
  const keepOwn = api("PATCH", "/agent/account", { realmScope: "specific" }, SCOPED)
  expect(keepOwn.status).toBe(200)
  expect((keepOwn.body.account as { realmIds: string[] }).realmIds).toEqual(["lab"])
  // Active PATCH validateRealmScope (400) and agent owner role/realm bounds (409 / 400).
  const paddedSaId = (paddedSa.body.serviceAccount as { id: string }).id
  const badPatchScope = api("PATCH", `/service-accounts/${saAgent.id}`, { realmScope: "all", realmIds: ["lab"] }, ADMIN)
  expect(badPatchScope.status).toBe(400)
  expect(badPatchScope.body.message).toBe('realmIds may only be provided when realmScope is "specific".')
  expect(api("PATCH", "/agent/account", { realmScope: "specific", realmIds: [] }, SCOPED).status).toBe(400)
  const scopedBeyond = api("PATCH", "/agent/account", { realmScope: "specific", realmIds: ["office"] }, SCOPED)
  expect(scopedBeyond.status).toBe(409)
  expect(scopedBeyond.body.message).toBe(
    `${saAgent.name} is t.chen's AI agent, which never holds more than its owner: it may see only the realms t.chen operates, and not office.`
  )
  const adminWidens = api("PATCH", `/service-accounts/${saAgent.id}`, { realmScope: "specific", realmIds: ["lab", "office"] }, ADMIN)
  expect(adminWidens.status).toBe(409)
  expect(adminWidens.body.message).toBe(
    `${saAgent.name} is t.chen's AI agent, which never holds more than its owner: it may see only the realms t.chen operates, and not office.`
  )
  const nonAgentOwned = api("PATCH", `/service-accounts/${paddedSaId}`, { realmScope: "owned-nodes" }, ADMIN)
  expect(nonAgentOwned.status).toBe(400)
  expect(nonAgentOwned.body.message).toBe("Only a person’s AI agent is bounded to its owner’s nodes.")
  for (const caller of [SCOPED, ADMIN]) {
    const nonUserOwned = api(
      "PATCH",
      caller === SCOPED ? "/agent/account" : `/service-accounts/${saAgent.id}`,
      { realmScope: "owned-nodes" },
      caller
    )
    expect(nonUserOwned.status, JSON.stringify(caller)).toBe(409)
    expect(nonUserOwned.body.message, JSON.stringify(caller)).toBe(
      `${saAgent.name} is t.chen's AI agent, which never holds more than its owner: only a user's agent is bounded to their own nodes, and t.chen is not a user alone.`
    )
  }
  // Combined forbidden scope + forbidden realm: scope check runs before realm check and mutates nothing.
  const combined = api("PATCH", "/agent/account", { scopes: ["nodes:read", "audit-logs:read"], realmScope: "all" }, SCOPED)
  expect(combined.status).toBe(409)
  expect(combined.body.message).toBe(
    `${saAgent.name} is t.chen's AI agent, which never holds more than its owner: t.chen does not hold audit-logs:read.`
  )
  expect(api("GET", "/agent/account", undefined, SCOPED).body.account.realmScope).toBe("specific")
  expect(api("GET", "/agent/account", undefined, SCOPED).body.account.scopes).not.toContain("audit-logs:read")
  expect(api("GET", "/agent/account", undefined, SCOPED).body.withheld).toEqual([])
  // User's agent cannot leave owned-nodes.
  const userAgent = (api("POST", "/agent/tasks/hunt/on", {}, USER).body as ApiAgentAccountChange).account!
  const userAll = api("PATCH", "/agent/account", { realmScope: "all" }, USER)
  expect(userAll.status).toBe(409)
  expect(userAll.body.message).toBe(
    `${userAgent.name} is r.okafor's AI agent, which never holds more than its owner: it may see only r.okafor's own nodes.`
  )
  // Disabled agent whose owner lost realm access: metadata update succeeds (200), re-enable fails (409).
  {
    const lost = backend()
    const lostAgent = scopedAgent(lost)
    expect(lost("PATCH", `/service-accounts/${lostAgent.id}`, { enabled: false }, ADMIN).status).toBe(200)
    expect(lost("PATCH", "/realms/lab/members/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0008", { access: "viewer" }, ADMIN).status).toBe(200)
    const meta = lost("PATCH", `/service-accounts/${lostAgent.id}`, { description: "paused" }, ADMIN)
    expect(meta.status).toBe(200)
    expect(meta.body.description).toBe("paused")
    const reenable = lost("PATCH", `/service-accounts/${lostAgent.id}`, { enabled: true }, ADMIN)
    expect(reenable.status).toBe(409)
    expect(reenable.body.message).toBe(
      `${lostAgent.name} is t.chen's AI agent, which never holds more than its owner: it may see only the realms t.chen operates, and not lab.`
    )
  }
  // Revoked-account 409 runs before validateRealmScope (400) and bounded (403); within (404) runs before revoked (409).
  expect(api("DELETE", `/service-accounts/${saAgent.id}`, undefined, ADMIN).status).toBe(204)
  for (const [body, role] of [
    [{ realmScope: "specific", realmIds: [] }, ADMIN],
    [{ realmScope: "all", realmIds: ["lab"] }, ADMIN],
    [{ realmScope: "all" }, SCOPED],
  ] as const) {
    const rev = api("PATCH", `/service-accounts/${saAgent.id}`, body, role)
    expect(rev.status, JSON.stringify({ body, role })).toBe(409)
    expect(rev.body.message, JSON.stringify({ body, role })).toBe("This service account has been revoked and cannot be modified.")
  }
  expect(api("DELETE", `/service-accounts/${paddedSaId}`, undefined, ADMIN).status).toBe(204)
  const outOfScopeRevoked = api("PATCH", `/service-accounts/${paddedSaId}`, { enabled: false }, SCOPED)
  expect(outOfScopeRevoked.status).toBe(404)
  expect(outOfScopeRevoked.body.message).toBe("Service account not found")

  // @IsOptional() null array and sort fields return 200 (treated as absent).
  for (const [path, body] of [
    ["/realms/office/flow-records/search", { process: null }],
    ["/realms/office/flow-records/search", { nodes: null }],
    ["/realms/office/flow-records/search", { outcome: null }],
    ["/realms/office/flow-records/search", { fields: null }],
    ["/realms/office/flow-records/search", { kind: "refusals", stage: null }],
    ["/realms/office/flow-records/search", { stage: null }],
    ["/realms/office/flow-records/summarize", { groupBy: ["process"], sort: null }],
  ] as const) {
    expect(api("POST", path, body, ADMIN).status, `${path} ${JSON.stringify(body)}`).toBe(200)
  }

  // Positive controls for minBytes and flow filter matching.
  type FlowRow = {
    bytesToServer?: number
    bytesToClient?: number
    serverPort?: number
    clientAddress?: string
    serverIp?: string
    server?: string
    serverName?: string
    source?: string
    role?: string
    joined?: boolean
  }
  const allFlows = api("POST", "/realms/office/flow-records/search", { limit: 500 }, ADMIN).body.records as FlowRow[]
  const bigFlows = api("POST", "/realms/office/flow-records/search", { limit: 500, minBytes: 1_000_000 }, ADMIN).body.records as FlowRow[]
  expect(bigFlows.length).toBeGreaterThan(0)
  expect(bigFlows.length).toBeLessThan(allFlows.length)
  for (const r of bigFlows) {
    expect(Number(r.bytesToServer ?? 0) + Number(r.bytesToClient ?? 0)).toBeGreaterThanOrEqual(1_000_000)
  }
  const sample = allFlows.find((r) => r.serverPort && r.clientAddress && r.serverIp && (r.serverName || r.server))!
  const byPort = api("POST", "/realms/office/flow-records/search", { limit: 500, ports: [sample.serverPort!] }, ADMIN).body.records as FlowRow[]
  expect(byPort.length).toBeGreaterThan(0)
  expect(byPort.every((r) => Number(r.serverPort) === sample.serverPort)).toBe(true)
  const byClient = api("POST", "/realms/office/flow-records/search", { limit: 500, clientAddress: sample.clientAddress! }, ADMIN).body.records as FlowRow[]
  expect(byClient.length).toBeGreaterThan(0)
  expect(byClient.every((r) => r.clientAddress === sample.clientAddress)).toBe(true)
  const byServerIp = api("POST", "/realms/office/flow-records/search", { limit: 500, serverAddress: sample.serverIp! }, ADMIN).body.records as FlowRow[]
  expect(byServerIp.length).toBeGreaterThan(0)
  expect(byServerIp.every((r) => r.serverIp === sample.serverIp)).toBe(true)
  const byNameNone = api("POST", "/realms/office/flow-records/search", { limit: 500, serverName: "nonexistent.invalid" }, ADMIN).body.records as FlowRow[]
  expect(byNameNone.length).toBe(0)
  // Seeded flow records hold IPv4 strings in `server` (and omit `serverName`), so this exercises exact + suffix wildcard matching on `r.server`.
  const hostSample = allFlows.find((r) => typeof r.server === "string" && r.server.includes("."))!
  const byNameExact = api("POST", "/realms/office/flow-records/search", { limit: 500, serverName: hostSample.server! }, ADMIN).body.records as FlowRow[]
  expect(byNameExact.length).toBeGreaterThan(0)
  expect(byNameExact.length).toBeLessThan(allFlows.length)
  expect(byNameExact.every((r) => r.server?.toLowerCase() === hostSample.server!.toLowerCase() || r.serverName?.toLowerCase() === hostSample.server!.toLowerCase())).toBe(true)
  const wildcard = `*.${hostSample.server!.split(".").slice(1).join(".")}`
  const byNameWild = api("POST", "/realms/office/flow-records/search", { limit: 500, serverName: wildcard }, ADMIN).body.records as FlowRow[]
  expect(byNameWild.length).toBeGreaterThanOrEqual(byNameExact.length)
  expect(byNameWild.length).toBeLessThan(allFlows.length)
  // Positive and negative controls for source, role, and joined.
  expect((api("POST", "/realms/office/flow-records/search", { limit: 500, source: "interfaces" }, ADMIN).body.records as FlowRow[]).length).toBe(allFlows.length)
  expect((api("POST", "/realms/office/flow-records/search", { limit: 500, source: "overlay" }, ADMIN).body.records as FlowRow[]).length).toBe(0)
  expect((api("POST", "/realms/office/flow-records/search", { limit: 500, role: "server" }, ADMIN).body.records as FlowRow[]).length).toBe(0)
  expect((api("POST", "/realms/office/flow-records/search", { limit: 500, joined: true }, ADMIN).body.records as FlowRow[]).length).toBe(0)
  expect((api("POST", "/realms/office/flow-records/search", { limit: 500, role: "client" }, ADMIN).body.records as FlowRow[]).length).toBe(allFlows.length)
  expect((api("POST", "/realms/office/flow-records/search", { limit: 500, joined: false }, ADMIN).body.records as FlowRow[]).length).toBe(allFlows.length)
})

test("a user's report or update of a finding passes the role gate, then is a manager's action (R2P-4)", () => {
  const api = backend()
  const report = { title: "Port scan", summary: "A scan of the office range.", severity: "high", category: "scanning", confidence: "high" }
  expect(api("POST", "/realms/office/findings", {}, USER).body.message).toBe("title must be a string")
  const refused = api("POST", "/realms/office/findings", report, USER)
  expect(refused.status).toBe(403)
  expect(refused.body.message).toBe("Manager access is required for this action.")
})

test.describe("the last node keeping a user among a manager's people (R2P-5)", () => {
  /** a.kim made with bench-1, and b.lee with bench-2, by lab's manager. */
  function twoUsers() {
    const api = backend()
    const a = api("POST", "/realms/lab/nodes/n-bench-1/owner-account", { username: "a.kim", firstName: "Ari", lastName: "Kim" }, SCOPED)
    expect(a.status).toBe(201)
    const b = api("POST", "/realms/lab/nodes/n-bench-2/owner-account", { username: "b.lee", firstName: "Bo", lastName: "Lee" }, SCOPED)
    expect(b.status).toBe(201)
    return { api, a: a.body.account.id as string, b: b.body.account.id as string }
  }
  const handAway = "This is the last node keeping its owner among your people: revoke it instead, then delete their account."

  test("is not handed to a new user, nor to another of theirs", () => {
    const { api, b } = twoUsers()
    const again = api("POST", "/realms/lab/nodes/n-bench-1/owner-account", { username: "c.ng", firstName: "Cy", lastName: "Ng" }, SCOPED)
    expect(again.status).toBe(409)
    expect(again.body.message).toBe(handAway)
    // The account made first is taken back: no c.ng is left behind.
    expect((api("GET", "/accounts").body.accounts as { username: string }[]).some((x) => x.username === "c.ng")).toBe(false)
    const moved = api("PATCH", "/realms/lab/nodes/n-bench-1", { owner: b }, SCOPED)
    expect(moved.status).toBe(409)
    expect(moved.body.message).toBe(handAway)
    // An admin answers for everyone: the rule is a manager's.
    expect(api("PATCH", "/realms/lab/nodes/n-bench-1", { owner: b }).status).toBe(200)
  })

  test("a revoked node keeps its user among the manager's people only while they run none elsewhere (R3 E-5)", () => {
    const { api, a, b } = twoUsers()
    const people = () => (api("GET", "/accounts", undefined, SCOPED).body.accounts as { id: string }[]).map((x) => x.id)
    // b.lee also runs a node in office, which lab's manager does not operate.
    const office = (api("GET", "/realms/office/nodes").body as { id: string; status: string }[]).find((n) => n.status === "active")!
    expect(api("PATCH", `/realms/office/nodes/${office.id}`, { owner: b }).status).toBe(200)
    expect(api("DELETE", "/realms/lab/nodes/n-bench-1", undefined, SCOPED).status).toBe(200)
    expect(api("DELETE", "/realms/lab/nodes/n-bench-2", undefined, SCOPED).status).toBe(200)
    expect(people()).toContain(a)
    expect(people()).not.toContain(b)
  })

  test("is not deleted once revoked, while it still keeps them among the manager's people", () => {
    const { api } = twoUsers()
    expect(api("DELETE", "/realms/lab/nodes/n-bench-1", undefined, SCOPED).status).toBe(200)
    const removed = api("DELETE", "/realms/lab/nodes/n-bench-1/permanent", undefined, SCOPED)
    expect(removed.status).toBe(409)
    expect(removed.body.message).toBe("This is the last node keeping its owner among your people: delete their account first.")
  })
})

test("a manager reads the sign-ins of the users of their realms and their own, no one else's (R2P-6)", () => {
  const api = backend()
  const names = (caller: Caller) =>
    new Set((api("GET", "/audit/sign-ins", undefined, caller, "limit=500").body.items as ApiSignIn[]).map((s) => s.username))
  expect(names(ADMIN)).toContain("s.ibarra")
  // A manager of every realm: their own, and the users who own a node; never an auditor's or another manager's.
  const theirs = names(MANAGER)
  expect(theirs).toContain("r.okafor")
  for (const other of ["s.ibarra", "m.hale", "admin"]) expect(theirs).not.toContain(other)
  // lab's manager answers for no user yet.
  expect([...names(SCOPED)].filter((n) => n !== "t.chen")).toEqual([])
})

test("an account whose agent was made, and since revoked, has connected an AI: the step is not asked (R2P-9)", () => {
  const api = backend()
  const agent = scopedAgent(api)
  expect(api("DELETE", `/service-accounts/${agent.id}`).status).toBe(204)
  expect(api("GET", "/auth/me", undefined, SCOPED).body.onboarding).toBe("connected")
})

test("a manager's report says it lists only the TLS endpoints and certificates they made (R2P-8)", () => {
  const api = backend()
  const leftOut = (caller: Caller) =>
    (api("GET", "/inventory/report", undefined, caller).body.scope.exclusions as { what: string; why: string }[]).filter(
      (e) => e.what === "TLS endpoints and certificates other people made"
    )
  expect(leftOut(ADMIN)).toEqual([])
  expect(leftOut(MANAGER)).toEqual([
    { what: "TLS endpoints and certificates other people made", why: "Not yours: this report lists only the TLS endpoints and certificates you made." },
  ])
})

test("a user's count of a finding's evidence is of what their own nodes recorded, in the list as in the finding (R2P-8)", () => {
  const api = backend()
  const items = api("GET", "/findings", undefined, USER, "limit=200").body.items as { id: string; realmId: string; evidenceCount: number }[]
  expect(items.length).toBeGreaterThan(0)
  for (const f of items) {
    const one = api("GET", `/realms/${f.realmId}/findings/${f.id}`, undefined, USER).body as { evidence?: unknown[]; evidenceCount: number }
    expect(f.evidenceCount, f.id).toBe(one.evidence?.length ?? 0)
    expect(one.evidenceCount, f.id).toBe(f.evidenceCount)
  }
})

test("a manager watching an endpoint someone else watches is told so, and reads nothing its probe said (R2P-7)", () => {
  const api = backend()
  const watched = api("POST", "/pki/endpoints", { host: "intranet.office.example.gov", port: 443 }, SCOPED)
  expect(watched.status).toBe(409)
  expect(watched.body.message).toBe("intranet.office.example.gov:443 is already watched by someone else; an admin sees what it serves.")
  expect(api("POST", "/pki/endpoints", { host: "intranet.office.example.gov", port: 443 }).body.message).toBe("intranet.office.example.gov:443 is already watched.")
  // r.okafor watches every seeded endpoint: what their probes said is theirs, and no one else's.
  const said = (caller: Caller) =>
    (api("GET", "/pki/events", undefined, caller, "limit=500").body.items as { action: string }[]).filter((e) =>
      ["served", "probe-held", "probe-failed"].includes(e.action)
    ).length
  expect(said(MANAGER)).toBeGreaterThan(0)
  expect(said(SCOPED)).toBe(0)
})

test("whoever reads everyone's certificates may still change only what the API lets them (R4 D-1)", () => {
  const api = backend()
  const may = (caller: Caller, cn: string) =>
    (api("GET", "/pki/certificates", undefined, caller).body as { commonName: string; mayChange: boolean }[]).find((c) => c.commonName === cn)!
      .mayChange
  // m.hale issued bench-1 from Lab, which they made: an admin changes it; an auditor, who reads every one, does not,
  // as the API judges the writer.
  expect(may(ADMIN, "bench-1.lab.example.gov")).toBe(true)
  expect(may({ role: "auditor" }, "bench-1.lab.example.gov")).toBe(false)
})

test("extending a honeypot redirect policy requires node-control:write (admin only)", () => {
  const api = backend()
  const notAfter = new Date(FIXTURE_NOW + 3_600_000).toISOString()
  const def1 = api("POST", "/realms/lab/nodes", { name: "bench-def-1", defense: true }, ADMIN)
  const def2 = api("POST", "/realms/lab/nodes", { name: "bench-def-2", defense: true }, ADMIN)
  expect(def1.status).toBe(200)
  expect(def2.status).toBe(200)
  const def1Id = (def1.body.node as { id: string }).id
  const def2Id = (def2.body.node as { id: string }).id
  const refusedNonDefence = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "redirect",
      name: "Bench non-defence redirect",
      targetNodeId: "n-bench-1",
      notAfter,
      spec: { honeypotNodeId: def2Id, proto: 6 },
    },
    ADMIN
  )
  expect(refusedNonDefence.status).toBe(400)
  const refusedNonDefenceHoneypot = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "redirect",
      name: "Bench non-defence honeypot",
      targetNodeId: def1Id,
      notAfter,
      spec: { honeypotNodeId: "n-bench-1", proto: 6 },
    },
    ADMIN
  )
  expect(refusedNonDefenceHoneypot.status).toBe(400)
  const refusedNonDefenceCanary = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "canary",
      name: "Bench non-defence canary",
      targetNodeId: "n-bench-1",
      notAfter,
      spec: { rules: [] },
    },
    ADMIN
  )
  expect(refusedNonDefenceCanary.status).toBe(400)
  const refusedMissingHoneypot = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "redirect",
      name: "Bench missing honeypot",
      targetNodeId: def1Id,
      notAfter,
      spec: { honeypotNodeId: "n-missing", proto: 6 },
    },
    ADMIN
  )
  expect(refusedMissingHoneypot.status).toBe(404)
  expect(refusedMissingHoneypot.body.message).toBe("Active honeypot node not found in realm.")
  const refusedMissingTarget = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "redirect",
      name: "Bench missing target",
      targetNodeId: "n-missing",
      notAfter,
      spec: { honeypotNodeId: def2Id, proto: 6 },
    },
    ADMIN
  )
  expect(refusedMissingTarget.status).toBe(404)
  expect(refusedMissingTarget.body.message).toBe("Active target node not found in realm.")
  const refusedNoTarget = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "redirect",
      name: "Bench no target",
      targetNodeId: undefined,
      notAfter,
      spec: { honeypotNodeId: def2Id, proto: 6 },
    },
    ADMIN
  )
  expect(refusedNoTarget.status).toBe(400)
  expect(refusedNoTarget.body.message).toBe("Active defense policy redirect requires targetNodeId.")
  const created = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "redirect",
      name: "Bench redirect",
      targetNodeId: def1Id,
      notAfter,
      spec: { honeypotNodeId: def2Id, proto: 6 },
    },
    ADMIN
  )
  expect(created.status).toBe(200)
  const id = created.body.id as string
  const updateBogusStatus = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "bogus", spec: { honeypotNodeId: "n-missing", proto: 6 } },
    ADMIN
  )
  expect(updateBogusStatus.status).toBe(400)
  expect(api("GET", `/realms/lab/policies/${id}`, undefined, ADMIN).body.spec.honeypotNodeId).toBe(def2Id)
  const managerBogusStatus = api("PUT", `/realms/lab/policies/${id}`, { status: "bogus" }, MANAGER)
  expect(managerBogusStatus.status).toBe(400)
  expect(managerBogusStatus.body.message).toBe("status must be one of the following values: active, paused")
  const missingPolicyBogusStatus = api(
    "PUT",
    "/realms/lab/policies/00000000-0000-4000-8000-000000000099",
    { status: "bogus" },
    ADMIN
  )
  expect(missingPolicyBogusStatus.status).toBe(400)
  for (const invalidDto of [{ notAfter: "not-a-date" }, { name: "   " }, { spec: "bad" }]) {
    const missingPolicyInvalidDto = api(
      "PUT",
      "/realms/lab/policies/00000000-0000-4000-8000-000000000099",
      invalidDto,
      ADMIN
    )
    expect(missingPolicyInvalidDto.status).toBe(400)
    const managerInvalidDto = api("PUT", `/realms/lab/policies/${id}`, invalidDto, MANAGER)
    expect(managerInvalidDto.status).toBe(400)
  }
  const invalidNotAfterBeforeTargets = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "active", notAfter: "not-a-date", spec: { honeypotNodeId: "00000000-0000-4000-8000-000000000099", proto: 99 } },
    ADMIN
  )
  expect(invalidNotAfterBeforeTargets.status).toBe(400)
  expect(String(invalidNotAfterBeforeTargets.body.message)).toContain("notAfter")
  expect(String(invalidNotAfterBeforeTargets.body.message)).toContain("RFC 3339")
  const pastNotAfterBeforeTargets = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    {
      status: "active",
      notAfter: new Date(FIXTURE_NOW - 60_000).toISOString(),
      spec: { honeypotNodeId: "00000000-0000-4000-8000-000000000099", proto: 6 },
    },
    ADMIN
  )
  expect(pastNotAfterBeforeTargets.status).toBe(400)
  expect(String(pastNotAfterBeforeTargets.body.message)).toContain("notAfter")
  const pausedPastNotAfter = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "paused", notAfter: new Date(FIXTURE_NOW - 60_000).toISOString() },
    ADMIN
  )
  expect(pausedPastNotAfter.status).toBe(400)
  const pausedTooFarNotAfter = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "paused", notAfter: "2200-01-01T00:00:00Z" },
    ADMIN
  )
  expect(pausedTooFarNotAfter.status).toBe(400)
  const pausedValidNotAfter = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "paused", notAfter: new Date(FIXTURE_NOW + 3_600_000).toISOString() },
    ADMIN
  )
  expect(pausedValidNotAfter.status).toBe(200)
  expect(api("PUT", `/realms/lab/policies/${id}`, { status: "active" }, ADMIN).status).toBe(200)
  const updateNonDefenceHp = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { spec: { honeypotNodeId: "n-bench-1", proto: 6 } },
    ADMIN
  )
  expect(updateNonDefenceHp.status).toBe(400)
  expect(String(updateNonDefenceHp.body.message)).toContain("does not have the defence capability enabled")
  const updateMissingHp = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { spec: { honeypotNodeId: "n-missing", proto: 6 } },
    ADMIN
  )
  expect(updateMissingHp.status).toBe(404)
  expect(updateMissingHp.body.message).toBe("Active honeypot node not found in realm.")
  const pauseMissingHp = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "paused", spec: { honeypotNodeId: "n-missing", proto: 6 } },
    ADMIN
  )
  expect(pauseMissingHp.status).toBe(200)
  const resumeMissingHp = api("PUT", `/realms/lab/policies/${id}`, { status: "active" }, ADMIN)
  expect(resumeMissingHp.status).toBe(404)
  expect(resumeMissingHp.body.message).toBe("Active honeypot node not found in realm.")
  const extended = new Date(FIXTURE_NOW + 7_200_000).toISOString()
  const extendMissingHp = api("POST", `/realms/lab/policies/${id}/extend`, { notAfter: extended }, ADMIN)
  expect(extendMissingHp.status).toBe(404)
  expect(extendMissingHp.body.message).toBe("Active honeypot node not found in realm.")
  const restoreHp = api(
    "PUT",
    `/realms/lab/policies/${id}`,
    { status: "active", spec: { honeypotNodeId: def2Id, proto: 6 } },
    ADMIN
  )
  expect(restoreHp.status).toBe(200)
  for (const caller of [MANAGER, SCOPED]) {
    const refused = api("POST", `/realms/lab/policies/${id}/extend`, { notAfter: extended }, caller)
    expect(refused.status).toBe(403)
    expect(refused.body.message).toBe("Honeypot redirect policies require node-control:write permission.")
  }
  expect(api("POST", `/realms/lab/policies/${id}/extend`, { notAfter: extended }, ADMIN).status).toBe(200)
})

test("data audit uses an opaque keyset cursor and rejects malformed cursors with 400", () => {
  const api = backend()
  const page1 = api("GET", "/data/audit", undefined, ADMIN, "limit=2")
  expect(page1.status).toBe(200)
  expect(page1.body.items).toHaveLength(2)
  const cursor = page1.body.nextCursor as string
  expect(cursor).toBeTruthy()
  // Opaque base64url timestamp|uuid cursor, never a numeric offset.
  expect(cursor).not.toMatch(/^\d+$/)
  const decoded = Buffer.from(cursor, "base64url").toString("utf8")
  expect(decoded).toContain("|")

  const page2 = api("GET", "/data/audit", undefined, ADMIN, `limit=2&cursor=${encodeURIComponent(cursor)}`)
  expect(page2.status).toBe(200)
  expect(page2.body.items).toHaveLength(2)
  const ids1 = new Set((page1.body.items as { id: string }[]).map((x) => x.id))
  for (const item of page2.body.items as { id: string }[]) expect(ids1.has(item.id)).toBe(false)

  // Inclusive `to` matches the exact observedAt instant of the second item.
  const exactTo = (page1.body.items as { observedAt: string }[])[1].observedAt
  const bounded = api("GET", "/data/audit", undefined, ADMIN, `limit=50&to=${encodeURIComponent(exactTo)}`)
  expect(bounded.status).toBe(200)
  expect((bounded.body.items as { id: string }[]).some((x) => x.id === (page1.body.items as { id: string }[])[1].id)).toBe(true)

  for (const bad of [
    "0",
    "not-a-cursor",
    "!!!",
    "a".repeat(201),
    Buffer.from("invalid-date|5f1c0a2e-0000-4000-8000-0000000de001").toString("base64url"),
    Buffer.from("2026-01-01T00:00:00Z|5f1c0a2e-0000-4000-8000-0000000de001").toString("base64url"),
    Buffer.from("2026-09-23T00:00:00.000Z|not-a-uuid").toString("base64url"),
  ]) {
    const refused = api("GET", "/data/audit", undefined, ADMIN, `cursor=${encodeURIComponent(bad)}`)
    expect(refused.status, bad).toBe(400)
    expect(refused.body.message, bad).toBe("The cursor is invalid.")
  }

  // Uppercase UUID in cursor matches lowercase row IDs at tied observedAt.
  const tiedAt = "2026-01-01T00:00:00.000Z"
  const upperCursor = Buffer.from(`${tiedAt}|00000000-0000-4000-8000-0000000000BB`, "utf8").toString("base64url")
  const tied = fixturePage(
    [
      { id: "00000000-0000-4000-8000-0000000000bb", observedAt: tiedAt },
      { id: "00000000-0000-4000-8000-0000000000aa", observedAt: tiedAt },
    ],
    new URLSearchParams(`limit=10&cursor=${encodeURIComponent(upperCursor)}`),
    { atKey: "observedAt", strictCursor: true }
  )
  expect(tied.items.map((x) => x.id)).toEqual(["00000000-0000-4000-8000-0000000000aa"])

  // Multi-page traversal with tied timestamps and mixed-case UUID row IDs never drops …00BB.
  const mixedRows = [
    { id: "00000000-0000-4000-8000-0000000000aa", observedAt: tiedAt },
    { id: "00000000-0000-4000-8000-0000000000BB", observedAt: tiedAt },
    { id: "00000000-0000-4000-8000-0000000000cc", observedAt: tiedAt },
  ]
  const mp1 = fixturePage(mixedRows, new URLSearchParams("limit=1"), { atKey: "observedAt", strictCursor: true })
  const mp2 = fixturePage(mixedRows, new URLSearchParams(`limit=1&cursor=${encodeURIComponent(mp1.next!)}`), { atKey: "observedAt", strictCursor: true })
  const mp3 = fixturePage(mixedRows, new URLSearchParams(`limit=1&cursor=${encodeURIComponent(mp2.next!)}`), { atKey: "observedAt", strictCursor: true })
  expect([mp1.items[0]?.id, mp2.items[0]?.id, mp3.items[0]?.id]).toEqual([
    "00000000-0000-4000-8000-0000000000cc",
    "00000000-0000-4000-8000-0000000000BB",
    "00000000-0000-4000-8000-0000000000aa",
  ])
  expect(mp3.next).toBeNull()
})

test("GET /defence/overview omits internal peer, exposes forensic refusal fields, and preserves seeded attribution", () => {
  const api = backend()
  const res = api("GET", "/defence/overview", undefined, ADMIN)
  expect(res.status).toBe(200)
  expect(Array.isArray(res.body.catches)).toBe(true)
  expect(res.body.catches.length).toBeGreaterThan(0)
  for (const c of res.body.catches) {
    expect("peer" in c).toBe(false)
    expect(typeof c.stage).toBe("string")
    expect("reason" in c).toBe(true)
    expect("ruleId" in c).toBe(true)
    expect(typeof c.count).toBe("number")
    expect("probeDetail" in c).toBe(true)
    expect("payloadSample" in c).toBe(true)
  }
  expect(
    (res.body.catches as Array<{ probeDetail: string | null; payloadSample: string | null }>).some(
      (c) => Boolean(c.probeDetail) && Boolean(c.payloadSample),
    ),
  ).toBe(true)
  expect(
    (res.body.catches as Array<{ probeDetail: string | null; payloadSample: string | null }>).some(
      (c) => c.probeDetail === null && c.payloadSample === null,
    ),
  ).toBe(true)
  const byTitle = new Map<string, number>(
    (res.body.bindings as Array<{ title: string; catches24h: number }>).map((b) => [b.title, b.catches24h])
  )
  expect(byTitle.get("SSH slow-trickle tarpit")).toBe(2)
  expect(byTitle.get("SMB decoy canary")).toBe(1)
  expect(byTitle.get("Fake subnet mirage")).toBe(1)
  expect(byTitle.get("Field SSH canary")).toBe(1)
  const protections = api("GET", "/defence/protections", undefined, ADMIN, "page=1&pageSize=20")
  expect(protections.status).toBe(200)
  expect(protections.body.items.length).toBeGreaterThan(0)
  expect(protections.body.counts.guardian).toBeGreaterThan(0)
  expect(protections.body.counts.cli).toBeGreaterThan(0)
  const cliOnly = api("GET", "/defence/protections", undefined, ADMIN, "source=cli")
  expect(cliOnly.status).toBe(200)
  expect(cliOnly.body.items.length).toBeGreaterThan(0)
  expect(cliOnly.body.items.every((b: { source: string; managed: boolean }) => b.source === "cli" && !b.managed)).toBe(true)
  expect(cliOnly.body.items.some((b: { cliScope?: string }) => b.cliScope === "host")).toBe(true)
  expect(cliOnly.body.items.some((b: { cliScope?: string; cliInspectCmd?: string }) => b.cliScope === "overlay" && b.cliInspectCmd === "conflux active-defense -kind freeze-egress")).toBe(true)
  const guardianOnly = api("GET", "/defence/protections", undefined, ADMIN, "source=guardian")
  expect(guardianOnly.status).toBe(200)
  expect(guardianOnly.body.items.length).toBeGreaterThan(0)
  expect(guardianOnly.body.items.every((b: { source: string; managed: boolean }) => b.source === "guardian" && b.managed)).toBe(true)
})

test("GET /defence/overview scopes non-canary ruleIds per suspect peer and ignores unmatched non-null ruleIds", () => {
  const api = backend()
  const officeTarpit = "9a000000-0000-4000-8000-000000000011"
  expect(api("DELETE", `/realms/office/policies/${officeTarpit}`, undefined, ADMIN).status).toBe(200)

  const notAfter = new Date(FIXTURE_NOW + 3600_000).toISOString()
  const opsDef = api("POST", "/realms/office/nodes", { name: "ops-def-2", defense: true }, ADMIN)
  expect(opsDef.status).toBe(200)
  const opsDefId = (opsDef.body.node as { id: string }).id
  const refusedNonDefence = api(
    "POST",
    "/realms/office/policies",
    {
      kind: "tarpit",
      name: "Ops non-defence tarpit",
      targetNodeId: "n-ws-ops-02",
      notAfter,
      spec: { id: "tp-gw1-ssh", dstPrefix: "10.20.0.2/32", portMin: 22, portMax: 22, mode: "ssh-slow" },
    },
    ADMIN
  )
  expect(refusedNonDefence.status).toBe(400)
  const createdOther = api(
    "POST",
    "/realms/office/policies",
    {
      kind: "tarpit",
      name: "Ops colliding tarpit",
      targetNodeId: opsDefId,
      notAfter,
      spec: { id: "tp-gw1-ssh", dstPrefix: "10.20.0.2/32", portMin: 22, portMax: 22, mode: "ssh-slow" },
    },
    ADMIN
  )
  expect(createdOther.status).toBe(200)

  const createdGw = api(
    "POST",
    "/realms/office/policies",
    {
      kind: "tarpit",
      name: "Gateway unmatched tarpit",
      targetNodeId: "n-gateway-1",
      notAfter,
      spec: { id: "tp-other", dstPrefix: "10.20.0.1/32", portMin: 2222, portMax: 2222, mode: "ssh-slow" },
    },
    ADMIN
  )
  expect(createdGw.status).toBe(200)

  const res = api("GET", "/defence/overview", undefined, ADMIN)
  expect(res.status).toBe(200)
  const byTitle = new Map<string, number>(
    (res.body.bindings as Array<{ title: string; catches24h: number }>).map((b) => [b.title, b.catches24h])
  )
  expect(byTitle.get("Ops colliding tarpit")).toBe(0)
  expect(byTitle.get("Gateway unmatched tarpit")).toBe(0)
})

test("GET /defence/protections filters, layer split, RBAC, overlayCliBindings dedupe, GET /defence/catches, and extend validation", () => {
  const api = backend()

  // Layer split, required scope field, tied id sort ordering, & layerCounts
  const all = api("GET", "/defence/protections", undefined, ADMIN, "page=1&pageSize=50")
  expect(all.status).toBe(200)
  expect(all.body.layerCounts.active).toBeGreaterThan(0)
  expect(all.body.layerCounts.host).toBeGreaterThan(0)
  expect(all.body.layerCounts.active + all.body.layerCounts.host).toBe(all.body.total)
  for (const b of all.body.items as Array<{ nodeId: string; scope?: string }>) {
    expect(b.scope === "realm" || b.scope === "node").toBe(true)
    if (!b.nodeId) expect(b.scope).toBe("realm")
    else expect(b.scope).toBe("node")
  }
  const allItems = all.body.items as Array<{ id: string; title: string; catches24h: number }>
  const expectedSorted = [...allItems].sort(
    (a, b) => b.catches24h - a.catches24h || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  )
  expect(allItems.map((b) => b.id)).toEqual(expectedSorted.map((b) => b.id))
  // Verify id ASC tie-breaking across all sort modes when catches24h and title match.
  // Note: fixture-policies.ts appends monotonically increasing UUIDs (nextUuid), so
  // inline tests cannot inject a reversed-order pair without editing fixture source.
  const labDef1 = api("POST", "/realms/lab/nodes", { name: "bench-def-1", defense: true }, ADMIN)
  const labDef2 = api("POST", "/realms/lab/nodes", { name: "bench-def-2", defense: true }, ADMIN)
  expect(labDef1.status).toBe(200)
  expect(labDef2.status).toBe(200)
  const labDef1Id = (labDef1.body.node as { id: string }).id
  const labDef2Id = (labDef2.body.node as { id: string }).id
  const tiedA = api(
    "POST",
    "/realms/lab/policies",
    { kind: "tarpit", name: "Tied title", targetNodeId: labDef1Id, spec: { windowSize: 16 } },
    ADMIN,
  )
  const tiedB = api(
    "POST",
    "/realms/lab/policies",
    { kind: "tarpit", name: "Tied title", targetNodeId: labDef2Id, spec: { windowSize: 16 } },
    ADMIN,
  )
  expect(tiedA.status).toBe(200)
  expect(tiedB.status).toBe(200)
  for (const sort of ["catches_desc", "catches_asc", "title_asc", "title_desc"] as const) {
    const tiedRes = api("GET", "/defence/protections", undefined, ADMIN, `q=Tied+title&sort=${sort}`)
    const tiedIds = (tiedRes.body.items as Array<{ id: string }>).map((b) => b.id)
    expect(tiedIds, sort).toEqual([tiedA.body.id, tiedB.body.id].sort((a, b) => a.localeCompare(b)))
  }
  expect(api("DELETE", `/realms/lab/policies/${tiedA.body.id}`, undefined, ADMIN).status).toBe(200)
  expect(api("DELETE", `/realms/lab/policies/${tiedB.body.id}`, undefined, ADMIN).status).toBe(200)

  const active = api("GET", "/defence/protections", undefined, ADMIN, "layer=active&pageSize=50")
  expect(active.status).toBe(200)
  expect(active.body.items.length).toBeGreaterThan(0)
  expect(active.body.items.every((b: { layer: string }) => b.layer === "active")).toBe(true)
  expect(active.body.items.some((b: { bindingId?: string }) => b.bindingId === "cli-freeze-gateway-1")).toBe(true)
  expect(active.body.items.some((b: { bindingId?: string }) => b.bindingId === "cli-rdp-decoy")).toBe(false)
  expect(active.body.layerCounts).toEqual(all.body.layerCounts)

  const host = api("GET", "/defence/protections", undefined, ADMIN, "layer=host&pageSize=50")
  expect(host.status).toBe(200)
  expect(host.body.items.length).toBeGreaterThan(0)
  expect(host.body.items.every((b: { layer: string }) => b.layer === "host")).toBe(true)
  expect(host.body.items.some((b: { bindingId?: string }) => b.bindingId === "cli-rdp-decoy")).toBe(true)
  expect(host.body.items.some((b: { bindingId?: string }) => b.bindingId === "cli-freeze-gateway-1")).toBe(false)
  expect(host.body.layerCounts).toEqual(all.body.layerCounts)

  // Filters: q, realm, kind, node, sort, out-of-range page
  const byQ = api("GET", "/defence/protections", undefined, ADMIN, "q=tarpit")
  expect(byQ.body.items.length).toBeGreaterThan(0)
  expect(byQ.body.items.every((b: { title: string; kind: string }) => `${b.title} ${b.kind}`.toLowerCase().includes("tarpit"))).toBe(true)
  const byRealm = api("GET", "/defence/protections", undefined, ADMIN, "realm=field")
  expect(byRealm.body.items.length).toBeGreaterThan(0)
  expect(byRealm.body.items.every((b: { realmId: string }) => b.realmId === "field")).toBe(true)
  const byKind = api("GET", "/defence/protections", undefined, ADMIN, "kind=canary")
  expect(byKind.body.items.length).toBeGreaterThan(0)
  expect(byKind.body.items.every((b: { kind: string }) => b.kind === "canary")).toBe(true)
  const byNode = api("GET", "/defence/protections", undefined, ADMIN, "node=n-gateway-1")
  expect(byNode.body.items.length).toBeGreaterThan(0)
  expect(byNode.body.items.every((b: { nodeId: string }) => b.nodeId === "n-gateway-1")).toBe(true)
  const asc = api("GET", "/defence/protections", undefined, ADMIN, "sort=catches_asc")
  const vals = (asc.body.items as Array<{ catches24h: number }>).map((b) => b.catches24h)
  expect(vals).toEqual([...vals].sort((a, b) => a - b))
  const oob = api("GET", "/defence/protections", undefined, ADMIN, "page=99&pageSize=20")
  expect(oob.status).toBe(200)
  expect(oob.body.items).toEqual([])
  expect(oob.body.total).toBe(all.body.total)

  // RBAC: scoped manager sees only lab (none of office/field), auditor is read-only, user gets 403
  const scopedEmpty = api("GET", "/defence/protections", undefined, SCOPED)
  expect(scopedEmpty.status).toBe(200)
  expect(scopedEmpty.body.items).toEqual([])
  const labPolicy = api(
    "POST",
    "/realms/lab/policies",
    {
      kind: "tarpit",
      name: "Lab tarpit",
      targetNodeId: labDef1Id,
      spec: { id: "tp-lab-1", dstPrefix: "10.30.0.1/32", portMin: 22, portMax: 22, windowSize: 16 },
    },
    SCOPED
  )
  expect(labPolicy.status).toBe(200)
  const scoped = api("GET", "/defence/protections", undefined, SCOPED)
  expect(scoped.status).toBe(200)
  expect(scoped.body.items.length).toBeGreaterThan(0)
  expect(scoped.body.items.every((b: { realmId: string }) => b.realmId === "lab")).toBe(true)
  expect(api("GET", "/defence/protections", undefined, { role: "auditor" }).status).toBe(200)
  expect(api("GET", "/defence/catches", undefined, { role: "auditor" }).status).toBe(200)
  expect(api("POST", "/realms/office/policies", { kind: "tarpit", name: "x", targetNodeId: "n-gateway-1", spec: {} }, { role: "auditor" }).status).toBe(403)
  expect(api("GET", "/defence/protections", undefined, USER).status).toBe(403)
  expect(api("GET", "/defence/catches", undefined, USER).status).toBe(403)

  // GET /defence/catches scoping & limit validation
  const catchesAll = api("GET", "/defence/catches", undefined, ADMIN, "limit=2")
  expect(catchesAll.status).toBe(200)
  expect(catchesAll.body.catches).toHaveLength(2)
  for (const badLimit of ["0", "101", "-1", "1.5", "abc", ""]) {
    expect(api("GET", "/defence/catches", undefined, ADMIN, `limit=${badLimit}`).status, `limit=${badLimit}`).toBe(400)
  }
  const catchesNode = api("GET", "/defence/catches", undefined, ADMIN, "realm=office&node=n-gateway-1")
  expect(catchesNode.status).toBe(200)
  expect(catchesNode.body.catches.length).toBeGreaterThan(0)
  expect(catchesNode.body.catches.every((c: { realmId: string; nodeId: string }) => c.realmId === "office" && c.nodeId === "n-gateway-1")).toBe(true)
  const catchesScoped = api("GET", "/defence/catches", undefined, SCOPED, "realm=office")
  expect(catchesScoped.status).toBe(200)
  expect(catchesScoped.body.catches).toEqual([])

  // overlayCliBindings omits cliRemoveCmd when fixture anchorId fails ANCHOR_ID, and dedupes when Guardian freeze-egress is created
  const beforeDedupe = api("GET", "/defence/protections", undefined, ADMIN, "layer=active&node=n-gateway-1")
  const overlayItem = (beforeDedupe.body.items as Array<{ source: string; bindingId?: string; cliRemoveCmd?: string }>).find(
    (b) => b.source === "cli" && b.bindingId === "cli-freeze-gateway-1",
  )
  expect(overlayItem).toBeDefined()
  expect(overlayItem?.cliRemoveCmd).toBeUndefined()
  const freezeCreated = api(
    "POST",
    "/realms/office/policies",
    {
      kind: "freeze-egress",
      name: "Guardian freeze gateway-1",
      targetNodeId: "n-gateway-1",
      notAfter: new Date(FIXTURE_NOW + 3_600_000).toISOString(),
      spec: { reason: "contained" },
    },
    ADMIN
  )
  expect(freezeCreated.status).toBe(200)
  const afterDedupe = api("GET", "/defence/protections", undefined, ADMIN, "layer=active&node=n-gateway-1")
  expect(afterDedupe.body.items.some((b: { source: string; bindingId?: string }) => b.source === "cli" && b.bindingId === "cli-freeze-gateway-1")).toBe(false)
  expect(afterDedupe.body.items.some((b: { source: string; title: string }) => b.source === "guardian" && b.title === "Guardian freeze gateway-1")).toBe(true)

  // POST .../extend and all 4 sibling policy/JIT routes reject invalid RFC 3339, "", whitespace, and non-strings with 400
  const canaryId = "9a000000-0000-4000-8000-000000000014"
  const badTimestamps: unknown[] = [
    "",
    "   ",
    12345,
    {},
    "2027-02-30T00:00:00Z",
    "2027-04-31T00:00:00Z",
    "2027-01-01T24:00:00Z",
    "2027-01-01T00:00:00.1234567890Z",
    " 2027-01-01T00:00:00Z ",
  ]
  for (const badBody of [{}, { notAfter: null }, { notAfter: "2200-01-01T00:00:00Z" }, ...badTimestamps.map((v) => ({ notAfter: v }))]) {
    const res = api("POST", `/realms/field/policies/${canaryId}/extend`, badBody, ADMIN)
    expect(res.status, `policy extend ${JSON.stringify(badBody)}`).toBe(400)
  }
  const futureIso = new Date(FIXTURE_NOW + 3_600_000).toISOString()
  const rfc3339Msg = /must be a non-empty RFC 3339 timestamp\./
  for (const bad of badTimestamps) {
    // 1. POST /realms/:id/policies
    expect(
      api(
        "POST",
        "/realms/office/policies",
        { kind: "tarpit", name: "bad-ts", targetNodeId: "n-gateway-1", notAfter: bad, spec: { windowSize: 16 } },
        ADMIN,
      ).status,
      `POST policies ${JSON.stringify(bad)}`,
    ).toBe(400)
    // 2. PUT /realms/:id/policies/:pid (even when status === "paused")
    expect(
      api("PUT", `/realms/field/policies/${canaryId}`, { status: "paused", notAfter: bad }, ADMIN).status,
      `PUT policies paused ${JSON.stringify(bad)}`,
    ).toBe(400)
    // 3. POST /realms/:id/jit-grants/requests (notAfter & notBefore)
    const jitBadNa = api(
      "POST",
      "/realms/office/jit-grants/requests",
      { targetNodeId: "n-ws-ops-02", clientNodeId: "n-gateway-1", reason: "bad-ts", notAfter: bad },
      ADMIN,
    )
    expect(jitBadNa.status, `POST jit notAfter ${JSON.stringify(bad)}`).toBe(400)
    expect(jitBadNa.body.message, `POST jit notAfter msg ${JSON.stringify(bad)}`).toMatch(rfc3339Msg)
    const jitBadNb = api(
      "POST",
      "/realms/office/jit-grants/requests",
      { targetNodeId: "n-ws-ops-02", clientNodeId: "n-gateway-1", reason: "bad-nb", notBefore: bad, notAfter: futureIso },
      ADMIN,
    )
    expect(jitBadNb.status, `POST jit notBefore ${JSON.stringify(bad)}`).toBe(400)
    expect(jitBadNb.body.message, `POST jit notBefore msg ${JSON.stringify(bad)}`).toMatch(rfc3339Msg)
  }
  for (const badBody of [
    { targetNodeId: "n-ws-ops-02", clientNodeId: "n-gateway-1", reason: "null-na", notAfter: null },
    { targetNodeId: "n-ws-ops-02", clientNodeId: "n-gateway-1", reason: "omit-na" },
  ]) {
    const res = api("POST", "/realms/office/jit-grants/requests", badBody, ADMIN)
    expect(res.status, `POST jit ${JSON.stringify(badBody)}`).toBe(400)
    expect(res.body.message, `POST jit msg ${JSON.stringify(badBody)}`).toMatch(rfc3339Msg)
  }
  // Positive control: { notBefore: null } is accepted on POST /realms/:id/jit-grants/requests.
  const nullNotBefore = api(
    "POST",
    "/realms/office/jit-grants/requests",
    { targetNodeId: "n-ws-ops-02", clientNodeId: "n-gateway-1", reason: "null-nb-ok", notBefore: null, notAfter: futureIso },
    ADMIN,
  )
  expect(nullNotBefore.status).toBe(200)
  // 4. POST /realms/:id/jit-grants/:id/extend
  const createdJit = api(
    "POST",
    "/realms/lab/jit-grants/requests",
    { targetNodeId: "n-bench-1", clientNodeId: "n-bench-2", reason: "valid-jit", notAfter: futureIso },
    SCOPED,
  )
  expect(createdJit.status).toBe(200)
  expect(api("POST", `/realms/lab/jit-grants/${createdJit.body.id}/approve`, {}, ADMIN).status).toBe(200)
  for (const badBody of [{}, { notAfter: null }, ...badTimestamps.map((notAfter) => ({ notAfter }))]) {
    const res = api("POST", `/realms/lab/jit-grants/${createdJit.body.id}/extend`, badBody, ADMIN)
    expect(res.status, `POST jit extend ${JSON.stringify(badBody)}`).toBe(400)
    expect(res.body.message, `POST jit extend msg ${JSON.stringify(badBody)}`).toMatch(rfc3339Msg)
  }
})

test("fixture-data uses FIXTURE_NOW consistently for bucket, ACL, and freeze timestamps and expiry", () => {
  const api = backend()
  const nowIso = new Date(FIXTURE_NOW).toISOString()
  const plus1h = new Date(FIXTURE_NOW + 3_600_000).toISOString()

  const bucket = api("POST", "/realms/office/data/buckets", { name: "clock-check" }, ADMIN)
  expect(bucket.status).toBe(200)
  expect(bucket.body.createdAt).toBe(nowIso)
  expect(bucket.body.updatedAt).toBe(nowIso)

  const acl = api(
    "POST",
    "/realms/office/data/acls",
    {
      name: "clock-check ACL",
      notAfter: plus1h,
      spec: { id: "acl-clock", bucket: "clock-check", defaultDeny: true, rules: [] },
    },
    ADMIN,
  )
  expect(acl.status).toBe(200)
  expect(acl.body.createdAt).toBe(nowIso)
  expect(acl.body.publishedAt).toBe(nowIso)
  // Must remain active after sweepExpired runs on GET /acls.
  const listedAcls = api("GET", "/realms/office/data/acls", undefined, ADMIN)
  expect(listedAcls.status).toBe(200)
  expect(listedAcls.body.some((a: { id: string }) => a.id === acl.body.id)).toBe(true)

  const nodes = api("GET", "/realms/office/nodes", undefined, ADMIN).body as { anchorId: string }[]
  const freeze = api(
    "POST",
    "/realms/office/data/freezes",
    { bucket: "clock-check", suspect: nodes[0]!.anchorId, reason: "clock test", notAfter: plus1h },
    ADMIN,
  )
  expect(freeze.status).toBe(200)
  expect(freeze.body.createdAt).toBe(nowIso)
  expect(freeze.body.publishedAt).toBe(nowIso)
})

test("POST /realms/office/flow-records/search refusals include null ruleId/grantId fields and never match string \"null\"", () => {
  const api = backend()
  const all = api("POST", "/realms/office/flow-records/search", { kind: "refusals" }, ADMIN)
  expect(all.status).toBe(200)
  expect(all.body.records.length).toBeGreaterThan(0)
  for (const r of all.body.records as Array<Record<string, unknown>>) {
    expect("ruleId" in r).toBe(true)
    expect(r.ruleId).toBeNull()
    expect("grantId" in r).toBe(true)
    expect(r.grantId).toBeNull()
    expect("probeDetail" in r).toBe(true)
    expect(r.probeDetail).toBeNull()
    expect("payloadSample" in r).toBe(true)
    expect(r.payloadSample).toBeNull()
  }
  const projected = api(
    "POST",
    "/realms/office/flow-records/search",
    { kind: "refusals", fields: ["ruleId", "grantId"] },
    ADMIN,
  )
  expect(projected.status).toBe(200)
  expect(projected.body.records.length).toBeGreaterThan(0)
  for (const r of projected.body.records as Array<Record<string, unknown>>) {
    expect("ruleId" in r).toBe(true)
    expect(r.ruleId).toBeNull()
    expect("grantId" in r).toBe(true)
    expect(r.grantId).toBeNull()
  }
  const nullFilter = api(
    "POST",
    "/realms/office/flow-records/search",
    { kind: "refusals", ruleId: ["null"] },
    ADMIN,
  )
  expect(nullFilter.status).toBe(200)
  expect(nullFilter.body.records).toEqual([])
})

test("flow search name filters never match stringified null or undefined values", () => {
  const api = backend()
  const fieldAll = api("POST", "/realms/field/flow-records/search", {}, ADMIN)
  expect(fieldAll.status).toBe(200)
  expect((fieldAll.body.records as Array<Record<string, unknown>>).some((r) => r.process === null)).toBe(true)

  const fieldNullProcess = api("POST", "/realms/field/flow-records/search", { process: ["null"] }, ADMIN)
  expect(fieldNullProcess.status).toBe(200)
  expect(fieldNullProcess.body.records).toEqual([])

  const officeControl = api("POST", "/realms/office/flow-records/search", { process: ["python3"] }, ADMIN)
  expect(officeControl.status).toBe(200)
  expect(officeControl.body.records.length).toBeGreaterThan(0)
  expect((officeControl.body.records as Array<Record<string, unknown>>).some((r) => r.ruleId === undefined)).toBe(true)

  const officeUndefinedRule = api("POST", "/realms/office/flow-records/search", { ruleId: ["undefined"] }, ADMIN)
  expect(officeUndefinedRule.status).toBe(200)
  expect(officeUndefinedRule.body.records).toEqual([])
})

test("data audit CSV export uses RFC-4180 CRLF, 17 headers, and realm/role scoping", () => {
  const api = backend()
  const expectedHeaders = [
    "observedAt",
    "id",
    "realmId",
    "nodeId",
    "op",
    "outcome",
    "callerAnchorId",
    "callerRealmPath",
    "bucket",
    "objectId",
    "manifestVersion",
    "shardIndex",
    "bytes",
    "latencyMs",
    "ruleId",
    "grantId",
    "pqcSuite",
  ]

  const allCsv = api("GET", "/data/audit.csv", undefined, ADMIN)
  expect(allCsv.status).toBe(200)
  expect(typeof allCsv.body).toBe("string")
  expect(allCsv.body).toContain("\r\n")
  const allLines = (allCsv.body as string).trimEnd().split("\r\n")
  expect(allLines[0]?.split(",")).toEqual(expectedHeaders)
  expect(expectedHeaders).toHaveLength(17)
  expect(allLines.length).toBeGreaterThan(1)
  // No bare LF inside rows.
  expect((allCsv.body as string).replace(/\r\n/g, "")).not.toContain("\n")

  const officeCsv = api("GET", "/realms/office/data/audit.csv", undefined, ADMIN)
  expect(officeCsv.status).toBe(200)
  const officeLines = (officeCsv.body as string).trimEnd().split("\r\n")
  expect(officeLines[0]?.split(",")).toEqual(expectedHeaders)
  for (const row of officeLines.slice(1)) {
    const cols = row.split(",")
    expect(cols[2]).toBe("office")
  }

  // Formula-injection safety: any cell beginning with =, +, -, @, tab, or CR must be escaped.
  for (const row of allLines.slice(1)) {
    expect(row).not.toMatch(/(?:^|,)[=+\-@\t]/)
  }

  // Verify user CSV scoping returns 200 without unrelated realm buckets.
  const userCsv = api("GET", "/data/audit.csv", undefined, USER)
  expect(userCsv.status).toBe(200)
  expect(userCsv.body).not.toContain("field-telemetry")
})

test("S3 credentials PUT/DELETE and S3 sessions enforce RBAC and never echo secrets", () => {
  const api = backend()
  const secret = "super-secret-s3-key-never-echo"
  const credBody = { accessKeyId: "VNFORTEST0123456789AB", secretAccessKey: secret }

  // PUT / DELETE s3-credentials RBAC.
  expect(api("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", credBody, USER).status).toBe(403)
  expect(api("DELETE", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", undefined, USER).status).toBe(403)
  expect(api("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", credBody, { role: "auditor" }).status).toBe(403)
  expect(api("DELETE", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", undefined, { role: "auditor" }).status).toBe(403)

  // Scoped manager (lab only) cannot see or touch office storage node credentials (404 realm isolation).
  expect(api("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", credBody, SCOPED).status).toBe(404)

  // Manager (all realms) succeeds in operated realm and secret is never echoed.
  const mgrPut = api("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", credBody, MANAGER)
  expect(mgrPut.status).toBe(200)
  expect(mgrPut.body).toEqual({
    nodeId: "n-ws-ops-02",
    dataS3AccessKeyId: credBody.accessKeyId,
    hasSavedS3Credentials: true,
  })
  expect(JSON.stringify(mgrPut.body)).not.toContain(secret)
  const mgrDel = api("DELETE", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", undefined, MANAGER)
  expect(mgrDel.status).toBe(200)
  expect(mgrDel.body).toEqual({
    nodeId: "n-ws-ops-02",
    dataS3AccessKeyId: null,
    hasSavedS3Credentials: false,
  })

  // Admin succeeds and cluster/node reads never echo the secret.
  const admPut = api("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", credBody, ADMIN)
  expect(admPut.status).toBe(200)
  expect(JSON.stringify(admPut.body)).not.toContain(secret)
  expect(JSON.stringify(api("GET", "/realms/office/nodes", undefined, ADMIN).body)).not.toContain(secret)
  expect(JSON.stringify(api("GET", "/data/cluster", undefined, ADMIN).body)).not.toContain(secret)
  expect(api("DELETE", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", undefined, ADMIN).status).toBe(200)

  // S3 session RBAC.
  expect(api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, USER).status).toBe(403)
  expect(api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, { role: "auditor" }).status).toBe(403)
  expect(api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, SCOPED).status).toBe(404)
  const admSess = api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, ADMIN)
  expect(admSess.status).toBe(201)
  expect(admSess.body.sessionId).toBeTruthy()
  expect(JSON.stringify(admSess.body)).not.toContain(secret)

  // Non-string credentials rejected with 400.
  expect(
    api("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", { accessKeyId: 123, secretAccessKey: secret }, ADMIN).status
  ).toBe(400)

  // Revoked storage node rejects PUT s3-credentials and POST s3/sessions with 409.
  const revokeApi = fixtureBackendFor(`s3-revoked-${randomUUID()}`)
  const rApi = (method: string, path: string, body?: unknown, who = ADMIN) =>
    revokeApi(method, path, new URLSearchParams(), body, who) as { status: number; body: Record<string, unknown> }
  expect(rApi("DELETE", "/realms/office/nodes/n-ws-ops-02").status).toBe(200)
  expect(rApi("PUT", "/realms/office/data/nodes/n-ws-ops-02/s3-credentials", credBody).status).toBe(409)
  expect(rApi("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-02", ...credBody }).status).toBe(409)
})

test("PATCH /realms/office/nodes/:id updates storage hints and returns 409 on non-dataNode or revoked node", () => {
  const api = backend()
  // Valid storage hint updates on active dataNode.
  const updated = api(
    "PATCH",
    "/realms/office/nodes/n-ws-ops-01",
    { dataZone: "zone-prime", dataS3Endpoint: "overlay:9443", dataMaxSize: "2TiB" },
    ADMIN,
  )
  expect(updated.status).toBe(200)
  expect(updated.body.dataZone).toBe("zone-prime")
  expect(updated.body.dataS3Endpoint).toBe("overlay:9443")
  expect(updated.body.dataMaxSize).toBe("2TiB")

  // Validation error on bad quota/endpoint hint.
  expect(api("PATCH", "/realms/office/nodes/n-ws-ops-01", { dataMaxSize: "huge" }, ADMIN).status).toBe(400)
  expect(api("PATCH", "/realms/office/nodes/n-ws-ops-01", { dataS3Endpoint: "https://evil.example/path" }, ADMIN).status).toBe(400)

  // Non-dataNode -> 409.
  const nonData = api("PATCH", "/realms/office/nodes/n-gateway-1", { dataZone: "nope" }, ADMIN)
  expect(nonData.status).toBe(409)

  // Revoked dataNode -> 409.
  expect(api("DELETE", "/realms/office/nodes/n-ws-ops-02", undefined, ADMIN).status).toBe(200)
  const revoked = api("PATCH", "/realms/office/nodes/n-ws-ops-02", { dataZone: "gone" }, ADMIN)
  expect(revoked.status).toBe(409)
})

test("fixture storage hints, S3 sessions, and data audit CSV match API parity", () => {
  const api = backend()
  // storage-changed action is recorded (not fallback-changed) and 1PB is accepted.
  const ok = api("PATCH", "/realms/office/nodes/n-ws-ops-01", { dataMaxSize: "1PB" }, ADMIN)
  expect(ok.status).toBe(200)
  expect(ok.body.dataMaxSize).toBe("1PB")
  const events = api("GET", "/realms/office/control-events", undefined, ADMIN, "node=n-ws-ops-01&limit=20").body.items as Array<{ action: string; details: unknown }>
  const storageEvent = events.find((e) => e.action === "storage-changed")
  expect(storageEvent).toBeDefined()
  expect(storageEvent?.details).toEqual({
    from: { dataMaxSize: "500GiB" },
    to: { dataMaxSize: "1PB" },
  })
  expect(events.some((e) => e.action === "fallback-changed")).toBe(false)

  // Invalid dataMaxSize values rejected with 400.
  for (const badSize of ["0", "0GiB", "1.5GiB", "10constructor", "99999999999999999999999PiB"]) {
    expect(api("PATCH", "/realms/office/nodes/n-ws-ops-01", { dataMaxSize: badSize }, ADMIN).status, badSize).toBe(400)
  }

  // Invalid dataS3Endpoint values rejected with 400 (including IPv6 wildcard, multicast, v4-mapped, and zone-ID).
  for (const badEp of [
    "overlay:99999",
    "overlay:0",
    "300.0.0.1:9000",
    "10.0.0.1:99999",
    "0.0.0.0:9000",
    "224.0.0.1:9000",
    "[::]:9000",
    "[ff02::1]:9000",
    "[::ffff:0.0.0.0]:9000",
    "[::ffff:224.0.0.1]:9000",
    "[fe80::1%eth0]:9000",
    "[fe80::1%25eth0]:9000",
  ]) {
    expect(api("PATCH", "/realms/office/nodes/n-ws-ops-01", { dataS3Endpoint: badEp }, ADMIN).status, badEp).toBe(400)
  }

  // Partial S3 credentials and save: true without explicit keys -> 400.
  expect(
    api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01", accessKeyId: "VNONLYKEY" }, ADMIN).status,
  ).toBe(400)
  expect(
    api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01", secretAccessKey: "secret-only-123456" }, ADMIN).status,
  ).toBe(400)
  expect(
    api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01", save: true }, ADMIN).status,
  ).toBe(400)

  // Concurrent sessions on the same node get unique session IDs, and cross-realm DELETE returns 404.
  const s1 = api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, ADMIN)
  const s2 = api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, ADMIN)
  expect(s1.status).toBe(201)
  expect(s2.status).toBe(201)
  expect(s1.body.sessionId).not.toBe(s2.body.sessionId)
  expect(api("DELETE", `/realms/field/data/s3/sessions/${s1.body.sessionId}`, undefined, ADMIN).status).toBe(404)

  // Multipart upload lifecycle parity: 201 initiate, 400 invalid part/order/weak ETag/uploadId, 200 complete, cross-session isolation, and closeSession cleanup.
  const mpInit = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads`, { contentType: "application/octet-stream" }, ADMIN, "key=mp/test.bin")
  expect(mpInit.status).toBe(201)
  const upId = String(mpInit.body.uploadId)
  expect(api("PUT", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${upId}/parts/0`, { size: 10 }, ADMIN, "key=mp/test.bin").status).toBe(400)
  const mpPart = api("PUT", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${upId}/parts/1`, { size: 10 }, ADMIN, "key=mp/test.bin")
  expect(mpPart.status).toBe(200)
  const mpPart2 = api("PUT", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${upId}/parts/2`, { size: 10 }, ADMIN, "key=mp/test.bin")
  expect(mpPart2.status).toBe(200)
  expect(api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${upId}/complete`, { parts: [{ partNumber: 1, etag: `W/${mpPart.body.etag}` }] }, ADMIN, "key=mp/test.bin").status).toBe(400)
  expect(api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${upId}/complete`, { parts: [mpPart2.body, mpPart.body] }, ADMIN, "key=mp/test.bin").status).toBe(400)
  expect(api("DELETE", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/up%2Fbad`, undefined, ADMIN, "key=mp/test.bin").status).toBe(400)
  expect(api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${upId}/complete`, { parts: [mpPart.body, mpPart2.body] }, ADMIN, "key=mp/test.bin").status).toBe(200)
  // Non-multipart bucket/object handlers validate bucket names and object keys (400 matching live API).
  for (const [m, p, b, q, expectedMsg] of [
    [
      "POST",
      `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`,
      { name: "INVALID" },
      "",
      "Bucket name must use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit.",
    ],
    [
      "DELETE",
      `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/bad%2Fbucket`,
      undefined,
      "",
      "Bucket name must use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit.",
    ],
    [
      "GET",
      `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/bad%2Fbucket/objects`,
      undefined,
      "",
      "Bucket name must use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit.",
    ],
    [
      "GET",
      `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/object/head`,
      undefined,
      "key=",
      "Key or prefix is required.",
    ],
    [
      "PUT",
      `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/object`,
      { size: 1 },
      "key=/bad",
      'Key prefix must not start with "/".',
    ],
    [
      "DELETE",
      `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/object`,
      undefined,
      "key=../bad",
      'Key prefix must not contain ".." path segments.',
    ],
  ] as const) {
    const badTarget = api(m, p, b, ADMIN, q)
    expect(badTarget.status, `${m} ${p}?${q}`).toBe(400)
    expect(badTarget.body.message, `${m} ${p}?${q}`).toBe(expectedMsg)
  }
  // POST .../buckets parity: DTO validation matches NestJS ValidationPipe + CreateDataS3BucketDto
  // (@Length(1, 63) evaluates before @IsString() under experimentalDecorators).
  const badNumBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: 123 }, ADMIN)
  expect(badNumBkt.status).toBe(400)
  expect(badNumBkt.body.message).toBe("name must be longer than or equal to 1 and shorter than or equal to 63 characters; name must be a string")
  const badExtraBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: 123, extra: 1 }, ADMIN)
  expect(badExtraBkt.status).toBe(400)
  expect(badExtraBkt.body.message).toBe("property extra should not exist; name must be longer than or equal to 1 and shorter than or equal to 63 characters; name must be a string")
  const badEmptyBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: "" }, ADMIN)
  expect(badEmptyBkt.status).toBe(400)
  expect(badEmptyBkt.body.message).toBe("name must be longer than or equal to 1 characters")
  const badLongBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: "a".repeat(64) }, ADMIN)
  expect(badLongBkt.status).toBe(400)
  expect(badLongBkt.body.message).toBe("name must be shorter than or equal to 63 characters")
  const badMissingBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, {}, ADMIN)
  expect(badMissingBkt.status).toBe(400)
  expect(badMissingBkt.body.message).toBe("name must be longer than or equal to 1 characters; name must be a string")
  for (const falsy of [null, false, 0, []] as const) {
    const badFalsy = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: falsy }, ADMIN)
    expect(badFalsy.status).toBe(400)
    expect(badFalsy.body.message).toBe("name must be longer than or equal to 1 characters; name must be a string")
  }
  const badLenObj = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: { length: 64 } }, ADMIN)
  expect(badLenObj.status).toBe(400)
  expect(badLenObj.body.message).toBe("name must be shorter than or equal to 63 characters; name must be a string")
  const badLenStrObj = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: { length: "64" } }, ADMIN)
  expect(badLenStrObj.status).toBe(400)
  expect(badLenStrObj.body.message).toBe("name must be shorter than or equal to 63 characters; name must be a string")
  const badLenNullObj = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: { length: null } }, ADMIN)
  expect(badLenNullObj.status).toBe(400)
  expect(badLenNullObj.body.message).toBe("name must be longer than or equal to 1 characters; name must be a string")
  const badLenArrObj = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: { length: [{ toString: null }] } }, ADMIN)
  expect(badLenArrObj.status).toBe(400)
  expect(badLenArrObj.body.message).toBe("name must be longer than or equal to 1 and shorter than or equal to 63 characters; name must be a string")
  const badArrBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, [1] as unknown as Record<string, unknown>, ADMIN)
  expect(badArrBkt.status).toBe(400)
  expect(badArrBkt.body.message).toBe("property 0 should not exist; name must be longer than or equal to 1 characters; name must be a string")
  const badSurrogateBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: "😀".repeat(32) }, ADMIN)
  expect(badSurrogateBkt.status).toBe(400)
  expect(badSurrogateBkt.body.message).toBe("Bucket name length must be between 1 and 63.")
  const badPresSeqBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: "a\uFE0F".repeat(32) }, ADMIN)
  expect(badPresSeqBkt.status).toBe(400)
  expect(badPresSeqBkt.body.message).toBe("Bucket name length must be between 1 and 63.")
  const badPadBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: "  valid-bkt  " }, ADMIN)
  expect(badPadBkt.status).toBe(400)
  expect(badPadBkt.body.message).toBe("Bucket name must use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit.")
  const protoOk = api(
    "POST",
    `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`,
    JSON.parse('{"name":"proto-bkt","__proto__":{"a":1},"constructor":1,"prototype":1,"toString":1,"hasOwnProperty":1}') as Record<string, unknown>,
    ADMIN,
  )
  expect(protoOk.status).toBe(201)
  expect(api("DELETE", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/proto-bkt`, undefined, ADMIN).status).toBe(200)
  const protoOnly = api(
    "POST",
    `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`,
    JSON.parse('{"__proto__":{"name":"ok"}}') as Record<string, unknown>,
    ADMIN,
  )
  expect(protoOnly.status).toBe(400)
  expect(protoOnly.body.message).toBe("name must be longer than or equal to 1 characters; name must be a string")
  const createdBkt = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets`, { name: "valid-bkt" }, ADMIN)
  expect(createdBkt.status).toBe(201)
  expect(createdBkt.body).toEqual({ name: "valid-bkt", created: true })
  // Positive live controls for object PUT, LIST, HEAD, DELETE, and bucket DELETE on valid-bkt.
  const putOk = api("PUT", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/valid-bkt/object`, { size: 4 }, ADMIN, "key=ok.txt")
  expect(putOk.status).toBe(200)
  const listOk = api("GET", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/valid-bkt/objects`, undefined, ADMIN)
  expect(listOk.status).toBe(200)
  expect((listOk.body.contents as Array<{ key: string }>).map((o) => o.key)).toContain("ok.txt")
  const headOk = api("GET", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/valid-bkt/object/head`, undefined, ADMIN, "key=ok.txt")
  expect(headOk.status).toBe(200)
  const delObjOk = api("DELETE", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/valid-bkt/object`, undefined, ADMIN, "key=ok.txt")
  expect(delObjOk.status).toBe(200)
  const delBktOk = api("DELETE", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/valid-bkt`, undefined, ADMIN)
  expect(delBktOk.status).toBe(200)
  // Malformed percent-encoding on sessionId, bucket, and uploadId returns 400 (never uncaught URIError).
  for (const badPath of [
    `/realms/office/data/s3/sessions/s%E0%A4%A/buckets`,
    `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/b%E0%A4%A/objects`,
    `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/up%E0%A4%A`,
  ]) {
    const badEnc = api("DELETE", badPath, undefined, ADMIN, "key=mp/test.bin")
    expect(badEnc.status, badPath).toBe(400)
    expect(badEnc.body.message, badPath).toBe("Invalid path segment encoding.")
  }
  const mpAbandoned = api("POST", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads`, { contentType: "application/octet-stream" }, ADMIN, "key=mp/abandoned.bin")
  expect(mpAbandoned.status).toBe(201)
  // Cross-session isolation: s2 cannot abort s1's upload even while s1 is open.
  const crossAbort = api("DELETE", `/realms/office/data/s3/sessions/${s2.body.sessionId}/buckets/ops-backups/uploads/${mpAbandoned.body.uploadId}`, undefined, ADMIN, "key=mp/abandoned.bin")
  expect(crossAbort.status).toBe(404)
  expect(String(crossAbort.body.message)).toMatch(/NoSuchUpload/)
  // Closing s1 removes its active session (and fixture-s3 cleans up its abandoned uploads internally).
  expect(api("DELETE", `/realms/office/data/s3/sessions/${s1.body.sessionId}`, undefined, ADMIN).status).toBe(200)
  const afterClose = api("DELETE", `/realms/office/data/s3/sessions/${s1.body.sessionId}/buckets/ops-backups/uploads/${mpAbandoned.body.uploadId}`, undefined, ADMIN, "key=mp/abandoned.bin")
  expect(afterClose.status).toBe(404)
  expect(String(afterClose.body.message)).toMatch(/S3 session not found/)
  expect(api("DELETE", `/realms/office/data/s3/sessions/${s2.body.sessionId}`, undefined, ADMIN).status).toBe(200)

  // data audit CSV uses range filename and inclusive `to`.
  const auditPage = api("GET", "/data/audit", undefined, ADMIN, "limit=2")
  const exactTo = (auditPage.body.items as Array<{ observedAt: string }>)[1].observedAt
  const targetId = (auditPage.body.items as Array<{ id: string }>)[1].id
  const csvCall = fixtureBackendFor(`csv-${randomUUID()}`)
  const csvAns = csvCall("GET", "/data/audit.csv", new URLSearchParams(`to=${encodeURIComponent(exactTo)}`), undefined, ADMIN) as {
    status: number
    headers?: Record<string, string>
    body: string
  }
  expect(csvAns.status).toBe(200)
  expect(csvAns.headers?.["Content-Disposition"]).toMatch(/data-audit-start-to-\d{4}-\d{2}-\d{2}\.csv/)
  expect(csvAns.body).toContain(targetId)
})

test("Commit 3 fixture parity: audit.csv for scoped-manager, strict S3 RBAC, node metrics & redaction, IdP provenance & filters, S3 pagination & x-amz-meta", () => {
  const call = fixtureBackendFor(`c3-${randomUUID()}`)
  const api = (
    method: string,
    path: string,
    body?: unknown,
    caller: Caller & { headers?: Record<string, string> } = ADMIN,
    query = ""
  ) =>
    call(method, path, new URLSearchParams(query), body, caller) as {
      status: number
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: any
      headers?: Record<string, string>
    }

  // 1. scoped-manager gets 200 on GET /data/audit.csv (scoped to lab)
  const scopedCsv = api("GET", "/data/audit.csv", undefined, SCOPED)
  expect(scopedCsv.status).toBe(200)
  expect(scopedCsv.headers?.["Content-Type"]).toContain("text/csv")
  expect(scopedCsv.body).toContain("lab-scratch")
  expect(scopedCsv.body).not.toContain("classified-intel")

  // 2. Human auditor and read-only scoped-manager stay refused 403 on S3 sessions
  expect(api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, { role: "auditor" }).status).toBe(403)
  expect(
    api("POST", "/realms/office/members", { subject: SCOPED_MANAGER_SESSION.subject, access: "viewer" }, ADMIN).status
  ).toBe(201)
  expect(api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, SCOPED).status).toBe(403)

  // 3. Cluster health exposes Commit 1 per-node metrics, liveness, and redacted compartments
  const adminCluster = api("GET", "/data/cluster", undefined, ADMIN)
  expect(adminCluster.status).toBe(200)
  const adminNodes = adminCluster.body.nodes as Array<Record<string, unknown>>
  expect(adminNodes.length).toBeGreaterThanOrEqual(3)
  const ws01 = adminNodes.find((n) => n.name === "ws-ops-01")!
  expect(typeof ws01.online).toBe("boolean")
  expect(ws01.lastSeen).toBeTruthy()
  expect(ws01.compartmentsRedacted).toBe(false)
  expect(Array.isArray(ws01.compartments)).toBe(true)
  expect(typeof ws01.storedBytes).toBe("number")
  expect(typeof ws01.availableBytes).toBe("number")
  expect(typeof ws01.maxBytes).toBe("number")
  expect(typeof ws01.diskFreeBytes).toBe("number")
  expect(typeof ws01.diskTotalBytes).toBe("number")
  expect(typeof ws01.objects).toBe("number")
  expect(typeof ws01.shards).toBe("number")
  expect(typeof ws01.buckets).toBe("number")
  expect(typeof ws01.activeStreams).toBe("number")

  const auditorCluster = api("GET", "/data/cluster", undefined, { role: "auditor" })
  expect(auditorCluster.status).toBe(200)
  for (const n of auditorCluster.body.nodes as Array<{ compartments: string[]; compartmentsRedacted: boolean }>) {
    expect(n.compartments).toEqual([])
    expect(n.compartmentsRedacted).toBe(true)
  }

  // manager also lacks node-control:write -> compartments redacted on /data/cluster & /realms/:id/data/cluster
  const managerCluster = api("GET", "/data/cluster", undefined, MANAGER)
  expect(managerCluster.status).toBe(200)
  for (const n of managerCluster.body.nodes as Array<{ compartments: string[]; compartmentsRedacted: boolean }>) {
    expect(n.compartments).toEqual([])
    expect(n.compartmentsRedacted).toBe(true)
  }
  const managerRealmCluster = api("GET", "/realms/office/data/cluster", undefined, MANAGER)
  expect(managerRealmCluster.status).toBe(200)
  for (const n of managerRealmCluster.body.nodes as Array<{ compartments: string[]; compartmentsRedacted: boolean }>) {
    expect(n.compartments).toEqual([])
    expect(n.compartmentsRedacted).toBe(true)
  }

  // scoped-manager is viewer on office -> office nodes redacted
  const scopedCluster = api("GET", "/data/cluster", undefined, SCOPED)
  expect(scopedCluster.status).toBe(200)
  const scopedWs01 = (scopedCluster.body.nodes as Array<Record<string, unknown>>).find((n) => n.name === "ws-ops-01")!
  expect(scopedWs01.compartments).toEqual([])
  expect(scopedWs01.compartmentsRedacted).toBe(true)

  // Option B: even a storage node with ZERO compartments is redacted for unauthorized callers.
  const optB = fixtureBackendFor(`opt-b-redacted-${randomUUID()}`)
  const oApi = (method: string, path: string, body?: unknown, who = ADMIN) =>
    optB(method, path, new URLSearchParams(), body, who) as { status: number; body: Record<string, unknown> }
  const createdNode = oApi("POST", "/realms/office/nodes", {
    name: "ws-empty-taints",
    role: "member",
    dataNode: true,
    taints: [],
  })
  expect([200, 201]).toContain(createdNode.status)
  const optBAdmin = (oApi("GET", "/data/cluster", undefined, ADMIN).body.nodes as Array<Record<string, unknown>>)
    .find((n) => n.name === "ws-empty-taints")!
  expect(optBAdmin.compartments).toEqual([])
  expect(optBAdmin.compartmentsRedacted).toBe(false)
  const optBAuditor = (oApi("GET", "/data/cluster", undefined, { role: "auditor" }).body.nodes as Array<Record<string, unknown>>)
    .find((n) => n.name === "ws-empty-taints")!
  expect(optBAuditor.compartments).toEqual([])
  expect(optBAuditor.compartmentsRedacted).toBe(true)

  // 4. IdP links & mappings filter by connectorId / realmId
  const allMappings = api("GET", "/idp/mappings", undefined, ADMIN)
  expect(allMappings.status).toBe(200)
  const seeded = allMappings.body as Array<{ id: string; connectorId: string; realmId: string; targetKind: string; groupName: string }>
  expect(seeded.some((m) => m.targetKind === "data-acl" && m.groupName === "finance-readers")).toBe(true)
  expect(seeded.some((m) => m.targetKind === "network-rules")).toBe(true)
  const sampleRealm = seeded[0].realmId
  const sampleConnector = seeded[0].connectorId

  expect(api("GET", "/idp/links", undefined, ADMIN, `connectorId=${sampleConnector}&realmId=${sampleRealm}`).body.length).toBeGreaterThan(0)
  expect(api("GET", "/idp/links", undefined, ADMIN, "realmId=nonexistent-realm").body).toEqual([])
  expect(api("GET", "/idp/mappings", undefined, ADMIN, `connectorId=${sampleConnector}&realmId=${sampleRealm}`).body.length).toBeGreaterThanOrEqual(2)
  expect(api("GET", "/idp/mappings", undefined, ADMIN, "connectorId=00000000-0000-4000-8000-000000000099").body).toEqual([])

  // 5. IdP provenance on data ACLs & network policies (including live compile/delete)
  const officePolicies = api("GET", "/realms/office/policies", undefined, ADMIN)
  expect(officePolicies.status).toBe(200)
  const officeRules = (officePolicies.body as Array<{ kind: string; sourceIdpRuleId: string | null; idpProvenance: Array<{ mappingId: string; groupName: string; connectorName: string }> }>).find(
    (p) => p.kind === "rules"
  )!
  expect(officeRules).toBeDefined()
  expect(Array.isArray(officeRules.idpProvenance)).toBe(true)
  expect(officeRules.sourceIdpRuleId === null || typeof officeRules.sourceIdpRuleId === "string").toBe(true)

  const netMapping = seeded.find((m) => m.targetKind === "network-rules")!
  expect(api("POST", `/idp/mappings/${netMapping.id}/compile`, {}, ADMIN).status).toBe(200)
  const afterCompileNet = api("GET", `/realms/${netMapping.realmId}/policies`, undefined, ADMIN).body as Array<{
    kind: string
    sourceIdpRuleId: string | null
    idpProvenance: Array<{ mappingId: string; groupName: string; connectorName: string }>
  }>
  const netRules = afterCompileNet.find((p) => p.kind === "rules")
  expect(netRules).toBeDefined()
  expect(netRules!.sourceIdpRuleId).toBe(netMapping.id)
  expect(netRules!.idpProvenance).toEqual([
    { mappingId: netMapping.id, groupName: "secops-admins", connectorName: "contoso-entra" },
  ])
  // Auditor sees provenance; manager does NOT (strict idp-integrations:read parity).
  const audNet = (api("GET", `/realms/${netMapping.realmId}/policies`, undefined, { role: "auditor" }).body as Array<{
    kind: string
    sourceIdpRuleId: string | null
    idpProvenance: Array<{ mappingId: string; groupName: string; connectorName: string }>
  }>).find((p) => p.kind === "rules")!
  expect(audNet.sourceIdpRuleId).toBe(netMapping.id)
  expect(audNet.idpProvenance).toEqual([
    { mappingId: netMapping.id, groupName: "secops-admins", connectorName: "contoso-entra" },
  ])
  const mgrNet = (api("GET", `/realms/${netMapping.realmId}/policies`, undefined, MANAGER).body as Array<{
    kind: string
    sourceIdpRuleId: string | null
    idpProvenance: unknown[]
  }>).find((p) => p.kind === "rules")!
  expect(mgrNet.sourceIdpRuleId).toBeNull()
  expect(mgrNet.idpProvenance).toEqual([])

  expect(api("DELETE", `/idp/mappings/${netMapping.id}`, undefined, ADMIN).status).toBe(200)
  const afterDelNet = api("GET", `/realms/${netMapping.realmId}/policies`, undefined, ADMIN).body as Array<{
    kind: string
    idpProvenance: unknown[]
  }>
  const afterDelRules = afterDelNet.find((p) => p.kind === "rules")
  expect(afterDelRules ? afterDelRules.idpProvenance : []).toEqual([])

  const acls = api("GET", "/realms/office/data/acls", undefined, ADMIN)
  expect(acls.status).toBe(200)
  for (const a of acls.body as Array<{ sourceIdpRuleId: string | null; idpProvenance: unknown[] }>) {
    expect(a.sourceIdpRuleId === null || typeof a.sourceIdpRuleId === "string").toBe(true)
    expect(Array.isArray(a.idpProvenance)).toBe(true)
  }

  // Compile seeded data-acl mapping -> finance-ledger ACL shows provenance, delete mapping -> provenance cleared
  const finMapping = seeded.find((m) => m.targetKind === "data-acl" && m.groupName === "finance-readers")!
  expect(api("POST", `/idp/mappings/${finMapping.id}/compile`, {}, ADMIN).status).toBe(200)
  const afterCompileAcls = api("GET", `/realms/${finMapping.realmId}/data/acls`, undefined, ADMIN).body as Array<{
    bucket: string
    sourceIdpRuleId: string | null
    idpProvenance: Array<{ mappingId: string; groupName: string; connectorName: string }>
  }>
  const ledgerAcl = afterCompileAcls.find((a) => a.bucket === "finance-ledger")
  expect(ledgerAcl).toBeDefined()
  expect(ledgerAcl!.sourceIdpRuleId).toBe(finMapping.id)
  expect(ledgerAcl!.idpProvenance).toEqual([
    { mappingId: finMapping.id, groupName: "finance-readers", connectorName: "contoso-entra" },
  ])
  // Auditor sees ACL provenance; manager does NOT (strict idp-integrations:read parity).
  const audAcl = (api("GET", `/realms/${finMapping.realmId}/data/acls`, undefined, { role: "auditor" }).body as Array<{
    bucket: string
    sourceIdpRuleId: string | null
    idpProvenance: Array<{ mappingId: string; groupName: string; connectorName: string }>
  }>).find((a) => a.bucket === "finance-ledger")!
  expect(audAcl.sourceIdpRuleId).toBe(finMapping.id)
  expect(audAcl.idpProvenance).toEqual([
    { mappingId: finMapping.id, groupName: "finance-readers", connectorName: "contoso-entra" },
  ])
  const mgrAcl = (api("GET", `/realms/${finMapping.realmId}/data/acls`, undefined, MANAGER).body as Array<{
    bucket: string
    sourceIdpRuleId: string | null
    idpProvenance: unknown[]
  }>).find((a) => a.bucket === "finance-ledger")!
  expect(mgrAcl.sourceIdpRuleId).toBeNull()
  expect(mgrAcl.idpProvenance).toEqual([])

  expect(api("DELETE", `/idp/mappings/${finMapping.id}`, undefined, ADMIN).status).toBe(200)
  const afterDelAcls = api("GET", `/realms/${finMapping.realmId}/data/acls`, undefined, ADMIN).body as Array<{
    bucket: string
    idpProvenance: unknown[]
  }>
  const afterDelLedger = afterDelAcls.find((a) => a.bucket === "finance-ledger")
  expect(afterDelLedger ? afterDelLedger.idpProvenance : []).toEqual([])

  // 6. S3 listObjects pagination, DELETE bucket 409/200, and x-amz-meta-* round-trip (single + multipart)
  const sess = api("POST", "/realms/office/data/s3/sessions", { nodeId: "n-ws-ops-01" }, ADMIN)
  expect(sess.status).toBe(201)
  const sid = sess.body.sessionId as string

  const page1 = api("GET", `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/objects`, undefined, ADMIN, "delimiter=&maxKeys=2")
  expect(page1.status).toBe(200)
  expect(page1.body.maxKeys).toBe(2)
  expect(page1.body.contents.length).toBe(2)
  expect(page1.body.isTruncated).toBe(true)
  expect(typeof page1.body.nextContinuationToken).toBe("string")

  const page2 = api(
    "GET",
    `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/objects`,
    undefined,
    ADMIN,
    `delimiter=&maxKeys=2&continuationToken=${encodeURIComponent(page1.body.nextContinuationToken)}`
  )
  expect(page2.status).toBe(200)
  expect(page2.body.contents.length).toBeGreaterThan(0)
  expect(page2.body.contents[0].key).not.toBe(page1.body.contents[0].key)

  // Non-empty bucket delete -> 409; unknown bucket delete -> 404
  expect(api("DELETE", `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel`, undefined, ADMIN).status).toBe(409)
  expect(api("DELETE", `/realms/office/data/s3/sessions/${sid}/buckets/does-not-exist`, undefined, ADMIN).status).toBe(404)

  // x-amz-meta-* single PUT round-trip
  expect(
    api(
      "PUT",
      `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/object`,
      { size: 5, contentType: "text/plain" },
      { ...ADMIN, headers: { "x-amz-meta-owner": "secops", "X-Amz-Meta-Tier": "gold" } },
      "key=meta-single.txt"
    ).status
  ).toBe(200)
  const headSingle = api(
    "GET",
    `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/object/head`,
    undefined,
    ADMIN,
    "key=meta-single.txt"
  )
  expect(headSingle.status).toBe(200)
  expect(headSingle.body.userMeta).toEqual({ owner: "secops", tier: "gold" })

  // x-amz-meta-* multipart round-trip
  const mp = api(
    "POST",
    `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/uploads`,
    { contentType: "application/octet-stream" },
    { ...ADMIN, headers: { "x-amz-meta-source": "mp-test" } },
    "key=meta-mp.bin"
  )
  expect(mp.status).toBe(201)
  const p1 = api(
    "PUT",
    `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/uploads/${mp.body.uploadId}/parts/1`,
    { size: 12 },
    ADMIN,
    "key=meta-mp.bin"
  )
  expect(p1.status).toBe(200)
  expect(
    api(
      "POST",
      `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/uploads/${mp.body.uploadId}/complete`,
      { parts: [p1.body] },
      ADMIN,
      "key=meta-mp.bin"
    ).status
  ).toBe(200)
  const headMp = api(
    "GET",
    `/realms/office/data/s3/sessions/${sid}/buckets/classified-intel/object/head`,
    undefined,
    ADMIN,
    "key=meta-mp.bin"
  )
  expect(headMp.status).toBe(200)
  expect(headMp.body.userMeta).toEqual({ source: "mp-test" })
})

test("Batch 1C-1 fixture parity: compiled network rules omit groupName, default proto=6 & portStart/portEnd, paused 409, empty lockdown noop, sourceIdpRuleId clearing", () => {
  const call = fixtureBackendFor(`c1c1-${randomUUID()}`)
  const api = (method: string, path: string, body?: unknown, caller: Caller = ADMIN, query = "") =>
    call(method, path, new URLSearchParams(query), body, caller) as {
      status: number
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: any
    }

  const seeded = api("GET", "/idp/mappings", undefined, ADMIN).body as Array<{
    id: string
    connectorId: string
    realmId: string
    targetKind: string
  }>
  const sampleRealm = seeded[0].realmId
  const sampleConnector = seeded[0].connectorId

  // Remove seeded network mapping to start cleanly on sampleRealm
  const seededNet = seeded.find((m) => m.targetKind === "network-rules")!
  expect(api("DELETE", `/idp/mappings/${seededNet.id}`, undefined, ADMIN).status).toBe(200)

  // 1. Compiled network rules omit `name` containing groupName, default omitted proto to 6,
  //    default omitted portMax to portMin, and honor portStart/portEnd aliases.
  const createdNet = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: sampleRealm,
    groupName: "secops-admins",
    targetKind: "network-rules",
    targetKey: "",
    enabled: true,
    specTemplate: { action: "allow", portStart: 8443, priority: 110 },
  })
  expect(createdNet.status).toBe(200)
  const netId = createdNet.body.id as string
  expect(api("POST", `/idp/mappings/${netId}/compile`, {}, ADMIN).status).toBe(200)

  const netPol = (api("GET", `/realms/${sampleRealm}/policies`, undefined, ADMIN).body as Array<{
    id: string
    updatedAt: string
    sourceIdpRuleId: string | null
    spec: { defaultDeny: boolean; rules: Array<Record<string, unknown>> }
  }>).find((p) => p.spec.rules.some((r) => typeof r.id === "string" && r.id.startsWith(`idp-${netId.slice(0, 8)}-`)))!
  expect(netPol).toBeDefined()
  const compiledRule = netPol.spec.rules.find((r) => String(r.id).startsWith(`idp-${netId.slice(0, 8)}-`))!
  expect(compiledRule.name).toBeUndefined()
  expect(JSON.stringify(compiledRule)).not.toContain("secops-admins")
  expect(compiledRule.proto).toBe(6)
  expect(compiledRule.portMin).toBe(8443)
  expect(compiledRule.portMax).toBe(8443)

  // 2. Compiling or deleting a mapping targeting a paused policy returns 409.
  expect(api("PUT", `/realms/${sampleRealm}/policies/${netPol.id}`, { status: "paused" }, ADMIN).status).toBe(200)
  expect(api("POST", `/idp/mappings/${netId}/compile`, {}, ADMIN).status).toBe(409)
  expect(api("DELETE", `/idp/mappings/${netId}`, undefined, ADMIN).status).toBe(409)
  expect(api("PUT", `/realms/${sampleRealm}/policies/${netPol.id}`, { status: "active" }, ADMIN).status).toBe(200)

  // 3. Deleting a mapping with zero rules in the target policy is a noop (does not bump updatedAt).
  //    Use "office" rules policy whose seeded updatedAt is FIXTURE_NOW - 120m so a bump is detectable.
  const officePolBefore = (api("GET", "/realms/office/policies", undefined, ADMIN).body as Array<{
    id: string
    kind: string
    updatedAt: string
  }>).find((p) => p.kind === "rules")!
  const zeroMap = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: "office",
    groupName: "no-such-group",
    targetKind: "network-rules",
    targetKey: "",
    enabled: true,
    specTemplate: { action: "allow", proto: 6, portMin: 443, portMax: 443, priority: 10 },
  })
  expect(zeroMap.status).toBe(200)
  expect(api("DELETE", `/idp/mappings/${zeroMap.body.id}`, undefined, ADMIN).status).toBe(200)
  const officePolAfter = api("GET", `/realms/office/policies/${officePolBefore.id}`, undefined, ADMIN).body as { updatedAt: string }
  expect(officePolAfter.updatedAt).toBe(officePolBefore.updatedAt)

  // 4. Compiling an IdP-owned defaultDeny: true mapping down to 0 matches deletes the policy.
  expect(api("PUT", `/idp/mappings/${netId}`, { specTemplate: { action: "allow", proto: 6, portMin: 443, portMax: 443, priority: 110, defaultDeny: true } }, ADMIN).status).toBe(200)
  // Unlink alice so netId compiles to 0 matches
  const links = api("GET", "/idp/links", undefined, ADMIN, `connectorId=${sampleConnector}&realmId=${sampleRealm}`).body as Array<{ id: string }>
  for (const l of links) expect(api("DELETE", `/idp/links/${l.id}`, undefined, ADMIN).status).toBe(200)
  expect(api("POST", `/idp/mappings/${netId}/compile`, {}, ADMIN).status).toBe(200)
  const afterZeroPols = api("GET", `/realms/${sampleRealm}/policies`, undefined, ADMIN).body as Array<{ id: string }>
  expect(afterZeroPols.some((p) => p.id === netPol.id)).toBe(false)

  // 5. Manual empty defaultDeny: true lockdown policy is untouched (noop) when 0-match mapping compiles or deletes.
  const lockdown = api("POST", `/realms/${sampleRealm}/policies`, {
    kind: "rules",
    name: "Manual lockdown",
    spec: { defaultDeny: true, outboundOnly: false, rules: [] },
  }, ADMIN)
  expect(lockdown.status).toBe(200)
  expect(api("POST", `/idp/mappings/${netId}/compile`, {}, ADMIN).status).toBe(200)
  expect(api("GET", `/realms/${sampleRealm}/policies/${lockdown.body.id}`, undefined, ADMIN).status).toBe(200)
  expect(api("DELETE", `/idp/mappings/${netId}`, undefined, ADMIN).status).toBe(200)
  expect(api("GET", `/realms/${sampleRealm}/policies/${lockdown.body.id}`, undefined, ADMIN).status).toBe(200)

  // 6. Manual rule update removing idp-<8hex>-* rules clears sourceIdpRuleId (for both data-acl and rules).
  const officeLink = api("POST", "/idp/links", {
    connectorId: sampleConnector,
    nodeId: "n-ws-ops-01",
    groups: ["secops-admins"],
    postureState: "compliant",
    userDisabled: false,
  }, ADMIN)
  expect(officeLink.status).toBe(200)
  const newBucketMap = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: "office",
    groupName: "secops-admins",
    targetKind: "data-acl",
    targetKey: "audit-clear-test",
    enabled: true,
    specTemplate: { action: "allow", ops: ["get"], priority: 100 },
  }, ADMIN)
  expect(newBucketMap.status).toBe(200)
  expect(api("POST", `/idp/mappings/${newBucketMap.body.id}/compile`, {}, ADMIN).status).toBe(200)
  const compiledAcl = (api("GET", "/realms/office/data/acls", undefined, ADMIN).body as Array<{ id: string; bucket: string; sourceIdpRuleId: string | null }>).find(
    (a) => a.bucket === "audit-clear-test"
  )!
  expect(compiledAcl.sourceIdpRuleId).toBe(newBucketMap.body.id)
  const updatedAcl = api("PUT", `/realms/office/data/acls/${compiledAcl.id}`, {
    spec: { id: "acl-audit-clear-test", bucket: "audit-clear-test", defaultDeny: true, rules: [{ id: "manual-keep", action: "allow", peerKind: "any", ops: ["get"], priority: 50 }] },
  }, ADMIN)
  expect(updatedAcl.status).toBe(200)
  expect(updatedAcl.body.sourceIdpRuleId).toBeNull()
  expect(updatedAcl.body.idpProvenance).toEqual([])

  // Also verify manual rule update clears sourceIdpRuleId on network rules policy.
  const newNetLink = api("POST", "/idp/links", {
    connectorId: sampleConnector,
    nodeId: "n-genesis-1",
    groups: ["secops-admins"],
    postureState: "compliant",
    userDisabled: false,
  }, ADMIN)
  expect(newNetLink.status).toBe(200)
  const netClearMap = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: sampleRealm,
    groupName: "secops-admins",
    targetKind: "network-rules",
    targetKey: "",
    enabled: true,
    specTemplate: { action: "allow", portStart: 8000, portEnd: 8010, priority: 90 },
  }, ADMIN)
  expect(netClearMap.status).toBe(200)
  expect(api("POST", `/idp/mappings/${netClearMap.body.id}/compile`, {}, ADMIN).status).toBe(200)
  const beforeNetClear = api("GET", `/realms/${sampleRealm}/policies/${lockdown.body.id}`, undefined, ADMIN).body as {
    sourceIdpRuleId: string | null
    spec: { rules: Array<Record<string, unknown>> }
  }
  // Merging into a pre-existing manual policy must keep sourceIdpRuleId === null.
  expect(beforeNetClear.sourceIdpRuleId).toBeNull()
  const rangeRule = beforeNetClear.spec.rules.find((r) => String(r.id).startsWith(`idp-${netClearMap.body.id.slice(0, 8)}-`))!
  expect(rangeRule.portMin).toBe(8000)
  expect(rangeRule.portMax).toBe(8010)
  const afterNetClear = api("PUT", `/realms/${sampleRealm}/policies/${lockdown.body.id}`, {
    spec: {
      defaultDeny: true,
      outboundOnly: false,
      rules: [{ id: "manual-net", enabled: true, action: "allow", peerKind: "any", dstKind: "any", proto: 6, portMin: 443, portMax: 443, priority: 10 }],
    },
  }, ADMIN)
  expect(afterNetClear.status).toBe(200)
  expect(afterNetClear.body.sourceIdpRuleId).toBeNull()
  expect(afterNetClear.body.idpProvenance).toEqual([])
})

test("Round 2 fixture parity: manual defaultDeny=false merge, connector delete cascade, portMin null alias, and realm-wide WORM freeze", () => {
  const call = fixtureBackendFor(`r2-fp-${randomUUID()}`)
  const api = (method: string, path: string, body?: unknown, caller: Caller = ADMIN, query = "") =>
    call(method, path, new URLSearchParams(query), body, caller) as {
      status: number
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: any
    }

  const seeded = api("GET", "/idp/mappings", undefined, ADMIN).body as Array<{
    id: string
    connectorId: string
    realmId: string
    targetKind: string
  }>
  const sampleRealm = seeded[0].realmId
  const sampleConnector = seeded[0].connectorId

  // 1. Manual empty defaultDeny: false policy -> compile mapping (1 match) -> sourceIdpRuleId === null -> delete mapping -> policy retained with rules: []
  const seededNet = seeded.find((m) => m.targetKind === "network-rules")!
  expect(api("DELETE", `/idp/mappings/${seededNet.id}`, undefined, ADMIN).status).toBe(200)
  const manualOpen = api("POST", `/realms/${sampleRealm}/policies`, {
    kind: "rules",
    name: "Manual open policy",
    spec: { defaultDeny: false, outboundOnly: false, rules: [] },
  }, ADMIN)
  expect(manualOpen.status).toBe(200)
  const netMap = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: sampleRealm,
    groupName: "secops-admins",
    targetKind: "network-rules",
    targetKey: "",
    enabled: true,
    specTemplate: { action: "allow", proto: 6, portMin: 443, portMax: 443, priority: 100 },
  }, ADMIN)
  expect(netMap.status).toBe(200)
  expect(api("POST", `/idp/mappings/${netMap.body.id}/compile`, {}, ADMIN).status).toBe(200)
  const afterMerge = api("GET", `/realms/${sampleRealm}/policies/${manualOpen.body.id}`, undefined, ADMIN).body as {
    sourceIdpRuleId: string | null
    spec: { rules: Array<{ id: string }> }
  }
  expect(afterMerge.sourceIdpRuleId).toBeNull()
  expect(afterMerge.spec.rules.some((r) => r.id.startsWith(`idp-${netMap.body.id.slice(0, 8)}-`))).toBe(true)
  expect(api("DELETE", `/idp/mappings/${netMap.body.id}`, undefined, ADMIN).status).toBe(200)
  const afterDelete = api("GET", `/realms/${sampleRealm}/policies/${manualOpen.body.id}`, undefined, ADMIN)
  expect(afterDelete.status).toBe(200)
  expect(afterDelete.body.spec.rules).toEqual([])

  // Same manual defaultDeny: false ACL merge keeps sourceIdpRuleId === null
  const manualAcl = api("POST", "/realms/office/data/acls", {
    name: "Manual open ACL",
    spec: { id: "acl-r2-open", bucket: "r2-open-bucket", defaultDeny: false, rules: [] },
  }, ADMIN)
  expect(manualAcl.status).toBe(200)
  const officeLink = api("POST", "/idp/links", {
    connectorId: sampleConnector,
    nodeId: "n-ws-ops-01",
    groups: ["r2-acl-group"],
    postureState: "compliant",
    userDisabled: false,
  }, ADMIN)
  expect(officeLink.status).toBe(200)
  const aclMap = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: "office",
    groupName: "r2-acl-group",
    targetKind: "data-acl",
    targetKey: "r2-open-bucket",
    enabled: true,
    specTemplate: { action: "allow", ops: ["get"], priority: 100 },
  }, ADMIN)
  expect(aclMap.status).toBe(200)
  expect(api("POST", `/idp/mappings/${aclMap.body.id}/compile`, {}, ADMIN).status).toBe(200)
  const aclAfterMerge = (api("GET", "/realms/office/data/acls", undefined, ADMIN).body as Array<{
    id: string
    sourceIdpRuleId: string | null
    spec: { rules: Array<{ id: string }> }
  }>).find((a) => a.id === manualAcl.body.id)!
  expect(aclAfterMerge.sourceIdpRuleId).toBeNull()
  expect(aclAfterMerge.spec.rules.some((r) => r.id.startsWith(`idp-${aclMap.body.id.slice(0, 8)}-`))).toBe(true)
  expect(api("DELETE", `/idp/mappings/${aclMap.body.id}`, undefined, ADMIN).status).toBe(200)
  const aclAfterDelete = (api("GET", "/realms/office/data/acls", undefined, ADMIN).body as Array<{
    id: string
    spec: { rules: Array<{ id: string }> }
  }>).find((a) => a.id === manualAcl.body.id)!
  expect(aclAfterDelete.spec.rules).toEqual([])

  // 2. POST /idp/mappings with { action: "allow", portMin: null, portStart: 8443 } returns 400.
  const badPort = api("POST", "/idp/mappings", {
    connectorId: sampleConnector,
    realmId: sampleRealm,
    groupName: "bad-port-group",
    targetKind: "network-rules",
    targetKey: "",
    enabled: true,
    specTemplate: { action: "allow", portMin: null, portStart: 8443 },
  }, ADMIN)
  expect(badPort.status).toBe(400)

  // 3. DELETE /idp/connectors/:id with paused target policy returns 200, deletes connector/links/mappings, keeps compiled idp-* rules intact.
  const cascadeConn = api("POST", "/idp/connectors", {
    name: "Cascade Test",
    kind: "oidc",
    enabled: true,
  }, ADMIN)
  expect(cascadeConn.status).toBe(200)
  const cascadeLink = api("POST", "/idp/links", {
    connectorId: cascadeConn.body.id,
    nodeId: "n-genesis-1",
    groups: ["cascade-grp"],
    postureState: "compliant",
    userDisabled: false,
  }, ADMIN)
  expect(cascadeLink.status).toBe(200)
  const cascadeMap = api("POST", "/idp/mappings", {
    connectorId: cascadeConn.body.id,
    realmId: sampleRealm,
    groupName: "cascade-grp",
    targetKind: "network-rules",
    targetKey: "",
    enabled: true,
    specTemplate: { action: "allow", proto: 6, portMin: 443, portMax: 443, priority: 100 },
  }, ADMIN)
  expect(cascadeMap.status).toBe(200)
  expect(api("POST", `/idp/mappings/${cascadeMap.body.id}/compile`, {}, ADMIN).status).toBe(200)
  const cascadePol = (api("GET", `/realms/${sampleRealm}/policies`, undefined, ADMIN).body as Array<{
    id: string
    kind: string
    spec: { rules: Array<{ id: string }> }
  }>).find((p) => p.kind === "rules" && p.spec.rules.some((r) => r.id.startsWith(`idp-${cascadeMap.body.id.slice(0, 8)}-`)))!
  expect(cascadePol).toBeDefined()
  expect(api("PUT", `/realms/${sampleRealm}/policies/${cascadePol.id}`, { status: "paused" }, ADMIN).status).toBe(200)
  const delConn = api("DELETE", `/idp/connectors/${cascadeConn.body.id}`, undefined, ADMIN)
  expect(delConn.status).toBe(200)
  expect((api("GET", "/idp/connectors", undefined, ADMIN).body as Array<{ id: string }>).some((c) => c.id === cascadeConn.body.id)).toBe(false)
  expect((api("GET", "/idp/links", undefined, ADMIN, `connectorId=${cascadeConn.body.id}`).body as unknown[]).length).toBe(0)
  expect((api("GET", "/idp/mappings", undefined, ADMIN, `connectorId=${cascadeConn.body.id}`).body as unknown[]).length).toBe(0)
  const cascadePolAfter = api("GET", `/realms/${sampleRealm}/policies/${cascadePol.id}`, undefined, ADMIN).body as {
    spec: { rules: Array<{ id: string }> }
  }
  expect(cascadePolAfter.spec.rules.some((r) => r.id.startsWith(`idp-${cascadeMap.body.id.slice(0, 8)}-`))).toBe(true)

  // 4. POST /realms/office/data/freezes rejects empty bucket & empty suspect (400),
  //    and clearing bucket-scoped freezes yields wormBuckets === 0.
  const freezeCall = fixtureBackendFor(`r2-worm-${randomUUID()}`)
  const fApi = (method: string, path: string, body?: unknown) =>
    freezeCall(method, path, new URLSearchParams(), body, ADMIN) as { status: number; body: unknown }
  const existingFreezes = fApi("GET", "/realms/office/data/freezes").body as Array<{ id: string; bucket: string }>
  for (const f of existingFreezes) {
    expect(fApi("DELETE", `/realms/office/data/freezes/${f.id}`).status).toBe(200)
  }
  const realmFreeze = fApi("POST", "/realms/office/data/freezes", {
    bucket: "",
    reason: "realm-wide hold",
  })
  expect(realmFreeze.status).toBe(400)
  const cluster = fApi("GET", "/data/cluster").body as { wormBuckets: number }
  expect(cluster.wormBuckets).toBe(0)
})
