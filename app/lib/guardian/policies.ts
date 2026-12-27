/** Shared pure helpers for PR 3 Policies and Temporary access (UI + fixture backend). */
import { parseIpv4, parseIpv6Groups } from "@/lib/guardian/control"
import type { ApiPolicyKind, ApiRuleSpec, ApiShadowedRule } from "@/lib/guardian/api-types"

export const ACTIVE_DEFENSE_KINDS = new Set<ApiPolicyKind>([
  "tarpit",
  "mirage",
  "freeze-egress",
  "redirect",
])

export const MAX_ACTIVE_DEFENSE_TTL_MS = 7 * 86_400_000
export const EXPIRING_SOON_MS = 30 * 60_000

/** Status, human label, and remaining percentage for a defence binding TTL. */
export function computeBindingTtl(
  notAfter: string | null,
  createdAt: string | undefined,
  nowMs: number,
): { status: "active" | "expiring"; ttlLabel: string; ttlPct: number } {
  if (!notAfter) {
    return { status: "active", ttlLabel: "Persistent", ttlPct: 100 }
  }
  const endMs = Date.parse(notAfter)
  if (!Number.isFinite(endMs)) {
    return { status: "active", ttlLabel: "Persistent", ttlPct: 100 }
  }
  const rem = endMs - nowMs
  if (rem <= 0) {
    return { status: "expiring", ttlLabel: "Expired", ttlPct: 0 }
  }
  const startMs = createdAt ? Date.parse(createdAt) : Number.NaN
  const total = Number.isFinite(startMs) ? Math.max(1, endMs - startMs) : Math.max(1, rem)
  const ttlPct = Math.max(0, Math.min(100, Math.round((rem / total) * 100)))
  const mins = Math.ceil(rem / 60_000)
  const ttlLabel =
    mins < 60
      ? `Ends in ${mins}m`
      : mins < 1440
        ? `Ends in ${Math.floor(mins / 60)}h ${mins % 60}m`
        : `Ends in ${Math.floor(mins / 1440)}d`
  return {
    status: rem <= EXPIRING_SOON_MS ? "expiring" : "active",
    ttlLabel,
    ttlPct,
  }
}

export const TTL_PRESETS = [
  { label: "15m", minutes: 15 },
  { label: "30m", minutes: 30 },
  { label: "1h", minutes: 60 },
  { label: "6h", minutes: 360 },
] as const

export const PROTO_LABEL: Readonly<Record<number, string>> = {
  0: "Any",
  1: "ICMP",
  6: "TCP",
  17: "UDP",
  58: "ICMPv6",
}

/** Canonical evaluation order matching `anchor/internal/netstack/policy.go` `SortCompiledRules`. */
export function sortRules<T extends { priority: number; action: "allow" | "deny"; id: string }>(
  rules: readonly T[]
): T[] {
  return [...rules].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority
    if (a.action !== b.action) return a.action === "deny" ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

const CANONICAL_MASK = /^(0|[1-9][0-9]*)$/

function parseIpv4Cidr(cidr: string): { net: number; bits: number } | null {
  const parts = cidr.split("/")
  if (parts.length !== 2) return null
  const [ip, bitsStr] = parts
  if (!ip || !CANONICAL_MASK.test(bitsStr)) return null
  const octets = parseIpv4(ip)
  if (!octets) return null
  const bits = Number(bitsStr)
  if (bits < 0 || bits > 32) return null
  const raw = ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3]
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return { net: (raw & mask) >>> 0, bits }
}

function parseIpv6Cidr(cidr: string): { groups: number[]; bits: number } | null {
  const parts = cidr.split("/")
  if (parts.length !== 2) return null
  const [ip, bitsStr] = parts
  if (!ip || !CANONICAL_MASK.test(bitsStr)) return null
  const groups = parseIpv6Groups(ip)
  if (!groups) return null
  const bits = Number(bitsStr)
  if (bits < 0 || bits > 128) return null
  return { groups, bits }
}

/** IPv4 and IPv6 membership check. */
export function ipInCidr(ip: string, cidr: string): boolean {
  const a4 = parseIpv4(ip)
  if (a4) {
    const c = parseIpv4Cidr(cidr)
    if (!c) return false
    const num = ((a4[0] << 24) >>> 0) + (a4[1] << 16) + (a4[2] << 8) + a4[3]
    if (c.bits === 0) return true
    const mask = (0xffffffff << (32 - c.bits)) >>> 0
    return (num & mask) >>> 0 === c.net
  }
  const a6 = parseIpv6Groups(ip)
  if (a6) {
    const c = parseIpv6Cidr(cidr)
    if (!c) return false
    let remaining = c.bits
    for (let i = 0; i < 8 && remaining > 0; i++) {
      const take = Math.min(16, remaining)
      const mask = (0xffff << (16 - take)) & 0xffff
      if ((a6[i] & mask) !== (c.groups[i] & mask)) return false
      remaining -= take
    }
    return true
  }
  return false
}

/** True when CIDR `outer` completely contains CIDR `inner` (IPv4 or IPv6). */
export function cidrContains(outer: string, inner: string): boolean {
  const o4 = parseIpv4Cidr(outer)
  const i4 = parseIpv4Cidr(inner)
  if (o4 && i4) {
    if (o4.bits > i4.bits) return false
    if (o4.bits === 0) return true
    const mask = (0xffffffff << (32 - o4.bits)) >>> 0
    return (i4.net & mask) >>> 0 === o4.net
  }
  const o6 = parseIpv6Cidr(outer)
  const i6 = parseIpv6Cidr(inner)
  if (o6 && i6) {
    if (o6.bits > i6.bits) return false
    let remaining = o6.bits
    for (let i = 0; i < 8 && remaining > 0; i++) {
      const take = Math.min(16, remaining)
      const mask = (0xffff << (16 - take)) & 0xffff
      if ((i6.groups[i] & mask) !== (o6.groups[i] & mask)) return false
      remaining -= take
    }
    return true
  }
  return false
}

export interface ShadowInfo {
  byId: Map<string, { shadowedByRuleId: string; displayIndex: number }>
  list: ApiShadowedRule[]
}

/**
 * Detects enabled rules completely covered by an earlier enabled rule in
 * canonical evaluation order (`priority DESC`, `deny` before `allow`, `id ASC`).
 * When `includeTaints` is false, skips taint-to-taint comparisons so viewers
 * cannot infer equality between redacted compartments.
 */
export function detectShadowed(
  rules: readonly ApiRuleSpec[],
  options?: { includeTaints?: boolean }
): ShadowInfo {
  const includeTaints = options?.includeTaints ?? true
  const ordered = sortRules(rules)
  const byId = new Map<string, { shadowedByRuleId: string; displayIndex: number }>()
  const list: ApiShadowedRule[] = []
  const enabled = ordered
    .map((rule, displayIndex) => ({ rule, displayIndex }))
    .filter((entry) => entry.rule.enabled !== false)

  for (let j = 1; j < enabled.length; j++) {
    const lo = enabled[j].rule
    for (let i = 0; i < j; i++) {
      const hi = enabled[i].rule
      if (
        (!includeTaints || hi.taintRedacted || lo.taintRedacted) &&
        hi.peerKind === "taint" &&
        lo.peerKind === "taint"
      ) {
        continue
      }
      const samePeer =
        hi.peerKind === "any" ||
        (hi.peerKind === lo.peerKind &&
          ((hi.peerKind === "id" && hi.peerId === lo.peerId) ||
            (hi.peerKind === "realm" && hi.realmId === lo.realmId) ||
            (hi.peerKind === "taint" &&
              !hi.taintRedacted &&
              !lo.taintRedacted &&
              hi.taint === lo.taint)))
      const sameDst =
        hi.dstKind === "any" ||
        (hi.dstKind === lo.dstKind &&
          (hi.dstKind !== "prefix" ||
            (!!hi.dstPrefix && !!lo.dstPrefix && cidrContains(hi.dstPrefix, lo.dstPrefix))))
      const sameProto = hi.proto === 0 || hi.proto === lo.proto
      const samePorts =
        (hi.portMin === 0 && hi.portMax === 0) ||
        (lo.portMin >= hi.portMin && lo.portMax <= hi.portMax)
      if (samePeer && sameDst && sameProto && samePorts) {
        byId.set(lo.id, { shadowedByRuleId: hi.id, displayIndex: enabled[i].displayIndex })
        list.push({
          ruleId: lo.id,
          shadowedByRuleId: hi.id,
          reason: `Matched first by higher/tie-break priority rule ${hi.id}`,
        })
        break
      }
    }
  }
  return { byId, list }
}
