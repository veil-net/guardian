"use client"

import * as React from "react"
import { BanIcon, ChevronDownIcon, DownloadIcon, LayersIcon, NetworkIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Meter, StatusDot } from "@/components/console/primitives"
import { FlowsTab } from "@/components/console/node-telemetry/flows-tab"
import { MetricsTab } from "@/components/console/node-telemetry/metrics-tab"
import { currentTaints, describeTaints } from "@/components/console/node-control-dialogs"
import { useNodeCompartments } from "@/hooks/use-control"
import { useLatest } from "@/hooks/use-latest"
import { useNode } from "@/hooks/use-nodes"
import { fdate, ftime } from "@/lib/guardian/format"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { cn } from "cn"

export function RoleBadge({ role }: { role: NodeView["role"] }) {
  return role === "genesis" ? <Badge>genesis</Badge> : <Badge variant="outline">member</Badge>
}

/**
 * One node: its credential, facts and renewals, always in view, and what can be
 * done to it — then its telemetry in two tabs that scroll on their own: its
 * metrics, now as gauges and over time as line charts, and its flows.
 */
export function NodeSheet() {
  const g = useConsole()
  const [shownId] = useLatest(g.state.drawer)
  const listed = shownId ? g.nodeById(shownId) : undefined
  // Its own key, seeded from its overlay realm's map, so the sheet never opens empty.
  const node = useNode(listed?.realm, listed?.id).data ?? listed
  // Focus opens on the tab shown, outside both scrolling parts — the first
  // control in the facts would scroll them on a short screen.
  const tabRef = React.useRef<HTMLButtonElement>(null)

  return (
    <Sheet open={g.state.drawer !== null} onOpenChange={(open) => !open && g.closeNode()}>
      <SheetContent initialFocus={tabRef} className="gap-0 data-[side=right]:sm:max-w-2xl">
        {node && <NodeSheetBody n={g.nodeView(node)} tabRef={tabRef} />}
      </SheetContent>
    </Sheet>
  )
}

function NodeSheetBody({ n, tabRef }: { n: NodeView; tabRef: React.Ref<HTMLButtonElement> }) {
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

  const renewals = g.renewals.filter((r) => r.nodeId === n.id).slice(0, 6)
  // Sealed, and an admin's to read: where it sits says which machines can reach which.
  const compartments = useNodeCompartments(n, g.can.realm)
  const c = compartments.data
  const taints = c
    ? `${describeTaints(currentTaints(c))}${c.moved ? ` · moved ${ftime(c.moved.at)}` : " · as commissioned"}`
    : n.taints === null
      ? "sealed · set at commissioning"
      : n.taints.join(", ") || "—"
  const tab = g.can.audit ? g.state.drawerTab : "metrics"

  return (
    <>
      <SheetHeader className="border-b pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <SheetTitle className="text-lg font-semibold">{n.name}</SheetTitle>
          <RoleBadge role={n.role} />
          <Badge variant={n.revoked ? "secondary" : d < 0 ? "destructive" : "outline"}>
            <StatusDot tone={n.revoked ? "muted" : d < 0 ? "bad" : d <= 7 ? "warn" : "ok"} />
            {statusLabel}
          </Badge>
          {n.block && <Badge variant="destructive">blocked</Badge>}
        </div>
        <SheetDescription>
          {n.desc || (n.genesis ? "Genesis node in the guardian realm." : `Member of ${n.realmName}.`)}
        </SheetDescription>
      </SheetHeader>

      {/* The node itself stays in view; only the tab below it scrolls. */}
      <section
        aria-label={`${n.name} details`}
        className="flex max-h-1/3 shrink-0 flex-col gap-3 overflow-y-auto border-b p-4 sm:max-h-2/5"
      >
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline gap-2">
            <span className={cn("font-mono text-xl font-semibold", d < 0 && !n.revoked && "text-destructive")}>
              {Math.abs(d)}
            </span>
            <span className="text-xs text-foreground/60">
              {d < 0 ? "days since it expired" : "days left on its credential"} · not after {fdate(n.notAfter)}
            </span>
          </div>
          <Meter value={n.pct} tone={n.credTone} className="bg-border" label="Credential remaining" />
          <p className="text-xs/relaxed text-foreground/60">{credNote}</p>
        </div>

        <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
          {[
            { k: "Realm", v: n.realmName },
            { k: "Overlay address", v: n.address ?? "allocated on first renewal" },
            { k: "Public address", v: n.publicAddr ?? "— (refused for members)" },
            { k: "Taints", v: taints },
            { k: "Commissioned", v: `${ftime(n.issuedAt)} · ${n.issuedBy}` },
            {
              k: "Exports",
              v: n.exports ? (n.flows ? "OTLP · flow records" : "OTLP · no flow records") : "nothing over OTLP",
            },
            ...(n.block
              ? [
                  {
                    k: "Blocked",
                    v: `${ftime(n.block.since)} · ${n.block.until ? `until ${ftime(n.block.until)}` : "until unblocked"} · “${n.block.reason}”`,
                    wide: true,
                  },
                ]
              : []),
            { k: "AnchorID", v: n.anchor, wide: true },
          ].map((x) => (
            <div key={x.k} className={cn("flex min-w-0 items-baseline gap-2.5", x.wide && "sm:col-span-2")}>
              <dt className="w-26 shrink-0 text-muted-foreground">{x.k}</dt>
              <dd className="min-w-0 flex-1 font-mono wrap-anywhere">{x.v}</dd>
            </div>
          ))}
        </dl>

        <Renewals n={n} renewals={renewals} />
      </section>

      <Tabs
        value={tab}
        onValueChange={(v) => g.setDrawerTab(v as typeof g.state.drawerTab)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <TabsList aria-label={`${n.name} telemetry`} className="mx-4 mt-3 self-start">
          <TabsTrigger value="metrics" ref={tab === "metrics" ? tabRef : undefined}>
            Metrics
          </TabsTrigger>
          {g.can.audit && (
            <TabsTrigger value="flows" ref={tab === "flows" ? tabRef : undefined}>
              Flows
            </TabsTrigger>
          )}
        </TabsList>
        {(
          [
            ["metrics", <MetricsTab key="metrics" n={n} />],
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
      </Tabs>

      {((g.can.commission && !n.revoked) || g.can.realm) && (
        <SheetFooter className="mt-0 flex-row flex-wrap border-t bg-muted/50 px-4 py-3">
          {g.cliControl && g.can.commission && (
            <p className="w-full text-xs/relaxed text-foreground/60">
              Console control is off on this guardian: block, move and serve {n.name} from conflux, with a control
              credential from its realm&apos;s page.
            </p>
          )}
          {g.can.commission && !n.revoked && (
            <Button variant="outline" onClick={() => g.openModal({ kind: "manifest", nodeId: n.id, reissue: true })}>
              <DownloadIcon />
              Download manifest again
            </Button>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            {g.can.commission && !n.revoked && !g.cliControl && (
              <Button variant="outline" onClick={() => g.openModal({ kind: "subnets", nodeId: n.id })}>
                <NetworkIcon />
                Networks
              </Button>
            )}
            {g.can.realm && !n.revoked && !g.cliControl && (
              <Button variant="outline" onClick={() => g.openModal({ kind: "taints", nodeId: n.id })}>
                <LayersIcon />
                Compartments
              </Button>
            )}
            {g.can.realm &&
              !g.cliControl &&
              (n.block ? (
                <Button variant="outline" onClick={() => g.openModal({ kind: "unblock", nodeId: n.id })}>
                  Unblock
                </Button>
              ) : (
                <Button variant="outline" onClick={() => g.openModal({ kind: "block", nodeId: n.id })}>
                  <BanIcon />
                  Block
                </Button>
              ))}
            {g.can.commission && !n.revoked && (
              <Button variant="destructive" onClick={() => g.openModal({ kind: "revoke", nodeId: n.id })}>
                Revoke
              </Button>
            )}
          </div>
        </SheetFooter>
      )}
    </>
  )
}

type Renewal = ReturnType<typeof useConsole>["renewals"][number]

/** Its last renewal in a line, and the ones before it on request. */
function Renewals({ n, renewals }: { n: NodeView; renewals: Renewal[] }) {
  const g = useConsole()
  const line = (r: Renewal) => (r.outcome === "renewed" ? `renewed · ${g.credDays} days` : `refused · ${r.reason}`)

  if (!g.can.audit) {
    return (
      <p className="text-xs text-muted-foreground">
        Last renewed {n.renewedAgo}. Refusal reasons and source addresses need guardian-auditor.
      </p>
    )
  }
  if (!renewals.length) {
    return <p className="text-xs text-muted-foreground">Not renewed yet. It will come back on its timer after conflux up.</p>
  }

  const [last, ...earlier] = renewals
  return (
    <Collapsible className="flex flex-col gap-1 text-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="w-26 shrink-0 text-muted-foreground">Last renewal</span>
        <StatusDot tone={last.outcome === "renewed" ? "ok" : "bad"} label={last.outcome} />
        <span className="min-w-0 flex-1">
          {line(last)} · <span className="font-mono text-muted-foreground">{ftime(last.at)}</span>
        </span>
        {earlier.length > 0 && (
          <CollapsibleTrigger className="group flex shrink-0 items-center gap-1 font-medium text-primary underline-offset-4 hover:underline dark:text-sidebar-primary">
            {earlier.length} before
            <ChevronDownIcon className="size-3 transition-transform group-data-[panel-open]:rotate-180" />
          </CollapsibleTrigger>
        )}
      </div>
      <CollapsibleContent>
        <ul>
          {earlier.map((r) => (
            <li key={r.at + r.outcome} className="flex items-center gap-2.5 border-b py-1.5">
              <StatusDot tone={r.outcome === "renewed" ? "ok" : "bad"} label={r.outcome} />
              <span className="w-24 shrink-0 font-mono text-muted-foreground">{ftime(r.at)}</span>
              <span className="min-w-0 flex-1 truncate">{line(r)}</span>
              <span className="font-mono text-muted-foreground">{r.source}</span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}
