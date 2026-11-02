"use client"

import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useConsole } from "@/hooks/use-console"

/**
 * Copies one value a person would otherwise retype — a command, a digest, a
 * pin — from the icon beside it: a quiet ghost mark that turns to a tick for a
 * moment once it has, and says so to a screen reader. A browser that refuses
 * the clipboard is told in a toast.
 */
export function CopyButton({
  value,
  label,
  size = "icon-xs",
  className,
}: {
  value: string
  /** What it copies, as its name: "Copy the command". */
  label: string
  /** `icon-lg` where it is a phone's standalone target. */
  size?: "icon-xs" | "icon-sm" | "icon-lg"
  className?: string
}) {
  const g = useConsole()
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            className={cn("text-muted-foreground", className)}
            onClick={async (e) => {
              // Inside a row that opens something: the tap is the copy's alone.
              e.stopPropagation()
              try {
                await navigator.clipboard.writeText(value)
                setCopied(true)
              } catch {
                g.flash("The browser refused clipboard access. Select it and copy it instead.")
              }
            }}
          />
        }
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        <span className="sr-only" aria-live="polite">
          {copied ? "Copied" : ""}
        </span>
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : label}</TooltipContent>
    </Tooltip>
  )
}
