"use client"

import { DownloadIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Eyebrow, FactList, Meter, StatusDot } from "@/components/console/primitives"
import { FlowsTab } from "@/components/console/node-telemetry/flows-tab"
import { HistoryTab } from "@/components/console/node-telemetry/history-tab"
import { InBandTab } from "@/components/console/node-telemetry/in-band-tab"
import { useLatest } from "@/hooks/use-latest"
import { useNode } from "@/hooks/use-nodes"
import { fdate, ftime } from "@/lib/guardian/format"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { cn } from "cn"

export function RoleBadge({ role }: { role: NodeView["role"] }) {
  return role === "genesis" ? <Badge>genesis</Badge> : <Badge variant="outline">member</Badge>
}

/**
 * One node: its credential, what it reports, its recent renewals, and what can
 * be done to it — and its telemetry in full, in three tabs of its own: the
 * observer's last in-band answer, its OTLP history, and its flows.
 */
export function NodeSheet() {
  const g = useConsole()
  const shownId = useLatest(g.state.drawer)
  const listed = shownId ? g.nodeById(shownId) : undefined
  // Its own key, seeded from its overlay realm's map, so the sheet never opens empty.
  const node = useNode(listed?.realm, listed?.id).data ?? listed

  return (
    <Sheet open={g.state.drawer !== null} onOpenChange={(open) => !open && g.closeNode()}>
      <SheetContent className="gap-0 data-[side=right]:sm:max-w-2xl">{node && <NodeSheetBody n={g.nodeView(node)} />}</SheetContent>
    </Sheet>
  )
}

function NodeSheetBody({ n }: { n: NodeView }) {
  const g = useConsole()
  const d = n.days
  const statusLabel = n.revoked ? "revoked" : d < 0 ? "expired" : "active"
  const credNote = n.revoked
    ? `Revoked ${n.revokedAt ? ftime(n.revokedAt) : ""} by ${n.revokedBy}. Its next renewal will be refused; it stops when this window runs out.`
    : d < 0
      ? "It can still renew — renewal works after expiry, and it keeps its AnchorID and address."
      : n.genesis
        ? "Renewed by this guardian from the realm root it holds. Its public address is in the bootstrap list of every manifest."
        : "Renews itself on a timer against this guardian. Clamped to its sub-realm’s delegation, never to this guardian’s."

  const t = g.telemetryOf(n)
  // Either path is enough: the observer reads a node whatever the metrics store
  // is doing, and whatever its export block says.
  const asked = t.silent && t.detail ? ` The observer's last order: ${t.detail}.` : ""
  const teleNote = !t.silent
    ? ""
    : t.why === "revoked"
      ? "Revoked nodes are not joined to telemetry."
      : t.why === "export off"
        ? "This node exports no OTLP and nothing has asked it in-band yet."
        : t.why === "never reported"
          ? `Nothing received yet. It reports once conflux up is running.${asked}`
          : `Silent — not heard from lately, by either path.${asked} Check the machine.`

  const renewals = g.renewals.filter((r) => r.nodeId === n.id).slice(0, 6)

  return (
    <>
      <SheetHeader className="border-b pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <SheetTitle className="text-lg font-semibold">{n.name}</SheetTitle>
          <RoleBadge role={n.role} />
          <Badge variant={n.revoked ? "secondary" : d < 0 ? "destructive" : "outline"}>
            <StatusDot tone={n.dotTone} />
            {statusLabel}
          </Badge>
        </div>
        <SheetDescription>
          {n.desc || (n.genesis ? "Genesis node in the guardian realm." : `Member of ${n.realmName}.`)}
        </SheetDescription>
      </SheetHeader>

      <Tabs
        value={g.can.audit || g.state.drawerTab !== "flows" ? g.state.drawerTab : "node"}
        onValueChange={(v) => g.setDrawerTab(v as typeof g.state.drawerTab)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <TabsList aria-label={`${n.name} views`} className="mx-4 mt-3 self-start">
          <TabsTrigger value="node">Node</TabsTrigger>
          <TabsTrigger value="in-band">In-band</TabsTrigger>
          <TabsTrigger value="otlp">OTLP</TabsTrigger>
          {g.can.audit && <TabsTrigger value="flows">Flows</TabsTrigger>}
        </TabsList>

        {(
          [
            ["in-band", <InBandTab key="in-band" n={n} />],
            ["otlp", <HistoryTab key="otlp" n={n} />],
            ...(g.can.audit ? [["flows", <FlowsTab key="flows" n={n} />] as const] : []),
          ] as const
        ).map(([value, body]) => (
          <TabsContent
            key={value}
            value={value}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {body}
          </TabsContent>
        ))}

        <TabsContent
          value="node"
          tabIndex={0}
          role="region"
          aria-label={`${n.name} details`}
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <div className="flex flex-col gap-2 bg-muted p-3.5">
            <div className="flex items-baseline gap-2">
              <span className={cn("font-mono text-2xl font-semibold", d < 0 && !n.revoked && "text-destructive")}>
                {Math.abs(d)}
              </span>
              <span className="text-sm text-foreground/60">
                {d < 0 ? "days since it expired" : "days left on its credential"}
              </span>
            </div>
            <Meter value={n.pct} tone={n.credTone} className="bg-border" label="Credential remaining" />
            <p className="text-xs/relaxed text-foreground/60">{credNote}</p>
          </div>

          <FactList
            wrap
            facts={[
              { k: "Realm", v: n.realmName },
              { k: "AnchorID", v: n.anchor },
              { k: "Overlay address", v: n.address ?? "allocated on first renewal" },
              { k: "Public address", v: n.publicAddr ?? "— (refused for members)" },
              { k: "Taints", v: n.taints === null ? "sealed · set at commissioning" : n.taints.join(", ") || "—" },
              { k: "Not after", v: fdate(n.notAfter) },
              { k: "Commissioned", v: `${ftime(n.issuedAt)} · ${n.issuedBy}` },
              { k: "Exports OTLP", v: n.exports ? "yes · own collector credential" : "no" },
              { k: "Exports flows", v: n.flows ? "yes · auditors see them" : "no" },
            ]}
          />

          <section className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <Eyebrow>Telemetry · now</Eyebrow>
              <button
                type="button"
                className="text-xs font-medium text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"
                onClick={() => g.setDrawerTab("in-band")}
              >
                Everything it reports
              </button>
            </div>
            {!t.silent ? (
              <dl className="grid grid-cols-2 gap-px bg-border ring-1 ring-border">
                {[
                  ["Source", t.source === "in-band" ? "in-band · observer" : "OTLP · Prometheus"],
                  ["Uptime", t.uptime ?? "—"],
                  ["Last report", t.last],
                  ["Connections", t.conn],
                  ["Peers known", t.peers],
                  ["Neighbours", t.neigh],
                  ["Reachability", t.reach],
                  ["Overlay MTU", t.mtu ?? "—"],
                  ["Routes served", t.routes],
                  ["Relay circuits", t.relay],
                ].map(([k, v]) => (
                  <div key={k} className="flex flex-col gap-0.5 bg-popover px-2.5 py-2">
                    <dt className="text-xs text-muted-foreground">{k}</dt>
                    <dd className="font-mono text-sm">{v}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-xs/relaxed text-muted-foreground">{teleNote}</p>
            )}
          </section>

          <section className="flex flex-col gap-2">
            <Eyebrow>Recent renewals</Eyebrow>
            {g.can.audit ? (
              renewals.length ? (
                <ul className="text-xs">
                  {renewals.map((r) => (
                    <li key={r.at + r.outcome} className="flex items-center gap-2.5 border-b py-2">
                      <StatusDot tone={r.outcome === "renewed" ? "ok" : "bad"} label={r.outcome} />
                      <span className="w-24 shrink-0 font-mono text-muted-foreground">{ftime(r.at)}</span>
                      <span className="min-w-0 flex-1 truncate">
                        {r.outcome === "renewed" ? `renewed · ${g.credDays} days` : `refused · ${r.reason}`}
                      </span>
                      <span className="font-mono text-muted-foreground">{r.source}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Not renewed yet. It will come back on its timer after conflux up.
                </p>
              )
            ) : (
              <p className="text-xs text-muted-foreground">
                Last renewed {n.renewedAgo}. Refusal reasons and source addresses need guardian-auditor.
              </p>
            )}
          </section>
        </TabsContent>
      </Tabs>

      {g.can.commission && !n.revoked && (
        <SheetFooter className="mt-0 flex-row flex-wrap border-t bg-muted/50 px-4 py-3">
          <Button variant="outline" onClick={() => g.openModal({ kind: "manifest", node: n, reissue: true })}>
            <DownloadIcon />
            Download manifest again
          </Button>
          <Button variant="destructive" className="ml-auto" onClick={() => g.openModal({ kind: "revoke", nodeId: n.id })}>
            Revoke
          </Button>
        </SheetFooter>
      )}
    </>
  )
}
