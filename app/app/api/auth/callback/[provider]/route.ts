import { NextResponse, type NextRequest } from "next/server"

import { whoAmI } from "@/lib/server/api"
import { liveConfig } from "@/lib/server/config"
import { exchangeCode, verifyIdToken } from "@/lib/server/oidc"
import { cookieOptions, createSession, SESSION_COOKIE, STATE_COOKIE, takePending } from "@/lib/server/session"

/** Where Keycloak sends the browser back: `${GUARDIAN_APP_URL}/api/auth/callback/*`. */
export async function GET(request: NextRequest) {
  const { appUrl } = liveConfig()
  const params = request.nextUrl.searchParams
  const fail = (reason: string) => {
    const res = NextResponse.redirect(`${appUrl}/login?error=${encodeURIComponent(reason)}`)
    res.cookies.delete(STATE_COOKIE)
    return res
  }

  if (params.get("error")) return fail(params.get("error_description") ?? params.get("error")!)
  const state = params.get("state")
  const code = params.get("code")
  if (!state || !code || request.cookies.get(STATE_COOKIE)?.value !== state) {
    return fail("The sign-in did not start in this browser. Try again.")
  }
  const pending = takePending(state)
  if (!pending) return fail("The sign-in took too long. Try again.")

  try {
    const tokens = await exchangeCode(code, pending.verifier)
    verifyIdToken(tokens.idToken, pending.nonce)
    const user = await whoAmI(tokens.accessToken)
    const id = createSession({ tokens, user })
    const res = NextResponse.redirect(`${appUrl}${pending.returnTo}`)
    res.cookies.set(SESSION_COOKIE, id, cookieOptions(Math.floor((tokens.refreshExpiresAt - Date.now()) / 1000)))
    res.cookies.delete(STATE_COOKIE)
    return res
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Sign-in failed.")
  }
}
