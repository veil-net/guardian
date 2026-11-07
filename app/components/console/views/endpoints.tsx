"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { PlusIcon, TriangleAlertIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EndpointTable } from "@/components/console/discover/endpoints"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { KeyFigure, Loading, MixBar, MixLegend, Note, Page, PageHeader } from "@/components/console/primitives"
import { useCertToolkit, useEndpoints } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiEndpoint } from "@/lib/guardian/api-types"
import type { Tone } from "@/lib/guardian/tone"

/**
 * The TLS endpoints this guardian probes, and whether each holds post-quantum
 * key exchange: what Discover sees from the outside, beside what the
 * observers see in transit. Auditors and up read them; a manager watches,
 * probes and stops watching.
 */
export function EndpointsView() {
  const g = useConsole()
  const sp = useSearchParams()
  const failing = sp.get("filter") === "failing"
  const toolkit = useCertToolkit({ enabled: g.can.audit })
  const endpoints = useEndpoints({ enabled: g.can.audit, poll: g.live })
  const list = Object.values(endpoints.data ?? {}).sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port)
  const unavailable = toolkit.data && !toolkit.data.available ? (toolkit.data.reason ?? "This guardian's conflux makes no certificate.") : null

  const watch = g.can.commission && (
    <Button disabled={!!unavailable} onClick={() => g.openModal({ kind: "watch-endpoint" })}>
      <PlusIcon data-icon="inline-start" />
      Watch an endpoint
    </Button>
  )
  const header = (
    <PageHeader title="TLS endpoints" description="Whether each endpoint this guardian probes holds post-quantum key exchange.">
      {watch &&
        (unavailable ? (
          <Tooltip>
            <TooltipTrigger render={<span tabIndex={0} className="inline-flex" />}>{watch}</TooltipTrigger>
            <TooltipContent>{unavailable}</TooltipContent>
          </Tooltip>
        ) : (
          watch
        ))}
    </PageHeader>
  )

  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="TLS endpoints need guardian-auditor"
        text="Which endpoints this guardian probes, and what each holds, is an auditor's record to read."
      />
    )

  return (
    <Page>
      {header}
      {unavailable && (
        <Note role="alert" className="flex gap-2 text-foreground">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
          {unavailable}. Nothing can be probed until it can.
        </Note>
      )}
      {endpoints.isPending ? (
        <Loading label="Reading the endpoints…" lines={6} />
      ) : endpoints.error ? (
        <Note>{endpoints.error.message}</Note>
      ) : (
        <>
          {list.length > 0 && <EndpointSummary endpoints={list} />}
          <EndpointTable key={failing ? "failing" : "all"} endpoints={list} initial={failing ? "failing" : "all"} />
        </>
      )}
    </Page>
  )
}

/** How many hold, fail, did not answer, or wait for their first probe. */
function EndpointSummary({ endpoints }: { endpoints: ApiEndpoint[] }) {
  const count = (o: ApiEndpoint["outcome"]) => endpoints.filter((e) => e.outcome === o).length
  const probed = endpoints.length - count(null)
  const parts: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: "holds", label: "Holds", value: count("holds"), tone: "ok" },
    { key: "fails", label: "Fails", value: count("fails"), tone: "bad" },
    { key: "unreachable", label: "Unreachable", value: count("unreachable"), tone: "warn" },
    ...(count(null) ? [{ key: "new", label: "Not probed yet", value: count(null), tone: "muted" as const }] : []),
  ]
  return (
    <section aria-label="Endpoints in brief">
      <Card className="flex-row flex-wrap items-center gap-x-8 gap-y-3 px-4">
        <KeyFigure value={count("holds")} tone={probed && count("holds") === probed ? "ok" : "default"} note={`of ${probed} hold post-quantum key exchange`} />
        <div className="flex min-w-60 flex-1 flex-col gap-2">
          <MixBar label={parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")} parts={parts} />
          <MixLegend parts={parts} />
        </div>
      </Card>
    </section>
  )
}
