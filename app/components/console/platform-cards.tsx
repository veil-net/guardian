"use client"

import Link from "next/link"
import { LockIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { InfoTip } from "@/components/console/info-tip"
import { Blocked, FactList, linkText, Meter, PanelHeader, StatusDot } from "@/components/console/primitives"
import { useConflux } from "@/hooks/use-conflux"
import { useConsole } from "@/hooks/use-console"
import { useRenewGuardian } from "@/hooks/use-guardian"
import { barPct, ftime, plural } from "@/lib/guardian/format"
import { timeLeftTone, timeLeftWord, toneBadge, type Tone } from "@/lib/guardian/tone"

/**
 * This guardian's own delegation, quota and capability summary from Traveller.
 * Includes a Refresh credentials action so admins can adopt updated
 * subscriptions immediately without waiting for the background renewal timer.
 */
export function CredentialCard({ className, showDetails = true }: { className?: string; showDetails?: boolean }) {
  const g = useConsole()
  const renew = useRenewGuardian()
  const c = g.credential
  const level = timeLeftTone(c.days)
  const q = g.deployment.quotas
  const activeNodes = q?.activeNodes ?? g.active.length
  const activeSubRealms = q?.activeSubRealms ?? g.realms.filter((r) => r.depth > 0).length
  const maxNodes = q ? q.maxNodes : null
  const nodesUnlimited = q ? (q.nodesUnlimited ?? q.maxNodes === 0) : false
  const maxRealms = q ? q.maxRealms : null
  const realmsUnlimited = q ? (q.realmsUnlimited ?? q.maxRealms === 0) : false

  async function refresh() {
    try {
      await renew.mutateAsync()
      g.flash("Credentials refreshed from Traveller. Capabilities and quotas are up to date.")
    } catch (err) {
      g.flash(err instanceof Error ? err.message : "Could not acquire new credentials.")
    }
  }

  const refreshButton = g.can.realm ? (
    g.upstreamOffline ? (
      <Blocked reason="Offline deployment — replace secrets/guardian_credential and restart the API to adopt updated credentials.">
        <Button variant="outline" size="sm" disabled>
          <RefreshCwIcon data-icon="inline-start" />
          {showDetails ? "Refresh credentials" : "Refresh"}
        </Button>
      </Blocked>
    ) : (
      <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={renew.isPending}>
        {renew.isPending ? <Spinner data-icon="inline-start" aria-hidden /> : <RefreshCwIcon data-icon="inline-start" />}
        {renew.isPending ? "Acquiring…" : showDetails ? "Refresh credentials" : "Refresh"}
      </Button>
    )
  ) : undefined

  const capRows: { key: string; label: string; href: string; enabled: boolean; always?: boolean }[] = [
    { key: "discovery", label: "Discovery", href: "/discover", enabled: g.caps.discovery },
    { key: "defense", label: "Defence", href: "/defence", enabled: g.caps.defense },
    { key: "network", label: "Network", href: "/network", enabled: g.caps.network },
    { key: "data", label: "Data", href: "/data", enabled: g.caps.data },
    { key: "manage", label: "Manage", href: "/manage", enabled: true, always: true },
    { key: "audit", label: "Audit", href: "/audit", enabled: true, always: true },
  ]

  return (
    <Card className={cn("@container min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            {showDetails ? "Guardian credential & quota" : "Credential & quota"}
            <InfoTip label="About the guardian credential">
              {g.renewal.said} Refresh after updating your subscription to pull updated capabilities and subtree quotas.
            </InfoTip>
          </span>
        }
        meta={showDetails ? <span className="font-mono">pathLen {g.pathLen}</span> : undefined}
        action={refreshButton}
      />
      <div className="flex flex-col gap-4 p-4">
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-3xl font-semibold tracking-tight tabular-nums">{Math.abs(c.days)}</span>
            <span className="text-sm text-muted-foreground">
              {c.days < 0 ? `days since it expired on ${c.notAfterLabel}` : `days until ${c.notAfterLabel}`}
            </span>
            <Badge variant="outline" className={cn(toneBadge[level], "ml-auto self-center")}>
              {timeLeftWord(c.days)}
            </Badge>
          </div>
          <Meter value={c.pct} tone={level} label="Realm credential remaining" />
        </div>

        <div className={cn("grid grid-cols-1 gap-2.5 border-t pt-3", showDetails && "@md:grid-cols-2 @md:gap-3")}>
          <QuotaMeter label="Nodes quota" used={activeNodes} limit={maxNodes} unlimited={nodesUnlimited} unit="active" />
          <QuotaMeter
            label="Sub-realms quota"
            used={activeSubRealms}
            limit={g.pathLen === 0 ? -1 : maxRealms}
            unlimited={g.pathLen !== 0 && realmsUnlimited}
            unit="active"
          />
        </div>

        <div className="flex flex-col gap-2 border-t pt-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Sections enabled</span>
            {g.can.realm && (
              <Link href="/settings" className={cn(linkText, "text-xs font-medium")}>
                Settings
              </Link>
            )}
          </div>
          {showDetails ? (
            <div className="grid grid-cols-1 gap-1.5 @sm:grid-cols-2 @lg:grid-cols-3">
              {capRows.map((cap) => (
                <Link
                  key={cap.key}
                  href={cap.href}
                  className={cn(
                    "flex items-center justify-between gap-2 border px-2.5 py-2 text-xs transition-colors hover:bg-muted/60",
                    !cap.enabled && "bg-muted/30 text-muted-foreground"
                  )}
                >
                  <span className="truncate font-medium">{cap.label}</span>
                  {cap.always ? (
                    <Badge variant="outline" className={toneBadge.ok}>
                      Always
                    </Badge>
                  ) : cap.enabled ? (
                    <Badge variant="outline" className={toneBadge.ok}>
                      Active
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="gap-1 border-border bg-muted/50 text-muted-foreground">
                      <LockIcon aria-hidden className="size-2.5" />
                      Off
                    </Badge>
                  )}
                </Link>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {capRows.map((cap) => (
                <Link
                  key={cap.key}
                  href={cap.href}
                  className={cn(
                    "flex items-center justify-between gap-1.5 border px-2 py-1.5 text-xs transition-colors hover:bg-muted/60",
                    !cap.enabled && "bg-muted/30 text-muted-foreground"
                  )}
                >
                  <span className="truncate font-medium">{cap.label}</span>
                  {cap.enabled ? (
                    <StatusDot tone="ok" label={cap.always ? "Always enabled" : "Active"} className="size-2 shrink-0" />
                  ) : (
                    <LockIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  )}
                </Link>
              ))}
            </div>
          )}
        </div>

        {showDetails && (
          <FactList
            className="border-t pt-3"
            keyClassName="w-24"
            wrap
            facts={[
              { k: "Guardian ID", v: g.deployment.guardianId },
              { k: "Parent", v: g.deployment.parent },
              { k: "Last renewal", v: `${g.renewal.last.word} · ${g.renewal.last.detail}`, tone: g.renewal.last.tone },
              { k: "Renews with", v: g.renewal.source },
              ...(g.deployment.severedAt ? [{ k: "Severed at", v: ftime(g.deployment.severedAt) }] : []),
            ]}
          />
        )}
      </div>
    </Card>
  )
}

function QuotaMeter({
  label,
  used,
  limit,
  unlimited,
  unit,
}: {
  label: string
  used: number
  limit: number | null
  unlimited: boolean
  unit: string
}) {
  if (limit === null) {
    return (
      <div className="flex flex-col gap-1.5 border bg-muted/20 p-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{label}</span>
          <Badge variant="outline" className={toneBadge.muted}>
            Unknown
          </Badge>
        </div>
        <span className="font-mono text-sm font-medium tabular-nums">{used} {unit}</span>
        <span className="text-xs text-muted-foreground">Quota unavailable while verifying credential</span>
      </div>
    )
  }
  if (limit < 0) {
    return (
      <div className="flex flex-col gap-1.5 border bg-muted/20 p-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{label}</span>
          <Badge variant="outline" className={toneBadge.muted}>
            Disabled
          </Badge>
        </div>
        <span className="font-mono text-sm font-medium tabular-nums">pathLen 0</span>
        <span className="text-xs text-muted-foreground">No sub-realms allowed</span>
      </div>
    )
  }
  const pctUsed = unlimited ? 0 : limit === 0 ? 100 : barPct(used, limit)
  const tone: Tone = unlimited ? "ok" : used >= limit ? "bad" : pctUsed >= 80 ? "warn" : "ok"
  return (
    <div className="flex flex-col gap-1.5 border bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 font-mono font-medium whitespace-nowrap tabular-nums">
          {unlimited ? `${used} ${unit}` : `${used} / ${limit}`}
        </span>
      </div>
      {unlimited ? (
        <span className="text-xs text-muted-foreground">Unlimited capacity</span>
      ) : (
        <>
          <Meter value={pctUsed} tone={tone} label={`${label}: ${used} of ${limit}`} />
          <span className="text-xs text-muted-foreground tabular-nums">
            {limit - used > 0 ? `${limit - used} remaining` : "Limit reached"}
          </span>
        </>
      )}
    </div>
  )
}

function check(c: { status: string; latencyMs?: number } | undefined): { status: string; latency?: string; tone: Tone } {
  if (!c) return { status: "Unknown", tone: "muted" }
  if (c.status !== "up") return { status: "Down", tone: "bad" }
  return { status: "Up", latency: c.latencyMs === undefined ? undefined : `${c.latencyMs} ms`, tone: "ok" }
}

export interface HealthService {
  name: string
  note: string
  check: string
  status: string
  latency?: string
  tone: Tone
}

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

export function PlatformCard({ className }: { className?: string }) {
  const g = useConsole()
  const { services, answered } = useHealthServices()
  const conflux = useConflux().data
  const exporting = g.active.filter((n) => n.exports).length
  const served: Tone = !conflux ? "muted" : conflux.status.lastError ? "bad" : conflux.tag ? "ok" : "muted"
  return (
    <Card className={cn("@container min-w-0 gap-0 py-0", className)}>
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
