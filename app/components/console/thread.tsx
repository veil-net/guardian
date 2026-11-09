"use client"

/**
 * A conversation on a record, in the order it happened, on a rule down its
 * left: each entry what it was (Comment, Answer, Accepted), by whom and when,
 * then its words -- a comment on the muted surface, an answer in the page's
 * own, with what it points at under it -- and a decision its mark. What the
 * record waits on next closes it, a dashed square and a line ("Awaiting a
 * decision by the audit's external auditors"). An audit's request uses it.
 */
import type * as React from "react"
import { cn } from "cn"

import { StatusDot } from "@/components/console/primitives"
import type { Tone } from "@/lib/guardian/tone"

export interface ThreadEntry {
  key: string
  /** What it was, in a word: "Comment", "Answer", "Accepted". */
  kind: string
  who: string
  /** When, as the record says it: "24 Oct 10:00 UTC". */
  at: string
  /** A decision's level, its mark ahead of the word. */
  tone?: Tone
  /** Its words. */
  body?: React.ReactNode
  /** A comment, on the muted surface; otherwise the words read in the page's own. */
  quote?: boolean
  /** Under the words: what an answer points at. */
  children?: React.ReactNode
}

export function Thread({
  entries,
  label,
  pending,
  className,
}: {
  entries: ThreadEntry[]
  /** Its name for a screen reader: "Activity on Break-glass account". */
  label: string
  /** What it waits on next, said last. */
  pending?: React.ReactNode
  className?: string
}) {
  if (!entries.length && !pending) return null
  return (
    <ol aria-label={label} className={cn("flex flex-col gap-3 border-l-2 pl-3.5", className)}>
      {entries.map((e) => (
        <li key={e.key} className="flex flex-col gap-1.5">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            {e.tone && <StatusDot tone={e.tone} className="size-2" />}
            <b className="font-semibold text-foreground/60">{e.kind}</b>{" "}
            <span>
              by <span className="font-mono">{e.who}</span>, {e.at}
            </span>
          </span>
          {e.body && <p className={cn("text-sm whitespace-pre-line", e.quote && "bg-muted px-2.5 py-2")}>{e.body}</p>}
          {e.children}
        </li>
      ))}
      {pending && (
        <li className="flex items-center gap-2 text-xs text-muted-foreground">
          <span aria-hidden className="size-2 shrink-0 border border-dashed border-muted-foreground" />
          {pending}
        </li>
      )}
    </ol>
  )
}
