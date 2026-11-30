"use client"

import * as React from "react"
import { ArrowDownIcon } from "lucide-react"

import { History } from "@/components/console/node-telemetry/history"
import { Loading, StatusDot } from "@/components/console/primitives"
import { NowGauges } from "@/components/console/node-telemetry/now-gauges"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useNodeInBand } from "@/hooks/use-node-metrics"
import { ago } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

/**
 * A node's metrics: what it says now, as gauges from the admin node's last
 * in-band answer, then what it exported over OTLP, as line charts over a range.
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

/** The admin node's last answer, or why there is none. */
function Now({ n }: { n: NodeView }) {
  const g = useConsole()
  const q = useNodeInBand(n.realm, n.id, { enabled: !n.revoked, poll: g.live })
  const t = g.telemetryOf(n)

  if (n.revoked) return <Silent title="Not queried" line="Revoked nodes are not queried." />
  if (q.isPending) return <Loading label={`Querying ${n.name}…`} lines={4} />
  if (q.error) return <ReadError title="Node state could not be loaded" error={q.error} retry={q} className="p-0" />

  const { inBand, answer, failure, askedAt } = q.data
  if (!answer) {
    if (inBand.state === "withheld" || inBand.state === "failed")
      return <Silent title="No admin node" line={`No admin node in this realm: ${inBand.reason ?? inBand.state}.`} />
    // A phone that says nothing is away, which is what a phone does: no failed request to report, no command to run.
    if (n.isPhone && t.silent)
      return (
        <Silent
          title="Away"
          line="The phone is asleep, switched off or out of reach."
          note="Figures appear here once KyberSpace is next opened and the phone answers."
        />
      )
    if (failure)
      return (
        <Silent
          title="No response"
          line={askedAt ? `Last request ${ago(askedAt)}: ${failure}.` : `The admin node's last request: ${failure}.`}
          note={`The admin node queries every node at a short interval. Figures appear here once ${n.name} answers.`}
        />
      )
    if (t.silent && t.why === "never reported")
      return <Silent title="No telemetry received yet" line="The node reports once conflux up is running." />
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
