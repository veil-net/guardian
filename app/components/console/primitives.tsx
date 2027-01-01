"use client"

/**
 * The small pieces every console page is built from, so the pages read as one
 * system: a page heading, stat tiles, key/value facts, credential meters and
 * status dots, a panel header, the segmented filters and the table's rows.
 */
import * as React from "react"
import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { motion, type HTMLMotionProps } from "motion/react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ProgressIndicator, ProgressTrack } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ConsequenceList, type Consequence } from "@/components/console/consequence-list"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import { BannerSlot } from "@/components/console/states"
import { collapse, enter, fill, rowsIn, slide } from "@/components/console/motion"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import { toneBadge, toneFill, type Tone } from "@/lib/guardian/tone"

/** A page's outer column, with the rise-in every page enters with. */
export function Page({ className, ...props }: HTMLMotionProps<"div">) {
  return <motion.div {...enter} className={cn("flex flex-col gap-4", className)} {...props} />
}

/**
 * Back to the page's top. Inventory and Controls, whose tabs are `PageHeader`'s `below`, call it as a view is chosen,
 * so the view starts there wherever the last one was left; the header does not do it for them, and Settings, with
 * tabs pinned in a header of its own, does not call it.
 */
export const toPageTop = () => window.scrollTo({ top: 0 })

/** Whether the page has scrolled beneath its header: what `HeaderFold` and the title follow. */
const Stuck = React.createContext(false)

/**
 * What stays pinned at a page's top: under the console's header (`top-14`),
 * on the page's own background, with a hairline and a soft shadow once the
 * page has scrolled beneath it. A sentinel where the page starts says so, seen
 * by an IntersectionObserver rather than a scroll listener. Its height is kept
 * in `--page-header` on the document while it is mounted (a ResizeObserver),
 * so a table panel that fits the window (`dataPanel`, `filterRail`) fits under
 * it. Below `md`, once scrolled, its title shrinks (`group-data-stuck/head`)
 * and what sits in `HeaderFold` folds away, the room it took kept below the
 * header so nothing beneath moves. Below `sm` (`< 640px`), the actions stay
 * (1 full width, 2 equal side-by-side when they fit, 3+ wrapped 2-up with a
 * trailing full-width item for odd `3+` counts when pairs fit). The
 * deployment's banners follow it, under it (`BannerSlot`).
 */
export function StickyHeader({ className, children }: { className?: string; children: React.ReactNode }) {
  const sentinel = React.useRef<HTMLSpanElement>(null)
  const head = React.useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = React.useState(false)
  const banners = React.useContext(BannerSlot)
  React.useEffect(() => {
    const el = sentinel.current
    if (!el) return
    // The console's header is 3.5rem: once the sentinel has gone beneath it, the page has scrolled. A page
    // still at its top is never taken for scrolled, whatever a first layout said.
    const seen = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && window.scrollY > 0), {
      rootMargin: "-56px 0px 0px 0px",
    })
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  React.useEffect(() => {
    const el = head.current
    if (!el) return
    const root = document.documentElement
    const sized = new ResizeObserver(() => {
      root.style.setProperty("--page-header", `${el.offsetHeight}px`)
      // What has folded away is given back below the header, so the page beneath keeps its place: a page only
      // just taller than the window cannot fold, lose its scroll and unfold again.
      let folded = 0
      for (const fold of el.querySelectorAll<HTMLElement>("[data-slot=header-fold]")) folded += fold.scrollHeight - fold.offsetHeight
      el.style.marginBottom = folded > 1 ? `${folded}px` : ""
    })
    sized.observe(el)
    return () => {
      sized.disconnect()
      root.style.removeProperty("--page-header")
    }
  }, [])
  return (
    <Stuck.Provider value={stuck}>
      {/* A little below where the page starts: out of the flow, so it takes no gap. */}
      <span ref={sentinel} aria-hidden className="pointer-events-none absolute mt-4 size-px" />
      <div
        ref={head}
        data-stuck={stuck || undefined}
        className={cn(
          // Its own compositing layer from the start, not only once the page scrolls: its text renders one way.
          "group/head sticky top-14 z-20 -mx-4 border-b border-transparent bg-background px-4 pt-4 pb-2 will-change-transform",
          "transition-[border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none data-stuck:border-border data-stuck:shadow-sm",
          "print:static print:mx-0 print:border-0 print:px-0 print:shadow-none",
          className
        )}
      >
        {children}
      </div>
      {/* The deployment's banners, under the header that pins: what the operator must see before the page. */}
      {banners}
    </Stuck.Provider>
  )
}

/**
 * Part of a pinned header that folds away on a phone once the page has
 * scrolled (the description), so the title and the actions keep the room.
 * Folded, it is inert: nothing in it takes focus unseen. It clips only while
 * folded or folding, so a focus ring inside it shows whole.
 */
export function HeaderFold({ className, children }: { className?: string; children: React.ReactNode }) {
  const stuck = React.useContext(Stuck)
  const phone = useIsMobile()
  const folded = stuck && phone
  const [moving, setMoving] = React.useState(false)
  return (
    <motion.div
      data-slot="header-fold"
      initial={false}
      animate={folded ? { height: 0, opacity: 0 } : { height: "auto", opacity: 1 }}
      transition={collapse.transition}
      onAnimationStart={() => setMoving(true)}
      onAnimationComplete={() => setMoving(false)}
      inert={folded}
      className={cn((folded || moving) && "overflow-hidden", className)}
    >
      {children}
    </motion.div>
  )
}

/**
 * A page's title, one short line under it, and its actions, pinned at the
 * top as the page scrolls (`StickyHeader`). Anything longer than that line
 * goes in `info`, behind the mark beside the title. A page with views of its
 * own (tabs) passes them as `below`, so they stay in reach as it scrolls and
 * a table panel under them fits the window (`dataPanel`); the page calls
 * `toPageTop` as one is chosen. A page that reads the
 * realm scope passes its select as `scope`, drawn at the title's end on a
 * phone (`RealmScope place="page"`); from `md` up the top bar has it.
 */
export function PageHeader({
  title,
  description,
  info,
  status,
  scope,
  below,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  /** The why of the page, for the mark beside its title. */
  info?: { label: string; text: React.ReactNode }
  /** The record's state beside its title, outside the heading: an audit's dot and word. */
  status?: React.ReactNode
  /** The realm scope's select, for a page that reads it. */
  scope?: React.ReactNode
  /** The page's own views (its tabs), pinned with the title: a row of their own, the header's width. */
  below?: React.ReactNode
  children?: React.ReactNode
  className?: string
}) {
  return (
    // With views at its foot the header ends at them: their rule is its edge, pinned or not, and it draws no hairline of
    // its own (its soft shadow stays).
    <StickyHeader className={cn("flex flex-wrap items-end gap-x-4 gap-y-3", below && "pb-0 data-stuck:border-transparent", className)}>
      <div className={cn("min-w-0 max-w-3xl", scope && "max-md:w-full")}>
        <div className="flex items-center gap-1.5">
          {/* Smaller once scrolled on a phone, on the same line height: the header folds only where HeaderFold says. */}
          <h1 className="text-2xl font-semibold tracking-tight max-md:group-data-stuck/head:text-xl/8">{title}</h1>
          {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
          {status && <span className="ml-1.5 shrink-0 text-sm">{status}</span>}
          {scope}
        </div>
        {description && (
          <HeaderFold>
            <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
          </HeaderFold>
        )}
      </div>
      {/* Below `sm` (`< 640px`), the actions stay at the top: 1 full width, 2 equal side-by-side when they fit, 3+ wrapped 2-up with a trailing full-width item for odd `3+` counts when pairs fit. */}
      {children && <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-1 max-sm:*:basis-2/5">{children}</div>}
      {below && <div className="w-full min-w-0">{below}</div>}
    </StickyHeader>
  )
}

/**
 * A natively disabled control the role may use but the state forbids, with the
 * reason in a tooltip on a wrapper that takes focus, since a natively disabled
 * button takes no pointer. With no reason, the tooltip is disabled and the
 * wrapper is removed from tab order so the `<span>` stays mounted and avoids
 * remounting the child (it does not preserve focus across
 * `reason: null <-> "..."` transitions with a natively disabled child). For
 * focus preservation across transitions, use `ReasonTooltip` with
 * `focusableWhenDisabled` directly instead (no extra wrapper, single Tab stop).
 */
export function Blocked({ reason, className, children }: { reason: React.ReactNode; className?: string; children: React.ReactElement }) {
  return (
    <Tooltip disabled={!reason}>
      <TooltipTrigger render={<span tabIndex={reason ? 0 : undefined} className={cn("inline-flex *:grow outline-none focus-visible:ring-3 focus-visible:ring-ring/50", className)} />}>{children}</TooltipTrigger>
      {reason ? <TooltipContent>{reason}</TooltipContent> : null}
    </Tooltip>
  )
}

/**
 * A tooltip for a `focusableWhenDisabled` control whose trigger stays mounted
 * across `reason: null <-> "..."` transitions with zero extra DOM wrapper and
 * a single Tab stop.
 */
export function ReasonTooltip({
  reason,
  children,
}: {
  reason: React.ReactNode
  children: React.ReactElement
}) {
  return (
    <Tooltip disabled={!reason}>
      <TooltipTrigger render={children} />
      {reason ? <TooltipContent>{reason}</TooltipContent> : null}
    </Tooltip>
  )
}

/** The small label over a stat, a list or a section. */
export function Eyebrow({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("text-xs font-medium text-muted-foreground", className)} {...props} />
}

export interface Fact {
  k: React.ReactNode
  v: React.ReactNode
  /** The value's level: its mark ahead of it, the words in the page's colour. */
  tone?: Tone
}

/**
 * Key/value pairs; values are monospace and truncate unless `wrap`. `ruled`
 * draws them as a bordered list, a rule between rows: a record read line by
 * line, such as a handshake's facts. `sans` reads the values as text, a
 * person's facts say (an identifier among them in its own `font-mono`).
 */
export function FactList({
  facts,
  keyClassName = "w-26",
  wrap = false,
  ruled = false,
  sans = false,
  className,
}: {
  facts: Fact[]
  keyClassName?: string
  wrap?: boolean
  ruled?: boolean
  sans?: boolean
  className?: string
}) {
  return (
    <dl className={cn("flex flex-col text-xs", ruled ? "divide-y border" : "gap-2", className)}>
      {facts.map((x, i) => (
        <div key={i} className={cn("flex items-baseline gap-2.5", ruled && "px-3 py-2 max-sm:flex-col max-sm:gap-0.5")}>
          <dt className={cn("shrink-0 text-muted-foreground", keyClassName)}>{x.k}</dt>
          <dd className={cn("min-w-0 flex-1", sans ? "text-sm" : "font-mono", wrap ? "wrap-anywhere" : "truncate")}>
            <ToneMark tone={x.tone} className="mr-1.5" />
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
          <dd className="mt-0.5 font-mono wrap-anywhere">
            <ToneMark tone={x.tone} className="mr-1.5" />
            {x.v}
          </dd>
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
          <dd className={cn("mt-0.5 text-sm wrap-anywhere", x.mono && "font-mono text-xs")}>
            <ToneMark tone={x.tone} className="mr-1.5" />
            {x.v}
          </dd>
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
        <span className={cn("font-semibold tracking-tight tabular-nums", size === "lg" ? "text-3xl" : "text-2xl")}>
          <ToneMark tone={tone} className="mr-2" />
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
          <dd className="text-lg font-semibold tabular-nums">
            <ToneMark tone={f.tone} className="mr-2" />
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
    <div role="img" aria-label={label} className={cn("flex h-1.5 gap-0.5", className)}>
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
  /** The figure's own level, where it alone carries the warning: a mark ahead of it, never red text. */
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
          <span className="w-14 shrink-0 text-right font-mono">
            <ToneMark tone={b.figureTone} className="mr-1.5" />
            {b.figure ?? b.value}
          </span>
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

/**
 * A link in running text or a panel header ("All nodes"), as the console draws
 * one: the accent, underlined under the pointer or keyboard focus. A call site
 * sets another size or weight beside it.
 */
export const linkText = "text-sm text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"

/**
 * A badge in the accent's tint, for a mark that is good news or a role:
 * genesis, root key held here, server ready. The soft status badge's healthy
 * tone (`toneBadge` in `tone.ts`): the tint, the accent's square mark, and the
 * words in the page's own colour.
 */
export const softBadge = toneBadge.ok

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
 * A level's square mark ahead of a figure or a value: the mark says the level,
 * and the figure stays the page's own colour (never red text). Nothing for the
 * plain level, so a figure that says nothing alarming stands alone.
 */
export function ToneMark({ tone, className }: { tone?: Tone; className?: string }) {
  if (!tone || tone === "default") return null
  return <StatusDot tone={tone} className={cn("size-2 align-middle", className)} />
}

/** The widths a column of placeholders cycles through, so they read as text rather than as a grid. */
const SKETCH = ["w-1/2", "w-2/5", "w-3/5", "w-1/3"]

/**
 * A part whose read is still in flight: placeholders in the shape of what is
 * coming, and the words for a screen reader. The theme's Skeleton, as `lines`
 * bars (a panel's text), `rows` (a table's: a name over its meta line, a mark
 * and its word, a meter; the toolbar and the column header stay where they
 * are), `figures` (a strip of figure tiles: label, figure, bar) or `facts`
 * (a sheet's names and values).
 */
export function Loading({
  label,
  lines = 3,
  shape = "lines",
  className,
}: {
  label: string
  /** How many: bars, rows, tiles or facts. */
  lines?: number
  shape?: "lines" | "rows" | "figures" | "facts"
  className?: string
}) {
  const n = Array.from({ length: lines }, (_, i) => i)
  return (
    <div
      role="status"
      className={cn(
        shape === "lines" && "flex flex-col gap-2",
        shape === "rows" && "flex flex-col",
        shape === "figures" && "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4",
        shape === "facts" && "grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5",
        className
      )}
    >
      <span className="sr-only">{label}</span>
      {shape === "lines" &&
        n.map((i) => <Skeleton key={i} aria-hidden className={cn("h-4", i === 0 ? "w-1/3" : i % 2 ? "w-full" : "w-5/6")} />)}
      {shape === "rows" &&
        n.map((i) => (
          <div key={i} aria-hidden className="grid h-13 grid-cols-[minmax(0,1fr)_5.5rem_6rem] items-center gap-3 border-b px-4 last:border-b-0">
            <span className="flex flex-col gap-1.5">
              <Skeleton className={cn("h-3", SKETCH[i % 4])} />
              <Skeleton className={cn("h-2", SKETCH[(i + 2) % 4])} />
            </span>
            <span className="flex items-center gap-1.5">
              <Skeleton className="size-2 shrink-0" />
              <Skeleton className="h-3 w-3/5" />
            </span>
            <Skeleton className="h-1.5 w-full" />
          </div>
        ))}
      {shape === "figures" &&
        n.map((i) => (
          <div key={i} aria-hidden className="flex flex-col justify-center gap-2.5 border-b px-5 py-4 last:border-b-0 sm:border-r xl:border-b-0">
            <Skeleton className="h-2.5 w-1/2" />
            <Skeleton className="h-7 w-2/5" />
            <Skeleton className="h-1.5 w-full" />
          </div>
        ))}
      {shape === "facts" &&
        n.map((i) => (
          <React.Fragment key={i}>
            <Skeleton aria-hidden className={cn("h-2.5", ["w-3/4", "w-3/5", "w-4/5"][i % 3])} />
            <Skeleton aria-hidden className={cn("h-3", SKETCH[(i + 1) % 4])} />
          </React.Fragment>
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

/**
 * A part of a sheet's tab (a node's, a certificate's): its small heading over
 * a rule, a muted line beside it, the why behind a mark, an action at its end.
 */
export function SheetSection({
  id,
  title,
  meta,
  info,
  action,
  className,
  children,
}: {
  id: string
  title: string
  meta?: React.ReactNode
  info?: { label: string; text: React.ReactNode }
  action?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-2.5", className)}>
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 border-b pb-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
        {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {children}
    </section>
  )
}

/** A muted aside: a note under a panel, or a callout inside one. */
export function Note({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bg-muted px-4 py-3.5 text-xs/relaxed text-foreground/60", className)} {...props} />
}

/** A state or warning banner using theme tokens and a status mark. */
export function Callout({
  tone,
  title,
  action,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  tone: "bad" | "warn"
  title?: string
  action?: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-sm",
        tone === "bad" ? "bg-destructive/12 dark:bg-destructive/26" : "bg-destructive/10 dark:bg-destructive/13",
        className
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <StatusDot tone={tone} className="mt-1.5 size-2 shrink-0" />
        <span className="flex min-w-0 flex-col gap-0.5">
          {title && <b className="font-semibold">{title}</b>}
          <span className="text-foreground/80">{children}</span>
        </span>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

/**
 * The list tables' header row and cells: the header is quiet, sentence-case
 * names on the card itself, over the rule its row draws.
 */
export const tableHeadRow = "hover:bg-transparent"
export const tableHead = "h-auto px-1.5 py-2.5 text-xs font-medium text-muted-foreground first:pl-4 last:pr-4"
export const tableCell = "px-1.5 py-2.5 first:pl-4 last:pr-4"

/**
 * A table panel that fits the window from `md` up, below the console's sticky
 * header (3.5rem) and the page's own (`--page-header`, which `StickyHeader`
 * measures) and above the page's bottom margin, inside the shell's inset
 * (0.5rem at each end; 6.5rem with the gap under the header): its toolbar and
 * pager stay in place, and its rows scroll inside it under a column header that
 * stays. Where the panel sits straight under the header, in a window tall
 * enough for the panel's least height (`min-h-70` beside it), the page itself
 * does not scroll; where something sits between them (a summary, a banner) the
 * page scrolls by that much. On a
 * phone the page scrolls as a whole. `dataPanel` goes on the card,
 * `dataPanelBody` on what holds the table between the toolbar and the pager. The
 * table's own horizontal scroller is lifted onto the body, so the header row
 * sticks to the body that scrolls; its rule is a shadow, which a sticky row keeps
 * where a collapsed border would stay behind. Nothing between the body and the
 * table may scroll on its own (no `overflow-x-auto` wrapper), or the header row
 * sticks to that instead.
 */
export const dataPanel = "md:max-h-[calc(100svh-6.5rem-var(--page-header,0px))]"
export const dataPanelBody = cn(
  "md:min-h-0 md:flex-1 md:overflow-auto",
  "md:[&_[data-slot=table-container]]:overflow-visible",
  "md:[&_[data-slot=table-header]]:sticky md:[&_[data-slot=table-header]]:top-0 md:[&_[data-slot=table-header]]:z-10",
  "md:[&_[data-slot=table-header]]:bg-card md:[&_[data-slot=table-header]]:shadow-[inset_0_-1px_0_var(--border)]"
)

/**
 * A filter column beside a table panel: it stays in view below the console's
 * header and the page's, and scrolls within itself when it is longer than the
 * window.
 */
export const filterRail =
  "lg:sticky lg:top-[calc(4.5rem+var(--page-header,0px))] lg:max-h-[calc(100svh-6.5rem-var(--page-header,0px))] lg:overflow-y-auto lg:pr-1"

/**
 * Under a log read a page at a time, while it has more: that older entries are
 * there, and Load older, which reads the next page (`onLoad`), pending while
 * it does (`reading`). `framed` rules it off under a card's table; in a
 * sheet's section it is a line of its own.
 */
export function LoadOlder({
  what = "entries",
  reading,
  onLoad,
  framed,
}: {
  what?: string
  reading: boolean
  onLoad: () => void
  framed?: boolean
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-3 text-xs text-muted-foreground", framed && "border-t px-4 py-2.5")}>
      Older {what} are available.
      <PendingButton
        variant="outline"
        size="sm"
        className="ml-auto data-disabled:opacity-50"
        pending={reading}
        pendingLabel="Loading…"
        focusableWhenDisabled
        onClick={onLoad}
      >
        Load older
      </PendingButton>
    </div>
  )
}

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

/**
 * A tab trigger whose active look is the sliding `ActiveThumb`, not its own.
 * The primitive's underline (`after:`), which only the line variant shows,
 * sits 5 px below the trigger, past the list's foot: drawn even unseen, it
 * made a list in a sideways-scrolling box scroll up and down too.
 */
export const thumbTrigger =
  "after:hidden data-active:bg-transparent group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent"

export interface SegmentItem<T extends string> {
  value: T
  label: string
  /** A number, or one said as a bound where the count stops: "999+". */
  count?: number | string
  /** A level's mark after the label, with its words for a screen reader: "expires within 30 days". */
  mark?: { tone: Tone; label: string }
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
 * Views of one page as underline tabs (the inventory's Connections, Algorithms
 * and Observers; a sheet's Finding and Evidence, a node's Overview and
 * Telemetry), each with its count, the line under the chosen one sliding to
 * the next. `end` sits at the row's other end: the page's scope-like choices.
 * With `panels` (each a `TabsContent`) the tabs and their panels are one
 * `Tabs`, the panels under the row; `activeRef` is the chosen tab's, where a
 * sheet sends focus as it opens. `frame` wraps the row in what holds it above
 * the panels (a page's pinned header), and `rootClassName` lays the whole out.
 */
export function UnderlineTabs<T extends string>({
  value,
  onValueChange,
  items,
  label,
  end,
  className,
  panels,
  activeRef,
  frame,
  rootClassName,
}: {
  value: T
  onValueChange: (value: T) => void
  items: SegmentItem<T>[]
  label: string
  end?: React.ReactNode
  className?: string
  panels?: React.ReactNode
  activeRef?: React.Ref<HTMLButtonElement>
  frame?: (row: React.ReactNode) => React.ReactNode
  rootClassName?: string
}) {
  const id = React.useId()
  // The row's height is its tabs' (`h-10`), not the list's own: a list that
  // scrolls sideways where the row does not fit then grows by a drawn
  // scrollbar, where a fixed height let the scrollbar take the tabs' room and
  // scroll the row up and down, the chosen tab's line out of sight.
  const list = (
    <TabsList
      variant="line"
      aria-label={label}
      className="max-w-full justify-start gap-5 overflow-x-auto p-0 group-data-horizontal/tabs:h-auto"
    >
      {items.map((x) => (
        <TabsTrigger
          key={x.value}
          value={x.value}
          ref={x.value === value ? activeRef : undefined}
          // A mark's words join the tab's name as one phrase: "Realm credential, expires within 30 days".
          aria-label={x.mark ? `${x.label}${x.count !== undefined ? ` ${x.count}` : ""}, ${x.mark.label}` : undefined}
          className="h-10 flex-none rounded-none border-0 px-0.5 after:hidden focus-visible:ring-inset"
        >
          {x.label}
          {x.count !== undefined && (
            <>
              {" "}
              <span className="font-normal text-muted-foreground tabular-nums">{x.count}</span>
            </>
          )}
          {x.mark && <StatusDot tone={x.mark.tone} />}
          {x.value === value && (
            <motion.span aria-hidden layoutId={`${id}-line`} transition={slide} className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground" />
          )}
        </TabsTrigger>
      ))}
    </TabsList>
  )
  const row = (inner: React.ReactNode) => (
    <div className={cn("flex flex-wrap items-end gap-x-5 gap-y-2 border-b", className)}>
      {inner}
      {end && <div className="ml-auto flex flex-wrap items-center gap-2 pb-1.5">{end}</div>}
    </div>
  )
  if (panels)
    return (
      <Tabs value={value} onValueChange={(v) => onValueChange(v as T)} className={rootClassName ?? "flex min-h-0 flex-1 flex-col gap-0"}>
        {frame ? frame(row(list)) : row(list)}
        {panels}
      </Tabs>
    )
  return row(
    <Tabs value={value} onValueChange={(v) => onValueChange(v as T)} className="max-w-full min-w-0 gap-0">
      {list}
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

/** A dialog whose header and footer stay pinned while its body scrolls inside the viewport. */
export const scrollDialog = "flex max-h-dvh flex-col gap-0 overflow-hidden p-0"

/**
 * Confirmation dialog for a destructive or state-changing action: pins header
 * and footer inside `max-h-dvh`, wraps long unbroken identifiers, scrolls the
 * consequence body, blocks dismissal and duplicate clicks while pending, and
 * guards post-await settlement against unmount.
 */
export function ConfirmConsequenceDialog({
  title,
  description,
  items,
  confirmLabel,
  pendingLabel = "Working…",
  pending,
  error,
  flashMessage,
  sizeClassName = "sm:max-w-md",
  onConfirm,
  onSuccess,
  onClose,
}: {
  title: React.ReactNode
  description: React.ReactNode
  items: Consequence[]
  confirmLabel: string
  pendingLabel?: string
  pending: boolean
  error?: Error | string | null
  flashMessage?: string
  sizeClassName?: string
  onConfirm: () => Promise<unknown>
  onSuccess?: () => void
  onClose: () => void
}) {
  const g = useConsole()
  const mounted = useMountedRef()
  const inFlightRef = React.useRef(false)
  const isBusy = () => pending || inFlightRef.current
  const errorText = error instanceof Error ? error.message : error

  function handleClose() {
    if (isBusy()) return
    onClose()
  }

  async function confirm() {
    if (isBusy()) return
    inFlightRef.current = true
    try {
      await onConfirm()
      if (!mounted.current) return
      if (flashMessage) g.flash(flashMessage)
      onSuccess?.()
    } catch {
      // Error is surfaced via `error` below.
    } finally {
      inFlightRef.current = false
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className={cn(scrollDialog, sizeClassName)}>
        <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
          <DialogTitle className="min-w-0 leading-snug wrap-anywhere">{title}</DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">{description}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ConsequenceList items={items} />
          {errorText && <ProblemText className="mt-3">{errorText}</ProblemText>}
        </div>
        <DialogFooter className="mx-0 mb-0 shrink-0">
          <Button
            variant="outline"
            disabled={pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={handleClose}
          >
            Cancel
          </Button>
          <PendingButton
            variant="destructive"
            pending={pending}
            pendingLabel={pendingLabel}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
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
