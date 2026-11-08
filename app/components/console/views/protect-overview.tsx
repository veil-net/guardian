"use client"

import { PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { RequireCredential } from "@/components/console/first-run"
import { FigureStrip, Page, PageHeader, type StripFigure } from "@/components/console/primitives"
import {
  CareCard,
  CredentialCard,
  HealthCard,
  HourCard,
  LatestControlCard,
  NetworkMap,
  ReachCard,
  RenewalsCard,
  Sparkline,
  StackCard,
} from "@/components/console/protect/overview-panels"
import { machinesHref } from "@/components/console/protect/vocabulary"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useRealmHours } from "@/hooks/use-telemetry"
import { plural } from "@/lib/guardian/format"

/**
 * Protect's overview: the overlay at a glance, its realms and nodes on a
 * map, how they reach each other, the last hour, what they run, what needs
 * care, what operators did, and this guardian's own credential, renewals and
 * health. Every figure is a read the console already makes.
 */
export function ProtectOverviewView() {
  return (
    <RequireCredential>
      <ProtectOverview />
    </RequireCredential>
  )
}

function ProtectOverview() {
  const g = useConsole()
  const hours = useRealmHours(
    g.realms.map((r) => r.id),
    { enabled: g.adopted, poll: g.live }
  )

  const readings = g.active.map(g.nodeView).map((n) => ({ n, t: g.telemetryOf(n) }))
  const live = readings.flatMap(({ n, t }) => (t.silent ? [] : [{ n, t }]))
  const silent = readings.length - live.length
  const connections = live.reduce((sum, { t }) => sum + t.conn, 0)
  const relay = live.reduce((sum, { t }) => sum + t.relay, 0)
  const relayers = live.filter(({ t }) => t.relay > 0).map(({ n }) => n.name)
  const expired = readings.filter(({ n }) => n.days < 0).length
  const soon = readings.filter(({ n }) => n.days >= 0 && n.days <= 7).length
  const blocks = g.realms.reduce((sum, r) => sum + g.blocksOf(r.id).blocks.length, 0)
  const lastRefusal = g.lastRefusal
  const points = hours.data?.connections ?? []

  const figures: StripFigure[] = [
    {
      key: "connected",
      label: "Connected",
      value: live.length,
      of: `of ${readings.length}`,
      note: silent ? `${silent} not reporting` : "All reporting",
      href: machinesHref({ filter: silent ? "silent" : "connected" }),
    },
    {
      key: "connections",
      label: "Connections now",
      value: connections,
      children: points.length > 1 && (
        <Sparkline points={points} label={`Connections over the last hour, from ${points[0][1]} to ${points.at(-1)![1]}`} />
      ),
    },
    {
      key: "relay",
      label: "Relay circuits",
      value: relay,
      note: relayers.length ? `Via ${relayers.join(", ")}` : "None active",
    },
    {
      key: "credentials",
      label: "Credentials needing attention",
      value: expired + soon,
      tone: expired ? "bad" : soon ? "warn" : "default",
      note: `${soon} within 7 days, ${expired} expired`,
      href: machinesHref({ filter: "expiring" }),
    },
    // The renewal record is an auditor's: a user sees no figure from it.
    ...(g.can.audit
      ? [
          {
            key: "refused",
            label: "Renewals refused, 24 h",
            value: g.refused24,
            tone: g.refused24 ? ("bad" as const) : ("default" as const),
            note: g.refused24 && lastRefusal ? lastRefusal.reason : `${g.renewed24} renewed`,
            href: "/protect/renewals",
          },
        ]
      : []),
    {
      key: "blocks",
      label: "Blocks in force",
      value: blocks,
      note: blocks ? `${plural(blocks, "node")} blocked` : "No nodes blocked",
      href: "/protect/access",
    },
  ]

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  return (
    <Page>
      <PageHeader title="Protect" description="Nodes, realms and traffic on the overlay.">
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="protect" />

      {/* An odd count leaves its last figure the phone's whole row, not half of one beside a gap. */}
      <FigureStrip
        label="At a glance"
        figures={figures}
        className={cn("max-sm:[&>*:last-child:nth-child(odd)]:col-span-2", g.can.audit ? "xl:grid-cols-6" : "xl:grid-cols-5")}
      />

      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        <NetworkMap className="lg:col-span-2" />
        <ReachCard readings={readings} />
      </div>

      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        <HourCard className="lg:col-span-2" hour={hours.data} pending={hours.pending} meta="Sum across all nodes" />
        <StackCard />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <CareCard className={g.can.audit ? "lg:col-span-2" : "lg:col-span-3"} />
        {g.can.audit && <LatestControlCard />}
      </div>

      <div className="grid items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
        <CredentialCard />
        {g.can.audit && <RenewalsCard />}
        <HealthCard />
      </div>
    </Page>
  )
}
