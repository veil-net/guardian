"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Algorithm, ClassMark } from "@/components/console/class-mark"
import { endpointName, isPqcKey, OUTCOME_LABEL, OUTCOME_TONE } from "@/components/console/certificates/vocabulary"
import { InfoTip } from "@/components/console/info-tip"
import { algorithmsOf } from "@/components/console/inventory/algorithms"
import { safePct, TrendChart } from "@/components/console/inventory/charts"
import { WhoMustChange } from "@/components/console/inventory/connections"
import {
  CRITICAL_WHY,
  cryptographicPairs,
  inventoryHref,
  kexClass,
  keyExchangeLabel,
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
  FigureList,
  KeyFigure,
  linkText,
  Loading,
  MixBar,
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
import type { ApiCertificate, ApiEndpoint, InventoryBlocker, InventoryRisk } from "@/lib/guardian/api-types"
import { ago, pct, plural } from "@/lib/guardian/format"
import { riskTone, type Tone } from "@/lib/guardian/tone"
import { ReadError } from "@/components/console/states"
import { NoMatch } from "@/components/console/data-toolbar"

/**
 * Discover's overview, panel by panel: readiness and its trend, coverage,
 * remediation, protocols and groups, the top exposures, what changed, and the
 * certificates and endpoints this guardian holds. Each panel leads to the page
 * that lists what it counts. Every figure is the page's colour; the marks, the
 * bars and the badges carry the levels.
 */

/** The tiers in severity order, as every bar and legend draws them: worst first, then safe, then what was not assessed and what uses no cryptography. */
const MIX: InventoryRisk[] = ["critical", "high", "medium", "safe", "unassessed", "none"]


/** The inventory over `scope`, narrowed as `p` says. */
const toInventory = (scope: DiscoverScope, p: Partial<InventoryParams> = {}) =>
  inventoryHref({ realm: scope.realm, window: scope.window, policy: scope.policy, ...p })

function PanelLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={cn(linkText, "inline-flex items-center gap-1 text-xs font-medium")}>
      {children}
    </Link>
  )
}

/** A summary card's name: small, over its figure, with a note at its end. */
function CardLabel({ id, children, end }: { id: string; children: React.ReactNode; end?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <h2 id={id} className="flex items-center gap-1.5 text-xs font-medium text-foreground/60">
        {children}
      </h2>
      {end && <span className="ml-auto text-xs text-muted-foreground">{end}</span>}
    </div>
  )
}

/** A card's headline: the figure in the page's colour, its context after it. */
function Headline({ value, context }: { value: React.ReactNode; context: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
      <span className="text-sm text-muted-foreground">{context}</span>
    </div>
  )
}

/** A legend read as a list: each part's mark, its word and its count at the end; a part may lead to its rows. */
function Legend({
  parts,
  label,
  columns = 1,
}: {
  parts: { key: string; word: string; n: number; tone: Tone; href?: string }[]
  label: string
  columns?: 1 | 2
}) {
  return (
    <ul aria-label={label} className={cn("grid gap-x-6 gap-y-2 text-xs", columns === 2 && "grid-cols-2")}>
      {parts.map((p) => {
        const body = (
          <>
            <StatusDot tone={p.tone} className="size-2" />
            <span className="text-foreground/60">{p.word}</span>{" "}
            <b className="ml-auto font-semibold tabular-nums">{p.n}</b>
          </>
        )
        return (
          <li key={p.key} className="flex min-w-0">
            {p.href ? (
              <Link href={p.href} className="group flex flex-1 items-center gap-2 underline-offset-4 outline-none hover:underline focus-visible:underline">
                {body}
              </Link>
            ) : (
              <span className="flex flex-1 items-center gap-2">{body}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** The share quantum-safe, the risk mix, and each tier leading to its pairs. */
export function ReadinessCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const id = React.useId()
  const s = inv.summary
  const n: Record<InventoryRisk, number> = { critical: s.critical, high: s.high, medium: s.medium, safe: s.safe, unassessed: s.unassessed, none: s.none }
  const cryptographic = cryptographicPairs(s)
  return (
    <Card className="flex-1 gap-3 px-5">
      <CardLabel id={id}>
        Quantum readiness
        <InfoTip label="About the risk tiers">
          Critical: exposed now. {CRITICAL_WHY} High: classical key exchange, exposed to harvest now, decrypt later. Medium: post-quantum, but not FIPS 203. Not assessed is
          never counted as quantum-safe. Pairs with no cryptography, such as ICMP or DNS, are excluded from the share.
        </InfoTip>
      </CardLabel>
      <Headline value={`${pct(s.safe, cryptographic)}%`} context={`${s.safe} of ${plural(cryptographic, "cryptographic pair")}`} />
      <MixBar
        label={`Risk mix: ${MIX.map((r) => `${n[r]} ${RISK_SHORT[r].toLowerCase()}`).join(", ")}`}
        parts={MIX.map((r) => ({ key: r, value: n[r], tone: riskTone[r] }))}
      />
      <Legend
        label="Pairs by risk"
        columns={2}
        parts={MIX.map((r) => ({ key: r, word: RISK_SHORT[r], n: n[r], tone: riskTone[r], href: toInventory(scope, { risk: [r] }) }))}
      />
    </Card>
  )
}

/** The share quantum-safe by day, and how far it moved in the window. */
export function TrendCard({ inv }: { inv: ScopedInventory }) {
  const id = React.useId()
  const points = inv.trend.map(safePct).filter((x): x is number => x !== null)
  const moved = points.length > 1 ? points.at(-1)! - points[0] : null
  return (
    <Card className="flex-1 gap-3 px-5">
      <CardLabel
        id={id}
        end={
          moved !== null && (
            <span className="font-mono">
              {moved >= 0 ? "+" : "−"}
              {Math.abs(moved)} pts over {WINDOW_WORDS[inv.window]}
            </span>
          )
        }
      >
        Quantum-safe share by day
      </CardLabel>
      <TrendChart trend={inv.trend} />
    </Card>
  )
}

/** Which nodes report, which were asked and are not reporting, and which do not observe. */
export function CoverageCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const id = React.useId()
  const { machines, observing, reporting, lastRecordAt } = inv.coverage
  const off = machines - observing
  const silent = Math.max(0, observing - reporting)
  const gaps = [off && `${off} not observing`, silent && `${silent} not reporting`].filter(Boolean).join(", ")
  const coverage = off && !silent ? "not-observing" : silent && !off ? "silent" : "all"
  const parts: { key: string; word: string; n: number; tone: Tone }[] = [
    { key: "reporting", word: "Reporting", n: reporting, tone: "ok" },
    { key: "silent", word: "Not reporting", n: silent, tone: "default" },
    { key: "off", word: "Not observing", n: off, tone: "muted" },
  ]
  return (
    <Card className="flex-1 gap-3 px-5">
      <CardLabel id={id} end={lastRecordAt ? `Last record ${ago(lastRecordAt)}` : "No records yet"}>
        Coverage
        <InfoTip label="About coverage">
          Covers traffic observed in transit by nodes with the observer enabled. Data at rest is out of scope.
        </InfoTip>
      </CardLabel>
      <Headline value={reporting} context={`of ${plural(machines, "node")} reporting`} />
      <MixBar label={parts.map((p) => `${p.n} ${p.word.toLowerCase()}`).join(", ")} parts={parts.map((p) => ({ key: p.key, value: p.n, tone: p.tone }))} />
      <Legend label="Nodes by coverage" parts={parts} />
      <div className="mt-auto">
        <PanelLink href={toInventory(scope, { tab: "observers", coverage })}>
          {gaps || "View observers"}
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </PanelLink>
      </div>
    </Card>
  )
}

/**
 * Of the pairs at risk, which side must change: the server, the client, a
 * protocol to replace (shown where there is one), or undetermined; and those a
 * client update fixes.
 */
export function WhoMustChangeCard({ inv, scope }: { inv: ScopedInventory; scope: DiscoverScope }) {
  const s = inv.summary
  const atRisk = s.critical + s.high
  // From the summary, which counts every pair, not the 1,000 a realm lists.
  const unclear = s.blockedUnclear
  const ready = s.serverReady
  // A side is not a level: its bar is neutral, whichever side it is.
  const bar = (key: InventoryBlocker, value: number) => ({
    key,
    name: WHO_LABEL[key],
    label: (
      <Link href={toInventory(scope, { blocker: [key] })} className="underline-offset-4 outline-none hover:underline focus-visible:underline">
        {WHO_LABEL[key]}
      </Link>
    ),
    value,
    of: atRisk,
    tone: "muted" as const,
  })
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="Remediation" meta={`${plural(atRisk, "pair")} at risk`} />
      {atRisk === 0 ? (
        <NoMatch className="py-6">No pairs at critical or high risk.</NoMatch>
      ) : (
        <>
          <BarList
            label="Remediation"
            className="p-4 text-sm"
            labelClassName="w-28"
            bars={[
              bar("server", s.blockedByServer),
              bar("client", s.blockedByClient),
              ...(s.blockedByProtocol ? [bar("replace", s.blockedByProtocol)] : []),
              bar("unclear", unclear),
            ]}
          />
          {ready > 0 && (
            <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3 text-xs">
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
  const groups = new Map<string, { label: string; total: number; safe: number }>()
  // Only what uses cryptography: there is nothing quantum-safe to count in the rest.
  for (const s of inv.services.filter((x) => x.risk !== "none")) {
    const p = protocolGroup(s)
    const g = groups.get(p.key) ?? { label: p.label, total: 0, safe: 0 }
    g.total += 1
    if (s.risk === "safe") g.safe += 1
    groups.set(p.key, g)
  }
  const rows = [...groups.entries()].sort((a, b) => b[1].total - a[1].total || a[1].label.localeCompare(b[1].label))
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="By protocol" meta="Quantum-safe of total" />
      <BarList
        label="Quantum-safe pairs by protocol"
        className="p-4 text-sm"
        labelClassName="w-20"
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
          figure: <span className="text-xs">{`${g.safe} / ${g.total}`}</span>,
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
        <NoMatch className="py-6">No key exchange was negotiated in this window.</NoMatch>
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
                <TableCell className={cn(tableCell, "text-right font-semibold tabular-nums")}>{a.pairs}</TableCell>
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
        <NoMatch className="py-6">No pairs at critical or high risk.</NoMatch>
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
                    {s.blocker && (
                      <span className="text-xs">
                        <span className="text-muted-foreground">Remediation</span> {WHO_LABEL[s.blocker]}
                      </span>
                    )}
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
                <TableHead className={cn(tableHead, "w-48")}>Key exchange</TableHead>
                <TableHead className={cn(tableHead, "w-80")}>Risk</TableHead>
                <TableHead className={cn(tableHead, "w-32")}>Remediation</TableHead>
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
                        className="block max-w-80 font-mono font-medium"
                      >
                        {serviceName(s)}
                      </RowOpenButton>
                      <span className="text-xs text-muted-foreground">{sub(s)}</span>
                    </TableCell>
                    <TableCell className={cn(tableCell, "whitespace-normal")}>
                      <Algorithm stack name={keyExchangeLabel(s)} cls={kexClass(s)} muted={!kexClass(s)} />
                    </TableCell>
                    <TableCell className={cn(tableCell, "whitespace-normal")}>
                      <span className="flex items-center gap-2.5">
                        <RiskBadge risk={s.risk} short className="shrink-0" />
                        <span className="truncate text-xs text-muted-foreground" title={s.riskReason}>
                          {s.riskReason}
                        </span>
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
export const shortDay = (iso: string) => {
  const d = new Date(iso)
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`
}

/** The changes a window holds, as Discover says them: what became safe, what regressed, what went quiet. */
export const CHANGE_WORD = {
  safe: { label: "Became quantum-safe", tone: "ok" as const },
  regressed: { label: "Regressed: now at risk", tone: "bad" as const },
  gone: { label: "No longer observed", tone: "muted" as const },
}

/** Every change in the window, newest first, each with its kind. */
export function changesOf(inv: ScopedInventory) {
  const { becameSafe, regressed, noLongerObserved } = inv.changes
  return [
    ...becameSafe.map((c) => ({ c, kind: "safe" as const })),
    ...regressed.map((c) => ({ c, kind: "regressed" as const })),
    ...noLongerObserved.map((c) => ({ c, kind: "gone" as const })),
  ].sort((a, b) => b.c.at.localeCompare(a.c.at))
}

/** One change: its mark, the pair and its application, what happened, and when. `said` replaces the words. */
export function ChangeRow({ c, kind, said }: { c: ScopedChange; kind: keyof typeof CHANGE_WORD; said?: string }) {
  return (
    <li className="flex items-start gap-2.5 px-4 py-2.5 text-sm">
      <StatusDot tone={CHANGE_WORD[kind].tone} className="mt-1.5 size-2" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-mono text-xs" title={`${serviceName(c)} · ${c.application ?? "unidentified"}`}>
          {serviceName(c)} · {c.application ?? "unidentified"}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-foreground/60">
          {said ?? CHANGE_WORD[kind].label}
          {kind === "regressed" && (
            <InfoTip label="About this change">
              At risk since {shortDay(c.at)}. Possible downgrade: check the server and any intermediary.
            </InfoTip>
          )}
          {kind === "gone" && (
            <InfoTip label="About pairs no longer observed">
              Last seen more than a day ago. A pair no longer observed is not counted as quantum-safe.
            </InfoTip>
          )}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{kind === "gone" ? `Since ${shortDay(c.at)}` : shortDay(c.at)}</span>
    </li>
  )
}

const CHANGES = 4

/** What changed in the window: newly safe, regressed, and what went quiet, which is never counted as safe. */
export function ChangesCard({ inv }: { inv: ScopedInventory }) {
  const { becameSafe, regressed, noLongerObserved } = inv.changes
  const rows = changesOf(inv).slice(0, CHANGES)
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title={`Changes in ${WINDOW_WORDS[inv.window]}`} />
      {/* Bottom-aligned, so the figures stay level when a label takes two lines. */}
      <FigureList
        className="items-end border-b p-4"
        figures={[
          { label: "Became safe", value: becameSafe.length, tone: "ok" },
          { label: "Regressed", value: regressed.length, tone: "bad" },
          { label: "No longer observed", value: noLongerObserved.length, tone: "muted" },
        ]}
      />
      {rows.length === 0 ? (
        <NoMatch className="py-6">No changes in this window.</NoMatch>
      ) : (
        <ul className="divide-y">
          {rows.map(({ c, kind }) => (
            <ChangeRow key={`${kind}${c.key}`} c={c} kind={kind} />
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
        <ReadError title="Certificates could not be loaded" error={error} />
      ) : live.length === 0 ? (
        <NoMatch className="py-6">No valid certificates yet.</NoMatch>
      ) : (
        <div className="flex flex-col gap-4 p-4">
          <KeyFigure value={pqc} note={`of ${plural(live.length, "valid certificate")} ${pqc === 1 ? "uses" : "use"} ML-DSA keys`} />
          <BarList
            label="Valid certificates by key algorithm"
            labelClassName="w-28 font-mono"
            bars={rows.map(([alg, n]) => ({ key: alg, name: alg, value: n, of: live.length, tone: isPqcKey(alg) ? "ok" : "warn" }))}
          />
        </div>
      )}
    </Card>
  )
}

/** The probes' outcomes in severity order, with what has not been probed yet. */
export function endpointParts(endpoints: ApiEndpoint[]) {
  const count = (o: ApiEndpoint["outcome"]) => endpoints.filter((e) => e.outcome === o).length
  return [
    { key: "holds", word: OUTCOME_LABEL.holds, n: count("holds"), tone: OUTCOME_TONE.holds },
    { key: "fails", word: OUTCOME_LABEL.fails, n: count("fails"), tone: OUTCOME_TONE.fails },
    { key: "unreachable", word: OUTCOME_LABEL.unreachable, n: count("unreachable"), tone: OUTCOME_TONE.unreachable },
    ...(count(null) ? [{ key: "new", word: "Pending", n: count(null), tone: "muted" as const }] : []),
  ]
}

const FAILING = 3

/** The TLS endpoints this guardian probes: how many negotiate post-quantum key exchange, and which fail. */
export function EndpointsCard({ endpoints, pending, error }: { endpoints: ApiEndpoint[]; pending: boolean; error: Error | null }) {
  const parts = endpointParts(endpoints)
  const failing = endpoints.filter((e) => e.outcome === "fails")
  const passing = parts[0].n
  const probed = endpoints.filter((e) => e.outcome !== null).length
  return (
    <Card className="flex-1 gap-0 py-0">
      <PanelHeader title="TLS endpoints" meta="Probed every 6 hours" action={<PanelLink href="/discover/endpoints">Endpoints</PanelLink>} />
      {pending ? (
        <Loading label="Loading endpoints…" lines={4} className="p-4" />
      ) : error ? (
        <ReadError title="TLS endpoints could not be loaded" error={error} />
      ) : endpoints.length === 0 ? (
        <NoMatch className="py-6">No endpoint is watched yet.</NoMatch>
      ) : (
        <div className="flex flex-col gap-3 p-4">
          <KeyFigure value={passing} note={`of ${probed} probed ${passing === 1 ? "negotiates" : "negotiate"} post-quantum key exchange`} />
          <MixBar
            label={parts.map((p) => `${p.n} ${p.word.toLowerCase()}`).join(", ")}
            parts={parts.map((p) => ({ key: p.key, value: p.n, tone: p.tone }))}
          />
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {parts.map((p) => (
              <li key={p.key} className="flex items-center gap-1.5">
                <StatusDot tone={p.tone} className="size-2" />
                {p.word} <b className="font-semibold tabular-nums">{p.n}</b>
              </li>
            ))}
          </ul>
          {failing.length > 0 && (
            <ul aria-label="Failing endpoints" className="flex flex-col gap-1.5 font-mono text-xs">
              {failing.slice(0, FAILING).map((e) => (
                <li key={e.id} className="wrap-anywhere">
                  {endpointName(e)}
                </li>
              ))}
              {failing.length > FAILING && <li className="font-sans text-muted-foreground">and {failing.length - FAILING} more</li>}
            </ul>
          )}
        </div>
      )}
    </Card>
  )
}
