import { NextResponse, type NextRequest } from "next/server"

import { liveConfig } from "@/lib/server/config"
import { authorizeUrl } from "@/lib/server/oidc"
import { cookieOptions, randomToken, returnPath, savePending, STATE_COOKIE } from "@/lib/server/session"

/**
 * Starts sign-in: a PKCE verifier and state held here, the state also in a
 * short-lived cookie so the callback can tell it was this browser that began.
 * It lands on the dashboard, or, where an AI client sent the person to approve
 * a link to their agent, back on that approval page (`?next=`, `returnPath`):
 * held here with the state, never carried through Keycloak.
 */
export async function GET(request: NextRequest) {
  liveConfig()
  const state = randomToken()
  const verifier = randomToken()
  const nonce = randomToken()
  const returnTo = returnPath(request.nextUrl.searchParams.get("next"))
  savePending(state, { verifier, nonce, expiresAt: Date.now() + 10 * 60_000, ...(returnTo ? { returnTo } : {}) })
  const res = NextResponse.redirect(authorizeUrl(state, verifier, nonce))
  res.cookies.set(STATE_COOKIE, state, cookieOptions(10 * 60))
  res.headers.set("Cache-Control", "no-store")
  return res
}
