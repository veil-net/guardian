import {
  IsIn,
  IsInt,
  IsIP,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { isIPv4, isIPv6 } from 'node:net';

import { TAINT } from '../conflux-node/conflux-node.dto';
import { ANCHOR_ID } from '../conflux-node/conflux-node.manifest';
import type { RealmPolicyRow, RealmPolicyStatus } from '../database/schema';
import { rfc3339 } from '../flow-records/flow-query.dto';
import type { IdpPolicyProvenance } from './idp-provenance';
import {
  isValidCidr,
  parseIpv4,
  parseIpv6Groups,
  Utf8Bytes,
} from '../realm-control/realm-control.dto';

@ValidatorConstraint({ name: 'rfc3339Instant', async: false })
export class Rfc3339Instant implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return rfc3339(value);
  }
  defaultMessage(): string {
    return 'must be an RFC 3339 timestamp with timezone (e.g. 2026-12-30T12:00:00Z)';
  }
}

/** The 10 replicated policy kinds managed by PR 3 (`quarantine` is PR 2; `data-acl`/`data-freeze` are PR 4). */
export const PR3_POLICY_KINDS = [
  'rules',
  'rate-limit',
  'residency',
  'canary',
  'tarpit',
  'mirage',
  'freeze-egress',
  'redirect',
  'crypto-gate',
  'dns',
] as const;
export type Pr3PolicyKind = (typeof PR3_POLICY_KINDS)[number];

export const ACTIVE_DEFENSE_KINDS = [
  'tarpit',
  'mirage',
  'freeze-egress',
  'redirect',
] as const;
export type ActiveDefenseKind = (typeof ACTIVE_DEFENSE_KINDS)[number];

export function isActiveDefenseKind(kind: string): kind is ActiveDefenseKind {
  return (ACTIVE_DEFENSE_KINDS as readonly string[]).includes(kind);
}

/** Max TTL for active defense policies (`anchor` `internal/proto/defense.go`: `MaxActiveDefenseTTL = 7 * 24h`). */
export const MAX_ACTIVE_DEFENSE_TTL_MS = 7 * 86_400_000;
export const MAX_POLICY_ID_BYTES = 64;
export const MAX_REASON_BYTES = 256;
export const MAX_BANNER_BYTES = 256;
export const MAX_POLICY_RULES = 256;
export const MAX_RATE_LIMIT_VALUE = 10_000_000;
export const MAX_RESIDENCY_RULES = 64;
export const MAX_RESIDENCY_SELECTORS = 32;
export const MAX_CANARY_RULES = 64;
export const MAX_AUTO_QUARANTINE_TTL_SEC = 86_400;
export const MAX_MIRAGE_PREFIXES = 16;
export const MAX_MIRAGE_PORTS = 64;
export const MAX_MIRAGE_BANNERS = 16;
export const MAX_QUARANTINE_ALLOWS = 64;
export const MAX_CRYPTO_GATE_ALLOW_PORTS = 32;
export const MAX_CRYPTO_GATE_TAINTS = 16;
export const MAX_DNS_NAME_LEN = 253;
export const MAX_DNS_RECORDS = 256;
export const MAX_DNS_SPLIT_ZONES = 64;
export const MAX_DNS_UPSTREAMS_PER_ZONE = 4;
export const MAX_DNS_SINKHOLES = 512;
export const MAX_DNS_TTL_SEC = 86_400;
/** Max serialized policy value size (`anchor` `MaxPolicyValue = 96 KiB`). */
export const MAX_POLICY_SPEC_BYTES = 96 * 1024;

/** Matches `anchor/internal/id/id.go` `RealmID` text form (52-char base32, final 4 bits zero). */
export const REALM_ID = /^realm[a-z2-7]{51}[aq]$/;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const utf8Len = (s: string) => Buffer.byteLength(s, 'utf8');

function isValidPolicyId(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.trim().length > 0 &&
    utf8Len(v) <= MAX_POLICY_ID_BYTES
  );
}

function isValidPortRange(portMin: unknown, portMax: unknown): boolean {
  if (
    typeof portMin !== 'number' ||
    typeof portMax !== 'number' ||
    !Number.isInteger(portMin) ||
    !Number.isInteger(portMax)
  ) {
    return false;
  }
  if (portMin === 0 && portMax === 0) return true;
  return portMin >= 1 && portMax >= portMin && portMax <= 65_535;
}

function isValidRealmId(v: unknown): v is string {
  return typeof v === 'string' && REALM_ID.test(v);
}

function isValidTaint(v: unknown): v is string {
  return typeof v === 'string' && utf8Len(v) <= 64 && TAINT.test(v);
}

/** Canonical lowercase ASCII DNS name (`internal/dnsspec/dnsspec.go`). */
export function isValidDnsName(name: unknown): name is string {
  if (typeof name !== 'string' || !name || utf8Len(name) > MAX_DNS_NAME_LEN) {
    return false;
  }
  if (name.endsWith('.') || name.startsWith('.')) return false;
  const labels = name.split('.');
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (!/^[a-z0-9_][a-z0-9_-]*$/.test(label)) return false;
    if (label.endsWith('-')) return false;
  }
  return true;
}

function isBadIpv4Octets(v4: readonly number[]): boolean {
  const [a, b, c, d] = v4;
  // Unspecified 0.0.0.0/8 (routes to loopback on Linux)
  if (a === 0) return true;
  // Broadcast 255.255.255.255
  if (a === 255 && b === 255 && c === 255 && d === 255) return true;
  // Multicast 224.0.0.0/4
  if (a >= 224 && a <= 239) return true;
  // Link-local 169.254.0.0/16 (includes AWS/GCP/Azure IMDS 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // Alibaba Cloud IMDS 100.100.100.200
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

function isBadIpv6Groups(groups: readonly number[]): boolean {
  const allZero = groups.every((g) => g === 0);
  if (allZero) return true;
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;
  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // AWS IPv6 IMDS fd00:ec2::254
  if (
    groups[0] === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 0x0254
  ) {
    return true;
  }
  // IPv4-mapped IPv6 ::ffff:0:0/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return true;
  }
  // NAT64 well-known 64:ff9b::/96 -> embedded IPv4 in groups[6..7]
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    const v4 = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
    if (isBadIpv4Octets(v4)) return true;
  }
  // NAT64 local-use 64:ff9b:1::/48 -> embedded IPv4 in groups[6..7]
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) {
    const v4 = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
    if (isBadIpv4Octets(v4)) return true;
  }
  // 6to4 2002::/16 -> embedded IPv4 in groups[1..2]
  if (groups[0] === 0x2002) {
    const v4 = [
      (groups[1] >> 8) & 0xff,
      groups[1] & 0xff,
      (groups[2] >> 8) & 0xff,
      groups[2] & 0xff,
    ];
    if (isBadIpv4Octets(v4)) return true;
  }
  // IPv4-compatible ::/96 (excluding :: and ::1)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    !(groups[6] === 0 && groups[7] === 1)
  ) {
    const v4 = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
    if (isBadIpv4Octets(v4)) return true;
  }
  return false;
}

/** Formats 8 IPv6 16-bit groups in canonical RFC 5952 form (matching Go `netip.Addr.String()`). */
function canonicalIpv6(groups: readonly number[]): string {
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart < 0) curStart = i;
      curLen++;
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
  const left = groups
    .slice(0, bestStart)
    .map((g) => g.toString(16))
    .join(':');
  const right = groups
    .slice(bestStart + bestLen)
    .map((g) => g.toString(16))
    .join(':');
  return `${left}::${right}`;
}

/** Valid unicast IPv4/IPv6 address for DNS sinkhole redirect targets (rejects IMDS, link-local, 0.0.0.0/8, and IPv4-mapped/xlat forms). */
export function isValidUnicastIp(addr: unknown): addr is string {
  if (typeof addr !== 'string' || !addr || addr.includes('%')) return false;
  if (isIPv4(addr)) {
    const v4 = parseIpv4(addr);
    return v4 !== null && !isBadIpv4Octets(v4);
  }
  if (isIPv6(addr)) {
    const g = parseIpv6Groups(addr);
    return g !== null && !isBadIpv6Groups(g);
  }
  return false;
}

/** Validates canonical `ip:port` or `[ipv6]:port` DNS upstream matching `anchor`'s `dnsspec.ValidateUpstream`. */
export function isValidDnsUpstream(entry: unknown): entry is string {
  if (typeof entry !== 'string' || !entry || entry.includes('%')) return false;
  let host: string;
  let portStr: string;
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']:');
    if (close < 0) return false;
    host = entry.slice(1, close);
    portStr = entry.slice(close + 2);
    if (!isIPv6(host)) return false;
    const groups = parseIpv6Groups(host);
    if (!groups || isBadIpv6Groups(groups)) return false;
    if (host !== canonicalIpv6(groups)) return false;
  } else {
    const colon = entry.lastIndexOf(':');
    if (colon < 0) return false;
    host = entry.slice(0, colon);
    portStr = entry.slice(colon + 1);
    if (!isIPv4(host)) return false;
    const v4 = parseIpv4(host);
    if (!v4 || isBadIpv4Octets(v4)) return false;
  }
  if (!/^[1-9][0-9]*$/.test(portStr)) return false;
  const port = Number(portStr);
  return port >= 1 && port <= 65_535;
}

function validateStringArray(
  arr: unknown,
  label: string,
  maxLen: number,
  check: (item: unknown) => boolean,
  unique = true,
): string[] {
  if (arr === undefined) return [];
  if (!Array.isArray(arr)) return [`${label} must be an array`];
  const errors: string[] = [];
  if (arr.length > maxLen) {
    errors.push(`${label} must have at most ${maxLen} entries`);
  }
  const seen = new Set<string>();
  for (const item of arr) {
    if (typeof item !== 'string' || !check(item)) {
      errors.push(`${label} contains an invalid entry`);
      break;
    }
    if (unique) {
      if (seen.has(item)) {
        errors.push(`${label} must not contain duplicate entries`);
        break;
      }
      seen.add(item);
    }
  }
  return errors;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const nonNegInt = (v: unknown, max: number): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

const checkReason = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v.trim()) return 'reason must not be blank';
  if (utf8Len(v) > MAX_REASON_BYTES) {
    return `reason must be at most ${MAX_REASON_BYTES} bytes of UTF-8`;
  }
  return null;
};

/** Validates a PR 3 policy `spec` object against every `anchor/policy/1` wire limit. */
export function validatePolicySpec(
  kind: Pr3PolicyKind,
  spec: unknown,
  targetNodeId?: string | null,
): string[] {
  if (!isRecord(spec)) return ['spec must be an object'];
  if (utf8Len(JSON.stringify(spec)) > MAX_POLICY_SPEC_BYTES) {
    return [`spec must be at most ${MAX_POLICY_SPEC_BYTES} bytes of UTF-8`];
  }
  const errors: string[] = [];

  switch (kind) {
    case 'rules': {
      if (
        spec.defaultDeny !== undefined &&
        typeof spec.defaultDeny !== 'boolean'
      ) {
        errors.push('defaultDeny must be a boolean');
      }
      if (
        spec.outboundOnly !== undefined &&
        typeof spec.outboundOnly !== 'boolean'
      ) {
        errors.push('outboundOnly must be a boolean');
      }
      if (!Array.isArray(spec.rules)) {
        errors.push('rules must be an array');
        break;
      }
      if (spec.rules.length > MAX_POLICY_RULES) {
        errors.push(`rules must have at most ${MAX_POLICY_RULES} entries`);
      }
      const ids = new Set<string>();
      for (const r of spec.rules) {
        if (!isRecord(r)) {
          errors.push('each rule must be an object');
          continue;
        }
        if (!isValidPolicyId(r.id)) errors.push('rule id must be 1..64 bytes');
        else if (ids.has(r.id)) errors.push(`duplicate rule id ${r.id}`);
        else ids.add(r.id);
        if (r.action !== 'allow' && r.action !== 'deny') {
          errors.push('rule action must be allow or deny');
        }
        if (r.enabled !== undefined && typeof r.enabled !== 'boolean') {
          errors.push('rule enabled must be a boolean');
        }
        if (!nonNegInt(r.priority, 65_535)) {
          errors.push('rule priority must be 0..65535');
        }
        if (!nonNegInt(r.proto ?? 0, 255)) {
          errors.push('rule proto must be 0..255');
        }
        if (!isValidPortRange(r.portMin ?? 0, r.portMax ?? 0)) {
          errors.push('rule portMin/portMax must be 0..0 or 1..65535');
        }
        const pk = r.peerKind;
        if (pk !== 'any' && pk !== 'id' && pk !== 'realm' && pk !== 'taint') {
          errors.push('rule peerKind must be any, id, realm, or taint');
        }
        if (
          pk === 'id' &&
          (typeof r.peerId !== 'string' || !ANCHOR_ID.test(r.peerId))
        ) {
          errors.push('rule peerId must be a valid AnchorID when peerKind=id');
        }
        if (pk === 'realm' && !isValidRealmId(r.realmId)) {
          errors.push(
            'rule realmId must be a valid RealmID when peerKind=realm',
          );
        }
        if (pk === 'taint' && !isValidTaint(r.taint)) {
          errors.push('rule taint must be a valid label when peerKind=taint');
        }
        if (pk !== 'taint' && r.taint !== undefined && r.taint !== '') {
          errors.push('rule taint is forbidden unless peerKind=taint');
        }
        const dk = r.dstKind;
        if (dk !== 'self' && dk !== 'prefix' && dk !== 'any') {
          errors.push('rule dstKind must be self, prefix, or any');
        }
        if (dk === 'prefix' && !isValidCidr(r.dstPrefix)) {
          errors.push(
            'rule dstPrefix must be a valid CIDR when dstKind=prefix',
          );
        }
      }
      break;
    }

    case 'rate-limit': {
      const fields = [
        'packetsPerSec',
        'packetsBurst',
        'newFlowsPerSec',
        'newFlowsBurst',
        'synsPerSec',
        'synsBurst',
      ] as const;
      for (const f of fields) {
        if (!nonNegInt(spec[f] ?? 0, MAX_RATE_LIMIT_VALUE)) {
          errors.push(`${f} must be an integer 0..${MAX_RATE_LIMIT_VALUE}`);
        }
      }
      const pps = Number(spec.packetsPerSec ?? 0);
      const pb = Number(spec.packetsBurst ?? 0);
      const nps = Number(spec.newFlowsPerSec ?? 0);
      const nb = Number(spec.newFlowsBurst ?? 0);
      const sps = Number(spec.synsPerSec ?? 0);
      const sb = Number(spec.synsBurst ?? 0);
      if (pps === 0 && nps === 0 && sps === 0) {
        errors.push('at least one rate limit must be greater than 0');
      }
      if (pb > 0 && pps === 0)
        errors.push('packetsBurst requires packetsPerSec > 0');
      if (nb > 0 && nps === 0)
        errors.push('newFlowsBurst requires newFlowsPerSec > 0');
      if (sb > 0 && sps === 0) errors.push('synsBurst requires synsPerSec > 0');
      break;
    }

    case 'residency': {
      if (!Array.isArray(spec.rules) || spec.rules.length === 0) {
        errors.push('residency rules must be a non-empty array');
        break;
      }
      if (spec.rules.length > MAX_RESIDENCY_RULES) {
        errors.push(
          `residency rules must have at most ${MAX_RESIDENCY_RULES} entries`,
        );
      }
      const taintKeys = [
        'matchTaints',
        'requireRelayTaints',
        'denyRelayTaints',
        'requireExitTaints',
        'denyExitTaints',
      ] as const;
      const realmKeys = [
        'matchRealms',
        'requireRelayRealms',
        'denyRelayRealms',
        'requireExitRealms',
        'denyExitRealms',
      ] as const;
      const constraintKeys = [
        'requireRelayTaints',
        'requireRelayRealms',
        'denyRelayTaints',
        'denyRelayRealms',
        'requireExitTaints',
        'requireExitRealms',
        'denyExitTaints',
        'denyExitRealms',
      ] as const;
      for (const r of spec.rules) {
        if (!isRecord(r)) {
          errors.push('each residency rule must be an object');
          continue;
        }
        if (!isValidPolicyId(r.id))
          errors.push('residency rule id must be 1..64 bytes');
        for (const k of taintKeys) {
          errors.push(
            ...validateStringArray(
              r[k],
              k,
              MAX_RESIDENCY_SELECTORS,
              isValidTaint,
            ),
          );
        }
        for (const k of realmKeys) {
          errors.push(
            ...validateStringArray(
              r[k],
              k,
              MAX_RESIDENCY_SELECTORS,
              isValidRealmId,
            ),
          );
        }
        const hasConstraint = constraintKeys.some(
          (k) => Array.isArray(r[k]) && r[k].length > 0,
        );
        if (!hasConstraint) {
          errors.push(
            'each residency rule must specify at least one relay or exit constraint',
          );
        }
      }
      break;
    }

    case 'canary': {
      if (!Array.isArray(spec.rules) || spec.rules.length === 0) {
        errors.push('canary rules must be a non-empty array');
        break;
      }
      if (spec.rules.length > MAX_CANARY_RULES) {
        errors.push(
          `canary rules must have at most ${MAX_CANARY_RULES} entries`,
        );
      }
      for (const r of spec.rules) {
        if (!isRecord(r)) {
          errors.push('each canary rule must be an object');
          continue;
        }
        if (!isValidPolicyId(r.id))
          errors.push('canary rule id must be 1..64 bytes');
        if (
          r.dstPrefix !== undefined &&
          r.dstPrefix !== '' &&
          !isValidCidr(r.dstPrefix)
        )
          errors.push('canary dstPrefix must be a valid CIDR');
        if (
          r.proto !== 0 &&
          r.proto !== 1 &&
          r.proto !== 6 &&
          r.proto !== 17 &&
          r.proto !== 58
        ) {
          errors.push('canary proto must be 0, 1, 6, 17, or 58');
        }
        if (!isValidPortRange(r.portMin ?? 0, r.portMax ?? 0)) {
          errors.push('canary portMin/portMax must be 0..0 or 1..65535');
        }
        const banner = r.banner ?? '';
        if (typeof banner !== 'string' || utf8Len(banner) > MAX_BANNER_BYTES) {
          errors.push(
            `canary banner must be at most ${MAX_BANNER_BYTES} bytes of UTF-8`,
          );
        }
        if (r.action === 'blackhole') {
          if (typeof banner === 'string' && banner.length > 0) {
            errors.push('canary blackhole action forbids a banner');
          }
        } else if (r.action !== 'banner') {
          errors.push('canary action must be blackhole or banner');
        }
        if (
          r.autoQuarantine !== undefined &&
          typeof r.autoQuarantine !== 'boolean'
        ) {
          errors.push('autoQuarantine must be a boolean');
        }
        const autoQ = r.autoQuarantine === true;
        const ttl = r.autoQuarantineTtlSec ?? 0;
        if (autoQ) {
          if (
            typeof ttl !== 'number' ||
            !Number.isInteger(ttl) ||
            ttl < 1 ||
            ttl > MAX_AUTO_QUARANTINE_TTL_SEC
          ) {
            errors.push(
              `autoQuarantineTtlSec must be 1..${MAX_AUTO_QUARANTINE_TTL_SEC} when autoQuarantine=true`,
            );
          }
        } else if (typeof ttl !== 'number' || ttl !== 0) {
          errors.push(
            'autoQuarantineTtlSec must be 0 when autoQuarantine=false',
          );
        }
      }
      break;
    }

    case 'tarpit': {
      if (!isValidPolicyId(spec.id))
        errors.push('tarpit id must be 1..64 bytes');
      if (spec.reason !== undefined) {
        const reasonErr = checkReason(spec.reason);
        if (reasonErr) errors.push(reasonErr);
      }
      if (
        spec.dstPrefix !== undefined &&
        spec.dstPrefix !== '' &&
        !isValidCidr(spec.dstPrefix)
      ) {
        errors.push('tarpit dstPrefix must be a valid CIDR');
      }
      if (!isValidPortRange(spec.portMin ?? 0, spec.portMax ?? 0)) {
        errors.push('tarpit portMin/portMax must be 0..0 or 1..65535');
      }
      if (!nonNegInt(spec.windowSize ?? 0, 64)) {
        errors.push('tarpit windowSize must be 0..64');
      }
      const banner = spec.banner ?? '';
      if (typeof banner !== 'string' || utf8Len(banner) > MAX_BANNER_BYTES) {
        errors.push(
          `tarpit banner must be at most ${MAX_BANNER_BYTES} bytes of UTF-8`,
        );
      }
      const trickle = spec.trickleIntervalMs ?? 0;
      if (typeof banner === 'string' && banner.length > 0) {
        if (
          typeof trickle !== 'number' ||
          !Number.isInteger(trickle) ||
          trickle < 100 ||
          trickle > 60_000
        ) {
          errors.push(
            'trickleIntervalMs must be 100..60000 when banner is non-empty',
          );
        }
      } else if (typeof trickle !== 'number' || trickle !== 0) {
        errors.push('trickleIntervalMs must be 0 when banner is empty');
      }
      if (
        spec.mode !== undefined &&
        spec.mode !== '' &&
        spec.mode !== 'labrea' &&
        spec.mode !== 'trickle' &&
        spec.mode !== 'hybrid' &&
        spec.mode !== 'auto'
      ) {
        errors.push('tarpit mode must be labrea, trickle, hybrid, or auto');
      }
      if (spec.jitterPct !== undefined && !nonNegInt(spec.jitterPct, 75)) {
        errors.push('tarpit jitterPct must be an integer 0..75');
      }
      break;
    }

    case 'mirage': {
      if (!isValidPolicyId(spec.id))
        errors.push('mirage id must be 1..64 bytes');
      if (spec.reason !== undefined) {
        const reasonErr = checkReason(spec.reason);
        if (reasonErr) errors.push(reasonErr);
      }
      if (!Array.isArray(spec.prefixes) || spec.prefixes.length === 0) {
        errors.push('mirage prefixes must be a non-empty array');
      } else {
        errors.push(
          ...validateStringArray(
            spec.prefixes,
            'prefixes',
            MAX_MIRAGE_PREFIXES,
            isValidCidr,
          ),
        );
      }
      if (spec.ports !== undefined) {
        if (!Array.isArray(spec.ports)) {
          errors.push('mirage ports must be an array');
        } else {
          if (spec.ports.length > MAX_MIRAGE_PORTS) {
            errors.push(
              `mirage ports must have at most ${MAX_MIRAGE_PORTS} entries`,
            );
          }
          const seen = new Set<number>();
          for (const p of spec.ports) {
            if (
              typeof p !== 'number' ||
              !Number.isInteger(p) ||
              p < 1 ||
              p > 65_535
            ) {
              errors.push('mirage ports must be 1..65535');
              break;
            }
            if (seen.has(p)) {
              errors.push('mirage ports must be unique');
              break;
            }
            seen.add(p);
          }
        }
      }
      errors.push(
        ...validateStringArray(
          spec.banners,
          'banners',
          MAX_MIRAGE_BANNERS,
          (b) =>
            typeof b === 'string' &&
            b.length > 0 &&
            utf8Len(b) <= MAX_BANNER_BYTES,
          false,
        ),
      );
      if (spec.densityPct !== undefined && !nonNegInt(spec.densityPct, 100)) {
        errors.push('mirage densityPct must be an integer 0..100');
      }
      if (
        spec.personaMix !== undefined &&
        spec.personaMix !== '' &&
        spec.personaMix !== 'linux' &&
        spec.personaMix !== 'windows' &&
        spec.personaMix !== 'mixed'
      ) {
        errors.push('mirage personaMix must be linux, windows, or mixed');
      }
      for (const flag of ['respondIcmp', 'simulateGateway', 'jitterRtt']) {
        if (spec[flag] !== undefined && typeof spec[flag] !== 'boolean') {
          errors.push(`mirage ${flag} must be a boolean`);
        }
      }
      if (
        spec.dnsZone !== undefined &&
        spec.dnsZone !== '' &&
        !isValidDnsName(spec.dnsZone)
      ) {
        errors.push('mirage dnsZone must be a canonical lowercase DNS name');
      }
      break;
    }

    case 'freeze-egress': {
      if (!isValidPolicyId(spec.id))
        errors.push('freeze-egress id must be 1..64 bytes');
      const reasonErr = checkReason(spec.reason);
      if (reasonErr) errors.push(reasonErr);
      if (spec.sendIcmp !== undefined && typeof spec.sendIcmp !== 'boolean') {
        errors.push('sendIcmp must be a boolean');
      }
      errors.push(
        ...validateStringArray(
          spec.allowPrefixes,
          'allowPrefixes',
          MAX_QUARANTINE_ALLOWS,
          isValidCidr,
        ),
      );
      break;
    }

    case 'redirect': {
      if (!isValidPolicyId(spec.id))
        errors.push('redirect id must be 1..64 bytes');
      if (spec.reason !== undefined) {
        const reasonErr = checkReason(spec.reason);
        if (reasonErr) errors.push(reasonErr);
      }
      if (
        spec.dstPrefix !== undefined &&
        spec.dstPrefix !== '' &&
        !isValidCidr(spec.dstPrefix)
      ) {
        errors.push('redirect dstPrefix must be a valid CIDR');
      }
      if (spec.proto !== 0 && spec.proto !== 6 && spec.proto !== 17) {
        errors.push('redirect proto must be 0, 6, or 17');
      }
      if (!isValidPortRange(spec.portMin ?? 0, spec.portMax ?? 0)) {
        errors.push('redirect portMin/portMax must be 0..0 or 1..65535');
      }
      if (
        typeof spec.honeypotNodeId !== 'string' ||
        !UUID_V4.test(spec.honeypotNodeId)
      ) {
        errors.push('honeypotNodeId must be a valid UUID');
      } else if (
        targetNodeId &&
        spec.honeypotNodeId.toLowerCase() === targetNodeId.toLowerCase()
      ) {
        errors.push('honeypotNodeId must differ from targetNodeId');
      }
      if (!nonNegInt(spec.honeypotPort ?? 0, 65_535)) {
        errors.push('honeypotPort must be 0..65535');
      }
      if (
        spec.fallback !== undefined &&
        spec.fallback !== '' &&
        spec.fallback !== 'drop' &&
        spec.fallback !== 'decoy' &&
        spec.fallback !== 'tarpit'
      ) {
        errors.push('redirect fallback must be drop, decoy, or tarpit');
      }
      break;
    }

    case 'crypto-gate': {
      if (!isValidPolicyId(spec.id))
        errors.push('crypto-gate id must be 1..64 bytes');
      if (spec.mode !== 'audit' && spec.mode !== 'enforce') {
        errors.push('crypto-gate mode must be audit or enforce');
      }
      const minTls = spec.minTlsVersion ?? 0;
      if (
        typeof minTls !== 'number' ||
        (minTls !== 0 && minTls !== 0x0303 && minTls !== 0x0304)
      ) {
        errors.push(
          'minTlsVersion must be 0, 0x0303 (TLS 1.2), or 0x0304 (TLS 1.3)',
        );
      }
      if (
        spec.denyPlaintext !== undefined &&
        typeof spec.denyPlaintext !== 'boolean'
      ) {
        errors.push('denyPlaintext must be a boolean');
      }
      if (
        spec.requirePqc !== undefined &&
        typeof spec.requirePqc !== 'boolean'
      ) {
        errors.push('requirePqc must be a boolean');
      }
      if (spec.exemptDns !== undefined && typeof spec.exemptDns !== 'boolean') {
        errors.push('exemptDns must be a boolean');
      }
      const denyPlaintext = spec.denyPlaintext === true;
      const requirePqc = spec.requirePqc === true;
      const unknownAction = spec.unknownAction ?? 'allow';
      if (unknownAction !== 'allow' && unknownAction !== 'deny') {
        errors.push('unknownAction must be allow or deny');
      }
      if (
        !denyPlaintext &&
        minTls === 0 &&
        !requirePqc &&
        unknownAction !== 'deny'
      ) {
        errors.push('crypto-gate must enable at least one check');
      }
      if (spec.allowPorts !== undefined) {
        if (
          !Array.isArray(spec.allowPorts) ||
          spec.allowPorts.length > MAX_CRYPTO_GATE_ALLOW_PORTS
        ) {
          errors.push(
            `allowPorts must have at most ${MAX_CRYPTO_GATE_ALLOW_PORTS} entries`,
          );
        } else {
          const seen = new Set<number>();
          for (const p of spec.allowPorts) {
            if (
              typeof p !== 'number' ||
              !Number.isInteger(p) ||
              p < 1 ||
              p > 65_535 ||
              seen.has(p)
            ) {
              errors.push('allowPorts must be unique integers 1..65535');
              break;
            }
            seen.add(p);
          }
        }
      }
      errors.push(
        ...validateStringArray(
          spec.matchTaints,
          'matchTaints',
          MAX_CRYPTO_GATE_TAINTS,
          isValidTaint,
        ),
      );
      break;
    }

    case 'dns': {
      if (!isValidPolicyId(spec.id)) errors.push('dns id must be 1..64 bytes');
      if (spec.records !== undefined && !Array.isArray(spec.records)) {
        errors.push('dns records must be an array');
      }
      if (spec.splitZones !== undefined && !Array.isArray(spec.splitZones)) {
        errors.push('dns splitZones must be an array');
      }
      if (spec.sinkholes !== undefined && !Array.isArray(spec.sinkholes)) {
        errors.push('dns sinkholes must be an array');
      }
      const records = Array.isArray(spec.records) ? spec.records : [];
      const splitZones = Array.isArray(spec.splitZones) ? spec.splitZones : [];
      const sinkholes = Array.isArray(spec.sinkholes) ? spec.sinkholes : [];
      if (
        errors.length === 0 &&
        records.length === 0 &&
        splitZones.length === 0 &&
        sinkholes.length === 0
      ) {
        errors.push(
          'dns policy must specify at least one record, split zone, or sinkhole',
        );
      }
      if (records.length > MAX_DNS_RECORDS) {
        errors.push(`dns records must have at most ${MAX_DNS_RECORDS} entries`);
      }
      const recNames = new Set<string>();
      for (const r of records) {
        if (!isRecord(r)) {
          errors.push('each dns record must be an object');
          continue;
        }
        if (!isValidDnsName(r.name))
          errors.push('dns record name must be canonical lowercase');
        else if (recNames.has(r.name))
          errors.push(`duplicate dns record ${r.name}`);
        else recNames.add(r.name);
        if (
          typeof r.targetAnchorId !== 'string' ||
          !ANCHOR_ID.test(r.targetAnchorId)
        ) {
          errors.push('dns record targetAnchorId must be a valid AnchorID');
        }
        if (!nonNegInt(r.ttl ?? 60, MAX_DNS_TTL_SEC)) {
          errors.push(`dns record ttl must be 0..${MAX_DNS_TTL_SEC}`);
        }
        if (r.canary !== undefined && typeof r.canary !== 'boolean') {
          errors.push('dns record canary must be a boolean');
        }
        if (
          r.autoQuarantine !== undefined &&
          typeof r.autoQuarantine !== 'boolean'
        ) {
          errors.push('dns record autoQuarantine must be a boolean');
        }
        const recAutoQ = r.autoQuarantine === true;
        const recTtl = r.autoQuarantineTtlSec ?? 0;
        if (recAutoQ) {
          if (r.canary !== true) {
            errors.push('dns record autoQuarantine requires canary=true');
          }
          if (
            typeof recTtl !== 'number' ||
            !Number.isInteger(recTtl) ||
            recTtl < 1 ||
            recTtl > MAX_AUTO_QUARANTINE_TTL_SEC
          ) {
            errors.push(
              `dns record autoQuarantineTtlSec must be 1..${MAX_AUTO_QUARANTINE_TTL_SEC} when autoQuarantine=true`,
            );
          }
        } else if (typeof recTtl !== 'number' || recTtl !== 0) {
          errors.push(
            'dns record autoQuarantineTtlSec must be 0 when autoQuarantine=false',
          );
        }
      }
      if (splitZones.length > MAX_DNS_SPLIT_ZONES) {
        errors.push(
          `dns splitZones must have at most ${MAX_DNS_SPLIT_ZONES} entries`,
        );
      }
      const zones = new Set<string>();
      for (const z of splitZones) {
        if (!isRecord(z)) {
          errors.push('each splitZone must be an object');
          continue;
        }
        if (!isValidDnsName(z.zone))
          errors.push('splitZone zone must be canonical lowercase');
        else if (zones.has(z.zone))
          errors.push(`duplicate splitZone ${z.zone}`);
        else zones.add(z.zone);
        if (!Array.isArray(z.upstreams) || z.upstreams.length === 0) {
          errors.push('splitZone upstreams must be a non-empty array');
        } else {
          errors.push(
            ...validateStringArray(
              z.upstreams,
              'upstreams',
              MAX_DNS_UPSTREAMS_PER_ZONE,
              isValidDnsUpstream,
            ),
          );
        }
      }
      if (sinkholes.length > MAX_DNS_SINKHOLES) {
        errors.push(
          `dns sinkholes must have at most ${MAX_DNS_SINKHOLES} entries`,
        );
      }
      const sinkDomains = new Set<string>();
      for (const s of sinkholes) {
        if (!isRecord(s)) {
          errors.push('each sinkhole must be an object');
          continue;
        }
        if (!isValidPolicyId(s.id))
          errors.push('sinkhole id must be 1..64 bytes');
        if (!isValidDnsName(s.domain))
          errors.push('sinkhole domain must be canonical lowercase');
        else if (sinkDomains.has(s.domain))
          errors.push(`duplicate sinkhole domain ${s.domain}`);
        else sinkDomains.add(s.domain);
        if (s.action === 'redirect') {
          if (!isValidUnicastIp(s.redirectIp)) {
            errors.push(
              'sinkhole redirectIp must be a valid unicast IP when action=redirect',
            );
          }
        } else if (s.action === 'nxdomain' || s.action === 'zero') {
          if (s.redirectIp !== undefined && s.redirectIp !== '') {
            errors.push(
              'sinkhole redirectIp is forbidden unless action=redirect',
            );
          }
        } else {
          errors.push('sinkhole action must be nxdomain, zero, or redirect');
        }
        if (s.canary !== undefined && typeof s.canary !== 'boolean') {
          errors.push('sinkhole canary must be a boolean');
        }
      }
      break;
    }
  }

  return errors;
}

/** Collects every sensitive taint label referenced in a policy spec (for `scrubBindings`). */
export function collectPolicySpecTaints(kind: string, spec: unknown): string[] {
  if (!isRecord(spec)) return [];
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === 'string' && v.length > 0) out.add(v);
  };
  const addArr = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(add);
  };
  if (kind === 'rules' && Array.isArray(spec.rules)) {
    for (const r of spec.rules) {
      if (isRecord(r)) add(r.taint);
    }
  } else if (kind === 'residency' && Array.isArray(spec.rules)) {
    for (const r of spec.rules) {
      if (!isRecord(r)) continue;
      addArr(r.matchTaints);
      addArr(r.requireRelayTaints);
      addArr(r.denyRelayTaints);
      addArr(r.requireExitTaints);
      addArr(r.denyExitTaints);
    }
  } else if (kind === 'crypto-gate') {
    addArr(spec.matchTaints);
  } else if (kind === 'data-acl') {
    addArr(spec.residencyTaints);
    if (Array.isArray(spec.rules)) {
      for (const r of spec.rules) {
        if (isRecord(r)) add(r.taint);
      }
    }
  }
  return [...out];
}

function redactPeerTaintRules(rules: unknown[]): unknown[] {
  return rules.map((r: unknown): unknown => {
    if (!isRecord(r)) return r;
    const hadTaint = typeof r.taint === 'string' && r.taint.length > 0;
    if (r.peerKind !== 'taint' && !hadTaint && !('taint' in r)) return r;
    const rule: Record<string, unknown> = { ...r };
    delete rule.taint;
    if (r.peerKind === 'taint' || hadTaint) {
      rule.taintRedacted = true;
    }
    return rule;
  });
}

/** Redacts sensitive taint labels from a policy spec for callers without `policies:write`. */
export function redactPolicySpecTaints(
  kind: string,
  spec: Record<string, unknown>,
): Record<string, unknown> {
  if (kind === 'data-acl') {
    const list = Array.isArray(spec.residencyTaints)
      ? spec.residencyTaints
      : [];
    const next: Record<string, unknown> = {
      ...spec,
      residencyTaints: [],
      residencyTaintCount: list.length,
    };
    if (Array.isArray(spec.rules)) {
      next.rules = redactPeerTaintRules(spec.rules);
    }
    return next;
  }
  if (kind === 'rules' && Array.isArray(spec.rules)) {
    return {
      ...spec,
      rules: redactPeerTaintRules(spec.rules),
    };
  }
  if (kind === 'residency' && Array.isArray(spec.rules)) {
    const pairs: Array<[string, string]> = [
      ['matchTaints', 'matchTaintCount'],
      ['requireRelayTaints', 'requireRelayTaintCount'],
      ['denyRelayTaints', 'denyRelayTaintCount'],
      ['requireExitTaints', 'requireExitTaintCount'],
      ['denyExitTaints', 'denyExitTaintCount'],
    ];
    return {
      ...spec,
      rules: spec.rules.map((r: unknown): unknown => {
        if (!isRecord(r)) return r;
        const next: Record<string, unknown> = { ...r };
        for (const [field, countField] of pairs) {
          const list = Array.isArray(next[field]) ? next[field] : [];
          next[field] = [];
          next[countField] = list.length;
        }
        return next;
      }),
    };
  }
  if (kind === 'crypto-gate') {
    const list = Array.isArray(spec.matchTaints) ? spec.matchTaints : [];
    return { ...spec, matchTaints: [], matchTaintCount: list.length };
  }
  return spec;
}

export class CreatePolicyDto {
  @IsIn(PR3_POLICY_KINDS)
  kind!: Pr3PolicyKind;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Matches(/\S/, { message: 'name must not be blank' })
  name!: string;

  /** Target node UUID (required for active defense; omit for realm-wide policies). */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID('4')
  targetNodeId?: string | null;

  @IsObject()
  spec!: Record<string, unknown>;

  /** Optional expiry timezone-explicit RFC 3339 timestamp; omit or null for persistent rules. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Validate(Rfc3339Instant)
  notAfter?: string | null;
}

export class UpdatePolicyDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Matches(/\S/, { message: 'name must not be blank' })
  name?: string;

  @IsOptional()
  @IsObject()
  spec?: Record<string, unknown>;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Validate(Rfc3339Instant)
  notAfter?: string | null;

  @IsOptional()
  @IsIn(['active', 'paused'])
  status?: 'active' | 'paused';
}

export class ExtendPolicyDto {
  @Validate(Rfc3339Instant)
  notAfter!: string;
}

export class PromoteToBlockDto {
  @IsString()
  @MinLength(1)
  @Matches(/\S/, { message: 'reason must not be blank' })
  @Validate(Utf8Bytes, [MAX_REASON_BYTES])
  reason!: string;
}

export class ListPoliciesQueryDto {
  @IsOptional()
  @IsIn(PR3_POLICY_KINDS)
  kind?: Pr3PolicyKind;

  @IsOptional()
  @IsIn(['active', 'paused', 'expired', 'deleted'])
  status?: RealmPolicyStatus;
}

export class SimulateRulesDto {
  @IsIn(['any', 'id', 'realm', 'taint'])
  sourceKind!: 'any' | 'id' | 'realm' | 'taint';

  @IsOptional()
  @IsString()
  @MaxLength(128)
  sourceValue?: string;

  @IsString()
  @MaxLength(45)
  @IsIP(undefined, { message: 'dstIp must be a valid IPv4 or IPv6 address' })
  dstIp!: string;

  @IsInt()
  @Min(0)
  @Max(255)
  proto!: number;

  @IsInt()
  @Min(0)
  @Max(65_535)
  port!: number;

  @IsOptional()
  @IsUUID('4')
  targetNodeId?: string;
}

export interface PolicyView {
  id: string;
  realmId: string;
  kind: RealmPolicyRow['kind'];
  name: string;
  targetKey: string;
  targetNodeId: string | null;
  spec: Record<string, unknown>;
  taintsRedacted: boolean;
  sourceIdpRuleId: string | null;
  idpProvenance: IdpPolicyProvenance[];
  status: RealmPolicyStatus;
  notAfter: string | null;
  publishedAt: string | null;
  reached: number | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SimulationResult {
  verdict: 'allow' | 'deny';
  matchedRuleId: string | null;
  matchedRuleName: string | null;
  reason: string;
  trace: Array<{
    ruleId: string;
    name: string | null;
    priority: number;
    action: string;
    matched: boolean;
    reason: string;
  }>;
  shadowedRules: Array<{
    ruleId: string;
    shadowedByRuleId: string;
    reason: string;
  }>;
}

export function toPolicyView(
  row: RealmPolicyRow,
  includeTaints: boolean,
  idpProvenance: IdpPolicyProvenance[] = [],
  includeIdpProvenance = false,
): PolicyView {
  const taintsRedacted =
    !includeTaints && collectPolicySpecTaints(row.kind, row.spec).length > 0;
  return {
    id: row.id,
    realmId: row.realmId,
    kind: row.kind,
    name: row.name,
    targetKey: row.targetKey,
    targetNodeId: row.targetNodeId,
    spec: includeTaints ? row.spec : redactPolicySpecTaints(row.kind, row.spec),
    taintsRedacted,
    sourceIdpRuleId: includeIdpProvenance
      ? (row.sourceIdpRuleId ?? null)
      : null,
    idpProvenance: includeIdpProvenance ? idpProvenance : [],
    status: row.status,
    notAfter: row.notAfter ? row.notAfter.toISOString() : null,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    reached: row.reached,
    createdBy: row.createdByUsername ?? row.createdBySubject,
    createdAt: row.createdAt.toISOString(),
    updatedBy: row.updatedByUsername ?? row.updatedBySubject,
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}
