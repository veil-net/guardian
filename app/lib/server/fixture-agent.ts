import type {
  AgentTask,
  ApiAgentAccount,
  ApiAgentAccountChange,
  ApiAgentLink,
  ApiAgentNextRun,
  ApiAgentRun,
  ApiAgentSummary,
  ApiAgentTask,
  ApiAuthorizeRequest,
  ApiLinkPreview,
  ApiLinkRefusal,
  ApiServiceAccount,
  CreateServiceAccountBody,
  UpdateServiceAccountBody,
} from "@/lib/guardian/api-types"
import { AGENT_TASKS, agentNeeds, agentScopesAfter } from "@/lib/guardian/agent-link"
import { agentAccountName } from "@/components/console/agent/account-name"
import { DEPLOYMENT, FIXTURE_AGENT_ID, FIXTURE_AGENT_NAME } from "@/lib/guardian/fixtures"
import { getNow } from "@/lib/guardian/format"
import { SERVICE_ACCOUNT_SCOPES, type ServiceAccountScope } from "@/lib/guardian/types"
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
/** What a manager's role holds of what a service account may: `ROLE_PERMISSIONS['guardian-manager']`, a write with its read. */
export const MANAGER_HOLDS: ReadonlySet<string> = new Set([
  "realms:read",
  "nodes:read",
  "nodes:write",
  "node-control:read",
  "flow-records:read",
  "findings:read",
  "findings:write",
  "policies:read",
  "policies:write",
  "jit-grants:read",
  "jit-grants:write",
  "telemetry:read",
  "inventory:read",
  "endpoints:read",
  "endpoints:write",
  "data-nodes:read",
  "data-nodes:write",
  "data-audit:read",
  "accounts:read",
  "accounts:write",
  "service-accounts:read",
  "service-accounts:write",
  "pki-authorities:read",
  "pki-authorities:write",
  "pki-certificates:read",
  "pki-certificates:write",
  "audit-logs:read",
  "compliance:read",
  "audit-workspaces:read",
])
/** What only an admin hands to a service account, an agent included: the API's `ADMIN_DELEGATED` (`delegablePermissions`). */
const ADMIN_DELEGATED = [
  "pki-authorities",
  "pki-certificates",
  "endpoints",
  "audit-logs",
  "policies",
  "jit-grants",
  "data-nodes",
]
/** What a manager may hand to a service account, their own agent included: what they hold but for what an admin alone delegates. */
export const MANAGER_DELEGATES: ReadonlySet<string> = new Set(
  [...MANAGER_HOLDS].filter((p) => !ADMIN_DELEGATED.includes(p.slice(0, p.indexOf(":"))))
)
/** What a user's role holds of what an agent may: `ROLE_PERMISSIONS['guardian-user']`, a write with its read. */
const USER_HOLDS: ReadonlySet<string> = new Set([
  "realms:read",
  "nodes:read",
  "flow-records:read",
  "findings:read",
  "findings:write",
  "jit-grants:read",
  "telemetry:read",
  "data-audit:read",
])
/** What a user may hand to their own AI agent: what they hold minus `ADMIN_DELEGATED` (matching `delegablePermissions`). */
const USER_DELEGATES: ReadonlySet<string> = new Set(
  [...USER_HOLDS].filter((p) => !ADMIN_DELEGATED.includes(p.slice(0, p.indexOf(":"))))
)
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

/** Within this of its end, turning a task on renews the account (the API's `RENEW_WITHIN_MS`). */
const RENEW_WITHIN = 30 * 24 * HOUR
const DAY = 24 * HOUR

/** Whether the account's end is the one guardian gave it, which a task turned on may renew; one an admin set is theirs. */
const endIsGuardians = (s: { expiresAt: string | null }, account: { expiresAt: string }) =>
  !s.expiresAt || Date.parse(s.expiresAt) === Date.parse(account.expiresAt)

interface AgentState {
  ownerSubject: string
  ownerName: string
  /** Its service account, once a task was first turned on: revoked or not, as `agent_accounts` keeps it. */
  saId: string | null
  tasks: Record<AgentTask, { enabled: boolean; cadenceMinutes: number }>
  blockNodes: boolean
  /** Guardian, not an admin, disabled the account when its last task went off: the next task on enables it again. */
  pausedByTasks: boolean
  redirectUris: string[]
  /** The end guardian last gave its account; null: none recorded, taken as guardian's (the API's `agent_accounts.expires_at`). */
  expiresAt: string | null
  links: ApiAgentLink[]
  /** Newest first, ties to the larger id; `gapBefore` worked out when the runs list is read. */
  runs: ApiAgentRun[]
  /** What an admin took off it, and gave it, on Service accounts: no task's turn undoes either (`agent_accounts`). */
  withheld: string[]
  granted: string[]
  /** Its owner holds every permission: what an admin gives it is capped by `MANAGER_DELEGATES` otherwise. */
  ownerAdmin: boolean
  /** Its owner is a user: it sees their own nodes, and holds no more than `USER_DELEGATES`. */
  ownerUser?: boolean
  /** Its owner is a scoped manager whose realms come from `opts.operatedBy`. */
  ownerScoped?: boolean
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
  return newestFirst(runs)
}

/** Newest first, ties to the larger id, as the API's `newestFirst`. */
const newestFirst = (runs: ApiAgentRun[]) =>
  [...runs].sort((x, y) => y.at.localeCompare(x.at) || y.id.localeCompare(x.id))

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
  /** The realms they may read (the API's `readableRealmIds`): null for every realm. */
  readable: string[] | null
  /** A user: their agent sees their own nodes alone (`owned-nodes`), and only hunts. */
  user?: boolean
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
    change: Partial<Pick<ApiServiceAccount, "scopes" | "enabled" | "realmScope" | "realmIds" | "expiresAt" | "expired">>
  ) => ApiServiceAccount
  rotate: (id: string) => { id: string; clientId: string; clientSecret: string }
  /** Writes a link's record into the service accounts' events, as the API's `AgentLinksService.record` does. */
  record: (
    account: ApiServiceAccount,
    action: "linked" | "unlinked",
    by: string,
    what: { detail: Record<string, unknown>; refused?: string }
  ) => void
  /** Every active realm and when it was made: those an agent covers, the guardian realm's too. */
  realms: () => { id: string; createdAt: string }[]
  /** The active sub-realms a scoped manager currently operates (the API's `operatedRealmIds`). */
  operatedBy?: (subject: string) => string[]
  me: { username: string; subject: string }
  now: number
  /** The fixture console's own person's agent's runs: the seed's (`seedRuns`), unless a spec gives its own. */
  runs?: ApiAgentRun[]
  /** A new account's console (`guardian_fixture_fresh`): the fixture's person has no agent yet. */
  fresh?: boolean
}) {
  const own = opts.accounts().find((s) => s.id === FIXTURE_AGENT_ID)
  const states = new Map<string, AgentState>(opts.fresh ? [] : [
    [
      opts.me.username,
      {
        ownerSubject: opts.me.subject,
        ownerName: opts.me.username,
        saId: FIXTURE_AGENT_ID,
        tasks: { ...noTasks(), hunt: { enabled: true, cadenceMinutes: DEFAULT_CADENCE.hunt } },
        blockNodes: false,
        pausedByTasks: false,
        redirectUris: [...DEFAULT_REDIRECTS],
        // Made by guardian, with the end it gave.
        expiresAt: own?.expiresAt ?? null,
        links: [
          {
            id: "6d2e1f40-0000-4000-8000-0000000000c1",
            client: "ChatGPT",
            redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
            createdAt: new Date(opts.now - 11.5 * HOUR).toISOString(),
            usedAt: new Date(opts.now - 2 * MINUTE).toISOString(),
          },
        ],
        runs: opts.runs ? newestFirst(opts.runs) : seedRuns(opts.now, own?.name ?? FIXTURE_AGENT_NAME),
        withheld: [],
        granted: [],
        ownerAdmin: true,
        ownerScoped: false,
      },
    ],
  ])
  /** A person's agent, as the store holds it before their first task: nothing yet. */
  const stateOf = (caller: AgentCaller) => {
    // The fixture's one person stands for each role in turn: as a user, their agent is kept apart, as another's is.
    const key = caller.user ? `${caller.person} (user)` : caller.person
    let s = states.get(key)
    if (!s) {
      s = {
        ownerSubject: caller.subject,
        ownerName: caller.person,
        saId: null,
        tasks: noTasks(),
        blockNodes: false,
        pausedByTasks: false,
        redirectUris: [...DEFAULT_REDIRECTS],
        expiresAt: null,
        links: [],
        runs: [],
        withheld: [],
        granted: [],
        ownerAdmin: caller.admin,
        ownerUser: !!caller.user,
        ownerScoped: caller.operates !== null,
      }
      states.set(key, s)
    }
    return s
  }
  const accountOf = (s: AgentState) => opts.accounts().find((a) => a.id === s.saId && !a.revoked) ?? null
  /** A revoked agent shows every task off and blocking off, as the API's `toView`: the next starts from nothing. */
  const viewOf = (s: AgentState): ApiAgentAccount => {
    const account = accountOf(s)
    return {
      account,
      tasks: {
        hunt: !!account && s.tasks.hunt.enabled,
        "quantum-safety": !!account && s.tasks["quantum-safety"].enabled,
      },
      blockNodes: account ? s.blockNodes : false,
      pausedByTasks: !!account && !account.enabled && s.pausedByTasks,
      redirectUris: s.redirectUris,
      expiryByAdmin: !!account && !endIsGuardians(s, account),
      withheld: account ? [...s.withheld] : [],
      mayHold: SERVICE_ACCOUNT_SCOPES.filter(ownerMay(s)),
    }
  }
  /** Whose agent the caller means: their own, or with `owner` another's, for one who reads every service account. */
  const whose = (caller: AgentCaller, owner: string | null): AgentState | null => {
    if (!owner || owner === caller.subject) return stateOf(caller)
    if (!caller.readsEveryone)
      throw new FixtureRefusal(403, "Reading another person's agent needs service-accounts:read.")
    return [...states.values()].find((s) => s.ownerSubject === owner && s.saId !== null) ?? null
  }
  /**
   * A task's runs the caller sees, as the API's `scopeOf` and `toView` read
   * them: every run, or those over a realm they may read, naming only those.
   */
  const seenRuns = (s: AgentState | null, task: AgentTask, readable: string[] | null): ApiAgentRun[] => {
    const runs = s ? s.runs.filter((r) => r.task === task) : []
    if (readable === null) return runs
    return runs
      .filter((r) => r.realms.some((id) => readable.includes(id)))
      .map((r) => ({ ...r, realms: r.realms.filter((id) => readable.includes(id)) }))
  }
  /** A task's runs, newest first, each marked when the one before it came more than two cadences earlier. */
  const runsOf = (s: AgentState | null, task: AgentTask, readable: string[] | null): ApiAgentRun[] => {
    if (!s) return []
    const cadence = s.tasks[task].cadenceMinutes
    const runs = seenRuns(s, task, readable)
    return runs.map((r, i) => ({
      ...r,
      gapBefore: i + 1 < runs.length && Date.parse(r.at) - Date.parse(runs[i + 1].at) > 2 * cadence * MINUTE,
    }))
  }
  /**
   * The active realms an agent covers that the caller sees (the API's
   * `covered`), each with its last check-in (the run naming it checked in
   * latest) and where the span of the runs naming it ended latest, furthest
   * behind first: every realm never named (the one made first, first), then
   * by when it was last checked in, earliest first; ties by id. The API's
   * `furthestBehind`.
   */
  const standing = (s: AgentState, task: AgentTask, readable: string[] | null) => {
    const account = accountOf(s)
    // A revoked agent covers no realms (matches AgentRunsService `covered`).
    if (!account) return []
    const own = account.realmScope === "specific" ? account.realmIds : null
    // Newest first, ties to the larger id, as the API's `newestFirst`.
    const runs = seenRuns(s, task, readable)
    return opts
      .realms()
      .filter((r) => (own === null || own.includes(r.id)) && (readable === null || readable.includes(r.id)))
      .map((realm) => {
        const naming = runs.filter((r) => r.realms.includes(realm.id))
        return {
          realm,
          last: naming[0] ?? null,
          to: naming.length ? Math.max(...naming.map((r) => Date.parse(r.to))) : null,
        }
      })
      .sort((a, b) => {
        const key = (x: typeof a) => (x.last ? [1, Date.parse(x.last.at)] : [0, Date.parse(x.realm.createdAt)])
        const [ka, kb] = [key(a), key(b)]
        return ka[0] - kb[0] || ka[1] - kb[1] || a.realm.id.localeCompare(b.realm.id)
      })
  }
  /**
   * Where the next run of a task starts (the API's `last`): the earliest of
   * where each covered realm's latest checked-in span ended, and one cadence
   * back for a realm never named in one. `behind` is the realm furthest
   * behind, `run` the newest check-in that named it, whose span may end
   * before `from`. Null with no agent, or no realm covered that the caller sees.
   */
  const nextRun = (
    s: AgentState | null,
    task: AgentTask,
    realm: string | null,
    readable: string[] | null
  ): ApiAgentNextRun | null => {
    if (realm !== null && readable !== null && !readable.includes(realm))
      throw new FixtureRefusal(403, `Realm ${realm} is not one you may see.`)
    if (!s || !accountOf(s)) return null
    const of = standing(s, task, readable).filter((x) => realm === null || x.realm.id === realm)
    if (of.length === 0) return null
    const oneCadenceBack = getNow() - s.tasks[task].cadenceMinutes * MINUTE
    const from = Math.min(...of.map((x) => x.to ?? oneCadenceBack))
    return { task, from: new Date(from).toISOString(), behind: of[0].realm.id, run: of[0].last }
  }
  const taskStates = (s: AgentState | null, readable: string[] | null): ApiAgentTask[] => {
    // Matches AgentRunsService.stateOf(): keep `s` for seenRuns/cadenceMinutes,
    // and when the service account is revoked (!accountOf(s)) mask enabled/dueBy/behind/state.
    const live = Boolean(s && accountOf(s))
    return AGENT_TASKS.map((task) => {
      const last = seenRuns(s, task, readable)[0] ?? null
      const cadence = s?.tasks[task].cadenceMinutes ?? DEFAULT_CADENCE[task]
      const enabled = live && (s?.tasks[task].enabled ?? false)
      // A task that is off is never overdue: nothing is due of it. One that is on is due twice its cadence after
      // the earliest of when each covered realm was last checked in, a realm never named counting from when it was
      // made.
      let due: number | null = null
      let behind: string | null = null
      if (s && live && last && enabled) {
        const of = standing(s, task, readable)
        due = Date.parse(last.at)
        if (of.length > 0) {
          behind = of[0].realm.id
          due = Math.min(...of.map((x) => Date.parse(x.last ? x.last.at : x.realm.createdAt)))
        }
        due += 2 * cadence * MINUTE
      }
      return {
        task,
        enabled,
        cadenceMinutes: cadence,
        lastCheckIn: last,
        state: !last ? "never" : due !== null && getNow() > due ? "overdue" : "on-time",
        dueBy: due === null ? null : new Date(due).toISOString(),
        behind,
      }
    })
  }
  /** Refuses an agent holding anything its owner's role does not (the API's `capped`). */
  const capped = (caller: AgentCaller, tasks: readonly AgentTask[], block: boolean) => {
    if (caller.admin) return
    const missing = caller.user
      ? agentNeeds(tasks, block, true).find((s) => !USER_DELEGATES.has(s))
      : agentNeeds(tasks, block).find((s) => NOT_A_MANAGERS.has(s))
    if (missing)
      throw new FixtureRefusal(403, `Your agent can hold only what you hold, and your role does not hold ${missing}.`)
  }
  /** The realms a new or re-scoped agent may see (the API's `realms`). */
  const realmsFor = (
    caller: AgentCaller,
    dto: { realmScope?: "all" | "specific"; realmIds?: string[] }
  ): { realmScope: "all" | "specific" | "owned-nodes"; realmIds: string[] } => {
    // A user's agent sees their own nodes: no realm is theirs to give it.
    if (caller.user) {
      if (dto.realmScope !== undefined) throw new FixtureRefusal(403, "Your agent can see only your own nodes, not realms.")
      return { realmScope: "owned-nodes", realmIds: [] }
    }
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
  /**
   * The realms an agent keeps when its owner may give it only some (the API's
   * `realmsStill`): those of its realms the owner still operates, every one they
   * operate for an agent of every realm. Null when nothing changes, `none` when
   * nothing is left.
   */
  const realmsStill = (
    operates: string[] | null,
    account: ApiServiceAccount
  ): { realmScope: "specific"; realmIds: string[] } | "none" | null => {
    if (operates === null) return null
    const kept = account.realmScope === "specific" ? account.realmIds.filter((id) => operates.includes(id)) : operates
    if (kept.length === 0) return "none"
    if (account.realmScope === "specific" && kept.length === account.realmIds.length) return null
    return { realmScope: "specific", realmIds: kept }
  }
  /** The name asked for, or with four hex digits when an active account has it (the API's `make`). */
  const freeName = (name: string) =>
    opts.accounts().some((a) => a.name === name && !a.revoked)
      ? `${name.slice(0, 58).replace(/[._-]+$/, "")}-${Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0")}`
      : name
  const noAgent = () => new FixtureRefusal(404, "You have no agent linked yet: turn on a task first.")
  const live = (s: AgentState) => {
    const account = accountOf(s)
    if (!account) throw noAgent()
    return account
  }
  /**
   * The account once its tasks or switch change: what the change takes off and
   * puts on, anything an admin gave it by hand kept. Whether it is enabled is
   * the caller's to say: only turning a task on or off changes it.
   */
  const narrow = (
    account: ApiServiceAccount,
    before: { tasks: readonly AgentTask[]; block: boolean },
    after: { tasks: readonly AgentTask[]; block: boolean },
    extra: Partial<Pick<ApiServiceAccount, "realmScope" | "realmIds" | "enabled" | "expiresAt" | "expired">> = {}
  ) => {
    const s = [...states.values()].find((x) => x.saId === account.id)
    return opts.update(account.id, {
      scopes: agentScopesAfter(account.scopes, before, after, s ? ownerMay(s) : undefined, s),
      ...extra,
    })
  }
  /** Whether the agent's owner holds a scope: what an admin gave it goes back on only then (the API's `ownerMay`). */
  const ownerMay = (s: AgentState) => (scope: ServiceAccountScope) =>
    s.ownerAdmin || (s.ownerUser ? USER_DELEGATES : MANAGER_DELEGATES).has(scope)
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
      detail: { client, redirectUri: r.redirect_uri, approved: !!r.approve },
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
    // Only a realm-specific agent: the fixtures cannot tell whether its owner may give every realm.
    if (!s || !account || account.realmScope !== "specific") return
    const realms = realmsStill(operates, account)
    if (realms === null) return
    if (realms !== "none") {
      opts.update(account.id, realms)
      return
    }
    const before = { tasks: enabledTasks(s), block: s.blockNodes }
    // Guardian pauses it, as turning the last task off does; one an admin disabled stays theirs.
    narrow(account, before, { tasks: [], block: s.blockNodes }, account.enabled ? { enabled: false } : {})
    if (account.enabled) s.pausedByTasks = true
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
      // `@trimLower() @IsUUID()`: the fixtures' realm ids are no UUIDs, so only one that is empty is refused.
      const realm = query.get("realm")?.trim().toLowerCase() ?? null
      if (which === "last" && realm === "") throw new FixtureRefusal(400, "realm must be a UUID")
      const s = whose(caller, query.get("owner"))
      if (which === "last" && !sub) return nextRun(s, task, realm, caller.readable)
      if (!which) return fixturePage(runsOf(s, task, caller.readable), query)
      return undefined
    }
    if (what === "tasks" && method === "GET" && !which)
      return taskStates(whose(caller, query.get("owner")), caller.readable)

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
        // Taking blocking away is never refused, whatever the owner now holds.
        if (blockNodes) capped(caller, before.tasks, true)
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
        if (dto.realmIds !== undefined && dto.realmScope !== "specific")
          throw new FixtureRefusal(400, 'realmIds may be given only with realmScope "specific".')
        const existing = accountOf(s)
        // A revoked agent made again starts afresh: no task of the old one's, no blocking unless asked.
        const before = existing ? { tasks: enabledTasks(s), block: s.blockNodes } : { tasks: [], block: false }
        const after = { tasks: [...new Set([...before.tasks, task])], block: dto.blockNodes ?? before.block }
        capped(caller, after.tasks, after.block)
        if (existing && dto.name !== undefined)
          throw new FixtureRefusal(400, "name is given only when the account is made: rename it on Service accounts.")
        let clientSecret: string | undefined
        if (!existing) {
          const realms = realmsFor(caller, dto)
          const made = opts.create(
            {
              name: dto.name ?? freeName(agentAccountName(caller.person)),
              description: `${caller.person}'s AI agent, linked to guardian over MCP: its tasks set what it holds.`,
              // A user's holds only what they do: no inventory to read.
              scopes: agentScopesAfter([], { tasks: [], block: false }, after, (x) => !caller.user || USER_DELEGATES.has(x)),
              realmScope: realms.realmScope,
              realmIds: realms.realmIds,
              expiresInDays: 365,
            },
            caller.person
          )
          s.saId = made.serviceAccount.id
          // A new account starts afresh: no admin's choice about the revoked one carries over.
          s.withheld = []
          s.granted = []
          s.ownerAdmin = caller.admin
          s.ownerUser = !!caller.user
          s.ownerScoped = caller.operates !== null
          s.expiresAt = made.serviceAccount.expiresAt
          s.tasks = Object.fromEntries(
            AGENT_TASKS.map((t) => [t, { ...s.tasks[t], enabled: false }])
          ) as AgentState["tasks"]
          clientSecret = made.clientSecret
        } else {
          // Re-checked each time: what the owner operates may have changed. With none of its realms left, it takes
          // those they operate now.
          const still = dto.realmScope ? null : realmsStill(caller.operates, existing)
          const realms = dto.realmScope || still === "none" ? realmsFor(caller, dto) : still
          // An end guardian gave is renewed within a month of it; an expired one only with a new secret, shown once,
          // so the old one stays dead. An end an admin set is theirs.
          const guardians = endIsGuardians(s, existing)
          const renew = guardians && (existing.expired || Date.parse(existing.expiresAt) - getNow() <= RENEW_WITHIN)
          if (renew && existing.expired) clientSecret = opts.rotate(existing.id).clientSecret
          const end = new Date(getNow() + 365 * DAY).toISOString()
          narrow(existing, before, after, {
            ...(realms ?? {}),
            // Guardian paused it when every task went off: on again with this one. One an admin disabled stays so.
            ...(s.pausedByTasks && !existing.enabled ? { enabled: true } : {}),
            ...(renew ? { expiresAt: end, expired: false } : {}),
          })
          if (renew) s.expiresAt = end
        }
        s.tasks[task].enabled = true
        s.blockNodes = after.block
        s.pausedByTasks = false
        const change: ApiAgentAccountChange = { ...viewOf(s), ...(clientSecret ? { clientSecret } : {}) }
        return change
      }
      if (method === "POST" && sub === "off" && !parts[4]) {
        if (s.saId === null) throw noAgent()
        const account = accountOf(s)
        const before = { tasks: enabledTasks(s), block: s.blockNodes }
        const after = { tasks: before.tasks.filter((t) => t !== task), block: s.blockNodes }
        // Off is off: guardian pauses it, so the next task turned on enables it again. One an admin disabled stays theirs.
        const pause = !!account && after.tasks.length === 0 && account.enabled
        if (account) narrow(account, before, after, pause ? { enabled: false } : {})
        if (pause) s.pausedByTasks = true
        s.tasks[task].enabled = false
        return viewOf(s)
      }
      return undefined
    }
    return undefined
  }
  /** Its owner or an admin enabled or disabled the account: it is theirs now, not paused by its tasks. */
  const adminSet = (serviceAccountId: string) => {
    for (const s of states.values()) if (s.saId === serviceAccountId) s.pausedByTasks = false
  }
  /** An end its owner set on their Agent page: theirs, as guardian's is, so turning a task on renews it as ever. */
  const ownerEnd = (serviceAccountId: string, expiresAt: string) => {
    for (const s of states.values()) if (s.saId === serviceAccountId) s.expiresAt = expiresAt
  }
  /** The caller's own agent's live account: none, revoked or never made, is the API's 404. */
  const liveAccount = (caller: AgentCaller): ApiServiceAccount => {
    const account = accountOf(stateOf(caller))
    if (!account) throw noAgent()
    return account
  }
  /** The caller's own agent, as `GET /agent/account` answers it. */
  const viewFor = (caller: AgentCaller): ApiAgentAccount => viewOf(stateOf(caller))
  /** Every realm an account sees, as `added` names them: for an enable, judged whole. */
  const whole = (
    realmScope: ApiServiceAccount["realmScope"],
    realmIds: readonly string[]
  ): "every realm" | "the realms it creates" | readonly string[] | null => {
    if (realmScope === "all") return "every realm"
    if (realmScope === "own-created") return "the realms it creates"
    if (realmScope === "owned-nodes") return null
    return realmIds
  }
  /**
   * What a change of an account's realms adds to what it sees now, matching
   * the API's `added` (`service-accounts.service.ts`).
   */
  const added = (
    existing: Pick<ApiServiceAccount, "realmScope">,
    currentRealms: readonly string[],
    realmScope: ApiServiceAccount["realmScope"],
    realmIds: readonly string[]
  ): "every realm" | "the realms it creates" | string[] | null => {
    if (realmScope === "owned-nodes") return null
    if (realmScope !== "specific") {
      if (realmScope === existing.realmScope) return null
      return realmScope === "all" ? "every realm" : "the realms it creates"
    }
    if (existing.realmScope === "all") return null
    const held = existing.realmScope === "specific" ? currentRealms : []
    const more = realmIds.filter((id) => !held.includes(id))
    return more.length > 0 ? more : null
  }
  /**
   * An admin's change of an account on Service accounts, or its owner's on
   * their Agent page, mirroring the API's `ServiceAccountsService.agentOf`:
   * refused where it would hold more than its owner may (non-user
   * `owned-nodes`, scope beyond owner, then realm bounds when enabling or
   * adding realms), and scope choices kept only once all checks pass. Null
   * for an account that is no agent's, and for one it allows.
   */
  const adminChange = (
    account: ApiServiceAccount,
    input: UpdateServiceAccountBody,
    nextRealmScope: ApiServiceAccount["realmScope"],
    nextRealmIds: readonly string[]
  ): string | null => {
    const next = input.scopes
    const asked: readonly string[] = next ?? []
    const off: readonly string[] = next ? account.scopes.filter((p) => !asked.includes(p)) : []
    const on: readonly string[] = next ? next.filter((p) => !account.scopes.includes(p)) : []
    const scopesChanged = off.length > 0 || on.length > 0
    const adds = added(account, account.realmIds, nextRealmScope, nextRealmIds)
    const toOwnedNodes = nextRealmScope === "owned-nodes" && account.realmScope !== "owned-nodes"
    const enables = input.enabled === true && !account.enabled
    if (!scopesChanged && !adds && !toOwnedNodes && input.enabled === undefined) return null
    const s = [...states.values()].find((x) => x.saId === account.id)
    if (!s) return null
    if (toOwnedNodes || enables || on.length > 0 || adds) {
      const refuse = (what: string) =>
        `${account.name} is ${s.ownerName}'s AI agent, which never holds more than its owner: ${what}.`
      const user = !!s.ownerUser
      if (nextRealmScope === "owned-nodes" && !user && (toOwnedNodes || enables))
        return refuse(`only a user's agent is bounded to their own nodes, and ${s.ownerName} is not a user alone`)
      const result: readonly string[] = next ?? account.scopes
      const may = ownerMay(s)
      const beyond = (enables ? result : on).filter((p) => !may(p as ServiceAccountScope))
      if (beyond.length > 0) return refuse(`${s.ownerName} does not hold ${beyond.join(", ")}`)
      if (enables || adds) {
        if (user) {
          if (nextRealmScope !== "owned-nodes") return refuse(`it may see only ${s.ownerName}'s own nodes`)
        } else {
          const operated = s.ownerScoped ? (opts.operatedBy?.(s.ownerSubject) ?? []) : null
          const judged = enables ? whole(nextRealmScope, nextRealmIds) : adds
          const outside =
            operated === null || judged === null
              ? undefined
              : typeof judged === "string"
                ? judged
                : judged.find((id) => !operated.includes(id))
          if (outside) return refuse(`it may see only the realms ${s.ownerName} operates, and not ${outside}`)
        }
      }
    }
    if (!scopesChanged) return null
    // One put back that an admin took off is as it was before; any other one given is the admin's.
    const { withheld, granted } = s
    s.withheld = [...withheld.filter((p) => !on.includes(p)), ...off.filter((p) => !withheld.includes(p))]
    s.granted = [...granted.filter((p) => !off.includes(p)), ...on.filter((p) => !withheld.includes(p) && !granted.includes(p))]
    return null
  }
  /** `GET /agents`: every person's agent, for one who reads every service account (the API's `everyone`). */
  const everyone = (caller: AgentCaller): ApiAgentSummary[] =>
    [...states.values()]
      .filter((s) => s.saId !== null)
      .map((s) => {
        const account = accountOf(s)
        return {
          owner: s.ownerSubject,
          ownerName: s.ownerName,
          account,
          blockNodes: account ? s.blockNodes : false,
          tasks: taskStates(s, caller.readable),
        }
      })
  /** Whether a person has a live agent: the person as `stateOf` keys them, a user's apart. Makes no state. */
  const made = (person: string, user: boolean) => {
    const s = states.get(user ? `${person} (user)` : person)
    return !!s && accountOf(s) !== null
  }
  /** Whose AI agent a service account is: its owner's subject, or null for one that is no agent's (`agentOwners`). */
  const ownerOf = (serviceAccountId: string) => [...states.values()].find((s) => s.saId === serviceAccountId)?.ownerSubject ?? null
  return Object.assign(route, { followOwner, adminSet, ownerEnd, liveAccount, viewFor, adminChange, everyone, made, ownerOf })
}
