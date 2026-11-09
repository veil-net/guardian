"use client"

/**
 * Protect's overview, panel by panel: the nodes needing attention, the
 * network map with how its nodes are reached, the last hour, the latest
 * control activity, and this guardian's own realm credential; and the
 * services behind it, which Stack & compliance shows. Every figure is a read
 * the console already makes; each panel leads to the page that lists what it
 * counts.
 */
import * as React from "react"
import Link from "next/link"
import { Line, LineChart } from "recharts"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { ChartContainer } from "@/components/ui/chart"
import { AttentionList, type AttentionItem, type AttentionLevel } from "@/components/console/attention-list"
import { InfoTip } from "@/components/console/info-tip"
import { LineSwatch, SeriesChart } from "@/components/console/node-telemetry/charts"
import { FactList, linkText, Loading, Meter, PanelHeader, softBadge, StatusDot, ToneMark } from "@/components/console/primitives"
import {
  careOf,
  credShort,
  CredentialMeter,
  machinesHref,
  machineState,
  REACH_ORDER,
  REACH_SAID,
  realmHref,
} from "@/components/console/protect/vocabulary"
import { ACTION, ControlOutcome, detailOf } from "@/components/console/realm-control"
import { useConflux } from "@/hooks/use-conflux"
import { useLatestControlEvents } from "@/hooks/use-control"
import { useConsole, type NodeView, type RealmView } from "@/hooks/use-console"
import type { ApiControlEvent, ApiMetricChart, ApiRealmHour } from "@/lib/guardian/api-types"
import { ago, fdate, ftime, plural, tierLabel } from "@/lib/guardian/format"
import { meterTone, timeLeftTone, timeLeftWord, toneBadge, type Tone } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"
import { ReadError } from "@/components/console/states"
import { NoMatch } from "@/components/console/data-toolbar"

type Reading = { n: NodeView; t: NodeTelemetry }

/** How many nodes a realm's box names before it says how many more. */
const LISTED = 18

/** "18 Dec": a date in the year shown, short. */
const dayMonth = (iso: string) => fdate(iso).split(" ").slice(0, 2).join(" ")

/** What a node's row on the map says after its name: how it is reached, or why it says nothing. */
function mapMeta({ n, t }: Reading) {
  if (t.silent) return t.why === "export off" ? "no telemetry export" : machineState(n, t).word
  if (n.genesis) return `${t.reach === "public" ? "public" : REACH_SAID[t.reach]}${t.relay > 0 ? ` · relays ${t.relay}` : ""}`
  if (t.reach === "symmetric NAT") return "relayed"
  return n.exports ? "" : "no telemetry export"
}

/** One node on the map: its state's dot, its name and how it is reached, its credential's days; it opens the node. */
function MapNode({ x }: { x: Reading }) {
  const g = useConsole()
  const { n } = x
  const state = machineState(n, x.t)
  const meta = mapMeta(x)
  const flagged = n.credTone !== "default"
  return (
    <li>
      <button
        type="button"
        onClick={() => g.openNode(n.id)}
        className="grid h-8 w-full grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-2.5 px-2 text-left outline-none hover:bg-muted/60 focus-visible:bg-muted"
      >
        <StatusDot tone={state.tone} className="size-2" />
        <span className="min-w-0 truncate">
          <span className="sr-only">Open </span>
          <span className="font-mono">{n.name}</span>
          {meta && <span className="text-xs text-muted-foreground"> · {meta}</span>}
          {/* A node that says nothing has its state in its line already. */}
          {!x.t.silent && <span className="sr-only">, {state.word.toLowerCase()}</span>}
        </span>
        <span className={cn("flex items-center gap-1.5 font-mono text-xs tabular-nums", !flagged && "text-foreground/60")}>
          <ToneMark tone={n.credTone} />
          {credShort(n)}
          <span className="sr-only"> credential left</span>
        </span>
      </button>
    </li>
  )
}

/** A realm's nodes on the map, the first of them by name and a link to the rest. */
function MapNodes({ r, active, className }: { r: RealmView; active: Reading[]; className?: string }) {
  if (!active.length) return <p className="px-3 py-2.5 text-xs text-muted-foreground">No nodes commissioned.</p>
  return (
    <ul aria-label={`Nodes in ${r.isRoot ? "guardian" : r.name}`} className={cn("p-1", className)}>
      {active.slice(0, LISTED).map((x) => (
        <MapNode key={x.n.id} x={x} />
      ))}
      {active.length > LISTED && (
        <li className="px-2 py-1.5">
          <Link href={machinesHref({ realm: r.id })} className={cn(linkText, "text-xs")}>
            {active.length - LISTED} more
          </Link>
        </li>
      )}
    </ul>
  )
}

/** "3 of 3 connected": its dot, its count in the page's colour, its words muted. */
function Connected({ connected, of }: { connected: number; of: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot tone={!of ? "muted" : connected === of ? "ok" : "muted"} className="size-2" />
      <b className="font-semibold tabular-nums">{connected}</b>
      <span className="text-muted-foreground">of {of} connected</span>
    </span>
  )
}

/**
 * One realm on the map: its name leading to its page, its range, how many of
 * its nodes are connected, and, for a sub-realm, its delegation as a meter;
 * under it a row for each active node, which opens it.
 */
export function RealmBox({ r, readings, className }: { r: RealmView; readings: Reading[]; className?: string }) {
  const g = useConsole()
  const active = readings.filter(({ n }) => !n.revoked)
  const revoked = readings.length - active.length
  const connected = active.filter(({ t }) => !t.silent).length
  const relay = active.reduce((sum, { t }) => sum + (t.silent ? 0 : t.relay), 0)
  const name = (
    <Link href={realmHref(r.id)} className="truncate font-semibold underline-offset-4 outline-none hover:underline focus-visible:underline">
      {r.isRoot ? "guardian" : r.name}
    </Link>
  )

  if (r.isRoot) {
    const cred = timeLeftTone(g.credential.days)
    return (
      <div className={cn("min-w-0 border border-t-2 border-t-sidebar-primary bg-card", className)}>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b px-3 py-2.5">
          {name}
          <Badge variant="secondary" className={softBadge}>
            Genesis
          </Badge>
          <span className="font-mono text-xs text-muted-foreground">{r.cidr}</span>
          <span className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs">
            <Connected connected={connected} of={active.length} />
            <span className="text-muted-foreground">
              <b className="font-semibold text-foreground tabular-nums">{relay}</b> relay {relay === 1 ? "circuit" : "circuits"}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone={cred} className="size-2" />
              <span className="text-muted-foreground">Realm credential</span>
              <b className="font-mono font-medium tabular-nums">{g.credential.days < 0 ? "Expired" : `${g.credential.days} d`}</b>
            </span>
          </span>
        </div>
        <MapNodes r={r} active={active} className="grid grid-cols-[repeat(auto-fill,minmax(13.75rem,1fr))] gap-x-2" />
      </div>
    )
  }

  const extra = [r.sharesRangeWith.length ? `Range shared with ${r.sharesRangeWith.join(", ")}` : "", revoked ? `${revoked} revoked` : ""]
    .filter(Boolean)
    .join(" · ")
  return (
    <div className={cn("flex min-w-0 flex-col border bg-card", className)}>
      <div className="flex flex-col gap-2 border-b px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {name}
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{r.cidr}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs">
          <Connected connected={connected} of={active.length} />
          {extra && <span className="text-muted-foreground">{extra}</span>}
        </div>
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-2 text-xs">
          <span className="text-muted-foreground">Delegation</span>
          <Meter value={r.pct} tone={meterTone(r.tone)} label={`${r.name} delegation remaining`} />
          <span className="flex items-center gap-1.5">
            <ToneMark tone={r.tone} />
            <b className="font-mono font-medium tabular-nums">{r.days < 0 ? "Expired" : `${r.days} d`}</b>
            <span className="text-muted-foreground">{dayMonth(r.notAfter)}</span>
          </span>
        </div>
      </div>
      <MapNodes r={r} active={active} />
    </div>
  )
}

/** How the reporting nodes are reached, in a line, and what each mark on the map says. */
function MapFooter({ readings }: { readings: Reading[] }) {
  const live = readings.flatMap(({ n, t }) => (t.silent || n.revoked ? [] : [t]))
  const count = (reach: string) => live.filter((t) => t.reach === reach).length
  const parts = REACH_ORDER.filter((reach) => count(reach) > 0).map((reach) => `${count(reach)} ${REACH_SAID[reach]}`)
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t pt-3 text-xs">
      <span className="text-foreground/60">
        <b className="font-semibold text-foreground">Reached:</b> {parts.length ? parts.join(" · ") : "no node reporting"}
        {count("symmetric NAT") > 0 && ", relayed through genesis nodes"}
        <InfoTip label="About reachability" className="ml-1 align-middle">
          Reachability as each node reports it. A node behind a symmetric NAT is reached through a genesis relay, which
          forwards its traffic without being able to decrypt it.
        </InfoTip>
      </span>
      <ul aria-label="Map legend" className="ml-auto flex flex-wrap gap-x-3.5 gap-y-1 text-foreground/60">
        {(
          [
            ["ok", "Connected"],
            ["muted", "Not reporting"],
            ["bad", "Blocked"],
          ] as const
        ).map(([tone, word]) => (
          <li key={tone} className="flex items-center gap-1.5">
            <StatusDot tone={tone} className="size-2" />
            {word}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span className="font-mono">27 d</span>credential left
        </li>
      </ul>
    </div>
  )
}

/** The guardian realm over its sub-realms, each with a row for every active node, and how they are reached. */
export function NetworkMap({ className }: { className?: string }) {
  const g = useConsole()
  const readings = (realmId: string) => g.nodes.filter((n) => n.realm === realmId).map(g.nodeView).map((n) => ({ n, t: g.telemetryOf(n) }))
  const root = g.realms.find((r) => r.depth === 0)
  const subs = g.realms.filter((r) => r.depth > 0)
  const all = g.nodes.map(g.nodeView).map((n) => ({ n, t: g.telemetryOf(n) }))
  return (
    <Card className={cn("@container min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Network map"
        meta="Realms and their active nodes"
        action={
          <Link href="/protect/realms" className={cn(linkText, "text-xs font-medium")}>
            Realms
          </Link>
        }
      />
      <div className="flex flex-col p-4">
        {root && <RealmBox r={g.realmView(root)} readings={readings(root.id)} />}
        {subs.length > 0 && (
          <>
            <div aria-hidden className="mx-auto h-4 w-px bg-border" />
            <ul className="grid gap-4 border-t border-dashed @xl:grid-cols-2 @4xl:grid-cols-3">
              {subs.map((r) => (
                <li key={r.id} className="flex min-w-0 flex-col">
                  <span aria-hidden className="mx-auto h-4 w-px bg-border" />
                  <RealmBox r={g.realmView(r)} readings={readings(r.id)} className="flex-1" />
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-3.5">
          <MapFooter readings={all} />
        </div>
      </div>
    </Card>
  )
}

/**
 * The nodes that need someone, worst first, grouped by severity: an expired
 * credential or a block is Critical, a credential within 7 days High, a node
 * not reporting or not exporting Low. Each with its credential's meter and the
 * button that opens it.
 */
export function NodesNeedingAttention({ className }: { className?: string }) {
  const g = useConsole()
  const LEVEL: Record<Tone, AttentionLevel> = { bad: "critical", warn: "high", default: "medium", muted: "low", ok: "low" }
  const items: AttentionItem[] = g.active
    .map(g.nodeView)
    .map((n) => ({ n, t: g.telemetryOf(n) }))
    .flatMap((r) => {
      const care = careOf(r)
      return care ? [{ ...r, care }] : []
    })
    .sort((a, b) => a.care.rank - b.care.rank || a.n.days - b.n.days)
    .map(({ n, care }) => ({
      key: n.id,
      level: LEVEL[care.tone],
      area: "Protect",
      title: (
        <>
          <span className="font-mono font-medium">{n.name}</span> <span className="text-muted-foreground">· {n.realmName}</span>
        </>
      ),
      sub: care.why,
      action: "Open node",
      name: n.name,
      onOpen: () => g.openNode(n.id),
      aside: <CredentialMeter n={n} />,
    }))
  return (
    <AttentionList
      className={className}
      title="Nodes needing attention"
      noun="node"
      column="Credential"
      items={items}
      empty="All nodes are renewing and reporting."
      action={
        <Link href="/protect/nodes" className={cn(linkText, "text-xs font-medium")}>
          All nodes
        </Link>
      }
    />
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
  href,
  className,
}: {
  hour: ApiRealmHour | undefined
  pending: boolean
  meta: string
  /** The page that has the rest: Telemetry. */
  href?: string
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
          (chart || href) && (
            <span className="flex flex-wrap items-center gap-3.5 text-xs text-muted-foreground">
              {chart?.series.map((s, i) => (
                <span key={s.key} className="flex items-center gap-1.5">
                  <LineSwatch dashed={i === 1} />
                  {s.label} <b className="font-mono font-medium text-foreground">{s.points.at(-1)?.[1] ?? "—"}</b>
                </span>
              ))}
              {href && (
                <Link href={href} className={cn(linkText, "text-xs font-medium")}>
                  Telemetry
                </Link>
              )}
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

/** What the fleet runs and what reads it, on Stack & compliance: conflux, in-band telemetry, the metrics store and console control. */
export function StackCard({ className }: { className?: string }) {
  const g = useConsole()
  const conflux = useConflux()
  const c = conflux.data
  const running = g.realms.filter((r) => g.inBandOf(r.id).state === "running").length
  const exporting = g.active.filter((n) => n.exports).length

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader title="Fleet services" meta="What the nodes run, and what reads them" />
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

/** What an action does to a node, as a mark: a block is critical; the rest change where or what it is. */
const ACTION_TONE: Record<ApiControlEvent["action"], Tone> = {
  blocked: "bad",
  unblocked: "ok",
  "taints-moved": "muted",
  "subnets-set": "muted",
  "credential-issued": "muted",
  "owner-changed": "muted",
}

/** The latest actions taken on nodes, every realm's, newest first, and who acts on them. An auditor's and up. */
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
          <Link href="/protect/access" className={cn(linkText, "text-xs font-medium")}>
            Access
          </Link>
        }
      />
      {events.pending ? (
        <Loading label="Loading activity…" shape="rows" lines={3} />
      ) : events.error ? (
        <ReadError title="Control activity could not be loaded" error={events.error} />
      ) : events.data.length === 0 ? (
        <NoMatch className="py-6">No control actions recorded.</NoMatch>
      ) : (
        <ol aria-label="Latest control activity">
          {events.data.map((e) => {
            const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
            const realm = g.realmById(e.realmId)
            return (
              <li key={`${e.realmId}:${e.id}`} className="grid grid-cols-[0.5rem_minmax(0,1fr)_auto] items-start gap-2.5 border-b px-4 py-3 last:border-b-0">
                <StatusDot tone={ACTION_TONE[e.action]} className="mt-1.5 size-2" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm">
                    <span className="font-mono">{e.actor}</span> {ACTION[e.action]}
                    {node && (
                      <>
                        {" "}
                        <b className="font-mono font-medium">{node.name}</b>
                      </>
                    )}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {[detailOf(e), realm ? g.realmLabel(realm) : "", ago(e.at)].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <ControlOutcome outcome={e.outcome} />
              </li>
            )
          })}
        </ol>
      )}
      <p className="mt-auto flex items-center gap-2 border-t px-4 py-3 text-xs text-foreground/60">
        <StatusDot tone={g.cliControl ? "muted" : "ok"} className="size-2" />
        {g.cliControl ? "Control from the conflux CLI, with a control credential" : "Control from this console: block, compartments and networks"}
      </p>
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

/** The stack behind this guardian, as `GET /health/ready` last answered, on Stack & compliance. */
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
