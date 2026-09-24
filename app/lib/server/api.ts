import { cookies } from "next/headers"

import { liveConfig } from "./config"
import { refreshTokens } from "./oidc"
import { readSession, SESSION_COOKIE, updateSession, type Session, type SessionUser } from "./session"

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
 * The signed-in session for this request, with its access token refreshed if it
 * is about to lapse. Undefined when there is none or it can no longer be renewed.
 */
export async function currentSession(): Promise<{ id: string; session: Session } | undefined> {
  const id = (await cookies()).get(SESSION_COOKIE)?.value
  const session = readSession(id)
  if (!id || !session) return undefined
  if (session.tokens.accessExpiresAt - Date.now() > 30_000) return { id, session }
  try {
    const refreshed = { ...session, tokens: await refreshTokens(session.tokens) }
    updateSession(id, refreshed)
    return { id, session: refreshed }
  } catch {
    return undefined
  }
}

/** Calls the API as the signed-in operator. */
export async function apiFetch(session: Session, path: string, init: RequestInit = {}) {
  return fetch(`${liveConfig().apiInternalUrl}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${session.tokens.accessToken}` },
    cache: "no-store",
  })
}

/** The message in a NestJS error body: a string, or the validator's list of them. */
export async function errorMessage(res: Response) {
  const body = (await res.json().catch(() => null)) as { message?: string | string[] } | null
  const m = body?.message
  return Array.isArray(m) ? m.join("; ") : m || `The API answered ${res.status}.`
}

export async function apiJson<T>(session: Session, path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(session, path, init)
  if (!res.ok) throw new ApiError(res.status, await errorMessage(res))
  return (await res.json()) as T
}

/** Who the token says this is, as the API reads it — it validates what it is handed. */
export async function whoAmI(accessToken: string): Promise<SessionUser> {
  const res = await fetch(`${liveConfig().apiInternalUrl}/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  })
  if (!res.ok) throw new ApiError(res.status, await errorMessage(res))
  const me = (await res.json()) as { subject: string; username: string; email?: string | null; roles: string[] }
  return { subject: me.subject, username: me.username, email: me.email ?? null, roles: me.roles ?? [] }
}
