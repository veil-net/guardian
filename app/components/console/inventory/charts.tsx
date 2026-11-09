"use client"

import * as React from "react"
import { cn } from "cn"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"

import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import type { ApiInventory } from "@/lib/guardian/api-types"
import { DAY, getNow, ms } from "@/lib/guardian/format"

/**
 * The inventory's two pictures: the share of pairs that were quantum-safe each
 * day, drawn like the node panel's charts (one series, `--sidebar-primary`),
 * and the dates it is measured against, as quiet marks on a line of years.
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

/** The dates the inventory is measured against: US federal, for reference. */
const DEADLINES = [
  { label: "TLS 1.3 required", at: "2030-01-02", text: "2 Jan 2030" },
  { label: "Post-quantum key establishment", at: "2030-12-31", text: "31 Dec 2030" },
  { label: "Post-quantum signatures", at: "2031-12-31", text: "31 Dec 2031" },
]

/**
 * 2026 to 2032 on one line, today marked, each deadline a dashed mark labelled
 * to its left; `list` in a narrow column, where the line's words would shrink
 * past reading.
 */
export function Deadlines({ list = false, className }: { list?: boolean; className?: string }) {
  const from = Date.UTC(2026, 0, 1)
  const to = Date.UTC(2032, 0, 1)
  const x = (t: number) => 8 + ((t - from) / (to - from)) * 516
  const today = Math.min(Math.max(getNow(), from), to)
  const years = [2026, 2027, 2028, 2029, 2030, 2031, 2032]

  return (
    <>
      {/* A phone's width would shrink the line's words past reading: there they are a list. */}
      <dl className={cn("flex flex-col gap-2 text-xs", !list && "sm:hidden", className)}>
        {DEADLINES.map((d) => (
          <div key={d.label} className="flex gap-3">
            <dt className="flex-1 text-muted-foreground">{d.label}</dt>
            <dd className="font-mono tabular-nums">{d.text}</dd>
          </div>
        ))}
      </dl>
      {!list && <DeadlineLine x={x} today={today} years={years} />}
    </>
  )
}

function DeadlineLine({ x, today, years }: { x: (t: number) => number; today: number; years: number[] }) {
  return (
    <svg
      viewBox="0 0 532 84"
      className="block h-auto w-full text-xs max-sm:hidden"
      role="img"
      aria-label={`Deadlines: ${DEADLINES.map((d) => `${d.label} ${d.text}`).join(", ")}`}
    >
      <line x1="8" y1="56" x2="524" y2="56" className="stroke-border" />
      {DEADLINES.map((d, i) => {
        const at = x(ms(`${d.at}T00:00:00Z`))
        const y = 4 + (DEADLINES.length - 1 - i) * 16
        return (
          <g key={d.label}>
            <line x1={at} y1={y} x2={at} y2="56" strokeDasharray="3 3" className="stroke-muted-foreground opacity-60" />
            <text x={at - 5} y={y + 9} textAnchor="end" className="fill-muted-foreground">
              {d.label} · {d.text}
            </text>
          </g>
        )
      })}
      <rect x={x(today) - 3} y="53" width="6" height="6" className="fill-sidebar-primary" />
      <text x={x(today)} y="45" textAnchor="middle" className="fill-muted-foreground">
        Today
      </text>
      {years.map((year, i) => (
        <text
          key={year}
          x={x(Date.UTC(year, 0, 1))}
          y="76"
          textAnchor={i === 0 ? "start" : i === years.length - 1 ? "end" : "middle"}
          className="fill-muted-foreground font-mono"
        >
          {year}
        </text>
      ))}
    </svg>
  )
}
