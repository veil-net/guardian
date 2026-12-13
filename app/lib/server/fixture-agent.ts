import type {
  AgentTask,
  ApiAgentAccount,
  ApiAgentLink,
  ApiAgentRun,
  ApiAgentTask,
  ApiAuthorizeRequest,
  ApiLinkPreview,
  ApiLinkRefusal,
  ApiServiceAccount,
} from "@/lib/guardian/api-types"
import { FIXTURE_AGENT_ID } from "@/lib/guardian/fixtures"
import { getNow } from "@/lib/guardian/format"
import type { ServiceAccountScope } from "@/lib/guardian/types"

/** Where the fixture agent's clients may be sent back: the API's defaults (`DEFAULT_AGENT_REDIRECTS`). */
export const FIXTURE_AGENT_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
]

/** The address the fixtures are guardian at: the OAuth issuer. */
const ISSUER = "https://guardian.example.gov"

export class AgentRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: Record<string, unknown>
  ) {
    super(message)
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

/** As the API matches a return address: exactly, or a loopback one on any port. */
function registered(allowed: readonly string[], requested: string): boolean {
  if (allowed.includes(requested)) return true
  let want: URL
  try {
    want = new URL(requested)
  } catch {
    return false
  }
  if (want.protocol !== "http:" || !LOOPBACK.has(want.hostname)) return false
  return allowed.some((uri) => {
    try {
      const have = new URL(uri)
      return (
        have.protocol === "http:" &&
        have.hostname === want.hostname &&
        have.pathname === want.pathname &&
        have.search === want.search
      )
    } catch {
      return false
    }
  })
}

function clientOf(redirectUri: string): string {
  const { hostname, protocol } = new URL(redirectUri)
  if (hostname === "claude.ai" || hostname === "claude.com") return "Claude"
  if (hostname === "chatgpt.com") return "ChatGPT"
  if (protocol === "http:" && LOOPBACK.has(hostname)) return "A desktop client"
  return hostname
}

/**
 * The fixture person's agent, as the API's `AgentLinksService` answers the
 * approval page: the client must be the agent's, the return address one of
 * its, the request whole, and the caller its owner (the fixture console's
 * own person: the role policy is the fixture backend's `ALLOWED`).
 */
export function createFixtureAgent(account: () => ApiServiceAccount | undefined, owner: () => string) {
  const back = (redirectUri: string, state: string | undefined, answer: Record<string, string>) => {
    const url = new URL(redirectUri)
    for (const [k, v] of Object.entries(answer)) url.searchParams.set(k, v)
    if (state !== undefined) url.searchParams.set("state", state)
    url.searchParams.set("iss", ISSUER)
    return url.toString()
  }
  const check = (r: ApiAuthorizeRequest) => {
    const sa = account()
    if (!sa || sa.clientId !== r.client_id) {
      throw new AgentRefusal(400, `${r.client_id} is not a linked agent's client id: copy it from your Agent page.`, {
        error: "invalid_client",
      })
    }
    if (!registered(FIXTURE_AGENT_REDIRECTS, r.redirect_uri)) {
      throw new AgentRefusal(
        400,
        `${r.redirect_uri} is not a return address of this agent: add it on your Agent page.`,
        {
          error: "invalid_redirect_uri",
        }
      )
    }
    return sa
  }
  const refusal = (r: ApiAuthorizeRequest): ApiLinkRefusal | null => {
    const refuse = (error: ApiLinkRefusal["error"], errorDescription: string): ApiLinkRefusal => ({
      error,
      errorDescription,
      redirectTo: back(r.redirect_uri, r.state, {
        error,
        error_description: errorDescription,
      }),
    })
    if (r.response_type !== "code") return refuse("unsupported_response_type", "Only response_type=code is supported.")
    if (r.code_challenge_method !== "S256")
      return refuse("invalid_request", "PKCE is required, with code_challenge_method=S256.")
    if (!r.code_challenge || !/^[A-Za-z0-9_-]{43}$/.test(r.code_challenge)) {
      return refuse("invalid_request", "code_challenge must be the 43-character S256 of a verifier.")
    }
    if (r.resource !== undefined && r.resource !== `${ISSUER}/mcp`)
      return refuse("invalid_target", `resource must be ${ISSUER}/mcp.`)
    return null
  }

  return (method: string, parts: string[], body: unknown, isOwner: boolean): unknown => {
    const [, what, which] = parts
    if (method !== "POST" || what !== "oauth") return undefined
    const r = (body ?? {}) as ApiAuthorizeRequest & { approve?: boolean }
    const sa = check(r)
    if (!isOwner) throw new AgentRefusal(403, `This agent is ${owner()}'s: only they can link it.`)
    const refused = refusal(r)
    if (which === "preview") {
      if (refused) return refused
      const preview: ApiLinkPreview = {
        agent: {
          name: sa.name,
          clientId: sa.clientId,
          ownerName: owner(),
          scopes: sa.scopes,
          realmScope: sa.realmScope,
          realmIds: sa.realmIds,
        },
        client: clientOf(r.redirect_uri),
        redirectUri: r.redirect_uri,
      }
      return preview
    }
    if (which === "approve") {
      if (refused) return { redirectTo: refused.redirectTo }
      return {
        redirectTo: r.approve
          ? back(r.redirect_uri, r.state, {
              code: "fixture-code-0123456789abcdefghijklmnopqrstu",
            })
          : back(r.redirect_uri, r.state, {
              error: "access_denied",
              error_description: `${owner()} did not link the agent.`,
            }),
      }
    }
    return undefined
  }
}

const BASE_SCOPES: ServiceAccountScope[] = ["realms:read", "nodes:read", "telemetry:read", "inventory:read"]
const TASK_SCOPES: Record<AgentTask, ServiceAccountScope[]> = {
  hunt: ["flow-records:read", "findings:write"],
  "quantum-safety": ["inventory:write"],
}
const DEFAULT_CADENCE: Record<AgentTask, number> = { hunt: 60, "quantum-safety": 7 * 24 * 60 }
const TASKS: AgentTask[] = ["hunt", "quantum-safety"]

/** What the agent's tasks and switch need, each write without its read (`scopesAfter`). */
function scopesFor(tasks: Record<AgentTask, boolean>, block: boolean): ServiceAccountScope[] {
  const want = new Set<ServiceAccountScope>(BASE_SCOPES)
  for (const t of TASKS) if (tasks[t]) for (const s of TASK_SCOPES[t]) want.add(s)
  if (block) want.add("node-control:write")
  return [...want].filter((s) => !(s.endsWith(":read") && want.has(s.replace(/:read$/, ":write") as ServiceAccountScope)))
}

interface AgentState {
  ownerName: string
  saId: string | null
  tasks: Record<AgentTask, { enabled: boolean; cadenceMinutes: number }>
  blockNodes: boolean
  redirectUris: string[]
  links: ApiAgentLink[]
  runs: ApiAgentRun[]
}

/** r.okafor's agent's runs: hourly hunts with a three-hour gap overnight, and a weekly plan. */
function seedRuns(now: number, accountName: string): ApiAgentRun[] {
  const HOUR = 3_600_000
  const top = Math.floor(now / HOUR) * HOUR
  const runs: ApiAgentRun[] = []
  for (let h = 0; h < 30; h++) {
    if (h >= 6 && h <= 8) continue
    const to = top - h * HOUR
    const at = to + 46 * 60_000 - (to + 46 * 60_000 > now ? HOUR : 0)
    const scan = h <= 3
    runs.push({
      id: `9b2c0d3e-0000-4000-8000-${String(h).padStart(12, "0")}`,
      task: "hunt",
      at: new Date(at).toISOString(),
      from: new Date(at - 46 * 60_000 - HOUR).toISOString(),
      to: new Date(at - 46 * 60_000).toISOString(),
      realms: ["g", "office", "field", "lab"],
      recordsExamined: 29_000 + ((h * 7919) % 13_000),
      findingsWritten: scan ? 1 : h === 7 ? 1 : 0,
      summary: scan
        ? h === 3
          ? "New: port scan of 10.20.0.0/24 from ws-ops-02 (python3, svc-backup)."
          : "Scan from ws-ops-02 continues; added its records to the open finding."
        : h === 5
          ? "New: SSH sessions from gateway-1 to office workstations."
          : h === 9
            ? "Nothing new. Closed the nightly backup from bench-2 as benign."
            : "Nothing new.",
      accountName,
      // As the API marks it: the check-in before this one came more than two cadences earlier.
      ...(h === 5 ? { gapBefore: true } : {}),
    })
  }
  runs.push({
    id: "9b2c0d3e-0000-4000-8000-0000000009f1",
    task: "quantum-safety",
    at: new Date(now - 4 * 24 * HOUR).toISOString(),
    from: new Date(now - 11 * 24 * HOUR).toISOString(),
    to: new Date(now - 4 * 24 * HOUR).toISOString(),
    realms: ["g", "office", "field", "lab"],
    recordsExamined: 74,
    findingsWritten: 0,
    summary: "Published the plan (12 steps annotated) and the report's narrative.",
    accountName,
  })
  return runs.sort((x, y) => y.at.localeCompare(x.at))
}

/**
 * Each person's agent, as the API's `AgentAccountService` and
 * `AgentRunsService` answer them: the fixture console's own person, who has
 * one hunting already, and the manager of some realms, who has none yet.
 * The role policy is the fixture backend's `ALLOWED`; what a role may give
 * its agent is held here, as `capped` holds it.
 */
export function createFixtureAgents(opts: {
  accounts: () => ApiServiceAccount[]
  setAccounts: (next: ApiServiceAccount[]) => void
  me: string
  now: number
}) {
  const own = opts.accounts().find((s) => s.id === FIXTURE_AGENT_ID)
  const states = new Map<string, AgentState>([
    [
      opts.me,
      {
        ownerName: opts.me,
        saId: FIXTURE_AGENT_ID,
        tasks: {
          hunt: { enabled: true, cadenceMinutes: DEFAULT_CADENCE.hunt },
          "quantum-safety": { enabled: false, cadenceMinutes: DEFAULT_CADENCE["quantum-safety"] },
        },
        blockNodes: false,
        redirectUris: [...FIXTURE_AGENT_REDIRECTS],
        links: [
          {
            id: "6d2e1f40-0000-4000-8000-0000000000c1",
            client: "ChatGPT",
            redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
            createdAt: new Date(opts.now - 11.5 * 3_600_000).toISOString(),
            usedAt: new Date(opts.now - 2 * 60_000).toISOString(),
          },
        ],
        runs: seedRuns(opts.now, own?.name ?? "agent-r.okafor"),
      },
    ],
  ])
  const stateOf = (person: string) => {
    let s = states.get(person)
    if (!s) {
      s = {
        ownerName: person,
        saId: null,
        tasks: {
          hunt: { enabled: false, cadenceMinutes: DEFAULT_CADENCE.hunt },
          "quantum-safety": { enabled: false, cadenceMinutes: DEFAULT_CADENCE["quantum-safety"] },
        },
        blockNodes: false,
        redirectUris: [...FIXTURE_AGENT_REDIRECTS],
        links: [],
        runs: [],
      }
      states.set(person, s)
    }
    return s
  }
  const accountOf = (s: AgentState) => opts.accounts().find((a) => a.id === s.saId && !a.revoked) ?? null
  const viewOf = (s: AgentState): ApiAgentAccount => {
    const account = accountOf(s)
    return {
      account,
      tasks: { hunt: !!account && s.tasks.hunt.enabled, "quantum-safety": !!account && s.tasks["quantum-safety"].enabled },
      blockNodes: account ? s.blockNodes : false,
      redirectUris: s.redirectUris,
    }
  }
  const taskStates = (s: AgentState): ApiAgentTask[] =>
    TASKS.map((task) => {
      const last = s.runs.find((r) => r.task === task) ?? null
      const cadence = s.tasks[task].cadenceMinutes
      const dueBy = last ? new Date(new Date(last.at).getTime() + 2 * cadence * 60_000).toISOString() : null
      return {
        task,
        enabled: !!accountOf(s) && s.tasks[task].enabled,
        cadenceMinutes: cadence,
        lastCheckIn: last,
        state: !last ? "never" : new Date(dueBy!).getTime() < getNow() ? "overdue" : "on-time",
        dueBy,
      }
    })
  const update = (s: AgentState) => {
    const account = accountOf(s)
    if (!account) return
    const tasks = { hunt: s.tasks.hunt.enabled, "quantum-safety": s.tasks["quantum-safety"].enabled }
    opts.setAccounts(
      opts.accounts().map((a) =>
        a.id === account.id ? { ...a, scopes: scopesFor(tasks, s.blockNodes), updatedAt: new Date(getNow()).toISOString() } : a
      )
    )
  }
  const taskOf = (t: string | undefined): AgentTask => {
    if (t !== "hunt" && t !== "quantum-safety") throw new AgentRefusal(400, "task must be one of the following values: hunt, quantum-safety")
    return t
  }

  return (
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    caller: {
      person: string
      /** Holds `inventory:write` and `node-control:write`: an admin. */
      admin: boolean
      /** A manager of some realms: the realms they operate. */
      operates: string[] | null
    }
  ): unknown => {
    if (parts[0] === "agents" && method === "GET") {
      return [...states.entries()].map(([owner, s]) => ({
        owner,
        ownerName: s.ownerName,
        account: accountOf(s),
        blockNodes: s.blockNodes,
        tasks: taskStates(s),
      }))
    }
    const [, what, which, sub] = parts
    const s = stateOf(caller.person)
    if (what === "account") {
      if (method === "GET" && !which) return viewOf(s)
      if (which === "links") {
        if (method === "GET" && !sub) return s.links
        if (method === "DELETE" && sub) {
          if (!s.links.some((l) => l.id === sub)) throw new AgentRefusal(404, "Link not found")
          s.links = s.links.filter((l) => l.id !== sub)
          return undefined
        }
      }
      if (!accountOf(s)) throw new AgentRefusal(404, "You have no agent yet: turn on one of its tasks first.")
      if (method === "PUT" && which === "block") {
        const { blockNodes } = (body ?? {}) as { blockNodes?: boolean }
        if (blockNodes && !caller.admin) throw new AgentRefusal(403, "Your role does not hold node-control:write, so your agent cannot either.")
        s.blockNodes = !!blockNodes
        update(s)
        return viewOf(s)
      }
      if (method === "PUT" && which === "redirects") {
        const { redirectUris = [] } = (body ?? {}) as { redirectUris?: string[] }
        for (const uri of redirectUris) {
          let url: URL
          try {
            url = new URL(uri)
          } catch {
            throw new AgentRefusal(400, `${uri} is not an address.`)
          }
          if (!(url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))))
            throw new AgentRefusal(400, `${uri} must use https, or http only to localhost.`)
        }
        s.redirectUris = [...new Set(redirectUris)]
        return s.redirectUris
      }
      if (method === "POST" && which === "rotate") {
        const account = accountOf(s)!
        return { id: account.id, clientId: account.clientId, clientSecret: `gsec_rotated_${account.clientId.slice(-6)}_${Math.floor(getNow() / 1000)}` }
      }
      return undefined
    }
    if (what === "tasks") {
      if (method === "GET" && !which) return taskStates(s)
      const task = taskOf(which)
      if (method === "PUT" && !sub) {
        if (!accountOf(s)) throw new AgentRefusal(404, "You have no agent yet: turn on one of its tasks first.")
        const { cadenceMinutes } = (body ?? {}) as { cadenceMinutes?: number }
        if (!Number.isInteger(cadenceMinutes) || cadenceMinutes! < 5 || cadenceMinutes! > 43_200)
          throw new AgentRefusal(400, "cadenceMinutes must not be less than 5")
        s.tasks[task].cadenceMinutes = cadenceMinutes!
        return { task, cadenceMinutes }
      }
      if (method === "POST" && sub === "on") {
        const dto = (body ?? {}) as { name?: string; realmScope?: "all" | "specific"; realmIds?: string[]; blockNodes?: boolean }
        if (task === "quantum-safety" && !caller.admin) throw new AgentRefusal(403, "Your role does not hold inventory:write, so your agent cannot either.")
        const block = dto.blockNodes ?? s.blockNodes
        if (block && !caller.admin) throw new AgentRefusal(403, "Your role does not hold node-control:write, so your agent cannot either.")
        let clientSecret: string | undefined
        if (!accountOf(s)) {
          const realmIds = caller.operates ?? (dto.realmScope === "specific" ? (dto.realmIds ?? []) : [])
          if (caller.operates && dto.realmIds?.some((r) => !caller.operates!.includes(r)))
            throw new AgentRefusal(403, "Your agent may see only the realms you operate.")
          const id = `5f1c0a2e-0000-4000-8000-${String(states.size).padStart(12, "0")}`
          const at = new Date(getNow()).toISOString()
          const tasks = { hunt: task === "hunt", "quantum-safety": task === "quantum-safety" }
          const made: ApiServiceAccount = {
            id,
            name: dto.name ?? `agent-${caller.person}`,
            description: `${caller.person}'s AI agent, linked to guardian over MCP: its tasks set what it holds.`,
            clientId: `guardian-sa-agt${id.slice(-5)}`,
            subject: `${id.slice(0, -4)}aa${id.slice(-2)}`,
            scopes: scopesFor(tasks, block),
            realmScope: caller.operates || dto.realmScope === "specific" ? "specific" : "all",
            realmIds: caller.operates ? (dto.realmIds?.length ? dto.realmIds : caller.operates) : realmIds,
            enabled: true,
            expired: false,
            revoked: false,
            expiresAt: new Date(getNow() + 365 * 864e5).toISOString(),
            createdBy: caller.person,
            createdAt: at,
            updatedAt: at,
            lastUsedAt: null,
            revokedBy: null,
            revokedAt: null,
          }
          opts.setAccounts([made, ...opts.accounts()])
          s.saId = id
          clientSecret = `gsec_${id.replaceAll("-", "").slice(0, 32)}`
        }
        s.tasks[task].enabled = true
        s.blockNodes = block
        update(s)
        return { ...viewOf(s), ...(clientSecret ? { clientSecret } : {}) }
      }
      if (method === "POST" && sub === "off") {
        if (!accountOf(s)) throw new AgentRefusal(404, "You have no agent yet: turn on one of its tasks first.")
        s.tasks[task].enabled = false
        update(s)
        return viewOf(s)
      }
      return undefined
    }
    if (what === "runs" && method === "GET") {
      const task = taskOf(query.get("task") ?? undefined)
      const runs = s.runs.filter((r) => r.task === task)
      if (which === "last") return runs[0] ?? null
      if (which) return undefined
      return { runs, next: null }
    }
    return undefined
  }
}
