"use client"

/**
 * What ends a record (archiving a realm, deleting an account) as the last
 * section of its page: its name, what it does and what it leaves, and the
 * destructive button that opens its confirmation, apart from everything else
 * the page offers. While the state forbids it, the button stays, disabled,
 * and says why beside it, where the eye already is, so no one reaches the
 * confirmation only to be refused.
 *
 * A record with several such actions (a person's account: sign out, reset,
 * disable, delete) lists them in one section, `items`: each what it does in a
 * line and the button named for it, the ones that cut something off last,
 * below a heavier rule.
 */
import * as React from "react"
import { InfoIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { PanelHeader } from "@/components/console/primitives"

/** One action of an end section's list: what it does, and its control (a button named for it). */
export interface EndItem {
  key: string
  /** What it does and what it leaves, in a line. */
  text: React.ReactNode
  control: React.ReactNode
  /** It cuts something off: listed after the rest, below a heavier rule. */
  destructive?: boolean
}

export function EndSection({
  title,
  meta,
  action,
  onAction,
  reason,
  items,
  className,
  children,
}: {
  /** "Archive office"; with `items`, the section's name: "Account actions". */
  title: string
  /** With `items`, a muted line beside the title: who may. */
  meta?: React.ReactNode
  /** The button's words: "Archive realm". */
  action?: string
  onAction?: () => void
  /** Why the state forbids it now: shown beside the disabled button, which it describes. */
  reason?: string | null
  /** Several actions in one section, each its line and its button. */
  items?: EndItem[]
  className?: string
  /** What it does and what it leaves, in a sentence or two. */
  children?: React.ReactNode
}) {
  const id = React.useId()
  if (items) {
    const kept = items.filter((i) => !i.destructive)
    const ending = items.filter((i) => i.destructive)
    return (
      <section aria-labelledby={`${id}-title`}>
        <Card className={cn("gap-0 py-0", className)}>
          <PanelHeader title={<span id={`${id}-title`}>{title}</span>} meta={meta} />
          <ul>
            {[...kept, ...ending].map((i, n) => (
              <li
                key={i.key}
                className={cn(
                  "flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 last:border-b-0",
                  // The first that cuts something off sits below a heavier rule.
                  i.destructive && n === kept.length && kept.length > 0 && "border-t-4 border-t-muted"
                )}
              >
                <p className="min-w-0 grow basis-48 text-xs/relaxed text-foreground/60">{i.text}</p>
                <span className="shrink-0">{i.control}</span>
              </li>
            ))}
          </ul>
        </Card>
      </section>
    )
  }
  return (
    <section aria-labelledby={`${id}-title`}>
      <Card className={cn("flex-row flex-wrap items-center gap-4 p-4", className)}>
        <div className="flex min-w-0 grow basis-105 flex-col gap-1">
          <h2 id={`${id}-title`} className="text-sm font-semibold">
            {title}
          </h2>
          <p className="text-xs/relaxed text-foreground/60">{children}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {reason && (
            <span id={`${id}-why`} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <InfoIcon aria-hidden className="size-3.5 shrink-0" />
              {reason}
            </span>
          )}
          <Button
            variant="destructive"
            onClick={onAction}
            disabled={!!reason}
            focusableWhenDisabled
            aria-describedby={reason ? `${id}-why` : undefined}
            className="data-disabled:opacity-50"
          >
            {action}
          </Button>
        </div>
      </Card>
    </section>
  )
}
