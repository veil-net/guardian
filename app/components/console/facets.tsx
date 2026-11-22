"use client"

/**
 * A table narrowed by several things at once (the inventory's connections,
 * Manage's activity) takes facets beside it: a titled group per filter, a row
 * per choice of its box, the level's mark where the choice is a level, its
 * words, what choosing it would leave, and anything the choice carries (a
 * record's CSV). Each active facet is a chip in the toolbar with a button that
 * removes it. Below `lg` the facets open in a sheet from a Filters button (from
 * the bottom on a phone, the side on a tablet), Clear filters at its top and
 * the rows they leave at its foot, which closes it.
 */
import * as React from "react"
import { ListFilterIcon, XIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { InfoTip } from "@/components/console/info-tip"
import { useIsMobile } from "@/hooks/use-mobile"

export interface FacetOption {
  value: string
  words: string
  /** The level's mark, where the choice is a level. */
  mark?: React.ReactNode
  /** What choosing it would leave, given the other facets; null when it cannot be told. */
  count: number | null
  /** After the choice, outside its label: a file it hands out. */
  after?: React.ReactNode
}

export interface Facet<Id extends string = string> {
  id: Id
  title: string
  info?: { label: string; text: string }
  options: FacetOption[]
  chosen: string[]
  toggle: (value: string, on: boolean) => void
  /** Under the choices: what goes with the facet as a whole. */
  foot?: React.ReactNode
}

/**
 * The facets: each a titled group of choices, a row each of its box, the
 * level's mark where the choice is a level, its words and what choosing it
 * would leave. The rows are 32 px tall, 44 on a phone, where a thumb picks them.
 */
export function Facets({ facets, className }: { facets: Facet[]; className?: string }) {
  const id = React.useId()
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {facets.map((f) => (
        <fieldset key={f.id} className="flex flex-col border-b pb-3 last:border-0 last:pb-0">
          <legend className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
            {f.title}
            {f.info && <InfoTip label={f.info.label}>{f.info.text}</InfoTip>}
          </legend>
          {f.options.map((o) => {
            // A value can hold a space ("Not confirmed"); an id cannot, or its label lets go of it.
            const box = `${id}-${f.id}-${o.value.replace(/[^\w-]/g, "_")}`
            const on = f.chosen.includes(o.value)
            return (
              <div key={o.value} className="flex min-h-8 items-center gap-2.5 text-sm max-md:min-h-11">
                <Checkbox id={box} checked={on} onCheckedChange={(v) => f.toggle(o.value, v === true)} />
                <label htmlFor={box} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  {o.mark}
                  <span className="min-w-0 flex-1">{o.words}</span>{" "}
                  {o.count !== null && <span className="text-xs text-muted-foreground tabular-nums">{o.count}</span>}
                </label>
                {o.after}
              </div>
            )
          })}
          {f.foot}
        </fieldset>
      ))}
    </div>
  )
}

/** Where the column beside the table has no room: the button that opens the facets' sheet, with how many are active. */
export function FiltersButton({ active, open, onOpen, className }: { active: number; open: boolean; onOpen: () => void; className?: string }) {
  return (
    <Button variant="outline" size="sm" className={cn("lg:hidden", className)} aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
      <ListFilterIcon data-icon="inline-start" />
      Filters
      {active > 0 && (
        <>
          <span className="min-w-5 bg-foreground px-1 text-center font-mono text-background">{active}</span>
          <span className="sr-only"> active</span>
        </>
      )}
    </Button>
  )
}

/** An active facet in the toolbar: its title and choices, and the button that removes it. */
export function FilterChip({ title, words, onClear }: { title: string; words: string[]; onClear: () => void }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 border bg-muted/50 pr-0.5 pl-2 text-xs">
      {title}: {words.join(", ")}
      <Button variant="ghost" size="icon-xs" aria-label={`Remove the ${title.toLowerCase()} filter`} onClick={onClear}>
        <XIcon />
      </Button>
    </span>
  )
}

/**
 * The facets where the column beside the table has no room: a sheet from the
 * bottom on a phone (from the side on a tablet), with Clear filters at its top
 * and, at its foot, the rows the choices leave ("Show 15 connections"), which
 * closes it.
 */
export function FilterSheet({
  open,
  onOpenChange,
  facets,
  shown,
  onClear,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  facets: Facet[]
  /** The rows the choices leave, counted with their noun: "15 connections". */
  shown: string
  onClear?: () => void
}) {
  const phone = useIsMobile()
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={phone ? "bottom" : "right"} className="gap-0 data-[side=bottom]:max-h-[calc(100svh-2.5rem)]">
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <SheetHeader className="flex-row items-center gap-1 border-b py-2 pr-12">
          <SheetTitle className="flex-1 text-base font-semibold">Filters</SheetTitle>
          {onClear && (
            <Button variant="ghost" onClick={onClear}>
              Clear filters
            </Button>
          )}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <Facets facets={facets} />
        </div>
        <SheetFooter className="mt-0 border-t">
          <SheetClose render={<Button size="lg" />}>Show {shown}</SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
