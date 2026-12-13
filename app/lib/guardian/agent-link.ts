import type { ApiAuthorizeRequest } from "@/lib/guardian/api-types"
import { SERVICE_ACCOUNT_RESOURCE_CATALOGUE, type ServiceAccountScope } from "@/lib/guardian/types"

/** The parameters an AI client's authorization request may carry, as the API takes them. */
const PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "resource",
  "scope",
  "state",
] as const

/**
 * An AI client's authorization request as `/oauth/authorize`'s address carries
 * it: each parameter once, as text, anything else left out (RFC 6749 3.1: a
 * parameter the server does not know is ignored). Null when the client id or
 * the return address is missing, so nothing can be sent back.
 */
export function authorizeRequest(params: Record<string, string | string[] | undefined>): ApiAuthorizeRequest | null {
  const out: Record<string, string> = {}
  for (const k of PARAMS) {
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

/** A list in a sentence: "a, b and c". */
export function listed(items: readonly string[]): string {
  if (items.length <= 1) return items.join("")
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
}
