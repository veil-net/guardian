"use client"

/**
 * Protect's overview, panel by panel: the network map, node reachability, the
 * last hour, the fleet's services, the nodes needing attention,
 * the latest control activity, and this guardian's own realm credential,
 * renewals and health. Every figure is a read the console already makes; each
 * panel leads to the page that lists what it counts.
 */
import * as React from "react"
import Link from "next/link"
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, XAxis } from "recharts"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { InfoTip } from "@/components/console/info-tip"
import { LineSwatch, SeriesChart } from "@/components/console/node-telemetry/charts"
import {
  BarList,
  FactList,
  FigureList,
  linkText,
  Loading,
  Meter,
  PanelHeader,
  softBadge,
  StatusDot,
} from "@/components/console/primitives"
import { careOf, CredentialMeter, machinesHref, REACH_ORDER, REACH_WORD } from "@/components/console/protect/vocabulary"
import { ACTION, detailOf, OUTCOME } from "@/components/console/realm-control"
import { useConflux } from "@/hooks/use-conflux"
import { useLatestControlEvents } from "@/hooks/use-control"
import { useConsole, type NodeView, type RealmView } from "@/hooks/use-console"
import type { ApiMetricChart, ApiRealmHour } from "@/lib/guardian/api-types"
import { ago, ftime, plural, tierLabel } from "@/lib/guardian/format"
import { timeLeftTone, timeLeftWord, toneBadge, toneText, type Tone } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"

export const realmHref = (id: string) => `/protect/realms/${encodeURIComponent(id)}`

type Reading = { n: NodeView; t: NodeTelemetry }

/** A node on the map: its tone, from its credential, its block and whether it is reporting. */
function chipTone({ n, t }: Reading): Tone {
  if (n.block || n.days < 0) return "bad"
  if (n.days <= 7) return "warn"
  return t.silent ? "muted" : "ok"
}

/** What a chip's tone means, for the legend and a screen reader. */
const CHIP_WORD: Record<Tone, string> = {
  ok: "connected",
  muted: "not reporting",
  warn: "credential expires within 7 days",
  bad: "credential expired or node blocked",
  default: "",
}

/** How many nodes a realm's box names before it says how many more. */
const CHIPS = 18

/**
 * One realm on the map: its name leading to its page, its range, a chip for
 * each active node (which opens it), and how many are connected.
 */
export function RealmBox({ r, readings, className }: { r: RealmView; readings: Reading[]; className?: string }) {
  const g = useConsole()
  const active = readings.filter(({ n }) => !n.revoked)
  const revoked = readings.length - active.length
  const connected = active.filter(({ t }) => !t.silent).length
  const relay = active.reduce((sum, { t }) => sum + (t.silent ? 0 : t.relay), 0)
  return (
    <div className={cn("flex min-w-0 flex-col gap-2 border bg-card p-3", className)}>
      <div className="flex min-w-0 items-center gap-2">
        <Link href={realmHref(r.id)} className="truncate font-semibold underline-offset-4 outline-none hover:underline focus-visible:underline">
          {r.isRoot ? "guardian" : r.name}
        </Link>
        {r.isRoot && (
          <Badge variant="secondary" className={softBadge}>
            Genesis
          </Badge>
        )}
        <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{r.cidr}</span>
      </div>
      {active.length > 0 ? (
        <ul aria-label={`Nodes in ${r.label}`} className="flex flex-wrap gap-1">
          {active.slice(0, CHIPS).map((x) => (
            <li key={x.n.id}>
              <button
                type="button"
                onClick={() => g.openNode(x.n.id)}
                className="inline-flex h-6 items-center gap-1.5 bg-muted px-1.5 font-mono text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                <StatusDot tone={chipTone(x)} className="size-2" />
                <span className="sr-only">Open </span>
                {x.n.name}
                <span className="sr-only">, {CHIP_WORD[chipTone(x)]}</span>
              </button>
            </li>
          ))}
          {active.length > CHIPS && (
            <li>
              <Link href={machinesHref({ realm: r.id })} className={cn(linkText, "inline-flex h-6 items-center px-1 text-xs")}>
                {active.length - CHIPS} more
              </Link>
            </li>
          )}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No nodes commissioned.</p>
      )}
      <p className="text-xs text-muted-foreground">
        {connected} of {active.length} connected
        {revoked > 0 && ` · ${revoked} revoked`}
        {r.isRoot && relay > 0 && ` · relaying ${plural(relay, "circuit")}`}
      </p>
      {!r.isRoot && r.tone !== "default" && (
        <p className={cn("text-xs", toneText[r.tone])}>
          {r.days < 0 ? `Delegation expired ${plural(-r.days, "day")} ago` : `Delegation: ${plural(r.days, "day")} left`}
        </p>
      )}
    </div>
  )
}

/** The map's key: what each chip's dot says. */
export function MapLegend() {
  return (
    <ul aria-label="Map legend" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {(["ok", "muted", "warn", "bad"] as const).map((tone) => (
        <li key={tone} className="flex items-center gap-1.5">
          <StatusDot tone={tone} className="size-2" />
          {CHIP_WORD[tone].charAt(0).toUpperCase() + CHIP_WORD[tone].slice(1)}
        </li>
      ))}
    </ul>
  )
}

/** The guardian realm over its sub-realms, each with its nodes. */
export function NetworkMap({ className }: { className?: string }) {
  const g = useConsole()
  const readings = (realmId: string) => g.nodes.filter((n) => n.realm === realmId).map(g.nodeView).map((n) => ({ n, t: g.telemetryOf(n) }))
  const root = g.realms.find((r) => r.depth === 0)
  const subs = g.realms.filter((r) => r.depth > 0)
  return (
    <Card className={cn("@container min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Network map"
        meta="Realms and their nodes"
        action={
          <Link href="/protect/realms" className={linkText}>
            Realms
          </Link>
        }
      />
      <div className="flex flex-col gap-4 p-4">
        <div className="flex flex-col">
          {root && <RealmBox r={g.realmView(root)} readings={readings(root.id)} className="mx-auto w-full max-w-md" />}
          {subs.length > 0 && (
            <>
              <div aria-hidden className="mx-auto h-4 w-px bg-border" />
              <ul className="grid gap-3 border-t border-dashed pt-4 @xl:grid-cols-2 @4xl:grid-cols-3">
                {subs.map((r) => (
                  <li key={r.id} className="flex min-w-0">
                    <RealmBox r={g.realmView(r)} readings={readings(r.id)} className="flex-1" />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <MapLegend />
      </div>
    </Card>
  )
}

/** How the reporting nodes are reached now, the relayed ones by name, and what the overlay carries. */
export function ReachCard({
  readings,
  title = "Node reachability",
  figures = true,
  className,
}: {
  readings: Reading[]
  title?: string
  /** The overlay's MTU and the networks it serves, under the bars: off where the page already says them. */
  figures?: boolean
  className?: string
}) {
  const live = readings.flatMap(({ n, t }) => (t.silent ? [] : [{ n, t }]))
  const count = (reach: string) => live.filter(({ t }) => t.reach === reach).length
  const relayed = live.filter(({ t }) => t.reach === "symmetric NAT").map(({ n }) => n.name)
  // A genesis node carries a sub-realm's circuits without being able to read them.
  const relaying = live.filter(({ t }) => t.relay > 0).sort((x, y) => y.t.relay - x.t.relay)
  const most = Math.max(1, ...relaying.map(({ t }) => t.relay))
  const mtus = live.flatMap(({ t }) => (t.mtu === null ? [] : [t.mtu]))
  const serving = live.filter(({ t }) => t.routes > 0)
  const served = serving.reduce((sum, { t }) => sum + t.routes, 0)
  const tones: Record<string, Tone> = { public: "ok", "cone NAT": "ok", "symmetric NAT": "warn", unknown: "muted" }

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            {title}
            <InfoTip label="About reachability">
              Reachability as each node reports it. A node behind a symmetric NAT is reached through a genesis relay,
              which forwards its traffic without being able to decrypt it.
            </InfoTip>
          </span>
        }
        meta={`${live.length} reporting`}
      />
      <div className="flex flex-1 flex-col gap-3 p-4">
        <BarList
          label="Nodes by reachability"
          labelClassName="w-28"
          bars={REACH_ORDER.filter((reach) => reach !== "unknown" || count(reach) > 0).map((reach) => ({
            key: reach,
            name: REACH_WORD[reach],
            value: count(reach),
            of: live.length,
            tone: tones[reach],
          }))}
        />
        {relayed.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Relayed:{" "}
            {relayed.map((name, i) => (
              <span key={name} className="font-mono whitespace-nowrap text-foreground">
                {name}
                {i < relayed.length - 1 ? ", " : ""}
              </span>
            ))}
          </p>
        )}
        {relaying.length > 0 && (
          <div className="mt-1 flex flex-col gap-2 border-t pt-3">
            <span className="text-xs font-medium text-muted-foreground">Active relay circuits</span>
            <BarList
              label="Relay circuits per node"
              labelClassName="w-28 font-mono"
              bars={relaying.map(({ n, t }) => ({ key: n.id, name: n.name, value: t.relay, of: most, tone: "default" }))}
            />
          </div>
        )}
      </div>
      {figures && (
      <FigureList
        className="grid-cols-2 border-t px-4 py-3"
        figures={[
          {
            label: "Overlay MTU",
            value: mtus.length ? (Math.min(...mtus) === Math.max(...mtus) ? Math.min(...mtus) : `${Math.min(...mtus)}–${Math.max(...mtus)}`) : "—",
          },
          { label: "Networks served", value: served, note: served ? `on ${plural(serving.length, "node")}` : undefined },
        ]}
      />
      )}
    </Card>
  )
}

/** A figure's last hour, as a line under it: no axes, the words for a screen reader. */
export function Sparkline({ points, label }: { points: [number, number][]; label: string }) {
  if (points.length < 2) return null
  const data = points.map(([t, v]) => ({ t, v }))
  return (
    <div role="img" aria-label={label}>
      <ChartContainer config={{ v: { label, color: "var(--sidebar-primary)" } }} className="aspect-auto h-6 w-full">
        <LineChart data={data} margin={{ top: 2, bottom: 2, left: 0, right: 0 }}>
          <Line dataKey="v" type="linear" stroke="var(--sidebar-primary)" strokeWidth={2} dot={false} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
    </div>
  )
}

/**
 * The last hour of connections and relay circuits, from Prometheus, summed
 * across the nodes it covers. Drawn with the node sheet's chart, so the
 * overlay's line and a node's read the same way.
 */
export function HourCard({
  hour,
  pending,
  meta,
  className,
}: {
  hour: ApiRealmHour | undefined
  pending: boolean
  meta: string
  className?: string
}) {
  const chart: ApiMetricChart | null =
    hour?.prometheus === "ok" && hour.connections && hour.relay
      ? {
          id: "hour",
          group: "Connectivity",
          title: "Last hour",
          unit: "count",
          series: [
            { key: "connections", label: "Connections", points: hour.connections },
            { key: "relay", label: "Relay circuits", points: hour.relay },
          ],
          breakdown: null,
        }
      : null

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Last hour"
        meta={meta}
        action={
          chart && (
            <span className="flex flex-wrap gap-3 text-xs text-muted-foreground">
              {chart.series.map((s, i) => (
                <span key={s.key} className="flex items-center gap-1.5">
                  <LineSwatch dashed={i === 1} />
                  {s.label} <b className="font-mono font-medium text-foreground">{s.points.at(-1)?.[1] ?? "—"}</b>
                </span>
              ))}
            </span>
          )
        }
      />
      <div className="p-4">
        {chart && hour?.start !== undefined && hour.end !== undefined ? (
          <SeriesChart chart={chart} start={hour.start} end={hour.end} className="h-44" />
        ) : pending ? (
          <Loading label="Querying Prometheus…" lines={3} />
        ) : (
          <p className="text-xs text-muted-foreground">
            {hour?.prometheus === "none"
              ? "No metrics store is configured on this deployment."
              : "Prometheus is unreachable."}
          </p>
        )}
      </div>
    </Card>
  )
}

/** One line of a list panel: its dot, what it is, and a muted line under it. */
function StatusRow({ tone, label, title, note }: { tone: Tone; label: string; title: React.ReactNode; note: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 border-b px-4 py-3 last:border-b-0">
      <StatusDot tone={tone} label={label} className="mt-1.5 size-2" />
      <span className="flex min-w-0 flex-col">
        <span className="text-sm">{title}</span>
        <span className="text-xs text-muted-foreground">{note}</span>
      </span>
    </li>
  )
}

/** What the fleet runs and what reads it: conflux, in-band telemetry, the metrics store and console control. */
export function StackCard({ className }: { className?: string }) {
  const g = useConsole()
  const conflux = useConflux()
  const c = conflux.data
  const running = g.realms.filter((r) => g.inBandOf(r.id).state === "running").length
  const exporting = g.active.filter((n) => n.exports).length

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Fleet services"
        action={
          <Link href="/deployment" className={linkText}>
            Stack
          </Link>
        }
      />
      <ul>
        <StatusRow
          tone={!c ? "muted" : c.status.lastError ? "bad" : c.tag ? "ok" : "muted"}
          label={!c ? "Unknown" : c.status.lastError ? "Failing" : c.tag ? "Served" : "None"}
          title={
            <>
              conflux <span className="font-mono">{c?.tag ?? "—"}</span>
              {c?.channel && <span className="text-muted-foreground"> · {c.channel}</span>}
            </>
          }
          note={
            conflux.isPending
              ? "Loading…"
              : c
                ? c.status.lastError
                  ? `Update failed: ${c.status.lastError}`
                  : `${plural(c.binaries.length, "build")} served · updates ${c.status.updates ? "on" : "off"}`
                : (conflux.error?.message ?? "Unavailable")
          }
        />
        <StatusRow
          tone={running === g.realms.length ? "ok" : running ? "warn" : "muted"}
          label={running === g.realms.length ? "Running" : running ? "Partially running" : "Off"}
          title="In-band telemetry"
          note={
            running === g.realms.length
              ? `Admin node answering in ${g.realms.length === 1 ? "the realm" : `all ${g.realms.length} realms`}`
              : `Admin node answering in ${running} of ${plural(g.realms.length, "realm")}`
          }
        />
        <StatusRow
          tone={g.store === "ok" ? "ok" : g.store === "down" ? "bad" : "muted"}
          label={g.store === "ok" ? "Up" : g.store === "down" ? "Down" : "None"}
          title="Telemetry store"
          note={
            g.store === "ok"
              ? `${exporting} of ${plural(g.active.length, "node")} exporting`
              : g.store === "down"
                ? "Prometheus is unreachable; history is unavailable"
                : "No store configured; in-band telemetry only"
          }
        />
        <StatusRow
          tone={g.cliControl ? "default" : "ok"}
          label={g.cliControl ? "Off" : "On"}
          title="Control from the console"
          note={g.cliControl ? "Off; operators use the conflux CLI with a control credential" : "Block, compartments and networks"}
        />
      </ul>
    </Card>
  )
}

/** How many a summary lists before it leads to the rest. */
const CARE_LISTED = 6

/** The nodes needing attention: an expired or soon-expiring credential, a block, no reports, no export. */
export function CareCard({ className }: { className?: string }) {
  const g = useConsole()
  const rows = g.active
    .map(g.nodeView)
    .map((n) => ({ n, t: g.telemetryOf(n) }))
    .flatMap((r) => {
      const care = careOf(r)
      return care ? [{ ...r, care }] : []
    })
    .sort((a, b) => a.care.rank - b.care.rank || a.n.days - b.n.days)

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Nodes needing attention"
        meta={rows.length ? rows.length : undefined}
        action={
          <Link href="/protect/nodes" className={linkText}>
            All nodes
          </Link>
        }
      />
      {rows.length ? (
        <ul aria-label="Nodes needing attention">
          {rows.slice(0, CARE_LISTED).map(({ n, care }) => (
            <li key={n.id} className="border-b last:border-b-0">
              <button
                type="button"
                onClick={() => g.openNode(n.id)}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left outline-none hover:bg-muted/50 focus-visible:bg-muted"
              >
                <StatusDot tone={care.tone} className="size-2 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    <span className="sr-only">Open </span>
                    <b className="font-mono font-medium">{n.name}</b> <span className="text-muted-foreground">· {n.realmName}</span>
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{care.why}</span>
                </span>
                {care.rank === 4 ? (
                  <Badge variant="outline" className={toneBadge.muted}>
                    No export
                  </Badge>
                ) : (
                  <CredentialMeter n={n} className="w-36 shrink-0 max-sm:w-24" />
                )}
              </button>
            </li>
          ))}
          {rows.length > CARE_LISTED && (
            <li className="px-4 py-2.5">
              <Link href={machinesHref({ filter: "expiring" })} className={linkText}>
                {rows.length - CARE_LISTED} more
              </Link>
            </li>
          )}
        </ul>
      ) : (
        <p className="flex items-center gap-2.5 px-4 py-3 text-sm text-muted-foreground">
          <StatusDot tone="ok" className="size-2" />
          All nodes are renewing and reporting.
        </p>
      )}
    </Card>
  )
}

/** The latest actions taken on nodes, every realm's, newest first. An auditor's and up. */
export function LatestControlCard({ className }: { className?: string }) {
  const g = useConsole()
  const events = useLatestControlEvents(
    g.realms.map((r) => r.id),
    g.can.audit
  )
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Control activity"
        meta="Newest first"
        action={
          <Link href="/protect/access" className={linkText}>
            Access
          </Link>
        }
      />
      {events.pending ? (
        <Loading label="Loading activity…" lines={3} className="p-4" />
      ) : events.error ? (
        <p className="p-4 text-xs text-muted-foreground">{events.error.message}</p>
      ) : events.data.length === 0 ? (
        <p className="p-4 text-xs text-muted-foreground">No control actions recorded.</p>
      ) : (
        <ol aria-label="Latest control activity">
          {events.data.map((e) => {
            const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
            return (
              <li key={`${e.realmId}:${e.id}`} className="flex flex-col gap-0.5 border-b px-4 py-2.5 last:border-b-0">
                <span className="text-sm">
                  <span className="font-mono">{e.actor}</span> {ACTION[e.action]}
                  {node && (
                    <>
                      {" "}
                      <b className="font-mono font-medium">{node.name}</b>
                    </>
                  )}{" "}
                  · <span className={cn("font-medium", toneText[OUTCOME[e.outcome]])}>{e.outcome}</span>
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {[detailOf(e), ago(e.at)].filter(Boolean).join(" · ")}
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </Card>
  )
}

/**
 * This guardian's own delegation from Traveller, as Protect and the Overview
 * show it: the days left in the page's colour with their level as a badge
 * (`timeLeftTone`: within 30 days is Medium), the meter, and its facts.
 */
export function CredentialCard({ className }: { className?: string }) {
  const g = useConsole()
  const c = g.credential
  const level = timeLeftTone(c.days)
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Realm credential
            <InfoTip label="About the realm credential">
              Renewed automatically with Traveller. If a renewal fails, nodes in this tree continue to renew
              here.
            </InfoTip>
          </span>
        }
        meta={<span className="font-mono">{tierLabel(g.deployment.tier)}</span>}
        action={
          <Link href="/settings" className={cn(linkText, "text-xs font-medium")}>
            Settings
          </Link>
        }
      />
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{Math.abs(c.days)}</span>
          <span className="text-sm text-muted-foreground">
            {/* A cut tree's delegation is in the past: "-7 days until" reads as nonsense. */}
            {c.days < 0 ? `days since it expired on ${c.notAfterLabel}` : `days until ${c.notAfterLabel}`}
          </span>
          <Badge variant="outline" className={cn(toneBadge[level], "ml-auto self-center")}>
            {timeLeftWord(c.days)}
          </Badge>
        </div>
        <Meter value={c.pct} tone={level} label="Realm credential remaining" />
        <FactList
          className="mt-1 border-t pt-3"
          keyClassName="w-24"
          wrap
          facts={[
            { k: "Guardian ID", v: g.deployment.guardianId },
            { k: "Parent", v: g.deployment.parent },
            { k: "pathLen", v: `${g.pathLen} · from the verified chain` },
            g.upstreamOffline
              ? { k: "Last renewal", v: "Offline · the credential has no renewal endpoint" }
              : g.upstreamFailing
                ? {
                    k: "Last renewal",
                    v: g.deployment.lastRenewalAt ? `Failing · last succeeded ${ftime(g.deployment.lastRenewalAt)}` : "Failing · never succeeded",
                    tone: "bad",
                  }
                : g.deployment.lastRenewalAt
                  ? { k: "Last renewal", v: `${ftime(g.deployment.lastRenewalAt)} · OK`, tone: "ok" }
                  : { k: "Last renewal", v: "Not yet due · renews in its last 14 days" },
            { k: "Renews with", v: g.upstreamOffline ? "None · replaced manually with a new credential" : "Traveller · renewalUrl from the credential" },
            ...(g.deployment.severedAt ? [{ k: "Severed at", v: ftime(g.deployment.severedAt) }] : []),
          ]}
        />
      </div>
    </Card>
  )
}

const renewalsChart = {
  renewed: { label: "Renewed", color: "var(--sidebar-primary)" },
  refused: { label: "Refused", color: "var(--destructive)" },
} satisfies ChartConfig

/** The last day of renewals, by hour: renewed and refused stacked. An auditor's and up. */
export function RenewalsCard({ className }: { className?: string }) {
  const g = useConsole()
  const hours = g.renewalsByHour
  // Every six hours, and the latest one labelled "Now".
  const ticks = [0, 6, 12, 18, hours.length - 1].map((i) => hours[i].hour)
  // The hour under the pointer stands out; the rest step back while it is read.
  const [hovered, setHovered] = React.useState<number | null>(null)
  const opacity = (i: number) => (hovered === null || hovered === i ? 1 : 0.45)
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Node renewals
            <InfoTip label="About node renewals">A revoked node appears here as refused renewals; nothing is pushed to the node.</InfoTip>
          </span>
        }
        meta="Last 24 hours, hourly"
        stacked
        action={
          <Link href="/protect/renewals" className={linkText}>
            Renewals
          </Link>
        }
      />
      <div className="flex flex-1 flex-col gap-3 p-4">
        <ul className="flex gap-4 text-xs">
          {(["renewed", "refused"] as const).map((k) => (
            <li key={k} className="flex items-center gap-1.5">
              <span className="size-2" style={{ background: renewalsChart[k].color }} />
              {renewalsChart[k].label} <b className="font-mono font-medium">{k === "renewed" ? g.renewed24 : g.refused24}</b>
            </li>
          ))}
        </ul>
        <ChartContainer config={renewalsChart} className="aspect-auto h-40 w-full">
          <BarChart
            data={hours}
            barCategoryGap={2}
            margin={{ left: 16, right: 12, top: 4, bottom: 0 }}
            onMouseMove={(state) => setHovered(state.activeTooltipIndex == null ? null : Number(state.activeTooltipIndex))}
            onMouseLeave={() => setHovered(null)}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="hour"
              ticks={ticks}
              interval={0}
              tickLine={false}
              axisLine={false}
              tickMargin={6}
              tickFormatter={(v: string) => (v === ticks[ticks.length - 1] ? "Now" : v)}
              className="font-mono"
            />
            <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
            {(["renewed", "refused"] as const).map((k) => (
              <Bar key={k} dataKey={k} stackId="a" fill={`var(--color-${k})`} isAnimationActive={false}>
                {hours.map((h, i) => (
                  <Cell key={h.hour} fillOpacity={opacity(i)} />
                ))}
              </Bar>
            ))}
          </BarChart>
        </ChartContainer>
      </div>
    </Card>
  )
}

/** One dependency as the readiness probe last reported it: up with how long it took, down, or not reported. */
function check(c: { status: string; latencyMs?: number } | undefined): { ver: string; tone: Tone } {
  if (!c) return { ver: "—", tone: "muted" }
  if (c.status !== "up") return { ver: "Down", tone: "bad" }
  return { ver: c.latencyMs === undefined ? "Up" : `${c.latencyMs} ms`, tone: "ok" }
}

/** The services behind this guardian, as `GET /health/ready` last answered, each with what it is for. */
function useHealthServices() {
  const g = useConsole()
  const store = g.store
  const checks = g.health?.checks ?? {}
  const services: { name: string; note: string; ver: string; tone: Tone }[] = [
    { name: "postgres", ...check(checks.database), note: "Realms, nodes, renewal records and sealed keys" },
    { name: "keycloak", ...check(checks.jwks), note: "Authentication: sign-in, MFA and operator roles" },
    {
      name: "anchord",
      ...check(checks.anchord),
      note: g.signerDown ? "Signer · failing, restarting" : "Signer · issues every credential here; hosts no anchor",
    },
    {
      name: "metrics",
      ver: store === "ok" ? "Up" : store === "down" ? "503" : "—",
      note: store === "none" ? "No store configured (supported)" : "Prometheus · OTLP history for every node",
      tone: store === "ok" ? "ok" : store === "down" ? "bad" : "muted",
    },
  ]
  // What the probe itself answered: 200 only when every check is up.
  const answered = !g.health ? "No response" : g.health.status === "up" ? "200" : "503"
  return { services, answered }
}

/** The services as rows: each its mark, its name, what it is for, and how it answered. */
function ServiceRows({ services }: { services: ReturnType<typeof useHealthServices>["services"] }) {
  return (
    <ul>
      {services.map((v) => (
        <li key={v.name} className="flex items-center gap-2.5 border-b px-4 py-2.5 last:border-b-0">
          <StatusDot tone={v.tone} label={v.ver} className="size-2" />
          <span className="w-20 shrink-0 font-mono text-xs">{v.name}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{v.note}</span>
          <span className="font-mono text-xs text-muted-foreground">{v.ver}</span>
        </li>
      ))}
    </ul>
  )
}

/** The stack behind this guardian, as `GET /health/ready` last answered. */
export function HealthCard({ className }: { className?: string }) {
  const { services, answered } = useHealthServices()

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            System health
            <InfoTip label="About system health">The readiness probe reports which services are down, never versions or hostnames.</InfoTip>
          </span>
        }
        meta={<span className="font-mono">GET /health/ready · {answered}</span>}
        stacked
        action={
          <Link href="/deployment" className={linkText}>
            Details
          </Link>
        }
      />
      <ServiceRows services={services} />
    </Card>
  )
}

/**
 * The Overview's platform panel: the services `GET /health/ready` reports, and
 * under them the conflux this guardian serves and how many nodes export
 * telemetry. Its link leads to the stack.
 */
export function PlatformCard({ className }: { className?: string }) {
  const g = useConsole()
  const { services, answered } = useHealthServices()
  const conflux = useConflux().data
  const exporting = g.active.filter((n) => n.exports).length
  const served: Tone = !conflux ? "muted" : conflux.status.lastError ? "bad" : conflux.tag ? "ok" : "muted"
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Platform services"
        meta={<span className="font-mono">GET /health/ready · {answered}</span>}
        action={
          <Link href="/deployment" className={cn(linkText, "text-xs font-medium")}>
            Stack
          </Link>
        }
      />
      <ServiceRows services={services} />
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 border-t px-4 py-3 text-xs">
        <li className="flex items-center gap-1.5">
          <StatusDot tone={served} className="size-2" />
          {conflux ? (
            conflux.status.lastError ? (
              <>conflux update failed</>
            ) : (
              <>
                conflux <span className="font-mono">{conflux.tag ?? "—"}</span> · {plural(conflux.binaries.length, "build")} served
              </>
            )
          ) : (
            "conflux unknown"
          )}
        </li>
        <li className="flex items-center gap-1.5">
          <StatusDot tone={g.store === "ok" ? "ok" : g.store === "down" ? "bad" : "muted"} className="size-2" />
          {g.store === "none" ? "No telemetry store configured" : `${exporting} of ${plural(g.active.length, "node")} exporting telemetry`}
        </li>
      </ul>
    </Card>
  )
}
