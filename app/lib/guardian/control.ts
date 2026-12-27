/** Shared validation and formatting helpers for quarantine and incident-response orders. */
import { plural } from "@/lib/guardian/format"

export const ANCHOR_ID = /^anchor[a-z2-7]{51}[aq]$/
export const SAFE_BINDING_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const GRANT_ID_PRINTABLE = /^[\x21-\x7e]*$/
/** `anchor`'s `proto.MaxWireTime` (`1<<62 - 1` ns) in ms: `2116-02-20T23:53:38.427Z`. */
export const MAX_WIRE_TIME_MS = 4_611_686_018_427

export function parseIpv4(addr: string): number[] | null {
  if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(addr)) return null
  const parts = addr.split(".").map(Number)
  return parts.every((o) => o >= 0 && o <= 255) ? parts : null
}

export function parseIpv6Groups(addr: string): number[] | null {
  if (!addr || addr.includes("%") || addr.includes(":::")) return null
  const halves = addr.split("::")
  if (halves.length > 2) return null
  const parseSide = (side: string, allowV4: boolean): number[] | null => {
    if (!side) return []
    const tokens = side.split(":")
    const out: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (tok.includes(".")) {
        if (!allowV4 || i !== tokens.length - 1) return null
        const v4 = parseIpv4(tok)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null
        out.push(parseInt(tok, 16))
      }
    }
    return out
  }
  const left = parseSide(halves[0], halves.length === 1)
  if (!left) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const right = parseSide(halves[1], true)
  if (!right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

/** Matches API `ValidCidr` and `anchor`'s `MarshalQuarantine` (no zone IDs or IPv4-mapped IPv6). */
export function isValidCidr(value: string): boolean {
  const parts = value.split("/")
  if (parts.length !== 2) return false
  const [addr, mask] = parts
  if (!/^(0|[1-9][0-9]*)$/.test(mask)) return false
  const bits = Number(mask)
  if (parseIpv4(addr)) return bits >= 0 && bits <= 32
  const groups = parseIpv6Groups(addr)
  if (!groups) return false
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  return !isV4Mapped && bits >= 0 && bits <= 128
}

export function formatQuarantineAllows(q: {
  allowPeers: readonly string[]
  allowPrefixes: readonly string[]
  allowTaintCount: number
}): string {
  if (!q.allowPeers.length && !q.allowPrefixes.length && !q.allowTaintCount) return ""
  return `${plural(q.allowPeers.length, "peer")}, ${plural(q.allowPrefixes.length, "prefix", "prefixes")}, ${plural(q.allowTaintCount, "compartment")}`
}
