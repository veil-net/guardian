import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { connection } from "next/server"

import { LoginForm, type LoginSettings } from "@/components/login-form"
import { returnPath, signInHref } from "@/lib/guardian/agent-link"
import { DEPLOYMENT } from "@/lib/guardian/fixtures"
import { signInError } from "@/lib/guardian/sign-in"
import { currentSession } from "@/lib/server/api"
import { dataMode, liveConfig } from "@/lib/server/config"

export const metadata: Metadata = { title: "Sign in" }

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[] }>
}) {
  const { error, next } = await searchParams
  const errorCode = typeof error === "string" ? error : undefined
  const nextPath = typeof next === "string" ? next : null
  // The mode is the running container's environment, not the build's.
  await connection()
  const signInUrl = signInHref(nextPath)
  // Built here, on the server, so the fixture fleet never ships to a browser. The
  // error is read the same way in both modes, so the UI suite proves the rule.
  let settings: LoginSettings = {
    live: false,
    host: DEPLOYMENT.host,
    name: DEPLOYMENT.name,
    profile: DEPLOYMENT.profile,
    identityMode: DEPLOYMENT.identityMode,
    // As the fixture deployment's profile, us-dod, has it. Drawn live only: on fixtures the form stands in for Keycloak's.
    loginBanner: true,
    error: signInError(errorCode),
    signInHref: signInUrl,
  }
  if (dataMode() === "live") {
    // Keycloak out of reach: the sign-in page, which says so when it fails.
    if (await currentSession().catch(() => undefined)) redirect(returnPath(nextPath) ?? "/overview")
    const c = liveConfig()
    // No route answers before sign-in with the deployment's name: the host and the profile say where this is.
    // Whether Keycloak shows the use notice is no secret: its own sign-in page shows it to anyone.
    settings = {
      live: true,
      host: new URL(c.appUrl).host,
      profile: c.profile,
      identityMode: c.identityMode,
      loginBanner: c.loginBanner,
      error: signInError(errorCode),
      signInHref: signInUrl,
    }
  }
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted px-6 py-10">
      <div className="w-full max-w-md md:max-w-240">
        <LoginForm settings={settings} />
      </div>
    </div>
  )
}
