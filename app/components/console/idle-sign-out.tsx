"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { useConsole } from "@/hooks/use-console"

/** Where every tab of this console records the last time somebody used it. */
const ACTIVITY_KEY = "guardian:activity"

/** What counts as somebody at the console. A poll, a focus or a timer does not. */
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart"] as const

/**
 * Signs out once nobody has used the console for the idle period Keycloak gave
 * this sign-in (AC-11).
 *
 * Keycloak cannot do it alone here: the console polls, every poll can refresh
 * the token, and to Keycloak a refreshed token is a session in use. So the
 * console itself watches for a person -- a key, a click, a scroll, a touch --
 * and only that resets the clock. Shared by every tab of the console, so a tab
 * left open in the background does not end the session of the one in use.
 */
export function IdleSignOut() {
  const g = useConsole()
  const router = useRouter()
  const form = React.useRef<HTMLFormElement>(null)
  const idleMs = g.session.idleSeconds * 1000
  const live = g.live

  React.useEffect(() => {
    let last = Date.now()
    let written = 0
    const shared = () => {
      try {
        return Number(window.localStorage.getItem(ACTIVITY_KEY)) || 0
      } catch {
        return 0
      }
    }
    const used = () => {
      last = Date.now()
      // Written at most every few seconds: a scroll fires dozens of these.
      if (last - written < 5_000) return
      written = last
      try {
        window.localStorage.setItem(ACTIVITY_KEY, String(last))
      } catch {
        // Storage refused (a private window): this tab's own clock still runs.
      }
    }
    const check = () => {
      if (Date.now() - Math.max(last, shared()) < idleMs) return
      window.clearInterval(timer)
      if (live) form.current?.requestSubmit()
      else router.push("/login")
    }

    for (const event of ACTIVITY) window.addEventListener(event, used, { passive: true, capture: true })
    // A laptop that slept past the deadline signs out as it wakes, not a tick later.
    document.addEventListener("visibilitychange", check)
    const timer = window.setInterval(check, 15_000)
    return () => {
      for (const event of ACTIVITY) window.removeEventListener(event, used, { capture: true })
      document.removeEventListener("visibilitychange", check)
      window.clearInterval(timer)
    }
  }, [idleMs, live, router])

  // The same sign-out as the menu's: a POST, ending the Keycloak session too.
  return <form ref={form} action="/api/auth/logout" method="post" hidden />
}
