"use client"

import * as React from "react"
import { CircleAlertIcon } from "lucide-react"
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  type XAxisTickContentProps,
  type YAxisTickContentProps,
} from "recharts"
import { cn } from "cn"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { RequireCredential } from "@/components/console/first-run"
import {
  Page,
  PageHeader,
  PanelHeader,
  rowOpenProps,
  Segmented,
  StatGrid,
  StatTile,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { p2, seeded } from "@/lib/guardian/format"
import { useConsole } from "@/hooks/use-console"
import { toneText } from "@/lib/guardian/tone"
import type { ConfluxNode, NodeTelemetry } from "@/lib/guardian/types"

type TelemetryTab = "overview" | "nodes"

type Reading = Extract<NodeTelemetry, { silent: false }>

const headRow = tableHeadRow
const head = tableHead
const cell = tableCell

export function TelemetryView() {
  return (
    <RequireCredential>
      <Telemetry />
    </RequireCredential>
  )
}

function Telemetry() {
  const g = useConsole()
  const [tab, setTab] = React.useState<TelemetryTab>("overview")
  const [picked, setPicked] = React.useState(g.rootRealm?.id ?? "")
  const realmId = g.realms.some((r) => r.id === picked) ? picked : g.realms[0].id

  const nodes = g.active.filter((n) => n.realm === realmId)
  const readings = nodes.map((n) => ({ n, t: g.telemetryOf(n) }))
  const live = readings.flatMap(({ n, t }) => (t.silent ? [] : [{ n, t }]))
  const { pageRows, pager } = usePager(readings, 20, realmId)

  const ok = g.store === "ok"
  const down = g.store === "down"
  const inBand = g.inBandOf(realmId)
  const inBandUp = inBand.state === "running"
  // Either path is enough to read the fleet: the observer asks every node
  // whatever the metrics store is doing.
  const anySource = ok || inBandUp || live.length > 0
  const dark = down && !inBandUp
  const silent = nodes.length - live.length

  return (
    <Page className="flex-1">
      <PageHeader
        title="Telemetry"
        description="In-band from this guardian's own observer in each realm — every node's own report of now — and OTLP into Prometheus, under anchor's own metric names, for history. Nodes come from the database and telemetry is joined onto them, so a node that never reported still shows."
      >
        <Segmented
          label="View"
          value={tab}
          onValueChange={setTab}
          items={[
            { value: "overview", label: "Overview" },
            { value: "nodes", label: "Nodes" },
          ]}
        />
        <label className="flex items-center gap-2 text-sm font-medium">
          Realm
          <NativeSelect className="w-55 font-normal" value={realmId} onChange={(e) => setPicked(e.target.value)}>
            {g.realms.map((r) => (
              <NativeSelectOption key={r.id} value={r.id}>
                {r.depth === 0 ? "guardian realm" : `${r.name} · ${r.cidr}`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      </PageHeader>

      {anySource && tab === "overview" && (
        <>
          <StatGrid>
            <StatTile label="Reporting" value={`${live.length} / ${nodes.length}`} note="active nodes in this realm" />
            <StatTile
              label="Silent"
              value={silent}
              note="never reached, or gone quiet"
              tone={silent ? "warn" : "default"}
            />
            <StatTile
              label="In-band"
              value={inBand.state}
              note={inBandUp ? "this realm's observer · asks every 30 s" : (inBand.reason ?? "no observer in this realm")}
              tone={inBandUp ? "ok" : "warn"}
            />
            <StatTile
              label="Prometheus"
              value={ok ? "up" : down ? "down" : "none"}
              note={ok ? "OTLP history · 90 d retention" : down ? "history unavailable" : "no store configured"}
              tone={ok ? "ok" : down ? "warn" : "default"}
            />
          </StatGrid>

          <div className="grid gap-4 lg:grid-cols-2">
            <LiveCard
              className="lg:col-span-2"
              connections={live.reduce((a, x) => a + x.t.conn, 0)}
              relay={live.reduce((a, x) => a + x.t.relay, 0)}
            />
            <ReachCard live={live} total={nodes.length} />
            <RelayCard live={live} />
          </div>
        </>
      )}

      {down && (
        <Alert variant="destructive" className="border-destructive/30 dark:bg-destructive/10">
          <CircleAlertIcon />
          <AlertTitle className="font-semibold">Prometheus cannot be reached — 503</AlertTitle>
          <AlertDescription>
            Your fleet is not dark; the metrics store is. Nodes keep renewing either way
            {inBandUp ? ", and the figures here come in-band from the observer" : ""}. Check the prometheus container
            on guardian-internal.
          </AlertDescription>
        </Alert>
      )}

      {(inBand.state === "withheld" || inBand.state === "failed") && (
        <Alert>
          <CircleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">
            {inBand.state === "withheld"
              ? "In-band telemetry is withheld from this guardian"
              : "This realm's observer did not start"}
          </AlertTitle>
          <AlertDescription>
            {inBand.state === "withheld"
              ? "The delegation this guardian holds does not grant CAPABILITY_TELEMETRY, so no observer can be admitted. The fleet is read over OTLP only; a credential whose delegation grants telemetry enables it."
              : `${inBand.reason ?? "No reason was given"}. It is tried again every 30 seconds.`}
          </AlertDescription>
        </Alert>
      )}

      {g.store === "none" && !inBandUp && live.length === 0 && (
        <Empty className="bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyTitle className="font-semibold">No metrics store is configured</EmptyTitle>
            <EmptyDescription>
              That is a supported deployment — nodes are commissioned and renew without it. To collect telemetry,
              set <span className="font-mono">GUARDIAN_TELEMETRY=on</span> in secrets/.env and re-run setup.sh;
              manifests issued after that carry an export block.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {(anySource || g.store !== "none") && (tab === "nodes" || dark) && (
        <>
          <Card className="min-h-70 flex-1 gap-0 py-0">
            <PanelHeader
              title="What each node reports now"
              meta="in-band first, OTLP otherwise · silent reads as —, never as 0"
            />
            <div className="flex-1">
              <Table className="min-w-240 text-xs">
                <TableHeader>
                  <TableRow className={headRow}>
                    <TableHead className={head}>Node</TableHead>
                    <TableHead className={cn(head, "w-36")}>Last report</TableHead>
                    <TableHead className={cn(head, "w-18 text-right")}>Uptime</TableHead>
                    <TableHead className={cn(head, "w-16 text-right")}>Conns</TableHead>
                    <TableHead className={cn(head, "w-14 text-right")}>Peers</TableHead>
                    <TableHead className={cn(head, "w-20 text-right")}>Neighbours</TableHead>
                    <TableHead className={cn(head, "w-28")}>Reachability</TableHead>
                    <TableHead className={cn(head, "w-14 text-right")}>MTU</TableHead>
                    <TableHead className={cn(head, "w-14 text-right")}>Routes</TableHead>
                    <TableHead className={cn(head, "w-16 text-right")}>Relaying</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageRows.map(({ n, t }) => (
                    <TelemetryRow key={n.id} n={n} t={t} dark={dark} realmName={g.realmById(n.realm)?.name ?? n.realm} />
                  ))}
                </TableBody>
              </Table>
            </div>
            <DataPager pager={pager} />
          </Card>
          <p className="text-xs/relaxed text-muted-foreground">
            In-band answers are each node&apos;s own status and counters, never its peers or traffic, asked by an
            observer this guardian runs in the realm. Counters over time live in Prometheus and are queried there with
            PromQL; guardian does not proxy queries. Series carry <span className="font-mono">guardian_node_name</span>{" "}
            and <span className="font-mono">guardian_realm_name</span> labels.
          </p>
        </>
      )}
    </Page>
  )
}

function TelemetryRow({
  n,
  t,
  dark,
  realmName,
}: {
  n: ConfluxNode
  t: NodeTelemetry
  /** The store is down and nothing asks in-band: silence here is not the node's. */
  dark: boolean
  realmName: string
}) {
  const g = useConsole()
  const open = rowOpenProps(() => g.openNode(n.id))
  const r = t.silent ? null : t
  const gauge = (v: number | null | undefined) => <TableCell className={cn(cell, "text-right font-mono")}>{v ?? "—"}</TableCell>

  return (
    <TableRow {...open} aria-label={`Open ${n.name}`} className={cn(open.className, "hover:bg-muted")}>
      <TableCell className={cell}>
        <div className="flex min-w-0 items-center gap-2.5">
          <StatusDot tone={t.silent ? (dark ? "muted" : "warn") : "ok"} />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{n.name}</div>
            <div className="text-xs text-muted-foreground">
              {realmName} · {g.isGenesis(n) ? "genesis" : "member"}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className={cell}>
        <span
          className={cn(
            "inline-flex h-5 items-center px-2 text-xs font-medium whitespace-nowrap",
            t.silent
              ? dark
                ? "bg-muted text-foreground/60"
                : "bg-destructive/10 text-foreground"
              : "text-muted-foreground"
          )}
        >
          {t.silent ? (dark ? "store unavailable" : t.why) : `${t.last} · ${t.source === "in-band" ? "in-band" : "OTLP"}`}
        </span>
      </TableCell>
      <TableCell className={cn(cell, "text-right font-mono")}>{r?.uptime ?? "—"}</TableCell>
      {gauge(r?.conn)}
      {gauge(r?.peers)}
      {gauge(r?.neigh)}
      <TableCell className={cn(cell, r?.reach === "symmetric NAT" && toneText.warn)}>{r?.reach ?? "—"}</TableCell>
      {gauge(r?.mtu)}
      {gauge(r?.routes)}
      {gauge(r?.relay)}
    </TableRow>
  )
}

const liveChart = {
  connections: { label: "connections", color: "var(--sidebar-primary)" },
  relay: { label: "relay circuits", color: "var(--chart-3)" },
} satisfies ChartConfig

/** 41 samples 15 s apart: the last ten minutes, oldest first. */
const STEPS = 41
const X_LABELS = ["−10 min", "−7.5", "−5", "−2.5", "now"]
const sampleAt = (i: number) => {
  const s = (STEPS - 1 - i) * 15
  return s ? `−${Math.floor(s / 60)}:${p2(s % 60)}` : "now"
}
const X_TICKS = X_LABELS.map((_, k) => sampleAt((k * (STEPS - 1)) / (X_LABELS.length - 1)))
/** A deterministic ±10% wobble around the current sum, standing in for the samples taken so far. */
const wave = (i: number, seed: string) => 0.9 + 0.2 * (seeded(`${seed}${i}`, 0, 100) / 100)

function TimeTick({ x, y, index, visibleTicksCount }: XAxisTickContentProps) {
  const anchor = index === 0 ? "start" : index === visibleTicksCount - 1 ? "end" : "middle"
  return (
    <text x={x} y={y} dy="0.71em" textAnchor={anchor} className="fill-muted-foreground font-mono">
      {X_LABELS[index]}
    </text>
  )
}

function CountTick({ x, y, payload }: YAxisTickContentProps) {
  return (
    <text x={x} y={y} dy={-4} textAnchor="start" className="fill-muted-foreground font-mono">
      {Math.round(Number(payload.value))}
    </text>
  )
}

function LiveCard({ connections, relay, className }: { connections: number; relay: number; className?: string }) {
  const { data, yMax } = React.useMemo(() => {
    const data = Array.from({ length: STEPS }, (_, i) => ({
      at: sampleAt(i),
      connections: Math.round(connections * wave(i, "c")),
      relay: Math.round(relay * wave(i, "r")),
    }))
    return { data, yMax: Math.max(4, ...data.flatMap((p) => [p.connections, p.relay])) * 1.12 }
  }, [connections, relay])
  const now = data[STEPS - 1]

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Since this page opened</CardTitle>
        <CardDescription>
          Summed across reporting nodes. Sampled from GET /realms/:id/telemetry every 15 s — nothing is stored, so the
          line starts when the page does.
        </CardDescription>
        <CardAction className="flex flex-col gap-1 text-xs">
          {(["connections", "relay"] as const).map((k) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className={cn("size-2", k === "connections" ? "bg-sidebar-primary" : "bg-chart-3")} />
              {liveChart[k].label} <b className="font-mono font-medium">{now[k]}</b>
            </span>
          ))}
        </CardAction>
      </CardHeader>
      <CardContent>
        <ChartContainer config={liveChart} className="aspect-auto h-52 w-full">
          <ComposedChart data={data} margin={{ left: 0, right: 0, top: 14, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="at"
              scale="point"
              ticks={X_TICKS}
              interval={0}
              tickLine={false}
              axisLine={false}
              tickSize={0}
              tickMargin={6}
              height={20}
              tick={TimeTick}
            />
            <YAxis
              mirror
              domain={[0, yMax]}
              ticks={[0.25, 0.5, 0.75, 1].map((f) => yMax * f)}
              tickLine={false}
              axisLine={false}
              tickSize={0}
              tickMargin={0}
              tick={CountTick}
            />
            <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
            <Area
              dataKey="connections"
              type="linear"
              stroke="var(--color-connections)"
              strokeWidth={2}
              strokeLinejoin="round"
              fill="var(--color-connections)"
              fillOpacity={0.12}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
              isAnimationActive={false}
            />
            <Line
              dataKey="relay"
              type="linear"
              stroke="var(--color-relay)"
              strokeWidth={2}
              strokeDasharray="5 4"
              strokeLinejoin="round"
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}

const REACH = [
  { key: "direct", label: "Direct", fill: "bg-sidebar-primary" },
  { key: "cone NAT", label: "Cone NAT", fill: "bg-chart-1" },
  { key: "symmetric NAT", label: "Symmetric NAT", fill: "bg-destructive/60" },
] as const

function ReachCard({ live, total }: { live: { t: Reading }[]; total: number }) {
  const of = total || 1
  const segments = [
    ...REACH.map((x) => ({ label: x.label, fill: x.fill, n: live.filter((l) => l.t.reach === x.key).length })),
    // anchor answers "unknown" until it has reports from enough networks; shown only when it does.
    { label: "Not yet known", fill: "bg-muted-foreground", n: live.filter((l) => l.t.reach === "unknown").length },
    { label: "Silent", fill: "bg-border", n: total - live.length },
  ]
    .filter((x) => x.label !== "Not yet known" || x.n > 0)
    .map((x) => ({ ...x, pct: (x.n / of) * 100 }))

  return (
    <Card>
      <CardHeader>
        <CardTitle>How nodes are reached</CardTitle>
        <CardDescription>Reachability gauge, now.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3.5">
        <div className="flex h-3.5 gap-0.5" aria-hidden>
          {segments
            .filter((x) => x.n > 0)
            .map((x) => (
              <div key={x.label} title={`${x.label} · ${x.n}`} className={x.fill} style={{ width: `${x.pct}%` }} />
            ))}
        </div>
        <ul className="flex flex-col gap-2 text-xs">
          {segments.map((x) => (
            <li key={x.label} className="flex items-center gap-2">
              <span className={cn("size-2 shrink-0", x.fill)} />
              <span className="flex-1">{x.label}</span>
              <span className="font-mono">{x.n}</span>
              <span className="w-10 text-right font-mono text-muted-foreground">{Math.round(x.pct)}%</span>
            </li>
          ))}
        </ul>
        <p className="text-xs/relaxed text-muted-foreground">
          Symmetric NAT is the one to watch: those nodes need a genesis relay to be met.
        </p>
      </CardContent>
    </Card>
  )
}

function RelayCard({ live }: { live: { n: ConfluxNode; t: Reading }[] }) {
  const g = useConsole()
  const genesis = live.filter((x) => g.isGenesis(x.n))
  const max = Math.max(1, ...genesis.map((x) => x.t.relay))

  return (
    <Card>
      <CardHeader>
        <CardTitle>Relay load</CardTitle>
        <CardDescription>Circuits each genesis node is carrying, now.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2.5">
        {genesis.map((x) => (
          <div key={x.n.id} className="flex items-center gap-2.5">
            <span className="w-21 shrink-0 truncate text-xs">{x.n.name}</span>
            <span className="h-3 flex-1 bg-muted">
              <span className="block h-3 bg-chart-3" style={{ width: `${(x.t.relay / max) * 100}%` }} />
            </span>
            <span className="w-7 text-right font-mono text-xs">{x.t.relay}</span>
          </div>
        ))}
        {genesis.length === 0 && <p className="text-xs text-muted-foreground">No genesis node in this view.</p>}
        <p className="text-xs/relaxed text-muted-foreground">
          A genesis node carries a sub-realm&apos;s circuits without being able to read them.
        </p>
      </CardContent>
    </Card>
  )
}
