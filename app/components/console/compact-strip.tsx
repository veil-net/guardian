"use client"

/**
 * A fitted table page's figures in one short ruled card over its table, so the
 * table keeps the room: each figure its label over it, the figure in the
 * page's colour with its level as a mark (`ToneMark`), a few words or one
 * action after it; and, where the figures have a day behind them, the day by
 * hour as a mini bar (`HourBars`), each hour's parts stacked worst on top.
 */
import * as React from "react"
import { cn } from "cn"

import { StatusDot, ToneMark } from "@/components/console/primitives"
import { toneFill, type Tone } from "@/lib/guardian/tone"

export interface CompactFigure {
  key: string
  label: string
  figure: React.ReactNode
  /** The figure's level: its mark ahead of it. */
  tone?: Tone
  /** An identifier (a node's name) rather than a count: mono, a step smaller. */
  mono?: boolean
  /** After the figure, muted: "90 days each". */
  note?: React.ReactNode
  /** After the figure: the one thing to do about it ("Show refused"). */
  action?: React.ReactNode
}

export function CompactStrip({
  label,
  figures,
  children,
  className,
}: {
  label: string
  figures: CompactFigure[]
  /** A wider last cell: the day by hour. */
  children?: React.ReactNode
  className?: string
}) {
  return (
    <section aria-label={label} className={cn("flex-none overflow-hidden bg-card ring-1 ring-foreground/10", className)}>
      {/* Each cell rules its right and bottom; the card clips the last of each. */}
      <div className="-mr-px -mb-px flex flex-wrap">
        {figures.map((f) => (
          <div key={f.key} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 border-r border-b px-5 py-3 max-md:px-4">
            <span className="text-xs font-medium text-foreground/60">{f.label}</span>
            <span className="flex min-w-0 items-baseline gap-2">
              <ToneMark tone={f.tone} className="self-center" />
              <span className={cn("shrink-0 font-semibold whitespace-nowrap tabular-nums", f.mono ? "font-mono text-xl/8" : "text-2xl tracking-tight")}>
                {f.figure}
              </span>
              {f.note && <span className="min-w-0 truncate text-xs text-muted-foreground">{f.note}</span>}
              {f.action}
            </span>
          </div>
        ))}
        {children && <div className="flex min-w-0 grow-2 basis-80 flex-col gap-1 border-r border-b px-5 pt-2.5 pb-2 max-md:px-4">{children}</div>}
      </div>
    </section>
  )
}

export interface HourSlot {
  key: string
  /** Each part's count, the healthy first: stacked bottom to top. */
  parts: { key: string; value: number; tone: Tone }[]
}

/**
 * A day by hour as a mini bar chart: one bar an hour, its parts stacked, a
 * part that is there drawn at least a few pixels tall so a single refusal
 * shows. `label` says it for a screen reader; the legend and the ticks say it
 * for everyone.
 */
export function HourBars({
  title,
  slots,
  label,
  legend,
  ticks,
  barsClassName,
}: {
  title: string
  slots: HourSlot[]
  label: string
  legend: { key: string; label: string; tone: Tone }[]
  /** Under the bars, spread evenly: "06:00", …, "Now". */
  ticks: string[]
  /** The bars' height where they stand alone in a card, not in a strip: `h-24`. */
  barsClassName?: string
}) {
  const most = Math.max(1, ...slots.map((s) => s.parts.reduce((sum, p) => sum + p.value, 0)))
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-foreground/60">{title}</span>
        <ul className="ml-auto flex gap-3 text-xs text-foreground/60">
          {legend.map((l) => (
            <li key={l.key} className="flex items-center gap-1.5">
              <StatusDot tone={l.tone} className="size-2" />
              {l.label}
            </li>
          ))}
        </ul>
      </span>
      <div role="img" aria-label={label} className={cn("flex h-8 items-end gap-0.5", barsClassName)}>
        {slots.map((s) => (
          <span key={s.key} className="flex h-full flex-1 flex-col-reverse gap-px">
            {s.parts
              .filter((p) => p.value > 0)
              .map((p) => (
                <span key={p.key} className={cn("min-h-0.75", toneFill[p.tone])} style={{ height: `${(100 * p.value) / most}%` }} />
              ))}
          </span>
        ))}
      </div>
      <div aria-hidden className="flex justify-between font-mono text-xs text-muted-foreground tabular-nums">
        {ticks.map((t, i) => (
          <span key={`${t}-${i}`}>{t}</span>
        ))}
      </div>
    </>
  )
}
