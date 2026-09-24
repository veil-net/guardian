import { NextResponse, type NextRequest } from "next/server"

import { liveConfig } from "@/lib/server/config"
import { authorizeUrl } from "@/lib/server/oidc"
import { cookieOptions, randomToken, safeReturnTo, savePending, STATE_COOKIE } from "@/lib/server/session"

/**
 * Starts sign-in: a PKCE verifier and state held here, the state also in a
 * short-lived cookie so the callback can tell it was this browser that began.
 */
export async function GET(request: NextRequest) {
  liveConfig()
  const state = randomToken()
  const verifier = randomToken()
  const nonce = randomToken()
  savePending(state, {
    verifier,
    nonce,
    returnTo: safeReturnTo(request.nextUrl.searchParams.get("returnTo")),
    expiresAt: Date.now() + 10 * 60_000,
  })
  const res = NextResponse.redirect(authorizeUrl(state, verifier, nonce))
  res.cookies.set(STATE_COOKIE, state, cookieOptions(10 * 60))
  return res
}
