"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { ArrowLeftIcon, PrinterIcon } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ReportDocument, scopeName, shortId } from "@/components/console/discover/report/document"
import { PrintStyles, usePrintLight } from "@/components/console/discover/report/print"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { ALL_REALMS, discoverHref, POLICY_LABEL, scopeFrom, SOURCE_LABEL, WINDOW_WORDS, type DiscoverScope } from "@/components/console/inventory/vocabulary"
import { Loading, Page, PageHeader } from "@/components/console/primitives"
import { useRealmChoice } from "@/components/console/realm-scope"
import { EmptyState, ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useReadinessReport } from "@/hooks/use-inventory"

/**
 * The readiness report, as a document to read and print: one realm's or
 * every realm's, over the window, network and policy the Reports card chose,
 * all in the address. Each visit is a new report the API records, so the page
 * takes its scope once, as it opens, and offers nothing that reads again:
 * changing the scope is the Reports card's. Auditors and up.
 */
export function ReadinessReportView() {
  return (
    <RequireCapability capability="discovery">
      <RequireCredential>
        <ReadinessReport />
      </RequireCredential>
    </RequireCapability>
  )
}

function ReadinessReport() {
  const g = useConsole()
  const sp = useSearchParams()
  const { realm } = useRealmChoice()
  // Taken once: the top bar's scope moving later reads no second report.
  const [scope] = React.useState<DiscoverScope>(() => {
    const s = scopeFrom(
      sp,
      g.realms.map((r) => r.id),
      realm
    )
    // Scoped sub-realm managers cannot call cross-realm `/inventory/report`.
    if (!g.can.discoverGlobal && s.realm === ALL_REALMS && g.realms[0]) {
      return { ...s, realm: g.realms[0].id }
    }
    return s
  })
  // `narrative=none`: the computed report alone, as the Reports card's switch asked, without the AI agent's sections.
  const [narrative] = React.useState(() => (sp.get("narrative") === "none" ? ("none" as const) : ("agent" as const)))
  const canRunReport = g.can.discover && (g.can.discoverGlobal || scope.realm !== ALL_REALMS)
  const report = useReadinessReport(scope.realm, { ...scope, narrative }, {
    enabled: canRunReport,
  })
  usePrintLight()

  const back = discoverHref("/discover/reports", scope)
  const network = scope.source === "all" ? "all traffic" : SOURCE_LABEL[scope.source]
  const header = (
    <PageHeader
      className="print:hidden"
      title="Readiness report"
      description={`${report.data ? scopeName(report.data) : "…"} · ${POLICY_LABEL[scope.policy]} · ${WINDOW_WORDS[scope.window]} · ${network}. Prints best from Chrome or Edge.`}
    >
      {g.can.discover && (() => {
        const printReason = report.isPending
          ? "Wait for the report to finish loading."
          : !report.data
            ? "The report could not be prepared."
            : null
        return (
          <>
            <Link href={back} className={buttonVariants({ variant: "outline" })}>
              <ArrowLeftIcon data-icon="inline-start" />
              Reports
            </Link>
            <Tooltip disabled={!printReason}>
              <TooltipTrigger
                render={
                  <Button
                    onClick={() => window.print()}
                    disabled={!report.data}
                    focusableWhenDisabled
                    className="data-disabled:opacity-50"
                  >
                    <PrinterIcon data-icon="inline-start" />
                    Print or save as PDF
                  </Button>
                }
              />
              {printReason ? <TooltipContent>{printReason}</TooltipContent> : null}
            </Tooltip>
          </>
        )
      })()}
    </PageHeader>
  )
  if (!g.can.discover)
    return (
      <NeedsAuditor header={header} title="Auditor or Manager role required" text="The readiness report is available to the Auditor, Manager and Admin roles." />
    )

  return (
    <Page className="print:block">
      {header}
      {!canRunReport ? (
        <EmptyState title="No realms allocated" className="mx-auto w-full max-w-4xl bg-card ring-1 ring-foreground/10">
          No active sub-realms are currently allocated to your account.
        </EmptyState>
      ) : report.isPending ? (
        <Loading label="Preparing the report…" lines={8} className="mx-auto w-full max-w-4xl bg-card p-8" />
      ) : report.error || !report.data ? (
        <ReadError title="The report could not be prepared" error={report.error} retry={report} className="mx-auto w-full max-w-4xl bg-card" />
      ) : (
        <>
          <PrintStyles shortId={shortId(report.data.id)} />
          <ReportDocument report={report.data} preparer={g.session.name || null} />
        </>
      )}
    </Page>
  )
}
