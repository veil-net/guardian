import type { AgentTask, ApiAuthorizeRequest } from "@/lib/guardian/api-types"
import {
  SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  SERVICE_ACCOUNT_SCOPES,
  type ServiceAccountScope,
} from "@/lib/guardian/types"

/** An agent's tasks, in the order the API lists them (`TASKS`). */
export const AGENT_TASKS: readonly AgentTask[] = ["hunt", "quantum-safety"]

/** What every agent reads, whatever it does: the API's `BASE_SCOPES`. */
export const AGENT_BASE_SCOPES: readonly ServiceAccountScope[] = [
  "realms:read",
  "nodes:read",
  "telemetry:read",
  "inventory:read",
]

/** What each task adds: the API's `TASK_SCOPES`. */
export const AGENT_TASK_SCOPES: Record<AgentTask, readonly ServiceAccountScope[]> = {
  hunt: ["flow-records:read", "findings:write"],
  "quantum-safety": ["inventory:write"],
}

/** "Let the agent block nodes itself": the API's `BLOCK_SCOPE`. */
export const AGENT_BLOCK_SCOPE: ServiceAccountScope = "node-control:write"

/** What a user reads of the base: no inventory, as their role holds none (the API's `ownerNeeds`). */
const USER_READS_NOT: readonly ServiceAccountScope[] = ["inventory:read"]

/**
 * What an agent's tasks and its block switch need, as the API's `needs` counts
 * it; for a user's agent (`user`), less the base reads its owner does not hold.
 */
export function agentNeeds(tasks: readonly AgentTask[], block: boolean, user = false): ServiceAccountScope[] {
  const out = new Set<ServiceAccountScope>(AGENT_BASE_SCOPES)
  if (user) for (const s of USER_READS_NOT) out.delete(s)
  for (const t of tasks) for (const s of AGENT_TASK_SCOPES[t]) out.add(s)
  if (block) out.add(AGENT_BLOCK_SCOPE)
  return [...out]
}

/** What an admin chose on Service accounts: taken off stays off, given stays given (the API's `AdminChoices`). */
export interface AgentAdminChoices {
  withheld: readonly string[]
  granted: readonly string[]
}

/**
 * The account's scopes once its tasks change from `before` to `after`, as the
 * API's `scopesAfter` works them out: what `before` needed comes off, what
 * `after` needs goes on, and anything an admin gave it by hand stays. A write a
 * task needs stands for its read, so that read is not kept beside it; a read an
 * admin gave by hand is, so it stays when the write goes. What goes on is only
 * what its owner may hold (`within`), and what an admin took off never does.
 */
export function agentScopesAfter(
  current: readonly string[],
  before: { tasks: readonly AgentTask[]; block: boolean },
  after: { tasks: readonly AgentTask[]; block: boolean },
  within: (scope: ServiceAccountScope) => boolean = () => true,
  admin: AgentAdminChoices = { withheld: [], granted: [] }
): ServiceAccountScope[] {
  const had = new Set<string>(agentNeeds(before.tasks, before.block))
  const byHand = new Set(current.filter((s) => !had.has(s) || admin.granted.includes(s)))
  const held = new Set<string>([
    ...byHand,
    ...agentNeeds(after.tasks, after.block).filter(within),
    ...SERVICE_ACCOUNT_SCOPES.filter((p) => admin.granted.includes(p) && within(p)),
  ])
  return SERVICE_ACCOUNT_SCOPES.filter(
    (p) =>
      held.has(p) &&
      !admin.withheld.includes(p) &&
      (byHand.has(p) || !(p.endsWith(":read") && held.has(`${p.slice(0, -":read".length)}:write`)))
  )
}

/**
 * The parameters an AI client's authorization request may carry, as the API
 * takes them (`AuthorizeDto`), each with the most characters it takes.
 */
const PARAMS = {
  response_type: 64,
  client_id: 255,
  redirect_uri: 2000,
  code_challenge: 256,
  code_challenge_method: 16,
  resource: 2000,
  scope: 1000,
  state: 2000,
} as const
type Param = keyof typeof PARAMS
const isParam = (k: string): k is Param => Object.hasOwn(PARAMS, k)

/**
 * The most characters of an authorization request a sign-in carries back to
 * the approval page: a real one is a few hundred (Claude's and ChatGPT's states
 * and challenges are 43 each), and a pending sign-in is held for anyone who
 * asks, so it stays small (SC-5).
 */
export const MAX_AUTHORIZE_QUERY = 2048

/**
 * An authorization request's query as the approval page needs it again after
 * sign-in: the parameters the API takes, nothing else, each within the API's
 * limit; null for one too long to be a client's. A repeated parameter is kept,
 * so the page can refuse it.
 */
export function authorizeQuery(params: URLSearchParams): string | null {
  const kept = new URLSearchParams()
  for (const [k, v] of params) {
    if (!isParam(k)) continue
    if (v.length > PARAMS[k]) return null
    kept.append(k, v)
  }
  const query = kept.toString()
  return query.length > MAX_AUTHORIZE_QUERY ? null : query
}

/**
 * The one place a sign-in may come back to besides the dashboard: the approval
 * page an AI client sent the person to (`/oauth/authorize?…`), so they can
 * approve the link once signed in. Anything else, the dashboard (undefined).
 * What is kept is built again here from the request's own parameters
 * (`authorizeQuery`), so a pending sign-in, which anyone may start, holds a
 * couple of kilobytes at most and nothing a caller chose beyond them.
 */
export function returnPath(next: string | null): string | undefined {
  if (!next || next.length > 4 * MAX_AUTHORIZE_QUERY || !next.startsWith("/oauth/authorize")) return undefined
  const base = "http://approval.invalid"
  let url: URL
  try {
    url = new URL(next, base)
  } catch {
    return undefined
  }
  if (url.origin !== base || url.pathname !== "/oauth/authorize") return undefined
  const query = authorizeQuery(url.searchParams)
  if (query === null) return undefined
  // Enforce the same pre-auth checks as /oauth/authorize so /api/auth/login?next=...
  // never persists an incomplete, repeated, non-agent, or malformed return URL.
  const params: Record<string, string | string[]> = {}
  for (const [k, v] of url.searchParams) {
    const prev = params[k]
    params[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
  }
  if (repeatedParams(params).length > 0) return undefined
  const req = authorizeRequest(params)
  if (!req || !isPlausibleAuthorizeRequest(req)) return undefined
  return `/oauth/authorize?${query}`
}

/**
 * The console's sign-in, coming back to an AI client's approval page when
 * `next` is one (`returnPath`), otherwise to the dashboard. The login route
 * checks `next` again.
 */
export function signInHref(next: string | null): string {
  const back = returnPath(next)
  return back ? `/api/auth/login?next=${encodeURIComponent(back)}` : "/api/auth/login"
}

/**
 * The parameters an authorization request repeats: RFC 6749 3.1 says each is
 * sent once, so the request is refused rather than one of its values chosen.
 */
export function repeatedParams(params: Record<string, string | string[] | undefined>): string[] {
  return Object.keys(PARAMS).filter((k) => Array.isArray(params[k]))
}

/**
 * An AI client's authorization request as `/oauth/authorize`'s address carries
 * it: the parameters the API takes, as text, anything else left out (RFC 6749
 * 3.1: a parameter the server does not know is ignored). Null when the client
 * id or the return address is missing, so nothing can be sent back. A repeated
 * parameter is the page's to refuse first (`repeatedParams`).
 */
export function authorizeRequest(params: Record<string, string | string[] | undefined>): ApiAuthorizeRequest | null {
  const out: Partial<Record<Param, string>> = {}
  for (const k of Object.keys(PARAMS) as Param[]) {
    const v = params[k]
    if (typeof v === "string") out[k] = v
  }
  if (!out.client_id || !out.redirect_uri) return null
  return {
    response_type: out.response_type ?? "",
    ...out,
  } as ApiAuthorizeRequest
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

/**
 * Syntactic check for an AI client's `redirect_uri` (mirrors `api/src/agent/redirects.ts`):
 * `https:` or loopback `http:`, whole, with no fragment and no userinfo.
 * Checked before sign-in so malformed or protocol-relative URIs are never carried into `next=`.
 */
export function isValidRedirectUri(uri: string): boolean {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return false
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))
  if (!secure) return false
  if (url.hash || uri.includes("#") || url.username || url.password) return false
  return true
}

/**
 * Lightweight pre-auth structural check for `/oauth/authorize`: Guardian agents
 * always use `guardian-sa-*` client IDs and an https or loopback http return
 * address. Ownership and exact registered-redirect matching still run at the API
 * after sign-in so unauthenticated callers gain no enumeration oracle.
 */
export function isPlausibleAuthorizeRequest(request: ApiAuthorizeRequest): boolean {
  return (
    request.client_id.startsWith("guardian-sa-") &&
    request.client_id.length > "guardian-sa-".length &&
    isValidRedirectUri(request.redirect_uri)
  )
}

/** What the agent may do, by resource, in the catalogue's words: reads, then writes. */
export function mayDo(scopes: readonly ServiceAccountScope[]): {
  read: string[]
  write: string[]
} {
  const held = new Set<string>(scopes)
  const read: string[] = []
  const write: string[] = []
  // In a sentence: "Flow records" reads "flow records", "PQC inventory" stays.
  const word = (label: string) => (/^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label)
  for (const r of SERVICE_ACCOUNT_RESOURCE_CATALOGUE) {
    if (held.has(`${r.id}:write`)) write.push(word(r.label))
    else if (held.has(`${r.id}:read`)) read.push(word(r.label))
  }
  return { read, write }
}

/** What an agent is never or not now given, that a person might expect it to do. */
export function mayNotDo(scopes: readonly ServiceAccountScope[], onlyTask?: AgentTask): string[] {
  const held = new Set<string>(scopes)
  return [
    onlyTask !== "quantum-safety" && !held.has("node-control:write") && "block or unblock nodes",
    !held.has("nodes:write") && "commission or remove nodes",
    !held.has("realms:write") && "change realms",
    !held.has("policies:write") && "change overlay policies",
    !held.has("jit-grants:write") && "approve or revoke JIT grants",
    !held.has("data-nodes:write") && "change data-bucket policies",
    onlyTask !== "hunt" && !held.has("inventory:write") && "publish Discover's plan and report",
    "change people or service accounts",
  ].filter((x): x is string => !!x)
}
