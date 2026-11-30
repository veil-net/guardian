"use client"

import * as React from "react"

import { Eyebrow, Loading, Segmented } from "@/components/console/primitives"
import { LineSwatch, SeriesChart } from "@/components/console/node-telemetry/charts"
import { Note } from "@/components/console/node-telemetry/note"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useNodeHistory, type HistoryRange } from "@/hooks/use-node-metrics"
import type { ApiMetricChart } from "@/lib/guardian/api-types"
import { formatMetric, METRIC_GROUPS } from "@/lib/guardian/metric-format"
import { ReadError } from "@/components/console/states"

const RANGES: { value: HistoryRange; label: string }[] = [
  { value: "1h", label: "1h" },
  { value: "6h", label: "6h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
]

const hasData = (c: ApiMetricChart) => c.series.some((s) => s.points.length > 0)
const lastOf = (points: [number, number][]) => points.at(-1)?.[1]

/**
 * What the node exported over OTLP, as Prometheus holds it: every metric over
 * a range, one measure per chart, grouped. A chart with nothing in the range is
 * named, not drawn — most counters stay empty until the event they count
 * happens.
 */
export function History({ n }: { n: NodeView }) {
  const g = useConsole()
  const [range, setRange] = React.useState<HistoryRange>("1h")
  // A node with no export block sends Prometheus nothing, so it is not asked about one.
  const q = useNodeHistory(n.realm, n.id, range, { enabled: n.exports, poll: g.live })

  const controls = <Segmented label="History range" value={range} onValueChange={setRange} items={RANGES} />

  if (!n.exports) {
    return (
      <Body controls={controls}>
        <Note>
          {n.isPhone
            ? "This phone was commissioned with Send telemetry off, so it sends no history to Prometheus."
            : "This node was commissioned without OTLP export, so it sends no history to Prometheus."}
        </Note>
      </Body>
    )
  }
  if (q.isPending) return <Body controls={controls}>{<Loading label="Querying Prometheus…" lines={4} />}</Body>
  if (q.error)
    return (
      <Body controls={controls}>
        <ReadError title="History could not be loaded" error={q.error} retry={q} className="p-0" />
      </Body>
    )

  const h = q.data
  if (h.prometheus !== "ok" || !h.charts) {
    return (
      <Body controls={controls}>
        <Note>
          {h.prometheus === "none"
            ? "No metrics store is configured on this deployment."
            : "Prometheus is unreachable. In-band telemetry is unaffected."}
        </Note>
      </Body>
    )
  }

  const charts = h.charts
  return (
    <Body controls={controls}>
      {!charts.some(hasData) && <Note>No data exported in this range. Nodes report every 60 seconds.</Note>}
      {METRIC_GROUPS.map((group) => {
        const here = charts.filter((c) => c.group === group)
        if (!here.length) return null
        const drawn = here.filter(hasData)
        const empty = here.filter((c) => !hasData(c))
        return (
          <section key={group} className="flex flex-col gap-2">
            <Eyebrow>{group}</Eyebrow>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              {drawn.map((c) => (
                <ChartCard key={c.id} chart={c} start={h.start!} end={h.end!} />
              ))}
            </div>
            {empty.length > 0 && (
              <p className="text-xs text-foreground/60">
                No data in this range: {empty.map((c) => c.title).join(", ")}.
              </p>
            )}
          </section>
        )
      })}
    </Body>
  )
}

function Body({ controls, children }: { controls: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-foreground/60">OTLP history from Prometheus</span>
        {controls}
      </div>
      {children}
    </div>
  )
}

function ChartCard({ chart, start, end }: { chart: ApiMetricChart; start: number; end: number }) {
  const two = chart.series.length === 2
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium">{chart.title}</span>
        {!two && (
          <span className="font-mono text-foreground/60">
            {lastOf(chart.series[0].points) !== undefined ? formatMetric(chart.unit, lastOf(chart.series[0].points)!) : "—"}
          </span>
        )}
      </figcaption>
      {two && (
        <div className="flex flex-wrap gap-x-3 text-xs text-foreground/60">
          {chart.series.map((s, i) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <LineSwatch dashed={i === 1} />
              {s.label}
              <b className="font-mono font-medium text-foreground">
                {lastOf(s.points) !== undefined ? formatMetric(chart.unit, lastOf(s.points)!) : "—"}
              </b>
            </span>
          ))}
        </div>
      )}
      <SeriesChart chart={chart} start={start} end={end} />
      {chart.breakdown && chart.breakdown.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs">
          {chart.breakdown.map((b) => (
            <li key={b.label} className="flex justify-between gap-2">
              <span className="truncate text-foreground/60">{b.label}</span>
              <span className="font-mono">{formatMetric(chart.unit, b.mean)} avg</span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  )
}
