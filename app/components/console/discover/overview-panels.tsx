"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ClassMark } from "@/components/console/class-mark"
import { endpointName, isPqcKey, OUTCOME_LABEL } from "@/components/console/certificates/vocabulary"
import { InfoTip } from "@/components/console/info-tip"
import { algorithmsOf } from "@/components/console/inventory/algorithms"
import { safePct, TrendChart } from "@/components/console/inventory/charts"
import { KeyExchange, WhoMustChange } from "@/components/console/inventory/connections"
import {
  inventoryHref,
  cryptographicPairs,
  protocolGroup,
  protocolLabel,
  RISK_SHORT,
  RiskBadge,
  serviceName,
  WHO_LABEL,
  WINDOW_WORDS,
  type DiscoverScope,
  type InventoryParams,
} from "@/components/console/inventory/vocabulary"
import {
  BarList,
  Eyebrow,
  FigureList,
  KeyFigure,
  linkText,
  Loading,
  MixBar,
  MixLegend,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import type { ScopedChange, ScopedInventory, ScopedService } from "@/hooks/use-inventory"
import type { ApiCertificate, ApiEndpoint, InventoryRisk } from "@/lib/guardian/api-types"
import { ago, plural } from "@/lib/guardian/format"
import { riskTone, toneText, type Tone } from "@/lib/guardian/tone"

/**
 * Discover's overview, panel by panel: readiness and its trend, coverage,
 * remediation, protocols and groups, the top exposures, what changed, and the
 * certificates and endpoints this guardian holds. Each panel leads to the page
 * that lists what it counts.
 */

/** The tiers in the order a mix draws them: safe first, worst last, then what could not be assessed and what uses no cryptography. */
const MIX: InventoryRisk[] = ["safe", "medium", "high", "critical", "unassessed", "none"]

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)

/** The inventory over `scope`, narrowed as `p` says. */
const toInventory = (scope: DiscoverScope, p: Partial<InventoryParams> = {}) =>
  inventoryHref({ realm: scope.realm, window: scope.window, policy: scope.policy, ...p })

function PanelLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={cn(linkText, "inline-flex items-center gap-1 font-medium")}>
      {children}
    </Link>
  )
}

/** The share quantum-safe, the risk mix, and each tier leading to its pairs. */
export function ReadinessCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const s = inv.summary
  const n: Record<InventoryRisk, number> = { critical: s.critical, high: s.high, medium: s.medium, safe: s.safe, unassessed: s.unassessed, none: s.none }
  const cryptographic = cryptographicPairs(s)
  return (
    <Card className="flex-1 gap-4 px-4">
      <KeyFigure
        size="lg"
        label={
          <span className="flex items-center gap-1.5">
            Quantum readiness
            <InfoTip label="About the risk tiers">
              Critical: exposed now (NULL cipher suite, TLS 1.1 or earlier, RSA key transport). High: classical key
              exchange, exposed to harvest now, decrypt later. Medium: post-quantum, but not FIPS 203. Not assessed is
              never counted as quantum-safe. Pairs with no cryptography, such as ICMP or DNS, are excluded from the share.
            </InfoTip>
          </span>
        }
        value={`${pct(s.safe, cryptographic)}%`}
        tone="ok"
        note={`of ${plural(cryptographic, "cryptographic service pair")} ${cryptographic === 1 ? "is" : "are"} quantum-safe`}
      />
      <MixBar
        label={`Risk mix: ${MIX.map((r) => `${n[r]} ${RISK_SHORT[r].toLowerCase()}`).join(", ")}`}
        parts={MIX.map((r) => ({ key: r, value: n[r], tone: riskTone[r] }))}
      />
      <ul aria-label="Pairs by risk" className="flex flex-wrap gap-x-5 gap-y-2">
        {MIX.map((r) => (
          <li key={r} className="flex min-w-0">
            <Link href={toInventory(scope, { risk: [r] })} className="group flex flex-1 flex-col justify-between gap-0.5 outline-none">
              <span className="flex items-start gap-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground">
                <StatusDot tone={riskTone[r]} className="mt-1 size-2" />
                {RISK_SHORT[r]}
              </span>{" "}
              <span
                className={cn(
                  "font-mono text-lg font-semibold underline-offset-4 group-hover:underline group-focus-visible:underline",
                  r === "critical" && n[r] > 0 && toneText.bad
                )}
              >
                {n[r]}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** The share quantum-safe by day, and how far it moved in the window. */
export function TrendCard({ inv }: { inv: ScopedInventory }) {
  const points = inv.trend.map(safePct).filter((x): x is number => x !== null)
  const moved = points.length > 1 ? points.at(-1)! - points[0] : null
  return (
    <Card className="flex-1 gap-3 px-4">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <Eyebrow>Quantum-safe share by day</Eyebrow>
        {moved !== null && (
          <span className={cn("ml-auto font-mono text-xs", toneText[moved >= 0 ? "ok" : "bad"])}>
            {moved >= 0 ? "+" : "−"}
            {Math.abs(moved)} pts over {WINDOW_WORDS[inv.window]}
          </span>
        )}
      </div>
      <TrendChart trend={inv.trend} />
    </Card>
  )
}

/** Which nodes report, which were asked and are not reporting, and which do not observe. */
export function CoverageCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const { machines, observing, reporting, lastRecordAt } = inv.coverage
  const off = machines - observing
  const silent = Math.max(0, observing - reporting)
  const gaps = [off && `${off} not observing`, silent && `${silent} not reporting`].filter(Boolean).join(", ")
  const coverage = off && !silent ? "not-observing" : silent && !off ? "silent" : "all"
  const parts: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: "reporting", label: "Reporting", value: reporting, tone: "ok" },
    { key: "silent", label: "Not reporting", value: silent, tone: "warn" },
    { key: "off", label: "Not observing", value: off, tone: "muted" },
  ]
  return (
    <Card className="flex-1 gap-4 px-4">
      <KeyFigure
        size="lg"
        label={
          <span className="flex items-center gap-1.5">
            Coverage
            <InfoTip label="About coverage">
              Covers traffic observed in transit by nodes with the observer enabled. Data at rest is out of scope.
            </InfoTip>
            <span className="ml-auto font-normal">{lastRecordAt ? `Last record ${ago(lastRecordAt)}` : "No records yet"}</span>
          </span>
        }
        value={reporting}
        note={`of ${plural(machines, "node")} reporting`}
      />
      <MixBar label={parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")} parts={parts} />
      <MixLegend parts={parts} />
      <PanelLink href={toInventory(scope, { tab: "observers", coverage })}>
        {gaps || "View observers"}
        <ChevronRightIcon aria-hidden className="size-3.5" />
      </PanelLink>
    </Card>
  )
}

/** Of the pairs at risk, which side must change: the server, the client, or undetermined; and those a client update fixes. */
export function WhoMustChangeCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const s = inv.summary
  const atRisk = s.critical + s.high
  // From the summary, which counts every pair, not the 1,000 a realm lists.
  const unclear = s.blockedUnclear
  const ready = s.serverReady
  const bar = (key: "server" | "client" | "unclear", value: number, tone: Tone) => ({
    key,
    name: WHO_LABEL[key],
    label: (
      <Link href={toInventory(scope, { blocker: [key] })} className="underline-offset-4 outline-none hover:underline focus-visible:underline">
        {WHO_LABEL[key]}
      </Link>
    ),
    value,
    of: atRisk,
    tone,
  })
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="Remediation" meta={`${plural(atRisk, "pair")} at risk`} />
      {atRisk === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No pairs at critical or high risk.</p>
      ) : (
        <>
          <BarList
            label="Remediation"
            className="p-4"
            bars={[bar("server", s.blockedByServer, "bad"), bar("client", s.blockedByClient, "warn"), bar("unclear", unclear, "muted")]}
          />
          {ready > 0 && (
            <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3 text-sm">
              <Badge variant="secondary" className={softBadge}>
                Server ready
              </Badge>
              <span className="min-w-0 flex-1">{plural(ready, "pair needs", "pairs need")} only a client update</span>
              <PanelLink href={toInventory(scope, { blocker: ["ready"] })}>View pairs</PanelLink>
            </div>
          )}
        </>
      )}
    </Card>
  )
}

/** Each protocol: how many of its pairs are quantum-safe. */
export function ByProtocolCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const groups = new Map<string, { label: string; total: number; safe: number; critical: number }>()
  // Only what uses cryptography: there is nothing quantum-safe to count in the rest.
  for (const s of inv.services.filter((x) => x.risk !== "none")) {
    const p = protocolGroup(s)
    const g = groups.get(p.key) ?? { label: p.label, total: 0, safe: 0, critical: 0 }
    g.total += 1
    if (s.risk === "safe") g.safe += 1
    if (s.risk === "critical") g.critical += 1
    groups.set(p.key, g)
  }
  const rows = [...groups.entries()].sort((a, b) => b[1].total - a[1].total || a[1].label.localeCompare(b[1].label))
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="By protocol" meta="Quantum-safe / total" />
      <BarList
        label="Quantum-safe pairs by protocol"
        className="p-4"
        bars={rows.map(([key, g]) => ({
          key,
          name: g.label,
          label: (
            <Link href={toInventory(scope, { protocol: [key] })} className="underline-offset-4 outline-none hover:underline focus-visible:underline">
              {g.label}
            </Link>
          ),
          value: g.safe,
          of: g.total,
          figure: `${g.safe} / ${g.total}`,
          figureTone: g.critical === g.total ? "bad" : "default",
        }))}
      />
    </Card>
  )
}

const GROUPS = 6

/** The key exchange groups negotiated, most used first. */
export function GroupsCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const rows = algorithmsOf(inv.services).slice(0, GROUPS)
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader
        title="Key exchange groups"
        meta="Most used first"
        action={<PanelLink href={toInventory(scope, { tab: "algorithms" })}>Algorithms</PanelLink>}
      />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No key exchange was negotiated in this window.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Group</TableHead>
              <TableHead className={cn(tableHead, "w-24")}>Class</TableHead>
              <TableHead className={cn(tableHead, "w-14 text-right")}>Pairs</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((a) => (
              <TableRow key={a.group} className="hover:bg-transparent">
                <TableCell className={cn(tableCell, "max-w-0 truncate")}>
                  <Link
                    href={toInventory(scope, { group: a.group })}
                    title={a.group}
                    className="font-mono text-xs underline-offset-4 outline-none hover:underline focus-visible:underline"
                  >
                    {a.group}
                  </Link>
                </TableCell>
                <TableCell className={tableCell}>
                  <ClassMark cls={a.cls} />
                </TableCell>
                <TableCell className={cn(tableCell, "text-right font-mono")}>{a.pairs}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  )
}

const TOP = 6

/** The worst pairs, highest risk first then the most recently seen; each opens its finding. */
export function TopExposures({
  inv,
  scope,
  realmName,
  onOpen,
}: {
  inv: ScopedInventory
  scope: DiscoverScope
  realmName: (realmId: string) => string
  onOpen: (s: ScopedService) => void
}) {
  const rows = inv.services.filter((s) => s.risk === "critical" || s.risk === "high").slice(0, TOP)
  const many = inv.realmIds.length > 1
  const sub = (s: ScopedService) =>
    [s.application ?? "Unidentified application", protocolLabel(s), plural(s.machines, "node"), many ? realmName(s.realmId) : null].filter(Boolean).join(" · ")
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Top exposures"
        meta="Highest risk first, then most recent"
        action={<PanelLink href={toInventory(scope)}>All {inv.services.length} pairs</PanelLink>}
      />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No pairs at critical or high risk.</p>
      ) : (
        <>
          <ul aria-label="Top exposures" className="divide-y md:hidden">
            {rows.map((s) => (
              <li key={s.key}>
                <button
                  type="button"
                  onClick={() => onOpen(s)}
                  className="flex w-full items-start gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-mono">
                      <span className="sr-only">Open </span>
                      {serviceName(s)}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">{sub(s)}</span>
                    {s.blocker && <span className="text-xs">{WHO_LABEL[s.blocker]}</span>}
                  </span>
                  <RiskBadge risk={s.risk} short />
                </button>
              </li>
            ))}
          </ul>
          <Table className="max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={tableHead}>Service</TableHead>
                <TableHead className={cn(tableHead, "w-52")}>Key exchange</TableHead>
                <TableHead className={cn(tableHead, "w-72")}>Risk</TableHead>
                <TableHead className={cn(tableHead, "w-36")}>Remediation</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => {
                const open = rowOpenProps(() => onOpen(s))
                return (
                  <TableRow key={s.key} {...open} className={cn(open.className, "hover:bg-muted")}>
                    <TableCell className={tableCell}>
                      <RowOpenButton
                        name={`${serviceName(s)} from ${s.application ?? "an unidentified application"}`}
                        onOpen={() => onOpen(s)}
                        className="block max-w-80 font-mono"
                      >
                        {serviceName(s)}
                      </RowOpenButton>
                      <span className="text-xs text-muted-foreground">{sub(s)}</span>
                    </TableCell>
                    <TableCell className={tableCell}>
                      <KeyExchange s={s} />
                    </TableCell>
                    <TableCell className={tableCell}>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <RiskBadge risk={s.risk} short />
                        <span className="text-xs text-muted-foreground">{s.riskReason}</span>
                      </span>
                    </TableCell>
                    <TableCell className={tableCell}>
                      <WhoMustChange s={s} />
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

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
/** `19 Sep` */
const day = (iso: string) => {
  const d = new Date(iso)
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`
}

const CHANGES = 4

/** What changed in the window: newly safe, regressed, and what went quiet, which is never counted as safe. */
export function ChangesCard({ inv }: { inv: ScopedInventory }) {
  const { becameSafe, regressed, noLongerObserved } = inv.changes
  const word = {
    safe: { label: "Became quantum-safe", tone: "ok" as const },
    regressed: { label: "Regressed: now at risk", tone: "bad" as const },
    gone: { label: "No longer observed", tone: "muted" as const },
  }
  const rows: { c: ScopedChange; kind: keyof typeof word }[] = [
    ...becameSafe.map((c) => ({ c, kind: "safe" as const })),
    ...regressed.map((c) => ({ c, kind: "regressed" as const })),
    ...noLongerObserved.map((c) => ({ c, kind: "gone" as const })),
  ]
    .sort((a, b) => b.c.at.localeCompare(a.c.at))
    .slice(0, CHANGES)
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title={`Changes in ${WINDOW_WORDS[inv.window]}`} />
      {/* Bottom-aligned, so the figures stay level when a label takes two lines. */}
      <FigureList
        className="items-end border-b p-4"
        figures={[
          { label: "Became safe", value: becameSafe.length, tone: becameSafe.length ? "ok" : "default" },
          { label: "Regressed", value: regressed.length, tone: regressed.length ? "bad" : "default" },
          { label: "No longer observed", value: noLongerObserved.length },
        ]}
      />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No changes in this window.</p>
      ) : (
        <ul className="divide-y">
          {rows.map(({ c, kind }) => (
            <li key={`${kind}${c.key}`} className="flex items-start gap-2.5 px-4 py-2.5 text-sm">
              <StatusDot tone={word[kind].tone} className="mt-1.5 size-2" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-mono text-xs">
                  {serviceName(c)} · {c.application ?? "unidentified"}
                </span>
                <span className={cn("flex items-center gap-1.5 text-xs font-medium", toneText[word[kind].tone])}>
                  {word[kind].label}
                  {kind === "regressed" && (
                    <InfoTip label="About this change">
                      At risk since {day(c.at)}. Possible downgrade: check the server and any intermediary.
                    </InfoTip>
                  )}
                  {kind === "gone" && (
                    <InfoTip label="About pairs no longer observed">
                      Last seen more than a day ago. A pair no longer observed is not counted as quantum-safe.
                    </InfoTip>
                  )}
                </span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{kind === "gone" ? `Since ${day(c.at)}` : day(c.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** What this guardian's authorities issued, by key: how much of it is ML-DSA. */
export function CertificatesCard({ certs, pending, error }: { certs: ApiCertificate[]; pending: boolean; error: Error | null }) {
  const live = certs.filter((c) => c.status === "valid" || c.status === "expiring")
  const keys = new Map<string, number>()
  for (const c of live) keys.set(c.keyAlgorithm, (keys.get(c.keyAlgorithm) ?? 0) + 1)
  const pqc = live.filter((c) => isPqcKey(c.keyAlgorithm)).length
  const rows = [...keys.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="Issued certificates" meta="By key algorithm" action={<PanelLink href="/manage/certificates">Certificates</PanelLink>} />
      {pending ? (
        <Loading label="Loading certificates…" lines={4} className="p-4" />
      ) : error ? (
        <p className="p-4 text-sm text-muted-foreground">{error.message}</p>
      ) : live.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No valid certificates yet.</p>
      ) : (
        <div className="flex flex-col gap-4 p-4">
          <KeyFigure value={pqc} tone="ok" note={`of ${plural(live.length, "valid certificate")} ${pqc === 1 ? "uses" : "use"} ML-DSA keys`} />
          <BarList
            label="Valid certificates by key algorithm"
            labelClassName="w-28 font-mono"
            bars={rows.map(([alg, n]) => ({
              key: alg,
              name: alg,
              value: n,
              of: live.length,
              tone: isPqcKey(alg) ? "ok" : "bad",
              figureTone: isPqcKey(alg) ? "default" : "bad",
            }))}
          />
        </div>
      )}
    </Card>
  )
}

/** The TLS endpoints this guardian probes: how many negotiate post-quantum key exchange, and which fail. */
export function EndpointsCard({ endpoints, pending, error }: { endpoints: ApiEndpoint[]; pending: boolean; error: Error | null }) {
  const count = (o: ApiEndpoint["outcome"]) => endpoints.filter((e) => e.outcome === o).length
  const failing = endpoints.filter((e) => e.outcome === "fails")
  const probed = endpoints.length - count(null)
  const parts: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: "holds", label: OUTCOME_LABEL.holds, value: count("holds"), tone: "ok" },
    { key: "fails", label: OUTCOME_LABEL.fails, value: failing.length, tone: "bad" },
    { key: "unreachable", label: OUTCOME_LABEL.unreachable, value: count("unreachable"), tone: "warn" },
    ...(count(null) ? [{ key: "new", label: "Pending", value: count(null), tone: "muted" as const }] : []),
  ]
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="TLS endpoints" meta="Probed every 6 hours" action={<PanelLink href="/discover/endpoints">Endpoints</PanelLink>} />
      {pending ? (
        <Loading label="Loading endpoints…" lines={4} className="p-4" />
      ) : error ? (
        <p className="p-4 text-sm text-muted-foreground">{error.message}</p>
      ) : endpoints.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No endpoint is watched yet.</p>
      ) : (
        <div className="flex flex-col gap-4 p-4">
          <KeyFigure value={count("holds")} note={`of ${probed} probed ${count("holds") === 1 ? "negotiates" : "negotiate"} post-quantum key exchange`} />
          <MixBar label={parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")} parts={parts} />
          <MixLegend parts={parts} />
          {failing.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Failing: <span className="font-mono wrap-anywhere">{failing.slice(0, 3).map(endpointName).join(", ")}</span>
              {failing.length > 3 && ` and ${failing.length - 3} more`}
            </p>
          )}
        </div>
      )}
    </Card>
  )
}
