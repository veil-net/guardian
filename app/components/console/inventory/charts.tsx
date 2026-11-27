"use client"

import * as React from "react"
import { cn } from "cn"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"

import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import type { ApiDeadline, ApiInventory } from "@/lib/guardian/api-types"
import { DAY, getNow, ms } from "@/lib/guardian/format"

/**
 * The inventory's two pictures: the share of pairs that were quantum-safe each
 * day, drawn like the node panel's charts (one series, `--sidebar-primary`),
 * and the dates it is measured against, the deployment's profile's as the
 * plan answers them, as quiet marks on a line of years.
 */

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const dayLabel = (t: number) => {
  const d = new Date(t)
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`
}

/** A day's share, in percent; none on a day nothing was seen. */
export const safePct = (t: { pairs: number; safe: number }) => (t.pairs ? Math.round((t.safe / t.pairs) * 100) : null)

const config = { pct: { label: "Quantum-safe", color: "var(--sidebar-primary)" } } satisfies ChartConfig

export function TrendChart({ trend }: { trend: ApiInventory["trend"] }) {
  const data = React.useMemo(
    () => trend.map((t) => ({ t: ms(`${t.day}T00:00:00Z`), pct: safePct(t) })).filter((x) => x.pct !== null),
    [trend]
  )
  if (data.length === 0) return <p className="text-xs text-muted-foreground">No traffic observed in this window.</p>
  const first = data[0]
  const last = data.at(-1)!
  const span = Math.max(DAY, last.t - first.t)
  const ticks = data.length < 4 ? data.map((d) => d.t) : [0, 1, 2, 3].map((k) => Math.round((first.t + (span * k) / 3) / DAY) * DAY)

  return (
    <div>
      <p className="sr-only">
        Quantum-safe share by day: {first.pct}% on {dayLabel(first.t)}, {last.pct}% on {dayLabel(last.t)}.
      </p>
      <ChartContainer config={config} className="aspect-auto h-36 w-full min-w-0">
        <LineChart data={data} margin={{ left: 0, right: 2, top: 12, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            domain={[first.t, Math.max(last.t, first.t + DAY)]}
            ticks={ticks}
            tickFormatter={dayLabel}
            tickLine={false}
            axisLine={false}
            tickSize={0}
            tickMargin={6}
            height={20}
            className="font-mono"
          />
          <YAxis
            mirror
            width={48}
            domain={[0, 100]}
            ticks={[0, 50, 100]}
            tickFormatter={(v: number) => `${v}%`}
            tickLine={false}
            axisLine={false}
            tickSize={0}
            tickMargin={0}
            dy={-6}
            className="font-mono"
          />
          <ChartTooltip
            cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
            content={({ active, payload }) => {
              const row = payload?.[0]?.payload as { t: number; pct: number } | undefined
              if (!active || !row) return null
              return (
                <div className="grid min-w-28 gap-1 border bg-background px-2.5 py-1.5 text-xs shadow-xl">
                  <div className="font-mono text-muted-foreground">{dayLabel(row.t)}</div>
                  <div className="flex items-center gap-2">
                    <span className="flex-1 text-muted-foreground">Quantum-safe</span>
                    <span className="font-mono tabular-nums">{row.pct}%</span>
                  </div>
                </div>
              )
            }}
          />
          <Line
            dataKey="pct"
            type="linear"
            stroke="var(--sidebar-primary)"
            strokeWidth={2}
            strokeLinejoin="round"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
            isAnimationActive={false}
          />
        </LineChart>
      </ChartContainer>
    </div>
  )
}

/** A deadline as the pictures draw it: what, when, and as its source writes it. */
type Dated = Pick<ApiDeadline, "key" | "label" | "at" | "text">

/**
 * The deadlines on a line of years, today marked, each a dashed mark labelled
 * beside it; `list` in a narrow column, where the line's words would shrink
 * past reading. The deployment's profile's, as the plan answers them.
 */
export function Deadlines({ deadlines, list = false, className }: { deadlines: Dated[]; list?: boolean; className?: string }) {
  return (
    <>
      {/* A phone's width would shrink the line's words past reading: there they are a list. */}
      <dl className={cn("flex flex-col gap-2 text-xs", !list && "sm:hidden", className)}>
        {deadlines.map((d) => (
          <div key={d.key} className="flex gap-3">
            <dt className="flex-1 text-muted-foreground">{d.label}</dt>
            <dd className="font-mono tabular-nums">{d.text}</dd>
          </div>
        ))}
      </dl>
      {!list && <DeadlineLine deadlines={deadlines} className="max-sm:hidden" />}
    </>
  )
}

/** How wide the line is drawn, in its own units: a report's column, so its words keep their size there. */
const LINE = 800

/**
 * This year to the year after the last deadline on one line, today marked
 * (`today` its words: the roadmap's "Now"), each deadline a dashed mark
 * labelled to its left, the latest on top so no mark crosses a label; one too
 * near the line's start for its words is labelled to its right.
 */
export function DeadlineLine({ deadlines, today = "Today", className }: { deadlines: Dated[]; today?: string; className?: string }) {
  const now = getNow()
  const first = new Date(now).getUTCFullYear()
  const last = Math.max(first + 1, ...deadlines.map((d) => new Date(ms(`${d.at}T00:00:00Z`)).getUTCFullYear() + 1))
  const from = Date.UTC(first, 0, 1)
  const to = Date.UTC(last, 0, 1)
  const x = (t: number) => 8 + ((Math.min(Math.max(t, from), to) - from) / (to - from)) * (LINE - 16)
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const base = 8 + deadlines.length * 16
  return (
    <svg
      viewBox={`0 0 ${LINE} ${base + 28}`}
      className={cn("block h-auto w-full text-xs", className)}
      role="img"
      aria-label={`${today}; then ${deadlines.map((d) => `${d.label} ${d.text}`).join(", ")}`}
    >
      <line x1="8" y1={base} x2={LINE - 8} y2={base} className="stroke-border" />
      {deadlines.map((d, i) => {
        const at = x(ms(`${d.at}T00:00:00Z`))
        const y = 4 + (deadlines.length - 1 - i) * 16
        // Its words, about 6.5 units a character, fit to its left, or go to its right.
        const right = at - 5 < `${d.label} · ${d.text}`.length * 6.5
        return (
          <g key={d.key}>
            <line x1={at} y1={y} x2={at} y2={base} strokeDasharray="3 3" className="stroke-muted-foreground opacity-60" />
            <text x={right ? at + 5 : at - 5} y={y + 9} textAnchor={right ? "start" : "end"} className="fill-muted-foreground">
              {d.label} · {d.text}
            </text>
          </g>
        )
      })}
      <rect x={x(now) - 3} y={base - 3} width="6" height="6" className="fill-sidebar-primary" />
      <text x={x(now)} y={base - 11} textAnchor={x(now) < 60 ? "start" : "middle"} className="fill-muted-foreground">
        {today}
      </text>
      {years.map((year, i) => (
        <text
          key={year}
          x={x(Date.UTC(year, 0, 1))}
          y={base + 20}
          textAnchor={i === 0 ? "start" : i === years.length - 1 ? "end" : "middle"}
          className="fill-muted-foreground font-mono"
        >
          {year}
        </text>
      ))}
    </svg>
  )
}
