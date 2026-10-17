import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { connection } from "next/server"

import { LoginForm, type LoginSettings } from "@/components/login-form"
import { DEPLOYMENT } from "@/lib/guardian/fixtures"
import { signInError } from "@/lib/guardian/sign-in"
import { currentSession } from "@/lib/server/api"
import { dataMode, liveConfig } from "@/lib/server/config"

export const metadata: Metadata = { title: "Sign in" }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams
  // The mode is the running container's environment, not the build's.
  await connection()
  // Built here, on the server, so the fixture fleet never ships to a browser. The
  // error is read the same way in both modes, so the UI suite proves the rule.
  let settings: LoginSettings = {
    live: false,
    host: DEPLOYMENT.host,
    identityMode: DEPLOYMENT.identityMode,
    error: signInError(error),
  }
  if (dataMode() === "live") {
    // Keycloak out of reach: the sign-in page, which says so when it fails.
    if (await currentSession().catch(() => undefined)) redirect("/dashboard")
    const c = liveConfig()
    settings = { live: true, host: new URL(c.appUrl).host, identityMode: c.identityMode, error: signInError(error) }
  }
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted px-6 py-10">
      <div className="w-full max-w-sm md:max-w-4xl">
        <LoginForm settings={settings} />
      </div>
    </div>
  )
}
