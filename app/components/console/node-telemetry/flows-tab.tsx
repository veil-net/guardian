"use client"

import * as React from "react"
import { ArrowDownIcon, ArrowUpIcon, SearchIcon, XIcon } from "lucide-react"

import { InfoTip } from "@/components/console/info-tip"
import { Eyebrow, Loading, Segmented } from "@/components/console/primitives"
import { DataPager, usePager } from "@/components/console/data-pager"
import { TableRefresh } from "@/components/console/data-toolbar"
import { observeCommand } from "@/components/console/inventory/vocabulary"
import { Note } from "@/components/console/node-telemetry/note"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useNodeFlows, useRefreshNodeFlows, type FlowWindow } from "@/hooks/use-node-metrics"
import type { Refresh } from "@/hooks/use-refresh"
import type { ApiFlow } from "@/lib/guardian/api-types"
import { short } from "@/lib/guardian/format"
import { bytes, compact } from "@/lib/guardian/metric-format"
import { cn } from "cn"
import { ReadError } from "@/components/console/states"

const WINDOWS: { value: FlowWindow; label: string }[] = [
  { value: "15m", label: "15m" },
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
]

/** `fd7a:…:1` → shortened in the middle, whole on hover. */
const addr = (a: string) => (a.length > 22 ? `${a.slice(0, 10)}…${a.slice(-9)}` : a)

/** The ICMPv6 messages a flow is likely to be, by type. */
const ICMPV6: Record<number, string> = {
  1: "destination unreachable",
  2: "packet too big",
  3: "time exceeded",
  4: "parameter problem",
  128: "echo request",
  129: "echo reply",
  133: "router solicitation",
  134: "router advertisement",
  135: "neighbour solicitation",
  136: "neighbour advertisement",
  137: "redirect",
}

/**
 * What the destination port says. For ICMPv6 anchor puts the message there,
 * `type << 8 | code`: 32768 is an echo request.
 */
const service = (f: ApiFlow): string | null => {
  if (!f.port) return null
  if (f.transport !== "icmpv6") return `port ${f.port}`
  const type = Number(f.port) >> 8
  const code = Number(f.port) & 0xff
  return ICMPV6[type] ?? `type ${type} code ${code}`
}

const peerOf = (f: ApiFlow) => f.peerName ?? short(f.peer)

/** Everything a search can match in a flow, lower-cased. */
const haystack = (f: ApiFlow) =>
  [f.peerName, f.peer, f.transport, f.source, f.destination, f.sourceIpv4, f.destinationIpv4, f.port, service(f)]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()

type SortKey = "total" | "peer" | "sent" | "received"
interface Sort {
  by: SortKey
  desc: boolean
}

const ALL = "all"

const compare: Record<SortKey, (a: ApiFlow, b: ApiFlow) => number> = {
  total: (a, b) => a.outBytes + a.inBytes - (b.outBytes + b.inBytes),
  peer: (a, b) => peerOf(a).localeCompare(peerOf(b)),
  sent: (a, b) => a.outBytes - b.outBytes,
  received: (a, b) => a.inBytes - b.inBytes,
}

/** Distinct values of `key` among `flows`, with how many flows have each, most first. */
function countsOf(flows: ApiFlow[], key: (f: ApiFlow) => string) {
  const counts = new Map<string, number>()
  for (const f of flows) counts.set(key(f), (counts.get(key(f)) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

/**
 * Who this node talks to, on what, and how much: its flow records, as the
 * collector summed them into Prometheus. Auditor and above — the API refuses
 * anyone else, and the sheet does not offer the tab to them.
 */
export function FlowsTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const [window, setWindow] = React.useState<FlowWindow>("1h")
  const q = useNodeFlows(n.realm, n.id, window, { enabled: g.can.audit, poll: g.live })
  const refresh = useRefreshNodeFlows(n.realm, n.id, window)

  const windowControl = <Segmented label="Flow window" value={window} onValueChange={setWindow} items={WINDOWS} />

  const body = (() => {
    if (q.isPending) return <Loading label="Querying Prometheus…" lines={5} />
    if (q.error) return <ReadError title="Flows could not be loaded" error={q.error} retry={q} className="p-0" />
    const f = q.data
    const arrived = (f.flows?.length ?? 0) + (f.circuits?.length ?? 0) > 0
    if (!f.exportsFlows && !arrived) {
      // A phone has no command to run: its observer is the app's, and cannot yet run beside its tunnel.
      if (n.isPhone) return <Note>This phone does not export flow records: its observer cannot yet run beside its tunnel.</Note>
      return (
        <Note>
          <span className="inline-flex items-center gap-1.5">
            This node does not export flow records.
            <InfoTip label="How to enable flow records">
              It was commissioned with Observe traffic off. To enable it, run{" "}
              <span className="font-mono">{observeCommand(g.deployment.otlpEndpoint)}</span> on the node.
            </InfoTip>
          </span>
        </Note>
      )
    }
    if (f.prometheus !== "ok") {
      return (
        <Note>
          {f.prometheus === "none"
            ? "No metrics store is configured on this deployment."
            : "Prometheus is unreachable."}
        </Note>
      )
    }
    const flows = f.flows ?? []
    const circuits = f.circuits ?? []
    return (
      <>
        {!f.exportsFlows && (
          <Note>
            {n.isPhone
              ? "Commissioned without flow records, which were later enabled on the phone. These are the records it sent."
              : "Commissioned without flow records, which were later enabled in its conflux.json. These are the records it sent."}
          </Note>
        )}
        {flows.length ? (
          <FlowTable flows={flows} total={f.total ?? flows.length} window={window} refresh={refresh} />
        ) : (
          <Note>No flow records in the last {window}. Active flows are reported every 60 seconds.</Note>
        )}
        {circuits.length > 0 && (
          <section className="flex flex-col gap-2">
            <Eyebrow>Relayed traffic</Eyebrow>
            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead className="text-right">Bytes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {circuits.map((c) => (
                  <TableRow key={`${c.from}${c.next}`}>
                    <TableCell className="font-mono">{c.fromName ?? short(c.from)}</TableCell>
                    <TableCell className="font-mono">{c.nextName ?? short(c.next)}</TableCell>
                    <TableCell className="text-right font-mono">{bytes(c.bytes)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-xs text-foreground/60">Hops and byte counts only; a relay cannot see whose traffic it carries.</p>
          </section>
        )}
      </>
    )
  })()

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-foreground/60">Flows in the selected window, with totals so far</span>
        {windowControl}
      </div>
      {body}
    </div>
  )
}

function FlowTable({
  flows,
  total,
  window,
  refresh,
}: {
  flows: ApiFlow[]
  total: number
  window: FlowWindow
  refresh: Refresh
}) {
  const [search, setSearch] = React.useState("")
  const [transport, setTransport] = React.useState(ALL)
  const [peer, setPeer] = React.useState(ALL)
  const [sort, setSort] = React.useState<Sort>({ by: "total", desc: true })

  const needle = search.trim().toLowerCase()
  const bySearch = (f: ApiFlow) => !needle || haystack(f).includes(needle)
  const byTransport = (f: ApiFlow) => transport === ALL || f.transport === transport
  const byPeer = (f: ApiFlow) => peer === ALL || f.peer === peer

  // Each filter's counts are what choosing it would leave, given the others.
  const transports = countsOf(flows.filter((f) => bySearch(f) && byPeer(f)), (f) => f.transport)
  const peerFlows = flows.filter((f) => bySearch(f) && byTransport(f))
  const peers = countsOf(peerFlows, (f) => f.peer)
  const peerName = new Map(flows.map((f) => [f.peer, peerOf(f)]))
  // A choice that the other filters leave nothing of stays listed, at zero, so the select never loses its value.
  if (peer !== ALL && !peers.some(([p]) => p === peer)) peers.push([peer, 0])

  const rows = flows
    .filter((f) => bySearch(f) && byTransport(f) && byPeer(f))
    .sort((a, b) => (sort.desc ? compare[sort.by](b, a) : compare[sort.by](a, b)))

  const filtered = needle !== "" || transport !== ALL || peer !== ALL
  const { pageRows, pager } = usePager(rows, 20, `${window}|${needle}|${transport}|${peer}|${sort.by}|${sort.desc}`)

  const clear = () => {
    setSearch("")
    setTransport(ALL)
    setPeer(ALL)
  }
  const sortBy = (by: SortKey) =>
    setSort((s) => (s.by === by ? { by, desc: !s.desc } : { by, desc: by !== "peer" }))

  return (
    <section className="flex flex-col gap-3" aria-label="Flows">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-48 flex-1">
          <InputGroupAddon>
            <SearchIcon className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Peer, address, port or protocol"
            aria-label="Search flows"
          />
        </InputGroup>
        <NativeSelect
          className="w-48 font-normal"
          aria-label="Filter flows by peer"
          value={peer}
          onChange={(e) => setPeer(e.target.value)}
        >
          <NativeSelectOption value={ALL}>All peers ({peerFlows.length})</NativeSelectOption>
          {peers.map(([p, count]) => (
            <NativeSelectOption key={p} value={p}>
              {peerName.get(p) ?? short(p)} ({count})
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TableRefresh refresh={refresh} label="Refresh flows" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter flows by protocol"
          value={transport}
          onValueChange={setTransport}
          items={[
            { value: ALL, label: "All", count: transports.reduce((n, [, c]) => n + c, 0) },
            ...transports.map(([t, count]) => ({ value: t, label: t, count })),
            ...(transport !== ALL && !transports.some(([t]) => t === transport) ? [{ value: transport, label: transport, count: 0 }] : []),
          ]}
        />
        {filtered && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={clear}>
            <XIcon />
            Clear filters
          </Button>
        )}
      </div>

      {rows.length ? (
        <div className="flex flex-col">
          <div className="min-w-0 overflow-x-auto">
            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <SortHead label="Peer" by="peer" sort={sort} onSort={sortBy} />
                  <TableHead>Protocol</TableHead>
                  <TableHead>Source → destination</TableHead>
                  <SortHead label="Sent" by="sent" sort={sort} onSort={sortBy} end />
                  <SortHead label="Received" by="received" sort={sort} onSort={sortBy} end />
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.map((f) => (
                  <TableRow key={`${f.peer}${f.transport}${f.source}${f.destination}${f.port}`}>
                    <TableCell className="font-mono" title={f.peer}>
                      {peerOf(f)}
                    </TableCell>
                    <TableCell>
                      {f.transport}
                      {service(f) && <span className="block text-foreground/60">{service(f)}</span>}
                    </TableCell>
                    <TableCell className="font-mono" title={`${f.source} → ${f.destination}`}>
                      {addr(f.sourceIpv4 ?? f.source)}
                      <span className="block">→ {addr(f.destinationIpv4 ?? f.destination)}</span>
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {bytes(f.outBytes)}
                      <span className="block text-foreground/60">{compact(f.outPackets)} pkt</span>
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {bytes(f.inBytes)}
                      <span className="block text-foreground/60">{compact(f.inPackets)} pkt</span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <DataPager pager={pager} className="px-0" />
        </div>
      ) : (
        <Note>
          No flow matches these filters.{" "}
          <button type="button" className="font-medium text-primary underline-offset-4 hover:underline dark:text-sidebar-primary" onClick={clear}>
            Clear filters
          </button>
        </Note>
      )}

      <p className="text-xs text-foreground/60">
        {total > flows.length ? `Showing the ${flows.length} largest of ${total} flows. ` : ""}Sent is traffic from this
        node to the peer. Both ends report the same flow from their own side.
      </p>
    </section>
  )
}

/** A column header that sorts the table; pressing it again turns the order round. */
function SortHead({
  label,
  by,
  sort,
  onSort,
  end = false,
}: {
  label: string
  by: SortKey
  sort: Sort
  onSort: (by: SortKey) => void
  end?: boolean
}) {
  const active = sort.by === by
  const Arrow = sort.desc ? ArrowDownIcon : ArrowUpIcon
  return (
    <TableHead aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"} className={cn(end && "text-right")}>
      <button
        type="button"
        onClick={() => onSort(by)}
        className={cn(
          "inline-flex items-center gap-1 font-medium outline-none hover:text-foreground focus-visible:underline",
          end && "flex-row-reverse"
        )}
      >
        {label}
        <Arrow className={cn("size-3", !active && "invisible")} aria-hidden />
      </button>
    </TableHead>
  )
}
