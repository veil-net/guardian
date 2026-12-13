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

/** What an agent's tasks and its block switch need, as the API's `needs` counts it. */
export function agentNeeds(tasks: readonly AgentTask[], block: boolean): ServiceAccountScope[] {
  const out = new Set<ServiceAccountScope>(AGENT_BASE_SCOPES)
  for (const t of tasks) for (const s of AGENT_TASK_SCOPES[t]) out.add(s)
  if (block) out.add(AGENT_BLOCK_SCOPE)
  return [...out]
}

/**
 * The account's scopes once its tasks change from `before` to `after`, as the
 * API's `scopesAfter` works them out: what `before` needed comes off, what
 * `after` needs goes on, anything an admin gave it by hand stays, and a write
 * stands for its read.
 */
export function agentScopesAfter(
  current: readonly string[],
  before: { tasks: readonly AgentTask[]; block: boolean },
  after: { tasks: readonly AgentTask[]; block: boolean }
): ServiceAccountScope[] {
  const had = new Set<string>(agentNeeds(before.tasks, before.block))
  const held = new Set(current.filter((s) => !had.has(s)))
  for (const s of agentNeeds(after.tasks, after.block)) held.add(s)
  return SERVICE_ACCOUNT_SCOPES.filter(
    (p) => held.has(p) && !(p.endsWith(":read") && held.has(`${p.slice(0, -":read".length)}:write`))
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
export function mayNotDo(scopes: readonly ServiceAccountScope[]): string[] {
  const held = new Set<string>(scopes)
  return [
    !held.has("node-control:write") && "block or unblock nodes",
    !held.has("nodes:write") && "commission or remove nodes",
    !held.has("realms:write") && "change realms",
    !held.has("inventory:write") && "publish Discover's plan and report",
    "change people or service accounts",
  ].filter((x): x is string => !!x)
}
