"use client"

import * as React from "react"
import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, Rectangle, XAxis, YAxis, type RectangleProps } from "recharts"

import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import type { ApiMetricChart, MetricUnit } from "@/lib/guardian/api-types"
import { formatMetric, REACH_LABEL, timeLabel } from "@/lib/guardian/metric-format"

/**
 * The node panel's charts.
 *
 * **One hue, and identity never in colour.** The console's chart tokens are one
 * blue ramp plus status red, and no two of them pass a colour-vision check as a
 * pair in both themes — so every mark is `--sidebar-primary`, which switches
 * with the theme, and a second series is told apart by its dashed line, the
 * legend's line swatch and its label. One measure per chart; never two scales.
 */

const SOLID = "var(--sidebar-primary)"

/** A line swatch for a legend: solid, or dashed like the second series. */
export function LineSwatch({ dashed }: { dashed?: boolean }) {
  return (
    <svg width="16" height="6" aria-hidden className="shrink-0">
      <line x1="0" y1="3" x2="16" y2="3" stroke={SOLID} strokeWidth="2" strokeDasharray={dashed ? "4 3" : undefined} />
    </svg>
  )
}

interface Row {
  t: number
  [key: string]: number
}

/** One history chart: a series, or two sharing the unit; a crosshair and a tooltip. */
export function SeriesChart({ chart, start, end }: { chart: ApiMetricChart; start: number; end: number }) {
  const span = end - start
  const data = React.useMemo(() => {
    const rows = new Map<number, Row>()
    for (const s of chart.series) {
      for (const [t, v] of s.points) {
        const row = rows.get(t) ?? { t }
        row[s.key] = v
        rows.set(t, row)
      }
    }
    return [...rows.values()].sort((a, b) => a.t - b.t)
  }, [chart.series])

  const config = Object.fromEntries(chart.series.map((s) => [s.key, { label: s.label, color: SOLID }])) as ChartConfig
  const reach = chart.unit === "reachability"
  const ticks = [0, 1, 2, 3].map((k) => Math.round(start + (span * k) / 3))

  return (
    <ChartContainer config={config} className="aspect-auto h-32 w-full min-w-0">
      <LineChart data={data} margin={{ left: 0, right: 2, top: 12, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="t"
          type="number"
          domain={[start, end]}
          ticks={ticks}
          tickFormatter={(t: number) => timeLabel(t, span)}
          tickLine={false}
          axisLine={false}
          tickSize={0}
          tickMargin={6}
          height={20}
          className="font-mono"
        />
        <YAxis
          mirror
          width={96}
          domain={reach ? [1, 4] : [0, "auto"]}
          ticks={reach ? [1, 2, 3, 4] : undefined}
          tickCount={reach ? undefined : 3}
          allowDecimals={!reach}
          tickFormatter={(v: number) => formatMetric(chart.unit, v)}
          tickLine={false}
          axisLine={false}
          tickSize={0}
          tickMargin={0}
          dy={-6}
          className="font-mono"
        />
        <ChartTooltip
          cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
          content={({ active, payload }) => (
            <TimeTooltip active={active} payload={payload} unit={chart.unit} span={span} chart={chart} />
          )}
        />
        {chart.series.map((s, i) => (
          <Line
            key={s.key}
            dataKey={s.key}
            name={s.label}
            type={reach ? "stepAfter" : "linear"}
            stroke={SOLID}
            strokeWidth={2}
            strokeDasharray={i === 1 ? "5 4" : undefined}
            strokeLinejoin="round"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartContainer>
  )
}

/** What a tooltip is handed for each series under the cursor. */
interface TipEntry {
  dataKey?: unknown
  name?: unknown
  value?: unknown
  payload?: unknown
}

function TimeTooltip({
  active,
  payload,
  unit,
  span,
  chart,
}: {
  active?: boolean
  payload?: readonly TipEntry[]
  unit: MetricUnit
  span: number
  chart: ApiMetricChart
}) {
  if (!active || !payload?.length) return null
  const t = (payload[0].payload as Row).t
  return (
    <div className="grid min-w-32 gap-1 border bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <div className="font-mono text-muted-foreground">{timeLabel(t, Math.min(span, 86_400))}</div>
      {payload.map((p) => {
        const index = chart.series.findIndex((s) => s.key === p.dataKey)
        return (
          <div key={String(p.dataKey)} className="flex items-center gap-2">
            <LineSwatch dashed={index === 1} />
            <span className="flex-1 text-muted-foreground">{String(p.name)}</span>
            <span className="font-mono tabular-nums">{formatMetric(unit, Number(p.value))}</span>
          </div>
        )
      })}
    </div>
  )
}

/** A label cut to fit the axis, with the whole of it on hover. */
function CategoryTick({ x, y, payload }: { x?: number | string; y?: number | string; payload?: { value: string } }) {
  const full = payload?.value ?? ""
  const shown = full.length > 30 ? `${full.slice(0, 29)}…` : full
  return (
    <text x={x} y={y} dy="0.32em" textAnchor="end" className="fill-foreground text-xs">
      <title>{full}</title>
      {shown}
    </text>
  )
}

/**
 * A snapshot: one bar per value, in one hue, the metric named on the axis and
 * its value at the bar's end. Values of one unit only — a chart never mixes
 * bytes with counts.
 */
export function SnapshotBars({ rows, unit }: { rows: { label: string; value: number }[]; unit: MetricUnit }) {
  const config = { value: { label: "value", color: SOLID } } satisfies ChartConfig
  return (
    <ChartContainer config={config} className="aspect-auto w-full min-w-0" style={{ height: rows.length * 24 + 8 }}>
      <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 64, top: 4, bottom: 4 }} barCategoryGap={4}>
        <XAxis type="number" hide domain={[0, "auto"]} />
        <YAxis
          type="category"
          dataKey="label"
          width={196}
          tickLine={false}
          axisLine={false}
          tickSize={0}
          tickMargin={8}
          tick={CategoryTick}
          interval={0}
        />
        <ChartTooltip
          cursor={{ fill: "var(--muted)" }}
          content={({ active, payload }) =>
            active && payload?.length ? (
              <div className="border bg-background px-2.5 py-1.5 text-xs shadow-xl">
                <div className="text-muted-foreground">{(payload[0].payload as { label: string }).label}</div>
                <div className="font-mono tabular-nums">{formatMetric(unit, Number(payload[0].value))}</div>
              </div>
            ) : null
          }
        />
        {/* A shape of its own keeps a zero on the chart: recharts drops a zero-width bar, and its label with it. */}
        <Bar
          dataKey="value"
          fill={SOLID}
          radius={[0, 4, 4, 0]}
          barSize={12}
          isAnimationActive={false}
          shape={(p: RectangleProps) => <Rectangle {...p} />}
        >
          <LabelList
            dataKey="value"
            position="right"
            className="fill-foreground font-mono text-xs"
            formatter={(v: unknown) => formatMetric(unit, Number(v))}
          />
        </Bar>
      </BarChart>
    </ChartContainer>
  )
}

export { REACH_LABEL }
