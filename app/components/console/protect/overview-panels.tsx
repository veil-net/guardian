"use client"

/**
 * Protect's overview, panel by panel: the network map, how machines reach
 * each other, the last hour, what machines run, the machines that need care,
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
  Loading,
  Meter,
  PanelHeader,
  softBadge,
  StatusDot,
} from "@/components/console/primitives"
import {
  CredentialMeter,
  machinesHref,
  plural,
  REACH_ORDER,
  REACH_WORD,
} from "@/components/console/protect/vocabulary"
import { ACTION, detailOf, OUTCOME } from "@/components/console/realm-control"
import { useConflux } from "@/hooks/use-conflux"
import { useLatestControlEvents } from "@/hooks/use-control"
import { useConsole, type NodeView, type RealmView } from "@/hooks/use-console"
import type { ApiMetricChart, ApiRealmHour } from "@/lib/guardian/api-types"
import { ago, ftime, tierLabel } from "@/lib/guardian/format"
import { toneText, type Tone } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"

export const linkText = "text-sm text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"

export const realmHref = (id: string) => `/protect/realms/${encodeURIComponent(id)}`

type Reading = { n: NodeView; t: NodeTelemetry }

/** A machine on the map: its tone, from its credential, its block and whether it is heard from. */
function chipTone({ n, t }: Reading): Tone {
  if (n.block || n.days < 0) return "bad"
  if (n.days <= 7) return "warn"
  return t.silent ? "muted" : "ok"
}

/** What a chip's tone means, for the legend and a screen reader. */
const CHIP_WORD: Record<Tone, string> = {
  ok: "connected",
  muted: "not heard from",
  warn: "credential within 7 days",
  bad: "credential expired, or blocked",
  default: "",
}

/** How many machines a realm's box names before it says how many more. */
const CHIPS = 18

/**
 * One realm on the map: its name leading to its page, its range, a chip for
 * each active machine (which opens it), and how many are connected.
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
            genesis
          </Badge>
        )}
        <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{r.cidr}</span>
      </div>
      {active.length > 0 ? (
        <ul aria-label={`Machines in ${r.label}`} className="flex flex-wrap gap-1">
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
        <p className="text-xs text-muted-foreground">Nothing commissioned yet.</p>
      )}
      <p className="text-xs text-muted-foreground">
        {connected} of {active.length} connected
        {revoked > 0 && ` · ${revoked} revoked`}
        {r.isRoot && relay > 0 && ` · relaying ${plural(relay, "circuit")}`}
      </p>
      {!r.isRoot && r.tone !== "default" && (
        <p className={cn("text-xs", toneText[r.tone])}>
          Realm credential: {r.days < 0 ? `lapsed ${plural(-r.days, "day")} ago` : plural(r.days, "day")}
        </p>
      )}
    </div>
  )
}

/** The map's key: what each chip's dot says. */
export function MapLegend() {
  return (
    <ul aria-label="Key" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {(["ok", "muted", "warn", "bad"] as const).map((tone) => (
        <li key={tone} className="flex items-center gap-1.5">
          <StatusDot tone={tone} className="size-2" />
          {CHIP_WORD[tone].charAt(0).toUpperCase() + CHIP_WORD[tone].slice(1)}
        </li>
      ))}
    </ul>
  )
}

/** The guardian realm over its sub-realms, each with its machines. */
export function NetworkMap({ className }: { className?: string }) {
  const g = useConsole()
  const readings = (realmId: string) => g.nodes.filter((n) => n.realm === realmId).map(g.nodeView).map((n) => ({ n, t: g.telemetryOf(n) }))
  const root = g.realms.find((r) => r.depth === 0)
  const subs = g.realms.filter((r) => r.depth > 0)
  return (
    <Card className={cn("@container min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Network map"
        meta="Realms and the machines in each"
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

/** How the machines heard from are reached now, the ones relayed by name, and what the overlay carries. */
export function ReachCard({
  readings,
  title = "How machines reach each other",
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
              anchor&apos;s own reading of each machine&apos;s network. Behind a symmetric NAT a machine is met through a
              genesis relay, which carries its traffic without being able to read it.
            </InfoTip>
          </span>
        }
        meta={`${live.length} heard from`}
      />
      <div className="flex flex-1 flex-col gap-3 p-4">
        <BarList
          label="Machines by how they are reached"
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
            <span className="text-xs font-medium text-muted-foreground">Carrying relay circuits now</span>
            <BarList
              label="Relay circuits each machine carries"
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
          { label: "Networks served", value: served, note: served ? `on ${plural(serving.length, "machine")}` : undefined },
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
 * across the machines it covers. Drawn with the machine panel's chart, so the
 * overlay's line and a machine's read the same way.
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
            { key: "connections", label: "connections", points: hour.connections },
            { key: "relay", label: "relay circuits", points: hour.relay },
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
          <Loading label="Reading Prometheus…" lines={3} />
        ) : (
          <p className="text-xs text-muted-foreground">
            {hour?.prometheus === "none"
              ? "No metrics store is configured on this deployment."
              : "Prometheus cannot be reached right now."}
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
        title="What machines run"
        action={
          <Link href="/deployment" className={linkText}>
            Stack
          </Link>
        }
      />
      <ul>
        <StatusRow
          tone={!c ? "muted" : c.status.lastError ? "bad" : c.tag ? "ok" : "muted"}
          label={!c ? "not read" : c.status.lastError ? "failing" : c.tag ? "served" : "none"}
          title={
            <>
              conflux <span className="font-mono">{c?.tag ?? "—"}</span>
              {c?.channel && <span className="text-muted-foreground"> · {c.channel}</span>}
            </>
          }
          note={
            conflux.isPending
              ? "Reading what this guardian serves…"
              : c
                ? c.status.lastError
                  ? `The updater failed: ${c.status.lastError}`
                  : `${plural(c.binaries.length, "build")} served · updates ${c.status.updates ? "on" : "off"}`
                : (conflux.error?.message ?? "Not read")
          }
        />
        <StatusRow
          tone={running === g.realms.length ? "ok" : running ? "warn" : "muted"}
          label={running === g.realms.length ? "running" : running ? "partly running" : "off"}
          title="In-band telemetry"
          note={
            running === g.realms.length
              ? `Admin node answering in ${g.realms.length === 1 ? "the realm" : `all ${g.realms.length} realms`}`
              : `Admin node answering in ${running} of ${plural(g.realms.length, "realm")}`
          }
        />
        <StatusRow
          tone={g.store === "ok" ? "ok" : g.store === "down" ? "bad" : "muted"}
          label={g.store === "ok" ? "up" : g.store === "down" ? "down" : "none"}
          title="Telemetry store"
          note={
            g.store === "ok"
              ? `${exporting} of ${plural(g.active.length, "machine")} export to it`
              : g.store === "down"
                ? "Prometheus cannot be reached: history is unavailable"
                : "No store configured: in-band only"
          }
        />
        <StatusRow
          tone={g.cliControl ? "default" : "ok"}
          label={g.cliControl ? "off" : "on"}
          title="Control from the console"
          note={g.cliControl ? "Off: operators act from conflux with a control credential" : "Block, compartments and networks"}
        />
      </ul>
    </Card>
  )
}

/** Why a machine needs someone, worst first; null when it does not. */
export function careOf({ n, t }: Reading): { tone: Tone; why: string; rank: number } | null {
  if (n.days < 0) return { tone: "bad", why: `Credential expired ${plural(-n.days, "day")} ago; it renews on its next start`, rank: 0 }
  if (n.block) return { tone: "bad", why: `Blocked: “${n.block.reason}”`, rank: 1 }
  if (n.days <= 7) return { tone: "warn", why: `Credential runs out in ${plural(n.days, "day")} · last renewed ${n.renewedAgo}`, rank: 2 }
  if (t.silent && t.why !== "export off") return { tone: "muted", why: t.why === "never reported" ? "Never reported" : "Not heard from", rank: 3 }
  if (!n.exports) return { tone: "muted", why: "Commissioned without telemetry export", rank: 4 }
  return null
}

/** How many a summary lists before it leads to the rest. */
const CARE_LISTED = 6

/** The machines that need someone: an expired or soon-expiring credential, a block, silence, no export. */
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
        title="Machines that need care"
        meta={rows.length ? rows.length : undefined}
        action={
          <Link href="/protect/machines" className={linkText}>
            All machines
          </Link>
        }
      />
      {rows.length ? (
        <ul aria-label="Machines that need care">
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
                  <Badge variant="outline">No export</Badge>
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
          Every machine is renewing and heard from.
        </p>
      )}
    </Card>
  )
}

/** The latest actions taken on machines, every realm's, newest first. An auditor's and up. */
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
        meta="newest first"
        action={
          <Link href="/protect/access" className={linkText}>
            Access
          </Link>
        }
      />
      {events.pending ? (
        <Loading label="Reading the record…" lines={3} className="p-4" />
      ) : events.error ? (
        <p className="p-4 text-xs text-muted-foreground">{events.error.message}</p>
      ) : events.data.length === 0 ? (
        <p className="p-4 text-xs text-muted-foreground">Nothing has been done to a machine yet.</p>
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

/** This guardian's own delegation from Traveller: days left, the meter and its facts. */
export function CredentialCard({ className }: { className?: string }) {
  const g = useConsole()
  const c = g.credential
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Realm credential
            <InfoTip label="About the realm credential">
              It renews itself with Traveller. A failed renewal stops nothing inside this tree: its nodes keep renewing
              here.
            </InfoTip>
          </span>
        }
        meta={<span className="font-mono">{tierLabel(g.deployment.tier)}</span>}
        stacked
      />
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-baseline gap-2">
          <span className={cn("font-mono text-3xl font-semibold tracking-tight", toneText[c.tone])}>{Math.abs(c.days)}</span>
          <span className="text-sm text-muted-foreground">
            {/* A cut tree's delegation is in the past: "-7 days until" reads as nonsense. */}
            {c.days < 0 ? `days since it lapsed on ${c.notAfterLabel}` : `days until ${c.notAfterLabel}`}
          </span>
        </div>
        <Meter value={c.pct} tone={c.tone} label="Realm credential remaining" />
        <FactList
          className="mt-1 border-t pt-3"
          keyClassName="w-24"
          wrap
          facts={[
            { k: "Guardian ID", v: g.deployment.guardianId },
            { k: "Parent", v: g.deployment.parent },
            { k: "pathLen", v: `${g.pathLen} — read from the verified chain` },
            g.upstreamOffline
              ? { k: "Last renewal", v: "offline — the credential carries no renewal pair" }
              : g.upstreamFailing
                ? { k: "Last renewal", v: `${g.deployment.lastRenewalAt ? ftime(g.deployment.lastRenewalAt) : "never"} · failing since`, tone: "bad" }
                : g.deployment.lastRenewalAt
                  ? { k: "Last renewal", v: `${ftime(g.deployment.lastRenewalAt)} · ok`, tone: "ok" }
                  : { k: "Last renewal", v: "not yet due — renews in its last 14 days" },
            { k: "Renews with", v: g.upstreamOffline ? "nothing — a fresh credential is handed over" : "Traveller · renewalUrl from the credential" },
            { k: "Severed at", v: g.deployment.severedAt ? ftime(g.deployment.severedAt) : "—" },
          ]}
        />
      </div>
    </Card>
  )
}

const renewalsChart = {
  renewed: { label: "renewed", color: "var(--sidebar-primary)" },
  refused: { label: "refused", color: "var(--destructive)" },
} satisfies ChartConfig

/** The last day of renewals, by hour: renewed and refused stacked. An auditor's and up. */
export function RenewalsCard({ className }: { className?: string }) {
  const g = useConsole()
  const hours = g.renewalsByHour
  // Every six hours, and the latest one labelled "now".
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
            <InfoTip label="About node renewals">Revoking a node shows here as its renewals being refused: nothing is pushed to it.</InfoTip>
          </span>
        }
        meta="last 24 hours, by hour"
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
              {k} <b className="font-mono font-medium">{k === "renewed" ? g.renewed24 : g.refused24}</b>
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
              tickFormatter={(v: string) => (v === ticks[ticks.length - 1] ? "now" : v)}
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
  if (c.status !== "up") return { ver: "down", tone: "bad" }
  return { ver: c.latencyMs === undefined ? "up" : `${c.latencyMs} ms`, tone: "ok" }
}

/** The stack behind this guardian, as `GET /health/ready` last answered. */
export function HealthCard({ className }: { className?: string }) {
  const g = useConsole()
  const store = g.store
  const checks = g.health?.checks ?? {}
  const services: { name: string; note: string; ver: string; tone: Tone }[] = [
    { name: "postgres", ...check(checks.database), note: "realms, nodes, renewal records and sealed keys" },
    { name: "keycloak", ...check(checks.jwks), note: "authentication — sign-in, MFA and the four operator roles" },
    {
      name: "anchord",
      ...check(checks.anchord),
      note: g.signerDown ? "the signer — failing, and being restarted" : "the signer — issues every credential here, hosts no anchor",
    },
    {
      name: "metrics",
      ver: store === "ok" ? "up" : store === "down" ? "503" : "—",
      note: store === "none" ? "no store configured — supported" : "powered by Prometheus — every node's OTLP history",
      tone: store === "ok" ? "ok" : store === "down" ? "bad" : "muted",
    },
  ]
  // What the probe itself answered: 200 only when every check is up.
  const answered = !g.health ? "no answer" : g.health.status === "up" ? "200" : "503"

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            System health
            <InfoTip label="About system health">The probe reports the shape of an outage, never versions or hostnames.</InfoTip>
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
    </Card>
  )
}
