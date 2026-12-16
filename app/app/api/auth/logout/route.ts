import { NextResponse, type NextRequest } from "next/server"

import { liveConfig } from "@/lib/server/config"
import { endSessionUrl } from "@/lib/server/oidc"
import { destroySession, ONBOARDING_LATER, readSession, SESSION_COOKIE } from "@/lib/server/session"

/**
 * Ends the console session here and the Keycloak session behind it. A POST from
 * a form, so a link on another site cannot sign anyone out.
 */
export async function POST(request: NextRequest) {
  const { appUrl } = liveConfig()
  if (request.headers.get("origin") !== new URL(appUrl).origin) {
    return NextResponse.json(
      { message: "Cross-origin sign-out refused." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    )
  }
  const id = request.cookies.get(SESSION_COOKIE)?.value
  const idToken = readSession(id)?.tokens.idToken
  destroySession(id)
  const res = NextResponse.redirect(endSessionUrl(idToken), 303)
  res.cookies.delete(SESSION_COOKIE)
  res.cookies.delete(ONBOARDING_LATER)
  res.headers.set("Cache-Control", "no-store")
  return res
}
