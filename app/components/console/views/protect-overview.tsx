"use client"

import * as React from "react"
import Link from "next/link"
import { LayersIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { AgentOverview, OverviewSection, useNodeFindings } from "@/components/console/agent/overview-section"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { linkText, Page, PageHeader } from "@/components/console/primitives"
import { CredentialCard } from "@/components/console/platform-cards"
import {
  HourCard,
  LatestControlCard,
  NetworkMap,
  NodesNeedingAttention,
} from "@/components/console/protect/overview-panels"
import { Sparkline } from "@/components/console/sparkline"
import { machinesHref } from "@/components/console/protect/vocabulary"
import { RoleRequired } from "@/components/console/states"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useRealmHours } from "@/hooks/use-telemetry"
import { plural } from "@/lib/guardian/format"

/**
 * Protect's overview. The network visualiser is the main view and first
 * section for every Protect role (realms and their nodes on a map with how
 * they are reached, a node with an open finding marked on it). For an admin
 * or a manager, AI agent intrusion detection sits below it (its figures,
 * findings per day, suggested actions and latest findings, or the way to link
 * one), followed by the fleet & overlay sections (figure tiles, nodes needing
 * attention beside this guardian's realm credential, the last hour and the
 * latest control activity); a user sees the network visualiser and fleet
 * panels alone. What runs the fleet is on Stack & compliance.
 */
export function ProtectOverviewView() {
  const g = useConsole()
  if (!g.can.protect)
    return (
      <Page>
        <PageHeader title="Protect" description="Overlay, nodes and telemetry." />
        <RoleRequired title="Manager or User role required">
          Protect fleet operations are not part of the Auditor role. Use Audit, Discover, and Manage to inspect records.
        </RoleRequired>
      </Page>
    )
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
  const mtus = live.flatMap(({ t }) => (t.mtu === null ? [] : [t.mtu]))
  const mtu = mtus.length ? (Math.min(...mtus) === Math.max(...mtus) ? String(mtus[0]) : `${Math.min(...mtus)}–${Math.max(...mtus)}`) : "—"
  const expired = readings.filter(({ n }) => n.days < 0).length
  const soon = readings.filter(({ n }) => n.days >= 0 && n.days <= 7).length
  const blocks = g.realms.reduce((sum, r) => sum + g.blocksOf(r.id).blocks.length, 0)
  const points = hours.data?.connections ?? []
  const attempts = g.renewed24 + g.refused24
  const each = readings.length

  const tiles: Tile[] = [
    {
      key: "fleet",
      area: "Nodes",
      label: "Fleet",
      action: { href: machinesHref({ filter: silent ? "silent" : "connected" }), label: "Nodes" },
      figure: live.length,
      context: `of ${plural(each, "node")} reporting`,
      bar: {
        label: `${live.length} connected, ${silent} not reporting`,
        parts: [
          { key: "connected", value: live.length, tone: "ok" },
          { key: "silent", value: silent, tone: "muted" },
        ],
      },
      counts: [
        { key: "connected", tone: "ok", n: live.length, word: "connected" },
        { key: "silent", tone: "muted", n: silent, word: "not reporting" },
        { key: "blocks", tone: blocks ? "bad" : undefined, n: blocks, word: blocks === 1 ? "block in force" : "blocks in force" },
      ],
    },
    {
      key: "credentials",
      area: "Nodes",
      label: "Node credentials",
      action: { href: machinesHref({ filter: "expiring" }), label: "Expiring", name: "node credentials" },
      figure: expired + soon,
      context: `of ${each} ${expired + soon === 1 ? "needs" : "need"} attention`,
      bar: {
        label: `${expired} expired, ${soon} expire within 7 days, ${each - expired - soon} healthy`,
        parts: [
          { key: "expired", value: expired, tone: "bad" },
          { key: "soon", value: soon, tone: "warn" },
          { key: "healthy", value: each - expired - soon, tone: "ok" },
        ],
      },
      counts: [
        { key: "expired", tone: "bad", n: expired, word: "expired" },
        { key: "soon", tone: "warn", n: soon, word: soon === 1 ? "expires within 7 days" : "expire within 7 days" },
      ],
    },
    // The renewal record is an auditor's (and scoped sub-realm members' for their own realms): a user sees no figure from it.
    ...(g.can.realmAudit
      ? [
          {
            key: "renewals",
            area: "Renewals",
            label: "Last 24 h",
            action: { href: "/protect/renewals", label: "Renewals" },
            figure: g.refused24,
            context: `refused of ${plural(attempts, "attempt")}`,
            bar: {
              label: `${g.renewed24} renewed, ${g.refused24} refused`,
              parts: [
                { key: "renewed", value: g.renewed24, tone: "ok" as const },
                { key: "refused", value: g.refused24, tone: "warn" as const },
              ],
            },
            counts: [
              { key: "renewed", tone: "ok" as const, n: g.renewed24, word: "renewed" },
              { key: "refused", tone: "warn" as const, n: g.refused24, word: "refused" },
            ],
          },
        ]
      : []),
    {
      key: "traffic",
      area: "Overlay",
      label: "Traffic now",
      action: { href: "/protect/telemetry", label: "Telemetry" },
      figure: connections,
      context: connections === 1 ? "connection" : "connections",
      picture: points.length > 1 && (
        <Sparkline points={points} label={`Connections over the last hour, from ${points[0][1]} to ${points.at(-1)![1]}`} />
      ),
      counts: [
        { key: "relay", n: relay, word: relay === 1 ? "relay circuit" : "relay circuits" },
        { key: "mtu", n: mtu, word: "overlay MTU" },
      ],
    },
  ]

  // The agent's findings are an admin's and a manager's: a user sees the secure network alone, as before.
  const agent = g.isManager
  // The page's one read of the open findings, polled here: the map's marks and Nodes needing attention.
  const { marks, open } = useNodeFindings(agent, g.live)

  const commissionRealm = g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id)) ?? g.realms.find((r) => g.canOperateRealm(r.id))
  const openCommission = () => commissionRealm && g.openModal({ kind: "commission", realmId: commissionRealm.id })

  return (
    <Page>
      <PageHeader
        title="Protect"
        description={
          g.realms.length === 0
            ? "Nodes, realms and overlay traffic for your account."
            : `Realms, nodes, overlay traffic${agent ? " and intrusion detection" : ""} across ${g.realms.length === 1 ? g.realmLabel(g.realms[0]) : `all ${g.realms.length} realms`}.`
        }
      >
        {g.can.commission && commissionRealm && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="protect" />

      <NetworkMap marks={marks} />

      {agent && (
        <OverviewSection
          title="AI agent intrusion detection"
          action={
            <Link href="/protect/agent" className={cn(linkText, "text-xs font-medium")}>
              Agent page
            </Link>
          }
        >
          <AgentOverview open={open} />
        </OverviewSection>
      )}

      <FleetSections agent={agent}>
        <TileStrip label="Fleet at a glance" tiles={tiles} />

        <div className="flex flex-wrap items-start gap-4">
          <NodesNeedingAttention className="min-w-0 grow-999 basis-140" findings={marks} />
          {/* Only the stack's full status carries the delegation's dates: an admin's (an auditor has no Protect). */}
          {g.can.readsEveryone && <CredentialCard className="min-w-0 grow basis-80" />}
        </div>

        <div className="flex flex-wrap items-stretch gap-4">
          <HourCard className="grow-999 basis-140" hour={hours.data} pending={hours.pending} meta="Sum across all nodes" href="/protect/telemetry" />
          {g.can.manage && <LatestControlCard className="grow basis-80" />}
        </div>
      </FleetSections>

      {g.can.realm && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <LayersIcon aria-hidden className="size-3.5 shrink-0" />
          <span>
            conflux builds, in-band telemetry, the metrics store and system health are on{" "}
            <Link href="/deployment" className={cn(linkText, "text-xs font-medium")}>
              Stack &amp; compliance
            </Link>
            .
          </span>
        </p>
      )}
    </Page>
  )
}

/** Fleet and overlay panels: their own section below AI agent intrusion detection, or bare for a role with no agent section. */
function FleetSections({ agent, children }: { agent: boolean; children: React.ReactNode }) {
  if (!agent) return <>{children}</>
  return <OverviewSection title="Fleet & overlay">{children}</OverviewSection>
}
