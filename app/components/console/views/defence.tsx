"use client"

import * as React from "react"
import Link from "next/link"
import {
  ActivityIcon,
  BotIcon,
  ChevronRightIcon,
  ClockIcon,
  PlusIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SquareIcon,
} from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { ProblemText } from "@/components/console/form-field"
import {
  linkText,
  Loading,
  Meter,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { ProductPages } from "@/components/product-pages"
import { useConsole, type NodeView } from "@/hooks/use-console"
import {
  useDefenceOverview,
  type ApiDefenceBinding,
  type ApiDefenceCatch,
  type DefenceMechanism,
} from "@/hooks/use-defence"
import { useCreatePolicy, useDeletePolicy, useExtendPolicy } from "@/hooks/use-policies"
import { isValidCidr } from "@/lib/guardian/control"
import { ago, ftime, getNow, plural } from "@/lib/guardian/format"
import { MAX_ACTIVE_DEFENSE_TTL_MS, TTL_PRESETS } from "@/lib/guardian/policies"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

const MECH_LABEL: Record<DefenceMechanism, string> = {
  tarpit: "Tarpit",
  mirage: "Mirage",
  canary: "Canary",
  "host-defense": "Host defence",
  redirect: "Redirect",
  "freeze-egress": "Freeze egress",
}

const MECH_DESC: Record<DefenceMechanism, string> = {
  tarpit: "Holds scanners in slow TCP banner trickles",
  mirage: "Advertises realistic fake services on decoy ranges",
  canary: "Decoy port or share that triggers immediate alerts",
  "host-defense": "Underlay listener detecting lateral probing",
  redirect: "Steers suspect traffic into an isolated honeypot",
  "freeze-egress": "Blocks outbound data exfiltration while investigating",
}

const SEVERITY_TONE: Record<ApiDefenceCatch["severity"], Tone> = {
  critical: "bad",
  high: "warn",
  medium: "default",
}

const catchCount = (n: number) => `${n} ${n === 1 ? "catch" : "catches"}`
const utf8Bytes = (s: string) => new TextEncoder().encode(s).length

function defenceNodesOf(nodes: NodeView[]): NodeView[] {
  return nodes.filter((n) => n.defense && !n.revoked)
}

function defaultDefenceRealmId(g: ReturnType<typeof useConsole>): string {
  return (
    g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id))?.id ??
    g.realms.find((r) => g.canOperateRealm(r.id))?.id ??
    g.realms[0]?.id ??
    ""
  )
}

/**
 * Defence overview: active protections, defence sensor fleet, recent catches,
 * and quick link to the Intrusion Detection Agent.
 */
export function DefenceOverviewView() {
  return (
    <RequireCapability capability="defense">
      <RequireCredential>
        <DefenceOverviewInner />
      </RequireCredential>
    </RequireCapability>
  )
}

function DefenceOverviewInner() {
  const g = useConsole()
  const overview = useDefenceOverview(g.can.defenseRead)
  const [addOpen, setAddOpen] = React.useState(false)
  const [openNodeId, setOpenNodeId] = React.useState<string | null>(null)

  if (!g.can.defenseRead) {
    return (
      <Page>
        <PageHeader title="Defence" description="Active deception, sensor fleet, and caught probes." />
        <RoleRequired title="Manager or Auditor role required">
          Defence overview and sensor management require the Manager, Auditor, or Admin role. Open Intrusion Agent to view findings for your nodes.
        </RoleRequired>
      </Page>
    )
  }

  const bindings = overview.data?.bindings ?? []
  const catches = overview.data?.catches ?? []
  const totalCatches = overview.data?.totalCatches24h ?? catches.length
  const catchesByNode = overview.data?.catchesByNode24h ?? {}
  const sensors = defenceNodesOf(g.active.map(g.nodeView))
  const criticalCatches = catches.filter((c) => c.severity === "critical").length
  const expiring = bindings.filter((b) => b.status === "expiring").length
  const realmId = defaultDefenceRealmId(g)

  const tiles: Tile[] = [
    {
      key: "protections",
      area: "Active",
      label: "Protections",
      state: overview.error ? { error: overview.error.message } : overview.isPending ? "loading" : "ready",
      figure: bindings.length,
      context: expiring ? `${plural(expiring, "rule")} expiring soon` : "TTL-bounded rules active",
      counts: [
        { key: "active", tone: "ok", n: bindings.length - expiring, word: "active" },
        { key: "expiring", tone: expiring ? "warn" : "muted", n: expiring, word: "expiring" },
      ],
      action: { href: "/defence/protections", label: "Manage", name: "Protections" },
    },
    {
      key: "sensors",
      area: "Fleet",
      label: "Defence nodes",
      figure: sensors.length,
      context: `${sensors.filter((n) => !g.telemetryOf(n).silent).length} reporting telemetry`,
      counts: [
        { key: "active", tone: "ok", n: sensors.length, word: "deployed" },
        { key: "realms", tone: "muted", n: new Set(sensors.map((n) => n.realm)).size, word: "realms" },
      ],
      action: { href: "/defence/nodes", label: "Nodes", name: "Defence nodes" },
    },
    {
      key: "catches",
      area: "24 h",
      label: "Caught probes",
      state: overview.error ? { error: overview.error.message } : overview.isPending ? "loading" : "ready",
      figure: totalCatches,
      context: criticalCatches ? `${plural(criticalCatches, "critical event")} caught` : "All probes contained",
      counts: [
        { key: "critical", tone: criticalCatches ? "bad" : "muted", n: criticalCatches, word: "critical" },
        {
          key: "high",
          tone: catches.some((c) => c.severity === "high") ? "warn" : "muted",
          n: catches.filter((c) => c.severity === "high").length,
          word: "high",
        },
      ],
    },
    {
      key: "agent",
      area: "AI",
      label: "Intrusion agent",
      figure: "MCP",
      context: "Correlates flows and catches",
      action: { href: "/defence/agent", label: "Open", name: "Intrusion Agent" },
    },
  ]

  const openNode = openNodeId ? sensors.find((n) => n.id === openNodeId) ?? null : null

  return (
    <Page>
      <PageHeader
        title="Defence"
        description="Active deception, TTL-bounded protections, defence sensor configuration, and caught probes."
      >
        {g.can.defenseWrite && realmId && (
          <>
            <Button variant="outline" onClick={() => setAddOpen(true)}>
              <ShieldAlertIcon data-icon="inline-start" />
              Add protection
            </Button>
            <Button onClick={() => g.openModal({ kind: "commission-defence", realmId })}>
              <PlusIcon data-icon="inline-start" />
              Commission defence node
            </Button>
          </>
        )}
      </PageHeader>

      <ProductPages product="defence" />

      <TileStrip label="Defence posture" tiles={tiles} />

      <div className="flex flex-wrap items-start gap-4">
        <Card className="min-w-0 grow-999 basis-140 gap-0 py-0">
          <PanelHeader
            title="Recent catches"
            meta={totalCatches ? `${catchCount(totalCatches)} in the last 24 h` : "No probes caught"}
            action={
              <Link href="/defence/agent" className={cn(linkText, "inline-flex items-center gap-1 text-xs font-medium")}>
                <BotIcon aria-hidden className="size-3.5" />
                Intrusion Agent
              </Link>
            }
          />
          {overview.error ? (
            <div className="p-4">
              <ReadError title="Could not load catches" error={overview.error} retry={overview} />
            </div>
          ) : overview.isPending ? (
            <Loading label="Loading catches…" lines={4} className="p-4" />
          ) : catches.length === 0 ? (
            <EmptyState icon={<ShieldCheckIcon />} title="No probes caught yet" className="py-10">
              Bind a tarpit, mirage, or canary protection to a defence node to capture reconnaissance and lateral probes.
            </EmptyState>
          ) : (
            <ul className="divide-y">
              {catches.map((c) => (
                <li key={c.id} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className={toneBadge[SEVERITY_TONE[c.severity]]}>
                        <span className="capitalize">{c.severity}</span>
                      </Badge>
                      <Badge variant="outline" className={toneBadge.muted}>
                        {MECH_LABEL[c.mechanism]}
                      </Badge>
                      <span className="font-mono text-xs text-muted-foreground">{c.nodeName}</span>
                    </div>
                    <p className="text-sm font-medium">{c.summary}</p>
                    <p className="font-mono text-xs text-muted-foreground">
                      {c.sourceAddr} → {c.dst} ({c.proto}) · {c.actionTaken}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(c.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="min-w-0 grow basis-80 gap-0 py-0">
          <PanelHeader
            title="Defence nodes"
            meta={`${sensors.length} active`}
            action={
              <Link href="/defence/nodes" className={cn(linkText, "text-xs font-medium")}>
                All nodes
              </Link>
            }
          />
          {sensors.length === 0 ? (
            <EmptyState icon={<ActivityIcon />} title="No defence nodes yet" className="py-8">
              Commission a defence node to deploy host-defence and deception policies.
            </EmptyState>
          ) : (
            <ul className="divide-y">
              {sensors.map((n) => {
                const nodeBindings = bindings.filter((b) => b.nodeId === n.id)
                const nodeCatchCount = catchesByNode[n.id] ?? catches.filter((c) => c.nodeId === n.id).length
                const silent = g.telemetryOf(n).silent
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => setOpenNodeId(n.id)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <StatusDot tone={silent ? "muted" : "ok"} className="size-2 shrink-0" />
                          <span className="truncate font-mono text-sm font-medium">{n.name}</span>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {nodeBindings.length
                            ? nodeBindings.map((b) => MECH_LABEL[b.kind]).join(" · ")
                            : "No active protections bound"}
                        </p>
                      </div>
                      <Badge variant="outline" className={cn("shrink-0 tabular-nums", toneBadge[nodeCatchCount ? "warn" : "muted"])}>
                        {catchCount(nodeCatchCount)}
                      </Badge>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </div>

      {openNode && (
        <DefenceNodeSheet
          node={openNode}
          bindings={bindings.filter((b) => b.nodeId === openNode.id)}
          catches={catches.filter((c) => c.nodeId === openNode.id)}
          onClose={() => setOpenNodeId(null)}
        />
      )}

      {addOpen && realmId && (
        <AddProtectionDialog open={addOpen} defaultRealmId={realmId} onClose={() => setAddOpen(false)} />
      )}
    </Page>
  )
}

/**
 * Active protections list with add, extend (+1h), and stop actions backed by
 * `/realms/:realmId/policies`.
 */
export function DefenceProtectionsView() {
  return (
    <RequireCapability capability="defense">
      <RequireCredential>
        <DefenceProtectionsInner />
      </RequireCredential>
    </RequireCapability>
  )
}

function DefenceProtectionsInner() {
  const g = useConsole()
  const overview = useDefenceOverview(g.can.defenseRead)
  const [addOpen, setAddOpen] = React.useState(false)
  const realmId = defaultDefenceRealmId(g)

  if (!g.can.defenseRead) {
    return (
      <Page>
        <PageHeader title="Protections" description="TTL-bounded active deception and containment rules." />
        <RoleRequired title="Manager or Auditor role required">
          Viewing active protections requires the Manager, Auditor, or Admin role.
        </RoleRequired>
      </Page>
    )
  }

  const bindings = overview.data?.bindings ?? []

  return (
    <Page>
      <PageHeader
        title="Protections"
        description="Manage TTL-bounded tarpit, mirage, canary, redirect, and egress-freeze rules."
      >
        {g.can.defenseWrite && realmId && (
          <Button onClick={() => setAddOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            Add protection
          </Button>
        )}
      </PageHeader>

      <ProductPages product="defence" />

      {overview.error ? (
        <ReadError title="Could not load protections" error={overview.error} retry={overview} />
      ) : overview.isPending ? (
        <Loading label="Loading protections…" lines={4} />
      ) : bindings.length === 0 ? (
        <EmptyState icon={<ShieldAlertIcon />} title="No active protections" className="border bg-card py-12">
          Add a tarpit, mirage, canary, or freeze-egress rule to start catching and slowing probes.
        </EmptyState>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {bindings.map((b) => {
            const canWrite =
              g.can.defenseWrite &&
              g.canOperateRealm(b.realmId) &&
              (b.kind !== "redirect" || g.can.redirect)
            return <BindingCard key={b.id} binding={b} canWrite={canWrite} />
          })}
        </div>
      )}

      {addOpen && realmId && (
        <AddProtectionDialog open={addOpen} defaultRealmId={realmId} onClose={() => setAddOpen(false)} />
      )}
    </Page>
  )
}

function BindingCard({ binding, canWrite }: { binding: ApiDefenceBinding; canWrite: boolean }) {
  const g = useConsole()
  const extend = useExtendPolicy(binding.realmId)
  const stop = useDeletePolicy(binding.realmId)
  const [confirmStop, setConfirmStop] = React.useState(false)

  const canExtend = canWrite && binding.notAfter !== null

  async function onExtend() {
    if (!binding.notAfter) return
    try {
      const now = getNow()
      const currentEnd = Date.parse(binding.notAfter)
      const base = Number.isFinite(currentEnd) ? Math.max(now, currentEnd) : now
      const capped = Math.min(now + MAX_ACTIVE_DEFENSE_TTL_MS, base + 60 * 60_000)
      if (Number.isFinite(currentEnd) && capped <= currentEnd) {
        g.flash(`${binding.title} is already at the 7-day maximum duration.`)
        return
      }
      await extend.mutateAsync({ policyId: binding.id, notAfter: new Date(capped).toISOString() })
      g.flash(`Extended ${binding.title} by 1 hour.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : "Could not extend protection.")
    }
  }

  async function onStop() {
    try {
      await stop.mutateAsync(binding.id)
      setConfirmStop(false)
      g.flash(`Stopped ${binding.title}.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : "Could not stop protection.")
    }
  }

  return (
    <>
      <Card className="min-w-0 gap-0 py-0">
        <PanelHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              <span>{binding.title}</span>
              <Badge variant="outline" className={toneBadge[binding.status === "expiring" ? "warn" : "ok"]}>
                {binding.status === "expiring" ? "Expiring" : "Active"}
              </Badge>
            </span>
          }
          meta={<span className="font-mono">{binding.nodeName}</span>}
        />
        <div className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {MECH_LABEL[binding.kind]} · <span className="font-mono text-foreground">{binding.target}</span>
            </span>
            <span className="tabular-nums text-muted-foreground">{catchCount(binding.catches24h)} (24 h)</span>
          </div>

          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 border-t pt-3 text-xs sm:grid-cols-2">
            {binding.config.map((item) => (
              <div key={item.k} className="min-w-0">
                <dt className="text-muted-foreground">{item.k}</dt>
                <dd className="truncate font-mono">{item.v}</dd>
              </div>
            ))}
          </dl>

          <div className="flex flex-col gap-1.5 border-t pt-3">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <ClockIcon aria-hidden className="size-3" />
                {binding.ttlLabel}
              </span>
              <span className="tabular-nums">{binding.ttlPct}% remaining</span>
            </div>
            <Meter
              value={binding.ttlPct}
              tone={binding.status === "expiring" ? "warn" : "ok"}
              label={`${binding.title} remaining TTL`}
            />
          </div>

          {canWrite && (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
              {canExtend && (
                <Button variant="outline" size="sm" onClick={() => void onExtend()} disabled={extend.isPending}>
                  <ClockIcon data-icon="inline-start" />
                  Extend +1h
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => setConfirmStop(true)} disabled={stop.isPending}>
                <SquareIcon data-icon="inline-start" />
                Stop
              </Button>
            </div>
          )}
        </div>
      </Card>

      <Dialog open={confirmStop} onOpenChange={(o) => !o && setConfirmStop(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Stop protection</DialogTitle>
            <DialogDescription>
              This removes <span className="font-medium text-foreground">{binding.title}</span> from{" "}
              <span className="font-mono text-foreground">{binding.nodeName}</span> immediately.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmStop(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void onStop()} disabled={stop.isPending}>
              {stop.isPending ? "Stopping…" : "Stop protection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/**
 * Full list of defence sensor nodes showing what each node is doing, its
 * active config, and how many probes it has caught.
 */
export function DefenceNodesView() {
  return (
    <RequireCapability capability="defense">
      <RequireCredential>
        <DefenceNodesInner />
      </RequireCredential>
    </RequireCapability>
  )
}

function DefenceNodesInner() {
  const g = useConsole()
  const overview = useDefenceOverview(g.can.defenseRead)
  const [openNodeId, setOpenNodeId] = React.useState<string | null>(null)
  const realmId = defaultDefenceRealmId(g)

  if (!g.can.defenseRead) {
    return (
      <Page>
        <PageHeader title="Defence nodes" description="Deployed sensors, active bindings, and catches." />
        <RoleRequired title="Manager or Auditor role required">
          Viewing defence nodes requires the Manager, Auditor, or Admin role.
        </RoleRequired>
      </Page>
    )
  }

  const sensors = defenceNodesOf(g.active.map(g.nodeView))
  const bindings = overview.data?.bindings ?? []
  const catches = overview.data?.catches ?? []
  const catchesByNode = overview.data?.catchesByNode24h ?? {}
  const openNode = openNodeId ? sensors.find((n) => n.id === openNodeId) ?? null : null

  return (
    <Page>
      <PageHeader
        title="Defence nodes"
        description="Inspect what each defence node is doing, its active configuration, and what it has caught."
      >
        {g.can.defenseWrite && realmId && (
          <Button onClick={() => g.openModal({ kind: "commission-defence", realmId })}>
            <PlusIcon data-icon="inline-start" />
            Commission defence node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="defence" />

      {sensors.length === 0 ? (
        <EmptyState icon={<ShieldAlertIcon />} title="No defence nodes commissioned" className="border bg-card py-12">
          Commission a defence node to deploy host-defence monitoring, tarpits, mirages, and canaries.
        </EmptyState>
      ) : (
        <Card className="overflow-hidden py-0">
          <ul aria-label="Defence nodes" className="divide-y md:hidden">
            {sensors.map((n) => {
              const nodeBindings = bindings.filter((b) => b.nodeId === n.id)
              const nodeCatchCount = catchesByNode[n.id] ?? catches.filter((c) => c.nodeId === n.id).length
              const silent = g.telemetryOf(n).silent
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => setOpenNodeId(n.id)}
                    className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                  >
                    <StatusDot tone={silent ? "muted" : "ok"} className="size-2 shrink-0" />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="block truncate font-mono text-sm font-medium">{n.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {n.realmName} ·{" "}
                        {nodeBindings.length
                          ? nodeBindings.map((b) => MECH_LABEL[b.kind]).join(", ")
                          : "Standby"}
                      </span>
                    </span>
                    <Badge variant="outline" className={cn("shrink-0 tabular-nums", toneBadge[nodeCatchCount ? "warn" : "muted"])}>
                      {catchCount(nodeCatchCount)}
                    </Badge>
                    <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="overflow-x-auto max-md:hidden">
            <Table>
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Node</TableHead>
                  <TableHead className={tableHead}>Realm</TableHead>
                  <TableHead className={tableHead}>What it is doing</TableHead>
                  <TableHead className={tableHead}>Status</TableHead>
                  <TableHead className={cn(tableHead, "text-right")}>Caught (24 h)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sensors.map((n) => {
                  const nodeBindings = bindings.filter((b) => b.nodeId === n.id)
                  const nodeCatchCount = catchesByNode[n.id] ?? catches.filter((c) => c.nodeId === n.id).length
                  const silent = g.telemetryOf(n).silent
                  return (
                    <TableRow
                      key={n.id}
                      {...rowOpenProps(() => setOpenNodeId(n.id))}
                      className="cursor-pointer hover:bg-muted/50"
                    >
                      <TableCell className={tableCell}>
                        <RowOpenButton name={n.name} onOpen={() => setOpenNodeId(n.id)} className="font-mono font-medium">
                          {n.name}
                        </RowOpenButton>
                      </TableCell>
                      <TableCell className={tableCell}>{n.realmName}</TableCell>
                      <TableCell className={tableCell}>
                        {nodeBindings.length ? (
                          <div className="flex flex-wrap gap-1.5">
                            {nodeBindings.map((b) => (
                              <Badge key={b.id} variant="outline" className={toneBadge.muted}>
                                {MECH_LABEL[b.kind]}
                              </Badge>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">Standby · host defence ready</span>
                        )}
                      </TableCell>
                      <TableCell className={tableCell}>
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <StatusDot tone={silent ? "muted" : "ok"} className="size-2" />
                          {silent ? "Silent" : "Reporting"}
                        </span>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-right tabular-nums")}>
                        {nodeCatchCount}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}

      {openNode && (
        <DefenceNodeSheet
          node={openNode}
          bindings={bindings.filter((b) => b.nodeId === openNode.id)}
          catches={catches.filter((c) => c.nodeId === openNode.id)}
          onClose={() => setOpenNodeId(null)}
        />
      )}
    </Page>
  )
}

function DefenceNodeSheet({
  node,
  bindings,
  catches,
  onClose,
}: {
  node: NodeView
  bindings: ApiDefenceBinding[]
  catches: ApiDefenceCatch[]
  onClose: () => void
}) {
  const g = useConsole()
  const silent = g.telemetryOf(node).silent
  const cliCmd = "conflux host-defense"

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 font-mono">
            <StatusDot tone={silent ? "muted" : "ok"} className="size-2.5" />
            {node.name}
          </SheetTitle>
          <SheetDescription>
            Defence node in {node.realmName} · {bindings.length} active {bindings.length === 1 ? "protection" : "protections"} · {catchCount(catches.length)}
          </SheetDescription>
        </SheetHeader>

        <Tabs defaultValue="config" className="px-4 pb-6">
          <TabsList className="w-full">
            <TabsTrigger value="config" className="flex-1">Config</TabsTrigger>
            <TabsTrigger value="caught" className="flex-1">Caught ({catches.length})</TabsTrigger>
            <TabsTrigger value="cli" className="flex-1">Setup &amp; CLI</TabsTrigger>
          </TabsList>

          <TabsContent value="config" className="mt-4 flex flex-col gap-4">
            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 border bg-muted/20 p-3 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">Realm</dt>
                <dd className="font-medium">{node.realmName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Role</dt>
                <dd className="capitalize">{node.role}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Telemetry</dt>
                <dd>{node.exports ? "OTLP enabled" : "OTLP disabled"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Credential</dt>
                <dd className="tabular-nums">{node.credLabel}</dd>
              </div>
            </dl>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Active protections
              </h3>
              {bindings.length === 0 ? (
                <p className="border bg-muted/20 p-3 text-xs text-muted-foreground">
                  No protections are currently bound to this node.
                </p>
              ) : (
                bindings.map((b) => (
                  <div key={b.id} className="space-y-2 border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{b.title}</span>
                      <Badge variant="outline" className={toneBadge[b.status === "expiring" ? "warn" : "ok"]}>
                        {MECH_LABEL[b.kind]}
                      </Badge>
                    </div>
                    <p className="font-mono text-xs text-muted-foreground">{b.target}</p>
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 border-t pt-2 text-xs sm:grid-cols-2">
                      {b.config.map((c) => (
                        <div key={c.k} className="min-w-0">
                          <dt className="text-muted-foreground">{c.k}</dt>
                          <dd className="truncate font-mono">{c.v}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))
              )}
            </div>
          </TabsContent>

          <TabsContent value="caught" className="mt-4 flex flex-col gap-3">
            {catches.length === 0 ? (
              <EmptyState icon={<ShieldCheckIcon />} title="Nothing caught on this node" className="py-8">
                Probes hitting bound decoys, tarpits, or host-defence listeners will appear here.
              </EmptyState>
            ) : (
              catches.map((c) => (
                <div key={c.id} className="space-y-1.5 border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className={toneBadge[SEVERITY_TONE[c.severity]]}>
                        <span className="capitalize">{c.severity}</span>
                      </Badge>
                      <span className="text-xs text-muted-foreground">{MECH_LABEL[c.mechanism]}</span>
                    </div>
                    <span className="text-xs text-muted-foreground">{ftime(c.at)}</span>
                  </div>
                  <p className="text-sm font-medium">{c.summary}</p>
                  <p className="text-xs text-muted-foreground">{c.detail}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {c.sourceAddr} → {c.dst} ({c.proto}) · {c.actionTaken}
                  </p>
                </div>
              ))
            )}
          </TabsContent>

          <TabsContent value="cli" className="mt-4 flex flex-col gap-3">
            <p className="text-xs/relaxed text-muted-foreground">
              Inspect active host-defence listeners and local catch counters directly on the node host.
            </p>
            <div className="relative">
              <CodeBlock lines={[cliCmd]} className="pr-10 text-xs" />
              <CopyButton value={cliCmd} label="Copy status command" className="absolute top-1.5 right-1.5 dark" />
            </div>
            <Button variant="outline" size="sm" onClick={() => { onClose(); g.openNode(node.id) }}>
              Open full node details
            </Button>
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}

type ProtectionKind = "tarpit" | "mirage" | "canary" | "freeze-egress" | "redirect"

function AddProtectionDialog({
  open,
  defaultRealmId,
  onClose,
}: {
  open: boolean
  defaultRealmId: string
  onClose: () => void
}) {
  const g = useConsole()
  const realms = g.realms.filter((r) => g.canOperateRealm(r.id))
  const [realmId, setRealmId] = React.useState(defaultRealmId)
  const [kind, setKind] = React.useState<ProtectionKind>("tarpit")
  const [targetNodeId, setTargetNodeId] = React.useState("")
  const [honeypotNodeId, setHoneypotNodeId] = React.useState("")
  const [honeypotPort, setHoneypotPort] = React.useState("2222")
  const [dstPrefix, setDstPrefix] = React.useState("")
  const [port, setPort] = React.useState("")
  const [ttlMinutes, setTtlMinutes] = React.useState(String(TTL_PRESETS[1]?.minutes ?? 240))
  const [detail, setDetail] = React.useState("")
  const [error, setError] = React.useState("")

  const create = useCreatePolicy(realmId)
  const selectedRealm = realms.find((r) => r.id === realmId)
  const realmCidr = selectedRealm?.cidr ?? ""
  const realmNodes = g.active.filter((n) => n.realm === realmId && !n.observer)
  const effectiveNodeId = kind === "canary" ? targetNodeId : targetNodeId || realmNodes[0]?.id || ""
  const honeypotOptions = realmNodes.filter((n) => n.id !== effectiveNodeId)
  const effectiveHoneypotId = honeypotOptions.some((n) => n.id === honeypotNodeId)
    ? honeypotNodeId
    : (honeypotOptions[0]?.id ?? "")

  const allowedKinds: ProtectionKind[] = g.can.redirect
    ? ["tarpit", "mirage", "canary", "freeze-egress", "redirect"]
    : ["tarpit", "mirage", "canary", "freeze-egress"]

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    const value = detail.trim()
    const prefix = dstPrefix.trim()
    const parsedPort = port.trim() ? Number(port.trim()) : 0
    const parsedHpPort = Number(honeypotPort.trim())

    if (kind !== "canary" && !effectiveNodeId) {
      return setError("Select a target node for this protection.")
    }
    if (kind === "tarpit") {
      if (prefix && !isValidCidr(prefix)) return setError("Enter a valid destination CIDR prefix.")
      if (port.trim() && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535)) {
        return setError("Port must be between 1 and 65535.")
      }
      if (value && utf8Bytes(value) > 256) return setError("Tarpit banner must be at most 256 bytes of UTF-8.")
    }
    if (kind === "freeze-egress" && value && utf8Bytes(value) > 256) {
      return setError("Freeze reason must be at most 256 bytes of UTF-8.")
    }
    if (kind === "mirage") {
      if (!value || !isValidCidr(value)) return setError("Enter an explicit decoy CIDR prefix (e.g. 10.20.0.240/28).")
    }
    if (kind === "canary") {
      if (!value || !isValidCidr(value)) return setError("Enter an explicit decoy CIDR prefix (e.g. 10.20.0.250/32).")
      if (port.trim() && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535)) {
        return setError("Port must be between 1 and 65535.")
      }
    }
    if (kind === "redirect") {
      if (!effectiveHoneypotId) return setError("Select a separate honeypot node in this realm.")
      if (effectiveHoneypotId === effectiveNodeId) return setError("Honeypot node must differ from the target node.")
      if (!Number.isInteger(parsedHpPort) || parsedHpPort < 1 || parsedHpPort > 65_535) {
        return setError("Honeypot port must be between 1 and 65535.")
      }
      if (prefix && !isValidCidr(prefix)) return setError("Enter a valid destination CIDR prefix.")
      if (port.trim() && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535)) {
        return setError("Port must be between 1 and 65535.")
      }
    }

    const mins = Number(ttlMinutes) || 240
    const notAfter = kind === "canary" ? undefined : new Date(getNow() + mins * 60_000).toISOString()
    const ruleId = `${kind.replace(/[^a-z]/g, "")}-${getNow().toString(36).slice(-6)}`
    const spec: Record<string, unknown> =
      kind === "tarpit"
        ? {
            id: ruleId,
            dstPrefix: prefix || realmCidr,
            portMin: parsedPort || 22,
            portMax: parsedPort || 22,
            windowSize: 16,
            trickleIntervalMs: 2500,
            banner: value || "SSH-2.0-OpenSSH_8.9",
          }
        : kind === "mirage"
          ? { id: ruleId, prefixes: [value] }
          : kind === "freeze-egress"
            ? {
                id: ruleId,
                reason: value || "Contained via Defence console",
                sendIcmp: false,
                allowPrefixes: [],
              }
            : kind === "redirect"
              ? {
                  id: ruleId,
                  honeypotNodeId: effectiveHoneypotId,
                  honeypotPort: parsedHpPort,
                  dstPrefix: prefix,
                  proto: 6,
                  portMin: parsedPort,
                  portMax: parsedPort,
                }
              : {
                  rules: [
                    {
                      id: ruleId,
                      dstPrefix: value,
                      proto: 6,
                      portMin: parsedPort || 445,
                      portMax: parsedPort || 445,
                      action: "banner",
                      banner: "SMB decoy",
                      autoQuarantine: true,
                      autoQuarantineTtlSec: 1800,
                    },
                  ],
                }
    const label = MECH_LABEL[kind]
    const policyName =
      kind === "redirect"
        ? `${label} → ${honeypotOptions.find((n) => n.id === effectiveHoneypotId)?.name ?? "honeypot"}`
        : value
          ? `${label} — ${value.slice(0, 48)}`
          : `${label} protection`
    try {
      await create.mutateAsync({
        kind,
        name: policyName,
        targetNodeId: effectiveNodeId || undefined,
        ...(notAfter ? { notAfter } : {}),
        spec,
      })
      g.flash(`${label} protection added.`)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add protection.")
    }
  }

  const detailLabel =
    kind === "tarpit"
      ? "Banner text"
      : kind === "mirage"
        ? "Decoy CIDR prefix"
        : kind === "freeze-egress"
          ? "Reason"
          : "Decoy CIDR prefix"

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add active protection</DialogTitle>
          <DialogDescription>
            Creates a protection rule enforced automatically by the selected realm and defence nodes.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="dp-realm">Realm</FieldLabel>
            <NativeSelect
              id="dp-realm"
              value={realmId}
              onChange={(e) => {
                setRealmId(e.target.value)
                setTargetNodeId("")
                setHoneypotNodeId("")
                setError("")
              }}
              className="w-full"
            >
              {realms.map((r) => (
                <NativeSelectOption key={r.id} value={r.id}>
                  {g.realmLabel(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="dp-kind">Mechanism</FieldLabel>
            <NativeSelect
              id="dp-kind"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as ProtectionKind)
                setDetail("")
                setError("")
              }}
              className="w-full"
            >
              {allowedKinds.map((k) => (
                <NativeSelectOption key={k} value={k}>
                  {MECH_LABEL[k]} — {MECH_DESC[k]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <div className={cn("grid grid-cols-1 gap-4", kind !== "canary" && "sm:grid-cols-2")}>
            <Field>
              <FieldLabel htmlFor="dp-node">
                {kind === "canary" ? "Target node (optional)" : "Target node"}
              </FieldLabel>
              <NativeSelect
                id="dp-node"
                value={effectiveNodeId}
                onChange={(e) => {
                  setTargetNodeId(e.target.value)
                  setError("")
                }}
                className="w-full"
              >
                {kind === "canary" && <NativeSelectOption value="">All nodes in realm</NativeSelectOption>}
                {realmNodes.map((n) => (
                  <NativeSelectOption key={n.id} value={n.id}>
                    {n.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {kind !== "canary" && (
              <Field>
                <FieldLabel htmlFor="dp-ttl">Duration</FieldLabel>
                <NativeSelect id="dp-ttl" value={ttlMinutes} onChange={(e) => setTtlMinutes(e.target.value)} className="w-full">
                  {TTL_PRESETS.map((p) => (
                    <NativeSelectOption key={p.minutes} value={String(p.minutes)}>
                      {p.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </div>
          {kind === "redirect" ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="dp-honeypot">Honeypot node</FieldLabel>
                  <NativeSelect
                    id="dp-honeypot"
                    value={effectiveHoneypotId}
                    onChange={(e) => {
                      setHoneypotNodeId(e.target.value)
                      setError("")
                    }}
                    className="w-full"
                  >
                    {honeypotOptions.length === 0 ? (
                      <NativeSelectOption value="">No other node in realm</NativeSelectOption>
                    ) : (
                      honeypotOptions.map((n) => (
                        <NativeSelectOption key={n.id} value={n.id}>
                          {n.name}
                        </NativeSelectOption>
                      ))
                    )}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="dp-hp-port">Honeypot port</FieldLabel>
                  <Input
                    id="dp-hp-port"
                    className="font-mono"
                    inputMode="numeric"
                    value={honeypotPort}
                    onChange={(e) => {
                      setHoneypotPort(e.target.value)
                      setError("")
                    }}
                    placeholder="2222"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="dp-prefix">Destination CIDR (optional)</FieldLabel>
                  <Input
                    id="dp-prefix"
                    className="font-mono"
                    value={dstPrefix}
                    onChange={(e) => {
                      setDstPrefix(e.target.value)
                      setError("")
                    }}
                    placeholder={realmCidr || "Any"}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="dp-port">Match port (optional)</FieldLabel>
                  <Input
                    id="dp-port"
                    className="font-mono"
                    inputMode="numeric"
                    value={port}
                    onChange={(e) => {
                      setPort(e.target.value)
                      setError("")
                    }}
                    placeholder="Any"
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              {(kind === "tarpit" || kind === "canary") && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {kind === "tarpit" && (
                    <Field>
                      <FieldLabel htmlFor="dp-prefix">Target CIDR (optional)</FieldLabel>
                      <Input
                        id="dp-prefix"
                        className="font-mono"
                        value={dstPrefix}
                        onChange={(e) => {
                          setDstPrefix(e.target.value)
                          setError("")
                        }}
                        placeholder={realmCidr}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor="dp-port">Port (optional)</FieldLabel>
                    <Input
                      id="dp-port"
                      className="font-mono"
                      inputMode="numeric"
                      value={port}
                      onChange={(e) => {
                        setPort(e.target.value)
                        setError("")
                      }}
                      placeholder={kind === "tarpit" ? "22" : "445"}
                    />
                  </Field>
                </div>
              )}
              <Field>
                <FieldLabel htmlFor="dp-detail">{detailLabel}</FieldLabel>
                <Input
                  id="dp-detail"
                  className="font-mono"
                  value={detail}
                  onChange={(e) => {
                    setDetail(e.target.value)
                    setError("")
                  }}
                  placeholder={
                    kind === "tarpit"
                      ? "SSH-2.0-OpenSSH_8.9"
                      : kind === "mirage"
                        ? "10.20.0.240/28"
                        : kind === "canary"
                          ? "10.20.0.250/32"
                          : "Investigating anomalous egress"
                  }
                />
              </Field>
            </>
          )}
          {error && <ProblemText>{error}</ProblemText>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Adding…" : "Add protection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
