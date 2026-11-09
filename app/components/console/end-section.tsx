"use client"

/**
 * What ends a record (archiving a realm, deleting an account) as the last
 * section of its page: its name, what it does and what it leaves, and the
 * destructive button that opens its confirmation, apart from everything else
 * the page offers. While the state forbids it, the button stays, disabled,
 * and says why beside it, where the eye already is, so no one reaches the
 * confirmation only to be refused.
 */
import * as React from "react"
import { InfoIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"

export function EndSection({
  title,
  action,
  onAction,
  reason,
  className,
  children,
}: {
  /** "Archive office". */
  title: string
  /** The button's words: "Archive realm". */
  action: string
  onAction: () => void
  /** Why the state forbids it now: shown beside the disabled button, which it describes. */
  reason?: string | null
  className?: string
  /** What it does and what it leaves, in a sentence or two. */
  children: React.ReactNode
}) {
  const id = React.useId()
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
