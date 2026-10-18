"use client"

import * as React from "react"
import { InfoIcon } from "lucide-react"
import { cn } from "cn"

import { FieldLabel } from "@/components/ui/field"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/**
 * The why behind a label, on demand: an info mark that opens a short tooltip on
 * hover or keyboard focus, and on a tap, which a tooltip alone never opens on.
 * The visible copy stays a label and a few words; this holds the rest.
 */
export function InfoTip({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        type="button"
        aria-label={label}
        onClick={(e) => {
          // Inside a label or a row that opens something: the tap is the mark's alone.
          // It only opens: under a pointer, hover has opened it already, and a
          // click that closed it again would read as broken. Leaving closes it.
          e.preventDefault()
          e.stopPropagation()
          setOpen(true)
        }}
        className={cn(
          // A 16 px mark with a 32 px reach, so a thumb finds it.
          "relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center align-middle font-normal text-muted-foreground outline-none after:absolute after:-inset-2 hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          className
        )}
      >
        <InfoIcon aria-hidden className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent className="text-pretty">{children}</TooltipContent>
    </Tooltip>
  )
}

/**
 * A field's label with its why beside it: outside the label, so the field's
 * name stays the label alone rather than "Compartments About compartments".
 */
export function LabelWithInfo({
  htmlFor,
  info,
  infoLabel,
  children,
}: {
  htmlFor: string
  info: React.ReactNode
  /** The mark's own name: "About compartments". */
  infoLabel: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-1.5">
      <FieldLabel htmlFor={htmlFor}>{children}</FieldLabel>
      <InfoTip label={infoLabel}>{info}</InfoTip>
    </div>
  )
}
