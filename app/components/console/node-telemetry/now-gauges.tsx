"use client"

import * as React from "react"

import { Eyebrow, Meter } from "@/components/console/primitives"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { ApiInBandSample, ApiNodeInBand } from "@/lib/guardian/api-types"
import { uptime } from "@/lib/guardian/format"
import { formatMetric, groupOfMetric, humanize, METRIC_GROUPS, unitOfName } from "@/lib/guardian/metric-format"
import { cn } from "cn"

type Answer = NonNullable<ApiNodeInBand["answer"]>

/** One label value of a labelled metric. */
interface Part {
  label: string
  value: string
  zero: boolean
}

/**
 * A gauge tile: one metric as it stands now. A meter only where anchor gives
 * the metric a real limit; nothing here invents a maximum.
 */
interface Gauge {
  key: string
  label: string
  /** Absent for a labelled gauge, whose kinds do not add up to anything. */
  value?: string
  zero: boolean
  note?: string
  meter?: { value: number; label: string }
  /** A labelled metric's values, one per label. */
  parts?: Part[]
}

/**
 * The metrics a meter can honestly fill: the counter, and the one it is counted
 * out of. anchor documents punch successes against attempts as "the health of
 * NAT traversal".
 */
const OUT_OF: Record<string, { of: string; noun: string }> = {
  anchor_punch_successes_total: { of: "anchor_punch_attempts_total", noun: "attempts" },
}

/** Sizes read exactly, never rounded to KiB: 1420 is an MTU, 1.39 KiB is not. */
const EXACT_BYTES = new Set(["anchor_overlay_mtu_bytes"])

/** A label value as a tile shows it: the reason itself, or `key value`. */
const partLabel = (labels: Record<string, string>) =>
  Object.entries(labels)
    .map(([k, v]) => (k === "reason" || k === "kind" || k === "stage" || k === "how" ? v : `${k} ${v}`))
    .join(" · ")

/** The tiles for one group's samples, one per metric name, in the order anchor sent them. */
function gaugesOf(samples: ApiInBandSample[], all: ApiInBandSample[]): { now: Gauge[]; since: Gauge[] } {
  const byName = new Map<string, ApiInBandSample[]>()
  for (const s of samples) byName.set(s.name, [...(byName.get(s.name) ?? []), s])

  const now: Gauge[] = []
  const since: Gauge[] = []
  for (const [name, list] of byName) {
    const unit = unitOfName(name)
    const label = humanize(name)
    const first = list[0]

    if (first.kind === "observations") {
      // One tile per series: latency is per peer or per leg, and those never add up.
      for (const s of list) {
        const o = s.observations
        if (!o) continue
        const parts = partLabel(s.labels)
        since.push({
          key: `${name}${parts}`,
          label: parts ? `${label} · ${parts}` : label,
          value: o.count ? formatMetric(unit, o.sum / o.count) : "—",
          zero: o.count === 0,
          note: o.count ? `mean of ${o.count} · ${formatMetric(unit, o.min)} – ${formatMetric(unit, o.max)}` : "none observed",
        })
      }
      continue
    }

    const labelled = list.length > 1 || Object.keys(first.labels).length > 0
    const target = first.kind === "counter" ? since : now
    if (!labelled) {
      const v = first.value ?? 0
      const g: Gauge = {
        key: name,
        label,
        value: EXACT_BYTES.has(name) ? `${v} B` : formatMetric(unit, v),
        zero: v === 0,
      }
      const out = OUT_OF[name]
      const total = out && all.find((x) => x.name === out.of && Object.keys(x.labels).length === 0)?.value
      if (out && total) {
        g.meter = { value: Math.min(100, (v / total) * 100), label: `${label} of ${out.noun}` }
        g.note = `of ${formatMetric(unit, total)} ${out.noun}`
      }
      target.push(g)
      continue
    }

    const parts = list
      .map((s) => ({ label: partLabel(s.labels) || "—", raw: s.value ?? 0 }))
      .sort((a, b) => b.raw - a.raw)
      .map((p) => ({ label: p.label, value: formatMetric(unit, p.raw), zero: p.raw === 0 }))
    // A counter's reasons add up to how often it happened; a gauge's kinds are
    // different things, so it has no total.
    const sum = list.reduce((acc, s) => acc + (s.value ?? 0), 0)
    target.push({
      key: name,
      label,
      value: first.kind === "counter" ? formatMetric(unit, sum) : undefined,
      zero: sum === 0,
      parts,
    })
  }
  return { now, since }
}

/**
 * The node now, as its realm's admin node last heard it: every sample as a gauge
 * tile, grouped by what it measures — what holds now first, then what has
 * counted up since the anchor started.
 */
export function NowGauges({ answer }: { answer: Answer }) {
  // What the answer states outright rather than as a sample; reachability is
  // left out of the groups below, so it is shown once.
  const status: Gauge[] = [
    { key: "uptime", label: "Uptime", value: uptime(answer.uptimeSeconds), zero: false },
    {
      key: "reachability",
      label: "Reachability",
      value: answer.reachability ? formatMetric("reachability", answer.reachability) : "—",
      zero: !answer.reachability,
    },
  ]
  const samples = answer.samples.filter((s) => s.name !== "anchor_reachability")

  return (
    <div className="flex flex-col gap-5">
      <GaugeGroup title="Status" now={status} since={[]} />
      {METRIC_GROUPS.map((group) => {
        const here = samples.filter((s) => groupOfMetric(s.name) === group)
        if (!here.length) return null
        const { now, since } = gaugesOf(here, samples)
        return <GaugeGroup key={group} title={group} now={now} since={since} />
      })}

      {answer.routes.length > 0 && (
        <section className="flex flex-col gap-2">
          <Eyebrow>Routes</Eyebrow>
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead>Network</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Via</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {answer.routes.map((r) => (
                <TableRow key={`${r.prefix}${r.state}`}>
                  <TableCell className="font-mono">{r.prefix}</TableCell>
                  <TableCell>{r.state === "refused" && r.reason ? `refused · ${r.reason}` : r.state}</TableCell>
                  <TableCell className="font-mono">{r.via.map((v) => v.slice(0, 16)).join(", ") || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  )
}

function GaugeGroup({ title, now, since }: { title: string; now: Gauge[]; since: Gauge[] }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <Eyebrow>{title}</Eyebrow>
      {now.length > 0 && <Tiles gauges={now} caption={since.length ? "now" : undefined} />}
      {since.length > 0 && <Tiles gauges={since} caption="since this anchor started" />}
    </section>
  )
}

function Tiles({ gauges, caption }: { gauges: Gauge[]; caption?: string }) {
  return (
    <div className="flex flex-col gap-1">
      {caption && <span className="text-xs text-foreground/60">{caption}</span>}
      <dl className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {gauges.map((g) => (
          <Tile key={g.key} g={g} />
        ))}
      </dl>
    </div>
  )
}

function Tile({ g }: { g: Gauge }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 border bg-popover px-2.5 py-2", g.parts && "col-span-full")}>
      <dt className="truncate text-xs text-muted-foreground" title={g.label}>
        {g.label}
      </dt>
      <dd className="flex flex-col gap-1">
        {g.value !== undefined && (
          <span className={cn("font-mono text-lg font-semibold tracking-tight", g.zero && "font-normal text-foreground/60")}>
            {g.value}
          </span>
        )}
        {g.meter && <Meter value={g.meter.value} label={g.meter.label} className="bg-border" />}
        {g.note && <span className="text-xs text-foreground/60">{g.note}</span>}
        {g.parts && (
          <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
            {g.parts.map((p) => (
              <li key={p.label} className="flex min-w-0 justify-between gap-2">
                <span className="truncate text-foreground/60" title={p.label}>
                  {p.label}
                </span>
                <span className={cn("font-mono", p.zero && "text-foreground/60")}>{p.value}</span>
              </li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  )
}
