"use client"

import * as React from "react"
import { PlusIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { certificatesHref } from "@/components/console/certificates/certificates-tab"
import {
  authClass,
  ENDPOINT_FILTERS,
  endpointParts,
  EndpointTable,
  servedTerm,
  type EndpointFilter,
  type ServedTerm,
} from "@/components/console/discover/endpoints"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { PendingButton } from "@/components/console/pending-button"
import { Blocked, Loading, Note, Page, PageHeader, ReasonTooltip } from "@/components/console/primitives"
import { RequireCapability } from "@/components/console/section-disabled"
import { usePeople } from "@/components/console/protect/owner"
import { safeClass } from "@/components/console/class-mark"
import { useCertificates, useCertToolkit, useEndpoints, useProbeAll } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
import type { ApiCertificate, ApiEndpoint } from "@/lib/guardian/api-types"
import { daysLeft } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"
import { Card } from "@/components/ui/card"

/**
 * The TLS endpoints this guardian probes, and whether each negotiates
 * post-quantum key exchange: what Discover sees from the outside, beside what
 * the observers see in transit. Its tiles say the requirement, how the
 * endpoints authenticate and when the certificates they serve run out.
 * Auditors and up read them; a manager watches, probes and stops watching.
 */
const parseEndpointParams = (sp: URLSearchParams) => {
  const asked = sp.get("filter") as EndpointFilter
  return { filter: (ENDPOINT_FILTERS.includes(asked) ? asked : "all") as EndpointFilter }
}

const endpointsHref = ({ filter }: { filter: EndpointFilter }) =>
  filter === "all" ? "/discover/endpoints" : `/discover/endpoints?filter=${encodeURIComponent(filter)}`

export function EndpointsView() {
  return (
    <RequireCapability capability="discovery">
      <EndpointsInner />
    </RequireCapability>
  )
}

function EndpointsInner() {
  const g = useConsole()
  // A link may open it narrowed: the certificates' "Endpoints failing post-quantum" does.
  const [{ filter }, setParams] = useAddressParams(parseEndpointParams, endpointsHref)
  const setFilter = (next: EndpointFilter) => setParams({ filter: next })
  const toolkit = useCertToolkit({ enabled: g.can.manage })
  const endpoints = useEndpoints({ enabled: g.can.manage, poll: g.live })
  const certificates = useCertificates({ enabled: g.can.manage, poll: false })
  const people = usePeople()
  const probeAll = useProbeAll()
  const mounted = useMountedRef()
  const probeAllInFlightRef = React.useRef(false)
  const list = Object.values(endpoints.data ?? {})
  const unavailable =
    toolkit.data && !toolkit.data.available ? (toolkit.data.reason ?? "This guardian's conflux cannot issue certificates").replace(/\.$/, "") : null

  async function runProbeAll() {
    if (probeAll.isPending || probeAllInFlightRef.current || list.length === 0 || !!unavailable) return
    probeAllInFlightRef.current = true
    try {
      const done = await probeAll.mutateAsync(undefined)
      if (mounted.current) g.flash(`Probed ${done.length} endpoint${done.length === 1 ? "" : "s"}.`)
    } catch (e) {
      if (mounted.current) g.flash(e instanceof Error ? e.message : String(e))
    } finally {
      probeAllInFlightRef.current = false
    }
  }

  const watch = g.can.pkiManage && (
    <Button disabled={!!unavailable} onClick={() => g.openModal({ kind: "watch-endpoint" })}>
      <PlusIcon data-icon="inline-start" />
      Watch endpoint
    </Button>
  )
  const header = (
    <PageHeader title="TLS endpoints" description="Post-quantum key exchange status of each endpoint this guardian probes.">
      {g.can.pkiManage && (
        <ReasonTooltip reason={unavailable ?? (list.length === 0 ? "No endpoints are watched yet." : null)}>
          <PendingButton
            variant="outline"
            pending={probeAll.isPending}
            pendingLabel="Probing…"
            disabled={list.length === 0 || !!unavailable}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => void runProbeAll()}
          >
            <RefreshCwIcon data-icon="inline-start" />
            Probe all
          </PendingButton>
        </ReasonTooltip>
      )}
      {watch && <Blocked reason={unavailable}>{watch}</Blocked>}
    </PageHeader>
  )

  if (!g.can.manage)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor or Manager role required"
        text="TLS endpoints are available to the Auditor, Manager and Admin roles."
      />
    )

  return (
    <Page>
      {header}
      {unavailable && (
        <Note role="alert" className="flex gap-2 text-foreground">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          {unavailable}. Endpoints cannot be probed until this is resolved.
        </Note>
      )}
      {endpoints.isPending ? (
        <Loading label="Loading endpoints…" shape="rows" lines={6} className="bg-card ring-1 ring-foreground/10" />
      ) : endpoints.error ? (
        <Card className="gap-0 py-0">
          <ReadError title="TLS endpoints could not be loaded" error={endpoints.error} retry={endpoints} />
        </Card>
      ) : (
        <>
          {list.length > 0 && (
            <EndpointTiles endpoints={list} certificates={certificates.data} filter={filter} onFilter={setFilter} pending={certificates.isPending} />
          )}
          <EndpointTable
            endpoints={list}
            certificates={certificates.data}
            people={people}
            filter={filter}
            onFilter={setFilter}
            unavailable={unavailable}
          />
        </>
      )}
    </Page>
  )
}

/**
 * Three figure tiles: the requirement (post-quantum key exchange), how the
 * endpoints authenticate, and when the certificates served on them run out,
 * one per endpoint: one issued here by its record, any other by the probe's
 * dates for it (`servedTerm`). The first narrows the table to the failing ones.
 */
function EndpointTiles({
  endpoints,
  certificates,
  filter,
  onFilter,
  pending,
}: {
  endpoints: ApiEndpoint[]
  certificates: Record<string, ApiCertificate> | undefined
  filter: EndpointFilter
  onFilter: (f: EndpointFilter) => void
  pending: boolean
}) {
  const parts = endpointParts(endpoints)
  const probed = endpoints.filter((e) => e.outcome !== null)
  const passing = parts[0].n
  const authed = probed.filter((e) => e.report?.signature)
  const pqcAuth = authed.filter((e) => safeClass(authClass(e))).length
  // One term per endpoint, so an endpoint serving a certificate from here counts once, by its record.
  const terms = probed.map((e) => servedTerm(e, certificates))
  const dated = terms.filter((t): t is ServedTerm => !!t && !t.revoked)
  const soon = dated.filter((t) => daysLeft(t.notAfter) <= 30).length
  // Reached, but serving a certificate nothing dates: one from elsewhere, probed by a conflux before 1.1.0.
  const undated = probed.filter((e, i) => !terms[i] && e.outcome !== "unreachable").length
  const failing = filter === "failing"
  const tiles: Tile[] = [
    {
      key: "requirement",
      area: "Requirement",
      label: "Key exchange",
      figure: passing,
      context: `of ${probed.length} negotiate post-quantum key exchange`,
      bar: { label: parts.map((p) => `${p.n} ${p.word.toLowerCase()}`).join(", "), parts: parts.map((p) => ({ key: p.key, value: p.n, tone: p.tone })) },
      counts: parts.map((p) => ({ key: p.key, tone: p.tone, n: p.n, word: p.word.toLowerCase() })),
      action: { label: failing ? "Show all" : "Show failing", pressed: failing, onClick: () => onFilter(failing ? "all" : "failing") },
    },
    {
      key: "authentication",
      area: "Certificates",
      label: "Authentication",
      figure: pqcAuth,
      context: `of ${authed.length} authenticate with ML-DSA`,
      bar: {
        label: `${pqcAuth} ML-DSA, ${authed.length - pqcAuth} classical`,
        parts: [
          { key: "pqc", value: pqcAuth, tone: "ok" },
          { key: "classical", value: authed.length - pqcAuth, tone: "warn" },
        ],
      },
      counts: [
        { key: "pqc", tone: "ok", n: pqcAuth, word: "ML-DSA" },
        { key: "classical", tone: "warn", n: authed.length - pqcAuth, word: "classical" },
      ],
      action: { href: certificatesHref({}), label: "Certificates" },
    },
    {
      key: "expiry",
      area: "Certificates",
      label: "Expiry",
      state: pending ? "loading" : "ready",
      figure: soon,
      context: `of ${dated.length} ${dated.length === 1 ? "certificate served expires" : "certificates served expire"} within 30 days`,
      bar: {
        label: `${soon} within 30 days, ${dated.length - soon} later`,
        parts: [
          { key: "soon", value: soon, tone: "default" },
          { key: "later", value: dated.length - soon, tone: "ok" },
        ],
      },
      counts: [
        { key: "soon", tone: "default", n: soon, word: "within 30 days" },
        { key: "later", tone: "ok", n: dated.length - soon, word: "longer" },
        ...(undated ? [{ key: "undated", tone: "muted" as const, n: undated, word: "undated" }] : []),
      ],
      action: { href: certificatesHref({ status: "expiring" }), label: "Certificates", name: "expiring" },
    },
  ]
  return <TileStrip label="Endpoint summary" tiles={tiles} />
}
