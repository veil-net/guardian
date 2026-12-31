import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { agentAccountName } from "@/components/console/agent/account-name"
import type { ApiAgentAccountChange, ApiAgentRun, ApiAgentTask, ApiServiceAccount } from "@/lib/guardian/api-types"
import {
  FIXTURE_AGENT_ID,
  FIXTURE_AGENT_NAME,
  SCOPED_MANAGER_SESSION,
  SERVICE_ACCOUNTS,
  SESSION,
} from "@/lib/guardian/fixtures"
import { getNow } from "@/lib/guardian/format"
import { createFixtureAgents } from "@/lib/server/fixture-agent"
import { fixtureBackendFor } from "@/lib/server/fixture-backend"
import { zonedMidnight } from "@/lib/server/fixture-findings"

// The fixture backend itself, not a screen: one project runs it.
test.skip(({ isMobile }) => isMobile, "no screen")

/**
 * The fixtures refuse what the API refuses and answer what it answers
 * (app/AGENTS.md, "The BFF"): the agent's account, its OAuth approval and the
 * findings, held here against the API's services, since every e2e spec of the
 * Agent page runs over them.
 */
type Caller = { role?: string }
const ADMIN: Caller = { role: "admin" }
const SCOPED: Caller = { role: "scoped-manager" }
/** The fixture console's own person, with a manager's role: what their agent holds outgrows them. */
const MANAGER: Caller = { role: "manager" }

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

/**
 * The fixture console's own person's agent alone, covering the realms given
 * (each made long ago), with the runs given, or the seed's: to hold what the
 * seed cannot reach. Asked as its owner, who reads the realms given (null:
 * every realm).
 */
function agentAlone(realms: string[], runs?: ApiAgentRun[]) {
  const unused = () => {
    throw new Error("not asked in this spec")
  }
  const agents = createFixtureAgents({
    accounts: () => SERVICE_ACCOUNTS.filter((s) => s.id === FIXTURE_AGENT_ID),
    create: unused,
    update: unused,
    rotate: unused,
    record: unused,
    realms: () => realms.map((id) => ({ id, createdAt: "2026-09-01T00:00:00Z" })),
    operatedBy: unused,
    me: { username: SESSION.username, subject: SESSION.subject },
    now: getNow(),
    runs,
  })
  return (path: string, query = "", readable: string[] | null = null) => {
    const caller = {
      person: SESSION.username,
      subject: SESSION.subject,
      admin: true,
      readsEveryone: true,
      operates: null,
      readable,
    }
    const answer = agents("GET", path.split("/").filter(Boolean), new URLSearchParams(query), undefined, caller)
    // A fixture answer is read as the API's JSON is, field by field.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return answer as any
  }
}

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
    expect(events.every((e: { actor: string; name: string }) => e.actor === SESSION.username)).toBe(true)
    expect(events.every((e: { actor: string; name: string }) => e.name === FIXTURE_AGENT_NAME)).toBe(true)
    expect(events[0].detail).toEqual({ client: "ChatGPT", linkId: link.id })
    expect(events[1].detail).toMatchObject({ client: "ChatGPT", approved: false })
    expect(events[2].detail).toMatchObject({ client: "ChatGPT", approved: true })
    expect(events[1].error).toBe("r.okafor refused to link ChatGPT.")
  })

  test("a manager's agent is named as the API names it, and an admin's revoked agent is gone", () => {
    const api = backend()
    expect(api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body.account.name).toBe("agent-t.chen")
    const own = api("GET", "/agent/account").body.account
    expect(api("DELETE", `/service-accounts/${own.id}`).status).toBe(204)
    expect(api("GET", "/agent/account").body.account).toBeNull()
  })

  test("an agent's name is the API's `defaultName` of its owner's username", () => {
    expect(agentAccountName("T Chen")).toBe("agent-t-chen")
    expect(agentAccountName("__x")).toBe("agent-x")
    // Cut at 63 characters, where a `.` falls, which a name may not end with.
    const long = agentAccountName(`${"a".repeat(56)}.${"b".repeat(14)}`)
    expect(long).toBe(`agent-${"a".repeat(56)}`)
    expect(long.length).toBeLessThanOrEqual(63)
    expect(agentAccountName("___")).toBe("agent")
    expect(agentAccountName(null)).toBe("agent-agent")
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

  test("an account an admin disabled stays disabled whatever its owner turns on or off", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    api("PATCH", `/service-accounts/${account.id}`, { enabled: false })
    expect(api("PUT", "/agent/account/block", { blockNodes: false }).body.account.enabled).toBe(false)
    expect(api("POST", "/agent/tasks/quantum-safety/off", {}).body.account.enabled).toBe(false)
    expect(api("POST", "/agent/tasks/quantum-safety/on", {}).body.account.enabled).toBe(false)
    expect(api("POST", "/agent/tasks/quantum-safety/off", {}).body.account.enabled).toBe(false)
    const off = api("POST", "/agent/tasks/hunt/off", {}).body as ApiAgentAccountChange
    expect(off.account!.enabled).toBe(false)
    // Disabled by an admin, not paused by its tasks.
    expect(off.pausedByTasks).toBe(false)
    expect(api("POST", "/agent/tasks/hunt/on", {}).body.account.enabled).toBe(false)
    expect(api("POST", "/agent/oauth/preview", request(account.clientId)).status).toBe(400)
  })

  test("an agent its owner's realms took down is not turned on again over a realm they no longer operate", () => {
    const api = backend()
    api("POST", "/agent/tasks/hunt/on", {}, SCOPED)
    api("PATCH", `/realms/lab/members/${SCOPED_MANAGER_SESSION.subject}`, { access: "viewer" })
    const again = api("POST", "/agent/tasks/hunt/on", {}, SCOPED)
    expect(again.status).toBe(400)
    expect(again.body.message).toBe("You operate no realm, so your agent would see none.")
    expect(api("GET", "/agent/account", undefined, SCOPED).body.account.enabled).toBe(false)
    // Made an operator again, the owner turns it on, and the account guardian paused is enabled with it.
    api("PATCH", `/realms/lab/members/${SCOPED_MANAGER_SESSION.subject}`, { access: "operator" })
    const back = api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body as ApiAgentAccountChange
    expect(back.account).toMatchObject({ enabled: true, realmScope: "specific", realmIds: ["lab"] })
  })

  test("taking blocking away is never refused, whatever the owner's role now holds", () => {
    const api = backend()
    api("POST", "/agent/tasks/quantum-safety/on", {})
    api("PUT", "/agent/account/block", { blockNodes: true })
    const on = api("PUT", "/agent/account/block", { blockNodes: true }, MANAGER)
    expect(on.status).toBe(403)
    const off = api("PUT", "/agent/account/block", { blockNodes: false }, MANAGER)
    expect(off.status).toBe(200)
    expect(off.body.account.scopes).not.toContain("node-control:write")
  })

  test("turning a task on refuses the bodies the API refuses", () => {
    const api = backend()
    const loose = api("POST", "/agent/tasks/quantum-safety/on", { realmIds: ["lab"] })
    expect(loose.status).toBe(400)
    expect(loose.body.message).toBe('realmIds may be given only with realmScope "specific".')
    const renamed = api("POST", "/agent/tasks/quantum-safety/on", { name: "agent-other" })
    expect(renamed.status).toBe(400)
    expect(renamed.body.message).toBe("name is given only when the account is made: rename it on Service accounts.")
    expect(api("POST", "/agent/tasks/hunt/on", { realmIds: ["lab"] }, SCOPED).status).toBe(400)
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
    expect(off.pausedByTasks).toBe(true)
    const on = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(on.account!.enabled).toBe(true)
    expect(on.pausedByTasks).toBe(false)
    // Paused by its tasks, then disabled by an admin: the pause is theirs now, so the next task turned on leaves it.
    expect(api("POST", "/agent/tasks/hunt/off", {}).body.pausedByTasks).toBe(true)
    expect(api("PATCH", `/service-accounts/${account.id}`, { enabled: false }).status).toBe(200)
    expect(api("GET", "/agent/account").body.pausedByTasks).toBe(false)
    expect(api("POST", "/agent/tasks/hunt/on", {}).body.account.enabled).toBe(false)
    expect(on.account!.id).toBe(account.id)
  })

  test("a privilege an admin takes off stays off when its task is turned on again, and is named to its owner", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    const without = account.scopes.filter((s) => s !== "flow-records:read")
    expect(api("PATCH", `/service-accounts/${account.id}`, { scopes: without }).status).toBe(200)
    expect(api("GET", "/agent/account").body.withheld).toEqual(["flow-records:read"])
    api("POST", "/agent/tasks/hunt/off", {})
    const on = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(on.account!.scopes).not.toContain("flow-records:read")
    expect(on.account!.scopes).toContain("findings:write")
    expect(on.withheld).toEqual(["flow-records:read"])
    // Given back by an admin, it is the agent's again, and no longer named.
    expect(api("PATCH", `/service-accounts/${account.id}`, { scopes: account.scopes }).status).toBe(200)
    expect(api("GET", "/agent/account").body.withheld).toEqual([])
  })

  test("an admin may not give a person's agent more than its owner may do", () => {
    const api = backend()
    expect(api("POST", "/agent/tasks/hunt/on", {}, SCOPED).status).toBe(200)
    const account = accountNamed(api, agentAccountName(SCOPED_MANAGER_SESSION.username))
    const refused = api("PATCH", `/service-accounts/${account.id}`, { scopes: [...account.scopes, "inventory:write"] })
    expect(refused.status).toBe(409)
    expect(refused.body.message).toBe(
      `${account.name} is ${SCOPED_MANAGER_SESSION.username}'s AI agent, which never holds more than its owner: ${SCOPED_MANAGER_SESSION.username} does not hold inventory:write.`
    )
  })

  test("a task turned on renews an end guardian gave within a month of it, and never an end an admin set", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    // A year off: nothing to renew.
    const far = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(far.account!.expiresAt).toBe(account.expiresAt)
    expect(far.expiryByAdmin).toBe(false)
    // An admin brings its end to ten days off on Service accounts: theirs now, and kept.
    expect(api("PATCH", `/service-accounts/${account.id}`, { expiresInDays: 10 }).status).toBe(200)
    const soon = accountNamed(api, "agent-r.okafor").expiresAt
    expect(api("GET", "/agent/account").body.expiryByAdmin).toBe(true)
    const kept = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(kept.account!.expiresAt).toBe(soon)
    expect(kept.clientSecret).toBeUndefined()
    expect(kept.expiryByAdmin).toBe(true)
  })

  test("a task turned on renews guardian's end near it, and an expired one only with a new secret", () => {
    const DAY = 24 * 60 * 60 * 1000
    /** The fixture console's own person's agent, its account as given, its end guardian's: what a turn-on does. */
    const turnedOn = (over: Partial<ApiServiceAccount>) => {
      let account = { ...SERVICE_ACCOUNTS.find((s) => s.id === FIXTURE_AGENT_ID)!, ...over }
      const rotated: string[] = []
      const unused = () => {
        throw new Error("not asked in this spec")
      }
      const agents = createFixtureAgents({
        accounts: () => [account],
        create: unused,
        update: (_id, change) => (account = { ...account, ...change }),
        rotate: (id) => {
          rotated.push(id)
          return { id, clientId: account.clientId, clientSecret: "gsec_rotated" }
        },
        record: unused,
        realms: () => [{ id: "office", createdAt: "2026-09-01T00:00:00Z" }],
        operatedBy: unused,
        me: { username: SESSION.username, subject: SESSION.subject },
        now: getNow(),
      })
      const caller = {
        person: SESSION.username,
        subject: SESSION.subject,
        admin: true,
        readsEveryone: true,
        operates: null,
        readable: null,
      }
      const change = agents(
        "POST",
        ["agent", "tasks", "hunt", "on"],
        new URLSearchParams(),
        {},
        caller
      ) as unknown as ApiAgentAccountChange
      return { change, rotated, account }
    }
    const year = new Date(getNow() + 365 * DAY).toISOString()

    // Ten days from guardian's end: renewed, its secret still good, so none is made.
    const near = turnedOn({ expiresAt: new Date(getNow() + 10 * DAY).toISOString() })
    expect(near.change.account!.expiresAt).toBe(year)
    expect(near.change.expiryByAdmin).toBe(false)
    expect(near.change.clientSecret).toBeUndefined()
    expect(near.rotated).toEqual([])

    // Expired on guardian's end: renewed with a new secret, answered once, so the old one stays dead.
    const expired = turnedOn({ expiresAt: new Date(getNow() - DAY).toISOString(), expired: true })
    expect(expired.rotated).toEqual([FIXTURE_AGENT_ID])
    expect(expired.change.clientSecret).toBe("gsec_rotated")
    expect(expired.change.account!).toMatchObject({ expiresAt: year, expired: false })
    expect(expired.change.expiryByAdmin).toBe(false)
  })

  test("an admin or its owner enables a person's agent whatever its tasks, and disables it", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    api("POST", "/agent/tasks/hunt/off", {})
    // Every task off paused it; an admin may enable it all the same, and the pause is theirs now.
    expect(api("PATCH", `/service-accounts/${account.id}`, { enabled: true }).body.enabled).toBe(true)
    expect(api("GET", "/agent/account").body).toMatchObject({ account: { enabled: true }, pausedByTasks: false })
    // Its owner, on their Agent page, the same.
    expect(api("PATCH", "/agent/account", { enabled: false }).body).toMatchObject({
      account: { enabled: false },
      pausedByTasks: false,
    })
    expect(api("PATCH", "/agent/account", { enabled: true }).body.account.enabled).toBe(true)
    // A body the API's pipe refuses is a 400 first.
    expect(api("PATCH", "/agent/account", { enabled: true, name: "x" }).status).toBe(400)
    expect(api("PATCH", `/service-accounts/${account.id}`, { enabled: true, name: "x" }).status).toBe(400)
  })

  test("its owner changes its privileges within what they hold, and one they take off stays off", () => {
    const api = backend()
    expect(api("POST", "/agent/tasks/hunt/on", {}, SCOPED).status).toBe(200)
    const view = api("GET", "/agent/account", undefined, SCOPED).body
    expect(view.mayHold).toContain("findings:write")
    expect(view.mayHold).not.toContain("inventory:write")
    const name = SCOPED_MANAGER_SESSION.username
    const refused = api("PATCH", "/agent/account", { scopes: [...view.account.scopes, "inventory:write"] }, SCOPED)
    expect(refused.status).toBe(409)
    expect(refused.body.message).toBe(
      `${view.account.name} is ${name}'s AI agent, which never holds more than its owner: ${name} does not hold inventory:write.`
    )
    const without = (view.account.scopes as string[]).filter((s) => s !== "flow-records:read")
    expect(api("PATCH", "/agent/account", { scopes: without }, SCOPED).body.withheld).toEqual(["flow-records:read"])
    api("POST", "/agent/tasks/hunt/off", {}, SCOPED)
    expect(api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body.account.scopes).not.toContain("flow-records:read")
    // An end its owner sets is theirs as guardian's is: turning a task on renews it as ever.
    expect(api("PATCH", "/agent/account", { expiresInDays: 30 }, SCOPED).body.expiryByAdmin).toBe(false)
  })

  test("its owner revokes it, and the next task turned on makes a new one", () => {
    const api = backend()
    const account = accountNamed(api, "agent-r.okafor")
    const revoked = api("DELETE", "/agent/account").body
    expect(revoked.account).toBeNull()
    expect(revoked.tasks).toEqual({ hunt: false, "quantum-safety": false })
    expect(api("DELETE", "/agent/account").status).toBe(404)
    expect(api("PATCH", "/agent/account", { enabled: true }).status).toBe(404)
    const again = api("POST", "/agent/tasks/hunt/on", {}).body as ApiAgentAccountChange
    expect(again.account!.id).not.toBe(account.id)
  })

  test("a revoked account shows every task off, keeps past check-ins and cadence, has no next run, and turning one off needs no live account", () => {
    const api = backend()
    expect(api("PUT", "/agent/tasks/hunt", { cadenceMinutes: 120 }).status).toBe(200)
    const before = api("GET", "/agent/tasks").body as ApiAgentTask[]
    api("DELETE", `/service-accounts/${accountNamed(api, "agent-r.okafor").id}`)
    const view = api("GET", "/agent/account").body
    expect(view.account).toBeNull()
    expect(view.tasks).toEqual({ hunt: false, "quantum-safety": false })
    expect(view.blockNodes).toBe(false)
    // Matches AgentRunsService.stateOf(): keeps seenRuns and cadenceMinutes, masks enabled/dueBy/behind/state.
    const tasks = api("GET", "/agent/tasks").body as ApiAgentTask[]
    for (const t of tasks) {
      const prev = before.find((b) => b.task === t.task)!
      expect(prev.lastCheckIn).not.toBeNull()
      expect(t).toMatchObject({
        enabled: false,
        cadenceMinutes: prev.cadenceMinutes,
        lastCheckIn: prev.lastCheckIn,
        state: "on-time",
        dueBy: null,
        behind: null,
      })
    }
    expect(tasks.find((t) => t.task === "hunt")!.cadenceMinutes).toBe(120)
    // Matches AgentRunsService.last() / covered(): a revoked agent covers no realms and has no next run.
    expect(api("GET", "/agent/runs/last", undefined, ADMIN, "task=hunt").body).toBeNull()
    const off = api("POST", "/agent/tasks/hunt/off", {})
    expect(off.status).toBe(200)
    expect(off.body.tasks).toEqual({ hunt: false, "quantum-safety": false })

    // A revoked agent with no prior runs reports state "never" and lastCheckIn null.
    const scopedOn = api("POST", "/agent/tasks/hunt/on", {}, SCOPED).body as ApiAgentAccountChange
    expect(api("DELETE", `/service-accounts/${scopedOn.account!.id}`).status).toBe(204)
    const scopedTasks = api("GET", "/agent/tasks", undefined, SCOPED).body as ApiAgentTask[]
    for (const t of scopedTasks) {
      expect(t).toMatchObject({ enabled: false, lastCheckIn: null, state: "never", dueBy: null, behind: null })
    }
    expect(api("GET", "/agent/runs/last", undefined, SCOPED, "task=hunt").body).toBeNull()
  })

  test("a task that is off is never due, and never overdue", () => {
    const api = backend()
    const tasks = () => api("GET", "/agent/tasks").body as ApiAgentTask[]
    const plan = tasks().find((t) => t.task === "quantum-safety")!
    expect(plan.enabled).toBe(false)
    expect(plan.lastCheckIn).not.toBeNull()
    expect(plan).toMatchObject({ state: "on-time", dueBy: null })
    expect(tasks().find((t) => t.task === "hunt")!.dueBy).not.toBeNull()
    api("POST", "/agent/tasks/hunt/off", {})
    expect(tasks().find((t) => t.task === "hunt")).toMatchObject({ state: "on-time", dueBy: null })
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

  test("a change the API's pipe refuses is a 400 before the account is looked up", () => {
    const api = backend()
    const account = accountNamed(api, FIXTURE_AGENT_NAME)
    api("DELETE", `/service-accounts/${account.id}`)
    const renamed = api("PATCH", `/service-accounts/${account.id}`, { name: "x" })
    expect(renamed.status).toBe(400)
    expect(api("PATCH", `/service-accounts/${randomUUID()}`, { name: "x" }).status).toBe(400)
    expect(api("PATCH", `/service-accounts/${account.id}`, { enabled: true }).status).toBe(409)
  })

  test("the next run starts where the realm furthest behind stopped, or one cadence back for a realm never named", () => {
    const api = backend()
    const next = api("GET", "/agent/runs/last", undefined, ADMIN, "task=hunt").body
    const newest = api("GET", "/agent/runs", undefined, ADMIN, "task=hunt&limit=1").body.items[0]
    // Every seeded hunt names every realm, so each was last checked in by the newest, and the tie goes by id.
    expect(next).toMatchObject({ task: "hunt", from: newest.to, behind: "field" })
    expect(next.run).toEqual({ ...newest, gapBefore: undefined })
    const hunt = (api("GET", "/agent/tasks").body as ApiAgentTask[]).find((t) => t.task === "hunt")!
    expect(hunt.behind).toBe(next.behind)
    // Due twice the cadence after it was checked in, not after where its span ended.
    expect(Date.parse(hunt.dueBy!)).toBe(Date.parse(newest.at) + 2 * 60 * 60_000)
    // One realm asked for: its own last check-in.
    const office = api("GET", "/agent/runs/last", undefined, ADMIN, "task=hunt&realm=office").body
    expect(office).toMatchObject({ behind: "office", from: newest.to })
    expect(office.run.id).toBe(newest.id)
    // A realm never named is furthest behind, before every realm checked in, and starts one cadence back; it is
    // due twice the cadence after it was made, later than the others, so the task is due as before.
    expect(api("POST", "/realms", { name: "annex", cidr: "10.40.0.0/24" }).body.id).toBe("annex")
    const annex = api("GET", "/agent/runs/last", undefined, ADMIN, "task=hunt").body
    expect(annex).toMatchObject({ behind: "annex", run: null })
    expect(Math.abs(getNow() - 60 * 60_000 - Date.parse(annex.from))).toBeLessThan(60_000)
    const after = (api("GET", "/agent/tasks").body as ApiAgentTask[]).find((t) => t.task === "hunt")!
    expect(after).toMatchObject({ behind: "annex", dueBy: hunt.dueBy })
    // With no agent, there is no next run; a manager's new one never checked in, so it starts one cadence back.
    expect(api("GET", "/agent/runs/last", undefined, SCOPED, "task=hunt").body).toBeNull()
    api("POST", "/agent/tasks/hunt/on", {}, SCOPED)
    const fresh = api("GET", "/agent/runs/last", undefined, SCOPED, "task=hunt").body
    expect(fresh).toMatchObject({ behind: "lab", run: null })
    expect(Math.abs(getNow() - 60 * 60_000 - Date.parse(fresh.from))).toBeLessThan(60_000)
  })

  test("the realm furthest behind is the one checked in longest ago, whatever its spans, and its run is its newest", () => {
    const top = Math.floor(getNow() / 60_000) * 60_000
    const run = (n: number, minutesAgo: { at: number; from: number; to: number }, realms: string[]): ApiAgentRun => ({
      id: `9b2c0d3e-0000-4000-8000-${String(n).padStart(12, "0")}`,
      task: "hunt",
      at: new Date(top - minutesAgo.at * 60_000).toISOString(),
      from: new Date(top - minutesAgo.from * 60_000).toISOString(),
      to: new Date(top - minutesAgo.to * 60_000).toISOString(),
      realms,
      recordsExamined: 1,
      findingsWritten: 0,
      summary: "Nothing new.",
      accountName: FIXTURE_AGENT_NAME,
    })
    const both = run(1, { at: 60, from: 120, to: 60 }, ["office", "lab"])
    // Checked in last, over a span that ended long before: lab's newest check-in, not where its spans ended.
    const backfill = run(2, { at: 5, from: 600, to: 540 }, ["lab"])
    const ask = agentAlone(["office", "lab"], [both, backfill])
    // Office was checked in longest ago, though lab's newest span ended first; each starts where its latest ended.
    const next = ask("agent/runs/last", "task=hunt")
    expect(next).toMatchObject({ behind: "office", from: both.to })
    expect(next.run).toEqual(both)
    const lab = ask("agent/runs/last", "task=hunt&realm=lab")
    expect(lab).toMatchObject({ behind: "lab", from: both.to })
    expect(lab.run).toEqual(backfill)
    const hunt = (ask("agent/tasks") as ApiAgentTask[]).find((t) => t.task === "hunt")!
    expect(hunt).toMatchObject({ behind: "office", lastCheckIn: backfill })
    expect(Date.parse(hunt.dueBy!)).toBe(Date.parse(both.at) + 2 * 60 * 60_000)
  })

  test("the overdue state counts only the realms the caller sees", () => {
    // Every seeded hunt names every realm: to a reader of every realm the tie goes by id, to a reader of lab it is lab.
    const ask = agentAlone(["g", "office", "field", "lab"])
    expect((ask("agent/tasks") as ApiAgentTask[]).find((t) => t.task === "hunt")!.behind).toBe("field")
    const hunt = (ask("agent/tasks", "", ["lab"]) as ApiAgentTask[]).find((t) => t.task === "hunt")!
    expect(hunt.behind).toBe("lab")
    expect(hunt.lastCheckIn!.realms).toEqual(["lab"])
  })

  test("the next run counts only the realms the caller sees", () => {
    const api = backend()
    api("POST", "/agent/tasks/hunt/on", {}, SCOPED)
    // A realm the caller may not see is refused, and an empty one is no realm id.
    const office = api("GET", "/agent/runs/last", undefined, SCOPED, "task=hunt&realm=office")
    expect(office.status).toBe(403)
    expect(office.body.message).toBe("Realm office is not one you may see.")
    expect(api("GET", "/agent/runs/last", undefined, SCOPED, "task=hunt&realm=").status).toBe(400)
    // Taken off its realm, the owner sees none: the agent, disabled but keeping lab, has no next run they may see.
    api("DELETE", `/realms/lab/members/${SCOPED_MANAGER_SESSION.subject}`)
    const last = api("GET", "/agent/runs/last", undefined, SCOPED, "task=hunt")
    expect(last.status).toBe(200)
    expect(last.body).toBeNull()
  })

  test("routes the API lacks are 404, and what is only the agent's is refused a person", () => {
    const api = backend()
    expect(api("PUT", "/agent/account").status).toBe(404)
    expect(api("DELETE", "/agent/tasks/hunt").status).toBe(404)
    const checkIn = api("POST", "/agent/check-ins", {})
    expect(checkIn.status).toBe(403)
    expect(checkIn.body.message).toBe("A run is checked in by the agent's service account.")
    // A user holds findings:write for their own agent, so passes the role gate, and the route refuses them as a person.
    const user = api("POST", "/agent/check-ins", {}, { role: "user" })
    expect(user.status).toBe(403)
    expect(user.body.message).toBe("A run is checked in by the agent's service account.")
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

  test("a saved probe or refusal query runs again by its kind, which takes its own filters alone", () => {
    const api = backend()
    const queries = api("GET", `/realms/office/findings/${scan}`).body.queries as {
      arguments: Record<string, unknown>
    }[]
    const probes = queries.find((q) => q.arguments.kind === "probes")!.arguments
    const summary = api("POST", "/realms/office/flow-records/summarize", probes).body
    expect(summary.kind).toBe("probes")
    expect(summary.groups[0]).toMatchObject({ key: { prober: "10.20.0.6", process: "python3" } })
    expect(summary.groups[0].probes).toBeGreaterThan(0)
    expect(summary.untrusted).toEqual(["process", "unit", "user"])
    const refused = queries.find((q) => q.arguments.kind === "refusals")!.arguments
    const page = api("POST", "/realms/office/flow-records/search", refused).body
    expect(page.kind).toBe("refusals")
    expect(page.records.map((r: { stage: string }) => r.stage)).toEqual(["introduction"])
    // Their ids are no flow record's, as the API answers them.
    expect(page.records.map((r: { id: string }) => r.id)).toEqual(["refusal:9303"])
    const probeIds = api("POST", "/realms/office/flow-records/search", { kind: "probes", limit: 2 }).body.records
    expect(probeIds.map((r: { id: string }) => r.id)).toEqual(["probe:9101", "probe:9102"])
    expect(page.untrusted).toEqual(["destination", "probeDetail", "payloadSample"])
    // Flows answer their kind too.
    expect(api("POST", "/realms/office/flow-records/search", { process: ["python3"] }).body.kind).toBe("flows")
    // Another kind's filter, grouping or sort is refused, naming what the kind takes, and so is a kind on a comparison.
    const wrong = api("POST", "/realms/office/flow-records/search", { kind: "refusals", process: ["nc"] })
    expect(wrong.status).toBe(400)
    expect(wrong.body.message).toMatch(/^A search of refusals takes no `process` filter/)
    expect(
      api("POST", "/realms/office/flow-records/summarize", { kind: "probes", groupBy: ["stage"] }).body.message
    ).toMatch(/^A summary of probes groups by no `stage`/)
    expect(api("POST", "/realms/office/flow-records/search", { kind: "circuits" }).status).toBe(400)
    expect(
      api("POST", "/realms/office/flow-records/compare", {
        kind: "probes",
        baselineFrom: "2026-12-06T00:00:00Z",
        baselineTo: "2026-12-13T00:00:00Z",
        groupBy: ["process"],
      }).body.message
    ).toBe("property kind should not exist")
  })

  test("a flow query reads outcomes as the API does: a filter, and a summary's grouping, but no comparison's", () => {
    const api = backend()
    const search = (q: object) => api("POST", "/realms/office/flow-records/search", { limit: 500, ...q })
    const refused = search({ outcome: ["refused"] }).body.records as { outcome: string }[]
    expect(refused.length).toBeGreaterThan(0)
    expect(new Set(refused.map((r) => r.outcome))).toEqual(new Set(["refused"]))
    expect(search({ outcome: ["maybe"] }).status).toBe(400)
    const byOutcome = api("POST", "/realms/office/flow-records/summarize", { groupBy: ["outcome"] })
    expect(byOutcome.status).toBe(200)
    expect(byOutcome.body.groups.map((g: { key: { outcome: string } }) => g.key.outcome).sort()).toEqual(
      expect.arrayContaining(["answered", "refused", "unanswered"])
    )
    const compare = { baselineFrom: "2026-12-06T00:00:00Z", baselineTo: "2026-12-13T00:00:00Z" }
    expect(api("POST", "/realms/office/flow-records/compare", { ...compare, groupBy: ["outcome"] }).status).toBe(400)
    expect(
      api("POST", "/realms/office/flow-records/compare", { ...compare, groupBy: ["process"], stage: ["knock"] }).body.message
    ).toBe("property stage should not exist")
    // A comparison takes no time bucket, as it takes no time grouping.
    expect(
      api("POST", "/realms/office/flow-records/compare", { ...compare, groupBy: ["process"], bucket: "1h" }).body.message
    ).toBe("property bucket should not exist")
  })

  test("a probe or refusal query is refused what the API refuses, and answers what it answers", () => {
    const api = backend()
    const search = (q: object) => api("POST", "/realms/office/flow-records/search", q)
    const summarize = (q: object) => api("POST", "/realms/office/flow-records/summarize", q)
    // Another kind's field, by name, with what the kind has.
    expect(search({ kind: "refusals", fields: ["process"] }).body.message).toMatch(
      /^A search of refusals has no `process` field \(its fields: id, nodeId, stage/
    )
    for (const q of [
      { kind: "probes", direction: "sideways" },
      { kind: "probes", prober: "nonsense" },
      { kind: "refusals", sourceAddress: "fe80::1%eth0" },
      { kind: "probes", overflow: "true" },
      { kind: "probes", overflow: null },
      { kind: "refusals", nodes: "n-gateway-1" },
      { kind: "probes", fields: ["procces"] },
    ])
      expect(search(q).status, JSON.stringify(q)).toBe(400)
    // The fixture's own four hours, from a saved query: its clock is its own.
    const { from, to } = (
      api("GET", `/realms/office/findings/${scan}`).body.queries as { arguments: Record<string, unknown> }[]
    ).find((q) => q.arguments.kind === "probes")!.arguments as { from: string; to: string }
    // A host is its own network (/32); a network holds every address under its prefix, octet or not.
    const probers = (prober: string) =>
      (search({ kind: "probes", prober, from, to }).body.records as { prober: string }[]).length
    expect(probers("10.20.0.6/32")).toBe(8)
    expect(probers("10.16.0.0/12")).toBe(8)
    expect(probers("10.32.0.0/12")).toBe(0)
    expect(probers("0.0.0.0/0")).toBe(9)
    expect(search({ kind: "probes", source: "overlay" }).body.records).toEqual([])
    // A search with `fields` answers those, with its id and end.
    const [one] = search({ kind: "probes", fields: ["prober"], limit: 1 }).body.records
    expect(Object.keys(one).sort()).toEqual(["endTime", "id", "prober"])
    // An overflow summary names no ports: its group's most is null, not 0.
    const byProber = summarize({ kind: "probes", from, to, direction: "inbound", groupBy: ["prober"] }).body.groups as {
      key: { prober: string | null }
      targetPorts: number | null
    }[]
    expect(byProber.find((g) => g.key.prober === null)?.targetPorts).toBeNull()
    expect(byProber.find((g) => g.key.prober === "203.0.113.80")?.targetPorts).toBe(1024)
    // A time grouping is a bucket, an hour unless asked: the scan's 8 records, half an hour apart, in 4 or 5.
    const byHour = summarize({ kind: "probes", from, to, direction: "outbound", groupBy: ["time"] }).body.groups
    expect(byHour.length).toBeLessThan(8)
    for (const g of byHour as { key: { time: string } }[]) expect(Date.parse(g.key.time) % 3_600_000).toBe(0)
    // A bucket is one the API names, and null is refused, not read as an hour.
    for (const bucket of ["2h", null])
      expect(summarize({ kind: "probes", from, to, groupBy: ["time"], bucket }).body.message, String(bucket)).toMatch(
        /^bucket must be one of the following values: 1m, 5m, 15m, 1h, 1d$/
      )
    // A null filter is no filter, as the API reads one.
    const all = search({ kind: "probes", from, to }).body.records as { id: string }[]
    for (const f of ["direction", "source", "prober"])
      expect(search({ kind: "probes", from, to, [f]: null }).body.records, f).toEqual(all)
    // Groups that tie go by their key, ascending, null last.
    const byRecords = summarize({ kind: "probes", from, to, groupBy: ["prober"], sort: "records" }).body.groups as {
      key: { prober: string | null }
      records: number
    }[]
    const ties = byRecords.filter((g, i) => i > 0 && byRecords[i - 1].records === g.records)
    expect(ties.length).toBeGreaterThan(0)
    byRecords.forEach((g, i) => {
      const prev = byRecords[i - 1]
      if (!prev || prev.records !== g.records) return
      expect(prev.key.prober === null ? false : g.key.prober === null || prev.key.prober < g.key.prober).toBe(true)
    })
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
    const agentOnly = /^Findings are reported and updated by the agent's service account/
    const report = {
      title: "Port scan",
      summary: "A scan of the office range.",
      severity: "high",
      category: "scanning",
      confidence: "high",
    }
    for (const [path, body] of [
      ["/realms/office/findings", report],
      [`/realms/office/findings/${scan}/updates`, {}],
    ] as const) {
      const refused = api("POST", path, body)
      expect(refused.status).toBe(403)
      expect(refused.body.message).toMatch(agentOnly)
    }
    // A report the API's pipe would refuse is a 400 first, as for anyone.
    const empty = api("POST", "/realms/office/findings", {})
    expect(empty.status).toBe(400)
    expect(empty.body.message).toBe("title must be a string")
    // A user holds findings:write (their agent reports), so passes the role gate, and is refused as no manager.
    const user = api("POST", "/realms/office/findings", report, { role: "user" })
    expect(user.status).toBe(403)
    expect(user.body.message).toBe("Manager access is required for this action.")
  })

  test("coverage marks a node that should report and is silent, and an unknown realm is 404", () => {
    const api = backend()
    const office = api("GET", "/realms/office/flow-records/coverage").body
    expect(office.summary.silent).toBeGreaterThan(0)
    // What a node's capture lost is counted where it observes, and unknown where it does not.
    for (const n of office.nodes) {
      if (n.state === "observing") expect(typeof n.captureLostLastHour).toBe("number")
      else expect(n.captureLostLastHour).toBeNull()
      // Who sends the new records: an observing node's anchor says how each flow went.
      if (n.state === "observing") expect(n.outcomes).toBe(true)
      else expect(n.outcomes).toBeNull()
    }
    // When each last sent a probe summary or a refusal: from the records the realm holds, null where it holds none.
    const at = (name: string) => office.nodes.find((n: { name: string }) => n.name === name)
    expect(at("ws-ops-02").lastProbeAt).not.toBeNull()
    expect(at("gateway-1").lastRefusalAt).not.toBeNull()
    expect(at("ws-ops-02").lastRefusalAt).toBeNull()
    // The metrics store those counts come from, as the API says it.
    expect(office.prometheus).toBe("ok")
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
    const lab = api("GET", "/findings", undefined, SCOPED, "realm=lab").body.items as { id: string }[]
    expect(lab.length).toBeGreaterThan(0)
    api("DELETE", "/realms/lab")
    // Named, an archived realm's findings are an admin's to read, not a manager's.
    expect(api("GET", "/findings", undefined, ADMIN, "realm=lab").body.items.length).toBeGreaterThan(0)
    expect(api("GET", "/findings", undefined, SCOPED, "realm=lab").body.items).toHaveLength(0)
    expect(api("GET", `/realms/lab/findings/${lab[0].id}`, undefined, SCOPED).status).toBe(404)
  })

  test("one who only views a realm reads its findings, and may not decide them or tick a step", () => {
    const api = backend()
    // t.chen is made a viewer of field, which has an open finding.
    const added = api("POST", "/realms/field/members", { subject: SCOPED_MANAGER_SESSION.subject, access: "viewer" })
    expect(added.status).toBe(201)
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

  test("a zone's day starts at its first instant, as the API's: midnight, or later where a change skips midnight", () => {
    // Santiago and Havana skip midnight in spring, Beirut too, east of UTC; London changes at 01:00.
    expect(new Date(zonedMidnight(2026, 8, 6, "America/Santiago")).toISOString()).toBe("2026-09-06T04:00:00.000Z")
    expect(new Date(zonedMidnight(2026, 2, 8, "America/Havana")).toISOString()).toBe("2026-03-08T05:00:00.000Z")
    expect(new Date(zonedMidnight(2026, 2, 29, "Asia/Beirut")).toISOString()).toBe("2026-03-28T22:00:00.000Z")
    expect(new Date(zonedMidnight(2026, 2, 29, "Europe/London")).toISOString()).toBe("2026-03-29T00:00:00.000Z")
    // Santiago's autumn turns 00:00 back to 23:00: the day starts at the 00:00 that stays, as the API's does.
    expect(new Date(zonedMidnight(2026, 3, 5, "America/Santiago")).toISOString()).toBe("2026-04-05T04:00:00.000Z")
  })

  test("a finding answers its latest timeline with how many entries it has", () => {
    const api = backend()
    const detail = api("GET", `/realms/office/findings/${scan}`).body
    expect(detail.timelineTotal).toBe(detail.timeline.length)
  })

  test("its saved query is one the API would save: a window of at most 7 days, and no realmId", () => {
    const api = backend()
    const args = api("GET", `/realms/office/findings/${scan}`).body.queries[0].arguments
    expect(typeof args.from).toBe("string")
    expect(Date.parse(args.to) - Date.parse(args.from)).toBeLessThan(7 * 24 * 3_600_000 + 1)
    expect(args.realmId).toBeUndefined()
    // The fixture fleet's node ids are not the UUIDs the API takes, so the seed names none.
    expect(args.nodes).toBeUndefined()
  })

  test("a request the API's pipes refuse is a 400 before any access or lookup refusal", () => {
    const api = backend()
    // A realm the manager cannot see, and one that does not exist.
    const unseen = api("POST", "/realms/office/flow-records/search", { process: "python3" }, SCOPED)
    expect(unseen.status).toBe(400)
    expect(unseen.body.message).toBe("process must be an array")
    expect(api("POST", "/realms/nope/findings", {}).status).toBe(400)
    expect(api("GET", "/realms/office/findings/not-a-uuid").status).toBe(400)
    // A step's index is checked before the finding is looked up.
    const missing = api("POST", `/realms/office/findings/${randomUUID()}/actions/x/done`, {})
    expect(missing.status).toBe(400)
    expect(missing.body.message).toBe("Validation failed (numeric string is expected)")
  })

  test("one record is asked for by the id a query answered, as the API's pipe reads it", () => {
    const api = backend()
    const id = api("GET", `/realms/office/findings/${scan}`).body.evidence[0].record.id as string
    expect(api("GET", `/realms/office/flow-records/0${id}`).status).toBe(200)
    for (const bad of ["0", "-1", "abc", "1234567890123456"]) {
      const refused = api("GET", `/realms/office/flow-records/${bad}`)
      expect(refused.status).toBe(400)
      expect(refused.body.message).toBe("A flow record id is a whole number of 1 to 15 digits, as a query answered it.")
    }
  })

  test("a search filters by key exchange as by every other name, a list", () => {
    const api = backend()
    expect(api("POST", "/realms/office/flow-records/search", { keyExchange: "x25519" }).status).toBe(400)
    const none = api("POST", "/realms/office/flow-records/search", { keyExchange: ["no-such-group"] }).body
    expect(none.records).toHaveLength(0)
  })

  test("a search answers newest first, as the API sorts it by default, whatever order the evidence was cited in", () => {
    const api = backend()
    const search = (q: Record<string, unknown>) =>
      api("POST", "/realms/office/flow-records/search", { process: ["python3"], ...q }).body.records as {
        id: string
        endTime: string
        bytesToServer?: number
        bytesToClient?: number
      }[]
    const ends = (rs: { endTime: string }[]) => rs.map((r) => Date.parse(r.endTime))
    const desc = ends(search({ limit: 5 }))
    expect(desc).toEqual([...desc].sort((a, b) => b - a))
    // The five newest the realm's records hold, not five of the oldest.
    const all = ends(search({ limit: 200 }))
    expect(desc).toEqual([...all].sort((a, b) => b - a).slice(0, 5))
    const asc = ends(search({ limit: 5, order: "asc" }))
    expect(asc).toEqual([...all].sort((a, b) => a - b).slice(0, 5))
    const bytes = (r: { bytesToServer?: number; bytesToClient?: number }) =>
      (r.bytesToServer ?? 0) + (r.bytesToClient ?? 0)
    const heaviest = search({ limit: 200, sort: "bytes" }).map(bytes)
    expect(heaviest).toEqual([...heaviest].sort((a, b) => b - a))
  })

  test("an update's body, and the unknown fields of any body, are refused as the API's pipes refuse them", () => {
    const api = backend()
    for (const body of [{ note: "" }, { severity: "x" }, { close: "yes" }, { note: "seen again", extra: 1 }]) {
      expect(api("POST", `/realms/office/findings/${scan}/updates`, body).status).toBe(400)
    }
    const stray = api("POST", `/realms/office/findings/${scan}/status`, { status: "resolved", extra: 1 })
    expect(stray.status).toBe(400)
    expect(stray.body.message).toBe("property extra should not exist")
    const report = {
      title: "t",
      summary: "s",
      severity: "low",
      category: "scanning",
      confidence: "high",
    }
    for (const extra of [{ records: ["x"] }, { key: "has space" }, { nodes: ["n-1"] }, { firstSeen: "yesterday" }]) {
      expect(api("POST", "/realms/office/findings", { ...report, ...extra }).status).toBe(400)
    }
    // A time validator's strict ISO 8601 takes passes the pipe, and a person is then refused: 403, not 400.
    for (const firstSeen of ["2026-12-01", "2026-12-01 10:00Z", "2026-12-01T10:00:00.5z", "2026-W48-2"]) {
      expect(api("POST", "/realms/office/findings", { ...report, firstSeen }).status).toBe(403)
    }
    // One that does not exist is refused by the pipe.
    expect(api("POST", "/realms/office/findings", { ...report, lastSeen: "2026-02-30T10:00:00Z" }).status).toBe(400)
    // A null note is no note, as `@IsOptional()` reads it.
    expect(api("POST", `/realms/office/findings/${scan}/status`, { status: "resolved", note: null }).status).toBe(200)
  })

  test("a finding's evidence reads oldest first, as the API orders it", () => {
    const api = backend()
    const added = (api("GET", `/realms/office/findings/${scan}`).body.evidence as { addedAt: string }[]).map(
      (e) => e.addedAt
    )
    expect(added).toEqual([...added].sort())
  })

  test("a summary from a given time counts its first day from that time", () => {
    const api = backend()
    const opened = (api("GET", "/findings", undefined, ADMIN, "limit=200").body.items as { createdAt: string }[])
      .map((f) => Date.parse(f.createdAt))
      .sort((x, y) => y - x)[0]
    // A minute after the newest finding was made: it falls before the summary, on no day.
    const from = new Date(opened + 60_000).toISOString()
    const zoned = api("GET", "/findings/summary", undefined, ADMIN, `from=${from}&tz=Europe/London&days=2`).body
    expect(zoned.from).toBe(from)
    const day0 = Object.values(zoned.perDay[0] as Record<string, number>).reduce((n, v) => n + v, 0)
    const plain = api("GET", "/findings/summary", undefined, ADMIN, `from=${from}&days=2`).body
    expect(day0).toBe(Object.values(plain.perDay[0] as Record<string, number>).reduce((n, v) => n + v, 0))
  })

  test("the list refuses a cursor the API would not have made", () => {
    const api = backend()
    for (const forged of [
      "2026-12-13|x",
      `2026-12-13|${randomUUID()}`,
      "not a date|00000000-0000-4000-8000-000000000000",
    ])
      expect(
        api("GET", "/findings", undefined, ADMIN, `cursor=${Buffer.from(forged).toString("base64url")}`).status
      ).toBe(400)
  })

  test("a finding that follows a closed one says so where it was reported", () => {
    const api = backend()
    const later = (
      api("GET", "/findings", undefined, ADMIN, "limit=200").body.items as { id: string; previousId: string | null }[]
    ).find((f) => f.previousId)!
    const reported = api("GET", `/realms/office/findings/${later.id}`).body.timeline[0]
    expect(reported).toMatchObject({ action: "reported", details: { previousId: later.previousId } })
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
