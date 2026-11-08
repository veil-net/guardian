"use client"

/**
 * The small pieces every console page is built from, so the pages read as one
 * system: a page heading, stat tiles, key/value facts, credential meters and
 * status dots, a panel header, the segmented filters and the table's rows.
 */
import * as React from "react"
import Link from "next/link"
import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { ArrowUpRightIcon } from "lucide-react"
import { motion, type HTMLMotionProps } from "motion/react"
import { cn } from "cn"

import { ProgressIndicator, ProgressTrack } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InfoTip } from "@/components/console/info-tip"
import { enter, fill, lift, rowsIn, slide, stagger, staggerItem } from "@/components/console/motion"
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
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
        </div>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {/* On a phone the action takes the width: a big target at the top, where the page starts. */}
      {children && <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-1">{children}</div>}
    </div>
  )
}

/** The small label over a stat, a list or a section. */
export function Eyebrow({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("text-xs font-medium text-muted-foreground", className)} {...props} />
}

/** A row of stat tiles, each its own card, arriving one after another. */
export function StatGrid({ className, ...props }: HTMLMotionProps<"div">) {
  return <motion.div {...stagger} className={cn("grid grid-cols-2 gap-3 lg:grid-cols-4", className)} {...props} />
}

const MotionLink = motion.create(Link)

/** A link that opens something whole (a realm's card), lifting under the pointer. */
export function LiftLink(props: React.ComponentProps<typeof MotionLink>) {
  return <MotionLink {...lift} {...props} />
}

export function StatTile({
  label,
  value,
  note,
  tone = "default",
  href,
  size = "default",
  info,
}: {
  label: string
  value: React.ReactNode
  note?: React.ReactNode
  tone?: Tone
  /** The list behind the figure, which the tile then leads to. */
  href?: string
  size?: "default" | "sm"
  /** What the figure counts, behind the mark beside its label. */
  info?: { label: string; text: React.ReactNode }
}) {
  const figure = (
    <>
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
  const body = (
    <>
      <Eyebrow>{label}</Eyebrow>
      {figure}
    </>
  )
  const cls = "relative flex flex-col gap-1 rounded-xl bg-card p-4 text-left ring-1 ring-foreground/10"
  const leads =
    "group/tile outline-none transition-shadow hover:shadow-md hover:ring-primary/40 focus-visible:ring-2 focus-visible:ring-ring dark:hover:ring-sidebar-primary/40"
  const arrow = (
    <ArrowUpRightIcon
      aria-hidden
      className="absolute top-3.5 right-3.5 size-4 text-primary opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100 group-has-[a:focus-visible]/tile:opacity-100 dark:text-sidebar-primary"
    />
  )
  if (info) {
    // A button cannot sit inside a link, so the tile's link is its label,
    // stretched over the whole card, and the mark sits above it.
    return (
      <motion.div
        {...staggerItem}
        {...(href ? lift : {})}
        className={cn(cls, href && leads, href && "has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring")}
      >
        <span className="flex items-center gap-1.5">
          {href ? (
            <Link href={href} className="text-xs font-medium text-muted-foreground outline-none after:absolute after:inset-0">
              {label}
            </Link>
          ) : (
            <Eyebrow>{label}</Eyebrow>
          )}
          <InfoTip label={info.label} className="z-10">
            {info.text}
          </InfoTip>
        </span>
        {figure}
        {href && arrow}
      </motion.div>
    )
  }
  if (!href)
    return (
      <motion.div {...staggerItem} className={cls}>
        {body}
      </motion.div>
    )
  // It leads somewhere, so it lifts under the pointer and the arrow says where.
  return (
    <MotionLink href={href} {...staggerItem} {...lift} className={cn(cls, leads)}>
      {body}
      {arrow}
    </MotionLink>
  )
}

export interface StripFigure {
  key: string
  label: string
  value: React.ReactNode
  /** Muted, after the value: "of 17". */
  of?: React.ReactNode
  /** One short line under it. */
  note?: React.ReactNode
  tone?: Tone
  /** The list behind the figure: its name becomes the link, stretched over the cell. */
  href?: string
  /** What the figure counts, behind the mark beside its name. */
  info?: { label: string; text: React.ReactNode }
  /** A small picture under the figure: a sparkline. */
  children?: React.ReactNode
}

/**
 * A page's headline figures in one card, ruled apart, arriving one after
 * another: what Protect's pages open with. A figure that leads somewhere is a
 * link, its name stretched over its cell. `className` sets the columns past a
 * phone's two (`xl:grid-cols-6`); cells left over in the last row stay empty.
 */
export function FigureStrip({ figures, label, className }: { figures: StripFigure[]; label: string; className?: string }) {
  return (
    <section aria-label={label} className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
      {/* Each cell rules its right and bottom; the card clips the last of each. */}
      <motion.dl {...stagger} className={cn("-mr-px -mb-px grid grid-cols-2 sm:grid-cols-3", className)}>
        {figures.map((f) => (
          <motion.div
            key={f.key}
            {...staggerItem}
            className={cn(
              "group/strip relative flex min-w-0 flex-col gap-1 border-r border-b p-4",
              f.href && "transition-colors hover:bg-muted/50 has-[a:focus-visible]:bg-muted/50"
            )}
          >
            <dt className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              {f.href ? (
                <Link
                  href={f.href}
                  className="outline-none after:absolute after:inset-0 group-hover/strip:underline focus-visible:underline underline-offset-4"
                >
                  {f.label}
                </Link>
              ) : (
                f.label
              )}
              {f.info && (
                <InfoTip label={f.info.label} className="z-10">
                  {f.info.text}
                </InfoTip>
              )}
            </dt>
            <dd className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-baseline gap-x-1.5">
                <span className={cn("min-w-0 font-mono text-2xl font-semibold tracking-tight wrap-anywhere", toneText[f.tone ?? "default"])}>
                  {f.value}
                </span>
                {f.of && <span className="text-sm text-muted-foreground">{f.of}</span>}
              </span>
              {f.note && <span className="text-xs text-muted-foreground">{f.note}</span>}
              {f.children}
            </dd>
          </motion.div>
        ))}
      </motion.dl>
    </section>
  )
}

export interface Fact {
  k: React.ReactNode
  v: React.ReactNode
  tone?: Tone
}

/**
 * Key/value pairs; values are monospace and truncate unless `wrap`. `ruled`
 * draws them as a bordered list, a rule between rows: a record read line by
 * line, such as a handshake's facts.
 */
export function FactList({
  facts,
  keyClassName = "w-26",
  wrap = false,
  ruled = false,
  className,
}: {
  facts: Fact[]
  keyClassName?: string
  wrap?: boolean
  ruled?: boolean
  className?: string
}) {
  return (
    <dl className={cn("flex flex-col text-xs", ruled ? "divide-y border" : "gap-2", className)}>
      {facts.map((x, i) => (
        <div key={i} className={cn("flex items-baseline gap-2.5", ruled && "px-3 py-2 max-sm:flex-col max-sm:gap-0.5")}>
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

/**
 * Key/value pairs as a grid, each name over its value: the shape for a card's
 * or a sheet's facts. Values are monospace and wrap; `wide` takes a whole row,
 * `two` two columns of it.
 */
export function FactGrid({
  facts,
  className,
}: {
  facts: (Fact & { wide?: boolean; two?: boolean })[]
  className?: string
}) {
  return (
    <dl className={cn("grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-2 lg:grid-cols-3", className)}>
      {facts.map((x, i) => (
        <div key={i} className={cn("min-w-0", x.wide && "col-span-full", x.two && "sm:col-span-2")}>
          <dt className="text-muted-foreground">{x.k}</dt>
          <dd className={cn("mt-0.5 font-mono wrap-anywhere", toneText[x.tone ?? "default"])}>{x.v}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Key/value pairs, each name over its value, that wrap to the width they are
 * given rather than sit in a fixed grid: the shape for a narrow card, whose
 * labels a grid would crowd together. Values read as text; `mono` for an
 * identifier, a number or anything a person copies. `stack` keeps them one
 * under another.
 */
export function FactFlow({
  facts,
  stack = false,
  className,
}: {
  facts: (Fact & { key?: string; mono?: boolean })[]
  stack?: boolean
  className?: string
}) {
  return (
    <dl className={cn("flex gap-x-6 gap-y-3 text-xs", stack ? "flex-col" : "flex-wrap", className)}>
      {facts.map((x, i) => (
        <div key={x.key ?? i} className={cn("min-w-0", !stack && "flex-1 basis-36")}>
          <dt className="text-muted-foreground">{x.k}</dt>
          <dd className={cn("mt-0.5 text-sm wrap-anywhere", x.mono && "font-mono text-xs", toneText[x.tone ?? "default"])}>{x.v}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * A summary's main figure: its name over it, and a note after it. `lg` is a
 * card's headline; the default, a phone row's. A figure whose note says what
 * it is takes no name.
 */
export function KeyFigure({
  label,
  value,
  note,
  tone = "default",
  size = "default",
  className,
}: {
  label?: React.ReactNode
  value: React.ReactNode
  note?: React.ReactNode
  tone?: Tone
  size?: "default" | "lg"
  className?: string
}) {
  return (
    <div className={cn("min-w-0", className)}>
      {label && <Eyebrow>{label}</Eyebrow>}
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className={cn("font-mono font-semibold tracking-tight", size === "lg" ? "text-3xl" : "text-2xl", toneText[tone])}>
          {value}
        </span>
        {note && <span className={cn("text-muted-foreground", size === "lg" ? "text-sm" : "text-xs")}>{note}</span>}
      </div>
    </div>
  )
}

export interface Figure {
  label: string
  value: React.ReactNode
  /** Muted, after the value: "of 17". */
  note?: React.ReactNode
  tone?: Tone
}

/** A summary's small figures side by side, each its name over its value; three across unless `className` says. */
export function FigureList({ figures, className }: { figures: Figure[]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-3 gap-3", className)}>
      {figures.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">{f.label}</dt>
          <dd className={cn("font-mono text-lg font-semibold", toneText[f.tone ?? "default"])}>
            {f.value}
            {f.note && <span className="font-sans text-xs font-normal text-muted-foreground"> {f.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * One bar split by share, each part in its tone: a mix, such as the risk
 * tiers. `label` is its words for a screen reader; a legend beside it says
 * them for everyone.
 */
export function MixBar({
  parts,
  label,
  className,
}: {
  parts: { key: string; value: number; tone: Tone }[]
  label: string
  className?: string
}) {
  return (
    <div role="img" aria-label={label} className={cn("flex h-2 gap-0.5", className)}>
      {parts
        .filter((p) => p.value > 0)
        .map((p) => (
          <span key={p.key} className={cn("h-full", toneFill[p.tone])} style={{ flex: `${p.value} 1 0%` }} />
        ))}
    </div>
  )
}

/** The words of a mix, in a line: each part's dot, its name and its count. */
export function MixLegend({
  parts,
  className,
}: {
  parts: { key: string; label: React.ReactNode; value: React.ReactNode; tone: Tone }[]
  className?: string
}) {
  return (
    <ul className={cn("flex flex-wrap gap-x-3 gap-y-1 text-xs", className)}>
      {parts.map((p) => (
        <li key={p.key} className="flex items-center gap-1.5">
          <StatusDot tone={p.tone} className="size-2" />
          {p.label} <b className="font-mono font-medium">{p.value}</b>
        </li>
      ))}
    </ul>
  )
}

export interface Bar {
  key: string
  /** The row's name, and its meter's for a screen reader. */
  name: string
  /** What the row shows for its name, a link say; `name` unless given. */
  label?: React.ReactNode
  /** The bar's length, as a share of `of`. */
  value: number
  of: number
  tone?: Tone
  /** What the row says at its end; the value, unless given. */
  figure?: React.ReactNode
  /** The figure's own tone, where it alone carries the warning. */
  figureTone?: Tone
}

/**
 * Rows of name, meter and figure: how a whole splits by one thing (who must
 * change, each protocol, each key). `label` names the list for a screen reader.
 */
export function BarList({
  bars,
  label,
  labelClassName = "w-32",
  className,
}: {
  bars: Bar[]
  label: string
  labelClassName?: string
  className?: string
}) {
  return (
    <ul aria-label={label} className={cn("flex flex-col gap-2.5 text-xs", className)}>
      {bars.map((b) => (
        <li key={b.key} className="flex items-center gap-3">
          <span className={cn("min-w-0 shrink-0 truncate", labelClassName)}>{b.label ?? b.name}</span>
          <Meter value={b.of ? (b.value / b.of) * 100 : 0} tone={b.tone ?? "ok"} label={b.name} />
          <span className={cn("w-14 shrink-0 text-right font-mono", toneText[b.figureTone ?? "default"])}>{b.figure ?? b.value}</span>
        </li>
      ))}
    </ul>
  )
}

/** A thin bar for credential or delegation remaining, filling as its page arrives. `value` is 0–100. */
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
      <ProgressTrack className={cn("h-1.5 rounded-none", className)}>
        {/* No CSS transition: a later reading sets the bar where it is, and motion fills it once. */}
        <ProgressIndicator className={cn("transition-none", toneFill[tone])} render={<motion.div {...fill} />} />
      </ProgressTrack>
    </ProgressPrimitive.Root>
  )
}

/** A badge in the accent's tint, for a mark that is good news or a role: genesis, root key held here. */
export const softBadge = "bg-primary/10 text-primary dark:bg-sidebar-primary/15 dark:text-sidebar-primary"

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

/**
 * A part whose read is still in flight: placeholders in the shape of what is
 * coming, and the words for a screen reader. The theme's Skeleton, `lines` bars.
 */
export function Loading({ label, lines = 3, className }: { label: string; lines?: number; className?: string }) {
  return (
    <div role="status" className={cn("flex flex-col gap-2", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} aria-hidden className={cn("h-4", i === 0 ? "w-1/3" : i % 2 ? "w-full" : "w-5/6")} />
      ))}
    </div>
  )
}

/**
 * The compact header over a list panel: title, a muted note, an action at the
 * end. `stacked` puts the note under the title, for a narrow card whose
 * headers must line up with its neighbours'.
 */
export function PanelHeader({
  title,
  meta,
  action,
  stacked = false,
  className,
}: {
  title: React.ReactNode
  meta?: React.ReactNode
  action?: React.ReactNode
  stacked?: boolean
  className?: string
}) {
  if (stacked)
    return (
      <div className={cn("flex items-start gap-2.5 border-b px-4 py-3", className)}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {meta && <span className="truncate text-xs text-muted-foreground">{meta}</span>}
        </div>
        {action && <div className="ml-auto flex shrink-0 items-center gap-2">{action}</div>}
      </div>
    )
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
 * The list tables' header row and cells: the header is quiet, sentence-case
 * names on the card itself, over the rule its row draws.
 */
export const tableHeadRow = "hover:bg-transparent"
export const tableHead = "h-auto px-1.5 py-2.5 text-xs font-medium text-muted-foreground first:pl-4 last:pr-4"
export const tableCell = "px-1.5 py-2.5 first:pl-4 last:pr-4"

/**
 * A table's body whose rows fade in when the operator's own filter, search or
 * page replaces them: `animateKey` names that choice. A poll changes the rows
 * in place, without it.
 */
export function TableRows({
  animateKey,
  className,
  ...props
}: HTMLMotionProps<"tbody"> & { animateKey: React.Key }) {
  return (
    <motion.tbody
      key={animateKey}
      data-slot="table-body"
      {...rowsIn}
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

/**
 * The marker of the chosen tab, which slides to the next choice: put it in the
 * active trigger, give the triggers `thumbTrigger`, and wrap their label in a
 * `relative` span so it stays over the marker.
 */
export function ActiveThumb({ layoutId, className }: { layoutId: string; className?: string }) {
  return (
    <motion.span
      aria-hidden
      layoutId={layoutId}
      transition={slide}
      className={cn("absolute inset-0 rounded-md bg-background shadow-sm dark:border dark:border-input dark:bg-input/30", className)}
    />
  )
}

/** A tab trigger whose active look is the sliding `ActiveThumb`, not its own. */
export const thumbTrigger =
  "data-active:bg-transparent group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent"

export interface SegmentItem<T extends string> {
  value: T
  label: string
  count?: number
}

/** A one-of-n filter, drawn as the theme's tab list, its thumb sliding to the choice. */
export function Segmented<T extends string>({
  value,
  onValueChange,
  items,
  label,
  className,
  listClassName,
}: {
  value: T
  onValueChange: (value: T) => void
  items: SegmentItem<T>[]
  label: string
  className?: string
  /** The list itself: `max-sm:w-full` spreads its choices across a phone. */
  listClassName?: string
}) {
  const id = React.useId()
  return (
    <Tabs value={value} onValueChange={(v) => onValueChange(v as T)} className={className}>
      <TabsList aria-label={label} className={listClassName}>
        {items.map((x) => (
          <TabsTrigger key={x.value} value={x.value} className={cn("px-2.5 text-xs", thumbTrigger)}>
            {x.value === value && <ActiveThumb layoutId={`${id}-thumb`} />}
            <span className="relative flex items-center gap-1.5">
              {x.label}
              {x.count !== undefined && <span className="font-mono">{x.count}</span>}
            </span>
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
    className: "group/row cursor-pointer has-[:focus-visible]:bg-muted",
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
