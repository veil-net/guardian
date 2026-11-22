"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useSessionStore } from "@/stores/session"

/** Where every tab of this console records the last time somebody used it. */
const ACTIVITY_KEY = "guardian:activity"

/** What counts as somebody at the console. A poll or a timer does not. */
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart"] as const

/** How long before the sign-out the console asks whether anybody is there. */
const WARN_MS = 60_000

/**
 * Signs out once nobody has used the console for the idle period Keycloak gave
 * this sign-in (AC-11), and asks a minute before (WCAG 2.2.1).
 *
 * Keycloak cannot do it alone here: the console polls, every poll can refresh
 * the token, and to Keycloak a refreshed token is a session in use. So the
 * console itself watches for a person -- a key, a click, a scroll, a touch, or
 * the window brought back into focus -- and only that resets the clock. Shared
 * by every tab of the console, so a tab left open in the background does not
 * end the session of the one in use, and staying in one tab closes the warning
 * in all of them.
 *
 * The warning is an alert dialog, announced once: the seconds it counts down
 * are for the eye, and a screen reader hears "less than a minute". Staying --
 * the button, Escape, or any activity at all -- starts the clock again.
 */
export function IdleSignOut() {
  // The session alone, not the fleet: an outside auditor's console has it too.
  const idleSeconds = useSessionStore((s) => s.session.idleSeconds)
  const live = useSessionStore((s) => s.mode === "live")
  const router = useRouter()
  const form = React.useRef<HTMLFormElement>(null)
  const stayButton = React.useRef<HTMLButtonElement>(null)
  const idleMs = idleSeconds * 1000
  const warnMs = Math.min(WARN_MS, idleMs / 2)

  /** What is left before the sign-out while the warning is up, else null. */
  const [left, setLeft] = React.useState<number | null>(null)
  // The clock's own actions, for the dialog's buttons: set by the effect.
  const stay = React.useRef<() => void>(() => undefined)
  const leave = React.useRef<() => void>(() => undefined)

  React.useEffect(() => {
    let last = Date.now()
    let written = 0
    let ended = false
    const shared = () => {
      try {
        return Number(window.localStorage.getItem(ACTIVITY_KEY)) || 0
      } catch {
        return 0
      }
    }
    const write = (at: number) => {
      written = at
      try {
        window.localStorage.setItem(ACTIVITY_KEY, String(at))
      } catch {
        // Storage refused (a private window): this tab's own clock still runs.
      }
    }
    const used = () => {
      last = Date.now()
      // Written at most every few seconds: a scroll fires dozens of these.
      if (last - written >= 5_000) write(last)
    }
    const end = () => {
      if (ended) return
      ended = true
      window.clearInterval(timer)
      setLeft(null)
      if (live) form.current?.requestSubmit()
      else router.push("/login")
    }
    const check = () => {
      if (ended) return
      const remaining = Math.max(last, shared()) + idleMs - Date.now()
      if (remaining <= 0) return end()
      setLeft(remaining <= warnMs ? remaining : null)
    }
    stay.current = () => {
      last = Date.now()
      write(last)
      setLeft(null)
    }
    leave.current = end

    for (const event of ACTIVITY) window.addEventListener(event, used, { passive: true, capture: true })
    // The window itself coming back into focus, not an element in it: a
    // listener on the window without capture hears only that, so the warning
    // focusing its own button does not count as somebody there.
    window.addEventListener("focus", used)
    // A laptop that slept past the deadline signs out as it wakes, not a tick later.
    document.addEventListener("visibilitychange", check)
    // Every second, so the warning opens on time and counts down; a tick that
    // changes nothing renders nothing.
    const timer = window.setInterval(check, 1_000)
    return () => {
      for (const event of ACTIVITY) window.removeEventListener(event, used, { capture: true })
      window.removeEventListener("focus", used)
      document.removeEventListener("visibilitychange", check)
      window.clearInterval(timer)
    }
  }, [idleMs, warnMs, live, router])

  const seconds = Math.ceil((left ?? 0) / 1000)
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

  return (
    <>
      <Dialog open={left !== null} onOpenChange={(open) => !open && stay.current()}>
        <DialogContent role="alertdialog" showCloseButton={false} initialFocus={stayButton}>
          <DialogHeader>
            <DialogTitle>Session about to expire</DialogTitle>
            <DialogDescription>
              Due to inactivity, you will be signed out in{" "}
              <span aria-hidden>
                <span className="font-medium text-foreground tabular-nums">{clock}</span>.
              </span>
              <span className="sr-only">less than a minute.</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => leave.current()}>
              Sign out
            </Button>
            <Button ref={stayButton} onClick={() => stay.current()}>
              Stay signed in
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* The same sign-out as the menu's: a POST, ending the Keycloak session too. */}
      <form ref={form} action="/api/auth/logout" method="post" hidden />
    </>
  )
}
