"use client"

import * as React from "react"
import { DownloadIcon, FileBadgeIcon, FileJsonIcon, FileSpreadsheetIcon, PrinterIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  NeedsAuditor,
  PolicyChoice,
  RealmChoice,
  SourceChoice,
  useAddressParams,
  useFallbackRealm,
  useRealmName,
  useScopeRealms,
  useScopeWords,
  WindowChoice,
} from "@/components/console/discover/scope"
import { isPqcKey } from "@/components/console/certificates/vocabulary"
import { RequireCredential } from "@/components/console/first-run"
import {
  ALL_REALMS,
  cryptographicPairs,
  discoverHref,
  POLICY_LABEL,
  RiskBadge,
  scopeFrom,
  serviceName,
  WINDOW_WORDS,
  type DiscoverScope,
} from "@/components/console/inventory/vocabulary"
import {
  Blocked,
  Eyebrow,
  FigureList,
  linkText,
  Loading,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { certificatesCsvHref, useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import {
  allRealmsCbomHref,
  inventoryExportHref,
  useRealmInventories,
  useScopedInventory,
  type InventoryFilters,
  type ScopedInventory,
} from "@/hooks/use-inventory"
import type { ApiCertificate } from "@/lib/guardian/api-types"
import { ago, fdate, getNow, plural } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"

/**
 * Evidence to hand over: the CBOM, the raw inventory, every certificate, and a
 * one-page readiness summary the browser prints. Every download is a link the
 * browser saves, over the choices at the top. Auditors and up.
 */
export function ReportsView() {
  return (
    <RequireCredential>
      <Reports />
    </RequireCredential>
  )
}

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)

function Reports() {
  const g = useConsole()
  const fallback = useFallbackRealm("all")
  const ids = g.realms.map((r) => r.id)
  const [scope, set] = useAddressParams((sp) => scopeFrom(sp, ids, fallback), (p) => discoverHref("/discover/reports", p))
  const filters: InventoryFilters = { window: scope.window, source: scope.source, policy: scope.policy }
  const inv = useScopedInventory(useScopeRealms(scope.realm), filters, { enabled: g.can.audit })
  const each = useRealmInventories(ids, filters, { enabled: g.can.audit })
  const certificates = useCertificates({ enabled: g.can.audit, poll: false })

  const header = (
    <PageHeader
      className="print:hidden"
      title="Reports"
      description="Evidence to hand over: a CBOM, the raw inventory, and a readiness summary."
    />
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Reports need guardian-auditor"
        text="They export what every machine talks to, and how, which is an auditor's record to read."
      />
    )

  return (
    <Page>
      {header}
      <section aria-label="What the downloads cover" className="print:hidden">
        <Card className="gap-3 px-4">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3 max-sm:flex-col max-sm:items-stretch">
            <RealmChoice stacked value={scope.realm} onChange={(realm) => set({ realm })} />
            <Choice label="Policy">
              <PolicyChoice value={scope.policy} onChange={(policy) => set({ policy })} />
            </Choice>
            <Choice label="Window">
              <WindowChoice value={scope.window} onChange={(window) => set({ window })} />
            </Choice>
            <Choice label="Seen on">
              <SourceChoice value={scope.source} onChange={(source) => set({ source })} />
            </Choice>
          </div>
          <p className="text-xs text-muted-foreground sm:text-right">Every download below takes these choices.</p>
        </Card>
      </section>

      <Downloads scope={scope} filters={filters} />

      <EachRealm reports={each.reports} pending={each.pending} error={each.error} filters={filters} />

      <section aria-labelledby="summary-preview" className="flex flex-col gap-2">
        <h2 id="summary-preview" className="text-sm font-semibold print:hidden">
          Readiness summary, as it prints
        </h2>
        {inv.pending ? (
          <Loading label="Reading the inventory…" lines={6} />
        ) : inv.error || !inv.data ? (
          <Note>{inv.error?.message ?? "The inventory could not be read."}</Note>
        ) : (
          <Summary inv={inv.data} scope={scope} certs={Object.values(certificates.data ?? {})} />
        )}
      </section>
    </Page>
  )
}

/** A control with its name over it, as a form lays one out. */
function Choice({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Eyebrow aria-hidden>{label}</Eyebrow>
      {children}
    </div>
  )
}

/** The four things to hand over, each with what it holds. */
function Downloads({ scope, filters }: { scope: DiscoverScope; filters: InventoryFilters }) {
  const words = useScopeWords()
  const all = scope.realm === ALL_REALMS
  return (
    <section aria-label="Downloads" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 print:hidden">
      <Export
        icon={<FileJsonIcon />}
        title="CBOM"
        format="CycloneDX 1.6 · JSON"
        text={all ? "Every realm's service pairs as cryptographic assets, in one file." : "Each service pair as a cryptographic asset, with its protocol, group and risk."}
        scope={words(scope)}
      >
        <a href={all ? allRealmsCbomHref(filters) : inventoryExportHref(scope.realm, "cbom", filters)} download className={cn(buttonVariants())}>
          <DownloadIcon data-icon="inline-start" />
          Download CBOM
        </a>
      </Export>
      <Export
        icon={<FileSpreadsheetIcon />}
        title="Inventory"
        format="CSV · M-23-02 columns"
        text="One line per service pair, for a spreadsheet or a ticket queue."
        scope={words(scope)}
      >
        {all ? (
          // A CSV covers one realm: the state forbids it here, so it says why.
          <Blocked reason="A CSV covers one realm: choose one above, or take each realm's below." className="self-start">
            <Button variant="outline" disabled>
              <DownloadIcon data-icon="inline-start" />
              Download CSV
            </Button>
          </Blocked>
        ) : (
          <a href={inventoryExportHref(scope.realm, "csv", filters)} download className={cn(buttonVariants({ variant: "outline" }))}>
            <DownloadIcon data-icon="inline-start" />
            Download CSV
          </a>
        )}
      </Export>
      <Export
        icon={<FileBadgeIcon />}
        title="Certificates"
        format="CSV · every authority"
        text="Every certificate issued here: names, key, issuer, validity and revocation."
        scope="Every authority, whatever the choices"
      >
        <a href={certificatesCsvHref} download className={cn(buttonVariants({ variant: "outline" }))}>
          <DownloadIcon data-icon="inline-start" />
          Download CSV
        </a>
      </Export>
      <Export
        icon={<PrinterIcon />}
        title="Readiness summary"
        format="Print or save as PDF"
        text="One page for a briefing, made in your browser from the same figures."
        scope="Preview below"
      >
        <Button variant="outline" onClick={() => window.print()}>
          <PrinterIcon data-icon="inline-start" />
          Print summary
        </Button>
      </Export>
    </section>
  )
}

function Export({
  icon,
  title,
  format,
  text,
  scope,
  children,
}: {
  icon: React.ReactNode
  title: string
  format: string
  text: string
  scope: string
  children: React.ReactNode
}) {
  return (
    <Card className="gap-3 px-4">
      <span aria-hidden className="flex size-8 items-center justify-center bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <h2 className="text-base font-semibold">{title}</h2>
      <Badge variant="outline" className="self-start">
        {format}
      </Badge>
      <p className="text-sm text-muted-foreground">{text}</p>
      <p className="mt-auto text-xs text-muted-foreground">{scope}</p>
      <div className="flex [&>a]:self-start">{children}</div>
    </Card>
  )
}

/** Each realm's figures over the choices, and its own two files. */
function EachRealm({
  reports,
  pending,
  error,
  filters,
}: {
  reports: ReturnType<typeof useRealmInventories>["reports"]
  pending: boolean
  error: Error | null
  filters: InventoryFilters
}) {
  const g = useConsole()
  // The links take the size of the text they sit in: a phone's row, or the table's small download cell.
  const files = (realmId: string, name: string, size?: "text-xs") => (
    <span className="flex justify-end gap-3">
      <a href={inventoryExportHref(realmId, "cbom", filters)} download className={cn(linkText, "inline-flex items-center gap-1 font-medium", size)} aria-label={`${name} CBOM`}>
        CBOM
      </a>
      <a href={inventoryExportHref(realmId, "csv", filters)} download className={cn(linkText, "inline-flex items-center gap-1 font-medium", size)} aria-label={`${name} CSV`}>
        CSV
      </a>
    </span>
  )
  return (
    <Card className="gap-0 py-0 print:hidden">
      <PanelHeader title="Each realm" meta="A realm's own CBOM and CSV" />
      {pending ? (
        <Loading label="Reading each realm…" lines={4} className="p-4" />
      ) : error ? (
        <Note className="m-4">{error.message}</Note>
      ) : (
        <>
          <ul aria-label="Each realm" className="divide-y md:hidden">
            {g.realms.map((r, i) => {
              const rep = reports[i]
              const name = g.realmLabel(r)
              return (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{name}</span>
                    <span className="text-xs text-muted-foreground">
                      {rep?.summary.pairs ? `${plural(rep.summary.pairs, "pair")} · ${pct(rep.summary.safe, cryptographicPairs(rep.summary))}% quantum-safe` : "No record yet"}
                    </span>
                  </span>
                  {rep?.summary.pairs ? files(r.id, name) : <span className="text-xs text-muted-foreground">Nothing to export</span>}
                </li>
              )
            })}
          </ul>
          <Table className="max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={tableHead}>Realm</TableHead>
                <TableHead className={cn(tableHead, "w-32 text-right")}>Service pairs</TableHead>
                <TableHead className={cn(tableHead, "w-32 text-right")}>Quantum-safe</TableHead>
                <TableHead className={cn(tableHead, "w-40 text-right")}>Download</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {g.realms.map((r, i) => {
                const rep = reports[i]
                const name = g.realmLabel(r)
                const pairs = rep?.summary.pairs ?? 0
                const cryptographic = rep ? cryptographicPairs(rep.summary) : 0
                return (
                  <TableRow key={r.id} className="hover:bg-transparent">
                    <TableCell className={tableCell}>
                      <span className="block font-medium">{name}</span>
                      <span className="text-xs text-muted-foreground">
                        {rep?.coverage.lastRecordAt ? `last record ${ago(rep.coverage.lastRecordAt)}` : "no record yet"}
                      </span>
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono")}>{pairs}</TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono", cryptographic && rep!.summary.safe === cryptographic && toneText.ok)}>
                      {cryptographic ? `${pct(rep!.summary.safe, cryptographic)}%` : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right text-xs")}>
                      {pairs ? files(r.id, name, "text-xs") : <span className="text-muted-foreground">Nothing to export</span>}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </>
      )}
    </Card>
  )
}

const TOP = 4

/** One page for a briefing: the readiness figures, who must change, the worst pairs, and what changed. */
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
      className="flex max-w-3xl flex-col gap-6 bg-card p-8 ring-1 ring-foreground/10 max-sm:p-4 print:max-w-none print:p-0 print:ring-0"
    >
      <header className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <Eyebrow>{g.deployment.name}</Eyebrow>
          <h3 className="text-xl font-semibold">Quantum readiness: {scope.realm === ALL_REALMS ? "every realm" : name(scope.realm)}</h3>
          <p className="text-xs text-muted-foreground">
            {POLICY_LABEL[scope.policy]} policy · {WINDOW_WORDS[scope.window]} to {today}
            {g.session.name ? ` · prepared by ${g.session.name}` : ""}
          </p>
        </div>
        <div className="text-right">
          <div className={cn("font-mono text-3xl font-semibold", toneText.ok)}>{pct(s.safe, s.pairs)}%</div>
          <div className="text-xs text-muted-foreground">quantum-safe</div>
        </div>
      </header>

      <FigureList
        className="grid-cols-2 gap-4 border-t pt-4 sm:grid-cols-4"
        figures={[
          { label: "Service pairs", value: s.pairs },
          { label: "Critical", value: s.critical, tone: s.critical ? "bad" : "default" },
          { label: "High", value: s.high },
          { label: "Machines reporting", value: inv.coverage.reporting, note: `of ${inv.coverage.machines}` },
        ]}
      />

      <section className="flex flex-col gap-1">
        <h4 className="text-sm font-semibold">Who must change</h4>
        <p className="text-sm">
          {s.critical + s.high === 0
            ? "Nothing is at critical or high risk."
            : `The server, for ${plural(s.blockedByServer, "pair")}; the client, for ${s.blockedByClient}${ready ? `, of which ${ready} reach a server that is already quantum-safe` : ""}${unclear ? `; ${unclear} cannot be told` : ""}.`}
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
                <TableHead className={tableHead}>Why</TableHead>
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
          <h4 className="text-sm font-semibold">In the window</h4>
          <p className="text-xs">
            {plural(becameSafe.length, "pair")} became quantum-safe, {regressed.length} regressed, and {noLongerObserved.length} went
            unseen. A pair no longer seen is not counted as safe.
          </p>
        </section>
        <section className="flex flex-col gap-1">
          <h4 className="text-sm font-semibold">Certificates issued here</h4>
          <p className="text-xs">
            {live.length
              ? `${pqc} of ${plural(live.length, "live certificate")} are signed with ML-DSA${live.length - pqc ? `; ${live.length - pqc} are not` : ""}.`
              : "No live certificate yet."}
          </p>
        </section>
      </div>

      <p className="border-t pt-4 text-xs text-muted-foreground">
        Risk is this guardian&apos;s reading of what conflux&apos;s observers recorded on {plural(inv.coverage.reporting, "machine")},
        under the policy above. It covers the traffic those machines saw, nothing else.
      </p>
    </article>
  )
}
