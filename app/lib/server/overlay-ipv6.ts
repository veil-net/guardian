/**
 * Deterministic VeilNet overlay IPv6 derivation matching Anchor:
 * - `anchor/internal/id/id.go` (lowercase unpadded RFC 4648 base32)
 * - `anchor/internal/realm/realm.go:deriveULA`
 * - `anchor/internal/overlay/addr.go:IPv6`
 */
import { createHash } from "node:crypto"

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567"
const HASH_ULA = "veilnet/anchor/ula/v1"
const HASH_ADDR6 = "veilnet/anchor/addr6/v1"

const PAYLOAD_LEN = 52
const ID_BYTES = 32

function encodeBase32NoPad(bytes: Buffer): string {
  let bits = 0
  let value = 0
  let out = ""
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    out += BASE32[(value << (5 - bits)) & 31]
  }
  return out
}

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 128) return false
  }
  return true
}

function decodeBase32(text: string): Buffer | null {
  if (text.length !== PAYLOAD_LEN || !isAscii(text)) return null
  const lower = text.toLowerCase()
  let bits = 0
  let value = 0
  const out = Buffer.alloc(ID_BYTES)
  let pos = 0
  for (let i = 0; i < lower.length; i++) {
    const idx = BASE32.indexOf(lower[i])
    if (idx === -1) return null
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      if (pos >= ID_BYTES) return null
      out[pos++] = (value >>> (bits - 8)) & 0xff
      bits -= 8
      value &= (1 << bits) - 1
    }
  }
  if (pos !== ID_BYTES) return null
  // Canonical check: reject non-zero trailing padding bits on the last char.
  if (encodeBase32NoPad(out) !== lower) return null
  return out
}

function parseAnchorId(anchorId: string): Buffer | null {
  if (anchorId.length !== 6 + PAYLOAD_LEN || !isAscii(anchorId)) return null
  if (anchorId.slice(0, 6).toLowerCase() !== "anchor") return null
  return decodeBase32(anchorId.slice(6))
}

function parseRealmId(realmId: string): Buffer | null {
  if (realmId.length !== 5 + PAYLOAD_LEN || !isAscii(realmId)) return null
  if (realmId.slice(0, 5).toLowerCase() !== "realm") return null
  return decodeBase32(realmId.slice(5))
}

/** RFC 5952 canonical lowercase compressed IPv6 formatter. */
export function formatIpv6(bytes: Uint8Array): string {
  const groups: number[] = []
  for (let i = 0; i < 16; i += 2) {
    groups.push((bytes[i] << 8) | bytes[i + 1])
  }
  let bestStart = -1
  let bestLen = 0
  let curStart = -1
  let curLen = 0
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i
      curLen++
      if (curLen > bestLen) {
        bestStart = curStart
        bestLen = curLen
      }
    } else {
      curStart = -1
      curLen = 0
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(":")
  }
  const head = groups.slice(0, bestStart).map((g) => g.toString(16)).join(":")
  const tail = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(":")
  return `${head}::${tail}`
}

function deriveFromBytes(rootBytes: Uint8Array, anchorBytes: Uint8Array): string {
  const ula = createHash("sha3-256").update(HASH_ULA).update(rootBytes).digest()
  const iface = createHash("sha3-256").update(HASH_ADDR6).update(anchorBytes).digest()
  const addr = Buffer.alloc(16)
  addr[0] = 0xfd
  ula.copy(addr, 1, 0, 5)
  iface.copy(addr, 6, 0, 10)
  return formatIpv6(addr)
}

/** Exact Anchor derivation for valid `realm...` + `anchor...` IDs. */
export function overlayIpv6FromRealmAndAnchor(rootRealmId: string, anchorId: string): string | null {
  const rootBytes = parseRealmId(rootRealmId)
  const anchorBytes = parseAnchorId(anchorId)
  if (!rootBytes || !anchorBytes) return null
  return deriveFromBytes(rootBytes, anchorBytes)
}

/** Fixture-only deterministic derivation when mock IDs are shorter than 52-char base32. */
export function fixtureOverlayIpv6(rootRealmId: string, anchorId: string): string {
  const exact = overlayIpv6FromRealmAndAnchor(rootRealmId, anchorId)
  if (exact) return exact
  const rootBytes = createHash("sha3-256").update("fixture-root:").update(rootRealmId).digest()
  const anchorBytes = createHash("sha3-256").update("fixture-anchor:").update(anchorId).digest()
  return deriveFromBytes(rootBytes, anchorBytes)
}
