"use client"

import * as React from "react"
import Link from "next/link"
import { PlusIcon } from "lucide-react"
import { Bar, BarChart, CartesianGrid, Cell, XAxis } from "recharts"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { RequireCredential } from "@/components/console/first-run"
import { ProductPages } from "@/components/product-pages"
import { InfoTip } from "@/components/console/info-tip"
import {
  FactGrid,
  Meter,
  Page,
  PageHeader,
  PanelHeader,
  StatGrid,
  StatTile,
  StatusDot,
} from "@/components/console/primitives"
import { ftime, ms, tierLabel } from "@/lib/guardian/format"
import { useConsole } from "@/hooks/use-console"
import { toneFill, toneText, type Tone } from "@/lib/guardian/tone"

/**
 * Protect's overview: the fleet's figures, its renewals, the realm credential,
 * the soonest node credentials and the stack's health. The panels the
 * console's first page carried, here until Protect's redesign brings its own.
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
  const genesisActive = g.active.filter(g.isGenesis).length

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  return (
    <Page>
      <PageHeader title="Protect" description="The overlay: its machines, its realms, and what they carry.">
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="protect" />

      <StatGrid>
        <StatTile
          label="Realms"
          value={g.realms.length}
          note={g.pathLen ? `1 guardian · ${g.realms.length - 1} sub-realms` : `guardian realm only · ${tierLabel(g.deployment.tier)}`}
          href="/protect/realms"
        />
        <StatTile
          label="Active nodes"
          value={g.active.length}
          note={`${genesisActive} genesis · ${g.active.length - genesisActive} member`}
          href="/protect/machines"
        />
        <StatTile
          label="Renewals · 24h"
          value={g.renewed24}
          note={`${g.refused24} refused`}
          href="/protect/renewals"
        />
        <StatTile
          label="Expiring ≤ 7 days"
          value={g.expiring.length}
          note="incl. expired, still renewable"
          tone={g.expiring.length ? "warn" : "default"}
          href="/protect/machines?filter=expiring"
        />
      </StatGrid>

      <div className="grid gap-4 xl:grid-cols-2">
        <RenewalsCard hours={g.renewalsByHour} renewed={g.renewed24} refused={g.refused24} />
        <CredentialCard />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <RunwayCard />
        <HealthCard />
      </div>
    </Page>
  )
}

const renewalsChart = {
  renewed: { label: "renewed", color: "var(--sidebar-primary)" },
  refused: { label: "refused", color: "var(--destructive)" },
} satisfies ChartConfig

type Hour = { hour: string; renewed: number; refused: number }

function RenewalsCard({ hours, renewed, refused }: { hours: Hour[]; renewed: number; refused: number }) {
  // Every six hours, and the latest one labelled "now".
  const ticks = [0, 6, 12, 18, hours.length - 1].map((i) => hours[i].hour)
  // The hour under the pointer stands out; the rest step back while it is read.
  const [hovered, setHovered] = React.useState<number | null>(null)
  const opacity = (i: number) => (hovered === null || hovered === i ? 1 : 0.45)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          Node renewals
          <InfoTip label="About node renewals">Revoking a node shows here as its renewals being refused: nothing is pushed to it.</InfoTip>
        </CardTitle>
        <CardDescription>Last 24 hours, by hour.</CardDescription>
        <CardAction className="flex flex-col gap-1 text-xs">
          {(["renewed", "refused"] as const).map((k) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className="size-2" style={{ background: renewalsChart[k].color }} />
              {k} <b className="font-mono font-medium">{k === "renewed" ? renewed : refused}</b>
            </span>
          ))}
        </CardAction>
      </CardHeader>
      <CardContent className="mt-auto">
        <ChartContainer config={renewalsChart} className="aspect-auto h-44 w-full">
          <BarChart
            data={hours}
            barCategoryGap={2}
            margin={{ left: 16, right: 12, top: 4, bottom: 0 }}
            onMouseMove={(state) => setHovered(state.activeTooltipIndex == null ? null : Number(state.activeTooltipIndex))}
            onMouseLeave={() => setHovered(null)}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="hour"
              ticks={ticks}
              interval={0}
              tickLine={false}
              axisLine={false}
              tickMargin={6}
              tickFormatter={(v: string) => (v === ticks[ticks.length - 1] ? "now" : v)}
              className="font-mono"
            />
            <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
            {(["renewed", "refused"] as const).map((k) => (
              <Bar key={k} dataKey={k} stackId="a" fill={`var(--color-${k})`} isAnimationActive={false}>
                {hours.map((h, i) => (
                  <Cell key={h.hour} fillOpacity={opacity(i)} />
                ))}
              </Bar>
            ))}
          </BarChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}

function CredentialCard() {
  const g = useConsole()
  const c = g.credential
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          Realm credential
          <InfoTip label="About the realm credential">A failed renewal stops nothing inside this tree: its nodes keep renewing here.</InfoTip>
        </CardTitle>
        <CardDescription>Renews itself with Traveller.</CardDescription>
        <CardAction>
          <Badge variant="secondary" className="font-mono">
            {tierLabel(g.deployment.tier)}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-baseline gap-2">
          <span className={cn("font-mono text-3xl font-semibold tracking-tight", toneText[c.tone])}>
            {Math.abs(c.days)}
          </span>
          <span className="text-sm text-muted-foreground">
            {/* A cut tree's delegation is in the past: "-7 days until" reads as nonsense. */}
            {c.days < 0 ? `days since it lapsed on ${c.notAfterLabel}` : `days until ${c.notAfterLabel}`}
          </span>
        </div>
        <Meter value={c.pct} tone={c.tone} label="Realm credential remaining" />
        <FactGrid
          className="mt-1 border-t pt-4"
          facts={[
            { k: "Guardian ID", v: g.deployment.guardianId },
            { k: "Parent", v: g.deployment.parent },
            { k: "pathLen", v: `${g.pathLen} — read from the verified chain` },
            g.upstreamOffline
              ? { k: "Last renewal", v: "offline — the credential carries no renewal pair" }
              : g.upstreamFailing
                ? { k: "Last renewal", v: `${g.deployment.lastRenewalAt ? ftime(g.deployment.lastRenewalAt) : "never"} · failing since`, tone: "bad" }
                : g.deployment.lastRenewalAt
                  ? { k: "Last renewal", v: `${ftime(g.deployment.lastRenewalAt)} · ok`, tone: "ok" }
                  : { k: "Last renewal", v: "not yet due — renews in its last 14 days" },
            { k: "Renews with", v: g.upstreamOffline ? "nothing — a fresh credential is handed over" : "Traveller · renewalUrl from the credential" },
            { k: "Severed at", v: g.deployment.severedAt ? ftime(g.deployment.severedAt) : "—" },
          ]}
        />
      </CardContent>
    </Card>
  )
}

function RunwayCard() {
  const g = useConsole()
  const runway = g.active
    .slice()
    .sort((a, b) => ms(a.notAfter) - ms(b.notAfter))
    .slice(0, 7)
    .map(g.nodeView)

  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Credential runway
            <InfoTip label="About the runway">
              A node renews itself on a timer, and still can after it expires: a machine off a shelf renews on its next
              start and keeps its address.
            </InfoTip>
          </span>
        }
        meta={`soonest first · ${g.credDays}-day window`}
        action={
          <Link href="/protect/machines" className="text-xs text-primary underline-offset-4 hover:underline dark:text-sidebar-primary">
            All machines
          </Link>
        }
      />
      <ul className="flex flex-col gap-1 px-2 py-2">
        {runway.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              onClick={() => g.openNode(n.id)}
              className="flex w-full items-center gap-3 px-2 py-1 text-left outline-none hover:bg-muted focus-visible:bg-muted"
            >
              <span className="w-30 shrink-0 truncate text-sm font-medium">{n.name}</span>
              <span className="w-13 shrink-0 truncate text-xs text-muted-foreground" title={n.realmName}>
                {n.realmName}
              </span>
              <span className="relative h-2.5 min-w-10 flex-1 bg-muted">
                <span className={cn("absolute inset-y-0 left-0", toneFill[n.credTone])} style={{ width: `${n.pct}%` }} />
              </span>
              <span className={cn("w-18 shrink-0 text-right font-mono text-xs", toneText[n.credTone])}>
                {n.days < 0 ? "expired" : `${n.days}d`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** One dependency as the readiness probe last reported it: up with how long it took, down, or not reported. */
function check(c: { status: string; latencyMs?: number } | undefined): { ver: string; tone: Tone } {
  if (!c) return { ver: "—", tone: "muted" }
  if (c.status !== "up") return { ver: "down", tone: "bad" }
  return { ver: c.latencyMs === undefined ? "up" : `${c.latencyMs} ms`, tone: "ok" }
}

function HealthCard() {
  const g = useConsole()
  const signerDown = g.signerDown
  const store = g.store
  const checks = g.health?.checks ?? {}
  const services: { name: string; note: string; ver: string; tone: Tone }[] = [
    { name: "postgres", ...check(checks.database), note: "realms, nodes, renewal records and sealed keys" },
    { name: "keycloak", ...check(checks.jwks), note: "authentication — sign-in, MFA and the four operator roles" },
    {
      name: "anchord",
      ...check(checks.anchord),
      note: signerDown
        ? "the signer — failing, and being restarted"
        : "the signer — issues every credential here, hosts no anchor",
    },
    {
      name: "metrics",
      ver: store === "ok" ? "up" : store === "down" ? "503" : "—",
      note: store === "none" ? "no store configured — supported" : "powered by Prometheus — every node's OTLP history",
      tone: store === "ok" ? "ok" : store === "down" ? "bad" : "muted",
    },
  ]
  // What the probe itself answered: 200 only when every check is up.
  const answered = !g.health ? "no answer" : g.health.status === "up" ? "200" : "503"

  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            System health
            <InfoTip label="About system health">The probe reports the shape of an outage, never versions or hostnames.</InfoTip>
          </span>
        }
        meta={<span className="font-mono">GET /health/ready · {answered}</span>}
        action={
          <Link href="/deployment" className="text-xs text-primary underline-offset-4 hover:underline dark:text-sidebar-primary">
            Details
          </Link>
        }
      />
      <ul>
        {services.map((v) => (
          <li key={v.name} className="flex items-center gap-2.5 border-b px-4 py-2.5">
            <StatusDot tone={v.tone} label={v.ver} />
            <span className="w-23 shrink-0 font-mono text-xs">{v.name}</span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{v.note}</span>
            <span className="font-mono text-xs text-muted-foreground">{v.ver}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
