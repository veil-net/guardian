"use client"

import * as React from "react"
import { ChevronDownIcon, DownloadIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InfoTip } from "@/components/console/info-tip"
import { NodeControls } from "@/components/console/node-controls"
import { ActiveThumb, FactGrid, Meter, softBadge, StatusDot, thumbTrigger } from "@/components/console/primitives"
import { FlowsTab } from "@/components/console/node-telemetry/flows-tab"
import { MetricsTab } from "@/components/console/node-telemetry/metrics-tab"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import { useNode } from "@/hooks/use-nodes"
import { fdate, ftime } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { cn } from "cn"

export function RoleBadge({ role }: { role: NodeView["role"] }) {
  return role === "genesis" ? (
    <Badge variant="secondary" className={softBadge}>
      genesis
    </Badge>
  ) : (
    <Badge variant="outline">member</Badge>
  )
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
  // A phone gets it from the bottom, where the thumb is, up to just under the top.
  const phone = useIsMobile()

  return (
    <Sheet open={g.state.drawer !== null} onOpenChange={(open) => !open && g.closeNode()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        initialFocus={tabRef}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        {/* Keyed, so another node chosen while the sheet is open starts afresh:
            an open edit, a typed set or networks shown are never carried over. */}
        {node && <NodeSheetBody key={node.id} n={g.nodeView(node)} tabRef={tabRef} />}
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
        className="flex max-h-1/2 shrink-0 flex-col gap-3 overflow-y-auto border-b p-4"
      >
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline gap-2">
            <span className={cn("font-mono text-xl font-semibold", d < 0 && !n.revoked && toneText.bad)}>
              {Math.abs(d)}
            </span>
            <span className="text-xs text-foreground/60">
              {d < 0 ? "days since it expired" : "days left on its credential"} · not after {fdate(n.notAfter)}
            </span>
            <InfoTip label="About this credential" className="self-center">
              {credNote}
            </InfoTip>
          </div>
          <Meter value={n.pct} tone={n.credTone} className="bg-border" label="Credential remaining" />
        </div>

        <FactGrid
          facts={[
            { k: "Realm", v: n.realmName },
            { k: "Overlay address", v: n.address ?? "allocated on first renewal" },
            { k: "Public address", v: n.publicAddr ?? "— (refused for members)" },
            { k: "Commissioned", v: `${ftime(n.issuedAt)} · ${n.issuedBy}` },
            {
              k: "Exports",
              v: n.exports ? (n.flows ? "OTLP · flow records" : "OTLP · no flow records") : "nothing over OTLP",
            },
            { k: "AnchorID", v: n.anchor, wide: true },
          ]}
        />

        <NodeControls n={n} />

        <Renewals n={n} renewals={renewals} />
      </section>

      <Tabs
        value={tab}
        onValueChange={(v) => g.setDrawerTab(v as typeof g.state.drawerTab)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <TabsList aria-label={`${n.name} telemetry`} className="mx-4 mt-3 self-start">
          <TabsTrigger value="metrics" ref={tab === "metrics" ? tabRef : undefined} className={thumbTrigger}>
            {tab === "metrics" && <ActiveThumb layoutId={`${n.id}-tab`} />}
            <span className="relative">Metrics</span>
          </TabsTrigger>
          {g.can.audit && (
            <TabsTrigger value="flows" ref={tab === "flows" ? tabRef : undefined} className={thumbTrigger}>
              {tab === "flows" && <ActiveThumb layoutId={`${n.id}-tab`} />}
              <span className="relative">Flows</span>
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

      {g.can.commission && !n.revoked && (
        <SheetFooter className="mt-0 flex-row flex-wrap border-t bg-muted/50 px-4 py-3">
          <Button variant="outline" onClick={() => g.openModal({ kind: "manifest", nodeId: n.id, reissue: true })}>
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
