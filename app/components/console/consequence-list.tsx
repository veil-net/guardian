"use client"

/**
 * What a destructive confirmation does, in the order it happens: each line its
 * when (Now, a date, Undo) and its what, on the critical tint, so the
 * consequence is read before the button that commits to it. One per dialog,
 * under its title; the typed confirmation, if any, follows it.
 */
import * as React from "react"
import { cn } from "cn"

export interface Consequence {
  key: string
  /** When it happens, a word or a date: "Now", "27 Sep 2026", "Undo". */
  when: React.ReactNode
  what: React.ReactNode
}

export function ConsequenceList({
  items,
  label = "What happens",
  className,
}: {
  items: Consequence[]
  /** Its name for a screen reader. */
  label?: string
  className?: string
}) {
  return (
    <dl aria-label={label} className={cn("bg-destructive/12 px-3 py-0.5 text-sm dark:bg-destructive/26", className)}>
      {items.map((c) => (
        <div key={c.key} className="grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-3 border-b border-foreground/10 py-2.5 last:border-b-0">
          <dt className="text-xs font-semibold text-foreground/60 tabular-nums">{c.when}</dt>
          <dd className="min-w-0">{c.what}</dd>
        </div>
      ))}
    </dl>
  )
}
