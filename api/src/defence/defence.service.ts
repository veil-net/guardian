import { Inject, Injectable } from '@nestjs/common';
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
import { DEFENSE_POLICY_KINDS } from '../policies/policy-wire';

export type DefenceMechanism =
  | 'canary'
  | 'tarpit'
  | 'mirage'
  | 'host-defense'
  | 'redirect'
  | 'freeze-egress';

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
  status: 'active' | 'expiring';
  target: string;
  config: { k: string; v: string }[];
  notAfter: string | null;
  ttlLabel: string;
  ttlPct: number;
  catches24h: number;
}

export interface DefenceOverview {
  bindings: DefenceBinding[];
  catches: DefenceCatch[];
  totalCatches24h: number;
  catchesByNode24h: Record<string, number>;
}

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

interface AggregatedRefusalCounts {
  byPolicyId: ReadonlyMap<string, number>;
  byScopeAndKind: ReadonlyMap<string, number>;
  byNode: ReadonlyMap<string, number>;
  total: number;
}

function aggregateRefusalCounts(
  rows: readonly Pick<
    RefusalInput,
    'realmId' | 'nodeId' | 'peer' | 'stage' | 'reason' | 'ruleId' | 'count'
  >[],
  maps: RuleMaps,
): AggregatedRefusalCounts {
  const byPolicyId = new Map<string, number>();
  const byScopeAndKind = new Map<string, number>();
  const byNode = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    const mechanism = mechanismOfRefusal(row, maps.ruleKinds);
    const count = Number(row.count ?? 0);
    if (row.stage !== 'host_defense') {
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
  return { byPolicyId, byScopeAndKind, byNode, total };
}

export function buildDefenceOverview(
  policies: readonly PolicyInput[],
  nodeRows: readonly NodeInput[],
  refusals: readonly RefusalInput[],
  now = new Date(),
  aggregatedCounts?: AggregatedRefusalCounts,
  precomputedMaps?: RuleMaps,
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

  const counts = aggregatedCounts ?? aggregateRefusalCounts(refusals, maps);
  const totalCatches24h = counts.total;

  const catchesByNode24h: Record<string, number> = {};
  for (const [nodeId, total] of counts.byNode) {
    catchesByNode24h[nodeId] = total;
  }

  const bindings: DefenceBinding[] = policies.map((p) => {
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
      status: ttl.expiring ? 'expiring' : 'active',
      target,
      config,
      notAfter: p.notAfter ? p.notAfter.toISOString() : null,
      ttlLabel: ttl.label,
      ttlPct: ttl.pct,
      catches24h,
    };
  });

  return { bindings, catches, totalCatches24h, catchesByNode24h };
}

@Injectable()
export class DefenceService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async overview(readableRealms: string[] | null): Promise<DefenceOverview> {
    if (readableRealms && readableRealms.length === 0) {
      return {
        bindings: [],
        catches: [],
        totalCatches24h: 0,
        catchesByNode24h: {},
      };
    }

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

    const [policyRows, nodeRows] = await Promise.all([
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
    ]);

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

    const [refusalRows, countRows] = await Promise.all([
      this.db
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
        .limit(MAX_CATCHES),
      this.db
        .select({
          realmId: refusalRecords.realmId,
          nodeId: refusalRecords.nodeId,
          peer: refusalRecords.peer,
          stage: refusalRecords.stage,
          reason: refusalRecords.reason,
          ruleId: refusalRecords.ruleId,
          count: sql<number>`coalesce(sum(${refusalRecords.count}), 0)::bigint`,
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

    const maps = buildRuleMaps(policyRows);
    const aggregated = aggregateRefusalCounts(countRows, maps);

    return buildDefenceOverview(
      policyRows,
      nodeRows,
      refusalRows,
      now,
      aggregated,
      maps,
    );
  }
}
