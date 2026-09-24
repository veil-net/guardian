"use client"

import * as React from "react"

/**
 * Light or dark, as the `.dark` class on `<html>` that `globals.css` keys its
 * tokens on. The choice is kept in localStorage; with none, the system's
 * preference decides. `themeScript` runs before paint so a dark page never
 * flashes light.
 */
export const themeScript = `try{var t=localStorage.getItem("theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark")}catch(e){}`

type Theme = "light" | "dark"

const listeners = new Set<() => void>()

function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

const getSnapshot = (): Theme => (document.documentElement.classList.contains("dark") ? "dark" : "light")
const getServerSnapshot = (): Theme => "light"

export function useTheme() {
  const theme = React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  const setTheme = React.useCallback((t: Theme) => {
    document.documentElement.classList.toggle("dark", t === "dark")
    try {
      localStorage.setItem("theme", t)
    } catch {
      // Private windows may refuse storage; the class still applies for this visit.
    }
    listeners.forEach((l) => l())
  }, [])
  const toggle = React.useCallback(() => setTheme(getSnapshot() === "dark" ? "light" : "dark"), [setTheme])
  return { theme, setTheme, toggle }
}
