"use client"

/**
 * A record of status changes, newest first: each change its day, the status
 * it left (muted) and the one it came to (in the page's colour), each its
 * mark and word, and the figure it stood at then ("1 of 17"). The oldest says
 * where the record starts ("First run") in place of a status left. Only
 * changes are recorded, so each day is exactly when the status began.
 */
import type * as React from "react"
import { ArrowRightIcon } from "lucide-react"
import { cn } from "cn"

import { StatusDot } from "@/components/console/primitives"
import type { Tone } from "@/lib/guardian/tone"

export interface StatusWord {
  tone: Tone
  word: string
}

export interface StatusChange {
  key: string
  /** The day it changed: "27 Oct 2026". */
  at: React.ReactNode
  /** The status it left; none for where the record starts. */
  from: StatusWord | null
  to: StatusWord
  /** Where the record starts, in place of a status left: "First run". */
  start?: string
  /** What it stood at then, at the end of the line: "1 of 17". */
  figure?: React.ReactNode
  /** The figure says nothing is wrong: muted. */
  quiet?: boolean
}

function Word({ s, strong = false }: { s: StatusWord; strong?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", strong ? "font-medium" : "text-foreground/60")}>
      <StatusDot tone={s.tone} className="size-2" />
      {s.word}
    </span>
  )
}

export function StatusHistory({ changes, label, className }: { changes: StatusChange[]; label: string; className?: string }) {
  return (
    <ol aria-label={label} className={cn("divide-y border text-sm", className)}>
      {changes.map((c) => (
        <li key={c.key} className="grid min-h-10 grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-4 px-3 py-2 max-sm:grid-cols-[5.5rem_minmax(0,1fr)_auto] max-sm:gap-3">
          <span className="font-mono text-xs text-foreground/60 tabular-nums">{c.at}</span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {c.from ? (
              <>
                <Word s={c.from} />
                <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <span className="sr-only"> to </span>
              </>
            ) : (
              c.start && <span className="text-xs text-muted-foreground">{c.start}</span>
            )}
            <Word s={c.to} strong={!!c.from} />
          </span>
          {c.figure !== undefined && <span className={cn("font-mono text-xs tabular-nums", c.quiet && "text-muted-foreground")}>{c.figure}</span>}
        </li>
      ))}
    </ol>
  )
}
