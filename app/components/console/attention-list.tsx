"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { PanelHeader, StatusDot } from "@/components/console/primitives"
import { plural } from "@/lib/guardian/format"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

/**
 * What needs someone, grouped by severity: Critical, High, Medium, Low, each
 * a muted band with its mark, its word and its count; under it, each item with
 * its area, its time left and the one action that deals with it. On a phone
 * an item is one whole-row target leading to the same place.
 */

export type AttentionLevel = "critical" | "high" | "medium" | "low"

export const ATTENTION_LEVELS: AttentionLevel[] = ["critical", "high", "medium", "low"]

const LEVEL: Record<AttentionLevel, { word: string; tone: Tone }> = {
  critical: { word: "Critical", tone: "bad" },
  high: { word: "High", tone: "warn" },
  medium: { word: "Medium", tone: "default" },
  low: { word: "Low", tone: "muted" },
}

export interface AttentionItem {
  key: string
  level: AttentionLevel
  /** The product it belongs to: "Protect". */
  area: string
  title: React.ReactNode
  /** One muted line under the title. */
  sub?: React.ReactNode
  /** Time left, short: "Expired", "3 d"; none where there is no clock. */
  due?: string
  /** What the action does, in a word or two: "Open node". */
  action: string
  /** What the action is for, said after it to a screen reader: "rugged-04". */
  name?: string
  href?: string
  onOpen?: () => void
}

/** Columns from `md` up: the item, its area, its time left, its action. */
const cols = "md:grid md:grid-cols-[minmax(0,1fr)_6rem_5.5rem_9.5rem] md:items-center md:gap-4"

export function AttentionList({
  items,
  title = "Needs attention",
  empty = "No items require attention.",
  className,
}: {
  items: AttentionItem[]
  title?: string
  empty?: string
  className?: string
}) {
  const id = React.useId()
  const groups = ATTENTION_LEVELS.map((level) => ({ level, items: items.filter((i) => i.level === level) })).filter((g) => g.items.length)
  return (
    <section aria-labelledby={id} className={className}>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={<span id={id}>{title}</span>}
          meta={items.length ? plural(items.length, "item") : undefined}
          action={
            groups.length > 0 && (
              <span className="flex flex-wrap justify-end gap-1.5 max-sm:hidden">
                {groups.map((g) => (
                  <Badge key={g.level} variant="outline" className={cn(toneBadge[LEVEL[g.level].tone], "tabular-nums")}>
                    {g.items.length} {LEVEL[g.level].word.toLowerCase()}
                  </Badge>
                ))}
              </span>
            )
          }
        />
        {items.length === 0 ? (
          <p className="flex items-center gap-2.5 px-4 py-3 text-sm text-muted-foreground">
            <StatusDot tone="ok" className="size-2" />
            {empty}
          </p>
        ) : (
          <>
            <div aria-hidden className={cn("border-b px-4 py-2.5 text-xs font-medium text-muted-foreground max-md:hidden", cols)}>
              <span>Item</span>
              <span>Area</span>
              <span className="text-right">Time left</span>
              <span />
            </div>
            {groups.map((g) => (
              <AttentionGroup key={g.level} level={g.level} items={g.items} />
            ))}
          </>
        )}
      </Card>
    </section>
  )
}

function AttentionGroup({ level, items }: { level: AttentionLevel; items: AttentionItem[] }) {
  const id = React.useId()
  const l = LEVEL[level]
  return (
    <>
      <h3 id={id} className="flex h-8 items-center gap-2 border-b bg-muted px-4 text-xs font-semibold">
        <StatusDot tone={l.tone} className="size-2" />
        {l.word}
        <span className="font-normal text-foreground/60 tabular-nums">{items.length}</span>
      </h3>
      {/* The card's edge rules the last row of the last group. */}
      <ul aria-labelledby={id} className="[&:last-child>li:last-child]:border-b-0">
        {items.map((i) => (
          <li key={i.key} className="border-b">
            <Row i={i} />
          </li>
        ))}
      </ul>
    </>
  )
}

/** The words of an item: its title, and under it its line (wide) or its area and time (phone). */
function Words({ i, phone }: { i: AttentionItem; phone: boolean }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-sm">
      <span className={cn(!phone && "truncate")}>{i.title}</span>
      {phone ? (
        // No column header on a phone: a clock says "left", and an item with none names its action.
        <span className="text-xs text-muted-foreground">
          {i.area} · {i.due ? (/^\d/.test(i.due) ? `${i.due} left` : i.due) : i.action}
        </span>
      ) : (
        i.sub && <span className="truncate text-xs text-muted-foreground">{i.sub}</span>
      )}
    </span>
  )
}

function Row({ i }: { i: AttentionItem }) {
  const action = (
    <>
      {i.action}
      {i.name && <span className="sr-only"> {i.name}</span>}
    </>
  )
  const button = cn(buttonVariants({ variant: "outline", size: "sm" }), "justify-self-end")
  const whole = "flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted md:hidden"
  return (
    <>
      {/* Wide: the action is the row's one control. */}
      <div className={cn("min-h-14 px-4 py-2 transition-colors hover:bg-muted/50 max-md:hidden", cols)}>
        <Words i={i} phone={false} />
        <span className="text-sm text-foreground/60">{i.area}</span>
        <span className="text-right text-sm tabular-nums">{i.due ?? "—"}</span>
        {i.href ? (
          <Link href={i.href} className={button}>
            {action}
          </Link>
        ) : (
          <button type="button" onClick={i.onOpen} className={button}>
            {action}
          </button>
        )}
      </div>
      {/* A phone: the whole row, under the thumb. */}
      {i.href ? (
        <Link href={i.href} className={whole}>
          <Words i={i} phone />
          <ChevronRightIcon aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
        </Link>
      ) : (
        <button type="button" onClick={i.onOpen} className={cn(whole, "cursor-pointer")}>
          <Words i={i} phone />
          <ChevronRightIcon aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
        </button>
      )}
    </>
  )
}
