import type { ApiAuthorizeRequest, ApiLinkPreview, ApiLinkRefusal, ApiServiceAccount } from "@/lib/guardian/api-types"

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
