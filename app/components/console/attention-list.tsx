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

/**
 * A group of the list other than a level, in the order given: "Expired",
 * "Within 30 days", "Classical key". Its band carries its tone's mark.
 */
export interface AttentionBand {
  key: string
  word: string
  tone: Tone
  /** Its word for more than one, in the header's badge: "Needs attention" counts "5 need attention". */
  many?: string
}

/** One of the list's own columns, between the item and its action. */
export interface AttentionColumn {
  key: string
  label: string
  /** Its width from `md` up, as a CSS length: "6rem". */
  width: string
  align?: "end"
}

export interface AttentionItem {
  key: string
  level: AttentionLevel
  /** Its band, when the list is grouped by `bands` rather than by level. */
  band?: string
  /** The product it belongs to: "Protect". */
  area: string
  title: React.ReactNode
  /** One muted line under the title. */
  sub?: React.ReactNode
  /** Time left, short: "Expired", "3 d"; none where there is no clock. */
  due?: string
  /** What the action does, in a word or two: "Open node". None, and the item is read, not acted on. */
  action?: string
  /** What the action is for, said after it to a screen reader: "rugged-04". */
  name?: string
  href?: string
  onOpen?: () => void
  /**
   * Its title opens it (a person's page, a certificate's sheet), apart from
   * the action: wide, the title is that link or button ("Open " ahead of it for
   * a screen reader); on a phone the whole row opens it, and the action waits
   * where it leads.
   */
  open?: { href: string } | { onOpen: () => void }
  /** The list's own column in place of area and time left (`column`): a credential's meter, say. */
  aside?: React.ReactNode
  /** Its cells under the list's `columns`, in their order. */
  cells?: React.ReactNode[]
}

type Layout = "area" | "aside" | "columns"

export function AttentionList({
  items,
  title = "Needs attention",
  empty = "No items require attention.",
  noun = "item",
  meta,
  column,
  columns,
  bands,
  badges = true,
  actionWidth = "9.5rem",
  action,
  className,
}: {
  items: AttentionItem[]
  title?: string
  empty?: string
  /** What an item is, for the header's count and the first column: "node". */
  noun?: string
  /** The header's muted line in place of the count. */
  meta?: React.ReactNode
  /** A list of one kind of thing: its own column's name, each item's `aside` under it, in place of area and time left. */
  column?: string
  /** Its own columns, each item's `cells` under them, in place of area and time left. */
  columns?: AttentionColumn[]
  /** Groups other than the levels, in their order; each item names its `band`. */
  bands?: AttentionBand[]
  /** Each group's count as a soft badge at the header's end. */
  badges?: boolean
  /** With `columns`, the action's width from `md` up: a short verb ("Renew") needs less. */
  actionWidth?: string
  /** At the header's end, after the counts: a link to the whole list. */
  action?: React.ReactNode
  className?: string
}) {
  const id = React.useId()
  const layout: Layout = columns ? "columns" : column ? "aside" : "area"
  const acted = items.some((i) => i.action)
  const groups = (bands ?? ATTENTION_LEVELS.map((level): AttentionBand => ({ key: level, ...LEVEL[level] })))
    .map((b) => ({ ...b, items: items.filter((i) => (bands ? i.band : i.level) === b.key) }))
    .filter((g) => g.items.length)
  // The item, then area and time left, the list's own column or its own columns, then the action.
  const template =
    layout === "columns"
      ? ["minmax(0,1fr)", ...columns!.map((c) => c.width), acted ? actionWidth : null].filter(Boolean).join(" ")
      : layout === "aside"
        ? "minmax(0,1fr) 9.5rem 7.25rem"
        : "minmax(0,1fr) 6rem 5.5rem 9.5rem"
  return (
    <section aria-labelledby={id} className={className} style={{ "--attention-cols": template } as React.CSSProperties}>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={<span id={id}>{title}</span>}
          meta={meta ?? (items.length ? plural(items.length, noun) : undefined)}
          action={
            ((badges && groups.length > 0) || action) && (
              <span className="flex flex-wrap items-center justify-end gap-1.5">
                {badges &&
                  groups.map((g) => (
                    <Badge key={g.key} variant="outline" className={cn(toneBadge[g.tone], "tabular-nums max-sm:hidden")}>
                      {g.items.length} {(g.items.length === 1 ? g.word : (g.many ?? g.word)).toLowerCase()}
                    </Badge>
                  ))}
                {action && <span className={cn(badges && groups.length > 0 && "ml-2")}>{action}</span>}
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
              <span>{noun.charAt(0).toUpperCase() + noun.slice(1)}</span>
              {layout === "columns" ? (
                columns!.map((c) => (
                  <span key={c.key} className={cn(c.align === "end" && "text-right")}>
                    {c.label}
                  </span>
                ))
              ) : layout === "aside" ? (
                <span>{column}</span>
              ) : (
                <>
                  <span>Area</span>
                  <span className="text-right">Time left</span>
                </>
              )}
              {(layout !== "columns" || acted) && <span />}
            </div>
            {groups.map((g) => (
              <AttentionGroup key={g.key} word={g.word} tone={g.tone} items={g.items} layout={layout} columns={columns} acted={acted} />
            ))}
          </>
        )}
      </Card>
    </section>
  )
}

/** Columns from `md` up, as the list's `--attention-cols` says them. */
const cols = "md:grid md:grid-cols-(--attention-cols) md:items-center md:gap-4"

function AttentionGroup({
  word,
  tone,
  items,
  layout,
  columns,
  acted,
}: {
  word: string
  tone: Tone
  items: AttentionItem[]
  layout: Layout
  columns?: AttentionColumn[]
  acted: boolean
}) {
  const id = React.useId()
  return (
    <>
      <h3 id={id} className="flex h-8 items-center gap-2 border-b bg-muted px-4 text-xs font-semibold">
        <StatusDot tone={tone} className="size-2" />
        {word}
        <span className="font-normal text-foreground/60 tabular-nums">{items.length}</span>
      </h3>
      {/* The card's edge rules the last row of the last group. */}
      <ul aria-labelledby={id} className="[&:last-child>li:last-child]:border-b-0">
        {items.map((i) => (
          <li key={i.key} className="border-b">
            <Row i={i} layout={layout} columns={columns} acted={acted} />
          </li>
        ))}
      </ul>
    </>
  )
}

const opener = "underline-offset-4 outline-none hover:underline focus-visible:underline"

/** An item's title: wide, the link or button that opens it, when it opens; on a phone the row is that. */
function Title({ i, phone }: { i: AttentionItem; phone: boolean }) {
  if (phone || !i.open)
    return (
      <span className={cn(!phone && "truncate")}>
        {phone && i.open && <span className="sr-only">Open </span>}
        {i.title}
      </span>
    )
  const words = (
    <>
      <span className="sr-only">Open </span>
      {i.title}
    </>
  )
  return "href" in i.open ? (
    <Link href={i.open.href} className={cn(opener, "block truncate")}>
      {words}
    </Link>
  ) : (
    <button type="button" onClick={i.open.onOpen} className={cn(opener, "block max-w-full cursor-pointer truncate text-left")}>
      {words}
    </button>
  )
}

/** The words of an item: its title, and under it its line (wide, or a list with its own columns) or its area and time (phone). */
function Words({ i, phone, layout }: { i: AttentionItem; phone: boolean; layout: Layout }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-sm">
      <Title i={i} phone={phone} />
      {phone && layout === "area" ? (
        // No column header on a phone: a clock says "left", and an item with none names its action.
        <span className="text-xs text-muted-foreground">
          {i.area} · {i.due ? (/^\d/.test(i.due) ? `${i.due} left` : i.due) : (i.action ?? "—")}
        </span>
      ) : (
        i.sub && <span className={cn("text-xs text-muted-foreground", !phone && "truncate")}>{i.sub}</span>
      )}
    </span>
  )
}

function Row({ i, layout, columns, acted }: { i: AttentionItem; layout: Layout; columns?: AttentionColumn[]; acted: boolean }) {
  const action = i.action && (
    <>
      {i.action}
      {i.name && <span className="sr-only"> {i.name}</span>}
    </>
  )
  const button = cn(buttonVariants({ variant: "outline", size: "sm" }), "justify-self-end")
  const whole = "flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted md:hidden"
  const aside = layout === "aside" && i.aside
  const inner = (
    <>
      <Words i={i} phone layout={layout} />
      {aside && <span className="ml-auto w-24 shrink-0">{i.aside}</span>}
    </>
  )
  const chevron = <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", !aside && "ml-auto")} />
  return (
    <>
      {/* Wide: the action is the row's one control. */}
      <div className={cn("min-h-14 px-4 py-2 transition-colors hover:bg-muted/50 max-md:hidden", cols)}>
        <Words i={i} phone={false} layout={layout} />
        {layout === "columns" ? (
          columns!.map((c, n) => (
            <span key={c.key} className={cn("min-w-0 text-sm", c.align === "end" && "text-right")}>
              {i.cells?.[n]}
            </span>
          ))
        ) : layout === "aside" ? (
          <span className="min-w-0">{i.aside}</span>
        ) : (
          <>
            <span className="text-sm text-foreground/60">{i.area}</span>
            <span className="text-right text-sm tabular-nums">{i.due ?? "—"}</span>
          </>
        )}
        {i.action ? (
          i.href ? (
            <Link href={i.href} className={button}>
              {action}
            </Link>
          ) : (
            <button type="button" onClick={i.onOpen} className={button}>
              {action}
            </button>
          )
        ) : (
          (layout !== "columns" || acted) && <span />
        )}
      </div>
      {/* A phone: the whole row, under the thumb, opening it or acting; an item with nothing to do is read where it is. */}
      {i.open ? (
        "href" in i.open ? (
          <Link href={i.open.href} className={whole}>
            {inner}
            {chevron}
          </Link>
        ) : (
          <button type="button" onClick={i.open.onOpen} className={cn(whole, "cursor-pointer")}>
            {inner}
            {chevron}
          </button>
        )
      ) : !i.action ? (
        <div className={cn(whole, "active:bg-transparent")}>{inner}</div>
      ) : i.href ? (
        <Link href={i.href} className={whole}>
          {inner}
          {chevron}
        </Link>
      ) : (
        <button type="button" onClick={i.onOpen} className={cn(whole, "cursor-pointer")}>
          {inner}
          {chevron}
        </button>
      )}
    </>
  )
}
