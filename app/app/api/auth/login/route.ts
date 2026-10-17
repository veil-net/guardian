import { NextResponse } from "next/server"

import { liveConfig } from "@/lib/server/config"
import { authorizeUrl } from "@/lib/server/oidc"
import { cookieOptions, randomToken, savePending, STATE_COOKIE } from "@/lib/server/session"

/**
 * Starts sign-in: a PKCE verifier and state held here, the state also in a
 * short-lived cookie so the callback can tell it was this browser that began.
 * It always lands on the dashboard: nothing in the console asks to come back
 * anywhere else, and a path carried through Keycloak is one more thing to check.
 */
export async function GET() {
  liveConfig()
  const state = randomToken()
  const verifier = randomToken()
  const nonce = randomToken()
  savePending(state, { verifier, nonce, expiresAt: Date.now() + 10 * 60_000 })
  const res = NextResponse.redirect(authorizeUrl(state, verifier, nonce))
  res.cookies.set(STATE_COOKIE, state, cookieOptions(10 * 60))
  res.headers.set("Cache-Control", "no-store")
  return res
}
