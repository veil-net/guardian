"use client"

import Link from "next/link"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { InfoTip } from "@/components/console/info-tip"
import { FactList, linkText, Meter, PanelHeader, StatusDot } from "@/components/console/primitives"
import { useConflux } from "@/hooks/use-conflux"
import { useConsole } from "@/hooks/use-console"
import { ftime, plural } from "@/lib/guardian/format"
import { timeLeftTone, timeLeftWord, toneBadge, type Tone } from "@/lib/guardian/tone"

/**
 * This guardian's own delegation from Traveller, as Protect and the Overview
 * show it: the days left in the page's colour with their level as a badge
 * (`timeLeftTone`: within 30 days is Medium), the meter, and its facts.
 */
export function CredentialCard({ className }: { className?: string }) {
  const g = useConsole()
  const c = g.credential
  const level = timeLeftTone(c.days)
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Realm credential
            <InfoTip label="About the realm credential">
              {g.renewal.said} If it lapses, existing nodes keep running while commissioning, sub-realm minting, and
              renewals pause until a fresh delegation is adopted.
            </InfoTip>
          </span>
        }
        meta={<span className="font-mono">pathLen {g.pathLen}</span>}
        action={
          g.can.realm ? (
            <Link href="/settings" className={cn(linkText, "text-xs font-medium")}>
              Settings
            </Link>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{Math.abs(c.days)}</span>
          <span className="text-sm text-muted-foreground">
            {/* A cut tree's delegation is in the past: "-7 days until" reads as nonsense. */}
            {c.days < 0 ? `days since it expired on ${c.notAfterLabel}` : `days until ${c.notAfterLabel}`}
          </span>
          <Badge variant="outline" className={cn(toneBadge[level], "ml-auto self-center")}>
            {timeLeftWord(c.days)}
          </Badge>
        </div>
        <Meter value={c.pct} tone={level} label="Realm credential remaining" />
        <FactList
          className="mt-1 border-t pt-3"
          keyClassName="w-24"
          wrap
          facts={[
            { k: "Guardian ID", v: g.deployment.guardianId },
            { k: "Parent", v: g.deployment.parent },
            { k: "pathLen", v: `${g.pathLen} · from the verified chain` },
            { k: "Last renewal", v: `${g.renewal.last.word} · ${g.renewal.last.detail}`, tone: g.renewal.last.tone },
            { k: "Renews with", v: g.renewal.source },
            ...(g.deployment.severedAt ? [{ k: "Severed at", v: ftime(g.deployment.severedAt) }] : []),
          ]}
        />
      </div>
    </Card>
  )
}

/** One dependency as the readiness probe last reported it: up with how long it took, down, or not reported. */
function check(c: { status: string; latencyMs?: number } | undefined): { status: string; latency?: string; tone: Tone } {
  if (!c) return { status: "Unknown", tone: "muted" }
  if (c.status !== "up") return { status: "Down", tone: "bad" }
  return { status: "Up", latency: c.latencyMs === undefined ? undefined : `${c.latencyMs} ms`, tone: "ok" }
}

export interface HealthService {
  name: string
  /** What it is for. */
  note: string
  /** The readiness probe's name for its check, or where the store is reached. */
  check: string
  status: string
  latency?: string
  tone: Tone
}

/**
 * The services behind this guardian, as `GET /health/ready` last answered,
 * each with what it is for, how it stands and how long its check took; and
 * what the probe itself answered (200 only when every check is up).
 */
export function useHealthServices() {
  const g = useConsole()
  const store = g.store
  const checks = g.health?.checks ?? {}
  const services: HealthService[] = [
    { name: "postgres", ...check(checks.database), check: "database", note: "Realms, nodes, renewal records" },
    { name: "keycloak", ...check(checks.jwks), check: "jwks", note: "Sign-in, MFA and roles" },
    { name: "anchord", ...check(checks.anchord), check: "anchord", note: g.signerDown ? "Signer · failing, restarting" : "Signer for every credential" },
    {
      name: "metrics",
      check: "prometheus:9090",
      note: store === "none" ? "No store configured (supported)" : "Prometheus, OTLP history",
      ...(store === "ok"
        ? { status: "Up", tone: "ok" as const }
        : store === "down"
          ? { status: "Down", latency: "503", tone: "bad" as const }
          : { status: "None", tone: "muted" as const }),
    },
  ]
  const answered = !g.health ? "No response" : g.health.status === "up" ? "200" : "503"
  return { services, answered }
}

/** The services as rows: each its mark, its name, what it is for, and how it answered. */
function ServiceRows({ services }: { services: HealthService[] }) {
  return (
    <ul>
      {services.map((v) => (
        <li key={v.name} className="flex items-center gap-2.5 border-b px-4 py-2.5 last:border-b-0">
          <StatusDot tone={v.tone} label={v.status} className="size-2" />
          <span className="w-20 shrink-0 font-mono text-xs">{v.name}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{v.note}</span>
          <span className="font-mono text-xs text-muted-foreground">{v.latency ?? v.status}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The Overview's platform panel: the services `GET /health/ready` reports, and
 * under them the conflux this guardian serves and how many nodes export
 * telemetry. Its link leads to the stack.
 */
export function PlatformCard({ className }: { className?: string }) {
  const g = useConsole()
  const { services, answered } = useHealthServices()
  const conflux = useConflux().data
  const exporting = g.active.filter((n) => n.exports).length
  const served: Tone = !conflux ? "muted" : conflux.status.lastError ? "bad" : conflux.tag ? "ok" : "muted"
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Platform services"
        meta={<span className="font-mono">GET /health/ready · {answered}</span>}
        action={
          g.can.realm ? (
            <Link href="/deployment" className={cn(linkText, "text-xs font-medium")}>
              Stack
            </Link>
          ) : undefined
        }
      />
      <ServiceRows services={services} />
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 border-t px-4 py-3 text-xs">
        <li className="flex items-center gap-1.5">
          <StatusDot tone={served} className="size-2" />
          {conflux ? (
            conflux.status.lastError ? (
              <>conflux update failed</>
            ) : (
              <>
                conflux <span className="font-mono">{conflux.tag ?? "—"}</span> · {plural(conflux.binaries.length, "build")} served
              </>
            )
          ) : (
            "conflux unknown"
          )}
        </li>
        <li className="flex items-center gap-1.5">
          <StatusDot tone={g.store === "ok" ? "ok" : g.store === "down" ? "bad" : "muted"} className="size-2" />
          {g.store === "none" ? "No telemetry store configured" : `${exporting} of ${plural(g.active.length, "node")} exporting telemetry`}
        </li>
      </ul>
    </Card>
  )
}
