"use client"

/**
 * The console's motion, in one place: every page, step and edit moves with
 * these presets and nothing else, so the console moves as one system. A reader
 * who asked for less motion gets none: every animation lands at once.
 */
import * as React from "react"
import { MotionConfig, MotionGlobalConfig, type Transition } from "motion/react"

// Set before anything mounts, and kept in step with the setting. Motion runs
// some animations off the Web Animations API, where nothing waiting on
// `document.getAnimations()` would see them finish; landing at once is what a
// reader who asked for less motion wants anyway.
if (typeof window !== "undefined") {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")
  MotionGlobalConfig.skipAnimations = reduce.matches
  reduce.addEventListener("change", (e) => (MotionGlobalConfig.skipAnimations = e.matches))
}

/** Out quickly, settle gently: no bounce. */
const ease: Transition["ease"] = [0.2, 0, 0, 1]

/** Mounted once around the console. */
export function ConsoleMotion({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.2, ease }}>
      {children}
    </MotionConfig>
  )
}

/** A page or panel arriving: a fade and an 8 px rise. */
export const enter = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.24, ease },
}

/**
 * Siblings arriving one after another — the dashboard's tiles, the realm cards:
 * `stagger` on the parent, `staggerItem` on each child. 30 ms apart, so five
 * take 150 ms in all.
 */
export const stagger = {
  initial: "hidden",
  animate: "shown",
  variants: { hidden: {}, shown: { transition: { staggerChildren: 0.03 } } },
}
export const staggerItem = {
  variants: { hidden: { opacity: 0, y: 6 }, shown: { opacity: 1, y: 0, transition: { duration: 0.22, ease } } },
}

/**
 * The marker of what is chosen moving to the new choice: the sidebar's current
 * page, a filter's thumb, the palette's highlight. A shared layout animation,
 * so the marker carries `layoutId` and this transition.
 */
export const slide: Transition = { type: "tween", duration: 0.22, ease }

/** Rows replaced by the operator's own filter or page, keyed on them: never by a poll. */
export const rowsIn = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.18, ease },
}

/** Something that opens, under the pointer: a 2 px lift, and pressed, it settles. */
export const lift = {
  whileHover: { y: -2 },
  whileTap: { y: 0, scale: 0.99 },
  transition: { duration: 0.2, ease },
}

/** A section opening or closing in place, inside `AnimatePresence initial={false}`. */
export const collapse = {
  initial: { height: 0, opacity: 0 },
  animate: { height: "auto", opacity: 1 },
  exit: { height: 0, opacity: 0 },
  transition: { duration: 0.22, ease },
  style: { overflow: "hidden" },
}

/** A meter filling as its page arrives; a later reading sets it without moving. */
export const fill = {
  initial: { scaleX: 0 },
  animate: { scaleX: 1 },
  transition: { duration: 0.25, ease },
  style: { originX: 0 },
}

/** One state giving way to another in place: a value and its edit form. */
export const swap = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.15 },
}

/** A step sliding in from the side the operator moved to; `custom` is that side, 1 or -1. */
export const stepMotion = {
  variants: {
    from: (dir: number) => ({ opacity: 0, x: 16 * dir }),
    at: { opacity: 1, x: 0 },
    to: (dir: number) => ({ opacity: 0, x: -16 * dir }),
  },
  initial: "from",
  animate: "at",
  exit: "to",
  transition: { duration: 0.18, ease },
}
