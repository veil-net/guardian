import * as React from "react"
import { cn } from "cn"

import { toneFill } from "@/lib/guardian/tone"

/**
 * A cryptographic class (classical, hybrid, post-quantum) as the console says
 * it beside an algorithm: plain words with a square mark, never a badge. The
 * mark carries the level (post-quantum and hybrid are quantum-safe, the accent;
 * classical is at High); the words are a quiet note in the page's colour.
 */

/** A class as its words say it. */
export const CLASS_WORD: Record<string, string> = { pqc: "Post-quantum", hybrid: "Hybrid", classical: "Classical" }

/** Whether a class is quantum-safe: post-quantum, or a hybrid with a post-quantum part. */
export const safeClass = (cls: string | null | undefined) => cls === "pqc" || cls === "hybrid"

/** The class's mark and words. Nothing for a class that is not known. */
export function ClassMark({ cls, className }: { cls: string | undefined | null; className?: string }) {
  if (!cls) return null
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 font-sans text-xs font-normal whitespace-nowrap text-foreground/60",
        className
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0", toneFill[safeClass(cls) ? "ok" : "warn"])} />
      {CLASS_WORD[cls] ?? cls.charAt(0).toUpperCase() + cls.slice(1)}
    </span>
  )
}

/**
 * An algorithm and its class: the name in mono, its `ClassMark` beside it, or
 * under it (`stack`) in a table cell, where a long group (sntrup761x25519-sha512)
 * would otherwise widen the column. `lead` goes before the mark on its line
 * ("TLS 1.2 ·").
 */
export function Algorithm({
  name,
  cls,
  stack = false,
  lead,
  muted = false,
  className,
}: {
  name: React.ReactNode
  cls: string | undefined | null
  stack?: boolean
  lead?: React.ReactNode
  /** The name is a verdict, not an algorithm ("not observed"): muted. */
  muted?: boolean
  className?: string
}) {
  const mark = (lead || cls) && (
    <span className="inline-flex items-center gap-1.5 text-xs text-foreground/60">
      {lead}
      <ClassMark cls={cls} />
    </span>
  )
  return (
    <span className={cn(stack ? "flex min-w-0 flex-col gap-0.5" : "inline-flex flex-wrap items-center gap-1.5", className)}>
      <span className={cn("font-mono text-xs wrap-anywhere", muted && "text-muted-foreground")}>{name}</span>
      {mark}
    </span>
  )
}
