"use client"

/**
 * The small pieces every console page is built from, so the pages read as one
 * system: a page heading, stat tiles, key/value facts, credential meters and
 * status dots, a panel header, and the segmented filters.
 */
import * as React from "react"
import Link from "next/link"
import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { motion, type HTMLMotionProps } from "motion/react"
import { cn } from "cn"

import { ProgressIndicator, ProgressTrack } from "@/components/ui/progress"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InfoTip } from "@/components/console/info-tip"
import { enter } from "@/components/console/motion"
import { toneFill, toneText, type Tone } from "@/lib/guardian/tone"

/** A page's outer column, with the rise-in every page enters with. */
export function Page({ className, ...props }: HTMLMotionProps<"div">) {
  return <motion.div {...enter} className={cn("flex flex-col gap-4", className)} {...props} />
}

/**
 * A page's title, one short line under it, and its actions. Anything longer
 * than that line goes in `info`, behind the mark beside the title.
 */
export function PageHeader({
  title,
  description,
  info,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  /** The why of the page, for the mark beside its title. */
  info?: { label: string; text: React.ReactNode }
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex flex-wrap items-end gap-4", className)}>
      <div className="min-w-0 max-w-3xl">
        <div className="flex items-center gap-1.5">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
        </div>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/** The small uppercase label over a stat, a list or a section. */
export function Eyebrow({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("text-xs font-semibold tracking-wider text-muted-foreground uppercase", className)}
      {...props}
    />
  )
}

/** A row of stat tiles on one card. */
export function StatGrid({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10 lg:grid-cols-4",
        className
      )}
      {...props}
    />
  )
}

export function StatTile({
  label,
  value,
  note,
  tone = "default",
  href,
  size = "default",
}: {
  label: string
  value: React.ReactNode
  note?: React.ReactNode
  tone?: Tone
  /** The list behind the figure, which the tile then leads to. */
  href?: string
  size?: "default" | "sm"
}) {
  const body = (
    <>
      <Eyebrow>{label}</Eyebrow>
      <span
        className={cn(
          "font-mono font-semibold tracking-tight",
          size === "sm" ? "text-xl" : "text-2xl",
          toneText[tone]
        )}
      >
        {value}
      </span>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </>
  )
  const cls = "flex flex-col gap-1 bg-card p-4 text-left"
  if (!href) return <div className={cls}>{body}</div>
  return (
    <Link href={href} className={cn(cls, "outline-none hover:bg-muted focus-visible:bg-muted")}>
      {body}
    </Link>
  )
}

export interface Fact {
  k: React.ReactNode
  v: React.ReactNode
  tone?: Tone
}

/** Key/value pairs; values are monospace and truncate unless `wrap`. */
export function FactList({
  facts,
  keyClassName = "w-26",
  wrap = false,
  className,
}: {
  facts: Fact[]
  keyClassName?: string
  wrap?: boolean
  className?: string
}) {
  return (
    <dl className={cn("flex flex-col gap-2 text-xs", className)}>
      {facts.map((x, i) => (
        <div key={i} className="flex items-baseline gap-2.5">
          <dt className={cn("shrink-0 text-muted-foreground", keyClassName)}>{x.k}</dt>
          <dd
            className={cn(
              "min-w-0 flex-1 font-mono",
              wrap ? "wrap-anywhere" : "truncate",
              toneText[x.tone ?? "default"]
            )}
          >
            {x.v}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** A thin bar for credential or delegation remaining. `value` is 0–100. */
export function Meter({
  value,
  tone = "default",
  className,
  label,
}: {
  value: number
  tone?: Tone
  className?: string
  label?: string
}) {
  return (
    <ProgressPrimitive.Root value={value} aria-label={label} className="w-full">
      <ProgressTrack className={cn("h-1 rounded-none", className)}>
        <ProgressIndicator className={toneFill[tone]} />
      </ProgressTrack>
    </ProgressPrimitive.Root>
  )
}

export function StatusDot({ tone, className, label }: { tone: Tone; className?: string; label?: string }) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-block size-1.5 shrink-0", toneFill[tone], className)}
    />
  )
}

/** The compact header over a list panel: title, a muted note, an action at the end. */
export function PanelHeader({
  title,
  meta,
  action,
  className,
}: {
  title: React.ReactNode
  meta?: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b px-4 py-3", className)}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
      {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
    </div>
  )
}

/** A muted aside: a note under a panel, or a callout inside one. */
export function Note({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bg-muted px-4 py-3.5 text-xs/relaxed text-foreground/60", className)} {...props} />
}

/**
 * The list tables' header row and cells. The header sits on `--muted`, where
 * `--muted-foreground` falls just short of AA contrast, so its text is
 * `text-foreground/60` — the same rule the theme's own tab list follows.
 */
export const tableHeadRow = "bg-muted hover:bg-muted"
export const tableHead =
  "h-auto px-1.5 py-2.5 text-xs font-semibold tracking-wider text-foreground/60 uppercase first:pl-4 last:pr-4"
export const tableCell = "px-1.5 py-2.5 first:pl-4 last:pr-4"

export interface SegmentItem<T extends string> {
  value: T
  label: string
  count?: number
}

/** A one-of-n filter, drawn as the theme's tab list. */
export function Segmented<T extends string>({
  value,
  onValueChange,
  items,
  label,
  className,
}: {
  value: T
  onValueChange: (value: T) => void
  items: SegmentItem<T>[]
  label: string
  className?: string
}) {
  return (
    <Tabs value={value} onValueChange={(v) => onValueChange(v as T)} className={className}>
      <TabsList aria-label={label}>
        {items.map((x) => (
          <TabsTrigger key={x.value} value={x.value} className="px-2.5 text-xs">
            {x.label}
            {x.count !== undefined && <span className="font-mono">{x.count}</span>}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

/**
 * A table row that opens something, for the pointer: anywhere on it. The
 * keyboard and assistive technology reach it through the `RowOpenButton` on
 * its name — a row given a button's role would hide its cells from a screen
 * reader, and a table holds rows, not buttons.
 */
export function rowOpenProps(open: () => void) {
  return {
    onClick: open,
    className: "cursor-pointer has-[:focus-visible]:bg-muted",
  }
}

/** The name in a row that opens something: the row's one stop for the keyboard, named for what it opens. */
export function RowOpenButton({
  name,
  onOpen,
  className,
  children,
}: {
  name: string
  onOpen: () => void
  className?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      onClick={(e) => {
        // The row opens it too, for a click anywhere else on it: once is enough.
        e.stopPropagation()
        onOpen()
      }}
      className={cn("min-w-0 cursor-pointer truncate text-left outline-none focus-visible:underline", className)}
    >
      {children}
    </button>
  )
}
