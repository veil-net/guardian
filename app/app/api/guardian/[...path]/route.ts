import { NextResponse, type NextRequest } from "next/server"

import { apiFetch, currentSession } from "@/lib/server/api"
import { dataMode, liveConfig } from "@/lib/server/config"
import { fixtureBackendFor } from "@/lib/server/fixture-backend"
import { randomToken, type Session } from "@/lib/server/session"

/**
 * The browser's only way to the API. Live, the signed-in operator's bearer is
 * added here, so no token ever reaches client JavaScript. With no API behind the
 * console, the same paths are answered from the fixtures, one fleet per browser.
 *
 * Limited to the operator routes, and a change must come from this console's
 * own origin.
 */
const ALLOWED = new Set(["guardian", "realms", "accounts", "auth", "health"])
const FIXTURE_COOKIE = "guardian_fixture"

async function forward(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params
  if (!ALLOWED.has(path[0]) || path.some((p) => p === ".." || p === "." || p === "")) {
    return NextResponse.json({ message: "Not an operator route." }, { status: 404 })
  }
  const live = dataMode() === "live"
  // Live, the published address. With fixtures, the address the browser used,
  // from its Host header: the standalone server's own URL names the interface
  // it bound, 0.0.0.0, which no browser sends as an Origin.
  const origin = live
    ? new URL(liveConfig().appUrl).origin
    : `${request.nextUrl.protocol}//${request.headers.get("host")}`
  if (request.method !== "GET" && request.headers.get("origin") !== origin) {
    return NextResponse.json({ message: "Cross-origin request refused." }, { status: 403 })
  }
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text()

  if (!live) {
    const id = request.cookies.get(FIXTURE_COOKIE)?.value ?? randomToken()
    const answer = fixtureBackendFor(id)(
      request.method,
      `/${path.join("/")}`,
      request.nextUrl.searchParams,
      body ? JSON.parse(body) : undefined
    )
    const res = NextResponse.json(answer.body, { status: answer.status })
    if (!request.cookies.has(FIXTURE_COOKIE)) {
      res.cookies.set(FIXTURE_COOKIE, id, { httpOnly: true, sameSite: "lax", path: "/" })
    }
    return res
  }

  const ended = () => NextResponse.json({ message: "Your session has ended. Sign in again." }, { status: 401 })
  let current = await currentSession()
  if (!current) return ended()
  // The operator's address as caddy saw it, so the API logs who acted rather than this container.
  const forwardedFor = request.headers.get("x-forwarded-for")
  const call = (session: Session) =>
    apiFetch(session, `/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`, {
      method: request.method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(forwardedFor ? { "X-Forwarded-For": forwardedFor } : {}),
      },
      body,
    })
  let res = await call(current.session)
  // Refused for predating a change to the account: refresh once, and ask again
  // as whoever the account is now. The API refused before any handler ran, so
  // sending a write twice is safe.
  if (res.status === 401) {
    current = await currentSession({ refuse: current.session.tokens.accessToken })
    if (!current) return ended()
    res = await call(current.session)
  }
  return new NextResponse(res.status === 204 ? null : await res.text(), {
    status: res.status,
    headers: { "Content-Type": res.headers.get("content-type") ?? "application/json" },
  })
}

/**
 * Never kept by the browser or anything between: an answer here can be a
 * machine's manifest or an operator's control manifest, each carrying a private
 * key, and one header on every answer is simpler to trust than a list of the
 * routes that need it.
 */
async function answer(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const res = await forward(request, ctx)
  res.headers.set("Cache-Control", "no-store")
  return res
}

export { answer as GET, answer as POST, answer as PUT, answer as PATCH, answer as DELETE }
