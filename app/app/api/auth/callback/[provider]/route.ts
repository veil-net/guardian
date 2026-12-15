import { NextResponse, type NextRequest } from "next/server"

import { whoAmI } from "@/lib/server/api"
import { liveConfig } from "@/lib/server/config"
import { exchangeCode, verifyIdToken } from "@/lib/server/oidc"
import { cookieOptions, createSession, ONBOARDING_LATER, SESSION_COOKIE, STATE_COOKIE, takePending } from "@/lib/server/session"
import type { SignInError } from "@/lib/guardian/sign-in"

/** Where Keycloak sends the browser back: `${GUARDIAN_APP_URL}/api/auth/callback/*`. */
export async function GET(request: NextRequest) {
  const { appUrl } = liveConfig()
  const params = request.nextUrl.searchParams
  // A code, never text: the sign-in page says only its own sentences, so no
  // link can put words of its choosing on the genuine page. The detail goes to
  // this server's log, where an administrator can read it. A sign-in that was
  // to return to an AI client's approval page keeps that return
  // (`returnPath`), so the next attempt still goes back to the request.
  const fail = (code: SignInError, detail?: string, returnTo?: string) => {
    if (detail) console.error(`Sign-in failed (${code}): ${detail}`)
    const next = returnTo ? `&next=${encodeURIComponent(returnTo)}` : ""
    const res = NextResponse.redirect(`${appUrl}/login?error=${code}${next}`)
    res.cookies.delete(STATE_COOKIE)
    res.headers.set("Cache-Control", "no-store")
    return res
  }

  const state = params.get("state")
  const ours = !!state && request.cookies.get(STATE_COOKIE)?.value === state
  if (params.get("error")) {
    const refused = ours ? takePending(state) : undefined
    return fail("refused", params.get("error_description") ?? params.get("error")!, refused?.returnTo)
  }
  const code = params.get("code")
  if (!state || !code || !ours) return fail("elsewhere")
  const pending = takePending(state)
  if (!pending) return fail("expired")

  try {
    const tokens = await exchangeCode(code, pending.verifier)
    verifyIdToken(tokens.idToken, pending.nonce)
    const user = await whoAmI(tokens.accessToken)
    // What the refresh token had left as it was issued is the idle period
    // Keycloak holds this sign-in to; the console signs out after as long idle.
    const idleSeconds = Math.max(60, Math.floor((tokens.refreshExpiresAt - Date.now()) / 1000))
    const id = createSession({ tokens, user, idleSeconds })
    const res = NextResponse.redirect(`${appUrl}${pending.returnTo ?? "/overview"}`)
    // No Max-Age: the cookie lasts as long as the browser does, and the
    // session behind it as long as this server holds it -- until its refresh
    // token lapses, Keycloak refuses one, or the console signs out idle. A
    // Max-Age set here was the refresh token's first life, and dropped the
    // cookie mid-session however busy the operator was.
    res.cookies.set(SESSION_COOKIE, id, cookieOptions())
    res.cookies.delete(STATE_COOKIE)
    // A new sign-in is asked "Connect your AI" afresh, if it is still due.
    res.cookies.delete(ONBOARDING_LATER)
    res.headers.set("Cache-Control", "no-store")
    return res
  } catch (e) {
    return fail("failed", e instanceof Error ? e.message : String(e), pending.returnTo)
  }
}
