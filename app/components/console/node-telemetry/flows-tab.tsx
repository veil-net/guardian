"use client"

import * as React from "react"

import { Eyebrow, Segmented } from "@/components/console/primitives"
import { Note } from "@/components/console/node-telemetry/in-band-tab"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useNodeFlows, type FlowWindow } from "@/hooks/use-node-metrics"
import type { ApiFlow } from "@/lib/guardian/api-types"
import { short } from "@/lib/guardian/format"
import { bytes, compact } from "@/lib/guardian/metric-format"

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

/**
 * Who this node talks to, on what port, and how much: its flow records, as the
 * collector summed them into Prometheus. Auditor and above — the API refuses
 * anyone else, and the sheet does not offer the tab to them.
 */
export function FlowsTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const [window, setWindow] = React.useState<FlowWindow>("1h")
  const q = useNodeFlows(n.realm, n.id, window, { enabled: g.can.audit, poll: g.live })

  const controls = <Segmented label="Flow window" value={window} onValueChange={setWindow} items={WINDOWS} />

  const body = (() => {
    if (q.isPending) return <Note>Reading Prometheus…</Note>
    if (q.error) return <Note>{q.error.message}</Note>
    const f = q.data
    const arrived = (f.flows?.length ?? 0) + (f.circuits?.length ?? 0) > 0
    if (!f.exportsFlows && !arrived) {
      return (
        <Note>
          This node does not export flow records: it was commissioned with them off, or before guardian turned them
          on. Its export block is set at enrolment, so turning them on is <span className="font-mono">export.flows</span>{" "}
          in the machine&apos;s conflux.json and a restart.
        </Note>
      )
    }
    if (f.prometheus !== "ok") {
      return (
        <Note>
          {f.prometheus === "none"
            ? "No metrics store is configured on this deployment."
            : "Prometheus cannot be reached right now."}
        </Note>
      )
    }
    const flows = f.flows ?? []
    const circuits = f.circuits ?? []
    return (
      <>
        {!f.exportsFlows && (
          <Note>
            Commissioned without flow records, but its conflux.json has turned them on since: these are what it sent.
          </Note>
        )}
        {flows.length ? (
          <FlowTable flows={flows} total={f.total ?? flows.length} />
        ) : (
          <Note>No flow records in the last {window}. A flow is reported every 60 seconds while it is active.</Note>
        )}
        {circuits.length > 0 && (
          <section className="flex flex-col gap-2">
            <Eyebrow>Relayed for others</Eyebrow>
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
            <p className="text-xs text-foreground/60">Hops and bytes only: a relay never sees whose traffic it carries.</p>
          </section>
        )}
      </>
    )
  })()

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-foreground/60">Flows seen in the window, with their totals so far</span>
        {controls}
      </div>
      {body}
    </div>
  )
}

function FlowTable({ flows, total }: { flows: ApiFlow[]; total: number }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="min-w-0 overflow-x-auto">
        <Table className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead>Peer</TableHead>
              <TableHead>Protocol</TableHead>
              <TableHead>Source → destination</TableHead>
              <TableHead className="text-right">Sent</TableHead>
              <TableHead className="text-right">Received</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {flows.map((f) => (
              <TableRow key={`${f.peer}${f.transport}${f.source}${f.destination}${f.port}`}>
                <TableCell className="font-mono" title={f.peer}>
                  {f.peerName ?? short(f.peer)}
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
      <p className="text-xs text-foreground/60">
        {total > flows.length ? `The ${flows.length} largest of ${total} flows. ` : ""}Sent is what this node sent the
        peer. Both ends of a pair count the same flow, from their own side.
      </p>
    </section>
  )
}
