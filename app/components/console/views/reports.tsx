"use client"

import * as React from "react"
import Link from "next/link"
import { DownloadIcon, FileJsonIcon, FileSpreadsheetIcon, FileTextIcon } from "lucide-react"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Switch } from "@/components/ui/switch"
import {
  NeedsAuditor,
  PolicyChoice,
  SourceChoice,
  useScopeWords,
  WindowChoice,
} from "@/components/console/discover/scope"
import { AgentSetupCard } from "@/components/console/agent/setup-card"
import { NarrativeSections } from "@/components/console/discover/agent-analysis"
import { ExportMatrix, type ExportRow } from "@/components/console/export-matrix"
import { TileCounts } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { InfoTip } from "@/components/console/info-tip"
import { useRealmChoice, useScopedParams } from "@/components/console/realm-scope"
import {
  ALL_REALMS,
  cryptographicPairs,
  discoverHref,
  inventoryHref,
  POLICY_LABEL,
  scopeFrom,
  SOURCE_LABEL,
  WINDOW_WORDS,
  type DiscoverScope,
} from "@/components/console/inventory/vocabulary"
import { linkText, Loading, Meter, Page, PageHeader, PanelHeader, StatusDot } from "@/components/console/primitives"
import { certificatesCsvHref, useAuthorities, useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import {
  allRealmsCbomHref,
  inventoryExportHref,
  useNarrative,
  useRealmInventories,
  type InventoryFilters,
} from "@/hooks/use-inventory"
import type { ApiCertificate } from "@/lib/guardian/api-types"
import { certificatesCsvName, inventoryExportName } from "@/lib/guardian/exports"
import { ago, fdate, getNow, pct, plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

/**
 * Evidence to hand over: the readiness report, opened over the scope its card
 * chooses (the realm, the policy, the window and the network, all in the
 * address), the CBOM and the inventory as one matrix by realm over the same
 * choices, and every certificate. Every download is a link the browser saves.
 * Auditors and up.
 */
export function ReportsView() {
  return (
    <RequireCapability capability="discovery">
      <RequireCredential>
        <Reports />
      </RequireCredential>
    </RequireCapability>
  )
}


function Reports() {
  const g = useConsole()
  const ids = g.realms.map((r) => r.id)
  // The realm is the scope's; the rest are this page's own.
  const [scope, set] = useScopedParams((sp, realm) => ({ ...scopeFrom(sp, ids, realm), realm }), (p) => discoverHref("/discover/reports", p))
  const filters: InventoryFilters = { window: scope.window, source: scope.source, policy: scope.policy }
  const certificates = useCertificates({ enabled: g.can.manage, poll: false })

  const header = <PageHeader title="Reports" description="The readiness report, and the inventory as files to keep." />
  if (!g.can.discover)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor or Manager role required"
        text="Reports are available to the Auditor, Manager and Admin roles."
      />
    )

  return (
    <Page>
      {header}
      <ReadinessCard scope={scope} set={set} />
      <InventoryExports scope={scope} filters={filters} />
      {g.can.manage && (
        <CertificatesExport certs={certificates.data} pending={certificates.isPending} error={certificates.error} />
      )}
    </Page>
  )
}

/**
 * The readiness report's scope, chosen here and nowhere else: the realm (the
 * console's scope, as the top bar chooses it), the policy, the window and the
 * network, each in the address, over which the exports below read too. Open
 * report goes to the document, which reads it once; the API records each.
 * Beside the choices, the AI agent's newest sections for the report's realm,
 * or, for an admin, the way to have one written. Where the inventory has
 * changed since the agent wrote, the report without them is a switch away.
 */
function ReadinessCard({
  scope,
  set,
}: {
  scope: DiscoverScope
  set: (change: Partial<Pick<DiscoverScope, "policy" | "window" | "source">>) => void
}) {
  const g = useConsole()
  const words = useScopeWords()
  const { realm, choose } = useRealmChoice()
  const id = React.useId()
  const choice = "flex min-w-0 flex-col gap-1.5"
  const label = "text-xs font-medium text-muted-foreground"
  // A manager reads one realm's report at a time: the first, where the scope is every realm.
  const of = !g.can.discoverGlobal && scope.realm === ALL_REALMS && g.realms[0] ? g.realms[0].id : scope.realm
  const reportScope = of === scope.realm ? scope : { ...scope, realm: of }
  const narrative = useNarrative(of, { enabled: g.can.discoverGlobal || g.realms.length > 0 })
  // An analysis written before the inventory changed: the computed report alone is one switch away.
  const stale = !!narrative.data && narrative.data.changedSince > 0
  const [withAnalysis, setWithAnalysis] = React.useState(true)
  const computedOnly = stale && !withAnalysis
  const open = discoverHref("/discover/reports/readiness", reportScope)
  const reportHref = computedOnly ? `${open}${open.includes("?") ? "&" : "?"}narrative=none` : open
  return (
    <section aria-labelledby={`${id}-title`}>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={
            <span className="flex items-center gap-1.5">
              <span id={`${id}-title`}>Readiness report</span>
              <InfoTip label="About the readiness report">
                A document for assessors: the posture, scope and method, numbered findings with their evidence, a roadmap against the
                profile&apos;s deadlines, and the controls it evidences. Print it or save it as a PDF.
              </InfoTip>
            </span>
          }
          meta="Executive summary · findings · roadmap"
        />
        <div className="grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-4">
          {g.realms.length > 1 && (
            <div className={choice}>
              <label htmlFor={`${id}-realm`} className={label}>
                Realm
              </label>
              <NativeSelect id={`${id}-realm`} aria-label="Realm of the report" value={g.can.discoverGlobal ? realm : realm === ALL_REALMS ? (g.realms[0]?.id ?? "") : realm} onChange={(e) => choose(e.target.value)} className="w-full">
                {g.can.discoverGlobal && <NativeSelectOption value={ALL_REALMS}>All realms</NativeSelectOption>}
                {g.realms.map((r) => (
                  <NativeSelectOption key={r.id} value={r.id}>
                    {`${g.realmLabel(r)} · ${r.cidr}`}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
          <div className={choice}>
            <span className={label}>Policy</span>
            <PolicyChoice value={scope.policy} onChange={(policy) => set({ policy })} wide />
          </div>
          <div className={choice}>
            <span className={label}>Window</span>
            <WindowChoice value={scope.window} onChange={(window) => set({ window })} wide />
          </div>
          <div className={choice}>
            <span className={label}>Network</span>
            <SourceChoice value={scope.source} onChange={(source) => set({ source })} wide />
          </div>
        </div>
        {narrative.data ? (
          <section aria-label="The AI agent's analysis" className="flex flex-col gap-3 border-t px-4 py-3">
            {stale && (
              <div className="flex items-center gap-2">
                <Switch id={`${id}-analysis`} checked={withAnalysis} onCheckedChange={setWithAnalysis} />
                <label htmlFor={`${id}-analysis`} className="text-sm">
                  Include the AI agent&apos;s analysis
                </label>
              </div>
            )}
            {computedOnly ? (
              <p className="text-sm text-muted-foreground">The report opens with the computed figures alone.</p>
            ) : (
              <NarrativeSections narrative={narrative.data} />
            )}
          </section>
        ) : (
          g.isAdmin &&
          narrative.data === null && (
            <AgentSetupCard
              title="Add a written analysis"
              text="An AI agent can write the summary, what changed, top risks and recommendations beside these figures."
              inset
            />
          )
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted px-4 py-3">
          <span className="text-sm text-foreground/60">
            {words(reportScope)} · to {fdate(new Date(getNow()).toISOString())}
            {scope.source === "all" ? " · all traffic" : ""}
          </span>
          <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
            <span className="text-xs text-foreground/60">Opening one is recorded under your name.</span>
            {g.can.discoverGlobal || g.realms.length > 0 ? (
              <Link href={reportHref} className={cn(buttonVariants(), "max-sm:w-full")}>
                <FileTextIcon data-icon="inline-start" />
                Open report
              </Link>
            ) : (
              <span className="text-xs text-muted-foreground">No realms allocated</span>
            )}
          </div>
        </div>
      </Card>
    </section>
  )
}

/** The CBOM and the inventory CSV as one matrix: every realm's, then each realm's, over the choices at the top. */
function InventoryExports({ scope, filters }: { scope: DiscoverScope; filters: InventoryFilters }) {
  const g = useConsole()
  const ids = g.realms.map((r) => r.id)
  const each = useRealmInventories(ids, filters, { enabled: true })
  const all = scope.realm === ALL_REALMS
  const share = (safe: number, cryptographic: number) =>
    cryptographic ? (
      <span className="flex items-center gap-2">
        <span className="min-w-12 flex-1">
          <Meter value={pct(safe, cryptographic)} tone="ok" label={`${pct(safe, cryptographic)}% quantum-safe`} />
        </span>
        <span className="w-10 shrink-0 text-right font-mono text-xs">{pct(safe, cryptographic)}%</span>
      </span>
    ) : (
      <span className="text-xs text-muted-foreground">—</span>
    )

  // Every realm summed, from the same reads as each realm's own row.
  const sum = { pairs: 0, safe: 0, none: 0, machines: 0, reporting: 0, recorded: 0 }
  each.reports.forEach((r) => {
    if (!r) return
    sum.pairs += r.summary.pairs
    sum.safe += r.summary.safe
    sum.none += r.summary.none
    sum.machines += r.coverage.machines
    sum.reporting += r.coverage.reporting
    if (r.summary.pairs) sum.recorded += 1
  })

  const rows: ExportRow[] = [
    ...(g.can.discoverGlobal
      ? [
          {
            key: ALL_REALMS,
            name: "All realms",
            meta: `${plural(sum.recorded, "realm")} with records · ${sum.reporting} of ${plural(sum.machines, "node")} reporting`,
            current: all,
            figures: { pairs: <span className="font-mono">{sum.pairs}</span>, safe: share(sum.safe, cryptographicPairs(sum)) },
            files: sum.pairs
              ? {
                  cbom: { href: allRealmsCbomHref(filters), label: "CBOM", name: "Download all realms CBOM", file: `${inventoryExportName("all realms")}-cbom.json` },
                  csv: "Per realm, below",
                }
              : {},
          },
        ]
      : []),
    ...g.realms.map((r, i): ExportRow => {
      const rep = each.reports[i]
      const name = g.realmLabel(r)
      const pairs = rep?.summary.pairs ?? 0
      return {
        key: r.id,
        name,
        meta: (
          <>
            <span className="font-mono">{r.cidr}</span> · {rep?.coverage.lastRecordAt ? `Last record ${ago(rep.coverage.lastRecordAt)}` : "No records yet"}
          </>
        ),
        current: scope.realm === r.id,
        figures: { pairs: <span className="font-mono">{pairs}</span>, safe: rep ? share(rep.summary.safe, cryptographicPairs(rep.summary)) : null },
        files: pairs
          ? {
              cbom: { href: inventoryExportHref(r.id, "cbom", filters), label: "CBOM", name: `Download ${name} CBOM`, file: `${inventoryExportName(r.name)}-cbom.json` },
              csv: { href: inventoryExportHref(r.id, "csv", filters), label: "CSV", name: `Download ${name} inventory CSV`, file: `${inventoryExportName(r.name)}-inventory.csv` },
            }
          : {},
      }
    }),
  ]
  const silent = sum.machines - sum.reporting
  if (rows.length === 0) return null
  return (
    <ExportMatrix
      className="print:hidden"
      title="Inventory exports"
      meta={`${WINDOW_WORDS[scope.window]} to ${fdate(new Date(getNow()).toISOString())} · ${POLICY_LABEL[scope.policy]} · ${scope.source === "all" ? "all traffic" : SOURCE_LABEL[scope.source]}`}
      formats={[
        {
          key: "cbom",
          icon: <FileJsonIcon />,
          title: "CBOM",
          format: "CycloneDX 1.6 · JSON · every realm or one",
          text: "Each service pair as a cryptographic asset: protocol, algorithm, risk, remediation and the nodes that observed it.",
        },
        {
          key: "csv",
          icon: <FileSpreadsheetIcon />,
          title: "Inventory",
          format: "CSV · M-23-02 columns · one realm per file",
          text: "One row per service pair: nodes, service, protocol, key exchange, risk, reason, remediation, first and last seen.",
        },
      ]}
      figures={[
        { key: "pairs", label: "Service pairs", className: "w-24 text-right" },
        { key: "safe", label: "Quantum-safe", className: "w-40" },
      ]}
      downloads={[
        { key: "cbom", label: "CBOM" },
        { key: "csv", label: "Inventory CSV" },
      ]}
      rows={rows}
      pending={each.pending}
      error={each.error}
      note={
        <>
          <span className="flex min-w-0 flex-1 basis-80 items-start gap-2">
            <StatusDot tone={silent ? "default" : "ok"} className="mt-1 size-2" />
            <span className="text-foreground/60">
              Built from flow records of{" "}
              <b className="font-semibold text-foreground tabular-nums">
                {sum.reporting} of {sum.machines}
              </b>{" "}
              nodes.{silent ? ` Traffic of the ${plural(silent, "node")} without records is not included.` : ""}
            </span>
          </span>
          <Link href={inventoryHref({ realm: scope.realm, window: scope.window, tab: "observers" })} className={cn(linkText, "ml-auto text-xs font-medium")}>
            Observers
          </Link>
        </>
      }
    />
  )
}

/** Every certificate this guardian issued, as one CSV: what it holds and what of the scope applies to it. */
function CertificatesExport({
  certs,
  pending,
  error,
  className,
}: {
  certs: Record<string, ApiCertificate> | undefined
  pending: boolean
  error: Error | null
  className?: string
}) {
  const authorities = useAuthorities({ enabled: true, poll: false })
  const list = Object.values(certs ?? {})
  const n = (s: ApiCertificate["status"]) => list.filter((c) => c.status === s).length
  const authorityCount = Object.keys(authorities.data ?? {}).length
  return (
    <section aria-labelledby="certificates-export" className={cn("print:hidden", className)}>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={<span id="certificates-export">Certificates</span>}
          meta="CSV · all authorities"
          action={
            <a href={certificatesCsvHref} download title={certificatesCsvName()} aria-label="Download the certificates CSV" className={buttonVariants({ variant: "outline", size: "sm" })}>
              <DownloadIcon data-icon="inline-start" />
              CSV
            </a>
          }
        />
        {pending ? (
          <Loading label="Loading certificates…" lines={4} className="p-4" />
        ) : error ? (
          <ReadError title="Certificates could not be loaded" error={error} />
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-3xl font-semibold tracking-tight tabular-nums">{list.length}</span>
              <span className="text-sm text-muted-foreground">
                {list.length === 1 ? "certificate" : "certificates"} from {plural(authorityCount, "authority", "authorities")}
              </span>
            </div>
            <TileCounts
              counts={[
                { key: "valid", tone: "ok", n: n("valid"), word: "valid" },
                { key: "expiring", tone: "default", n: n("expiring"), word: "within 30 days" },
                { key: "expired", tone: "bad", n: n("expired"), word: "expired" },
                { key: "revoked", tone: "muted", n: n("revoked"), word: "revoked" },
              ]}
            />
            <p className="text-xs text-foreground/60">
              Serial, names, where each is used, key and its class, authentication, issuer, validity and status.
            </p>
            <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 border-t pt-3 text-xs">
              <dt className="text-muted-foreground">Covers</dt>
              <dd>Every certificate, all authorities</dd>
              <dt className="text-muted-foreground">Window</dt>
              <dd>Not applied: every certificate issued</dd>
              <dt className="text-muted-foreground">Realm scope</dt>
              <dd>Not applied</dd>
              <dt className="text-muted-foreground">File</dt>
              <dd className="font-mono">{certificatesCsvName()}</dd>
            </dl>
          </div>
        )}
      </Card>
    </section>
  )
}
