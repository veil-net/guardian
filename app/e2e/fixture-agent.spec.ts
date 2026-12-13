import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import type { ApiAgentAccountChange, ApiServiceAccount } from "@/lib/guardian/api-types"
import { SCOPED_MANAGER_SESSION } from "@/lib/guardian/fixtures"
import { fixtureBackendFor } from "@/lib/server/fixture-backend"

// The fixture backend itself, not a screen: one project runs it.
test.skip(({ isMobile }) => isMobile, "no screen")

/**
 * The fixtures refuse what the API refuses and answer what it answers
 * (app/CLAUDE.md, "The BFF"): the agent's account, its OAuth approval and the
 * findings, held here against the API's services, since every e2e spec of the
 * Agent page runs over them.
 */
type Caller = { role?: string }
const ADMIN: Caller = { role: "admin" }
const SCOPED: Caller = { role: "scoped-manager" }

function backend() {
  const call = fixtureBackendFor(`spec-${randomUUID()}`)
  return (method: string, path: string, body?: unknown, caller: Caller = ADMIN, query = "") =>
    // A fixture answer is read as the API's JSON is, field by field.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    call(method, path, new URLSearchParams(query), body, caller) as { status: number; body: any }
}

/** A whole authorization request for a client id, PKCE and all. */
const request = (clientId: string, redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect") => ({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirectUri,
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
  state: "s1",
})

const accountNamed = (api: ReturnType<typeof backend>, name: string) =>
  (api("GET", "/service-accounts").body.serviceAccounts as ApiServiceAccount[]).find(
    (s) => s.name === name && !s.revoked
  )!

test.describe("the agent's OAuth approval", () => {
  test("follows the return addresses Setup lists, not a fixed list", () => {
    const api = backend()
    const clientId = api("GET", "/agent/account").body.account.clientId
    expect(api("PUT", "/agent/account/redirects", { redirectUris: ["https://example.test/cb"] }).status).toBe(200)
    const chatgpt = api("POST", "/agent/oauth/preview", request(clientId))
    expect(chatgpt.status).toBe(400)
    expect(chatgpt.body.error).toBe("invalid_redirect_uri")
    expect(api("POST", "/agent/oauth/preview", request(clientId, "https://example.test/cb")).status).toBe(200)
  })

  test("links a manager's own agent, and only its owner may approve it", () => {
    const api = backend()
    const on = api("POST", "/agent/tasks/hunt/on", {}, SCOPED)
    expect(on.status).toBe(200)
    const clientId = (on.body as ApiAgentAccountChange).account!.clientId
    const preview = api("POST", "/agent/oauth/preview", request(clientId), SCOPED)
    expect(preview.status).toBe(200)
    expect(preview.body.agent.ownerName).toBe(SCOPED_MANAGER_SESSION.username)
    const other = api("POST", "/agent/oauth/preview", request(clientId), ADMIN)
    expect(other.status).toBe(403)
    expect(other.body.message).toBe("This agent is t.chen's: only they can link it.")
  })

  test("an answer and an unlink are recorded under the owner, naming the client", () => {
    const api = backend()
    const clientId = api("GET", "/agent/account").body.account.clientId
    api("POST", "/agent/oauth/approve", { ...request(clientId), approve: true })
    api("POST", "/agent/oauth/approve", { ...request(clientId), approve: false })
    const link = api("GET", "/agent/account/links").body[0]
    expect(api("DELETE", `/agent/account/links/${link.id}`).status).toBe(204)
    const events = api("GET", "/service-accounts/events").body.items
    expect(events.map((e: { action: string; outcome: string }) => [e.action, e.outcome])).toEqual([
      ["unlinked", "done"],
      ["linked", "failed"],
      ["linked", "done"],
    ])
    expect(events[0].detail).toEqual({ client: "ChatGPT", linkId: link.id })
    expect(events[1].detail.client).toBe("ChatGPT")
    expect(events[1].error).toBe("r.okafor refused to link ChatGPT.")
  })

  test("a manager's agent is named as the API names it, and an admin's revoked agent starts over", () => {
    const api = backend()
    expect(api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body.account.name).toBe("agent-t.chen")
    const own = api("GET", "/agent/account").body.account
    expect(api("DELETE", `/service-accounts/${own.id}`).status).toBe(204)
    expect(api("GET", "/agent/account").body.account).toBeNull()
  })

  test("an agent follows its owner down: no realm operated, and it is disabled with every task off", () => {
    const api = backend()
    const made = api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body as ApiAgentAccountChange
    expect(made.account!.realmIds).toEqual(["lab"])
    api("PATCH", `/realms/lab/members/${SCOPED_MANAGER_SESSION.subject}`, { access: "viewer" })
    const after = api("GET", "/agent/account", undefined, SCOPED).body
    expect(after.account.enabled).toBe(false)
    expect(after.tasks).toEqual({ hunt: false, "quantum-safety": false })
  })

  test("refuses a disabled agent account, with the API's body", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    expect(api("PATCH", `/service-accounts/${account.id}`, { enabled: false }).status).toBe(200)
    const refused = api("POST", "/agent/oauth/preview", request(account.clientId))
    expect(refused.status).toBe(400)
    expect(refused.body).toEqual({ error: "invalid_client", message: "agent-r.okafor is disabled or expired." })
  })
})

test.describe("the agent's account", () => {
  test("a remade account never takes another's id or client id", () => {
    const api = backend()
    api("GET", "/agent/account", undefined, SCOPED)
    const tchen = (api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body as ApiAgentAccountChange).account!
    const okafor = accountNamed(api, "agent-r.okafor")
    expect(api("DELETE", `/service-accounts/${okafor.id}`).status).toBe(204)
    const remade = (api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange).account!
    expect(remade.id).not.toBe(tchen.id)
    expect(remade.clientId).not.toBe(tchen.clientId)
    expect(api("GET", "/agent/account", undefined, SCOPED).body.account.name).toBe("agent-t.chen")
  })

  test("a remade account starts afresh: no task of the old one's, no blocking unless asked", () => {
    const api = backend()
    api("POST", "/agent/tasks/quantum-safety/on", {})
    api("PUT", "/agent/account/block", { blockNodes: true })
    api("DELETE", `/service-accounts/${accountNamed(api, "agent-r.okafor").id}`)
    const made = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(made.tasks).toEqual({ hunt: true, "quantum-safety": false })
    expect(made.blockNodes).toBe(false)
    expect(made.account!.scopes).not.toContain("node-control:write")
    expect(made.account!.scopes).not.toContain("inventory:write")
  })

  test("turning a task off takes only what it alone needed, and the last one off disables the account", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    api("PATCH", `/service-accounts/${account.id}`, { scopes: [...account.scopes, "audit-logs:read"] })
    const off = api("POST", "/agent/tasks/hunt/off", {}).body as ApiAgentAccountChange
    expect(off.account!.scopes).toContain("audit-logs:read")
    expect(off.account!.scopes).not.toContain("findings:write")
    expect(off.account!.enabled).toBe(false)
    const on = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(on.account!.enabled).toBe(true)
    expect(on.account!.id).toBe(account.id)
  })

  test("a revoked account's tasks still read as set, and turning one off needs no live account", () => {
    const api = backend()
    api("DELETE", `/service-accounts/${accountNamed(api, "agent-r.okafor").id}`)
    const view = api("GET", "/agent/account").body
    expect(view.account).toBeNull()
    expect(view.tasks.hunt).toBe(true)
    expect(api("POST", "/agent/tasks/hunt/off", {}).status).toBe(200)
  })

  test("refuses a manager who operates no realm, and a return address the API refuses", () => {
    const api = backend()
    api("DELETE", `/realms/lab/members/${SCOPED_MANAGER_SESSION.subject}`)
    const none = api("POST", "/agent/tasks/hunt/on", {}, SCOPED)
    expect(none.status).toBe(400)
    expect(none.body.message).toBe("You operate no realm, so your agent would see none.")
    const fragment = api("PUT", "/agent/account/redirects", { redirectUris: ["https://x.example/cb#a"] })
    expect(fragment.status).toBe(400)
    expect(api("PUT", "/agent/account/redirects", {}).status).toBe(400)
  })

  test("runs come a page at a time, as every log does, and a gap follows the cadence", () => {
    const api = backend()
    const page = api("GET", "/agent/runs", undefined, ADMIN, "task=hunt&limit=5").body
    expect(page.items).toHaveLength(5)
    expect(typeof page.next).toBe("string")
    const all = api("GET", "/agent/runs", undefined, ADMIN, "task=hunt&limit=200").body.items
    expect(all.some((r: { gapBefore: boolean }) => r.gapBefore)).toBe(true)
    api("PUT", "/agent/tasks/hunt", { cadenceMinutes: 180 })
    const slower = api("GET", "/agent/runs", undefined, ADMIN, "task=hunt&limit=200").body.items
    expect(slower.some((r: { gapBefore: boolean }) => r.gapBefore)).toBe(false)
  })

  test("routes the API lacks are 404, and what is only the agent's is refused a person", () => {
    const api = backend()
    expect(api("DELETE", "/agent/account").status).toBe(404)
    expect(api("DELETE", "/agent/tasks/hunt").status).toBe(404)
    const checkIn = api("POST", "/agent/check-ins", {})
    expect(checkIn.status).toBe(403)
    expect(checkIn.body.message).toBe("A run is checked in by the agent's service account.")
    expect(api("POST", "/agent/check-ins", {}, { role: "user" }).status).toBe(403)
  })
})

test.describe("the agent's findings", () => {
  const scan = "7a1c2a5e-0000-4000-8000-000000000001"

  test("a timeline reads oldest first, and a person's change is added at its end", () => {
    const api = backend()
    expect(api("GET", `/realms/office/findings/${scan}`).body.timeline[0].action).toBe("reported")
    api("POST", `/realms/office/findings/${scan}/status`, { status: "acknowledged" })
    const timeline = api("GET", `/realms/office/findings/${scan}`).body.timeline
    expect(timeline.at(-1)).toMatchObject({ action: "status", details: { to: "acknowledged" } })
  })

  test("a settled finding's timeline says who settled it", () => {
    const api = backend()
    const resolved = api("GET", "/realms/office/findings/7a1c2a5e-0000-4000-8000-000000000005").body
    expect(resolved.timeline.at(-1)).toMatchObject({ action: "status", actor: "person", details: { to: "resolved" } })
  })

  test("its saved query runs again as the agent ran it, names as lists", () => {
    const api = backend()
    const query = api("GET", `/realms/office/findings/${scan}`).body.queries[0]
    expect(query.arguments.process).toEqual(["python3"])
    const rerun = api("POST", "/realms/office/flow-records/search", query.arguments)
    expect(rerun.body.records.length).toBeGreaterThan(0)
    expect(api("POST", "/realms/office/flow-records/search", { process: "python3" }).status).toBe(400)
  })

  test("the list refuses what the API refuses, and pages without repeats", () => {
    const api = backend()
    for (const q of ["limit=-1", "limit=0", "severity=bogus", "cursor=Zm9yZ2Vk"])
      expect(api("GET", "/findings", undefined, ADMIN, q).status).toBe(400)
    expect(api("GET", "/findings/summary", undefined, ADMIN, "from=x").status).toBe(400)
    expect(api("GET", "/findings/summary", undefined, ADMIN, "days=91").status).toBe(400)
    const seen: string[] = []
    let next: string | null = ""
    while (next !== null) {
      const page: { items: { id: string }[]; next: string | null } = api(
        "GET",
        "/findings",
        undefined,
        ADMIN,
        `limit=2${next ? `&cursor=${next}` : ""}`
      ).body
      seen.push(...page.items.map((f) => f.id))
      next = page.next
    }
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.length).toBe(api("GET", "/findings", undefined, ADMIN, "limit=200").body.items.length)
  })

  test("a person may not report or update a finding: the agent does", () => {
    const api = backend()
    expect(api("POST", "/realms/office/findings", {}).status).toBe(403)
    expect(api("POST", `/realms/office/findings/${scan}/updates`, {}).status).toBe(403)
  })

  test("coverage marks a node that should report and is silent, and an unknown realm is 404", () => {
    const api = backend()
    const office = api("GET", "/realms/office/flow-records/coverage").body
    expect(office.summary.silent).toBeGreaterThan(0)
    // What a node's capture lost is counted where it observes, and unknown where it does not.
    for (const n of office.nodes) {
      if (n.state === "observing") expect(typeof n.captureLostLastHour).toBe("number")
      else expect(n.captureLostLastHour).toBeNull()
    }
    expect(api("GET", "/realms/nope/flow-records/coverage").status).toBe(404)
  })

  test("one cited record is answered by id", () => {
    const api = backend()
    const record = api("GET", `/realms/office/findings/${scan}`).body.evidence[0].record
    const one = api("GET", `/realms/office/flow-records/${record.id}`)
    expect(one.status).toBe(200)
    expect(one.body.nodeName).toBe("ws-ops-02")
  })

  test("a viewer of a realm may search its records; a manager reads no archived realm's findings", () => {
    const api = backend()
    api("PATCH", `/realms/lab/members/${SCOPED_MANAGER_SESSION.subject}`, { access: "viewer" })
    expect(api("POST", "/realms/lab/flow-records/search", { process: ["rsync"] }, SCOPED).status).toBe(200)
    expect(api("GET", "/findings", undefined, SCOPED).body.items.length).toBeGreaterThan(0)
    api("DELETE", "/realms/lab")
    const left = api("GET", "/findings", undefined, SCOPED).body.items as { realmId: string }[]
    expect(left.filter((f) => f.realmId === "lab")).toHaveLength(0)
  })

  test("one who only views a realm reads its findings, and may not decide them or tick a step", () => {
    const api = backend()
    // t.chen views field, which has an open finding.
    const open = (api("GET", "/findings", undefined, SCOPED).body.items as { id: string; realmId: string }[]).find(
      (f) => f.realmId === "field"
    )!
    expect(api("GET", `/realms/field/findings/${open.id}`, undefined, SCOPED).status).toBe(200)
    for (const [path, body] of [
      [`/realms/field/findings/${open.id}/status`, { status: "acknowledged" }],
      [`/realms/field/findings/${open.id}/actions/0/done`, {}],
    ] as const) {
      const refused = api("POST", path, body, SCOPED)
      expect(refused.status).toBe(403)
      expect(refused.body.message).toBe("Operator access on this sub-realm is required.")
    }
  })

  test("a finding that follows a closed one of the same key names it", () => {
    const api = backend()
    const items = api("GET", "/findings", undefined, ADMIN, "limit=200").body.items as {
      id: string
      key: string
      previousId: string | null
    }[]
    const later = items.find((f) => f.previousId)!
    const earlier = items.find((f) => f.id === later.previousId)!
    expect(earlier.key).toBe(later.key)
  })

  test("its summary query runs again, grouped as it was", () => {
    const api = backend()
    const query = api("GET", `/realms/office/findings/${scan}`).body.queries.find(
      (q: { tool: string }) => q.tool === "summarize_flow_records"
    )
    const rerun = api("POST", "/realms/office/flow-records/summarize", query.arguments)
    expect(rerun.status).toBe(200)
    expect(rerun.body.groups.length).toBeGreaterThan(0)
  })

  test("an archived realm's findings leave the list and the open counts, and stay readable by naming it", () => {
    const api = backend()
    const fieldFindings = () =>
      (api("GET", "/findings").body.items as { realmId: string }[]).filter((f) => f.realmId === "field").length
    const openCount = () =>
      Object.values(api("GET", "/findings/summary").body.open as Record<string, number>).reduce((n, v) => n + v, 0)
    expect(fieldFindings()).toBeGreaterThan(0)
    const before = openCount()
    const named = api("GET", "/findings", undefined, ADMIN, "realm=field").body.items.length
    api("DELETE", "/realms/field")
    expect(fieldFindings()).toBe(0)
    expect(api("GET", "/findings", undefined, ADMIN, "realm=field").body.items).toHaveLength(named)
    expect(openCount()).toBeLessThan(before)
  })

  test("the summary's days run midnight to midnight in the reader's zone, and refuse a zone that is none", () => {
    const api = backend()
    const zoned = api("GET", "/findings/summary", undefined, ADMIN, "tz=Pacific/Auckland&days=7").body
    const hours = new Intl.DateTimeFormat("en-US", {
      timeZone: "Pacific/Auckland",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(zoned.from))
    expect(hours).toBe("00:00")
    expect(zoned.perDay).toHaveLength(7)
    expect(api("GET", "/findings/summary", undefined, ADMIN, "tz=Mars/Olympus").status).toBe(400)
  })

  test("a finding answers its latest timeline with how many entries it has", () => {
    const api = backend()
    const detail = api("GET", `/realms/office/findings/${scan}`).body
    expect(detail.timelineTotal).toBe(detail.timeline.length)
  })

  test("its saved query is one the API would save: a window of at most 7 days, no realmId, no node it cannot read", () => {
    const api = backend()
    const args = api("GET", `/realms/office/findings/${scan}`).body.queries[0].arguments
    expect(typeof args.from).toBe("string")
    expect(Date.parse(args.to) - Date.parse(args.from)).toBeLessThan(7 * 24 * 3_600_000 + 1)
    expect(args.realmId).toBeUndefined()
    for (const node of args.nodes ?? [])
      expect(node).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  test("a summary marks its untrusted group keys, a search its untrusted fields, and groups as asked", () => {
    const api = backend()
    const summary = api("POST", "/realms/office/flow-records/summarize", { groupBy: ["serverName"] }).body
    expect(summary.untrusted).toEqual(["process", "unit", "user", "serverName"])
    expect(summary.groups.length).toBeGreaterThan(1)
    expect(api("POST", "/realms/office/flow-records/search", {}).body.untrusted).toContain("group")
  })
})

test("the agent's plan lists its steps in its order, as the API keeps them", () => {
  const api = backend()
  const plan = api("GET", "/realms/field/inventory/plan/agent").body.plan
  const orders = plan.steps.map((s: { order: number }) => s.order)
  expect(orders).toEqual([...orders].sort((a: number, b: number) => a - b))
})

test("a report asked for the computed figures alone carries no agent sections, and another value is refused", () => {
  const api = backend()
  expect(api("GET", "/inventory/report").body.narrative).not.toBeNull()
  expect(api("GET", "/inventory/report", undefined, ADMIN, "narrative=none").body.narrative).toBeNull()
  expect(api("GET", "/realms/field/inventory/report", undefined, ADMIN, "narrative=none").body.narrative).toBeNull()
  expect(api("GET", "/inventory/report", undefined, ADMIN, "narrative=all").status).toBe(400)
})
