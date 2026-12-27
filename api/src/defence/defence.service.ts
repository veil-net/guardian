import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { DRIZZLE, type Database } from '../database/database.module';
import {
  nodes,
  realmPolicies,
  realms,
  refusalRecords,
  type RealmPolicyKind,
} from '../database/schema';
import {
  CanaryAction,
  MiragePersonaMix,
  RedirectFallback,
  TarpitMode,
  type CanaryPolicyEntry,
  type DNSPolicyEntry,
  type FreezeEgressPolicyEntry,
  type MiragePolicyEntry,
  type RedirectPolicyEntry,
  type TarpitPolicyEntry,
} from '../anchor/gen/anchor/v1/node';
import type { AdminNodeClient } from '../observability/admin-node.client';
import { AdminNodeService } from '../observability/admin-node.service';
import { PrometheusClient } from '../observability/prometheus.client';
import { nodesMatcher } from '../observability/promql';
import { ANCHOR_ID } from '../conflux-node/conflux-node.manifest';
import {
  DEFENSE_POLICY_KINDS,
  hasCanaryDnsEntry,
} from '../policies/policy-wire';
import type {
  ListDefenceCatchesQueryDto,
  ListDefenceProtectionsQueryDto,
} from './defence.dto';

export type DefenceMechanism =
  | 'canary'
  | 'tarpit'
  | 'mirage'
  | 'host-defense'
  | 'redirect'
  | 'freeze-egress';

export type DefenceBindingSource = 'guardian' | 'cli';
export type DefenceCliScope = 'host' | 'overlay';
export type DefenceLayer = 'active' | 'host';

export interface NodeHostDefenseMetrics {
  bindings: number;
  activeConnections: number;
  hitsTotal: number;
}

export interface DefenceCatch {
  id: string;
  at: string;
  nodeId: string;
  nodeName: string;
  realmId: string;
  mechanism: DefenceMechanism;
  severity: 'critical' | 'high' | 'medium';
  sourceAddr: string;
  dst: string;
  proto: string;
  summary: string;
  detail: string;
  actionTaken: string;
  findingId: string | null;
  stage: string;
  reason: string | null;
  ruleId: string | null;
  count: number;
  probeDetail: string | null;
  payloadSample: string | null;
}

export interface DefenceBinding {
  id: string;
  nodeId: string;
  nodeName: string;
  realmId: string;
  kind: DefenceMechanism;
  title: string;
  source: DefenceBindingSource;
  layer: DefenceLayer;
  scope: 'realm' | 'node';
  managed: boolean;
  bindingId?: string;
  ruleIds?: string[];
  cliScope?: DefenceCliScope;
  cliInspectCmd?: string;
  cliRemoveCmd?: string;
  status: 'active' | 'expiring';
  target: string;
  config: { k: string; v: string }[];
  notAfter: string | null;
  ttlLabel: string;
  ttlPct: number;
  catches24h: number;
  lastSeenAt?: string | null;
  activeConnections?: number;
  cliBindingCount?: number;
}

export interface DefenceOverview {
  bindings: DefenceBinding[];
  catches: DefenceCatch[];
  totalCatches24h: number;
  catchesByNode24h: Record<string, number>;
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics>;
}

export interface DefenceCatchesResponse {
  catches: DefenceCatch[];
}

export interface DefenceProtectionsPage {
  items: DefenceBinding[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    all: number;
    guardian: number;
    cli: number;
  };
  layerCounts: {
    active: number;
    host: number;
  };
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics>;
}

const HOST_DEFENSE_METRICS = {
  bindings: 'anchor_host_defense_bindings',
  activeConnections: 'anchor_host_defense_active_connections',
  hitsTotal: 'anchor_host_defense_hits_total',
} as const;
const HOST_DEFENSE_METRIC_NAMES = Object.values(HOST_DEFENSE_METRICS).join('|');

/**
 * Active-defense refusal reasons emitted under `stage = 'policy'` in
 * `anchor/refusals.go` (`IsActiveDefenseRefusal`).
 */
export const ACTIVE_DEFENSE_POLICY_REASONS = [
  'canary',
  'tarpit',
  'mirage',
  'freeze-egress',
  'redirect',
  'redirect-fallback-drop',
  'redirect-fallback-decoy',
  'redirect-fallback-tarpit',
  'dns-canary',
] as const;

const DAY_MS = 86_400_000;
const EXPIRING_SOON_MS = 30 * 60_000;
const MAX_CATCHES = 100;
const DEFAULT_CATCHES_LIMIT = 50;
const WIRE_LIST_TIMEOUT_MS = 3_000;

type OverlayWireKind =
  'canary' | 'tarpit' | 'mirage' | 'freeze-egress' | 'redirect' | 'dns-canary';

export interface LiveWireDefenseEntry {
  realmId: string;
  kind: Exclude<DefenceMechanism, 'host-defense'>;
  wireKind: OverlayWireKind;
  targetKey: string;
  issuer: string;
  since: Date | null;
  notAfter: Date | null;
  spec: Record<string, unknown>;
  title?: string;
  targetOverride?: string;
  configOverride?: { k: string; v: string }[];
  ruleIds: string[];
}

interface PolicyInput {
  id: string;
  realmId: string;
  kind: RealmPolicyKind;
  name: string;
  targetKey: string;
  targetNodeId: string | null;
  spec: Record<string, unknown>;
  notAfter: Date | null;
  createdAt: Date;
}

interface NodeInput {
  id: string;
  realmId: string;
  name: string;
  anchorId?: string;
  status?: string;
}

interface KnownNodeRef {
  id: string;
  realmId: string;
  anchorId?: string;
}

interface RefusalInput {
  id: number;
  realmId: string;
  nodeId: string;
  peer: string | null;
  stage: string;
  reason: string | null;
  sourceAddress: string | null;
  destination: string | null;
  ruleId: string | null;
  probeDetail?: string | null;
  payloadSample?: string | null;
  count: number;
  startTime: Date;
}

function asStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function asNumStr(value: unknown, fallback = ''): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : asStr(value, fallback);
}

function formatTtl(
  notAfter: Date | null,
  createdAt: Date,
  now: Date,
): { label: string; pct: number; expiring: boolean } {
  if (!notAfter) {
    return { label: 'Persistent', pct: 100, expiring: false };
  }
  const remaining = notAfter.getTime() - now.getTime();
  if (remaining <= 0) {
    return { label: 'Expired', pct: 0, expiring: true };
  }
  const total = Math.max(1, notAfter.getTime() - createdAt.getTime());
  const pct = Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
  const totalMins = Math.ceil(remaining / 60_000);
  const label =
    totalMins < 60
      ? `Ends in ${totalMins}m`
      : totalMins < 1440
        ? `Ends in ${Math.floor(totalMins / 60)}h ${totalMins % 60}m`
        : `Ends in ${Math.floor(totalMins / 1440)}d`;
  return { label, pct, expiring: remaining <= EXPIRING_SOON_MS };
}

function buildConfigRows(
  kind: DefenceMechanism,
  spec: Record<string, unknown>,
): { target: string; config: { k: string; v: string }[] } {
  switch (kind) {
    case 'tarpit': {
      const portMin = asNumStr(spec.portMin);
      const portMax = asNumStr(spec.portMax);
      const portRange =
        portMin && portMax && portMin !== portMax
          ? `${portMin}-${portMax}`
          : portMin || 'any';
      const target = `${asStr(spec.dstPrefix, '0.0.0.0/0')}:${portRange}`;
      const rows: { k: string; v: string }[] = [];
      if (spec.mode) rows.push({ k: 'Mode', v: asStr(spec.mode) });
      if (spec.banner) rows.push({ k: 'Banner', v: asStr(spec.banner) });
      const trickle = asNumStr(spec.trickleIntervalMs);
      if (trickle) rows.push({ k: 'Trickle', v: `${trickle} ms` });
      const windowSize = asNumStr(spec.windowSize);
      if (windowSize) rows.push({ k: 'Window', v: `${windowSize} bytes` });
      const jitter = asNumStr(spec.jitterPct);
      if (jitter) rows.push({ k: 'Jitter', v: `${jitter}%` });
      return { target, config: rows };
    }
    case 'mirage': {
      const prefixes = Array.isArray(spec.prefixes)
        ? spec.prefixes.map(String)
        : [];
      const ports = Array.isArray(spec.ports) ? spec.ports.map(String) : [];
      const rows: { k: string; v: string }[] = [];
      if (spec.personaMix) {
        rows.push({ k: 'Personas', v: asStr(spec.personaMix) });
      }
      const density = asNumStr(spec.densityPct);
      if (density) rows.push({ k: 'Density', v: `${density}%` });
      if (ports.length) rows.push({ k: 'Open ports', v: ports.join(', ') });
      if (spec.dnsZone) rows.push({ k: 'DNS zone', v: asStr(spec.dnsZone) });
      return { target: prefixes.join(', ') || 'Realm-wide', config: rows };
    }
    case 'canary': {
      const rules = Array.isArray(spec.rules)
        ? (spec.rules as Record<string, unknown>[])
        : [];
      const first = rules[0];
      const target = first
        ? `${asStr(first.dstPrefix, 'decoy')}:${asNumStr(first.portMin, 'any')}`
        : 'Canary rule set';
      const rows: { k: string; v: string }[] = [
        { k: 'Rules', v: String(rules.length) },
      ];
      if (first?.action) rows.push({ k: 'Action', v: asStr(first.action) });
      if (first?.autoQuarantine !== undefined) {
        rows.push({
          k: 'Auto-quarantine',
          v: first.autoQuarantine
            ? `Yes · ${asNumStr(first.autoQuarantineTtlSec, '3600')} s`
            : 'Alert only',
        });
      }
      return { target, config: rows };
    }
    case 'freeze-egress': {
      const allowed = Array.isArray(spec.allowPrefixes)
        ? spec.allowPrefixes.map(String)
        : [];
      return {
        target: 'Egress frozen',
        config: [
          { k: 'Reason', v: asStr(spec.reason, 'Containment') },
          { k: 'ICMP reply', v: spec.sendIcmp ? 'Enabled' : 'Silent drop' },
          { k: 'Allowlist', v: allowed.length ? allowed.join(', ') : 'None' },
        ],
      };
    }
    case 'redirect': {
      const rules = Array.isArray(spec.rules)
        ? (spec.rules as Record<string, unknown>[])
        : [];
      const first = rules[0];
      return {
        target: first
          ? asStr(first.dstPrefix, 'Redirect rule')
          : asStr(spec.dstPrefix, 'Redirect rule'),
        config: [
          {
            k: 'Honeypot port',
            v: asNumStr(first?.honeypotPort ?? spec.honeypotPort, '—'),
          },
          { k: 'Fallback', v: asStr(first?.fallback ?? spec.fallback, 'drop') },
        ],
      };
    }
    case 'host-defense':
      return { target: 'Host underlay', config: [] };
  }
}

function mechanismOfHostDefenseReason(reason: string | null): DefenceMechanism {
  switch (reason) {
    case 'host-canary':
      return 'canary';
    case 'host-tarpit':
      return 'tarpit';
    case 'host-mirage':
      return 'mirage';
    case 'host-redirect':
      return 'redirect';
    default:
      return 'host-defense';
  }
}

function mechanismOfRefusal(
  row: Pick<RefusalInput, 'stage' | 'reason' | 'ruleId' | 'realmId'>,
  ruleKinds: Map<string, DefenceMechanism>,
): DefenceMechanism {
  if (row.stage === 'host_defense') {
    return mechanismOfHostDefenseReason(row.reason);
  }
  switch (row.reason) {
    case 'canary':
    case 'dns-canary':
    case 'host-canary':
      return 'canary';
    // `redirect-fallback-tarpit` displays the active tarpit fallback while hit attribution maps redirect-fallback-* back to 'redirect'.
    case 'tarpit':
    case 'host-tarpit':
    case 'redirect-fallback-tarpit':
      return 'tarpit';
    case 'mirage':
    case 'host-mirage':
      return 'mirage';
    case 'freeze-egress':
      return 'freeze-egress';
    case 'redirect':
    case 'host-redirect':
    case 'redirect-fallback-drop':
    case 'redirect-fallback-decoy':
      return 'redirect';
  }
  if (row.ruleId) {
    const match = ruleKinds.get(`${row.realmId}:${row.ruleId}`);
    if (match) return match;
  }
  return 'host-defense';
}

function severityOf(mechanism: DefenceMechanism): DefenceCatch['severity'] {
  if (mechanism === 'canary' || mechanism === 'freeze-egress') {
    return 'critical';
  }
  if (mechanism === 'tarpit' || mechanism === 'mirage') return 'high';
  return 'medium';
}

function actionOf(mechanism: DefenceMechanism, reason: string | null): string {
  if (reason) return reason;
  switch (mechanism) {
    case 'canary':
      return 'Alert raised';
    case 'tarpit':
      return 'Held & stalled';
    case 'mirage':
      return 'Captured & logged';
    case 'freeze-egress':
      return 'Egress blocked';
    case 'redirect':
      return 'Redirected';
    case 'host-defense':
      return 'Blocked + alert';
  }
}

interface RuleMaps {
  ruleKinds: Map<string, DefenceMechanism>;
  ruleOwners: Map<string, string>;
  guardianFallbackKeys: Set<string>;
}

function collectPolicyRuleIds(spec: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  if (typeof spec.id === 'string' && spec.id) ids.add(spec.id);
  if (Array.isArray(spec.rules)) {
    for (const r of spec.rules as Record<string, unknown>[]) {
      if (typeof r?.id === 'string' && r.id) ids.add(r.id);
    }
  }
  return [...ids];
}

function buildRuleMaps(policies: readonly PolicyInput[]): RuleMaps {
  const ruleKinds = new Map<string, DefenceMechanism>();
  const ruleOwners = new Map<string, string>();
  const guardianFallbackKeys = new Set<string>();
  const register = (p: PolicyInput, id: string) => {
    const kind = p.kind as DefenceMechanism;
    const kindKey = `${p.realmId}:${id}`;
    if (!ruleKinds.has(kindKey)) ruleKinds.set(kindKey, kind);
    // Canary runs on the reporting node (deleted-node rows keep targetKey with
    // targetNodeId = null via ON DELETE SET NULL; skip them so they never shadow
    // realm-wide canaries). Non-canary active-defense runs on peers keyed by the
    // suspect AnchorID (targetKey).
    let ownerKey: string;
    if (kind === 'canary') {
      const scope = !p.targetKey ? '' : p.targetNodeId;
      if (scope === null) return;
      ownerKey = `${p.realmId}:canary:${scope}:${id}`;
    } else {
      if (!p.targetKey) return;
      ownerKey = `${p.realmId}:${kind}:${p.targetKey.toLowerCase()}:${id}`;
    }
    if (!ruleOwners.has(ownerKey)) ruleOwners.set(ownerKey, p.id);
  };
  // `policies` arrives newest-first; keep the first entry on collision.
  for (const p of policies) {
    if (p.kind === 'canary') {
      if (!p.targetKey) {
        guardianFallbackKeys.add(`${p.realmId}:canary:`);
      } else if (p.targetNodeId) {
        guardianFallbackKeys.add(`${p.realmId}:canary:${p.targetNodeId}`);
      }
    } else if (p.targetKey) {
      guardianFallbackKeys.add(
        `${p.realmId}:${p.kind}:${p.targetKey.toLowerCase()}`,
      );
    }
    if (typeof p.spec.id === 'string' && p.spec.id) register(p, p.spec.id);
    if (Array.isArray(p.spec.rules)) {
      for (const r of p.spec.rules as Record<string, unknown>[]) {
        if (typeof r?.id === 'string' && r.id) register(p, r.id);
      }
    }
  }
  return { ruleKinds, ruleOwners, guardianFallbackKeys };
}

interface RefusalCountRow {
  realmId: string;
  nodeId: string;
  peer: string | null;
  stage: string;
  reason: string | null;
  ruleId: string | null;
  count: number;
  destination?: string | null;
  lastSeenAt?: Date | string | null;
}

interface CliBindingAccum {
  realmId: string;
  nodeId: string;
  ruleId: string;
  reason: string | null;
  destination: string | null;
  lastSeenAtMs: number;
  catches24h: number;
}

interface UnmatchedPolicyAccum {
  realmId: string;
  mechanism: DefenceMechanism;
  nodeId: string;
  peer: string | null;
  ruleId: string | null;
  reason: string | null;
  destination: string | null;
  lastSeenAtMs: number;
  catches24h: number;
}

interface AggregatedRefusalCounts {
  byPolicyId: ReadonlyMap<string, number>;
  byScopeAndKind: ReadonlyMap<string, number>;
  byNode: ReadonlyMap<string, number>;
  cliBindings: readonly CliBindingAccum[];
  unmatchedPolicyCatches: readonly UnmatchedPolicyAccum[];
  total: number;
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  return value instanceof Date ? value.getTime() : Date.parse(value) || 0;
}

function nanosToDate(nanos: bigint | number | null | undefined): Date | null {
  if (nanos === null || nanos === undefined) return null;
  const big = typeof nanos === 'bigint' ? nanos : BigInt(Math.trunc(nanos));
  if (big <= 0n) return null;
  return new Date(Number(big / 1_000_000n));
}

function canaryActionName(action: CanaryAction): string {
  switch (action) {
    case CanaryAction.CANARY_ACTION_BLACKHOLE:
      return 'blackhole';
    case CanaryAction.CANARY_ACTION_BANNER:
      return 'banner';
    case CanaryAction.CANARY_ACTION_INTERACTIVE:
      return 'interactive';
    case CanaryAction.CANARY_ACTION_TARPIT:
      return 'tarpit';
    default:
      return 'unspecified';
  }
}

function tarpitModeName(mode: TarpitMode): string {
  switch (mode) {
    case TarpitMode.TARPIT_MODE_AUTO:
      return 'auto';
    case TarpitMode.TARPIT_MODE_LABREA:
      return 'labrea';
    case TarpitMode.TARPIT_MODE_TRICKLE:
      return 'trickle';
    case TarpitMode.TARPIT_MODE_HYBRID:
      return 'hybrid';
    default:
      return '';
  }
}

function miragePersonaName(mix: MiragePersonaMix): string {
  switch (mix) {
    case MiragePersonaMix.MIRAGE_PERSONA_MIX_MIXED:
      return 'mixed';
    case MiragePersonaMix.MIRAGE_PERSONA_MIX_LINUX:
      return 'linux';
    case MiragePersonaMix.MIRAGE_PERSONA_MIX_WINDOWS:
      return 'windows';
    default:
      return '';
  }
}

function redirectFallbackName(fallback: RedirectFallback): string {
  switch (fallback) {
    case RedirectFallback.REDIRECT_FALLBACK_DROP:
      return 'drop';
    case RedirectFallback.REDIRECT_FALLBACK_DECOY:
      return 'decoy';
    case RedirectFallback.REDIRECT_FALLBACK_TARPIT:
      return 'tarpit';
    default:
      return 'drop';
  }
}

/** Matches `anchor`'s `hostdefensespec.ValidateID`. */
const HOST_DEFENSE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function overlayCliCommands(
  wireKind: OverlayWireKind,
  kind: DefenceMechanism,
  targetKey: string,
): { inspect: string; remove?: string } {
  const key = targetKey.trim();
  const validKey = key && ANCHOR_ID.test(key) ? key : '';
  if (wireKind === 'canary') {
    return {
      inspect: 'conflux canary',
      remove: !key
        ? 'conflux canary -delete'
        : validKey
          ? `conflux canary -delete -target ${validKey}`
          : undefined,
    };
  }
  if (wireKind === 'dns-canary') {
    return {
      inspect: 'conflux dns',
      remove: !key
        ? 'conflux dns -delete'
        : validKey
          ? `conflux dns -delete -target ${validKey}`
          : undefined,
    };
  }
  return {
    inspect: `conflux active-defense -kind ${kind}`,
    remove: validKey
      ? `conflux active-defense -delete -kind ${kind} -suspect ${validKey}`
      : undefined,
  };
}

function mapWireEntries(
  realmId: string,
  now: Date,
  canaries: readonly CanaryPolicyEntry[],
  tarpits: readonly TarpitPolicyEntry[],
  mirages: readonly MiragePolicyEntry[],
  freezes: readonly FreezeEgressPolicyEntry[],
  redirects: readonly RedirectPolicyEntry[],
  dnsPolicies: readonly DNSPolicyEntry[],
): LiveWireDefenseEntry[] {
  const out: LiveWireDefenseEntry[] = [];
  const live = (notAfter: Date | null) =>
    !notAfter || notAfter.getTime() > now.getTime();

  for (const e of canaries) {
    const notAfter = nanosToDate(e.notAfterUnixNanos);
    if (!live(notAfter)) continue;
    const rules = (e.policy?.rules ?? []).map((r) => ({
      id: r.id,
      dstPrefix: r.dstPrefix,
      proto: r.proto,
      portMin: r.portMin,
      portMax: r.portMax,
      action: canaryActionName(r.action),
      banner: r.banner,
      autoQuarantine: r.autoQuarantine,
      autoQuarantineTtlSec: r.autoQuarantineTtlSec,
    }));
    out.push({
      realmId,
      kind: 'canary',
      wireKind: 'canary',
      targetKey: e.target.trim(),
      issuer: e.issuer.trim(),
      since: nanosToDate(e.sinceUnixNanos),
      notAfter,
      spec: { rules },
      ruleIds: rules.map((r) => r.id).filter(Boolean),
    });
  }

  for (const e of tarpits) {
    const notAfter = nanosToDate(e.notAfterUnixNanos);
    if (!live(notAfter)) continue;
    const p = e.policy;
    const spec: Record<string, unknown> = p
      ? {
          id: p.id,
          dstPrefix: p.dstPrefix,
          portMin: p.portMin,
          portMax: p.portMax,
          windowSize: p.windowSize,
          banner: p.banner,
          trickleIntervalMs: p.trickleIntervalMs,
          mode: tarpitModeName(p.mode),
          jitterPct: p.jitterPct,
        }
      : {};
    out.push({
      realmId,
      kind: 'tarpit',
      wireKind: 'tarpit',
      targetKey: e.suspect.trim(),
      issuer: e.issuer.trim(),
      since: nanosToDate(e.sinceUnixNanos),
      notAfter,
      spec,
      ruleIds: p?.id ? [p.id] : [],
    });
  }

  for (const e of mirages) {
    const notAfter = nanosToDate(e.notAfterUnixNanos);
    if (!live(notAfter)) continue;
    const p = e.policy;
    const spec: Record<string, unknown> = p
      ? {
          id: p.id,
          prefixes: p.prefixes,
          ports: p.ports,
          banners: p.banners,
          densityPct: p.densityPct,
          personaMix: miragePersonaName(p.personaMix),
          dnsZone: p.dnsZone,
        }
      : {};
    out.push({
      realmId,
      kind: 'mirage',
      wireKind: 'mirage',
      targetKey: e.suspect.trim(),
      issuer: e.issuer.trim(),
      since: nanosToDate(e.sinceUnixNanos),
      notAfter,
      spec,
      ruleIds: p?.id ? [p.id] : [],
    });
  }

  for (const e of freezes) {
    const notAfter = nanosToDate(e.notAfterUnixNanos);
    if (!live(notAfter)) continue;
    const p = e.policy;
    const spec: Record<string, unknown> = p
      ? {
          id: p.id,
          reason: p.reason,
          sendIcmp: p.sendIcmp,
          allowPrefixes: p.allowPrefixes,
        }
      : {};
    out.push({
      realmId,
      kind: 'freeze-egress',
      wireKind: 'freeze-egress',
      targetKey: e.suspect.trim(),
      issuer: e.issuer.trim(),
      since: nanosToDate(e.sinceUnixNanos),
      notAfter,
      spec,
      ruleIds: p?.id ? [p.id] : [],
    });
  }

  for (const e of redirects) {
    const notAfter = nanosToDate(e.notAfterUnixNanos);
    if (!live(notAfter)) continue;
    const p = e.policy;
    const rules = (p?.rules ?? []).map((r) => ({
      id: r.id,
      dstPrefix: r.dstPrefix,
      proto: r.proto,
      portMin: r.portMin,
      portMax: r.portMax,
      honeypotAddr: r.honeypotAddr,
      honeypotPort: r.honeypotPort,
      fallback: redirectFallbackName(r.fallback),
    }));
    out.push({
      realmId,
      kind: 'redirect',
      wireKind: 'redirect',
      targetKey: e.suspect.trim(),
      issuer: e.issuer.trim(),
      since: nanosToDate(e.sinceUnixNanos),
      notAfter,
      spec: { id: p?.id ?? '', rules },
      ruleIds: [p?.id ?? '', ...rules.map((r) => r.id)].filter(Boolean),
    });
  }

  for (const e of dnsPolicies) {
    const notAfter = nanosToDate(e.notAfterUnixNanos);
    if (!live(notAfter)) continue;
    const p = e.policy;
    if (!p) continue;
    const canaryRecords = p.records.filter((r) => r.canary);
    const canarySinkholes = p.sinkholes.filter((s) => s.canary);
    if (canaryRecords.length === 0 && canarySinkholes.length === 0) continue;
    const names = [
      ...canaryRecords.map((r) => r.name),
      ...canarySinkholes.map((s) => s.domain),
    ].filter(Boolean);
    const configOverride: { k: string; v: string }[] = [
      { k: 'Policy ID', v: p.id || 'dns' },
      { k: 'Canary records', v: String(canaryRecords.length) },
      { k: 'Canary sinkholes', v: String(canarySinkholes.length) },
    ];
    out.push({
      realmId,
      kind: 'canary',
      wireKind: 'dns-canary',
      targetKey: e.target.trim(),
      issuer: e.issuer.trim(),
      since: nanosToDate(e.sinceUnixNanos),
      notAfter,
      spec: { id: p.id },
      title: p.id ? `DNS canary (${p.id})` : 'DNS canary',
      targetOverride: names.join(', ') || 'DNS canary',
      configOverride,
      ruleIds: [
        ...canaryRecords.map((r) => r.name),
        ...canarySinkholes.map((s) => s.id.trim()),
      ].filter(Boolean),
    });
  }

  return out;
}

function canaryDnsRuleIds(spec: unknown): string[] {
  if (!spec || typeof spec !== 'object') return [];
  const s = spec as Record<string, unknown>;
  const records = Array.isArray(s.records) ? s.records : [];
  const sinkholes = Array.isArray(s.sinkholes) ? s.sinkholes : [];
  const ids: string[] = [];
  for (const r of records) {
    if (
      r &&
      typeof r === 'object' &&
      (r as Record<string, unknown>).canary === true &&
      typeof (r as Record<string, unknown>).name === 'string'
    ) {
      const name = (r as Record<string, unknown>).name as string;
      if (name) ids.push(name);
    }
  }
  for (const sh of sinkholes) {
    if (
      sh &&
      typeof sh === 'object' &&
      (sh as Record<string, unknown>).canary === true &&
      typeof (sh as Record<string, unknown>).id === 'string'
    ) {
      const id = ((sh as Record<string, unknown>).id as string).trim();
      if (id) ids.push(id);
    }
  }
  return ids;
}

function isGuardianOwnedDnsCanary(
  u: Pick<UnmatchedPolicyAccum, 'realmId' | 'peer' | 'reason'>,
  guardianDnsKeys: ReadonlySet<string>,
): boolean {
  if (u.reason !== 'dns-canary') return false;
  const peerKey = u.peer?.toLowerCase() ?? '';
  return (
    guardianDnsKeys.has(`${u.realmId}:dns-canary:`) ||
    (Boolean(peerKey) &&
      guardianDnsKeys.has(`${u.realmId}:dns-canary:${peerKey}`))
  );
}

function isGuardianOwnedDnsCanaryRule(
  u: Pick<UnmatchedPolicyAccum, 'realmId' | 'peer' | 'reason' | 'ruleId'>,
  guardianDnsKeys: ReadonlySet<string>,
  guardianDnsRuleIds: ReadonlySet<string>,
): boolean {
  if (u.reason !== 'dns-canary') return false;
  if (!u.ruleId) return isGuardianOwnedDnsCanary(u, guardianDnsKeys);
  const peerKey = u.peer?.toLowerCase() ?? '';
  return (
    guardianDnsRuleIds.has(`${u.realmId}:dns-canary::${u.ruleId}`) ||
    (Boolean(peerKey) &&
      guardianDnsRuleIds.has(`${u.realmId}:dns-canary:${peerKey}:${u.ruleId}`))
  );
}

function mergeRefusalAccum(
  existing: {
    catches24h: number;
    lastSeenAtMs: number;
    reason: string | null;
    destination: string | null;
  },
  row: Pick<RefusalCountRow, 'reason' | 'destination'>,
  count: number,
  rowTs: number,
): void {
  existing.catches24h += count;
  if (rowTs >= existing.lastSeenAtMs) {
    existing.lastSeenAtMs = rowTs;
    if (row.reason) existing.reason = row.reason;
    if (row.destination) existing.destination = row.destination;
  } else {
    if (!existing.reason && row.reason) existing.reason = row.reason;
    if (!existing.destination && row.destination) {
      existing.destination = row.destination;
    }
  }
}

function aggregateRefusalCounts(
  rows: readonly RefusalCountRow[],
  maps: RuleMaps,
): AggregatedRefusalCounts {
  const byPolicyId = new Map<string, number>();
  const byScopeAndKind = new Map<string, number>();
  const byNode = new Map<string, number>();
  const cliMap = new Map<string, CliBindingAccum>();
  const unmatchedMap = new Map<string, UnmatchedPolicyAccum>();
  let total = 0;

  const recordUnmatched = (
    row: RefusalCountRow,
    mech: DefenceMechanism,
    count: number,
  ) => {
    const ruleId = row.ruleId?.trim() || null;
    const peer = row.peer?.trim() || null;
    const isDnsCanary = row.reason === 'dns-canary';
    const bucketKind = isDnsCanary ? 'dns-canary' : mech;
    const targetKey = isDnsCanary
      ? (peer?.toLowerCase() ?? row.nodeId)
      : mech === 'canary'
        ? row.nodeId
        : (peer?.toLowerCase() ?? row.nodeId);
    const key = `${row.realmId}:${bucketKind}:${targetKey}:${ruleId ?? ''}`;
    const rowTs = toTimestampMs(row.lastSeenAt);
    const existing = unmatchedMap.get(key);
    if (existing) {
      mergeRefusalAccum(existing, row, count, rowTs);
    } else {
      unmatchedMap.set(key, {
        realmId: row.realmId,
        mechanism: mech,
        nodeId: row.nodeId,
        peer,
        ruleId,
        reason: row.reason ?? null,
        destination: row.destination ?? null,
        lastSeenAtMs: rowTs,
        catches24h: count,
      });
    }
  };

  for (const row of rows) {
    const mechanism = mechanismOfRefusal(row, maps.ruleKinds);
    const count = Number(row.count ?? 0);
    if (row.stage === 'host_defense') {
      const ruleId = row.ruleId?.trim();
      if (ruleId) {
        const key = `${row.realmId}:${row.nodeId}:${ruleId}`;
        const rowTs = toTimestampMs(row.lastSeenAt);
        const existing = cliMap.get(key);
        if (existing) {
          mergeRefusalAccum(existing, row, count, rowTs);
        } else {
          cliMap.set(key, {
            realmId: row.realmId,
            nodeId: row.nodeId,
            ruleId,
            reason: row.reason ?? null,
            destination: row.destination ?? null,
            lastSeenAtMs: rowTs,
            catches24h: count,
          });
        }
      }
    } else {
      const ownerMech = row.reason?.startsWith('redirect-fallback-')
        ? 'redirect'
        : mechanism;
      if (row.ruleId) {
        const ownerId =
          row.reason === 'dns-canary'
            ? undefined
            : ownerMech === 'canary'
              ? (maps.ruleOwners.get(
                  `${row.realmId}:canary:${row.nodeId}:${row.ruleId}`,
                ) ??
                maps.ruleOwners.get(`${row.realmId}:canary::${row.ruleId}`))
              : row.peer
                ? maps.ruleOwners.get(
                    `${row.realmId}:${ownerMech}:${row.peer.toLowerCase()}:${row.ruleId}`,
                  )
                : undefined;
        if (ownerId) {
          byPolicyId.set(ownerId, (byPolicyId.get(ownerId) ?? 0) + count);
        } else {
          recordUnmatched(row, ownerMech, count);
        }
      } else if (ownerMech === 'canary' && row.reason !== 'dns-canary') {
        const nk = `${row.realmId}:canary:${row.nodeId}`;
        const rk = `${row.realmId}:canary:`;
        if (maps.guardianFallbackKeys.has(nk)) {
          byScopeAndKind.set(nk, (byScopeAndKind.get(nk) ?? 0) + count);
        } else if (maps.guardianFallbackKeys.has(rk)) {
          byScopeAndKind.set(rk, (byScopeAndKind.get(rk) ?? 0) + count);
        } else {
          recordUnmatched(row, ownerMech, count);
        }
      } else if (row.peer) {
        const pk = `${row.realmId}:${ownerMech}:${row.peer.toLowerCase()}`;
        byScopeAndKind.set(pk, (byScopeAndKind.get(pk) ?? 0) + count);
        if (!maps.guardianFallbackKeys.has(pk)) {
          recordUnmatched(row, ownerMech, count);
        }
      }
    }
    byNode.set(row.nodeId, (byNode.get(row.nodeId) ?? 0) + count);
    total += count;
  }
  return {
    byPolicyId,
    byScopeAndKind,
    byNode,
    cliBindings: [...cliMap.values()],
    unmatchedPolicyCatches: [...unmatchedMap.values()],
    total,
  };
}

export function buildDefenceBindings(
  policies: readonly PolicyInput[],
  nodeRows: readonly NodeInput[],
  counts: AggregatedRefusalCounts,
  now = new Date(),
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics> = {},
  liveWireEntries: readonly LiveWireDefenseEntry[] = [],
  guardianDnsKeys: ReadonlySet<string> = new Set(),
  dnsOwnershipKnown = true,
  guardianDnsRuleIds: ReadonlySet<string> = new Set(),
  revokedNodes: readonly KnownNodeRef[] = [],
): DefenceBinding[] {
  const nodeById = new Map(nodeRows.map((n) => [n.id, n]));
  const nodeByAnchorId = new Map<string, NodeInput>();
  const allNodeById = new Map<string, KnownNodeRef>();
  const allNodeByAnchorId = new Map<string, KnownNodeRef>();
  for (const n of nodeRows) {
    allNodeById.set(n.id, n);
    if (n.anchorId) {
      const key = n.anchorId.toLowerCase();
      nodeByAnchorId.set(key, n);
      allNodeByAnchorId.set(key, n);
    }
  }
  for (const n of revokedNodes) {
    if (!allNodeById.has(n.id)) allNodeById.set(n.id, n);
    if (n.anchorId) {
      const key = n.anchorId.toLowerCase();
      if (!allNodeByAnchorId.has(key)) allNodeByAnchorId.set(key, n);
    }
  }

  const guardianKeys = new Set<string>(guardianDnsKeys);
  for (const p of policies) {
    guardianKeys.add(`${p.realmId}:${p.kind}:${p.targetKey.toLowerCase()}`);
  }

  const guardianBindings: DefenceBinding[] = policies.map((p) => {
    const kind = p.kind as DefenceMechanism;
    const node = p.targetNodeId ? nodeById.get(p.targetNodeId) : undefined;
    const ttl = formatTtl(p.notAfter, p.createdAt, now);
    const { target, config } = buildConfigRows(kind, p.spec);
    const fallbackKey =
      kind === 'canary'
        ? !p.targetKey
          ? `${p.realmId}:canary:`
          : node
            ? `${p.realmId}:canary:${node.id}`
            : null
        : p.targetKey
          ? `${p.realmId}:${kind}:${p.targetKey.toLowerCase()}`
          : null;
    const catches24h =
      (counts.byPolicyId.get(p.id) ?? 0) +
      (fallbackKey ? (counts.byScopeAndKind.get(fallbackKey) ?? 0) : 0);
    const ruleIds = collectPolicyRuleIds(p.spec);
    return {
      id: p.id,
      nodeId: node?.id ?? '',
      nodeName:
        node?.name ?? (p.targetKey ? p.targetKey.slice(0, 12) : 'Realm-wide'),
      realmId: p.realmId,
      kind,
      title: p.name,
      source: 'guardian',
      layer: 'active',
      scope: p.targetKey ? 'node' : 'realm',
      managed: true,
      ...(ruleIds.length > 0 ? { ruleIds } : {}),
      status: ttl.expiring ? 'expiring' : 'active',
      target,
      config,
      notAfter: p.notAfter ? p.notAfter.toISOString() : null,
      ttlLabel: ttl.label,
      ttlPct: ttl.pct,
      catches24h,
    };
  });

  // Deduplicate live wire entries against active Guardian policies, and consume matching unmatched catches.
  // Known-node entries (active or revoked) (0) consume catches ahead of unresolved-target (1) and realm-wide (2).
  const unmatched = counts.unmatchedPolicyCatches;
  const consumedUnmatched = new Set<number>();
  const overlayBindings: DefenceBinding[] = [];
  const wirePriority = (e: LiveWireDefenseEntry): number => {
    if (!e.targetKey) return 2;
    return allNodeByAnchorId.has(e.targetKey.toLowerCase()) ? 0 : 1;
  };
  const orderedWire = [...liveWireEntries].sort(
    (a, b) => wirePriority(a) - wirePriority(b),
  );
  for (const e of orderedWire) {
    const dedupeKey = `${e.realmId}:${e.wireKind}:${e.targetKey.toLowerCase()}`;
    if (guardianKeys.has(dedupeKey)) continue;
    const node = e.targetKey
      ? nodeByAnchorId.get(e.targetKey.toLowerCase())
      : undefined;
    const knownNode = e.targetKey
      ? allNodeByAnchorId.get(e.targetKey.toLowerCase())
      : undefined;
    const ttl = formatTtl(e.notAfter, e.since ?? now, now);
    const built = buildConfigRows(e.kind, e.spec);
    const cmds = overlayCliCommands(e.wireKind, e.kind, e.targetKey);
    const targetKeyLower = e.targetKey.toLowerCase();
    const ruleIdSet = new Set(e.ruleIds);
    let catches24h = 0;
    let lastSeenAtMs = 0;
    unmatched.forEach((u, idx) => {
      if (consumedUnmatched.has(idx)) return;
      if (u.realmId !== e.realmId) return;
      if (e.wireKind === 'dns-canary') {
        if (u.reason !== 'dns-canary') return;
        if (
          isGuardianOwnedDnsCanaryRule(u, guardianDnsKeys, guardianDnsRuleIds)
        ) {
          return;
        }
        const targetMatches =
          !targetKeyLower || u.peer?.toLowerCase() === targetKeyLower;
        if (!targetMatches) return;
      } else if (e.kind === 'canary') {
        if (u.mechanism !== 'canary' || u.reason === 'dns-canary') return;
        const targetMatches =
          !targetKeyLower ||
          (knownNode
            ? u.nodeId === knownNode.id
            : !allNodeById.has(u.nodeId) &&
              Boolean(u.ruleId && ruleIdSet.has(u.ruleId)));
        if (!targetMatches) return;
      } else {
        if (u.mechanism !== e.kind) return;
        if (!targetKeyLower || u.peer?.toLowerCase() !== targetKeyLower) {
          return;
        }
      }
      if (u.ruleId && !ruleIdSet.has(u.ruleId)) return;
      consumedUnmatched.add(idx);
      catches24h += u.catches24h;
      if (u.lastSeenAtMs > lastSeenAtMs) lastSeenAtMs = u.lastSeenAtMs;
    });
    const config: { k: string; v: string }[] = [
      ...(e.configOverride ?? built.config),
      { k: 'Source', v: 'Overlay CLI' },
    ];
    if (e.issuer) config.push({ k: 'Issuer', v: e.issuer.slice(0, 16) });
    const ruleLabel = e.ruleIds[0] || e.targetKey.slice(0, 12) || 'realm-wide';
    const title = e.title ?? `CLI ${e.kind.replace('-', ' ')} (${ruleLabel})`;
    overlayBindings.push({
      id: `cli-wire:${e.realmId}:${e.wireKind}:${e.targetKey || 'realm'}`,
      nodeId: node?.id ?? '',
      nodeName:
        node?.name ?? (e.targetKey ? e.targetKey.slice(0, 12) : 'Realm-wide'),
      realmId: e.realmId,
      kind: e.kind,
      title,
      source: 'cli',
      layer: 'active',
      scope: e.targetKey ? 'node' : 'realm',
      managed: false,
      bindingId: e.ruleIds[0] || e.targetKey || undefined,
      ...(e.ruleIds.length > 0 ? { ruleIds: [...new Set(e.ruleIds)] } : {}),
      cliScope: 'overlay',
      cliInspectCmd: cmds.inspect,
      ...(cmds.remove ? { cliRemoveCmd: cmds.remove } : {}),
      status: ttl.expiring ? 'expiring' : 'active',
      target: e.targetOverride ?? built.target,
      config,
      notAfter: e.notAfter ? e.notAfter.toISOString() : null,
      ttlLabel: ttl.label,
      ttlPct: ttl.pct,
      catches24h,
      lastSeenAt: lastSeenAtMs ? new Date(lastSeenAtMs).toISOString() : null,
    });
  }

  // Fallback: surface unmatched stage='policy' catches when the admin node was offline or the CLI rule expired within 24h.
  unmatched.forEach((u, idx) => {
    if (consumedUnmatched.has(idx)) return;
    // Fail closed if Guardian DNS ownership could not be queried, and never
    // misclassify hits from a Guardian-owned `kind = 'dns'` canary policy as CLI.
    if (
      u.reason === 'dns-canary' &&
      (!dnsOwnershipKnown || isGuardianOwnedDnsCanary(u, guardianDnsKeys))
    ) {
      return;
    }
    const wireKind: OverlayWireKind =
      u.reason === 'dns-canary'
        ? 'dns-canary'
        : u.mechanism === 'host-defense'
          ? 'canary'
          : u.mechanism;
    const kind: DefenceMechanism =
      u.mechanism === 'host-defense' ? 'canary' : u.mechanism;
    const isDnsCanary = u.reason === 'dns-canary';
    const targetNode =
      isDnsCanary || kind !== 'canary'
        ? u.peer
          ? nodeByAnchorId.get(u.peer.toLowerCase())
          : undefined
        : nodeById.get(u.nodeId);
    const targetKey =
      isDnsCanary || kind !== 'canary'
        ? (u.peer ?? '')
        : (targetNode?.anchorId ?? '');
    const cmds = overlayCliCommands(wireKind, kind, targetKey);
    // For observed-only canary/dns-canary hits, refusal_records cannot distinguish realm-wide vs
    // per-target policies, so omit the delete command and keep inspect-only.
    const safeRemoveCmd =
      wireKind === 'canary' || wireKind === 'dns-canary'
        ? undefined
        : cmds.remove;
    const ruleLabel =
      u.ruleId || u.peer?.slice(0, 12) || targetNode?.name || 'rule';
    overlayBindings.push({
      id: `cli-obs:${u.realmId}:${wireKind}:${targetKey || u.nodeId}:${u.ruleId ?? ''}`,
      nodeId:
        targetNode?.id ?? (kind === 'canary' && !isDnsCanary ? u.nodeId : ''),
      nodeName:
        targetNode?.name ??
        (kind === 'canary' && !isDnsCanary
          ? u.nodeId.slice(0, 12)
          : u.peer
            ? u.peer.slice(0, 12)
            : (nodeById.get(u.nodeId)?.name ?? u.nodeId.slice(0, 8))),
      realmId: u.realmId,
      kind,
      title: isDnsCanary
        ? `CLI DNS canary (${ruleLabel})`
        : `CLI ${kind.replace('-', ' ')} (${ruleLabel})`,
      source: 'cli',
      layer: 'active',
      scope: isDnsCanary ? (targetKey ? 'node' : 'realm') : 'node',
      managed: false,
      bindingId: u.ruleId ?? (targetKey || undefined),
      cliScope: 'overlay',
      cliInspectCmd: cmds.inspect,
      ...(safeRemoveCmd ? { cliRemoveCmd: safeRemoveCmd } : {}),
      status: 'active',
      target: u.destination ?? 'Overlay policy',
      config: [
        ...(u.ruleId ? [{ k: 'Rule ID', v: u.ruleId }] : []),
        ...(u.reason ? [{ k: 'Reason', v: u.reason }] : []),
        { k: 'Source', v: 'Observed via CLI' },
      ],
      notAfter: null,
      ttlLabel: 'Observed via CLI',
      ttlPct: 100,
      catches24h: u.catches24h,
      lastSeenAt: u.lastSeenAtMs
        ? new Date(u.lastSeenAtMs).toISOString()
        : null,
    });
  });

  const observedCountByNode = new Map<string, number>();
  const cliBindings: DefenceBinding[] = counts.cliBindings.map((cb) => {
    const node = nodeById.get(cb.nodeId);
    const kind = mechanismOfHostDefenseReason(cb.reason);
    const nodeMetrics = hostDefenseByNode[cb.nodeId];
    observedCountByNode.set(
      cb.nodeId,
      (observedCountByNode.get(cb.nodeId) ?? 0) + 1,
    );
    const config: { k: string; v: string }[] = [
      { k: 'Binding ID', v: cb.ruleId },
      { k: 'Source', v: 'Node CLI' },
    ];
    if (cb.reason) config.push({ k: 'Reason', v: cb.reason });
    if (nodeMetrics) {
      config.push({
        k: 'Node active connections',
        v: String(Math.round(nodeMetrics.activeConnections)),
      });
    }
    return {
      id: `cli:${cb.nodeId}:${cb.ruleId}`,
      nodeId: cb.nodeId,
      nodeName: node?.name ?? cb.nodeId.slice(0, 8),
      realmId: cb.realmId,
      kind,
      title: cb.ruleId,
      source: 'cli',
      layer: 'host',
      scope: 'node',
      managed: false,
      bindingId: cb.ruleId,
      cliScope: 'host',
      cliInspectCmd: 'conflux host-defense',
      cliRemoveCmd: HOST_DEFENSE_ID.test(cb.ruleId)
        ? `conflux host-defense -remove ${cb.ruleId}`
        : undefined,
      status: 'active',
      target: cb.destination ?? 'Host underlay',
      config,
      notAfter: null,
      ttlLabel: 'CLI-managed',
      ttlPct: 100,
      catches24h: cb.catches24h,
      lastSeenAt: cb.lastSeenAtMs
        ? new Date(cb.lastSeenAtMs).toISOString()
        : null,
      ...(nodeMetrics
        ? { activeConnections: Math.round(nodeMetrics.activeConnections) }
        : {}),
    };
  });

  // Surface live Prometheus host-defence bindings beyond what refusal_records observed so far.
  for (const node of nodeRows) {
    const metrics = hostDefenseByNode[node.id];
    if (!metrics) continue;
    const liveCount = Math.max(0, Math.round(metrics.bindings));
    const observedCount = observedCountByNode.get(node.id) ?? 0;
    const unobserved = liveCount - observedCount;
    if (unobserved <= 0) continue;
    const noun = unobserved === 1 ? 'binding' : 'bindings';
    cliBindings.push({
      id: `cli-live:${node.id}`,
      nodeId: node.id,
      nodeName: node.name,
      realmId: node.realmId,
      kind: 'host-defense',
      title:
        observedCount > 0
          ? `${unobserved} additional CLI host-defence ${noun}`
          : `${unobserved} active CLI host-defence ${noun}`,
      source: 'cli',
      layer: 'host',
      scope: 'node',
      managed: false,
      cliScope: 'host',
      cliInspectCmd: 'conflux host-defense',
      status: 'active',
      target: 'Host underlay',
      config: [
        { k: 'Live bindings', v: String(liveCount) },
        { k: 'Observed via hits', v: String(observedCount) },
        {
          k: 'Active connections',
          v: String(Math.round(metrics.activeConnections)),
        },
        { k: 'Lifetime hits', v: String(Math.round(metrics.hitsTotal)) },
      ],
      notAfter: null,
      ttlLabel: 'CLI-managed',
      ttlPct: 100,
      catches24h: 0,
      lastSeenAt: null,
      activeConnections: Math.round(metrics.activeConnections),
      cliBindingCount: unobserved,
    });
  }

  return [...guardianBindings, ...overlayBindings, ...cliBindings];
}

function toDefenceCatch(
  r: RefusalInput,
  nodeName: string | undefined,
  ruleKinds: Map<string, DefenceMechanism>,
): DefenceCatch {
  const mechanism = mechanismOfRefusal(r, ruleKinds);
  const countNote = r.count > 1 ? ` (${r.count} hits)` : '';
  const dst = r.destination ?? '—';
  const name = nodeName ?? r.nodeId.slice(0, 8);
  return {
    id: `cat-${r.id}`,
    at: r.startTime.toISOString(),
    nodeId: r.nodeId,
    nodeName: name,
    realmId: r.realmId,
    mechanism,
    severity: severityOf(mechanism),
    sourceAddr: r.sourceAddress ?? 'unknown',
    dst,
    proto: '—',
    summary: `${mechanism.replace('-', ' ')} event${r.reason ? `: ${r.reason}` : ''}${countNote}`,
    detail: `Observed on ${nodeName ?? 'node'} targeting ${dst}${r.ruleId ? ` (rule ${r.ruleId})` : ''}.`,
    actionTaken: actionOf(mechanism, r.reason),
    findingId: null,
    stage: r.stage,
    reason: r.reason,
    ruleId: r.ruleId,
    count: r.count,
    probeDetail: r.probeDetail ?? null,
    payloadSample: r.payloadSample ?? null,
  };
}

export function buildDefenceOverview(
  policies: readonly PolicyInput[],
  nodeRows: readonly NodeInput[],
  refusals: readonly RefusalInput[],
  now = new Date(),
  aggregatedCounts?: AggregatedRefusalCounts,
  precomputedMaps?: RuleMaps,
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics> = {},
  liveWireEntries: readonly LiveWireDefenseEntry[] = [],
  guardianDnsKeys: ReadonlySet<string> = new Set(),
  dnsOwnershipKnown = true,
  guardianDnsRuleIds: ReadonlySet<string> = new Set(),
  revokedNodes: readonly KnownNodeRef[] = [],
): DefenceOverview {
  const nodeById = new Map(nodeRows.map((n) => [n.id, n]));
  const maps = precomputedMaps ?? buildRuleMaps(policies);
  const { ruleKinds } = maps;

  const catches: DefenceCatch[] = refusals.map((r) =>
    toDefenceCatch(r, nodeById.get(r.nodeId)?.name, ruleKinds),
  );

  const counts =
    aggregatedCounts ??
    aggregateRefusalCounts(
      refusals.map((r) => ({ ...r, lastSeenAt: r.startTime })),
      maps,
    );
  const totalCatches24h = counts.total;

  const catchesByNode24h: Record<string, number> = {};
  for (const [nodeId, total] of counts.byNode) {
    catchesByNode24h[nodeId] = total;
  }

  const bindings = buildDefenceBindings(
    policies,
    nodeRows,
    counts,
    now,
    hostDefenseByNode,
    liveWireEntries,
    guardianDnsKeys,
    dnsOwnershipKnown,
    guardianDnsRuleIds,
    revokedNodes,
  );

  return {
    bindings,
    catches,
    totalCatches24h,
    catchesByNode24h,
    hostDefenseByNode,
  };
}

@Injectable()
export class DefenceService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Optional() private readonly prometheus?: PrometheusClient,
    @Optional() private readonly adminNodes?: AdminNodeService,
  ) {}

  private async queryLiveWireDefenseForRealm(
    realmId: string,
    client: AdminNodeClient,
    now: Date,
  ): Promise<LiveWireDefenseEntry[]> {
    const settled = await Promise.allSettled([
      client.listCanaries(WIRE_LIST_TIMEOUT_MS),
      client.listTarpits(WIRE_LIST_TIMEOUT_MS),
      client.listMirages(WIRE_LIST_TIMEOUT_MS),
      client.listFreezeEgresses(WIRE_LIST_TIMEOUT_MS),
      client.listRedirects(WIRE_LIST_TIMEOUT_MS),
      client.listDnsPolicies(WIRE_LIST_TIMEOUT_MS),
    ]);
    const entries = <T>(idx: number): T[] => {
      const r = settled[idx];
      return r?.status === 'fulfilled'
        ? ((r.value as { entries?: T[] })?.entries ?? [])
        : [];
    };
    return mapWireEntries(
      realmId,
      now,
      entries<CanaryPolicyEntry>(0),
      entries<TarpitPolicyEntry>(1),
      entries<MiragePolicyEntry>(2),
      entries<FreezeEgressPolicyEntry>(3),
      entries<RedirectPolicyEntry>(4),
      entries<DNSPolicyEntry>(5),
    );
  }

  private async queryLiveWireDefense(
    realmIds: readonly string[],
    now: Date,
  ): Promise<LiveWireDefenseEntry[]> {
    if (!this.adminNodes || realmIds.length === 0) return [];
    const results = await Promise.allSettled(
      realmIds.map(async (realmId) => {
        const client = this.adminNodes!.adminNodeFor(realmId);
        if (!client) return [];
        return this.queryLiveWireDefenseForRealm(realmId, client, now);
      }),
    );
    return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  }

  private async queryHostDefenseMetrics(
    nodeIds: readonly string[],
  ): Promise<Record<string, NodeHostDefenseMetrics>> {
    if (!this.prometheus?.configured() || nodeIds.length === 0) return {};
    const matcher = nodesMatcher(nodeIds);
    if (!matcher) return {};
    try {
      const samples = await this.prometheus.instant(
        `{__name__=~"${HOST_DEFENSE_METRIC_NAMES}",${matcher}}`,
      );
      const out: Record<string, NodeHostDefenseMetrics> = {};
      for (const sample of samples) {
        const nodeId = sample.labels.guardian_node;
        const name = sample.labels.__name__;
        if (!nodeId || !name) continue;
        const entry = (out[nodeId] ??= {
          bindings: 0,
          activeConnections: 0,
          hitsTotal: 0,
        });
        if (name === HOST_DEFENSE_METRICS.bindings) {
          entry.bindings += sample.value;
        } else if (name === HOST_DEFENSE_METRICS.activeConnections) {
          entry.activeConnections += sample.value;
        } else if (name === HOST_DEFENSE_METRICS.hitsTotal) {
          entry.hitsTotal += sample.value;
        }
      }
      return out;
    } catch {
      // Prometheus downtime degrades gracefully to DB-observed bindings only.
      return {};
    }
  }

  private async loadState(
    readableRealms: string[] | null,
    includeCatches: boolean,
  ): Promise<{
    now: Date;
    policyRows: PolicyInput[];
    nodeRows: NodeInput[];
    revokedNodes: KnownNodeRef[];
    refusalRows: RefusalInput[];
    countRows: RefusalCountRow[];
    hostDefenseByNode: Record<string, NodeHostDefenseMetrics>;
    liveWireEntries: LiveWireDefenseEntry[];
    guardianDnsKeys: Set<string>;
    guardianDnsRuleIds: Set<string>;
    dnsOwnershipKnown: boolean;
    maps: RuleMaps;
    aggregated: AggregatedRefusalCounts;
  }> {
    const now = new Date();
    const policyCond: SQL[] = [
      eq(realmPolicies.status, 'active'),
      inArray(realmPolicies.kind, [...DEFENSE_POLICY_KINDS]),
      or(isNull(realmPolicies.notAfter), gt(realmPolicies.notAfter, now))!,
    ];
    const nodeCond: SQL[] = [];
    if (readableRealms) {
      policyCond.push(inArray(realmPolicies.realmId, readableRealms));
      nodeCond.push(inArray(nodes.realmId, readableRealms));
    }

    const since = new Date(now.getTime() - DAY_MS);
    const activeDefenseMatch = or(
      eq(refusalRecords.stage, 'host_defense'),
      and(
        eq(refusalRecords.stage, 'policy'),
        inArray(refusalRecords.reason, [...ACTIVE_DEFENSE_POLICY_REASONS]),
      ),
    )!;
    const refusalCond: SQL[] = [
      gte(refusalRecords.startTime, since),
      activeDefenseMatch,
    ];
    if (readableRealms) {
      refusalCond.push(inArray(refusalRecords.realmId, readableRealms));
    }

    const dnsCond: SQL[] = [
      eq(realmPolicies.status, 'active'),
      eq(realmPolicies.kind, 'dns'),
      or(isNull(realmPolicies.notAfter), gt(realmPolicies.notAfter, now))!,
    ];
    if (readableRealms) {
      dnsCond.push(inArray(realmPolicies.realmId, readableRealms));
    }

    const [
      policyResult,
      nodeResult,
      refusalResult,
      countResult,
      activeRealmResult,
      dnsPolicyResult,
    ] = await Promise.allSettled([
      this.db
        .select({
          id: realmPolicies.id,
          realmId: realmPolicies.realmId,
          kind: realmPolicies.kind,
          name: realmPolicies.name,
          targetKey: realmPolicies.targetKey,
          targetNodeId: realmPolicies.targetNodeId,
          spec: realmPolicies.spec,
          notAfter: realmPolicies.notAfter,
          createdAt: realmPolicies.createdAt,
        })
        .from(realmPolicies)
        .where(and(...policyCond))
        .orderBy(desc(realmPolicies.createdAt)),
      this.db
        .select({
          id: nodes.id,
          realmId: nodes.realmId,
          name: nodes.name,
          anchorId: nodes.anchorId,
          status: nodes.status,
        })
        .from(nodes)
        .where(nodeCond.length > 0 ? and(...nodeCond) : undefined)
        .orderBy(asc(nodes.id)),
      includeCatches
        ? this.db
            .select({
              id: refusalRecords.id,
              realmId: refusalRecords.realmId,
              nodeId: refusalRecords.nodeId,
              peer: refusalRecords.peer,
              stage: refusalRecords.stage,
              reason: refusalRecords.reason,
              sourceAddress: refusalRecords.sourceAddress,
              destination: refusalRecords.destination,
              ruleId: refusalRecords.ruleId,
              probeDetail: refusalRecords.probeDetail,
              payloadSample: refusalRecords.payloadSample,
              count: refusalRecords.count,
              startTime: refusalRecords.startTime,
            })
            .from(refusalRecords)
            .where(and(...refusalCond))
            .orderBy(desc(refusalRecords.startTime), desc(refusalRecords.id))
            .limit(MAX_CATCHES)
        : Promise.resolve([] as RefusalInput[]),
      this.db
        .select({
          realmId: refusalRecords.realmId,
          nodeId: refusalRecords.nodeId,
          peer: refusalRecords.peer,
          stage: refusalRecords.stage,
          reason: refusalRecords.reason,
          ruleId: refusalRecords.ruleId,
          count: sql<number>`coalesce(sum(${refusalRecords.count}), 0)::bigint`,
          destination: sql<
            string | null
          >`(array_agg(${refusalRecords.destination} order by ${refusalRecords.startTime} desc, ${refusalRecords.id} desc) filter (where ${refusalRecords.destination} is not null))[1]`,
          lastSeenAt: sql<Date | null>`max(${refusalRecords.startTime})`,
        })
        .from(refusalRecords)
        .where(and(...refusalCond))
        .groupBy(
          refusalRecords.realmId,
          refusalRecords.nodeId,
          refusalRecords.peer,
          refusalRecords.stage,
          refusalRecords.reason,
          refusalRecords.ruleId,
        ),
      this.adminNodes && !readableRealms
        ? this.db
            .select({ id: realms.id })
            .from(realms)
            .where(eq(realms.status, 'active'))
        : Promise.resolve([] as { id: string }[]),
      this.db
        .select({
          realmId: realmPolicies.realmId,
          targetKey: realmPolicies.targetKey,
          spec: realmPolicies.spec,
        })
        .from(realmPolicies)
        .where(and(...dnsCond)),
    ]);

    if (policyResult.status === 'rejected') throw policyResult.reason;
    if (nodeResult.status === 'rejected') throw nodeResult.reason;
    if (refusalResult.status === 'rejected') throw refusalResult.reason;
    if (countResult.status === 'rejected') throw countResult.reason;

    const policyRows = policyResult.value;
    const allNodeRows = nodeResult.value;
    // Keep revoked nodes out of active nodeRows (Prometheus host-defense metrics & cli-live),
    // while passing their identity metadata separately so wire canary matching stays isolated.
    const nodeRows = allNodeRows.filter((n) => n.status !== 'revoked');
    const revokedNodes: KnownNodeRef[] = allNodeRows
      .filter((n) => n.status === 'revoked')
      .map(({ id, realmId, anchorId }) => ({ id, realmId, anchorId }));
    const refusalRows = refusalResult.value;
    const countRows = countResult.value;

    let wireRealmIds: string[] = readableRealms ? [...readableRealms] : [];
    const guardianDnsKeys = new Set<string>();
    const guardianDnsRuleIds = new Set<string>();
    const activeRealmRows =
      activeRealmResult.status === 'fulfilled' ? activeRealmResult.value : [];
    const dnsOwnershipKnown = dnsPolicyResult.status === 'fulfilled';
    const dnsPolicyRows = dnsOwnershipKnown ? dnsPolicyResult.value : [];
    for (const dp of dnsPolicyRows) {
      if (!hasCanaryDnsEntry(dp.spec)) continue;
      const scopeKey = `${dp.realmId}:dns-canary:${dp.targetKey.toLowerCase()}`;
      guardianDnsKeys.add(scopeKey);
      for (const ruleId of canaryDnsRuleIds(dp.spec)) {
        guardianDnsRuleIds.add(`${scopeKey}:${ruleId}`);
      }
    }

    if (this.adminNodes && !readableRealms) {
      wireRealmIds =
        activeRealmRows.length > 0
          ? activeRealmRows.map((r) => r.id)
          : [
              ...new Set([
                ...nodeRows.map((n) => n.realmId),
                ...policyRows.map((p) => p.realmId),
              ]),
            ];
    }

    const [hostDefenseByNode, rawWireEntries] = await Promise.all([
      this.queryHostDefenseMetrics(nodeRows.map((n) => n.id)),
      this.adminNodes
        ? this.queryLiveWireDefense(wireRealmIds, now)
        : Promise.resolve([] as LiveWireDefenseEntry[]),
    ]);
    // Fail closed if Guardian DNS ownership could not be queried: suppress
    // both wire and observed (`cli-obs`) dns-canary entries so Guardian DNS
    // hits are never misclassified as CLI.
    const liveWireEntries = dnsOwnershipKnown
      ? rawWireEntries
      : rawWireEntries.filter((e) => e.wireKind !== 'dns-canary');
    const maps = buildRuleMaps(policyRows);
    const aggregated = aggregateRefusalCounts(countRows, maps);
    return {
      now,
      policyRows,
      nodeRows,
      revokedNodes,
      refusalRows,
      countRows,
      hostDefenseByNode,
      liveWireEntries,
      guardianDnsKeys,
      guardianDnsRuleIds,
      dnsOwnershipKnown,
      maps,
      aggregated,
    };
  }

  async overview(readableRealms: string[] | null): Promise<DefenceOverview> {
    if (readableRealms && readableRealms.length === 0) {
      return {
        bindings: [],
        catches: [],
        totalCatches24h: 0,
        catchesByNode24h: {},
        hostDefenseByNode: {},
      };
    }

    const state = await this.loadState(readableRealms, true);
    return buildDefenceOverview(
      state.policyRows,
      state.nodeRows,
      state.refusalRows,
      state.now,
      state.aggregated,
      state.maps,
      state.hostDefenseByNode,
      state.liveWireEntries,
      state.guardianDnsKeys,
      state.dnsOwnershipKnown,
      state.guardianDnsRuleIds,
      state.revokedNodes,
    );
  }

  async catches(
    readableRealms: string[] | null,
    query: ListDefenceCatchesQueryDto,
  ): Promise<DefenceCatchesResponse> {
    const scopedRealms =
      query.realm && query.realm !== 'all'
        ? readableRealms === null
          ? [query.realm]
          : readableRealms.filter((id) => id === query.realm)
        : readableRealms;

    if (scopedRealms && scopedRealms.length === 0) {
      return { catches: [] };
    }

    const limit = query.limit ?? DEFAULT_CATCHES_LIMIT;
    const since = new Date(Date.now() - DAY_MS);
    const conds: SQL[] = [
      gte(refusalRecords.startTime, since),
      or(
        eq(refusalRecords.stage, 'host_defense'),
        and(
          eq(refusalRecords.stage, 'policy'),
          inArray(refusalRecords.reason, [...ACTIVE_DEFENSE_POLICY_REASONS]),
        ),
      )!,
    ];
    if (scopedRealms) {
      conds.push(inArray(refusalRecords.realmId, scopedRealms));
    }
    if (query.node) {
      conds.push(eq(refusalRecords.nodeId, query.node));
    }

    const rows = await this.db
      .select({
        id: refusalRecords.id,
        realmId: refusalRecords.realmId,
        nodeId: refusalRecords.nodeId,
        nodeName: nodes.name,
        peer: refusalRecords.peer,
        stage: refusalRecords.stage,
        reason: refusalRecords.reason,
        sourceAddress: refusalRecords.sourceAddress,
        destination: refusalRecords.destination,
        ruleId: refusalRecords.ruleId,
        probeDetail: refusalRecords.probeDetail,
        payloadSample: refusalRecords.payloadSample,
        count: refusalRecords.count,
        startTime: refusalRecords.startTime,
      })
      .from(refusalRecords)
      .leftJoin(nodes, eq(nodes.id, refusalRecords.nodeId))
      .where(and(...conds))
      .orderBy(desc(refusalRecords.startTime), desc(refusalRecords.id))
      .limit(limit);

    const emptyRuleKinds = new Map<string, DefenceMechanism>();
    return {
      catches: rows.map((r) =>
        toDefenceCatch(r, r.nodeName ?? undefined, emptyRuleKinds),
      ),
    };
  }

  async protections(
    readableRealms: string[] | null,
    query: ListDefenceProtectionsQueryDto,
  ): Promise<DefenceProtectionsPage> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const scopedRealms =
      query.realm && query.realm !== 'all'
        ? readableRealms === null
          ? [query.realm]
          : readableRealms.filter((id) => id === query.realm)
        : readableRealms;

    if (scopedRealms && scopedRealms.length === 0) {
      return {
        items: [],
        total: 0,
        page,
        pageSize,
        counts: { all: 0, guardian: 0, cli: 0 },
        layerCounts: { active: 0, host: 0 },
        hostDefenseByNode: {},
      };
    }

    const state = await this.loadState(scopedRealms, false);
    const allBindings = buildDefenceBindings(
      state.policyRows,
      state.nodeRows,
      state.aggregated,
      state.now,
      state.hostDefenseByNode,
      state.liveWireEntries,
      state.guardianDnsKeys,
      state.dnsOwnershipKnown,
      state.guardianDnsRuleIds,
      state.revokedNodes,
    );

    const layerCounts = {
      active: allBindings.filter((b) => b.layer === 'active').length,
      host: allBindings.filter((b) => b.layer === 'host').length,
    };

    const layerFiltered =
      query.layer && query.layer !== 'all'
        ? allBindings.filter((b) => b.layer === query.layer)
        : allBindings;

    const q = query.q?.trim().toLowerCase() ?? '';
    const baseFiltered = layerFiltered.filter((b) => {
      if (query.kind && b.kind !== query.kind) return false;
      if (query.node && b.nodeId !== query.node) return false;
      if (q) {
        const hay = [b.title, b.bindingId ?? '', b.nodeName, b.target, b.kind]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const counts = {
      all: baseFiltered.length,
      guardian: baseFiltered.filter((b) => b.source === 'guardian').length,
      cli: baseFiltered.filter((b) => b.source === 'cli').length,
    };

    const sourceFiltered =
      query.source && query.source !== 'all'
        ? baseFiltered.filter((b) => b.source === query.source)
        : baseFiltered;

    const sort = query.sort ?? 'catches_desc';
    const sorted = [...sourceFiltered].sort((a, b) => {
      if (sort === 'catches_asc') {
        return (
          a.catches24h - b.catches24h ||
          a.title.localeCompare(b.title) ||
          a.id.localeCompare(b.id)
        );
      }
      if (sort === 'title_asc') {
        return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
      }
      if (sort === 'title_desc') {
        return b.title.localeCompare(a.title) || a.id.localeCompare(b.id);
      }
      return (
        b.catches24h - a.catches24h ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id)
      );
    });

    const total = sorted.length;
    const start = (page - 1) * pageSize;
    const items = sorted.slice(start, start + pageSize);

    return {
      items,
      total,
      page,
      pageSize,
      counts,
      layerCounts,
      hostDefenseByNode: state.hostDefenseByNode,
    };
  }
}
