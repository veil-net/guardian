import * as React from "react"
import { InfoIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react"
import { cn } from "cn"

import type { Tone } from "@/lib/guardian/tone"

/**
 * What a finding comes to, said first in its sheet: a block in its level's
 * soft tint (the badge's, weighed for a block of text), an icon, the verdict
 * in bold and what it means after it, every word in the page's colour. One per
 * sheet, above the facts that back it.
 */

const TINT: Record<Tone, string> = {
  bad: "bg-destructive/10 dark:bg-destructive/20",
  warn: "bg-destructive/6 dark:bg-destructive/10",
  default: "bg-foreground/6 dark:bg-foreground/10",
  ok: "bg-sidebar-primary/10",
  muted: "bg-muted",
}

const ICON: Record<Tone, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  bad: TriangleAlertIcon,
  warn: TriangleAlertIcon,
  default: InfoIcon,
  ok: ShieldCheckIcon,
  muted: InfoIcon,
}

export function FindingCallout({
  tone,
  verdict,
  label = "Finding",
  className,
  children,
}: {
  tone: Tone
  /** The verdict in a few words, bold: "RSA key transport, no forward secrecy." */
  verdict: React.ReactNode
  /** Its name for a screen reader, as a region. */
  label?: string
  className?: string
  /** What the verdict means, after it. */
  children?: React.ReactNode
}) {
  const Icon = ICON[tone]
  return (
    <section aria-label={label} className={cn("flex gap-3 px-4 py-3 text-sm text-foreground", TINT[tone], className)}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0">
        <b className="font-semibold">{verdict}</b> {children}
      </p>
    </section>
  )
}
