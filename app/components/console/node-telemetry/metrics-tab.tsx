"use client"

import * as React from "react"
import { ArrowDownIcon } from "lucide-react"

import { History } from "@/components/console/node-telemetry/history"
import { Loading, StatusDot } from "@/components/console/primitives"
import { NowGauges, OtlpGauges } from "@/components/console/node-telemetry/now-gauges"
import { useConsole, type NodeView } from "@/hooks/use-console"
import type { ApiNodeInBand } from "@/lib/guardian/api-types"
import { useNodeInBand } from "@/hooks/use-node-metrics"
import { ago } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

/**
 * A node's metrics: what it says now, as gauges from the admin node's last
 * in-band answer or, when that is missing or too old to count, from the node's
 * own OTLP export; then what it exported over OTLP, as line charts over a range.
 */
export function MetricsTab({ n }: { n: NodeView }) {
  const historyRef = React.useRef<HTMLElement>(null)

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby={`${n.id}-now`} className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id={`${n.id}-now`} className="text-sm font-semibold">
            Now
          </h3>
          <button
            type="button"
            className="flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"
            onClick={() => historyRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            History
            <ArrowDownIcon className="size-3" />
          </button>
        </div>
        <Now n={n} />
      </section>

      <section ref={historyRef} aria-labelledby={`${n.id}-history`} className="flex scroll-mt-4 flex-col gap-3">
        <h3 id={`${n.id}-history`} className="text-sm font-semibold">
          History
        </h3>
        <History n={n} />
      </section>
    </div>
  )
}

/** A node that has not answered, as a designed state: the mark and what it is, why, and what happens next. */
function Silent({ title, line, note }: { title: string; line: string; note?: string }) {
  return (
    <div className="flex flex-col gap-1.5 bg-card px-4 py-3.5 ring-1 ring-foreground/10">
      <span className="flex items-center gap-2 text-sm font-semibold">
        <StatusDot tone="muted" className="size-2" />
        {title}
      </span>
      <span className="text-sm text-foreground/60">{line}</span>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  )
}

/** Where in-band stands for a node whose figures come from elsewhere: one line, beside them. */
function inBandNote({ inBand, answer, failure, askedAt }: ApiNodeInBand): string {
  const last = answer ? ` Last answered ${ago(answer.at)}.` : ""
  switch (inBand.state) {
    case "withheld":
      return `In-band: ${inBand.reason ?? "not granted to this guardian"}.${last}`
    case "failed":
      return `In-band: the realm's admin node is down: ${inBand.reason ?? "it did not start"}.${last}`
    case "off":
      return `In-band: off for this realm.${last}`
    case "starting":
      return `In-band: ${inBand.reason ?? "the admin node is starting"}.${last}`
  }
  if (failure) return `In-band: ${askedAt ? `last request ${ago(askedAt)}: ` : ""}${failure}.${last}`
  return `In-band: not asked yet.${last}`
}

/**
 * The node now, as the API counts it (`mergeTelemetry`): the admin node's
 * answer while it is fresh, the node's own OTLP export otherwise, so the panel
 * says what the fleet's pages say. "No response" is for a node neither has
 * heard from.
 */
function Now({ n }: { n: NodeView }) {
  const g = useConsole()
  const q = useNodeInBand(n.realm, n.id, { enabled: !n.revoked, poll: g.live })
  const t = g.telemetryOf(n)

  if (n.revoked) return <Silent title="Not queried" line="Revoked nodes are not queried." />
  if (q.isPending) return <Loading label={`Querying ${n.name}…`} lines={4} />
  if (q.error) return <ReadError title="Node state could not be loaded" error={q.error} retry={q} className="p-0" />

  const { inBand, answer, failure, askedAt } = q.data
  // An answer to the admin node's latest order is fresh whatever the realm's
  // read, polled on its own timer, said a moment ago. (One kept from before
  // the realm's admin node went down passes too, until its first order after
  // coming back: one round at most.)
  const answered = answer && !failure && inBand.state === "running"
  if (!t.silent && t.source === "otlp" && !answered)
    return (
      <div className="flex flex-col gap-4">
        <p className="text-xs text-foreground/60">
          OTLP · exported {t.last}, as Prometheus holds it. {inBandNote(q.data)}
        </p>
        <OtlpGauges t={t} />
      </div>
    )
  if (!answer) {
    if (inBand.state === "withheld" || inBand.state === "failed")
      return <Silent title="No admin node" line={`No admin node in this realm: ${inBand.reason ?? inBand.state}.`} />
    if (failure)
      return (
        <Silent
          title="No response"
          line={askedAt ? `Last request ${ago(askedAt)}: ${failure}.` : `The admin node's last request: ${failure}.`}
          note={`The admin node queries every node at a short interval. Figures appear here once ${n.name} answers${n.exports && g.store !== "none" ? " or its OTLP export arrives" : ""}.`}
        />
      )
    if (t.silent && t.why === "never reported")
      return <Silent title="No telemetry received yet" line={`The node reports once ${n.genesis ? "conflux seed" : "conflux up"} is running.`} />
    return <Silent title="Not queried yet" line="The realm's admin node queries every node at a short interval." />
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-foreground/60">
        In-band · answered {ago(answer.at)} to this guardian&apos;s admin node.
        {failure && askedAt ? ` Last request ${ago(askedAt)}: ${failure}.` : ""}
        {answer.truncated ? " The response was truncated to fit one frame; some samples are missing." : ""}
      </p>
      <NowGauges answer={answer} />
    </div>
  )
}
