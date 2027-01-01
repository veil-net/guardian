import { NextResponse, type NextRequest } from "next/server"

import { apiFetch, currentSession, KeycloakUnreachable, proxyErrorResponseStatus } from "@/lib/server/api"
import { dataMode, liveConfig } from "@/lib/server/config"
import { FIXTURE_COOKIE, FIXTURE_FRESH, FIXTURE_ROLE } from "@/lib/server/console"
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
const ALLOWED = new Set([
  "guardian",
  "realms",
  "accounts",
  "service-accounts",
  "auth",
  "health",
  "conflux",
  "pki",
  "audit",
  "inventory",
  // Findings across realms, each person's own AI agent, and every person's for those who read every service account.
  "findings",
  "agent",
  "agents",
  // Aggregated Defence overview across active-defense policies and 24h catches.
  "defence",
  // Cross-realm data cluster health and data operation audit.
  "data",
  // Optional external IdP, policy mappings, realm settings, and SIEM forwarders (human-only).
  "idp",
  // Every realm's control record, and its file: each a first segment of its own.
  "control-events",
  "control-events.csv",
])

/**
 * The largest body forwarded, in bytes: the API's own limit (Nest's default
 * JSON body, 100 KB), so nothing the API would refuse is held here first. Every
 * operator write is a few hundred bytes.
 */
const MAX_BODY = 100_000
/** Up to 10,000 multipart completion entries (~659 KB standard MD5 ETags; ~1.58 MB with 128-byte unescaped ASCII ETags). */
const MAX_COMPLETE_BODY = 2 * 1024 * 1024

const unavailable = (message: string) => NextResponse.json({ message }, { status: 503 })

/**
 * A request's body as text, read as it streams in and given up on as soon as
 * it passes `maxBytes`, whatever its Content-Length said or left out:
 * null then. A body sent in chunks names no length, so the header alone stops
 * nothing.
 */
async function bodyWithin(request: NextRequest, maxBytes = MAX_BODY): Promise<string | null> {
  if (!request.body) return ""
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

async function forward(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params
  const idpSub = path[1]?.toLowerCase()
  if (
    !ALLOWED.has(path[0]) ||
    (path[0] === "idp" && (idpSub === "scim" || idpSub === "webhooks")) ||
    path.some((p) => p === ".." || p === "." || p === "")
  ) {
    return NextResponse.json({ message: "Not an operator route." }, { status: 404 })
  }
  const live = dataMode() === "live"
  // Live, the published address. With fixtures, the address the browser used,
  // from its Host header: the standalone server's own URL names the interface
  // it bound, 0.0.0.0, which no browser sends as an Origin.
  const origin = live
    ? new URL(liveConfig().appUrl).origin
    : `${request.nextUrl.protocol}//${request.headers.get("host")}`
  // Reads included: a page on a sibling subdomain can have the browser fetch a
  // route here, an <img> say, and SameSite=Lax lets the cookie ride along. Some
  // reads are acts -- a manifest fetch is logged against the operator, and a
  // node's networks are asked of the machine -- so anything a browser marks as
  // not this origin's own (or typed in, "none") is refused. No header at all is
  // no current browser, and no cookie rides on it.
  const site = request.headers.get("sec-fetch-site")
  if (site !== null && site !== "same-origin" && site !== "none") {
    return NextResponse.json({ message: "Cross-site request refused." }, { status: 403 })
  }
  if (request.method !== "GET" && request.method !== "HEAD" && request.headers.get("origin") !== origin) {
    return NextResponse.json({ message: "Cross-origin request refused." }, { status: 403 })
  }
  const isS3BucketsBase =
    path.length >= 9 &&
    path[0].toLowerCase() === "realms" &&
    (live ? /^[0-9a-fA-F-]{36}$/.test(path[1]) : path[1].length > 0 && !path[1].includes("/")) &&
    path[2]?.toLowerCase() === "data" &&
    path[3]?.toLowerCase() === "s3" &&
    path[4]?.toLowerCase() === "sessions" &&
    Boolean(path[5]) &&
    !path[5].includes("/") &&
    path[6]?.toLowerCase() === "buckets" &&
    Boolean(path[7]) &&
    !path[7].includes("/")
  const isS3ObjectPut =
    request.method === "PUT" &&
    isS3BucketsBase &&
    ((path.length === 9 && path[8].toLowerCase() === "object") ||
      (path.length === 12 &&
        path[8].toLowerCase() === "uploads" &&
        Boolean(path[9]) &&
        !path[9].includes("/") &&
        path[10].toLowerCase() === "parts" &&
        /^\d+$/.test(path[11])))
  const isS3MultipartInit =
    request.method === "POST" &&
    isS3BucketsBase &&
    path.length === 9 &&
    path[8].toLowerCase() === "uploads"
  const isS3MultipartComplete =
    request.method === "POST" &&
    isS3BucketsBase &&
    path.length === 11 &&
    path[8].toLowerCase() === "uploads" &&
    Boolean(path[9]) &&
    !path[9].includes("/") &&
    path[10].toLowerCase() === "complete"
  const countStreamBytes = async (): Promise<number> => {
    if (!request.body) return 0
    const reader = request.body.getReader()
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return size
      size += value.byteLength
    }
  }
  const readBody = async (): Promise<string | undefined | NextResponse> => {
    if (request.method === "GET" || request.method === "HEAD") return undefined
    const maxBytes = isS3MultipartComplete ? MAX_COMPLETE_BODY : MAX_BODY
    const tooLarge = () => NextResponse.json({ message: "The request is too large." }, { status: 413 })
    if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return tooLarge()
    const text = await bodyWithin(request, maxBytes)
    return text === null ? tooLarge() : text
  }

  const s3MetaHeaders: Record<string, string> = {}
  if (isS3ObjectPut || isS3MultipartInit) {
    request.headers.forEach((value, name) => {
      if (name.toLowerCase().startsWith("x-amz-meta-")) {
        s3MetaHeaders[name] = value
      }
    })
  }

  if (!live) {
    let parsed: unknown
    if (isS3ObjectPut) {
      const size = await countStreamBytes()
      parsed = {
        size,
        contentType: request.headers.get("content-type") ?? "application/octet-stream",
      }
    } else {
      const body = await readBody()
      if (body instanceof NextResponse) return body
      try {
        parsed = body ? JSON.parse(body) : undefined
      } catch {
        return NextResponse.json({ message: "The request body is not JSON." }, { status: 400 })
      }
      if (parsed !== undefined && (parsed === null || typeof parsed !== "object")) {
        return NextResponse.json({ message: "The request body is not JSON." }, { status: 400 })
      }
    }
    const id = request.cookies.get(FIXTURE_COOKIE)?.value ?? randomToken()
    const answer = fixtureBackendFor(id, { fresh: request.cookies.has(FIXTURE_FRESH) })(request.method, `/${path.join("/")}`, request.nextUrl.searchParams, parsed, {
      role: request.cookies.get(FIXTURE_ROLE)?.value,
      ...(Object.keys(s3MetaHeaders).length > 0 ? { headers: s3MetaHeaders } : {}),
    })
    // A file — an export, a conflux build — arrives as the API sends one: its own type and name.
    const res = answer.headers
      ? new NextResponse(String(answer.body), { status: answer.status, headers: answer.headers })
      : answer.status === 204
        ? new NextResponse(null, { status: 204 })
        : NextResponse.json(answer.body, { status: answer.status })
    if (!request.cookies.has(FIXTURE_COOKIE)) {
      res.cookies.set(FIXTURE_COOKIE, id, { httpOnly: true, sameSite: "lax", path: "/" })
    }
    return res
  }

  const ended = () => NextResponse.json({ message: "Your session has ended. Sign in again." }, { status: 401 })
  // The session before the body: nothing is read into memory for a request
  // with no session, whatever Origin it claims.
  const session = (options?: { refuse?: string }) =>
    currentSession(options).catch((error: unknown) => {
      if (error instanceof KeycloakUnreachable) return error
      throw error
    })
  let current = await session()
  if (current instanceof KeycloakUnreachable) return unavailable(current.message)
  if (!current) return ended()
  const body = isS3ObjectPut ? undefined : await readBody()
  if (body instanceof NextResponse) return body
  // The operator's address as caddy saw it, so the API logs who acted rather than this container.
  const forwardedFor = request.headers.get("x-forwarded-for")
  const contentLength = request.headers.get("content-length")
  const call = (session: Session) =>
    apiFetch(session, `/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`, {
      method: request.method,
      headers: isS3ObjectPut
        ? {
            "Content-Type": request.headers.get("content-type") ?? "application/octet-stream",
            ...(contentLength ? { "Content-Length": contentLength } : {}),
            ...(forwardedFor ? { "X-Forwarded-For": forwardedFor } : {}),
            ...s3MetaHeaders,
          }
        : {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(forwardedFor ? { "X-Forwarded-For": forwardedFor } : {}),
            ...s3MetaHeaders,
          },
      body: isS3ObjectPut ? request.body : body,
      ...(isS3ObjectPut ? { duplex: "half" } : {}),
      signal: request.signal,
    } as RequestInit)
  // An API that is down or restarting is a 503 the console shows and retries,
  // not a bare 500 with a stack trace in the log at every poll.
  try {
    let res = await call(current.session)
    // Refused for predating a change to the account: refresh, and ask again as
    // whoever the account is now. The API refused before any handler ran, so
    // sending a write again is safe.
    //
    // Twice at most. Tokens are dated to the second, so the API accepts one
    // from the very second of the change only while that second lasts: a
    // refresh that lands in it can be refused once that second has passed, and
    // the next refresh, a second later, is not.
    for (let refreshed = 0; !isS3ObjectPut && res.status === 401 && refreshed < 2 && !request.signal.aborted; refreshed += 1) {
      // Drain the small 401 body instead of calling res.body.cancel(): Next.js
      // tees GET fetch responses internally, where body.cancel() can deadlock.
      await res.arrayBuffer().catch(() => undefined)
      current = await session({ refuse: current.session.tokens.accessToken })
      if (current instanceof KeycloakUnreachable) return unavailable(current.message)
      if (!current) return ended()
      res = await call(current.session)
    }
    // The body as the API sent it, byte for byte: most answers are JSON, but a
    // conflux build (GET /conflux/:name) is a binary that text would corrupt.
    const upstreamContentType = res.headers.get("content-type")
    const headers = new Headers({ "Content-Type": upstreamContentType ?? "application/json" })
    for (const name of ["content-length", "content-disposition", "etag", "retry-after"]) {
      const value = res.headers.get(name)
      if (value) headers.set(name, value)
    }
    const proxied = proxyErrorResponseStatus(res.status, upstreamContentType)
    if (proxied.upstreamStatus) {
      headers.set("X-Guardian-Upstream-Status", proxied.upstreamStatus)
    }
    return new NextResponse(proxied.status === 204 ? null : res.body, {
      status: proxied.status,
      headers,
    })
  } catch {
    if (request.signal.aborted) return new NextResponse(null, { status: 499 })
    return unavailable("The API cannot be reached. Try again in a moment.")
  }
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
