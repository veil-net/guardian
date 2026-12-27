"use client"

import * as React from "react"
import { ChevronRightIcon, DatabaseIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { InfoTip } from "@/components/console/info-tip"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Meter,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  Segmented,
  StatusDot,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { Sparkline } from "@/components/console/sparkline"
import { heard, machineState, REACH_ORDER, REACH_SAID, REACH_WORD, StateMark } from "@/components/console/protect/vocabulary"
import { useConsole, useRefreshTelemetry, type NodeView } from "@/hooks/use-console"
import { useRealmFlows, useRealmHour, useRealmSeries, useRefreshRealmFlows, type SeriesRange } from "@/hooks/use-telemetry"
import type { ApiRealmFlow } from "@/lib/guardian/api-types"
import { plural, short } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"
import type { NodeTelemetry } from "@/lib/guardian/types"
import { emptyCard, EmptyState, ReadError, RoleRequired } from "@/components/console/states"

type HeardFilter = "all" | "reporting" | "silent"

const WINDOWS = ["15m", "1h", "24h"] as const
type FlowWindow = (typeof WINDOWS)[number]
const WINDOW_WORD: Record<FlowWindow, string> = { "15m": "15 min", "1h": "1 h", "24h": "24 h" }
const WINDOW_SAID: Record<FlowWindow, string> = { "15m": "last 15 minutes", "1h": "last hour", "24h": "last 24 h" }
const TOPS = [10, 25, 50, 100] as const

/** What the address holds: the realm, and the window and how many of the largest flows. */
interface TelemetryParams {
  realm: string
  window: FlowWindow
  top: number
}

const head = tableHead
const cell = tableCell

export function TelemetryView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.protect ? (
        <Page>
          <PageHeader title="Telemetry" description="Live node connectivity and overlay traffic." />
          <RoleRequired title="Manager or User role required">
            Network fleet operations are not part of the Auditor role.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <Telemetry />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function Telemetry() {
  const g = useConsole()
  // One realm at a time: the scope's, or the guardian realm while the scope is every realm.
  const [params, set] = useScopedParams(
    (sp, realm): TelemetryParams => ({
      realm: realm === ALL_REALMS ? "" : realm,
      window: WINDOWS.find((w) => w === sp.get("window")) ?? "1h",
      top: TOPS.find((t) => String(t) === sp.get("top")) ?? 25,
    }),
    (p) => {
      const q = new URLSearchParams()
      if (p.realm) q.set("realm", p.realm)
      if (p.window !== "1h") q.set("window", p.window)
      if (p.top !== 25) q.set("top", String(p.top))
      const s = q.toString()
      return `/network/telemetry${s ? `?${s}` : ""}`
    }
  )
  const realmId = params.realm || (g.rootRealm?.id ?? g.realms[0]?.id ?? "")
  const realm = realmId ? g.realmById(realmId) : undefined
  const realmName = realm ? g.realmLabel(realm) : realmId

  const hour = useRealmHour(realmId, { enabled: !!realmId, poll: g.live })
  if (!realm) {
    return (
      <Page className="flex-1">
        <PageHeader title="Telemetry" description="Readings now, and traffic over the window." />
        <EmptyState title="No realms available" className="bg-card ring-1 ring-foreground/10">
          {g.isUserOnly
            ? "You do not own any active nodes yet. Once a manager assigns a node to you, its telemetry appears here."
            : "No active sub-realms are currently allocated to your account."}
        </EmptyState>
      </Page>
    )
  }
  const nodes = g.active.filter((n) => n.realm === realmId).map(g.nodeView)
  const readings = nodes.map((n) => ({ n, t: g.telemetryOf(n) }))
  const live = readings.flatMap(({ n, t }) => (t.silent ? [] : [{ n, t }]))

  const ok = g.store === "ok"
  const down = g.store === "down"
  const inBand = g.inBandOf(realmId)
  const inBandUp = inBand.state === "running"
  // Either path is enough to read the fleet: the admin node asks every node
  // whatever the metrics store is doing.
  const anySource = ok || inBandUp || live.length > 0
  const dark = down && !inBandUp

  const peers = live.map(({ t }) => t.peers).sort((a, b) => a - b)
  const median = peers.length ? peers[Math.floor((peers.length - 1) / 2)] : null
  const serving = live.filter(({ t }) => t.routes > 0)
  const connections = live.reduce((sum, { t }) => sum + t.conn, 0)
  const relay = live.reduce((sum, { t }) => sum + t.relay, 0)
  const reach = (r: string) => live.filter(({ t }) => t.reach === r).length
  const direct = reach("public") + reach("cone NAT")
  const points = hour.data?.connections ?? []

  const tiles: Tile[] = [
    {
      key: "reporting",
      label: "Reporting",
      figure: live.length,
      context: `of ${plural(nodes.length, "node")}`,
      bar: {
        label: `${live.length} reporting, ${nodes.length - live.length} not reporting`,
        parts: [
          { key: "reporting", value: live.length, tone: "ok" },
          { key: "silent", value: nodes.length - live.length, tone: "muted" },
        ],
      },
      counts: [
        { key: "reporting", tone: "ok", n: live.length, word: "reporting" },
        { key: "silent", tone: "muted", n: nodes.length - live.length, word: "not reporting" },
      ],
    },
    {
      key: "connections",
      label: "Connections",
      figure: connections,
      context: `now, across ${plural(live.length, "node")}`,
      picture: points.length > 1 && (
        <Sparkline points={points} label={`Connections in ${realmName} over the last hour, from ${points[0][1]} to ${points.at(-1)![1]}`} />
      ),
      counts: [{ key: "relay", n: relay, word: relay === 1 ? "relay circuit" : "relay circuits" }],
    },
    {
      key: "reach",
      label: "Reachability",
      figure: direct,
      context: `of ${live.length} reached directly`,
      bar: {
        label: `${direct} reached directly, ${live.length - direct} relayed or unknown`,
        parts: [
          { key: "direct", value: direct, tone: "ok" },
          { key: "relayed", value: live.length - direct, tone: "muted" },
        ],
      },
      counts: REACH_ORDER.filter((r) => reach(r) > 0).map((r) => ({
        key: r,
        tone: r === "public" || r === "cone NAT" ? ("ok" as const) : ("muted" as const),
        n: reach(r),
        word: r === "symmetric NAT" ? "symmetric NAT, relayed" : REACH_SAID[r],
      })),
    },
    {
      key: "peers",
      label: "Median peers known",
      figure: median ?? "—",
      context: `of ${live.length} reporting`,
      counts: peers.length ? [{ key: "range", n: peers[0] === peers.at(-1) ? peers[0] : `${peers[0]}–${peers.at(-1)}`, word: "range across nodes" }] : [],
    },
    {
      key: "networks",
      label: "Networks served",
      figure: serving.reduce((sum, { t }) => sum + t.routes, 0),
      context: serving.length ? `by ${serving.map(({ n }) => n.name).join(", ")}` : "by no node",
    },
  ]

  return (
    <Page className="flex-1">
      <PageHeader
        title="Telemetry"
        scope={<RealmScope place="page" />}
        description={`Readings now, and traffic over the window, for nodes in ${realmName}.`}
        info={{
          label: "About telemetry",
          text: "Current readings come in-band from this guardian's admin node in each realm; history comes over OTLP into Prometheus, under anchor's metric names. Nodes are listed from the database, so a node that has never reported is still shown.",
        }}
      >
        <div className="flex items-center gap-2 max-sm:w-full">
          <span className="text-xs font-medium text-muted-foreground">Window</span>
          <Segmented
            label="Window"
            value={params.window}
            onValueChange={(window) => set({ window })}
            items={WINDOWS.map((w) => ({ value: w, label: WINDOW_WORD[w] }))}
            className="max-sm:flex-1"
            listClassName="max-sm:w-full"
          />
        </div>
      </PageHeader>

      {down && (
        <Callout tone="bad" title="Prometheus is unreachable (503)">
          Only the metrics store is affected: nodes continue to renew
          {inBandUp ? ", and current readings still come in-band from the admin node" : ""}. Check the prometheus container on
          the guardian-internal network.
        </Callout>
      )}

      {(inBand.state === "withheld" || inBand.state === "failed") && (
        <Callout
          tone="warn"
          title={inBand.state === "withheld" ? "In-band telemetry is not permitted for this guardian" : "This realm's admin node did not start"}
        >
          {inBand.state === "withheld"
            ? "This guardian's credential does not allow admin nodes to request telemetry directly. Nodes are read over OTLP only; refresh with a credential that grants telemetry access to enable direct polling."
            : `${inBand.reason ?? "No reason was given"}. It is retried on the next cycle.`}
        </Callout>
      )}

      {g.store === "none" && !inBandUp && live.length === 0 && (
        <EmptyState icon={<DatabaseIcon />} title="No metrics store is configured" className={emptyCard}>
          Nodes are commissioned and renew without it, and every manifest still includes an export block. Set{" "}
          <span className="font-mono">GUARDIAN_PROMETHEUS_URL</span> in secrets/.env to the stack&apos;s Prometheus and
          re-run setup.sh.
        </EmptyState>
      )}

      {anySource && <TileStrip label={`${realmName} now`} tiles={tiles} narrow />}

      {(anySource || g.store !== "none") && (
        <EachMachine
          realmId={realmId}
          realmName={realmName}
          readings={readings}
          dark={dark}
          window={params.window}
          source={{ inBand: inBandUp ? "running" : inBand.state, store: ok ? "up" : down ? "down" : "none" }}
        />
      )}

      {g.can.realmAudit && (
        <LargestFlows realmId={realmId} realmName={realmName} window={params.window} top={params.top} onTop={(top) => set({ top })} />
      )}
    </Page>
  )
}

/** A state that stops part of the page, said above it: its level's tint and mark, its words in the page's colour. */
function Callout({ tone, title, children }: { tone: "bad" | "warn"; title: string; children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className={cn(
        "flex gap-2.5 px-4 py-3 text-sm",
        tone === "bad" ? "bg-destructive/12 dark:bg-destructive/26" : "bg-destructive/10 dark:bg-destructive/13"
      )}
    >
      <StatusDot tone={tone} className="mt-1.5 size-2" />
      <span className="flex flex-col gap-0.5">
        <b className="font-semibold">{title}</b>
        <span className="text-foreground/80">{children}</span>
      </span>
    </div>
  )
}

/** Each node's last reading in the realm: in-band first, OTLP otherwise, no reading as none; and its line over the window. */
function EachMachine({
  realmId,
  realmName,
  readings,
  dark,
  window,
  source,
}: {
  realmId: string
  realmName: string
  readings: { n: NodeView; t: NodeTelemetry }[]
  /** The store is down and nothing asks in-band: a missing reading here is not the node's. */
  dark: boolean
  window: FlowWindow
  source: { inBand: string; store: "up" | "down" | "none" }
}) {
  const g = useConsole()
  const range: SeriesRange = window === "24h" ? "24h" : "1h"
  const refresh = useRefreshTelemetry(realmId, range)
  // Every row's line from one read of the realm, never one a row.
  const series = useRealmSeries(realmId, range, { enabled: g.store === "ok", poll: g.live })
  const [heard, setHeard] = React.useState<HeardFilter>("all")
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const searched = readings.filter(({ n }) => !q || n.name.toLowerCase().includes(q))
  const shown = searched.filter(({ t }) => heard === "all" || (heard === "silent" ? t.silent : !t.silent))
  const { pageRows, pager } = usePager(shown, 20, `${realmId}|${heard}|${q}`)
  const line = (n: NodeView) => ({ range, pending: series.isPending, points: series.data?.nodes?.[n.id] ?? [] })

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Current readings
            <InfoTip label="About these readings">
              In-band readings are each node&apos;s status and counters, requested by this guardian&apos;s admin node;
              OTLP is used otherwise. A node that is not reporting shows —, never 0. Each line is its connections over the
              window, from Prometheus; history is labelled guardian_node_name and guardian_realm_name.
            </InfoTip>
          </span>
        }
        meta={
          <span className="flex items-center gap-1.5">
            <StatusDot tone={source.inBand === "running" ? "ok" : "warn"} className="size-2" />
            In-band {source.inBand === "running" ? `from the ${realmName} admin node` : source.inBand} · metrics store {source.store}
          </span>
        }
      />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Node name" label={`Search nodes in ${realmName}`} />
        <Segmented
          label="Filter by reporting"
          value={heard}
          onValueChange={setHeard}
          items={[
            { value: "all", label: "All", count: searched.length },
            { value: "reporting", label: "Reporting", count: searched.filter(({ t }) => !t.silent).length },
            { value: "silent", label: "Not reporting", count: searched.filter(({ t }) => t.silent).length },
          ]}
        />
        <TableRefresh refresh={refresh} label="Refresh readings" />
      </DataToolbar>
      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Current readings" className="divide-y md:hidden">
          {pageRows.map(({ n, t }) => (
            <li key={n.id}>
              <ReadingListItem n={n} t={t} dark={dark} />
            </li>
          ))}
        </ul>
        <Table className="min-w-270 text-xs max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Node</TableHead>
              <TableHead className={cn(head, "w-32")}>{range === "24h" ? "Last 24 h" : "Last hour"}</TableHead>
              <TableHead className={cn(head, "w-22 text-right")}>Connections</TableHead>
              <TableHead className={cn(head, "w-13 text-right")}>Peers</TableHead>
              <TableHead className={cn(head, "w-20 text-right")}>Neighbours</TableHead>
              <TableHead className={cn(head, "w-32 pl-4")}>Reached</TableHead>
              <TableHead className={cn(head, "w-13 text-right")}>MTU</TableHead>
              <TableHead className={cn(head, "w-18 text-right")}>Networks</TableHead>
              <TableHead className={cn(head, "w-13 text-right")}>Relay</TableHead>
              <TableHead className={cn(head, "w-20 text-right")}>Uptime</TableHead>
              <TableHead className={cn(head, "w-26 pl-4")}>Last seen</TableHead>
              <TableHead className={cn(head, "w-6")}>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${realmId}|${heard}|${pager.page}|${pager.size}`}>
            {pageRows.map(({ n, t }) => (
              <ReadingRow key={n.id} n={n} t={t} dark={dark} line={line(n)} />
            ))}
          </TableRows>
        </Table>
        {shown.length === 0 && (
          <NoMatch
            onClear={
              heard !== "all" || q
                ? () => {
                    setHeard("all")
                    setQuery("")
                  }
                : undefined
            }
          >
            No node matches.
          </NoMatch>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 border-t">
        <span className="pl-4 text-xs text-muted-foreground max-md:hidden">A node that is not reporting shows —, never 0.</span>
        <DataPager pager={pager} className="min-w-0 flex-1 border-t-0" />
      </div>
    </Card>
  )
}

/** When it was last seen (`heard`), or, for one not reporting while the store cannot be read, that it cannot. */
const heardText = (t: NodeTelemetry, dark: boolean) => (t.silent && dark ? "Store unavailable" : heard(t))

/** A node's connections over the window, from its realm's one read: its points, and whether that read is still coming. */
interface Line {
  range: SeriesRange
  pending: boolean
  points: [number, number][]
}

function ReadingRow({ n, t, dark, line }: { n: NodeView; t: NodeTelemetry; dark: boolean; line: Line }) {
  const g = useConsole()
  const openIt = () => g.openNode(n.id)
  const open = rowOpenProps(openIt)
  const r = t.silent ? null : t
  const gauge = (v: number | null | undefined) => <TableCell className={cn(cell, "text-right font-mono tabular-nums")}>{v ?? "—"}</TableCell>

  return (
    <TableRow {...open} className={cn(open.className, "hover:bg-muted")}>
      <TableCell className={cell}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <RowOpenButton name={n.name} onOpen={openIt} className="block w-full font-mono text-sm font-medium">
            {n.name}
          </RowOpenButton>
          <StateMark state={machineState(n, t)} className="text-foreground/60" />
        </div>
      </TableCell>
      <TableCell className={cell}>
        <NodeLine n={n} t={t} line={line} />
      </TableCell>
      {gauge(r?.conn)}
      {gauge(r?.peers)}
      {gauge(r?.neigh)}
      <TableCell className={cn(cell, "pl-4")}>{r ? REACH_WORD[r.reach] : "—"}</TableCell>
      {gauge(r?.mtu)}
      {gauge(r?.routes)}
      {gauge(r?.relay)}
      <TableCell className={cn(cell, "text-right font-mono")}>{r?.uptime ?? "—"}</TableCell>
      <TableCell className={cn(cell, "pl-4")}>
        <span className="flex flex-col gap-0.5">
          <span className="tabular-nums">{heardText(t, dark)}</span>
          <span className="text-muted-foreground">{r ? (r.source === "in-band" ? "in-band" : "OTLP") : "No reading"}</span>
        </span>
      </TableCell>
      <TableCell className={cell}>
        <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
      </TableCell>
    </TableRow>
  )
}

/**
 * A node's connections over the window as a line, from the realm's series. A
 * node that is not reporting, or exports nothing, has no line.
 */
function NodeLine({ n, t, line }: { n: NodeView; t: NodeTelemetry; line: Line }) {
  const g = useConsole()
  const readable = !t.silent && n.exports && g.store === "ok"
  const { points } = line
  if (!readable || (!line.pending && points.length < 2)) return <span className="text-muted-foreground">No data</span>
  if (line.pending) return <Skeleton aria-hidden className="h-4 w-full" />
  const values = points.map(([, v]) => v)
  return (
    <Sparkline
      points={points}
      label={`${n.name} connections over the ${line.range === "24h" ? "last 24 hours" : "last hour"}, ${Math.min(...values)} to ${Math.max(...values)}`}
    />
  )
}

/** One node on a phone: the row opens it, and says when it was last seen and how. */
function ReadingListItem({ n, t, dark }: { n: NodeView; t: NodeTelemetry; dark: boolean }) {
  const g = useConsole()
  const state = machineState(n, t)
  return (
    <button
      type="button"
      onClick={() => g.openNode(n.id)}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <StatusDot tone={state.tone} className="size-2" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono font-medium">
          <span className="sr-only">Open </span>
          {n.name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {state.word}
          {t.silent ? (dark ? " · Store unavailable" : "") : ` · last seen ${t.last} · ${t.source === "in-band" ? "in-band" : "OTLP"}`}
        </span>
      </span>
      {!t.silent && (
        <span className="shrink-0 text-right font-mono text-xs">
          {t.conn} <span className="font-sans text-muted-foreground">connections</span>
        </span>
      )}
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

/** Where a flow went: the destination, and its port when there is one. */
const toOf = (f: ApiRealmFlow) => (f.port ? `${f.destination}:${f.port}` : f.destination)

/**
 * The realm's largest flows across its members over the page's window, a flow
 * between two members counted once: who talks to whom, on what, how much, and
 * its share of the largest. An auditor's and up; read when the window or the
 * count changes, never polled.
 */
function LargestFlows({
  realmId,
  realmName,
  window,
  top,
  onTop,
}: {
  realmId: string
  realmName: string
  window: FlowWindow
  top: number
  onTop: (t: number) => void
}) {
  const g = useConsole()
  const flows = useRealmFlows(realmId, { window, top, enabled: g.can.realmAudit })
  const refresh = useRefreshRealmFlows(realmId, window, top)
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const f = flows.data
  const all = f?.flows ?? []
  const rows = all.filter((x) =>
    !q ? true : [x.nodeName, x.node, x.peerName, x.peer, x.transport, x.destination, x.port].filter(Boolean).join(" ").toLowerCase().includes(q)
  )
  const { pageRows, pager } = usePager(rows, 10, `${realmId}|${window}|${top}|${q}`)
  const total = all.reduce((sum, x) => sum + x.bytes, 0)
  const largest = Math.max(1, ...all.map((x) => x.bytes))
  const nameOf = (x: ApiRealmFlow) => x.nodeName ?? g.nodeById(x.node)?.name ?? short(x.node)
  const peerOf = (x: ApiRealmFlow) => x.peerName ?? short(x.peer)

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Largest flows
            <InfoTip label="About these flows">
              From the flow records exported by nodes in {realmName}, summed in Prometheus. A flow between two members is
              reported by both and counted once.
            </InfoTip>
          </span>
        }
        meta={f?.prometheus === "ok" ? `${bytes(total)} in the largest ${plural(all.length, "flow")} · ${WINDOW_SAID[window]}` : undefined}
      />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Node, peer, port or address" label="Search flows" />
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Largest
          <NativeSelect size="sm" aria-label="How many flows" value={String(top)} onChange={(e) => onTop(Number(e.target.value))}>
            {TOPS.map((t) => (
              <NativeSelectOption key={t} value={String(t)}>
                {t}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <TableRefresh refresh={refresh} label="Refresh flows" />
      </DataToolbar>
      {flows.isPending ? (
        <Loading label="Querying Prometheus…" shape="rows" lines={5} />
      ) : flows.error ? (
        <ReadError title="Flows could not be loaded" error={flows.error} retry={flows} />
      ) : f?.prometheus !== "ok" ? (
        <Note className="m-4">
          {f?.prometheus === "none" ? "No metrics store is configured on this deployment." : "Prometheus is unreachable."}
        </Note>
      ) : all.length === 0 ? (
        <NoMatch className="py-6">No flows reported in {realmName} in this window.</NoMatch>
      ) : (
        <>
          <div className={cn("flex-1", dataPanelBody)}>
            {/* Nothing to open: a flow is a record, and its node opens from the tables above. */}
            <ul aria-label="Largest flows" className="divide-y md:hidden">
              {pageRows.map((x, i) => (
                <li key={`${x.node}:${x.peer}:${x.transport}:${x.port}:${i}`} className="flex min-h-14 items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-sm font-medium">
                      {nameOf(x)} <span className="font-sans text-muted-foreground">to</span> {peerOf(x)}
                    </span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      {x.transport} · {toOf(x)}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-xs">{bytes(x.bytes)}</span>
                </li>
              ))}
            </ul>
            <Table className="min-w-200 text-xs max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={head}>Reported by → peer</TableHead>
                  <TableHead className={cn(head, "w-22")}>Transport</TableHead>
                  <TableHead className={head}>Destination</TableHead>
                  <TableHead className={cn(head, "w-42")}>Share of largest</TableHead>
                  <TableHead className={cn(head, "w-24 text-right")}>Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${realmId}|${window}|${top}|${pager.page}|${pager.size}`}>
                {pageRows.map((x, i) => (
                  <TableRow key={`${x.node}:${x.peer}:${x.transport}:${x.port}:${i}`} className="hover:bg-transparent">
                    <TableCell className={cn(cell, "font-mono")}>
                      <b className="font-medium">{nameOf(x)}</b>
                      <span className="text-muted-foreground"> → </span>
                      {peerOf(x)}
                    </TableCell>
                    <TableCell className={cn(cell, "font-mono")}>{x.transport}</TableCell>
                    <TableCell className={cn(cell, "font-mono wrap-anywhere")}>{toOf(x)}</TableCell>
                    <TableCell className={cell}>
                      <Meter value={(100 * x.bytes) / largest} tone="muted" label={`${Math.round((100 * x.bytes) / largest)}% of the largest flow`} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-right font-mono")}>{bytes(x.bytes)}</TableCell>
                  </TableRow>
                ))}
              </TableRows>
            </Table>
            {rows.length === 0 && <NoMatch onClear={() => setQuery("")}>No flow matches.</NoMatch>}
          </div>
          <DataPager pager={pager} />
        </>
      )}
    </Card>
  )
}
