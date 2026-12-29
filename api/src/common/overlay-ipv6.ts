import { createHash } from 'node:crypto';

/**
 * Pure TypeScript mirror of anchor's overlay IPv6 derivation:
 * - `internal/id/id.go`: `ID = SHA3-256("veilnet/anchor/id/v1" || 0x00 || suite || publicKey)`
 * - `internal/realm/realm.go`: `ula = 0xfd || SHA3-256("veilnet/anchor/ula/v1" || rootID)[:5]`
 * - `internal/overlay/addr.go`: `addr = ula || SHA3-256("veilnet/anchor/addr6/v1" || anchorID)[:10]`
 */

const HASH_ID_LABEL = Buffer.from('veilnet/anchor/id/v1', 'utf8');
const HASH_ULA_LABEL = Buffer.from('veilnet/anchor/ula/v1', 'utf8');
const HASH_ADDR6_LABEL = Buffer.from('veilnet/anchor/addr6/v1', 'utf8');

const ID_BYTES = 32;
const PAYLOAD_LEN = 52; // (32 * 8 + 4) / 5
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const BASE32_VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE32.length; i++) {
  BASE32_VALUE[BASE32.charCodeAt(i)] = i;
}

const ML_DSA_87_PUBKEY_LEN = 2592; // suite 0x01
const ML_DSA_65_PUBKEY_LEN = 1952; // suite 0x02

function encodeBase32NoPad(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeId(prefix: string, raw: string): Buffer | null {
  const expectedLen = prefix.length + PAYLOAD_LEN;
  if (typeof raw !== 'string' || raw.length !== expectedLen) return null;
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) >= 128) return null;
  }
  if (raw.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  const payload = raw.slice(prefix.length).toLowerCase();

  let bits = 0;
  let value = 0;
  const out = Buffer.alloc(ID_BYTES);
  let pos = 0;
  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i);
    const digit = BASE32_VALUE[code];
    if (digit === -1) return null;
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      if (pos >= ID_BYTES) return null;
      out[pos++] = (value >>> bits) & 0xff;
    }
  }
  if (pos !== ID_BYTES) return null;
  // Canonical check: reject non-zero trailing padding bits on the last char.
  if (encodeBase32NoPad(out) !== payload) return null;
  return out;
}

/** Formats 16 bytes as a canonical RFC 5952 IPv6 string (matching Go's `netip.Addr.String()`). */
export function formatIpv6(bytes: Uint8Array): string {
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push((bytes[i] << 8) | bytes[i + 1]);
  }
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen += 1;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const head = groups
    .slice(0, bestStart)
    .map((g) => g.toString(16))
    .join(':');
  const tail = groups
    .slice(bestStart + bestLen)
    .map((g) => g.toString(16))
    .join(':');
  return `${head}::${tail}`;
}

/**
 * Derives the 32-byte genesis realm root ID from a hex-encoded ML-DSA public key.
 * Infers suite `0x01` (ML-DSA-87, 2592 bytes) or `0x02` (ML-DSA-65, 1952 bytes).
 */
export function genesisHexToRootBytes(genesisHex: string): Buffer | null {
  if (typeof genesisHex !== 'string') return null;
  const trimmed = genesisHex.trim();
  if (trimmed.length === 0 || trimmed.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(trimmed)) return null;
  const pubKey = Buffer.from(trimmed, 'hex');
  let suite: number;
  if (pubKey.length === ML_DSA_87_PUBKEY_LEN) suite = 0x01;
  else if (pubKey.length === ML_DSA_65_PUBKEY_LEN) suite = 0x02;
  else return null;
  return createHash('sha3-256')
    .update(HASH_ID_LABEL)
    .update(Buffer.from([0x00, suite]))
    .update(pubKey)
    .digest();
}

function overlayIpv6FromBytes(
  realmRootBytes: Buffer,
  anchorIdBytes: Buffer,
): string {
  const ulaSum = createHash('sha3-256')
    .update(HASH_ULA_LABEL)
    .update(realmRootBytes)
    .digest();
  const iidSum = createHash('sha3-256')
    .update(HASH_ADDR6_LABEL)
    .update(anchorIdBytes)
    .digest();
  const addr = Buffer.alloc(16);
  addr[0] = 0xfd;
  ulaSum.copy(addr, 1, 0, 5);
  iidSum.copy(addr, 6, 0, 10);
  return formatIpv6(addr);
}

/** Derives an anchor's overlay IPv6 address from a `realm...` root ID and `anchor...` ID. */
export function overlayIpv6FromRealmAndAnchor(
  realmId: string,
  anchorId: string,
): string | null {
  const rootBytes = decodeId('realm', realmId);
  const anchorBytes = decodeId('anchor', anchorId);
  if (!rootBytes || !anchorBytes) return null;
  return overlayIpv6FromBytes(rootBytes, anchorBytes);
}

/**
 * Builds a reusable overlay IPv6 deriver for a given `guardian.genesis` hex,
 * hoisting hex validation, root ID hashing, and the 6-byte ULA prefix computation.
 */
export function overlayIpv6Deriver(
  genesisHex: string | null | undefined,
): (anchorId: string) => string | null {
  if (!genesisHex) return () => null;
  const rootBytes = genesisHexToRootBytes(genesisHex);
  if (!rootBytes) return () => null;
  const ulaSum = createHash('sha3-256')
    .update(HASH_ULA_LABEL)
    .update(rootBytes)
    .digest();
  const ulaPrefix = Buffer.alloc(6);
  ulaPrefix[0] = 0xfd;
  ulaSum.copy(ulaPrefix, 1, 0, 5);
  return (anchorId: string) => {
    const anchorBytes = decodeId('anchor', anchorId);
    if (!anchorBytes) return null;
    const iidSum = createHash('sha3-256')
      .update(HASH_ADDR6_LABEL)
      .update(anchorBytes)
      .digest();
    const addr = Buffer.alloc(16);
    ulaPrefix.copy(addr, 0);
    iidSum.copy(addr, 6, 0, 10);
    return formatIpv6(addr);
  };
}

/** Derives an anchor's overlay IPv6 address from `guardian.genesis` hex and an `anchor...` ID. */
export function overlayIpv6FromGenesisHex(
  genesisHex: string | null | undefined,
  anchorId: string,
): string | null {
  return overlayIpv6Deriver(genesisHex)(anchorId);
}
