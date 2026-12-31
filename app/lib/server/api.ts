import { cookies } from "next/headers"

import { liveConfig } from "./config"
import { refreshTokens, TokenRefused } from "./oidc"
import {
  destroySession,
  hasSession,
  readSession,
  refreshOnce,
  SESSION_COOKIE,
  updateSession,
  type Session,
  type SessionUser,
} from "./session"

/** A refused API call, carrying the API's own words for the operator. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/**
 * Keycloak could not be asked to renew the session: it is restarting or out of
 * reach. The session is kept, and the request that needed it is answered 503.
 */
export class KeycloakUnreachable extends Error {
  constructor() {
    super("Keycloak cannot be reached, so your session could not be renewed. Try again in a moment.")
  }
}

/**
 * The signed-in session for this request, with its access token refreshed if it
 * is about to lapse — or, with `refuse`, because the API just refused that very
 * token. Undefined when there is none or it can no longer be renewed.
 *
 * **Every refresh re-reads who this is.** The roles come from the API's reading
 * of the new token, not from the one captured at sign-in: an admin who changes
 * somebody's role makes the API refuse their older tokens (401), the BFF lands
 * here, and what comes back carries the new role — so it applies at their next
 * request, with nobody signed out. A refresh Keycloak refuses — the account was
 * disabled, deleted or reset — ends the session; one it could not answer throws
 * `KeycloakUnreachable` and leaves the session as it was.
 */
export async function currentSession(
  options: { refuse?: string } = {}
): Promise<{ id: string; session: Session } | undefined> {
  const id = (await cookies()).get(SESSION_COOKIE)?.value
  const session = readSession(id)
  if (!id || !session) return undefined
  const refused = options.refuse !== undefined && options.refuse === session.tokens.accessToken
  const nowMs = Date.now()
  if (!refused && session.tokens.refreshExpiresAt > nowMs && session.tokens.accessExpiresAt - nowMs > 30_000) {
    return { id, session }
  }

  const refreshed = await refreshOnce(id, async () => {
    // Somebody else's refresh may have landed since this request read the session.
    const now = readSession(id)
    if (!now) return undefined
    if (now.tokens.accessToken !== session.tokens.accessToken) return now

    let tokens: Session["tokens"]
    try {
      tokens = await refreshTokens(now.tokens)
    } catch (error) {
      if (!(error instanceof TokenRefused)) throw new KeycloakUnreachable()
      destroySession(id)
      return undefined
    }
    // The API's own reading of the new token. If the API cannot say, the roles
    // read at the last refresh stand until the next one.
    const user = await whoAmI(tokens.accessToken).catch(() => now.user)
    const next = { ...now, tokens, user }
    // Check that the operator did not sign out while the refresh was in flight,
    // without re-evaluating the old token's `refreshExpiresAt` which may have
    // ticked past while Keycloak was minting the new token.
    if (!hasSession(id)) return undefined
    updateSession(id, next)
    return next
  })
  return refreshed ? { id, session: refreshed } : undefined
}

/** Calls the API as the signed-in operator. */
export async function apiFetch(session: Session, path: string, init: RequestInit = {}) {
  return fetch(`${liveConfig().apiInternalUrl}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${session.tokens.accessToken}` },
    cache: "no-store",
  })
}

/**
 * Remaps an upstream JSON `502` or `504` to HTTP `503` at the BFF edge so
 * reverse proxies such as Cloudflare Tunnel preserve Guardian's structured JSON
 * error message instead of replacing it with a branded HTML gateway error page.
 * `X-Guardian-Upstream-Status` carries the original code so `read()` restores
 * `ApiError.status` for retry and `isServiceUnavailable` handling.
 */
export function proxyErrorResponseStatus(
  status: number,
  contentType: string | null
): { status: number; upstreamStatus?: string } {
  const ct = (contentType ?? "").toLowerCase().split(";", 1)[0].trim()
  if ((status === 502 || status === 504) && (ct === "application/json" || ct.endsWith("+json"))) {
    return { status: 503, upstreamStatus: String(status) }
  }
  return { status }
}

/** The message in a NestJS error body: a string, or the validator's list of them. */
export async function errorMessage(res: Response) {
  const body = (await res.json().catch(() => null)) as { message?: string | string[] } | null
  const m = body?.message
  return Array.isArray(m) ? m.join("; ") : m || `The API answered ${res.status}.`
}

/** Who the token says this is, as the API reads it — it validates what it is handed. */
export async function whoAmI(accessToken: string): Promise<SessionUser> {
  const res = await fetch(`${liveConfig().apiInternalUrl}/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new ApiError(res.status, await errorMessage(res))
  const me = (await res.json()) as {
    subject: string
    username: string
    email?: string | null
    roles: string[]
    realmScope?: SessionUser["realmScope"]
    memberships?: SessionUser["memberships"]
    permissions?: string[]
  }
  return {
    subject: me.subject,
    username: me.username,
    email: me.email ?? null,
    roles: me.roles ?? [],
    ...(me.realmScope ? { realmScope: me.realmScope } : {}),
    ...(me.memberships ? { memberships: me.memberships } : {}),
    ...(me.permissions ? { permissions: me.permissions } : {}),
  }
}
