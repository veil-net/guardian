"use client"

import * as React from "react"
import { ChevronRightIcon, CircleAlertIcon } from "lucide-react"
import { cn } from "cn"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { ScopeControls } from "@/components/console/discover/scope"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCredential } from "@/components/console/first-run"
import { InfoTip } from "@/components/console/info-tip"
import {
  dataPanel,
  dataPanelBody,
  FigureStrip,
  Loading,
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
import { HourCard, ReachCard } from "@/components/console/protect/overview-panels"
import { machineState, REACH_WORD, StateMark } from "@/components/console/protect/vocabulary"
import { useConsole, useRefreshTelemetry, type NodeView } from "@/hooks/use-console"
import { useRealmFlows, useRealmHour, useRefreshRealmFlows } from "@/hooks/use-telemetry"
import type { ApiRealmFlow } from "@/lib/guardian/api-types"
import { plural, short } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"
import { toneText } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"

type HeardFilter = "all" | "reporting" | "silent"

const WINDOWS = ["15m", "1h", "24h"] as const
type FlowWindow = (typeof WINDOWS)[number]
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
  return (
    <RequireCredential>
      <Telemetry />
    </RequireCredential>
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
      return `/protect/telemetry${s ? `?${s}` : ""}`
    }
  )
  const realmId = params.realm || (g.rootRealm?.id ?? g.realms[0].id)
  const realm = g.realmById(realmId)
  const realmName = realm ? g.realmLabel(realm) : realmId

  const hour = useRealmHour(realmId, { enabled: true, poll: g.live })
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

  return (
    <Page className="flex-1">
      <PageHeader
        title="Telemetry"
        scope={<RealmScope place="page" />}
        description={`Current readings and the last hour for nodes in ${realmName}.`}
        info={{
          label: "About telemetry",
          text: "Current readings come in-band from this guardian's admin node in each realm; history comes over OTLP into Prometheus, under anchor's metric names. Nodes are listed from the database, so a node that has never reported is still shown.",
        }}
      >
        <ScopeControls>
          <span className="flex items-center gap-1.5 text-sm">
            <StatusDot tone={inBandUp ? "ok" : "warn"} label={inBandUp ? "running" : inBand.state} className="size-2" />
            In-band {inBandUp ? "running" : inBand.state}
            <span className="text-muted-foreground">· metrics store {ok ? "up" : down ? "down" : "none"}</span>
          </span>
        </ScopeControls>
      </PageHeader>

      {down && (
        <Alert variant="destructive" className="border-destructive/30 dark:bg-destructive/10">
          <CircleAlertIcon />
          <AlertTitle className="font-semibold">Prometheus is unreachable (503)</AlertTitle>
          <AlertDescription>
            Only the metrics store is affected: nodes continue to renew
            {inBandUp ? ", and current readings still come in-band from the admin node" : ""}. Check the prometheus
            container on the guardian-internal network.
          </AlertDescription>
        </Alert>
      )}

      {(inBand.state === "withheld" || inBand.state === "failed") && (
        <Alert>
          <CircleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">
            {inBand.state === "withheld"
              ? "In-band telemetry is not permitted for this guardian"
              : "This realm's admin node did not start"}
          </AlertTitle>
          <AlertDescription>
            {inBand.state === "withheld"
              ? "This guardian's delegation does not grant CAPABILITY_TELEMETRY, so admin nodes cannot request telemetry. Nodes are read over OTLP only; a credential that grants telemetry enables it."
              : `${inBand.reason ?? "No reason was given"}. It is retried on the next cycle.`}
          </AlertDescription>
        </Alert>
      )}

      {g.store === "none" && !inBandUp && live.length === 0 && (
        <Empty className="bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyTitle className="font-semibold">No metrics store is configured</EmptyTitle>
            <EmptyDescription>
              Nodes are commissioned and renew without it, and every manifest still includes an export block. Set{" "}
              <span className="font-mono">GUARDIAN_PROMETHEUS_URL</span> in secrets/.env to the stack&apos;s Prometheus
              and re-run setup.sh.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {anySource && (
        <>
          <FigureStrip
            label={`${realmName} now`}
            className="max-sm:[&>*:last-child:nth-child(odd)]:col-span-2 lg:grid-cols-5"
            figures={[
              { key: "reporting", label: "Reporting", value: live.length, of: `of ${nodes.length}` },
              { key: "connections", label: "Connections", value: live.reduce((sum, { t }) => sum + t.conn, 0) },
              { key: "peers", label: "Median peers known", value: median ?? "—" },
              { key: "relay", label: "Relay circuits", value: live.reduce((sum, { t }) => sum + t.relay, 0) },
              {
                key: "networks",
                label: "Networks served",
                value: serving.reduce((sum, { t }) => sum + t.routes, 0),
                note: serving.length ? `by ${serving.map(({ n }) => n.name).join(", ")}` : undefined,
              },
            ]}
          />

          <div className="grid items-stretch gap-4 lg:grid-cols-2">
            <HourCard hour={hour.data} pending={hour.isPending} meta={`Sum across nodes in ${realmName}`} />
            <ReachCard readings={readings} title="Reachability" figures={false} />
          </div>
        </>
      )}

      {(anySource || g.store !== "none") && <EachMachine realmId={realmId} realmName={realmName} readings={readings} dark={dark} />}

      {g.can.audit && (
        <LargestFlows
          realmId={realmId}
          realmName={realmName}
          window={params.window}
          top={params.top}
          onWindow={(window) => set({ window })}
          onTop={(top) => set({ top })}
        />
      )}
    </Page>
  )
}

/** Each node's last reading in the realm: in-band first, OTLP otherwise, no reading as none. */
function EachMachine({
  realmId,
  realmName,
  readings,
  dark,
}: {
  realmId: string
  realmName: string
  readings: { n: NodeView; t: NodeTelemetry }[]
  /** The store is down and nothing asks in-band: a missing reading here is not the node's. */
  dark: boolean
}) {
  const refresh = useRefreshTelemetry(realmId)
  const [heard, setHeard] = React.useState<HeardFilter>("all")
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const searched = readings.filter(({ n }) => !q || n.name.toLowerCase().includes(q))
  const shown = searched.filter(({ t }) => heard === "all" || (heard === "silent" ? t.silent : !t.silent))
  const { pageRows, pager } = usePager(shown, 20, `${realmId}|${heard}|${q}`)

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Current readings
            <InfoTip label="About these readings">
              In-band readings are each node&apos;s status and counters, requested by this guardian&apos;s admin node;
              OTLP is used otherwise. A node that is not reporting shows —, never 0. History is in Prometheus, labelled
              guardian_node_name and guardian_realm_name.
            </InfoTip>
          </span>
        }
        meta="From the realm's admin node or the node's OTLP export"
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
        <Table className="min-w-250 text-xs max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Node</TableHead>
              <TableHead className={cn(head, "w-20")}>Source</TableHead>
              <TableHead className={cn(head, "w-28")}>Last seen</TableHead>
              <TableHead className={cn(head, "w-18 text-right")}>Uptime</TableHead>
              <TableHead className={cn(head, "w-22 text-right")}>Connections</TableHead>
              <TableHead className={cn(head, "w-14 text-right")}>Peers</TableHead>
              <TableHead className={cn(head, "w-20 text-right")}>Neighbours</TableHead>
              <TableHead className={cn(head, "w-32 pl-4")}>Reached</TableHead>
              <TableHead className={cn(head, "w-14 text-right")}>MTU</TableHead>
              <TableHead className={cn(head, "w-18 text-right")}>Networks</TableHead>
              <TableHead className={cn(head, "w-14 text-right")}>Relay</TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${realmId}|${heard}|${pager.page}|${pager.size}`}>
            {pageRows.map(({ n, t }) => (
              <ReadingRow key={n.id} n={n} t={t} dark={dark} />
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
  )
}

/** When it was last seen; for one not reporting, "Never" when it never has, else a dash beside its state. */
function heardText(t: NodeTelemetry, dark: boolean) {
  if (!t.silent) return t.last
  if (dark) return "Store unavailable"
  return t.why === "never reported" ? "Never" : "—"
}

function ReadingRow({ n, t, dark }: { n: NodeView; t: NodeTelemetry; dark: boolean }) {
  const g = useConsole()
  const openIt = () => g.openNode(n.id)
  const open = rowOpenProps(openIt)
  const r = t.silent ? null : t
  const gauge = (v: number | null | undefined) => <TableCell className={cn(cell, "text-right font-mono")}>{v ?? "—"}</TableCell>

  return (
    <TableRow {...open} className={cn(open.className, "hover:bg-muted")}>
      <TableCell className={cell}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <RowOpenButton name={n.name} onOpen={openIt} className="block w-full font-mono text-sm font-medium">
            {n.name}
          </RowOpenButton>
          <StateMark state={machineState(n, t)} className="text-muted-foreground" />
        </div>
      </TableCell>
      <TableCell className={cell}>
        {r ? <Badge variant="outline">{r.source === "in-band" ? "in-band" : "OTLP"}</Badge> : <span className="text-muted-foreground">None</span>}
      </TableCell>
      <TableCell className={cn(cell, "text-muted-foreground")}>{heardText(t, dark)}</TableCell>
      <TableCell className={cn(cell, "text-right font-mono")}>{r?.uptime ?? "—"}</TableCell>
      {gauge(r?.conn)}
      {gauge(r?.peers)}
      {gauge(r?.neigh)}
      <TableCell className={cn(cell, "pl-4", r?.reach === "symmetric NAT" && toneText.warn)}>{r ? REACH_WORD[r.reach] : "—"}</TableCell>
      {gauge(r?.mtu)}
      {gauge(r?.routes)}
      {gauge(r?.relay)}
    </TableRow>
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
 * The realm's largest flows across its members, a flow between two members
 * counted once: who talks to whom, on what, and how much. An auditor's and
 * up; read when the window or the count changes, never polled.
 */
function LargestFlows({
  realmId,
  realmName,
  window,
  top,
  onWindow,
  onTop,
}: {
  realmId: string
  realmName: string
  window: FlowWindow
  top: number
  onWindow: (w: FlowWindow) => void
  onTop: (t: number) => void
}) {
  const g = useConsole()
  const flows = useRealmFlows(realmId, { window, top, enabled: g.can.audit })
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
        meta={f?.prometheus === "ok" ? `${bytes(total)} in the largest ${plural(all.length, "flow")}` : undefined}
      />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Node, peer, port or address" label="Search flows" />
        <Segmented label="Flow window" value={window} onValueChange={onWindow} items={WINDOWS.map((w) => ({ value: w, label: w }))} />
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
        <Loading label="Querying Prometheus…" lines={5} className="p-4" />
      ) : flows.error ? (
        <Note className="m-4">{flows.error.message}</Note>
      ) : f?.prometheus !== "ok" ? (
        <Note className="m-4">
          {f?.prometheus === "none" ? "No metrics store is configured on this deployment." : "Prometheus is unreachable."}
        </Note>
      ) : all.length === 0 ? (
        <p className="p-4 text-xs text-muted-foreground">No flows reported in {realmName} in this window.</p>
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
            <Table className="min-w-180 text-xs max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={head}>Reported by</TableHead>
                  <TableHead className={head}>Peer</TableHead>
                  <TableHead className={cn(head, "w-24")}>Transport</TableHead>
                  <TableHead className={head}>Destination</TableHead>
                  <TableHead className={cn(head, "w-28 text-right")}>Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${realmId}|${window}|${top}|${pager.page}|${pager.size}`}>
                {pageRows.map((x, i) => (
                  <TableRow key={`${x.node}:${x.peer}:${x.transport}:${x.port}:${i}`} className="hover:bg-transparent">
                    <TableCell className={cn(cell, "font-mono font-medium")}>{nameOf(x)}</TableCell>
                    <TableCell className={cn(cell, "font-mono")}>{peerOf(x)}</TableCell>
                    <TableCell className={cn(cell, "font-mono")}>{x.transport}</TableCell>
                    <TableCell className={cn(cell, "font-mono wrap-anywhere")}>{toOf(x)}</TableCell>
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
