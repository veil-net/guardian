"use client"

import * as React from "react"

import { Eyebrow } from "@/components/console/primitives"
import { SnapshotBars } from "@/components/console/node-telemetry/charts"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useNodeInBand } from "@/hooks/use-node-metrics"
import type { ApiInBandSample, MetricUnit } from "@/lib/guardian/api-types"
import { ago, uptime } from "@/lib/guardian/format"
import { formatMetric, groupOfMetric, humanize, METRIC_GROUPS, REACH_LABEL, unitOfName } from "@/lib/guardian/metric-format"

/** A sample's row label: its name, and its labels when it has any. */
const labelOf = (s: ApiInBandSample) => {
  const labels = Object.entries(s.labels)
    .map(([k, v]) => (k === "reason" || k === "kind" ? v : `${k} ${v}`))
    .join(" · ")
  return labels ? `${humanize(s.name)} · ${labels}` : humanize(s.name)
}

/**
 * What the node said about itself the last time its realm's observer asked: a
 * snapshot of now, every sample it sent, grouped.
 */
export function InBandTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const q = useNodeInBand(n.realm, n.id, { enabled: !n.revoked, poll: g.live })

  if (n.revoked) return <Note>Revoked nodes are not asked.</Note>
  if (q.isPending) return <Note>Asking…</Note>
  if (q.error) return <Note>{q.error.message}</Note>

  const { inBand, answer, failure, askedAt } = q.data
  if (!answer) {
    return (
      <Note>
        {inBand.state === "withheld" || inBand.state === "failed"
          ? `No observer in this realm: ${inBand.reason ?? inBand.state}.`
          : failure
            ? `Not answered yet — the observer's last order: ${failure}.`
            : "Not asked yet: the realm's observer asks every node every 30 seconds."}
      </Note>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <dl className="grid grid-cols-3 gap-px bg-border ring-1 ring-border">
          {[
            ["Uptime", uptime(answer.uptimeSeconds)],
            ["Connections", answer.connections],
            ["Peers known", answer.peersKnown],
            ["Reachability", answer.reachability ? REACH_LABEL[answer.reachability] : "—"],
            ["Overlay MTU", answer.mtu ?? "—"],
            ["Routes served", answer.routes.filter((r) => r.state === "served").length],
          ].map(([k, v]) => (
            <div key={k} className="flex flex-col gap-0.5 bg-popover px-2.5 py-2">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="font-mono text-sm">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-foreground/60">
          Answered {ago(answer.at)} to this guardian&apos;s observer. Counters run from when this anchor started.
          {failure && askedAt ? ` The last order, ${ago(askedAt)}: ${failure}.` : ""}
          {answer.truncated ? " The answer was trimmed to fit one frame; some samples are missing." : ""}
        </p>
      </div>

      {METRIC_GROUPS.map((group) => (
        <SampleGroup key={group} group={group} samples={answer.samples.filter((s) => groupOfMetric(s.name) === group)} />
      ))}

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

/** One group's samples: counters, gauges and observations, each unit charted on its own. */
function SampleGroup({ group, samples }: { group: string; samples: ApiInBandSample[] }) {
  if (!samples.length) return null

  const bars = (kind: "counter" | "gauge") => {
    const byUnit = new Map<MetricUnit, { label: string; value: number }[]>()
    for (const s of samples) {
      if (s.kind !== kind || s.value === null) continue
      const unit = unitOfName(s.name)
      byUnit.set(unit, [...(byUnit.get(unit) ?? []), { label: labelOf(s), value: s.value }])
    }
    return [...byUnit.entries()]
  }
  const counters = bars("counter")
  const gauges = bars("gauge")
  const observed = samples.filter((s) => s.kind === "observations" && s.observations)

  return (
    <section className="flex flex-col gap-2">
      <Eyebrow>{group}</Eyebrow>
      {gauges.map(([unit, rows], i) => (
        <Part key={`g${unit}`} caption={i === 0 ? "now" : undefined}>
          {unit === "reachability" ? (
            <p className="font-mono text-sm">{rows.map((r) => REACH_LABEL[r.value] ?? "—").join(", ")}</p>
          ) : (
            <SnapshotBars rows={rows} unit={unit} />
          )}
        </Part>
      ))}
      {counters.map(([unit, rows], i) => (
        <Part key={`c${unit}`} caption={i === 0 ? "since this anchor started" : undefined}>
          <SnapshotBars rows={rows} unit={unit} />
        </Part>
      ))}
      {observed.length > 0 && (
        <Part caption="observed since this anchor started">
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead>Measure</TableHead>
                <TableHead className="text-right">Count</TableHead>
                <TableHead className="text-right">Min</TableHead>
                <TableHead className="text-right">Mean</TableHead>
                <TableHead className="text-right">Max</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {observed.map((s) => {
                const o = s.observations!
                const unit = unitOfName(s.name)
                return (
                  <TableRow key={labelOf(s)}>
                    <TableCell>{labelOf(s)}</TableCell>
                    <TableCell className="text-right font-mono">{o.count}</TableCell>
                    <TableCell className="text-right font-mono">{formatMetric(unit, o.min)}</TableCell>
                    <TableCell className="text-right font-mono">{o.count ? formatMetric(unit, o.sum / o.count) : "—"}</TableCell>
                    <TableCell className="text-right font-mono">{formatMetric(unit, o.max)}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Part>
      )}
    </section>
  )
}

function Part({ caption, children }: { caption?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      {caption && <span className="text-xs text-foreground/60">{caption}</span>}
      {children}
    </div>
  )
}

export function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs/relaxed text-muted-foreground">{children}</p>
}
