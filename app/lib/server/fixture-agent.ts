import type {
  AgentTask,
  ApiAgentAccount,
  ApiAgentAccountChange,
  ApiAgentLink,
  ApiAgentRun,
  ApiAgentTask,
  ApiAuthorizeRequest,
  ApiLinkPreview,
  ApiLinkRefusal,
  ApiServiceAccount,
  CreateServiceAccountBody,
} from "@/lib/guardian/api-types"
import { AGENT_TASKS, agentNeeds, agentScopesAfter } from "@/lib/guardian/agent-link"
import { agentAccountName } from "@/components/console/agent/account-name"
import { DEPLOYMENT, FIXTURE_AGENT_ID, FIXTURE_AGENT_NAME } from "@/lib/guardian/fixtures"
import { getNow } from "@/lib/guardian/format"
import type { ServiceAccountScope } from "@/lib/guardian/types"
import { fixturePage } from "@/lib/server/fixture-paging"
import { FixtureRefusal, NO_CONTENT } from "@/lib/server/fixture-refusal"

/** Where a new agent's clients may be sent back: the API's `DEFAULT_AGENT_REDIRECTS`. */
const DEFAULT_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
]

/** The OAuth issuer: the address the fixtures are guardian at, as the API's is `guardian.apiUrl`. */
const ISSUER = DEPLOYMENT.apiUrl.replace(/\/+$/, "")

/** A schedule's bounds, as the API's `MIN_CADENCE` and `MAX_CADENCE`. */
const MIN_CADENCE = 5
const MAX_CADENCE = 30 * 24 * 60
/** At most this many return addresses, each at most this long (`RedirectsDto`). */
const MAX_REDIRECTS = 20
const MAX_REDIRECT_LENGTH = 2000
const DEFAULT_CADENCE: Record<AgentTask, number> = { hunt: 60, "quantum-safety": 7 * 24 * 60 }
/** What a manager's role does not hold of what an agent may: `ROLE_PERMISSIONS['guardian-manager']`. */
const NOT_A_MANAGERS: ReadonlySet<ServiceAccountScope> = new Set(["inventory:write", "node-control:write"])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HOUR = 3_600_000
const MINUTE = 60_000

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

/** A place an AI client may send its owner back to, as the API's `checkRedirect` takes one. */
function checkRedirect(uri: string): string {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    throw new FixtureRefusal(400, `${uri} is not an address.`)
  }
  if (!(url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))))
    throw new FixtureRefusal(400, `${uri} must use https, or http only to localhost.`)
  if (url.hash || uri.includes("#") || url.username || url.password)
    throw new FixtureRefusal(400, `${uri} must carry no fragment and no user name or password.`)
  return uri
}

function clientOf(redirectUri: string): string {
  const { hostname, protocol } = new URL(redirectUri)
  if (hostname === "claude.ai" || hostname === "claude.com") return "Claude"
  if (hostname === "chatgpt.com") return "ChatGPT"
  if (protocol === "http:" && LOOPBACK.has(hostname)) return "A desktop client"
  return hostname
}

/** The client's return address with the answer, the state and the issuer (RFC 9207). */
function back(redirectUri: string, state: string | undefined, answer: Record<string, string>) {
  const url = new URL(redirectUri)
  for (const [k, v] of Object.entries(answer)) url.searchParams.set(k, v)
  if (state !== undefined) url.searchParams.set("state", state)
  url.searchParams.set("iss", ISSUER)
  return url.toString()
}

/** A request the client got wrong after its return address checked out (the API's `refusal`). */
function refusal(r: ApiAuthorizeRequest): ApiLinkRefusal | null {
  const refuse = (error: ApiLinkRefusal["error"], errorDescription: string): ApiLinkRefusal => ({
    error,
    errorDescription,
    redirectTo: back(r.redirect_uri, r.state, { error, error_description: errorDescription }),
  })
  if (r.response_type !== "code") return refuse("unsupported_response_type", "Only response_type=code is supported.")
  if (r.code_challenge_method !== "S256")
    return refuse("invalid_request", "PKCE is required, with code_challenge_method=S256.")
  if (!r.code_challenge || !/^[A-Za-z0-9_-]{43}$/.test(r.code_challenge))
    return refuse("invalid_request", "code_challenge must be the 43-character S256 of a verifier.")
  if (r.resource !== undefined && r.resource !== `${ISSUER}/mcp`)
    return refuse("invalid_target", `resource must be ${ISSUER}/mcp.`)
  return null
}

interface AgentState {
  ownerSubject: string
  ownerName: string
  /** Its service account, once a task was first turned on: revoked or not, as `agent_accounts` keeps it. */
  saId: string | null
  tasks: Record<AgentTask, { enabled: boolean; cadenceMinutes: number }>
  blockNodes: boolean
  redirectUris: string[]
  links: ApiAgentLink[]
  /** Newest first, `gapBefore` worked out when they are read. */
  runs: ApiAgentRun[]
}

const noTasks = (): AgentState["tasks"] => ({
  hunt: { enabled: false, cadenceMinutes: DEFAULT_CADENCE.hunt },
  "quantum-safety": { enabled: false, cadenceMinutes: DEFAULT_CADENCE["quantum-safety"] },
})

const enabledTasks = (s: AgentState) => AGENT_TASKS.filter((t) => s.tasks[t].enabled)

/** r.okafor's agent's runs: hourly hunts with a three-hour gap overnight, and a weekly plan. */
function seedRuns(now: number, accountName: string): ApiAgentRun[] {
  const top = Math.floor(now / HOUR) * HOUR
  const runs: ApiAgentRun[] = []
  for (let h = 0; h < 30; h++) {
    if (h >= 6 && h <= 8) continue
    const to = top - h * HOUR
    const at = to + 46 * MINUTE
    // This hour's run has not happened yet.
    if (at > now) continue
    const scan = h <= 3
    runs.push({
      id: `9b2c0d3e-0000-4000-8000-${String(h).padStart(12, "0")}`,
      task: "hunt",
      at: new Date(at).toISOString(),
      from: new Date(to - HOUR).toISOString(),
      to: new Date(to).toISOString(),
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
  return runs.sort((x, y) => y.at.localeCompare(x.at) || y.id.localeCompare(x.id))
}

/** Who asks, as the fixture backend knows them. */
export interface AgentCaller {
  person: string
  subject: string
  /** Holds `inventory:write` and `node-control:write`: an admin. */
  admin: boolean
  /** May read every service account, and so name another person's agent: an admin or an auditor. */
  readsEveryone: boolean
  /** A manager of some realms: the realms they operate. Null for one who may give every realm. */
  operates: string[] | null
}

/**
 * Each person's agent, as the API's `AgentAccountService`, `AgentRunsService`
 * and `AgentLinksService` answer them: the fixture console's own person, who
 * has one hunting already, and the manager of some realms, who has none yet.
 * Its account is a service account like any other, made, changed and rotated
 * through the fixture backend's own (`opts`). The role policy is the fixture
 * backend's `ALLOWED`; what a role may give its agent is held here, as the
 * API's `capped` holds it.
 */
export function createFixtureAgents(opts: {
  accounts: () => ApiServiceAccount[]
  create: (input: CreateServiceAccountBody, by: string) => { serviceAccount: ApiServiceAccount; clientSecret: string }
  update: (
    id: string,
    change: Partial<Pick<ApiServiceAccount, "scopes" | "enabled" | "realmScope" | "realmIds">>
  ) => ApiServiceAccount
  rotate: (id: string) => { id: string; clientId: string; clientSecret: string }
  /** Writes a link's record into the service accounts' events, as the API's `AgentLinksService.record` does. */
  record: (
    account: ApiServiceAccount,
    action: "linked" | "unlinked",
    by: string,
    what: { detail: Record<string, unknown>; refused?: string }
  ) => void
  me: { username: string; subject: string }
  now: number
}) {
  const own = opts.accounts().find((s) => s.id === FIXTURE_AGENT_ID)
  const states = new Map<string, AgentState>([
    [
      opts.me.username,
      {
        ownerSubject: opts.me.subject,
        ownerName: opts.me.username,
        saId: FIXTURE_AGENT_ID,
        tasks: { ...noTasks(), hunt: { enabled: true, cadenceMinutes: DEFAULT_CADENCE.hunt } },
        blockNodes: false,
        redirectUris: [...DEFAULT_REDIRECTS],
        links: [
          {
            id: "6d2e1f40-0000-4000-8000-0000000000c1",
            client: "ChatGPT",
            redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
            createdAt: new Date(opts.now - 11.5 * HOUR).toISOString(),
            usedAt: new Date(opts.now - 2 * MINUTE).toISOString(),
          },
        ],
        runs: seedRuns(opts.now, own?.name ?? FIXTURE_AGENT_NAME),
      },
    ],
  ])
  /** A person's agent, as the store holds it before their first task: nothing yet. */
  const stateOf = (caller: AgentCaller) => {
    let s = states.get(caller.person)
    if (!s) {
      s = {
        ownerSubject: caller.subject,
        ownerName: caller.person,
        saId: null,
        tasks: noTasks(),
        blockNodes: false,
        redirectUris: [...DEFAULT_REDIRECTS],
        links: [],
        runs: [],
      }
      states.set(caller.person, s)
    }
    return s
  }
  const accountOf = (s: AgentState) => opts.accounts().find((a) => a.id === s.saId && !a.revoked) ?? null
  const viewOf = (s: AgentState): ApiAgentAccount => {
    const account = accountOf(s)
    return {
      account,
      tasks: { hunt: s.tasks.hunt.enabled, "quantum-safety": s.tasks["quantum-safety"].enabled },
      blockNodes: account ? s.blockNodes : false,
      redirectUris: s.redirectUris,
    }
  }
  /** Whose agent the caller means: their own, or with `owner` another's, for one who reads every service account. */
  const whose = (caller: AgentCaller, owner: string | null): AgentState | null => {
    if (!owner || owner === caller.subject) return stateOf(caller)
    if (!caller.readsEveryone)
      throw new FixtureRefusal(403, "Reading another person's agent needs service-accounts:read.")
    return [...states.values()].find((s) => s.ownerSubject === owner && s.saId !== null) ?? null
  }
  /** A task's runs, newest first, each marked when the one before it came more than two cadences earlier. */
  const runsOf = (s: AgentState | null, task: AgentTask): ApiAgentRun[] => {
    if (!s) return []
    const cadence = s.tasks[task].cadenceMinutes
    const runs = s.runs.filter((r) => r.task === task)
    return runs.map((r, i) => ({
      ...r,
      gapBefore: i + 1 < runs.length && Date.parse(r.at) - Date.parse(runs[i + 1].at) > 2 * cadence * MINUTE,
    }))
  }
  const taskStates = (s: AgentState | null): ApiAgentTask[] =>
    AGENT_TASKS.map((task) => {
      const last = runsOf(s, task)[0] ?? null
      const cadence = s?.tasks[task].cadenceMinutes ?? DEFAULT_CADENCE[task]
      const due = last ? Date.parse(last.at) + 2 * cadence * MINUTE : null
      return {
        task,
        enabled: s?.tasks[task].enabled ?? false,
        cadenceMinutes: cadence,
        lastCheckIn: last,
        state: due === null ? "never" : getNow() > due ? "overdue" : "on-time",
        dueBy: due === null ? null : new Date(due).toISOString(),
      }
    })
  /** Refuses an agent holding anything its owner's role does not (the API's `capped`). */
  const capped = (caller: AgentCaller, tasks: readonly AgentTask[], block: boolean) => {
    if (caller.admin) return
    const missing = agentNeeds(tasks, block).find((s) => NOT_A_MANAGERS.has(s))
    if (missing)
      throw new FixtureRefusal(403, `Your agent can hold only what you hold, and your role does not hold ${missing}.`)
  }
  /** The realms a new or re-scoped agent may see (the API's `realms`). */
  const realmsFor = (
    caller: AgentCaller,
    dto: { realmScope?: "all" | "specific"; realmIds?: string[] }
  ): { realmScope: "all" | "specific"; realmIds: string[] } => {
    if (caller.operates === null) {
      const realmScope = dto.realmScope ?? "all"
      return { realmScope, realmIds: realmScope === "specific" ? (dto.realmIds ?? []) : [] }
    }
    if (dto.realmScope === "all")
      throw new FixtureRefusal(403, "Your agent can see only the realms you operate, not every realm.")
    const realmIds = dto.realmIds ?? caller.operates
    const outside = realmIds.find((id) => !caller.operates!.includes(id))
    if (outside)
      throw new FixtureRefusal(
        403,
        `Your agent can see only the realms you operate, and you do not operate ${outside}.`
      )
    if (realmIds.length === 0) throw new FixtureRefusal(400, "You operate no realm, so your agent would see none.")
    return { realmScope: "specific", realmIds }
  }
  const noAgent = () => new FixtureRefusal(404, "You have no agent linked yet: turn on a task first.")
  const live = (s: AgentState) => {
    const account = accountOf(s)
    if (!account) throw noAgent()
    return account
  }
  /**
   * The account once its tasks or switch change: what the change takes off and
   * puts on, anything an admin gave it by hand kept; with no task left it is
   * disabled, so its tokens stop, and turning one on enables it again.
   */
  const narrow = (
    account: ApiServiceAccount,
    before: { tasks: readonly AgentTask[]; block: boolean },
    after: { tasks: readonly AgentTask[]; block: boolean },
    extra: Partial<Pick<ApiServiceAccount, "realmScope" | "realmIds">> = {}
  ) =>
    opts.update(account.id, {
      scopes: agentScopesAfter(account.scopes, before, after),
      enabled: after.tasks.length > 0,
      ...extra,
    })
  /** A path's task (`ParseEnumPipe`), or a query's (`@IsIn`). */
  const taskOf = (t: string | undefined, from: "path" | "query"): AgentTask => {
    if (t === "hunt" || t === "quantum-safety") return t
    throw new FixtureRefusal(
      400,
      from === "path"
        ? "Validation failed (enum string is expected)"
        : "task must be one of the following values: hunt, quantum-safety"
    )
  }

  /** The OAuth approval page's two questions (the API's `AgentLinksService.preview` and `approve`). */
  const oauth = (which: string | undefined, body: unknown, caller: AgentCaller): unknown => {
    const r = (body ?? {}) as ApiAuthorizeRequest & { approve?: boolean }
    // The agent whose account the client id is, whoever's it is.
    const owner = [...states.values()].find((s) => accountOf(s)?.clientId === r.client_id)
    const account = owner && accountOf(owner)
    if (!owner || !account)
      throw new FixtureRefusal(400, `${r.client_id} is not a linked agent's client id: copy it from your Agent page.`, {
        error: "invalid_client",
      })
    if (!account.enabled || account.expired)
      throw new FixtureRefusal(400, `${account.name} is disabled or expired.`, { error: "invalid_client" })
    if (!registered(owner.redirectUris, r.redirect_uri))
      throw new FixtureRefusal(
        400,
        `${r.redirect_uri} is not a return address of this agent: add it on your Agent page.`,
        {
          error: "invalid_redirect_uri",
        }
      )
    if (owner.ownerSubject !== caller.subject)
      throw new FixtureRefusal(403, `This agent is ${owner.ownerName}'s: only they can link it.`)
    const refused = refusal(r)
    if (which === "preview") {
      if (refused) return refused
      const preview: ApiLinkPreview = {
        agent: {
          name: account.name,
          clientId: account.clientId,
          ownerName: owner.ownerName,
          scopes: account.scopes,
          realmScope: account.realmScope,
          realmIds: account.realmIds,
        },
        client: clientOf(r.redirect_uri),
        redirectUri: r.redirect_uri,
      }
      return preview
    }
    if (refused) return { redirectTo: refused.redirectTo }
    // Recorded either way, under the owner, with the client it names.
    const client = clientOf(r.redirect_uri)
    opts.record(account, "linked", caller.person, {
      detail: { client, redirectUri: r.redirect_uri },
      ...(r.approve ? {} : { refused: `${owner.ownerName} refused to link ${client}.` }),
    })
    return {
      redirectTo: r.approve
        ? back(r.redirect_uri, r.state, { code: "fixture-code-0123456789abcdefghijklmnopqrstu" })
        : back(r.redirect_uri, r.state, {
            error: "access_denied",
            error_description: `${owner.ownerName} did not link the agent.`,
          }),
    }
  }

  /**
   * Brings a person's agent down to the realms they still operate, after their
   * realm access changed, as the API's `followOwner` does: a specific realm
   * list narrows, and with none left the account is disabled, every task off.
   * It never widens anything.
   */
  const followOwner = (subject: string, operates: string[]) => {
    const s = [...states.values()].find((x) => x.ownerSubject === subject)
    const account = s && accountOf(s)
    if (!s || !account || account.realmScope !== "specific") return
    const kept = account.realmIds.filter((id) => operates.includes(id))
    if (kept.length === account.realmIds.length) return
    if (kept.length > 0) {
      opts.update(account.id, { realmIds: kept })
      return
    }
    const before = { tasks: enabledTasks(s), block: s.blockNodes }
    opts.update(account.id, {
      scopes: agentScopesAfter(account.scopes, before, { tasks: [], block: s.blockNodes }),
      enabled: false,
    })
    for (const t of AGENT_TASKS) s.tasks[t] = { ...s.tasks[t], enabled: false }
  }

  const route = (
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    caller: AgentCaller
  ): unknown => {
    if (parts[0] !== "agent") return undefined
    const [, what, which, sub] = parts
    if (what === "oauth" && method === "POST" && (which === "preview" || which === "approve") && !sub)
      return oauth(which, body, caller)
    if (what === "check-ins" && method === "POST" && !which)
      throw new FixtureRefusal(403, "A run is checked in by the agent's service account.")
    if (what === "runs" && method === "GET") {
      const task = taskOf(query.get("task") ?? undefined, "query")
      const s = whose(caller, query.get("owner"))
      if (which === "last" && !sub) return runsOf(s, task)[0] ?? null
      if (!which) return fixturePage(runsOf(s, task), query)
      return undefined
    }
    if (what === "tasks" && method === "GET" && !which) return taskStates(whose(caller, query.get("owner")))

    const s = stateOf(caller)
    if (what === "account") {
      if (method === "GET" && !which) return viewOf(s)
      if (which === "links") {
        if (method === "GET" && !sub) return s.links
        if (method === "DELETE" && sub && !parts[4]) {
          if (!UUID.test(sub)) throw new FixtureRefusal(400, "Validation failed (uuid is expected)")
          const link = s.links.find((l) => l.id === sub)
          if (!link) throw new FixtureRefusal(404, "No such link of your agent.")
          s.links = s.links.filter((l) => l.id !== sub)
          const account = opts.accounts().find((a) => a.id === s.saId)
          if (account)
            opts.record(account, "unlinked", caller.person, { detail: { client: link.client, linkId: link.id } })
          return NO_CONTENT
        }
        return undefined
      }
      if (method === "PUT" && which === "redirects" && !sub) {
        const { redirectUris } = (body ?? {}) as { redirectUris?: unknown }
        if (!Array.isArray(redirectUris)) throw new FixtureRefusal(400, "redirectUris must be an array")
        if (redirectUris.length > MAX_REDIRECTS)
          throw new FixtureRefusal(400, `redirectUris must contain no more than ${MAX_REDIRECTS} elements`)
        if (redirectUris.some((u) => typeof u !== "string"))
          throw new FixtureRefusal(400, "each value in redirectUris must be a string")
        if (redirectUris.some((u: string) => u.length > MAX_REDIRECT_LENGTH))
          throw new FixtureRefusal(
            400,
            `each value in redirectUris must be shorter than or equal to ${MAX_REDIRECT_LENGTH} characters`
          )
        const uris = [...new Set((redirectUris as string[]).map(checkRedirect))]
        if (s.saId === null) throw noAgent()
        s.redirectUris = uris
        return uris
      }
      if (method === "PUT" && which === "block" && !sub) {
        const { blockNodes } = (body ?? {}) as { blockNodes?: unknown }
        if (typeof blockNodes !== "boolean") throw new FixtureRefusal(400, "blockNodes must be a boolean value")
        const account = live(s)
        const before = { tasks: enabledTasks(s), block: s.blockNodes }
        capped(caller, before.tasks, blockNodes)
        narrow(account, before, { ...before, block: blockNodes })
        s.blockNodes = blockNodes
        return viewOf(s)
      }
      if (method === "POST" && which === "rotate" && !sub) return opts.rotate(live(s).id)
      return undefined
    }

    if (what === "tasks" && which) {
      const task = taskOf(which, "path")
      if (method === "PUT" && !sub) {
        const { cadenceMinutes } = (body ?? {}) as { cadenceMinutes?: unknown }
        if (typeof cadenceMinutes !== "number" || !Number.isInteger(cadenceMinutes))
          throw new FixtureRefusal(400, "cadenceMinutes must be an integer number")
        if (cadenceMinutes < MIN_CADENCE)
          throw new FixtureRefusal(400, `cadenceMinutes must not be less than ${MIN_CADENCE}`)
        if (cadenceMinutes > MAX_CADENCE)
          throw new FixtureRefusal(400, `cadenceMinutes must not be greater than ${MAX_CADENCE}`)
        if (s.saId === null) throw noAgent()
        s.tasks[task].cadenceMinutes = cadenceMinutes
        return { task, cadenceMinutes }
      }
      if (method === "POST" && sub === "on" && !parts[4]) {
        const dto = (body ?? {}) as {
          name?: string
          realmScope?: "all" | "specific"
          realmIds?: string[]
          blockNodes?: boolean
        }
        const existing = accountOf(s)
        // A revoked agent made again starts afresh: no task of the old one's, no blocking unless asked.
        const before = existing ? { tasks: enabledTasks(s), block: s.blockNodes } : { tasks: [], block: false }
        const after = { tasks: [...new Set([...before.tasks, task])], block: dto.blockNodes ?? before.block }
        capped(caller, after.tasks, after.block)
        let clientSecret: string | undefined
        if (!existing) {
          const realms = realmsFor(caller, dto)
          const made = opts.create(
            {
              name: dto.name ?? agentAccountName(caller.person),
              description: `${caller.person}'s AI agent, linked to guardian over MCP: its tasks set what it holds.`,
              scopes: agentScopesAfter([], { tasks: [], block: false }, after),
              realmScope: realms.realmScope,
              realmIds: realms.realmIds,
              expiresInDays: 365,
            },
            caller.person
          )
          s.saId = made.serviceAccount.id
          s.tasks = Object.fromEntries(
            AGENT_TASKS.map((t) => [t, { ...s.tasks[t], enabled: false }])
          ) as AgentState["tasks"]
          clientSecret = made.clientSecret
        } else {
          narrow(existing, before, after, dto.realmScope ? realmsFor(caller, dto) : {})
        }
        s.tasks[task].enabled = true
        s.blockNodes = after.block
        const change: ApiAgentAccountChange = { ...viewOf(s), ...(clientSecret ? { clientSecret } : {}) }
        return change
      }
      if (method === "POST" && sub === "off" && !parts[4]) {
        if (s.saId === null) throw noAgent()
        const account = accountOf(s)
        const before = { tasks: enabledTasks(s), block: s.blockNodes }
        if (account) narrow(account, before, { tasks: before.tasks.filter((t) => t !== task), block: s.blockNodes })
        s.tasks[task].enabled = false
        return viewOf(s)
      }
      return undefined
    }
    return undefined
  }
  return Object.assign(route, { followOwner })
}
