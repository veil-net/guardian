"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowRightIcon, ChevronRightIcon, ShieldCheckIcon } from "lucide-react"
import { useConsole } from "@/hooks/use-console"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { Deadlines, safePct, TrendChart } from "@/components/console/inventory/charts"
import {
  inventoryHref,
  linkText,
  observeCommand,
  RISK_LABEL,
  RiskBadge,
  serviceName,
  WINDOW_WORDS,
  type InventoryParams,
} from "@/components/console/inventory/vocabulary"
import { LineSwatch } from "@/components/console/node-telemetry/charts"
import {
  Eyebrow,
  PanelHeader,
  RowOpenButton,
  softBadge,
  StatGrid,
  StatTile,
  StatusDot,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { rankedServices, type InventoryReport } from "@/hooks/use-inventory"
import type { ApiInventoryChange, ApiInventoryService, InventoryRisk } from "@/lib/guardian/api-types"
import { ago, ftime } from "@/lib/guardian/format"
import { toneFill, riskTone } from "@/lib/guardian/tone"

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
/** `19 Sep` */
const day = (iso: string) => {
  const d = new Date(iso)
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`
}

/** "Observing on 4 of 6 machines": first, so no figure below is ever read without it. */
export function CoverageStrip({ report, params }: { report: InventoryReport; params: InventoryParams }) {
  const { machines, observing, reporting, lastRecordAt } = report.coverage
  const off = machines - observing
  const silent = Math.max(0, observing - reporting)
  const gaps = [off && `${off} not observing`, silent && `${silent} silent`].filter(Boolean).join(", ")
  const coverage = off && !silent ? "not-observing" : silent && !off ? "silent" : "all"

  return (
    <Card className="flex-row flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-sm">
      <StatusDot tone={reporting ? "ok" : "muted"} />
      <span>
        Observing on{" "}
        <b className="font-mono font-semibold">
          {reporting} of {machines}
        </b>{" "}
        {machines === 1 ? "machine" : "machines"}
      </span>
      <span aria-hidden className="text-muted-foreground">
        ·
      </span>
      <span className="text-muted-foreground">
        {lastRecordAt ? (
          <>
            last record <span className="font-mono text-foreground">{ago(lastRecordAt)}</span>
          </>
        ) : (
          "no record yet"
        )}
      </span>
      <span aria-hidden className="text-muted-foreground">
        ·
      </span>
      <span className="text-muted-foreground">
        window <span className="font-mono text-foreground">{report.window}</span>
      </span>
      <InfoTip label="About coverage">
        Seen in transit, on the machines that observe. What a machine never sent is not here; data at rest is out of
        scope.
      </InfoTip>
      {gaps && (
        <Link href={inventoryHref({ ...params, tab: "machines", coverage })} className={cn(linkText, "ml-auto")}>
          {gaps}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      )}
    </Card>
  )
}

/** The Overview: readiness, the risk mix, what to fix first, what changed, and the trend. */
export function InventoryOverview({
  report,
  params,
  onOpen,
}: {
  report: InventoryReport
  params: InventoryParams
  onOpen: (id: string) => void
}) {
  const s = report.summary
  const services = rankedServices(report)
  const to = (p: Partial<InventoryParams>) => inventoryHref({ ...params, tab: "services", risk: "all", blocker: "any", ...p })
  const pct = (n: number) => (s.pairs ? Math.round((n / s.pairs) * 100) : 0)
  const apps = new Set(services.filter((x) => x.blocker === "client").map((x) => x.application)).size

  return (
    <>
      <StatGrid>
        <StatTile
          label="Quantum-safe"
          value={`${pct(s.safe)}%`}
          tone="ok"
          note={`${s.safe} of ${s.pairs} service pairs`}
          href={to({ risk: "safe" })}
        />
        <StatTile
          label="Critical risk"
          value={s.critical}
          tone={s.critical ? "bad" : "default"}
          note="exposed now: TLS 1.1 or older, or RSA key transport"
          href={to({ risk: "critical" })}
        />
        <StatTile
          label="At risk · server side"
          value={s.blockedByServer}
          note="services where a client offered it"
          href={to({ blocker: "server" })}
          info={{ label: "About at risk, server side", text: "Servers refuse post-quantum to clients that offer it." }}
        />
        <StatTile
          label="At risk · client side"
          value={s.blockedByClient}
          note={`${apps} ${apps === 1 ? "application" : "applications"} never offering it`}
          href={to({ blocker: "client" })}
          info={{ label: "About at risk, client side", text: "Applications never offer post-quantum." }}
        />
      </StatGrid>

      <RiskMix report={report} to={to} />

      <h2 className="-mb-2 text-sm font-semibold">Top risks to fix</h2>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <ServersRefusing services={services} total={s.blockedByServer} all={to({ blocker: "server" })} onOpen={onOpen} />
        <AppsNeverOffering services={services} total={s.blockedByClient} all={to({ blocker: "client" })} onOpen={onOpen} />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Changes report={report} />
        <Trend report={report} />
      </div>
    </>
  )
}

/** One stacked bar of the tiers, each segment a word and a count, each leading to its pairs. */
function RiskMix({ report, to }: { report: InventoryReport; to: (p: Partial<InventoryParams>) => string }) {
  const s = report.summary
  const n: Record<InventoryRisk, number> = {
    critical: s.critical,
    high: s.high,
    medium: s.medium,
    safe: s.safe,
    unassessed: s.unassessed,
  }
  const pct = (x: number) => (s.pairs ? Math.round((x / s.pairs) * 100) : 0)
  const order: InventoryRisk[] = ["critical", "high", "medium", "safe", "unassessed"]
  const router = useRouter()

  return (
    <Card className="gap-4 py-4">
      <div className="flex items-start gap-2 px-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="flex items-center gap-1.5 text-base font-medium">
            Risk mix
            <InfoTip label="About the risk tiers">
              Critical risk is exposed now (TLS 1.1 or older, RSA key transport, no forward secrecy). High risk is
              quantum-vulnerable: classical key exchange, open to harvest now, decrypt later. Medium risk is
              post-quantum but not FIPS 203. Quantum-safe uses ML-KEM. Not assessed means the exchange could not be
              seen; it never counts as safe.
            </InfoTip>
          </h2>
          <p className="text-sm text-muted-foreground">
            Each application and the service it reached, over {WINDOW_WORDS[report.window]}.
          </p>
        </div>
        <span className="text-xs text-muted-foreground max-sm:hidden">
          <b className="font-mono font-medium text-foreground">{s.pairs}</b> pairs
        </span>
      </div>
      <div className="flex flex-col gap-3 px-4">
        {/* A segment is a pointer's shortcut to its pairs; the legend under it is the way for everyone. */}
        <div className="flex h-3.5 gap-0.5" aria-hidden>
          {order
            .filter((r) => n[r] > 0)
            .map((r) => (
              <div
                key={r}
                title={`${RISK_LABEL[r]} · ${n[r]}`}
                onClick={() => router.push(to({ risk: r }))}
                className={cn("h-full cursor-pointer", toneFill[riskTone[r]])}
                style={{ flex: `${n[r]} 1 0%` }}
              />
            ))}
        </div>
        <ul className="flex flex-wrap gap-x-7 gap-y-2 text-xs max-sm:gap-x-5">
          {order.map((r) => (
            <li key={r}>
              <Link href={to({ risk: r })} className="flex items-center gap-2 outline-none hover:underline focus-visible:underline">
                <span aria-hidden className={cn("size-2 shrink-0", toneFill[riskTone[r]])} />
                {RISK_LABEL[r]} <b className="font-mono font-medium">{n[r]}</b>{" "}
                <span className="font-mono text-muted-foreground">{pct(n[r])}%</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  )
}

const TOP = 5

function ViewAll({ href, total }: { href: string; total: number }) {
  return (
    <Link href={href} className={cn(linkText, "text-sm")}>
      View all {total}
      <ArrowRightIcon aria-hidden className="size-3.5" />
    </Link>
  )
}

/** A row in the phone's list of top risks: the row opens the pair. */
function TopListItem({ s, onOpen, children }: { s: ApiInventoryService; onOpen: (id: string) => void; children: React.ReactNode }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(s.id)}
        className="flex w-full items-start gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">{children}</span>
        <RiskBadge risk={s.risk} />
      </button>
    </li>
  )
}

function ServersRefusing({
  services,
  total,
  all,
  onOpen,
}: {
  services: ApiInventoryService[]
  total: number
  all: string
  onOpen: (id: string) => void
}) {
  const rows = services.filter((x) => x.blocker === "server").slice(0, TOP)
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Servers refusing post-quantum
            <InfoTip label="About servers refusing">
              Clients offered a post-quantum key exchange and the server chose a classical one. The sheet says how
              sure that is: certain for SSH, or a post-quantum key share the server refused.
            </InfoTip>
          </span>
        }
        meta={<span className="max-sm:hidden">Blocker: Server</span>}
        action={total > 0 && <ViewAll href={all} total={total} />}
      />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No server refuses post-quantum here.</p>
      ) : (
        <>
          <ul aria-label="Servers refusing post-quantum" className="divide-y md:hidden">
            {rows.map((x) => (
              <TopListItem key={x.id} s={x} onOpen={onOpen}>
                <span className="truncate font-mono">
                  <span className="sr-only">Open </span>
                  {serviceName(x)}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {x.tlsVersion ? `TLS ${x.tlsVersion}` : x.protocol?.toUpperCase()} ·{" "}
                  <span className="font-mono text-foreground">{x.machines}</span> {x.machines === 1 ? "client" : "clients"}
                </span>
              </TopListItem>
            ))}
          </ul>
          <Table className="max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={tableHead}>Service</TableHead>
                <TableHead className={cn(tableHead, "w-32")}>Risk</TableHead>
                <TableHead className={cn(tableHead, "w-18 text-right")}>Clients</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((x) => {
                const open = rowOpenProps(() => onOpen(x.id))
                return (
                  <TableRow key={x.id} {...open} className={cn(open.className, "hover:bg-muted")}>
                    <TableCell className={tableCell}>
                      <RowOpenButton name={`${serviceName(x)} from ${x.application ?? "an unnamed application"}`} onOpen={() => onOpen(x.id)} className="block max-w-60 font-mono">
                        {serviceName(x)}
                      </RowOpenButton>
                      <span className="text-xs text-muted-foreground">
                        {x.tlsVersion ? `TLS ${x.tlsVersion}` : x.protocol?.toUpperCase()} · {x.application}
                      </span>
                    </TableCell>
                    <TableCell className={tableCell}>
                      <RiskBadge risk={x.risk} />
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono")}>{x.machines}</TableCell>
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

function AppsNeverOffering({
  services,
  total,
  all,
  onOpen,
}: {
  services: ApiInventoryService[]
  total: number
  all: string
  onOpen: (id: string) => void
}) {
  const rows = services.filter((x) => x.blocker === "client").slice(0, TOP)
  const ready = (
    <Badge variant="secondary" className={softBadge}>
      Server ready
    </Badge>
  )
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Applications never offering post-quantum
            <InfoTip label="About server ready">
              Server ready: this server negotiates hybrid with other clients. Update this application and the pair
              becomes quantum-safe.
            </InfoTip>
          </span>
        }
        meta={<span className="max-sm:hidden">Blocker: Client</span>}
        action={total > 0 && <ViewAll href={all} total={total} />}
      />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">Every application here offers post-quantum.</p>
      ) : (
        <>
          <ul aria-label="Applications never offering post-quantum" className="divide-y md:hidden">
            {rows.map((x) => (
              <TopListItem key={x.id} s={x} onOpen={onOpen}>
                <span className="truncate font-mono">
                  <span className="sr-only">Open </span>
                  {x.application ?? "unnamed"}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  <span className="font-mono text-foreground">{x.machines}</span> {x.machines === 1 ? "machine" : "machines"} ·{" "}
                  {serviceName(x)}
                </span>
                {x.serverReady && <span className="self-start">{ready}</span>}
              </TopListItem>
            ))}
          </ul>
          <Table className="max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={tableHead}>Application</TableHead>
                <TableHead className={cn(tableHead, "w-28")}>Risk</TableHead>
                <TableHead className={cn(tableHead, "w-18 text-right")}>Machines</TableHead>
                <TableHead className={tableHead}>Reaches</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((x) => {
                const open = rowOpenProps(() => onOpen(x.id))
                return (
                  <TableRow key={x.id} {...open} className={cn(open.className, "hover:bg-muted")}>
                    <TableCell className={tableCell}>
                      <RowOpenButton name={`${serviceName(x)} from ${x.application ?? "an unnamed application"}`} onOpen={() => onOpen(x.id)} className="block font-mono">
                        {x.application ?? "unnamed"}
                      </RowOpenButton>
                    </TableCell>
                    <TableCell className={tableCell}>
                      <RiskBadge risk={x.risk} />
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono")}>{x.machines}</TableCell>
                    <TableCell className={tableCell}>
                      <div className="flex flex-col items-start gap-1">
                        <span className="font-mono text-xs">{serviceName(x)}</span>
                        {x.serverReady && ready}
                      </div>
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

/** What changed in the window: newly safe, regressed, and what went quiet — never shown as fixed. */
function Changes({ report }: { report: InventoryReport }) {
  const { becameSafe, regressed, noLongerObserved } = report.changes
  const rows: { c: ApiInventoryChange; kind: "safe" | "regressed" | "gone" }[] = [
    ...becameSafe.map((c) => ({ c, kind: "safe" as const })),
    ...regressed.map((c) => ({ c, kind: "regressed" as const })),
    ...noLongerObserved.map((c) => ({ c, kind: "gone" as const })),
  ]
  const word = {
    safe: { label: "Became quantum-safe", tone: "ok" as const, text: "text-primary dark:text-sidebar-primary" },
    regressed: { label: "Regressed: now at risk", tone: "bad" as const, text: "text-destructive" },
    gone: { label: "No longer observed", tone: "muted" as const, text: "text-muted-foreground" },
  }

  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Changes in the window" meta={WINDOW_WORDS[report.window]} />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nothing changed in this window.</p>
      ) : (
        <ul className="divide-y">
          {rows.map(({ c, kind }) => (
            <li key={`${kind}${c.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5">
              <span className="flex w-50 shrink-0 items-center gap-2">
                <StatusDot tone={word[kind].tone} />
                <span className={cn("font-medium", word[kind].text)}>{word[kind].label}</span>
                {kind === "regressed" && (
                  <InfoTip label="About this change">
                    At risk since {day(c.at)}. A possible downgrade: check the server and anything in between.
                  </InfoTip>
                )}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs max-sm:basis-full">
                {c.application ?? "unnamed"} → {serviceName(c)}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground" title={ftime(c.at)}>
                {kind === "gone" ? `since ${day(c.at)}` : day(c.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** The share of pairs quantum-safe, by day, with the deadlines under it as reference. */
function Trend({ report }: { report: InventoryReport }) {
  const latest = report.trend.at(-1)
  const now = latest ? safePct(latest) : null
  return (
    <Card className="gap-4 py-4">
      <div className="flex items-start gap-2 px-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-base font-medium">Quantum-safe</h2>
          <p className="text-sm text-muted-foreground">Share of service pairs, by day.</p>
        </div>
        {now !== null && (
          <span className="flex items-center gap-1.5 text-xs">
            <LineSwatch />
            quantum-safe <b className="font-mono font-medium">{now}%</b>
          </span>
        )}
      </div>
      <div className="px-4">
        <TrendChart trend={report.trend} />
      </div>
      <div className="flex flex-col gap-2 px-4">
        <div className="flex items-center gap-1.5">
          <Eyebrow>Deadlines</Eyebrow>
          <InfoTip label="About these dates">
            US federal dates, for reference: OMB M-26-15 for TLS 1.3, EO 14412 for post-quantum key establishment and
            signatures.
          </InfoTip>
        </div>
        <Deadlines />
      </div>
    </Card>
  )
}

/**
 * Nothing observed yet: how to turn the observer on, and never a "0 at risk".
 * The coverage strip above it says how many machines could.
 */
export function NothingAssessed({ params }: { params: InventoryParams }) {
  const command = observeCommand(useConsole().deployment.otlpEndpoint)
  return (
    <Card className="items-center gap-4 px-5 py-14 text-center">
      <span className="flex size-10 items-center justify-center bg-muted">
        <ShieldCheckIcon aria-hidden className="size-5 text-muted-foreground" />
      </span>
      <div className="flex max-w-md flex-col items-center gap-2">
        <h2 className="text-base font-semibold">Nothing assessed yet</h2>
        <p className="text-sm text-muted-foreground">
          The inventory fills from what machines see in transit. Turn the observer on and the first records arrive
          within a minute.
        </p>
      </div>
      <div className="dark flex w-full max-w-md items-center gap-2 bg-background pr-1.5 text-left text-foreground">
        <CodeBlock prompt lines={[command]} className="flex-1" />
        <CopyButton value={command} label="Copy the command" />
      </div>
      <Link href={inventoryHref({ ...params, tab: "machines" })} className={cn(linkText, "text-sm")}>
        Open Machines
        <ChevronRightIcon aria-hidden className="size-3.5" />
      </Link>
      <p className="text-xs text-muted-foreground">
        New machines: tick <span className="text-foreground">Observe traffic</span> when you commission them.
      </p>
    </Card>
  )
}
