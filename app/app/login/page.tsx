import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { connection } from "next/server"

import { LoginForm } from "@/components/login-form"
import { currentSession } from "@/lib/server/api"
import { dataMode, liveConfig } from "@/lib/server/config"

export const metadata: Metadata = { title: "Sign in" }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams
  // The mode is the running container's environment, not the build's.
  await connection()
  let settings
  if (dataMode() === "live") {
    if (await currentSession()) redirect("/dashboard")
    const c = liveConfig()
    settings = { live: true, host: new URL(c.appUrl).host, identityMode: c.identityMode, error }
  }
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted px-6 py-10">
      <div className="w-full max-w-sm md:max-w-4xl">
        <LoginForm settings={settings} />
      </div>
    </div>
  )
}
