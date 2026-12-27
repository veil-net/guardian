"use client"

import { Badge } from "@/components/ui/badge"
import { ChoiceList } from "@/components/console/choice-list"
import type { FieldProblem } from "@/components/console/form-field"
import { softBadge, StatusDot } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { daysLeft } from "@/lib/guardian/format"
import { timeLeftTone, toneBadge } from "@/lib/guardian/tone"
import type { OverlayRealm } from "@/lib/guardian/types"

export const COMMISSION_NAME = /^[A-Za-z0-9 _-]{1,64}$/

/** Validates optional failure-domain zone and display-only S3 endpoint hint fields for storage nodes. */
export function storageFieldsProblem(
  zoneRaw: string,
  s3Raw: string,
  ids: { zone: string; s3: string }
): FieldProblem | null {
  const zone = zoneRaw.trim()
  if (zone && (/[\x00-\x1f\x7f]/.test(zone) || new TextEncoder().encode(zone).length > 64)) {
    return { field: ids.zone, message: "Use up to 64 bytes with no control characters." }
  }
  const s3 = s3Raw.trim()
  if (s3) {
    if (
      s3.length > 128 ||
      /[\x00-\x1f\x7f\s/@?#]/.test(s3) ||
      (!/^overlay:([1-9]\d{0,4})$/i.test(s3) &&
        !/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):([1-9]\d{0,4})$/.test(s3))
    ) {
      return { field: ids.s3, message: "Use overlay:<port> or <ip>:<port> without URLs, credentials, or paths." }
    }
    const port = Number(s3.slice(s3.lastIndexOf(":") + 1))
    if (port < 1 || port > 65535) {
      return { field: ids.s3, message: "Port must be between 1 and 65535." }
    }
  }
  return null
}

/** Shared realm selection step for node commissioning dialogs. */
export function CommissionRealmStep({
  name,
  realms,
  value,
  onChange,
  label,
  info,
  note,
  showCidr = true,
  showRoleBadge = true,
  showDaysPrefix = false,
}: {
  name: string
  realms: OverlayRealm[]
  value: string
  onChange: (id: string) => void
  label: (r: OverlayRealm) => string
  info: { label: string; text: string }
  note?: string
  showCidr?: boolean
  showRoleBadge?: boolean
  showDaysPrefix?: boolean
}) {
  const g = useConsole()
  return (
    <ChoiceList
      name={name}
      legend="Realm"
      info={info}
      value={value}
      onChange={onChange}
      choices={realms.map((r) => {
        const count = g.nodeCount(r.id)
        const days = r.depth === 0 ? (g.credential.notAfter ? g.credential.days : null) : daysLeft(r.notAfter)
        return {
          value: r.id,
          title: label(r),
          detail: (
            <span className="font-mono">
              {showCidr ? `${r.cidr} · ` : ""}
              {count} {count === 1 ? "node" : "nodes"}
            </span>
          ),
          aside: showRoleBadge ? (
            <span className="flex flex-col items-end gap-1">
              <Badge
                variant={r.depth === 0 ? "secondary" : "outline"}
                className={r.depth === 0 ? softBadge : toneBadge.muted}
              >
                {r.depth === 0 ? "Genesis" : "Member"}
              </Badge>
              {days !== null && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <StatusDot tone={timeLeftTone(days)} className="size-2" />
                  {showDaysPrefix ? (r.depth === 0 ? "Credential " : "Delegation ") : ""}
                  {days < 0 ? (showDaysPrefix ? "expired" : "Expired") : `${days} d`}
                </span>
              )}
            </span>
          ) : (
            days !== null && (
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <StatusDot tone={timeLeftTone(days)} className="size-2" />
                {showDaysPrefix ? "Delegation " : ""}
                {days < 0 ? (showDaysPrefix ? "expired" : "Expired") : `${days} d`}
              </span>
            )
          ),
        }
      })}
      note={note}
    />
  )
}
