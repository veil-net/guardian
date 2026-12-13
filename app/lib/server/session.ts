import { createHash, randomBytes } from "node:crypto"

import { authorizeQuery, MAX_AUTHORIZE_QUERY } from "@/lib/guardian/agent-link"

import { liveConfig } from "./config"

/**
 * Sessions live in this process and nowhere else: the browser holds an opaque
 * random id in an httpOnly cookie, and the tokens it maps to never leave the
 * server. A restart signs everyone out, which for one console container is the
 * right side of the trade against putting tokens in a cookie.
 *
 * Kept on `globalThis` because Next.js may load this module more than once —
 * once for route handlers and once for server components — and both must see
 * the same sessions.
 */
export interface Tokens {
  accessToken: string
  refreshToken: string
  idToken: string
  accessExpiresAt: number
  refreshExpiresAt: number
}

export interface SessionUser {
  subject: string
  username: string
  email: string | null
  roles: string[]
  realmScope?: "all" | "specific" | "owned-nodes" | "none"
  memberships?: { realmId: string; realmName: string; access: "viewer" | "operator" }[]
  permissions?: string[]
}

export interface Session {
  tokens: Tokens
  user: SessionUser
  /**
   * The idle period Keycloak gave this sign-in: what the refresh token had
   * left when it was issued. The console signs out after that long with nobody
   * at it, since its own polling refreshes the token and Keycloak never sees
   * the operator leave.
   */
  idleSeconds: number
}

interface PendingLogin {
  verifier: string
  nonce: string
  expiresAt: number
  /** Where to land after sign-in when not the dashboard: only an AI client's approval page (`returnPath`). */
  returnTo?: string
}

/**
 * The one place a sign-in may come back to besides the dashboard: the approval
 * page an AI client sent the person to (`/oauth/authorize?…`), so they can
 * approve the link once signed in. Anything else, the dashboard. What is kept
 * is built again here from the request's own parameters (`authorizeQuery`), so
 * a pending sign-in, which anyone may start, holds a couple of kilobytes at
 * most and nothing a caller chose beyond them.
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
  return query ? `/oauth/authorize?${query}` : "/oauth/authorize"
}

/**
 * The most sign-ins this server holds open at once. Starting one needs no
 * session, so without a bound anyone could fill this process's memory with
 * them, and the restart that followed would sign every operator out (SC-5).
 * Far more than a deployment's operators ever start in ten minutes; past it the
 * oldest is dropped, and that browser is asked to start again.
 */
const MAX_PENDING = 10_000

const g = globalThis as unknown as {
  __guardianBff?: {
    sessions: Map<string, Session>
    pending: Map<string, PendingLogin>
    refreshing: Map<string, Promise<Session | undefined>>
  }
}
const store = (g.__guardianBff ??= { sessions: new Map(), pending: new Map(), refreshing: new Map() })

export const SESSION_COOKIE = "guardian_session"
export const STATE_COOKIE = "guardian_auth"

export const randomToken = () => randomBytes(32).toString("base64url")

/** The map is keyed by a hash, so a heap dump alone does not hand over live cookies. */
const key = (id: string) => createHash("sha256").update(id).digest("base64url")

export function createSession(session: Session): string {
  const now = Date.now()
  for (const [k, s] of store.sessions) if (s.tokens.refreshExpiresAt <= now) store.sessions.delete(k)
  const id = randomToken()
  store.sessions.set(key(id), session)
  return id
}

export function readSession(id: string | undefined): Session | undefined {
  if (!id) return undefined
  const s = store.sessions.get(key(id))
  if (!s) return undefined
  if (s.tokens.refreshExpiresAt <= Date.now()) {
    store.sessions.delete(key(id))
    return undefined
  }
  return s
}

export function updateSession(id: string, session: Session) {
  store.sessions.set(key(id), session)
}

export function destroySession(id: string | undefined) {
  if (id) store.sessions.delete(key(id))
}

/**
 * Runs `work` for a session unless it is already running, in which case the
 * caller waits for that one.
 *
 * **A session's refresh token is good once.** The realm sets
 * `revokeRefreshToken` with no reuse, and a console page fires a dozen queries
 * at once — so near expiry a dozen refreshes went to Keycloak with one token,
 * one succeeded, and the rest ended a session that was fine.
 */
export function refreshOnce(id: string, work: () => Promise<Session | undefined>): Promise<Session | undefined> {
  const k = key(id)
  const running = store.refreshing.get(k)
  if (running) return running
  const run = work().finally(() => store.refreshing.delete(k))
  store.refreshing.set(k, run)
  return run
}

export function savePending(state: string, pending: PendingLogin) {
  // Every pending sign-in lasts as long as every other, so the map's insertion
  // order is expiry order: the expired ones are at the front, and the sweep
  // stops at the first that is not, rather than walking the whole map on a
  // request anyone can send.
  const now = Date.now()
  for (const [k, p] of store.pending) {
    if (p.expiresAt > now && store.pending.size < MAX_PENDING) break
    store.pending.delete(k)
  }
  store.pending.set(state, pending)
}

/** A pending login is single-use: reading it removes it. */
export function takePending(state: string): PendingLogin | undefined {
  const p = store.pending.get(state)
  store.pending.delete(state)
  return p && p.expiresAt > Date.now() ? p : undefined
}

export function cookieOptions(maxAgeSeconds?: number) {
  return {
    httpOnly: true,
    secure: liveConfig().appUrl.startsWith("https://"),
    sameSite: "lax" as const,
    path: "/",
    ...(maxAgeSeconds !== undefined ? { maxAge: maxAgeSeconds } : {}),
  }
}
