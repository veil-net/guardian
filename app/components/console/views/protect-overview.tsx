"use client"

import Link from "next/link"
import { LayersIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { linkText, Page, PageHeader } from "@/components/console/primitives"
import {
  CredentialCard,
  HourCard,
  LatestControlCard,
  NetworkMap,
  NodesNeedingAttention,
  Sparkline,
} from "@/components/console/protect/overview-panels"
import { credentialTally, LAPSED_INFO, machinesHref, reportingTally, reportingTile } from "@/components/console/protect/vocabulary"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useRealmHours } from "@/hooks/use-telemetry"
import { plural } from "@/lib/guardian/format"

/**
 * Protect's overview: the overlay at a glance as figure tiles, the nodes that
 * need someone beside this guardian's realm credential, the realms and their
 * nodes on a map with how they are reached, then the last hour and the latest
 * control activity. What runs the fleet is on Stack & compliance. Every figure
 * is a read the console already makes.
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
  // Every node in service counts; the phones that are away are said apart from the nodes not reporting.
  const fleet = reportingTally(readings)
  const reporting = reportingTile(fleet, "connected")
  const connections = live.reduce((sum, { t }) => sum + t.conn, 0)
  const relay = live.reduce((sum, { t }) => sum + t.relay, 0)
  const mtus = live.flatMap(({ t }) => (t.mtu === null ? [] : [t.mtu]))
  const mtu = mtus.length ? (Math.min(...mtus) === Math.max(...mtus) ? String(mtus[0]) : `${Math.min(...mtus)}–${Math.max(...mtus)}`) : "—"
  const { expired, soon, lapsed, healthy } = credentialTally(readings.map(({ n }) => n))
  const blocks = g.realms.reduce((sum, r) => sum + g.blocksOf(r.id).blocks.length, 0)
  const points = hours.data?.connections ?? []
  const attempts = g.renewed24 + g.refused24
  const each = readings.length

  const tiles: Tile[] = [
    {
      key: "fleet",
      area: "Nodes",
      label: "Fleet",
      action: { href: machinesHref({ filter: fleet.silent ? "silent" : "connected" }), label: "Nodes" },
      figure: fleet.connected,
      context: `of ${plural(each, "node")} reporting`,
      bar: reporting.bar,
      counts: [
        ...reporting.counts,
        { key: "blocks", tone: blocks ? "bad" : undefined, n: blocks, word: blocks === 1 ? "block in force" : "blocks in force" },
      ],
    },
    {
      key: "credentials",
      area: "Nodes",
      label: "Node credentials",
      info: lapsed ? LAPSED_INFO : undefined,
      action: { href: machinesHref({ filter: "expiring" }), label: "Expiring", name: "node credentials" },
      figure: expired + soon,
      context: `of ${each} ${expired + soon === 1 ? "needs" : "need"} attention`,
      bar: {
        label: `${expired} expired, ${soon} expire within 7 days, ${healthy} healthy${lapsed ? `, ${lapsed} lapsed` : ""}`,
        parts: [
          { key: "expired", value: expired, tone: "bad" },
          { key: "soon", value: soon, tone: "warn" },
          { key: "healthy", value: healthy, tone: "ok" },
          { key: "lapsed", value: lapsed, tone: "muted" },
        ],
      },
      counts: [
        { key: "expired", tone: "bad", n: expired, word: "expired" },
        { key: "soon", tone: "warn", n: soon, word: soon === 1 ? "expires within 7 days" : "expire within 7 days" },
        // A phone's credential past its date renews on its next start: said, and asked of nobody.
        ...(lapsed ? [{ key: "lapsed", tone: "muted" as const, n: lapsed, word: "lapsed" }] : []),
      ],
    },
    // The renewal record is an auditor's: a user sees no figure from it.
    ...(g.can.audit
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

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  return (
    <Page>
      <PageHeader
        title="Protect"
        description={`Nodes, realms and overlay traffic across ${g.realms.length === 1 ? "the guardian realm" : `all ${g.realms.length} realms`}.`}
      >
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="protect" />

      <TileStrip label="Fleet at a glance" tiles={tiles} />

      <div className="flex flex-wrap items-start gap-4">
        <NodesNeedingAttention className="min-w-0 grow-999 basis-140" />
        <CredentialCard className="min-w-0 grow basis-80" />
      </div>

      <NetworkMap />

      <div className="flex flex-wrap items-stretch gap-4">
        <HourCard className="grow-999 basis-140" hour={hours.data} pending={hours.pending} meta="Sum across all nodes" href="/protect/telemetry" />
        {g.can.audit && <LatestControlCard className="grow basis-80" />}
      </div>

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
    </Page>
  )
}
