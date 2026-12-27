"use client"

import * as React from "react"
import Link from "next/link"
import { LayersIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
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
import { RequireCapability } from "@/components/console/section-disabled"
import { RoleRequired } from "@/components/console/states"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useRealmHours } from "@/hooks/use-telemetry"
import { plural } from "@/lib/guardian/format"

/**
 * Network's overview: live 3D overlay topology (node hostnames and operational
 * state only — no AI intrusion sections here, which live under Defence),
 * fleet tiles, nodes needing attention, credential/quota summary, last hour
 * traffic, and latest control activity.
 */
export function NetworkOverviewView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.protect ? (
        <Page>
          <PageHeader title="Network" description="Overlay, nodes and telemetry." />
          <RoleRequired title="Manager or User role required">
            Network fleet operations are not part of the Auditor role. Use Audit, Discover, Defence, and Manage to inspect records.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <NetworkOverview />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function NetworkOverview() {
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
    ...(g.can.realmAudit
      ? [
          {
            key: "renewals",
            area: "Renewals",
            label: "Last 24 h",
            action: { href: "/network/renewals", label: "Renewals" },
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
      action: { href: "/network/telemetry", label: "Telemetry" },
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

  const commissionRealm = g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id)) ?? g.realms.find((r) => g.canOperateRealm(r.id))
  const openCommission = () => commissionRealm && g.openModal({ kind: "commission", realmId: commissionRealm.id })

  return (
    <Page>
      <PageHeader
        title="Network"
        description={
          g.realms.length === 0
            ? "Nodes, realms and overlay traffic for your account."
            : `Realms, nodes and overlay traffic across ${g.realms.length === 1 ? g.realmLabel(g.realms[0]) : `all ${g.realms.length} realms`}.`
        }
      >
        {g.can.commission && commissionRealm && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="network" />

      <NetworkMap />

      <TileStrip label="Fleet at a glance" tiles={tiles} />

      <div className="flex flex-wrap items-start gap-4">
        <NodesNeedingAttention className="min-w-0 grow-999 basis-140" />
        {g.can.readsEveryone && <CredentialCard className="min-w-0 grow basis-80" />}
      </div>

      <div className="flex flex-wrap items-stretch gap-4">
        <HourCard className="grow-999 basis-140" hour={hours.data} pending={hours.pending} meta="Sum across all nodes" href="/network/telemetry" />
        {g.can.manage && <LatestControlCard className="grow basis-80" />}
      </div>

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
