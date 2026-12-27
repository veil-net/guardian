import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  and,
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
  refusalRecords,
  type RealmPolicyKind,
} from '../database/schema';
import { PrometheusClient } from '../observability/prometheus.client';
import { nodesMatcher } from '../observability/promql';
import { DEFENSE_POLICY_KINDS } from '../policies/policy-wire';
import type { ListDefenceProtectionsQueryDto } from './defence.dto';

export type DefenceMechanism =
  | 'canary'
  | 'tarpit'
  | 'mirage'
  | 'host-defense'
  | 'redirect'
  | 'freeze-egress';

export type DefenceBindingSource = 'guardian' | 'cli';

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
}

export interface DefenceBinding {
  id: string;
  nodeId: string;
  nodeName: string;
  realmId: string;
  kind: DefenceMechanism;
  title: string;
  source: DefenceBindingSource;
  managed: boolean;
  bindingId?: string;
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
}

function buildRuleMaps(policies: readonly PolicyInput[]): RuleMaps {
  const ruleKinds = new Map<string, DefenceMechanism>();
  const ruleOwners = new Map<string, string>();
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
    if (typeof p.spec.id === 'string' && p.spec.id) register(p, p.spec.id);
    if (Array.isArray(p.spec.rules)) {
      for (const r of p.spec.rules as Record<string, unknown>[]) {
        if (typeof r?.id === 'string' && r.id) register(p, r.id);
      }
    }
  }
  return { ruleKinds, ruleOwners };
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

interface AggregatedRefusalCounts {
  byPolicyId: ReadonlyMap<string, number>;
  byScopeAndKind: ReadonlyMap<string, number>;
  byNode: ReadonlyMap<string, number>;
  cliBindings: readonly CliBindingAccum[];
  total: number;
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  return value instanceof Date ? value.getTime() : Date.parse(value) || 0;
}

function aggregateRefusalCounts(
  rows: readonly RefusalCountRow[],
  maps: RuleMaps,
): AggregatedRefusalCounts {
  const byPolicyId = new Map<string, number>();
  const byScopeAndKind = new Map<string, number>();
  const byNode = new Map<string, number>();
  const cliMap = new Map<string, CliBindingAccum>();
  let total = 0;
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
          ownerMech === 'canary'
            ? (maps.ruleOwners.get(
                `${row.realmId}:canary:${row.nodeId}:${row.ruleId}`,
              ) ?? maps.ruleOwners.get(`${row.realmId}:canary::${row.ruleId}`))
            : row.peer
              ? maps.ruleOwners.get(
                  `${row.realmId}:${ownerMech}:${row.peer.toLowerCase()}:${row.ruleId}`,
                )
              : undefined;
        if (ownerId) {
          byPolicyId.set(ownerId, (byPolicyId.get(ownerId) ?? 0) + count);
        }
      } else if (ownerMech === 'canary') {
        const nk = `${row.realmId}:canary:${row.nodeId}`;
        const rk = `${row.realmId}:canary:`;
        byScopeAndKind.set(nk, (byScopeAndKind.get(nk) ?? 0) + count);
        byScopeAndKind.set(rk, (byScopeAndKind.get(rk) ?? 0) + count);
      } else if (row.peer) {
        const pk = `${row.realmId}:${ownerMech}:${row.peer.toLowerCase()}`;
        byScopeAndKind.set(pk, (byScopeAndKind.get(pk) ?? 0) + count);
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
    total,
  };
}

export function buildDefenceBindings(
  policies: readonly PolicyInput[],
  nodeRows: readonly NodeInput[],
  counts: AggregatedRefusalCounts,
  now = new Date(),
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics> = {},
): DefenceBinding[] {
  const nodeById = new Map(nodeRows.map((n) => [n.id, n]));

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
    return {
      id: p.id,
      nodeId: node?.id ?? '',
      nodeName:
        node?.name ?? (p.targetKey ? p.targetKey.slice(0, 12) : 'Realm-wide'),
      realmId: p.realmId,
      kind,
      title: p.name,
      source: 'guardian',
      managed: true,
      status: ttl.expiring ? 'expiring' : 'active',
      target,
      config,
      notAfter: p.notAfter ? p.notAfter.toISOString() : null,
      ttlLabel: ttl.label,
      ttlPct: ttl.pct,
      catches24h,
    };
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
      managed: false,
      bindingId: cb.ruleId,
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
      managed: false,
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

  return [...guardianBindings, ...cliBindings];
}

export function buildDefenceOverview(
  policies: readonly PolicyInput[],
  nodeRows: readonly NodeInput[],
  refusals: readonly RefusalInput[],
  now = new Date(),
  aggregatedCounts?: AggregatedRefusalCounts,
  precomputedMaps?: RuleMaps,
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics> = {},
): DefenceOverview {
  const nodeById = new Map(nodeRows.map((n) => [n.id, n]));
  const maps = precomputedMaps ?? buildRuleMaps(policies);
  const { ruleKinds } = maps;

  const catches: DefenceCatch[] = refusals.map((r) => {
    const node = nodeById.get(r.nodeId);
    const mechanism = mechanismOfRefusal(r, ruleKinds);
    const countNote = r.count > 1 ? ` (${r.count} hits)` : '';
    const dst = r.destination ?? '—';
    return {
      id: `cat-${r.id}`,
      at: r.startTime.toISOString(),
      nodeId: r.nodeId,
      nodeName: node?.name ?? r.nodeId.slice(0, 8),
      realmId: r.realmId,
      mechanism,
      severity: severityOf(mechanism),
      sourceAddr: r.sourceAddress ?? 'unknown',
      dst,
      proto: '—',
      summary: `${mechanism.replace('-', ' ')} event${r.reason ? `: ${r.reason}` : ''}${countNote}`,
      detail: `Observed on ${node?.name ?? 'node'} targeting ${dst}${r.ruleId ? ` (rule ${r.ruleId})` : ''}.`,
      actionTaken: actionOf(mechanism, r.reason),
      findingId: null,
    };
  });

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
  ) {}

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
    refusalRows: RefusalInput[];
    countRows: RefusalCountRow[];
    hostDefenseByNode: Record<string, NodeHostDefenseMetrics>;
    maps: RuleMaps;
    aggregated: AggregatedRefusalCounts;
  }> {
    const now = new Date();
    const policyCond: SQL[] = [
      eq(realmPolicies.status, 'active'),
      inArray(realmPolicies.kind, [...DEFENSE_POLICY_KINDS]),
      or(isNull(realmPolicies.notAfter), gt(realmPolicies.notAfter, now))!,
    ];
    const nodeCond: SQL[] = [eq(nodes.status, 'active')];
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

    const [policyRows, nodeRows, refusalRows, countRows] = await Promise.all([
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
        })
        .from(nodes)
        .where(and(...nodeCond)),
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
              count: refusalRecords.count,
              startTime: refusalRecords.startTime,
            })
            .from(refusalRecords)
            .where(and(...refusalCond))
            .orderBy(desc(refusalRecords.startTime))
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
          >`(array_agg(${refusalRecords.destination} order by ${refusalRecords.startTime} desc) filter (where ${refusalRecords.stage} = 'host_defense' and ${refusalRecords.destination} is not null))[1]`,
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
    ]);

    const hostDefenseByNode = await this.queryHostDefenseMetrics(
      nodeRows.map((n) => n.id),
    );
    const maps = buildRuleMaps(policyRows);
    const aggregated = aggregateRefusalCounts(countRows, maps);
    return {
      now,
      policyRows,
      nodeRows,
      refusalRows,
      countRows,
      hostDefenseByNode,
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
    );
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
    );

    const q = query.q?.trim().toLowerCase() ?? '';
    const baseFiltered = allBindings.filter((b) => {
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
        return a.catches24h - b.catches24h || a.title.localeCompare(b.title);
      }
      if (sort === 'title_asc') {
        return a.title.localeCompare(b.title);
      }
      if (sort === 'title_desc') {
        return b.title.localeCompare(a.title);
      }
      return b.catches24h - a.catches24h || a.title.localeCompare(b.title);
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
      hostDefenseByNode: state.hostDefenseByNode,
    };
  }
}
