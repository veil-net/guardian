/**
 * Shared client-side helpers for bucket erasure profiles, shard residency
 * evaluation (matching `anchor/internal/erasure/erasure.go:ProfileForNodes` and
 * `anchor/cmd/anchord/internal/datanode/placement.go:satisfiesResidency`), and
 * IdP-compiled rule identifier parsing.
 */
import type { ApiDataClusterNode } from "@/lib/guardian/data"
import { short } from "@/lib/guardian/format"

/** Objects up to this size are stored inline in the manifest (64 KiB). */
export const INLINE_THRESHOLD_BYTES = 64 * 1024

export interface RsProfile {
  data: number
  parity: number
  total: number
  label: string
  tolerance: number
}

/**
 * Returns the Reed-Solomon profile for `n` eligible storage nodes.
 * Counts `>= 2` match `anchor/internal/erasure/erasure.go:ProfileForNodes`;
 * `1` returns the `RS(1, 0)` display profile; `<= 0` returns `null`.
 */
export function rsProfileForEligibleCount(n: number): RsProfile | null {
  if (!Number.isFinite(n) || n <= 0) return null
  if (n === 1) return { data: 1, parity: 0, total: 1, label: "RS(1, 0)", tolerance: 0 }
  if (n === 2) return { data: 1, parity: 1, total: 2, label: "RS(1, 1)", tolerance: 1 }
  if (n === 3) return { data: 2, parity: 1, total: 3, label: "RS(2, 1)", tolerance: 1 }
  if (n <= 5) return { data: 2, parity: 2, total: 4, label: "RS(2, 2)", tolerance: 2 }
  return { data: 4, parity: 2, total: 6, label: "RS(4, 2)", tolerance: 2 }
}

export interface BucketResidencyEvaluation {
  eligibleNodes: ApiDataClusterNode[]
  onlineEligibleCount: number
  zones: string[]
  rsProfile: RsProfile | null
  warningTone: "ok" | "warn" | "bad"
  warningText: string | null
  redacted: boolean
}

export function resolveRealmName(
  realms: readonly { id: string; name?: string; anchorRealmId?: string | null }[],
  value: string
): string {
  const hit = realms.find((r) => (r.anchorRealmId && r.anchorRealmId === value) || r.id === value)
  return hit?.name || short(value)
}

export function formatResidencySummary(
  realms: readonly { id: string; name?: string; anchorRealmId?: string | null }[],
  residencyRealms: readonly string[],
  residencyTaints: readonly string[],
  options?: { taintsRedacted?: boolean; emptyLabel?: string }
): string {
  if (options?.taintsRedacted) return "Redacted (read-only)"
  const parts = [
    ...residencyRealms.map((val) => `realm: ${resolveRealmName(realms, val)}`),
    ...residencyTaints.map((t) => `taint: ${t}`),
  ]
  return parts.join(", ") || (options?.emptyLabel ?? "Any storage node")
}

export function evaluateBucketResidency(
  nodes: readonly ApiDataClusterNode[],
  realms: readonly { id: string; name?: string; anchorRealmId?: string | null; parent?: string | null }[],
  spec: {
    residencyRealms?: readonly string[]
    residencyTaints?: readonly string[]
    taintsRedacted?: boolean
  }
): BucketResidencyEvaluation {
  const realmById = new Map<string, { anchorRealmId: string | null; parent: string | null }>()
  for (const r of realms) {
    realmById.set(r.id, { anchorRealmId: r.anchorRealmId ?? null, parent: r.parent ?? null })
  }

  const wantRealms = new Set(
    (spec.residencyRealms ?? []).map((r) => r.trim()).filter(Boolean)
  )
  const wantTaints = new Set(
    (spec.residencyTaints ?? []).map((t) => t.trim()).filter(Boolean)
  )

  const realmMatchesNode = (realmId: string): boolean => {
    const visited = new Set<string>()
    let curId: string | null = realmId
    while (curId && !visited.has(curId)) {
      visited.add(curId)
      if (wantRealms.has(curId)) return true
      const entry = realmById.get(curId)
      if (!entry) break
      if (entry.anchorRealmId !== null && wantRealms.has(entry.anchorRealmId)) {
        return true
      }
      curId = entry.parent
    }
    return false
  }

  const realmMatched = nodes.filter((n) => {
    if (!n.dataNode || n.status !== "active") return false
    if (wantRealms.size === 0) return true
    return realmMatchesNode(n.realmId)
  })

  let redacted = Boolean(spec.taintsRedacted)
  let eligibleNodes: ApiDataClusterNode[]
  let redactedReason: "spec" | "nodes" | null = redacted ? "spec" : null

  if (redacted || wantTaints.size === 0) {
    eligibleNodes = realmMatched
  } else {
    let sawRedactedNode = false
    eligibleNodes = realmMatched.filter((n) => {
      if (n.compartmentsRedacted) {
        sawRedactedNode = true
        return false
      }
      return n.compartments.some((c) => wantTaints.has(c))
    })
    if (sawRedactedNode) {
      redacted = true
      redactedReason = "nodes"
    }
  }

  const onlineEligibleCount = eligibleNodes.filter((n) => n.online === true).length
  const zoneSet = new Set<string>()
  for (const n of eligibleNodes) {
    const z = n.dataZone?.trim()
    if (z) zoneSet.add(z)
  }
  const zones = [...zoneSet].sort((a, b) => a.localeCompare(b))
  const rsProfile = rsProfileForEligibleCount(eligibleNodes.length)

  let warningTone: "ok" | "warn" | "bad" = "ok"
  let warningText: string | null = null

  if (redacted) {
    warningTone = "warn"
    warningText =
      redactedReason === "spec"
        ? "Taint residency policy is redacted for your role; eligible nodes reflect realm filters only."
        : "Node compartments are redacted for your role; taint residency eligibility cannot be fully evaluated."
  } else if (eligibleNodes.length === 0) {
    warningTone = "bad"
    warningText = "No active storage nodes match this residency policy."
  } else if (eligibleNodes.length === 1) {
    warningTone = "bad"
    warningText = "Single eligible node (RS(1, 0)): zero node failure tolerance."
  } else if (zones.length === 1 && eligibleNodes.length >= 2) {
    warningTone = "warn"
    warningText = "All eligible nodes sit in a single zone."
  } else if (rsProfile !== null && onlineEligibleCount < rsProfile.data) {
    warningTone = "warn"
    warningText = "Fewer eligible nodes are currently online than required data shards."
  }

  return {
    eligibleNodes,
    onlineEligibleCount,
    zones,
    rsProfile,
    warningTone,
    warningText,
    redacted,
  }
}

const IDP_RULE_ID_RE = /^idp-([0-9a-f]{8})-/

export function isIdpRuleId(id: string | null | undefined): boolean {
  return typeof id === "string" && IDP_RULE_ID_RE.test(id)
}

export function idpMappingPrefixFromRuleId(id: string | null | undefined): string | null {
  if (typeof id !== "string") return null
  const match = IDP_RULE_ID_RE.exec(id)
  return match ? match[1] : null
}
