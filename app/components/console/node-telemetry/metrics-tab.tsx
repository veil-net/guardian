"use client"

import * as React from "react"
import { ArrowDownIcon } from "lucide-react"

import { History } from "@/components/console/node-telemetry/history"
import { Note } from "@/components/console/node-telemetry/note"
import { Loading } from "@/components/console/primitives"
import { NowGauges } from "@/components/console/node-telemetry/now-gauges"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useNodeInBand } from "@/hooks/use-node-metrics"
import { ago } from "@/lib/guardian/format"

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

/** The admin node's last answer, or why there is none. */
function Now({ n }: { n: NodeView }) {
  const g = useConsole()
  const q = useNodeInBand(n.realm, n.id, { enabled: !n.revoked, poll: g.live })
  const t = g.telemetryOf(n)

  if (n.revoked) return <Note>Revoked nodes are not queried.</Note>
  if (q.isPending) return <Loading label={`Querying ${n.name}…`} lines={4} />
  if (q.error) return <Note>{q.error.message}</Note>

  const { inBand, answer, failure, askedAt } = q.data
  if (!answer) {
    return (
      <Note>
        {inBand.state === "withheld" || inBand.state === "failed"
          ? `No admin node in this realm: ${inBand.reason ?? inBand.state}.`
          : failure
            ? `No response yet. The admin node's last request: ${failure}.`
            : t.silent && t.why === "never reported"
              ? "No telemetry received yet. The node reports once conflux up is running."
              : "Not queried yet. The realm's admin node queries every node at a short interval."}
      </Note>
    )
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
