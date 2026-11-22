"use client"

import * as React from "react"
import Link from "next/link"
import { DownloadIcon, FileJsonIcon, FileSpreadsheetIcon, PrinterIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { isPqcKey } from "@/components/console/certificates/vocabulary"
import {
  NeedsAuditor,
  PolicyChoice,
  ScopeControls,
  ScopeSheet,
  useRealmName,
  useScopeRealms,
  WindowChoice,
} from "@/components/console/discover/scope"
import { ExportMatrix, type ExportRow } from "@/components/console/export-matrix"
import { TileCounts } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { useScopedParams } from "@/components/console/realm-scope"
import {
  ALL_REALMS,
  cryptographicPairs,
  discoverHref,
  inventoryHref,
  POLICY_LABEL,
  RiskBadge,
  scopeFrom,
  serviceName,
  SOURCE_LABEL,
  WINDOW_WORDS,
  type DiscoverScope,
} from "@/components/console/inventory/vocabulary"
import {
  Eyebrow,
  FigureList,
  linkText,
  Loading,
  Meter,
  Page,
  PageHeader,
  PanelHeader,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { certificatesCsvHref, useAuthorities, useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import {
  allRealmsCbomHref,
  inventoryExportHref,
  useRealmInventories,
  useScopedInventory,
  type InventoryFilters,
  type ScopedInventory,
} from "@/hooks/use-inventory"
import type { ApiCertificate, InventorySource } from "@/lib/guardian/api-types"
import { ago, fdate, getNow, plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

/**
 * Evidence to hand over: the CBOM and the inventory as one matrix by realm,
 * every certificate, and a one-page readiness summary the browser prints.
 * Every download is a link the browser saves, over the choices at the top.
 * Auditors and up.
 */
export function ReportsView() {
  return (
    <RequireCredential>
      <Reports />
    </RequireCredential>
  )
}

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)

/** `pqc-office-2026-09-23`: the name the API gives a realm's export, for the tooltip on its link. */
const exportName = (realm: string) =>
  `pqc-${realm.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "realm"}-${new Date(getNow()).toISOString().slice(0, 10)}`

function Reports() {
  const g = useConsole()
  const ids = g.realms.map((r) => r.id)
  // The realm is the scope's; the rest are this page's own.
  const [scope, set] = useScopedParams((sp, realm) => ({ ...scopeFrom(sp, ids, realm), realm }), (p) => discoverHref("/discover/reports", p))
  const filters: InventoryFilters = { window: scope.window, source: scope.source, policy: scope.policy }
  const inv = useScopedInventory(useScopeRealms(scope.realm), filters, { enabled: g.can.audit })
  const certificates = useCertificates({ enabled: g.can.audit, poll: false })
  const network = React.useId()

  const header = (
    <PageHeader
      className="print:hidden"
      title="Reports"
      scope={g.can.audit && <ScopeSheet scope={scope} set={set} onSource={(source) => set({ source })} />}
      description="Export the CBOM, the inventory and a readiness summary as evidence."
    >
      {g.can.audit && (
        // These apply to every download below; on a phone, the scope sheet holds them.
        <ScopeControls className="max-md:hidden">
          <PolicyChoice value={scope.policy} onChange={(policy) => set({ policy })} />
          <WindowChoice value={scope.window} onChange={(window) => set({ window })} />
          <span className="flex items-center gap-2">
            <label htmlFor={network} className="text-xs font-medium text-muted-foreground">
              Network
            </label>
            <NativeSelect id={network} value={scope.source} onChange={(e) => set({ source: e.target.value as InventorySource })} className="w-36">
              <NativeSelectOption value="all">All</NativeSelectOption>
              <NativeSelectOption value="interfaces">Host network</NativeSelectOption>
              <NativeSelectOption value="overlay">Overlay</NativeSelectOption>
            </NativeSelect>
          </span>
        </ScopeControls>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Reports are available to the Auditor, Manager and Admin roles."
      />
    )

  return (
    <Page>
      {header}
      <InventoryExports scope={scope} filters={filters} />
      <div className="flex flex-wrap items-start gap-4">
        <section aria-labelledby="readiness-summary" className="min-w-0 grow-999 basis-150">
          <Card className="gap-0 py-0 print:bg-transparent print:ring-0">
            <PanelHeader
              className="print:hidden"
              title={<span id="readiness-summary">Readiness summary</span>}
              meta="One page for briefings · print or save as PDF"
              action={
                <Button variant="outline" size="sm" onClick={() => window.print()}>
                  <PrinterIcon data-icon="inline-start" />
                  Print summary
                </Button>
              }
            />
            <div className="bg-muted p-6 max-sm:p-3 print:bg-transparent print:p-0">
              {inv.pending ? (
                <Loading label="Loading inventory…" lines={6} className="bg-card p-6" />
              ) : inv.error || !inv.data ? (
                <ReadError title="The inventory could not be loaded" error={inv.error} className="bg-card" />
              ) : (
                <Summary inv={inv.data} scope={scope} certs={Object.values(certificates.data ?? {})} />
              )}
            </div>
          </Card>
        </section>
        <CertificatesExport certs={certificates.data} pending={certificates.isPending} error={certificates.error} className="min-w-0 grow basis-80" />
      </div>
    </Page>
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
    {
      key: ALL_REALMS,
      name: "All realms",
      meta: `${plural(sum.recorded, "realm")} with records · ${sum.reporting} of ${plural(sum.machines, "node")} reporting`,
      current: all,
      figures: { pairs: <span className="font-mono">{sum.pairs}</span>, safe: share(sum.safe, cryptographicPairs(sum)) },
      files: sum.pairs
        ? {
            cbom: { href: allRealmsCbomHref(filters), label: "CBOM", name: "Download all realms CBOM", file: `${exportName("all realms")}-cbom.json` },
            csv: "Per realm, below",
          }
        : {},
    },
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
              cbom: { href: inventoryExportHref(r.id, "cbom", filters), label: "CBOM", name: `Download ${name} CBOM`, file: `${exportName(r.name)}-cbom.json` },
              csv: { href: inventoryExportHref(r.id, "csv", filters), label: "CSV", name: `Download ${name} inventory CSV`, file: `${exportName(r.name)}-inventory.csv` },
            }
          : {},
      }
    }),
  ]
  const silent = sum.machines - sum.reporting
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
            <a href={certificatesCsvHref} download title="certificates.csv" aria-label="Download the certificates CSV" className={buttonVariants({ variant: "outline", size: "sm" })}>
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
              <dd className="font-mono">certificates.csv</dd>
            </dl>
          </div>
        )}
      </Card>
    </section>
  )
}

const TOP = 4

/** One page for a briefing: the readiness figures, remediation, the worst pairs, and what changed. */
function Summary({ inv, scope, certs }: { inv: ScopedInventory; scope: DiscoverScope; certs: ApiCertificate[] }) {
  const g = useConsole()
  const name = useRealmName()
  const s = inv.summary
  // Every pair's, from the summary: the listed pairs stop at 1,000 a realm.
  const ready = s.serverReady
  const unclear = s.blockedUnclear
  const top = inv.services.filter((x) => x.risk === "critical" || x.risk === "high").slice(0, TOP)
  const live = certs.filter((c) => c.status === "valid" || c.status === "expiring")
  const pqc = live.filter((c) => isPqcKey(c.keyAlgorithm)).length
  const { becameSafe, regressed, noLongerObserved } = inv.changes
  const today = fdate(new Date(getNow()).toISOString())

  return (
    <article
      aria-label="Readiness summary"
      className="mx-auto flex max-w-3xl flex-col gap-5 bg-card p-8 ring-1 ring-foreground/10 max-sm:p-4 print:max-w-none print:p-0 print:ring-0"
    >
      <header className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <Eyebrow>{g.deployment.name}</Eyebrow>
          <h3 className="text-xl font-semibold">Quantum readiness: {name(scope.realm)}</h3>
          <p className="text-xs text-muted-foreground">
            {POLICY_LABEL[scope.policy]} policy · {WINDOW_WORDS[scope.window]} to {today}
            {g.session.name ? ` · Prepared by ${g.session.name}` : ""}
          </p>
        </div>
        <div className="text-right">
          {/* Out of the pairs that use cryptography, as every share on Discover is. */}
          <div className="font-mono text-3xl font-semibold">{pct(s.safe, cryptographicPairs(s))}%</div>
          <div className="text-xs text-muted-foreground">quantum-safe</div>
        </div>
      </header>

      <FigureList
        className="grid-cols-2 gap-4 border-t pt-4 sm:grid-cols-4"
        figures={[
          { label: "Service pairs", value: s.pairs },
          { label: "Critical", value: s.critical, tone: "bad" },
          { label: "High", value: s.high, tone: "warn" },
          { label: "Nodes reporting", value: inv.coverage.reporting, note: `of ${inv.coverage.machines}` },
        ]}
      />

      <section className="flex flex-col gap-1">
        <h4 className="text-sm font-semibold">Remediation</h4>
        <p className="text-sm">
          {s.critical + s.high === 0
            ? "No pairs at critical or high risk."
            : `Server: ${plural(s.blockedByServer, "pair")}. Client: ${plural(s.blockedByClient, "pair")}${ready ? `, ${ready} with the server already quantum-safe` : ""}.${unclear ? ` Undetermined: ${plural(unclear, "pair")}.` : ""}`}
        </p>
      </section>

      {top.length > 0 && (
        <section className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">Top exposures</h4>
          {/* Wrapped, never scrolled: a page that prints has nothing to scroll. */}
          <Table className="text-xs [&_td]:whitespace-normal [&_th]:whitespace-normal">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={tableHead}>Service</TableHead>
                <TableHead className={tableHead}>Application</TableHead>
                <TableHead className={tableHead}>Risk</TableHead>
                <TableHead className={tableHead}>Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {top.map((x) => (
                <TableRow key={x.key} className="hover:bg-transparent">
                  <TableCell className={cn(tableCell, "font-mono wrap-anywhere")}>{serviceName(x)}</TableCell>
                  <TableCell className={cn(tableCell, "font-mono wrap-anywhere")}>{x.application ?? "—"}</TableCell>
                  <TableCell className={tableCell}>
                    <RiskBadge risk={x.risk} short />
                  </TableCell>
                  <TableCell className={tableCell}>{x.riskReason}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="flex flex-col gap-1">
          <h4 className="text-sm font-semibold">Changes in the window</h4>
          <p className="text-xs">
            {plural(becameSafe.length, "pair")} became quantum-safe, {regressed.length} regressed and {noLongerObserved.length}{" "}
            {noLongerObserved.length === 1 ? "is" : "are"} no longer observed. Pairs no longer observed are not counted as
            quantum-safe.
          </p>
        </section>
        <section className="flex flex-col gap-1">
          <h4 className="text-sm font-semibold">Issued certificates</h4>
          <p className="text-xs">
            {live.length
              ? `${pqc} of ${plural(live.length, "valid certificate")} ${pqc === 1 ? "uses" : "use"} ML-DSA keys${live.length - pqc ? `; ${live.length - pqc} ${live.length - pqc === 1 ? "does" : "do"} not` : ""}.`
              : "No valid certificates yet."}
          </p>
        </section>
      </div>

      <p className="border-t pt-4 text-xs text-muted-foreground">
        Risk is assessed by this guardian from traffic that conflux observers recorded on{" "}
        {plural(inv.coverage.reporting, "node")}, under the policy above. It covers only the traffic those nodes observed.
      </p>
    </article>
  )
}
