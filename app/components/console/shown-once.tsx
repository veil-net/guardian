"use client"

/**
 * A secret handed over once (a temporary password, a key made here): the
 * medium tint as a block with the key's mark, "Shown once." in bold and what
 * the secret is after it, every word the page's colour; then the secret itself,
 * labelled, with Copy beside it, or the button that saves it. Nothing keeps a
 * copy, so nothing here can fetch it again.
 */
import * as React from "react"
import { CheckIcon, CopyIcon, KeyRoundIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { useConsole } from "@/hooks/use-console"

/** The warning, as the wording guide has it for a secret that cannot be fetched again. */
export const SHOWN_ONCE = "Shown once. Copy it now; it cannot be retrieved later."

export function ShownOnce({
  title = SHOWN_ONCE,
  secret,
  action,
  className,
  children,
}: {
  /** The warning in bold: a file says "Download it now". */
  title?: string
  /** A value to copy, under its visible label, which names it for a screen reader too. */
  secret?: { label: string; value: string }
  /** In the secret's place: the button that saves it, and what it says once it has. */
  action?: React.ReactNode
  className?: string
  /** What the secret is and what happens next, after the warning. */
  children: React.ReactNode
}) {
  const id = React.useId()
  return (
    <section aria-labelledby={`${id}-warning`} className={cn("flex flex-col gap-3", className)}>
      <div className="flex gap-2.5 bg-foreground/24 px-3 py-2.5 text-sm dark:bg-foreground/16">
        <KeyRoundIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0">
          <b id={`${id}-warning`} className="font-semibold">
            {title}
          </b>{" "}
          {children}
        </p>
      </div>
      {secret && <Secret label={secret.label} value={secret.value} />}
      {action && <div className="flex flex-wrap items-center gap-3">{action}</div>}
    </section>
  )
}

/** The secret under its label, selectable whole, with Copy beside it. */
function Secret({ label, value }: { label: string; value: string }) {
  const g = useConsole()
  const id = React.useId()
  const [copied, setCopied] = React.useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      g.flash("Clipboard access was denied. Copy the value manually.")
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="text-sm font-medium">
        {label}
      </span>
      <div className="flex items-stretch gap-2">
        <output
          aria-labelledby={id}
          data-sensitive
          className="min-w-0 flex-1 bg-muted px-3 py-2 font-mono text-base break-all select-all"
        >
          {value}
        </output>
        <Button type="button" variant="outline" className="h-auto" onClick={copy}>
          {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  )
}
