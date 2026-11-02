"use client"

import * as React from "react"
import { ChevronRightIcon, CircleAlertIcon } from "lucide-react"
import { cn } from "cn"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { RequireCredential } from "@/components/console/first-run"
import { InfoTip } from "@/components/console/info-tip"
import {
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  Segmented,
  StatGrid,
  StatTile,
  StatusDot,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { LineSwatch, SeriesChart } from "@/components/console/node-telemetry/charts"
import { useConsole, useRefreshTelemetry } from "@/hooks/use-console"
import { useRealmHour } from "@/hooks/use-telemetry"
import type { ApiMetricChart } from "@/lib/guardian/api-types"
import { toneFill, toneText } from "@/lib/guardian/tone"
import type { ConfluxNode, NodeTelemetry, Reachability } from "@/lib/guardian/types"

type TelemetryTab = "overview" | "nodes"

type HeardFilter = "all" | "reporting" | "silent"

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

  const refresh = useRefreshTelemetry(realmId)
  const [heard, setHeard] = React.useState<HeardFilter>("all")
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()

  const nodes = g.active.filter((n) => n.realm === realmId)
  const readings = nodes.map((n) => ({ n, t: g.telemetryOf(n) }))
  const live = readings.flatMap(({ n, t }) => (t.silent ? [] : [{ n, t }]))
  const searched = readings.filter(({ n }) => !q || n.name.toLowerCase().includes(q))
  const shown = searched.filter(({ t }) => heard === "all" || (heard === "silent" ? t.silent : !t.silent))
  const { pageRows, pager } = usePager(shown, 20, `${realmId}|${heard}|${q}`)

  const ok = g.store === "ok"
  const down = g.store === "down"
  const inBand = g.inBandOf(realmId)
  const inBandUp = inBand.state === "running"
  // Either path is enough to read the fleet: the admin node asks every node
  // whatever the metrics store is doing.
  const anySource = ok || inBandUp || live.length > 0
  const dark = down && !inBandUp
  const silent = nodes.length - live.length

  return (
    <Page className="flex-1">
      <PageHeader
        title="Telemetry"
        description="What each node reports now, and its history."
        info={{
          label: "About telemetry",
          text: "Now comes in-band, from this guardian's own admin node in each realm; history comes over OTLP into Prometheus, under anchor's own metric names. Nodes come from the database, so one that never reported still shows.",
        }}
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
              note={inBandUp ? "this realm's admin node · asks every 30 s" : (inBand.reason ?? "no admin node in this realm")}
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
            <LastHourCard className="lg:col-span-2" realmId={realmId} />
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
            {inBandUp ? ", and the figures here come in-band from the admin node" : ""}. Check the prometheus container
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
              : "This realm's admin node did not start"}
          </AlertTitle>
          <AlertDescription>
            {inBand.state === "withheld"
              ? "The delegation this guardian holds does not grant CAPABILITY_TELEMETRY, so no admin node can order it. The fleet is read over OTLP only; a credential whose delegation grants telemetry enables it."
              : `${inBand.reason ?? "No reason was given"}. It is tried again on the next round.`}
          </AlertDescription>
        </Alert>
      )}

      {g.store === "none" && !inBandUp && live.length === 0 && (
        <Empty className="bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyTitle className="font-semibold">No metrics store is configured</EmptyTitle>
            <EmptyDescription>
              Nodes are commissioned and renew without it, and every manifest still carries an export block. Point{" "}
              <span className="font-mono">GUARDIAN_PROMETHEUS_URL</span> in secrets/.env at the stack&apos;s Prometheus
              and re-run setup.sh to read what they send.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {(anySource || g.store !== "none") && (tab === "nodes" || dark) && (
        <>
          <Card className="min-h-70 flex-1 gap-0 py-0">
            <PanelHeader
              title={
                <span className="flex items-center gap-1.5">
                  What each node reports now
                  <InfoTip label="About these readings">
                    In-band answers are each node&apos;s own status and counters, asked by this guardian&apos;s admin
                    node; OTLP fills in otherwise. Silent reads as —, never as 0. History is in Prometheus, labelled
                    guardian_node_name and guardian_realm_name.
                  </InfoTip>
                </span>
              }
              meta="in-band first, OTLP otherwise"
            />
            <DataToolbar>
              <TableSearch value={query} onChange={setQuery} placeholder="Node name" label="Search nodes" />
              <Segmented
                label="Filter by reporting"
                value={heard}
                onValueChange={setHeard}
                items={[
                  { value: "all", label: "All", count: searched.length },
                  { value: "reporting", label: "Reporting", count: searched.filter(({ t }) => !t.silent).length },
                  { value: "silent", label: "Silent", count: searched.filter(({ t }) => t.silent).length },
                ]}
              />
              <TableRefresh refresh={refresh} label="Refresh readings" />
            </DataToolbar>
            <div className="flex-1">
              <ul aria-label="What each node reports now" className="divide-y md:hidden">
                {pageRows.map(({ n, t }) => (
                  <li key={n.id}>
                    <TelemetryListItem n={n} t={t} dark={dark} />
                  </li>
                ))}
              </ul>
              <Table className="min-w-240 text-xs max-md:hidden">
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
                <TableRows animateKey={`${realmId}|${heard}|${pager.page}|${pager.size}`}>
                  {pageRows.map(({ n, t }) => (
                    <TelemetryRow key={n.id} n={n} t={t} dark={dark} realmName={g.realmById(n.realm)?.name ?? n.realm} />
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
            <DataPager pager={pager} />
          </Card>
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
  const openIt = () => g.openNode(n.id)
  const open = rowOpenProps(openIt)
  const r = t.silent ? null : t
  const gauge = (v: number | null | undefined) => <TableCell className={cn(cell, "text-right font-mono")}>{v ?? "—"}</TableCell>

  return (
    <TableRow {...open} className={cn(open.className, "hover:bg-muted")}>
      <TableCell className={cell}>
        <div className="flex min-w-0 items-center gap-2.5">
          <StatusDot tone={t.silent ? (dark ? "muted" : "warn") : "ok"} />
          <div className="min-w-0">
            <RowOpenButton name={n.name} onOpen={openIt} className="block w-full text-sm font-medium">
              {n.name}
            </RowOpenButton>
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

/** One node on a phone: the row opens it, and says when it was last heard from and how. */
function TelemetryListItem({ n, t, dark }: { n: ConfluxNode; t: NodeTelemetry; dark: boolean }) {
  const g = useConsole()
  return (
    <button
      type="button"
      onClick={() => g.openNode(n.id)}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <StatusDot tone={t.silent ? (dark ? "muted" : "warn") : "ok"} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          <span className="sr-only">Open </span>
          {n.name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {t.silent ? (dark ? "store unavailable" : t.why) : `${t.last} · ${t.source === "in-band" ? "in-band" : "OTLP"}`}
        </span>
      </span>
      {!t.silent && (
        <span className="shrink-0 text-right font-mono text-xs">
          {t.conn ?? "—"} <span className="font-sans text-muted-foreground">conns</span>
        </span>
      )}
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

/**
 * The realm's last hour, summed across its nodes, from Prometheus: what its
 * nodes exported over OTLP, every 30 s. Drawn with the node panel's chart, so a
 * fleet line and a node line read the same way.
 */
function LastHourCard({ realmId, className }: { realmId: string; className?: string }) {
  const g = useConsole()
  const q = useRealmHour(realmId, { enabled: true, poll: g.live })
  const h = q.data

  const chart: ApiMetricChart | null =
    h?.prometheus === "ok" && h.connections && h.relay
      ? {
          id: "hour",
          group: "Connectivity",
          title: "The last hour",
          unit: "count",
          series: [
            { key: "connections", label: "connections", points: h.connections },
            { key: "relay", label: "relay circuits", points: h.relay },
          ],
          breakdown: null,
        }
      : null

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>The last hour</CardTitle>
        <CardDescription>Summed across this realm&apos;s nodes, from Prometheus every 30 s.</CardDescription>
        {chart && (
          <CardAction className="flex flex-col gap-1 text-xs">
            {chart.series.map((s, i) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <LineSwatch dashed={i === 1} />
                {s.label} <b className="font-mono font-medium">{s.points.at(-1)?.[1] ?? "—"}</b>
              </span>
            ))}
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {chart && h?.start !== undefined && h.end !== undefined ? (
          <SeriesChart chart={chart} start={h.start} end={h.end} />
        ) : (
          <p className="text-xs text-muted-foreground">
            {q.isPending
              ? "Reading Prometheus…"
              : h?.prometheus === "none"
                ? "No metrics store is configured on this deployment."
                : "Prometheus cannot be reached right now."}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

/** How each known reachability class is drawn; its name is anchor's, from `REACHABILITY`. */
const REACH_FILL: [Exclude<Reachability, "unknown">, string][] = [
  ["public", toneFill.ok],
  // Neither good nor bad, so a chart colour rather than a status tone.
  ["cone NAT", "bg-chart-1"],
  ["symmetric NAT", toneFill.warn],
]

function ReachCard({ live, total }: { live: { t: Reading }[]; total: number }) {
  const of = total || 1
  const segments = [
    ...REACH_FILL.map(([reach, fill]) => ({
      label: reach.charAt(0).toUpperCase() + reach.slice(1),
      fill,
      n: live.filter((l) => l.t.reach === reach).length,
    })),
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
