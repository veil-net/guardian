"use client"

import * as React from "react"

import { FIXTURE_NOW, setNow } from "@/lib/guardian/format"
import type { DeploymentSettings } from "@/lib/guardian/map"
import type { Session } from "@/lib/guardian/types"
import { useSessionStore } from "@/stores/session"

export interface SessionInit {
  mode: "live" | "fixtures"
  session: Session
  settings: DeploymentSettings
}

/**
 * Hands what the server layout read — the operator, the mode, the deployment's
 * settings — to the session store, once, in the browser.
 *
 * Only in the browser: the stores are module-level, and a server rendering many
 * requests at once must never hold one person's session in them. Nothing the
 * server renders reads them — the console waits for its first read of the fleet
 * before showing anything — so the two renders still agree.
 */
export function SessionHydrator({ init, children }: { init: SessionInit; children: React.ReactNode }) {
  React.useState(() => {
    if (typeof window === "undefined") return
    // Fixture dates are written against a fixed instant; live ones against the clock.
    setNow(init.mode === "fixtures" ? FIXTURE_NOW : null)
    useSessionStore.getState().hydrate(init)
  })
  // Keep the store in sync when router.refresh() delivers an updated SessionInit
  // (e.g. live role transition between ConsoleGate and OutsideShell).
  React.useEffect(() => {
    setNow(init.mode === "fixtures" ? FIXTURE_NOW : null)
    useSessionStore.getState().hydrate(init)
  }, [init])
  return children
}
