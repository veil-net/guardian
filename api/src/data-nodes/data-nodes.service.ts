import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import {
  PolicyPeerMatchKind,
  PolicyRuleAction,
  type DataACLPolicySpec,
} from '../anchor/gen/anchor/v1/node';
import type { Readable } from 'node:stream';

import type { Actor } from '../common/actor';
import { streamCsv, type Transaction } from '../common/csv';
import { overlayIpv6Deriver } from '../common/overlay-ipv6';
import {
  checkPeriod,
  decodeCursor,
  encodeCursor,
  type Cursor,
} from '../common/paging';
import { KeyedTurns } from '../common/turns';
import { sealedAt, type Sealed } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  controlEvents,
  dataBuckets,
  dataOpRecords,
  nodes,
  realmPolicies,
  type RealmPolicyRow,
} from '../database/schema';
import { RealmService } from '../realm/realm.service';
import type { AdminNodeClient } from '../observability/admin-node.client';
import { AdminNodeService } from '../observability/admin-node.service';
import {
  fromStore,
  PrometheusClient,
} from '../observability/prometheus.client';
import { nodesMatcher } from '../observability/promql';
import {
  resolveIdpProvenance,
  shouldClearSourceIdpRuleId,
} from '../policies/idp-provenance';
import { collectPolicySpecTaints } from '../policies/policies.dto';
import {
  isMissingWirePolicyError,
  runWireAction,
} from '../policies/policy-wire';
import {
  connectPeerBestEffort,
  controlError,
} from '../realm-control/control.errors';
import { ControlEventsService } from '../realm-control/control-events.service';
import { parseFutureNotAfter } from '../realm-control/realm-control.controller';
import { scrubBindings } from '../realm-control/realm-control.service';
import { toNanos as dateToNanos } from '../realm/realm.chain';
import {
  DATA_OP_MASK,
  MAX_DATA_FREEZE_TTL_MS,
  toDataAclView,
  toDataBucketBase,
  toDataFreezeView,
  toDataOpView,
  validateBucketName,
  validateDataAclSpec,
  validateDataPolicyId,
  validateKeyPrefix,
  validateS3Credentials,
  type CreateDataAclDto,
  type CreateDataBucketDto,
  type CreateDataFreezeDto,
  type DataAclSpec,
  type DataAclView,
  type DataAuditQueryDto,
  type DataBucketView,
  type DataClusterHealthView,
  type DataFreezeSpec,
  type DataFreezeView,
  type DataOpView,
  type DataS3CredentialsView,
  type DataSimulationResult,
  type SaveDataS3CredentialsDto,
  type SimulateDataAclDto,
  type UpdateDataAclDto,
  type UpdateDataBucketDto,
} from './data-nodes.dto';

const DATA_TIMEOUT_MS = 30_000;
const DAY_MS = 86_400_000;
/**
 * Freshness window matching `InBandTelemetry.freshMs` default (3 x 30s).
 */
export const DATA_NODE_FRESH_MS = 90_000;

const DATA_CLUSTER_METRICS = {
  opsTotal: 'anchor_data_ops_total',
  readBytesTotal: 'anchor_data_read_bytes_total',
  writtenBytesTotal: 'anchor_data_written_bytes_total',
  refusedTotal: 'anchor_data_refused_total',
  repairsTotal: 'anchor_data_repairs_total',
  bitrotTotal: 'anchor_data_bitrot_total',
  canaryHitsTotal: 'anchor_data_canary_hits_total',
  buckets: 'anchor_data_buckets',
  objects: 'anchor_data_objects',
  shards: 'anchor_data_shards',
  maxBytes: 'anchor_data_max_bytes',
  storedBytes: 'anchor_data_stored_bytes',
  availableBytes: 'anchor_data_available_bytes',
  diskFreeBytes: 'anchor_data_disk_free_bytes',
  diskTotalBytes: 'anchor_data_disk_total_bytes',
  activeStreams: 'anchor_data_active_streams',
} as const;

type DataClusterMetrics = DataClusterHealthView['metrics'];
type DataClusterMetricField = keyof DataClusterMetrics;

const DATA_CLUSTER_METRIC_FIELDS = new Map<string, DataClusterMetricField>(
  (
    Object.entries(DATA_CLUSTER_METRICS) as [DataClusterMetricField, string][]
  ).map(([field, name]) => [name, field]),
);

const DATA_CLUSTER_FIELDS = Object.keys(
  DATA_CLUSTER_METRICS,
) as DataClusterMetricField[];

const DATA_TIMESTAMP_METRICS = [
  'anchor_connections',
  ...Object.values(DATA_CLUSTER_METRICS),
];

const DATA_METRIC_SUFFIXES = Object.values(DATA_CLUSTER_METRICS)
  .map((name) => name.slice('anchor_data_'.length))
  .join('|');

function metricSeriesKey(labels: Record<string, string>): string {
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join('\0');
}

const toNanos = (date: Date | null | undefined): bigint =>
  date ? dateToNanos(date) : 0n;

const isPast = (date: Date | null | undefined, now = Date.now()): boolean =>
  date !== null && date !== undefined && date.getTime() <= now;

const peerKindToProto = (kind: string): PolicyPeerMatchKind => {
  switch (kind) {
    case 'id':
      return PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ID;
    case 'realm':
      return PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_REALM;
    case 'taint':
      return PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_TAINT;
    default:
      return PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ANY;
  }
};

function toProtoDataAcl(spec: DataAclSpec): DataACLPolicySpec {
  return {
    id: spec.id,
    bucket: spec.bucket,
    defaultDeny: spec.defaultDeny,
    rules: spec.rules.map((r) => ({
      id: r.id,
      action:
        r.action === 'deny'
          ? PolicyRuleAction.POLICY_RULE_ACTION_DENY
          : PolicyRuleAction.POLICY_RULE_ACTION_ALLOW,
      peerKind: peerKindToProto(r.peerKind),
      peerId: r.peerId ?? '',
      realmId: r.realmId ?? '',
      taint: r.taint ?? '',
      keyPrefix: r.keyPrefix ?? '',
      ops: r.ops.join(','),
      priority: r.priority,
    })),
    residencyTaints: [...spec.residencyTaints],
    residencyRealms: [...spec.residencyRealms],
    canaryBucket: spec.canaryBucket,
    canaryPrefixes: [...spec.canaryPrefixes],
    requireJitDekWrap: spec.requireJitDekWrap,
    opsPerSec: spec.opsPerSec,
    maxConcurrentStreams: spec.maxConcurrentStreams,
  };
}

/** Pure TypeScript mirror of `anchor/cmd/anchord/internal/datanode/auth.go:EvaluateAccess`. */
export function evaluateDataAccess(input: {
  callerAnchorId: string;
  callerRealmPath: string[];
  callerTaints: string[];
  callerQuarantined: boolean;
  callerJitGrantIds: string[];
  bucket: string;
  key: string;
  op: keyof typeof DATA_OP_MASK;
  acls: DataAclSpec[];
  freezes: Array<{ policy: DataFreezeSpec; notAfter: Date | null }>;
  now?: number;
}): Omit<DataSimulationResult, 'taintsRedacted'> {
  const now = input.now ?? Date.now();
  const opBit = DATA_OP_MASK[input.op];
  const taintSet = new Set(input.callerTaints);

  // Select bucket-specific ACL, falling back to realm-wide default (bucket === '').
  let acl: DataAclSpec | undefined;
  let realmDefault: DataAclSpec | undefined;
  for (const entry of input.acls) {
    if (entry.bucket && entry.bucket === input.bucket) {
      acl = entry;
      break;
    }
    if (!entry.bucket) realmDefault = entry;
  }
  const activeAcl = acl ?? realmDefault;

  let canaryHit = false;
  let opsPerSec = 0;
  let maxConcurrentStreams = 0;
  let requireJitDekWrap = false;
  if (activeAcl) {
    opsPerSec = activeAcl.opsPerSec;
    maxConcurrentStreams = activeAcl.maxConcurrentStreams;
    requireJitDekWrap = activeAcl.requireJitDekWrap;
    if (activeAcl.canaryBucket) {
      canaryHit = true;
    } else if (input.key) {
      for (const cp of activeAcl.canaryPrefixes) {
        if (
          input.key.startsWith(cp) ||
          (input.op === 'list' && cp.startsWith(input.key))
        ) {
          canaryHit = true;
          break;
        }
      }
    }
  }

  const base = {
    ruleId: '',
    grantId: '',
    redirectBucket: '',
    canaryHit,
    requireJitDekWrap,
    opsPerSec,
    maxConcurrentStreams,
  };

  // 1. Soft quarantine denies all data ops immediately.
  if (input.callerQuarantined) {
    return { ...base, allowed: false, reason: 'quarantined' };
  }

  // 2. PolicyDataFreeze: WORM write/delete/admin freeze + optional suspect decoy redirect.
  const writeMask = DATA_OP_MASK.put | DATA_OP_MASK.delete | DATA_OP_MASK.admin;
  const readMask = DATA_OP_MASK.get | DATA_OP_MASK.list;
  for (const entry of input.freezes) {
    if (entry.notAfter && entry.notAfter.getTime() <= now) continue;
    const f = entry.policy;
    const bucketMatches = !f.bucket || f.bucket === input.bucket;
    const suspectMatches = !f.suspect || f.suspect === input.callerAnchorId;
    if (!bucketMatches || !suspectMatches) continue;
    if ((opBit & writeMask) !== 0) {
      return {
        ...base,
        allowed: false,
        reason: 'data_freeze',
        ruleId: f.id,
      };
    }
    if (
      f.decoyBucket &&
      f.suspect &&
      f.suspect === input.callerAnchorId &&
      (opBit & readMask) !== 0
    ) {
      return {
        ...base,
        allowed: true,
        reason: 'decoy_redirect',
        ruleId: f.id,
        redirectBucket: f.decoyBucket,
      };
    }
  }

  // 3. No ACL active: allow verified same-realm member.
  if (!activeAcl) {
    return { ...base, allowed: true, reason: 'no_acl' };
  }

  // 4. Highest priority wins; deny beats allow on ties.
  let bestPrio = -1;
  let bestAction: 'allow' | 'deny' | null = null;
  let bestRuleId = '';
  for (const r of activeAcl.rules) {
    const rMask = r.ops.reduce((m, o) => m | DATA_OP_MASK[o], 0);
    if ((rMask & opBit) === 0) continue;
    if (r.keyPrefix && !input.key.startsWith(r.keyPrefix)) continue;
    let matches = false;
    switch (r.peerKind) {
      case 'any':
        matches = true;
        break;
      case 'id':
        matches = r.peerId === input.callerAnchorId;
        break;
      case 'realm':
        matches =
          Boolean(r.realmId) && input.callerRealmPath.includes(r.realmId!);
        break;
      case 'taint':
        matches = Boolean(r.taint) && taintSet.has(r.taint!);
        break;
    }
    if (!matches) continue;
    if (
      bestAction === null ||
      r.priority > bestPrio ||
      (r.priority === bestPrio && r.action === 'deny' && bestAction !== 'deny')
    ) {
      bestPrio = r.priority;
      bestAction = r.action;
      bestRuleId = r.id;
    }
  }

  const jitGrantId = input.callerJitGrantIds[0] ?? '';

  if (bestAction !== null) {
    if (bestAction === 'allow') {
      return {
        ...base,
        allowed: true,
        reason: 'acl_allowed',
        ruleId: bestRuleId,
        grantId: jitGrantId,
      };
    }
    return {
      ...base,
      allowed: false,
      reason: 'acl_denied',
      ruleId: bestRuleId,
    };
  }

  if (!activeAcl.defaultDeny) {
    return {
      ...base,
      allowed: true,
      reason: 'default_allow',
      grantId: jitGrantId,
    };
  }

  if (jitGrantId) {
    return {
      ...base,
      allowed: true,
      reason: 'jit_grant',
      grantId: jitGrantId,
    };
  }

  return {
    ...base,
    allowed: false,
    reason: 'default_deny',
    ruleId: activeAcl.id,
  };
}

@Injectable()
export class DataNodesService {
  private readonly logger = new Logger(DataNodesService.name);
  private readonly turns = new KeyedTurns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly adminNodes: AdminNodeService,
    private readonly events: ControlEventsService,
    private readonly prometheus: PrometheusClient,
    private readonly sealer: SealService,
    private readonly realms: RealmService,
  ) {}

  // --- cluster health -------------------------------------------------------

  async clusterHealth(
    realmIds: readonly string[] | null,
    operatedRealmIds: ReadonlySet<string> | 'all' = new Set(),
  ): Promise<DataClusterHealthView> {
    if (realmIds !== null && realmIds.length === 0) {
      return {
        prometheus: this.prometheus.configured() ? 'ok' : 'none',
        dataNodes: 0,
        zones: [],
        nodes: [],
        metrics: emptyMetrics(),
        activeFreezes: 0,
        wormBuckets: 0,
        buckets: 0,
        events24h: { ops: 0, refused: 0, canaryHits: 0, bitrot: 0, repairs: 0 },
      };
    }

    const since = new Date(Date.now() - DAY_MS);
    const now = new Date();
    const realmList = realmIds === null ? null : [...realmIds];

    const [nodeRows, bucketRows, freezeRows, opStats, genesisHex] =
      await Promise.all([
        this.db
          .select({
            id: nodes.id,
            realmId: nodes.realmId,
            name: nodes.name,
            anchorId: nodes.anchorId,
            role: nodes.role,
            dataNode: nodes.dataNode,
            dataZone: nodes.dataZone,
            dataS3Endpoint: nodes.dataS3Endpoint,
            dataMaxSize: nodes.dataMaxSize,
            address: nodes.address,
            dataS3AccessKeyId: nodes.dataS3AccessKeyId,
            taints: nodes.taints,
            taintGrant: nodes.taintGrant,
            taintsMovedAt: nodes.taintsMovedAt,
            status: nodes.status,
          })
          .from(nodes)
          .where(
            and(
              realmList ? inArray(nodes.realmId, realmList) : undefined,
              eq(nodes.status, 'active'),
              eq(nodes.dataNode, true),
            ),
          )
          .orderBy(desc(nodes.issuedAt)),
        this.db
          .select({ id: dataBuckets.id })
          .from(dataBuckets)
          .where(
            realmList ? inArray(dataBuckets.realmId, realmList) : undefined,
          ),
        this.db
          .select({
            realmId: realmPolicies.realmId,
            targetKey: realmPolicies.targetKey,
            targetSecondary: realmPolicies.targetSecondary,
            notAfter: realmPolicies.notAfter,
          })
          .from(realmPolicies)
          .where(
            and(
              realmList ? inArray(realmPolicies.realmId, realmList) : undefined,
              eq(realmPolicies.kind, 'data-freeze'),
              eq(realmPolicies.status, 'active'),
            ),
          ),
        this.db
          .select({
            op: dataOpRecords.op,
            outcome: dataOpRecords.outcome,
            cnt: sql<number>`count(*)::int`,
          })
          .from(dataOpRecords)
          .where(
            and(
              realmList ? inArray(dataOpRecords.realmId, realmList) : undefined,
              gte(dataOpRecords.observedAt, since),
            ),
          )
          .groupBy(dataOpRecords.op, dataOpRecords.outcome),
        this.realms.genesisOrNull(),
      ]);
    const deriveOverlayIpv6 = overlayIpv6Deriver(genesisHex);

    const liveFreezes = freezeRows.filter(
      (f) => !f.notAfter || f.notAfter.getTime() > now.getTime(),
    );
    const wormBuckets = new Set(
      liveFreezes
        .filter((f) => !f.targetSecondary && f.targetKey)
        .map((f) => `${f.realmId}\0${f.targetKey}`),
    ).size;

    const zoneMap = new Map<string, number>();
    for (const n of nodeRows) {
      const z = n.dataZone || 'unassigned';
      zoneMap.set(z, (zoneMap.get(z) ?? 0) + 1);
    }

    const events24h = {
      ops: 0,
      refused: 0,
      canaryHits: 0,
      bitrot: 0,
      repairs: 0,
    };
    for (const row of opStats) {
      const n = Number(row.cnt);
      events24h.ops += n;
      if (row.outcome === 'refused') events24h.refused += n;
      if (row.op === 'CANARY_HIT') events24h.canaryHits += n;
      if (row.op === 'BITROT_DETECTED') events24h.bitrot += n;
      if (row.op === 'SHARD_REPAIR') events24h.repairs += n;
    }

    const matcher = nodesMatcher(nodeRows.map((n) => n.id));
    const promResult = await fromStore(
      this.prometheus.configured() && Boolean(matcher),
      async () => {
        // Two batched instant queries total regardless of fleet size:
        // 1. Raw anchor_data_* series (all 16 metrics are emitted label-free
        //    by anchor, so every metric is deduplicated per (node, field) by
        //    newest sample timestamp so label changes such as node renames
        //    never double-count overlapping series).
        // 2. Per-metric label_replace(timestamp(...), "__guardian_metric", ...)
        //    union across anchor_connections and all 16 anchor_data_* metrics
        //    (never the instant query evaluation timestamp) for both node
        //    liveness and per-series freshness. A non-__name__ label is
        //    required because Prometheus `or` ignores `__name__` under default
        //    ignoring(), so label_replace(..., "__name__", ...) lets
        //    anchor_connections shadow every anchor_data_* branch with the
        //    same labelset.
        const timestampQuery = DATA_TIMESTAMP_METRICS.map(
          (metric) =>
            `label_replace(timestamp(${metric}{${matcher}}), "__guardian_metric", "${metric}", "", "")`,
        ).join(' or ');
        const [metricSamples, seenSamples] = await Promise.all([
          this.prometheus.instant(
            `{__name__=~"anchor_data_(${DATA_METRIC_SUFFIXES})",${matcher}}`,
          ),
          this.prometheus.instant(timestampQuery),
        ]);

        const lastSeenByNode = new Map<string, number>();
        const seenBySeries = new Map<string, number>();
        for (const sample of seenSamples) {
          const nodeId = sample.labels.guardian_node;
          if (!nodeId || !Number.isFinite(sample.value) || sample.value <= 0) {
            continue;
          }
          const keyLabels: Record<string, string> = { ...sample.labels };
          const metricName = keyLabels.__guardian_metric;
          if (metricName) {
            keyLabels.__name__ = metricName;
          }
          delete keyLabels.__guardian_metric;
          const sk = metricSeriesKey(keyLabels);
          const prevSeriesTs = seenBySeries.get(sk);
          if (prevSeriesTs === undefined || sample.value > prevSeriesTs) {
            seenBySeries.set(sk, sample.value);
          }
          const prev = lastSeenByNode.get(nodeId);
          if (prev === undefined || sample.value > prev) {
            lastSeenByNode.set(nodeId, sample.value);
          }
        }

        const totals = emptyMetrics();
        const byNode = new Map<string, DataClusterMetrics>();
        const winnerByNodeField = new Map<
          string,
          { ts: number; seriesKey: string }
        >();
        for (const sample of metricSamples) {
          const field = DATA_CLUSTER_METRIC_FIELDS.get(sample.labels.__name__);
          if (!field || !Number.isFinite(sample.value)) continue;
          const nodeId = sample.labels.guardian_node;
          if (!nodeId) continue;
          let nodeMetrics = byNode.get(nodeId);
          if (!nodeMetrics) {
            nodeMetrics = emptyMetrics();
            byNode.set(nodeId, nodeMetrics);
          }
          const seriesKey = metricSeriesKey(sample.labels);
          const sampleTs = seenBySeries.get(seriesKey) ?? -Infinity;
          const fk = `${nodeId}\0${field}`;
          const prev = winnerByNodeField.get(fk);
          if (
            prev !== undefined &&
            (sampleTs < prev.ts ||
              (sampleTs === prev.ts && seriesKey <= prev.seriesKey))
          ) {
            continue;
          }
          winnerByNodeField.set(fk, { ts: sampleTs, seriesKey });
          nodeMetrics[field] = sample.value;
        }

        for (const nodeMetrics of byNode.values()) {
          for (const field of DATA_CLUSTER_FIELDS) {
            const value = nodeMetrics[field];
            if (value !== null) {
              totals[field] = (totals[field] ?? 0) + value;
            }
          }
        }

        return { totals, byNode, lastSeenByNode };
      },
    );

    const promOk = promResult.prometheus === 'ok';
    const nowMs = now.getTime();

    return {
      prometheus: promResult.prometheus,
      dataNodes: nodeRows.length,
      zones: [...zoneMap.entries()].map(([zone, count]) => ({ zone, count })),
      nodes: nodeRows.map((n) => {
        const accessKeyId = n.dataS3AccessKeyId ?? null;
        const canSeeCompartments =
          operatedRealmIds === 'all' || operatedRealmIds.has(n.realmId);
        let compartments: string[] = [];
        let compartmentsRedacted = true;
        if (canSeeCompartments) {
          const { taints, unsealFailed } = this.readNodeCompartments(n);
          compartmentsRedacted = unsealFailed;
          compartments = unsealFailed ? [] : taints;
        }

        const nodeMetrics = promOk ? promResult.byNode?.get(n.id) : undefined;
        const seenSec = promOk
          ? promResult.lastSeenByNode?.get(n.id)
          : undefined;
        const lastSeen =
          seenSec !== undefined ? new Date(seenSec * 1000).toISOString() : null;
        const online =
          seenSec !== undefined
            ? nowMs - seenSec * 1000 <= DATA_NODE_FRESH_MS
            : null;

        return {
          id: n.id,
          realmId: n.realmId,
          name: n.name,
          anchorId: n.anchorId,
          role: n.role,
          dataNode: n.dataNode,
          dataZone: n.dataZone ?? null,
          dataS3Endpoint: n.dataS3Endpoint ?? null,
          dataMaxSize: n.dataMaxSize ?? null,
          address: n.address ?? null,
          overlayIpv6: deriveOverlayIpv6(n.anchorId),
          dataS3AccessKeyId: accessKeyId,
          hasSavedS3Credentials: accessKeyId !== null,
          status: n.status,
          online,
          lastSeen,
          compartments,
          compartmentsRedacted,
          storedBytes: nodeMetrics?.storedBytes ?? null,
          availableBytes: nodeMetrics?.availableBytes ?? null,
          maxBytes: nodeMetrics?.maxBytes ?? null,
          diskFreeBytes: nodeMetrics?.diskFreeBytes ?? null,
          diskTotalBytes: nodeMetrics?.diskTotalBytes ?? null,
          objects: nodeMetrics?.objects ?? null,
          shards: nodeMetrics?.shards ?? null,
          buckets: nodeMetrics?.buckets ?? null,
          activeStreams: nodeMetrics?.activeStreams ?? null,
        };
      }),
      metrics: promOk && promResult.totals ? promResult.totals : emptyMetrics(),
      activeFreezes: liveFreezes.length,
      wormBuckets,
      buckets: bucketRows.length,
      events24h,
    };
  }

  /**
   * Unseals a data node's active compartments using the same precedence as
   * `ConfluxNodeService.compartmentsOf` (`taintGrant` when `taintsMovedAt` is
   * set, otherwise commissioned `taints`). Never logs raw taints or secret
   * errors; marks `unsealFailed` so callers fail closed to redacted.
   */
  private readNodeCompartments(node: {
    id: string;
    anchorId: string;
    taints: Sealed | null | undefined;
    taintGrant: Sealed | null | undefined;
    taintsMovedAt: Date | null | undefined;
  }): { taints: string[]; unsealFailed: boolean } {
    try {
      if (node.taintGrant && node.taintsMovedAt) {
        const parsed = JSON.parse(
          this.sealer
            .open(node.taintGrant, sealedAt(nodes.taintGrant, node.anchorId))
            .toString('utf8'),
        ) as { taints?: unknown };
        if (
          !parsed ||
          !Array.isArray(parsed.taints) ||
          !parsed.taints.every((t) => typeof t === 'string')
        ) {
          this.logger.warn(
            `Could not unseal compartments for data node ${node.id}; redacting.`,
          );
          return { taints: [], unsealFailed: true };
        }
        return { taints: parsed.taints, unsealFailed: false };
      }
      if (!node.taints) {
        return { taints: [], unsealFailed: false };
      }
      const parsed = JSON.parse(
        this.sealer
          .open(node.taints, sealedAt(nodes.taints, node.anchorId))
          .toString('utf8'),
      ) as unknown;
      if (
        !Array.isArray(parsed) ||
        !parsed.every((t) => typeof t === 'string')
      ) {
        this.logger.warn(
          `Could not unseal compartments for data node ${node.id}; redacting.`,
        );
        return { taints: [], unsealFailed: true };
      }
      return { taints: parsed, unsealFailed: false };
    } catch {
      this.logger.warn(
        `Could not unseal compartments for data node ${node.id}; redacting.`,
      );
      return { taints: [], unsealFailed: true };
    }
  }

  // --- S3 credentials -------------------------------------------------------

  /**
   * Seals and stores an operator-supplied SigV4 `(accessKeyId, secretAccessKey)`
   * pair on an active data node. Never returns or logs `secretAccessKey`.
   */
  async saveS3Credentials(
    realmId: string,
    nodeId: string,
    dto: SaveDataS3CredentialsDto,
    actor: Actor,
  ): Promise<DataS3CredentialsView> {
    const err = validateS3Credentials(dto.accessKeyId, dto.secretAccessKey);
    if (err) throw new BadRequestException(err);

    const view = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          id: nodes.id,
          anchorId: nodes.anchorId,
          status: nodes.status,
          dataNode: nodes.dataNode,
        })
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, nodeId)))
        .limit(1)
        .for('update');

      if (!row) throw new NotFoundException('Node not found.');
      if (row.status !== 'active') {
        throw new ConflictException(
          'Node is revoked; S3 credentials cannot be saved.',
        );
      }
      if (!row.dataNode) {
        throw new ConflictException(
          'S3 credentials require a node commissioned with dataNode: true.',
        );
      }

      const sealed = this.sealer.seal(
        Buffer.from(dto.secretAccessKey, 'utf8'),
        sealedAt(nodes.dataS3SecretSealed, row.anchorId),
      );
      await tx
        .update(nodes)
        .set({
          dataS3AccessKeyId: dto.accessKeyId,
          dataS3SecretSealed: sealed,
        })
        .where(eq(nodes.id, row.id));

      await tx.insert(controlEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        realmId,
        nodeId,
        action: 'data-s3-credentials-saved',
        outcome: 'done',
        details: { accessKeyId: dto.accessKeyId },
        sourceAddr: actor.sourceAddr,
      });

      return {
        nodeId: row.id,
        dataS3AccessKeyId: dto.accessKeyId,
        hasSavedS3Credentials: true,
      };
    });

    const by = actor.username ?? actor.subject;
    this.logger.log(
      `Control data-s3-credentials-saved done: node ${nodeId} ` +
        `in realm ${realmId} by ${by} from ${actor.sourceAddr ?? 'unknown'} ` +
        `${JSON.stringify({ accessKeyId: dto.accessKeyId })}`,
    );
    return view;
  }

  /** Clears both saved S3 credential columns on a data node (including revoked nodes). */
  async clearS3Credentials(
    realmId: string,
    nodeId: string,
    actor: Actor,
  ): Promise<DataS3CredentialsView> {
    const view = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          id: nodes.id,
          dataNode: nodes.dataNode,
        })
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, nodeId)))
        .limit(1)
        .for('update');

      if (!row) throw new NotFoundException('Node not found.');
      if (!row.dataNode) {
        throw new ConflictException(
          'S3 credentials require a node commissioned with dataNode: true.',
        );
      }

      await tx
        .update(nodes)
        .set({
          dataS3AccessKeyId: null,
          dataS3SecretSealed: null,
        })
        .where(eq(nodes.id, row.id));

      await tx.insert(controlEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        realmId,
        nodeId,
        action: 'data-s3-credentials-cleared',
        outcome: 'done',
        details: {},
        sourceAddr: actor.sourceAddr,
      });

      return {
        nodeId: row.id,
        dataS3AccessKeyId: null,
        hasSavedS3Credentials: false,
      };
    });

    const by = actor.username ?? actor.subject;
    this.logger.log(
      `Control data-s3-credentials-cleared done: node ${nodeId} ` +
        `in realm ${realmId} by ${by} from ${actor.sourceAddr ?? 'unknown'}`,
    );
    return view;
  }

  // --- buckets --------------------------------------------------------------

  async listBuckets(realmId: string): Promise<DataBucketView[]> {
    const since = new Date(Date.now() - DAY_MS);
    const now = Date.now();
    const [rows, opCounts, policies] = await Promise.all([
      this.db
        .select()
        .from(dataBuckets)
        .where(eq(dataBuckets.realmId, realmId))
        .orderBy(dataBuckets.name),
      this.db
        .select({
          bucket: dataOpRecords.bucket,
          outcome: dataOpRecords.outcome,
          cnt: sql<number>`count(*)::int`,
        })
        .from(dataOpRecords)
        .where(
          and(
            eq(dataOpRecords.realmId, realmId),
            gte(dataOpRecords.observedAt, since),
          ),
        )
        .groupBy(dataOpRecords.bucket, dataOpRecords.outcome),
      this.db
        .select()
        .from(realmPolicies)
        .where(
          and(
            eq(realmPolicies.realmId, realmId),
            inArray(realmPolicies.kind, ['data-acl', 'data-freeze']),
            eq(realmPolicies.status, 'active'),
          ),
        ),
    ]);

    const opsByBucket = new Map<string, { ops: number; refused: number }>();
    for (const r of opCounts) {
      if (!r.bucket) continue;
      const cur = opsByBucket.get(r.bucket) ?? { ops: 0, refused: 0 };
      const c = Number(r.cnt);
      cur.ops += c;
      if (r.outcome === 'refused') cur.refused += c;
      opsByBucket.set(r.bucket, cur);
    }

    const liveAcls = policies.filter(
      (p) => p.kind === 'data-acl' && !isPast(p.notAfter, now),
    );
    const liveFreezes = policies.filter(
      (p) => p.kind === 'data-freeze' && !isPast(p.notAfter, now),
    );

    return rows.map((b) => {
      const acl =
        liveAcls.find((a) => a.targetKey === b.name) ??
        liveAcls.find((a) => a.targetKey === '');
      const aclSpec = acl?.spec as unknown as Partial<DataAclSpec> | undefined;
      const freezes = liveFreezes.filter(
        (f) => !f.targetKey || f.targetKey === b.name,
      );
      const stats = opsByBucket.get(b.name) ?? { ops: 0, refused: 0 };
      return {
        ...toDataBucketBase(b),
        ops24h: stats.ops,
        refused24h: stats.refused,
        hasAcl: Boolean(acl),
        aclDefaultDeny: acl ? (aclSpec?.defaultDeny ?? true) : null,
        canaryEnabled: Boolean(
          aclSpec?.canaryBucket || (aclSpec?.canaryPrefixes?.length ?? 0) > 0,
        ),
        wormLocked: freezes.some((f) => !f.targetSecondary),
        activeFreezes: freezes.length,
      };
    });
  }

  async createBucket(
    realmId: string,
    dto: CreateDataBucketDto,
    actor: Actor,
  ): Promise<DataBucketView> {
    const name = dto.name.trim();
    const err = validateBucketName(name);
    if (err) throw new BadRequestException(err);

    try {
      const [inserted] = await this.db
        .insert(dataBuckets)
        .values({
          realmId,
          name,
          description: dto.description?.trim() || null,
          resilienceNote: dto.resilienceNote?.trim() || null,
          createdBySubject: actor.subject,
          createdByUsername: actor.username,
        })
        .returning();

      await this.events.record({
        actor,
        realmId,
        nodeId: null,
        action: 'data-bucket-registered',
        outcome: 'done',
        details: { bucketId: inserted.id, bucket: inserted.name },
      });

      return {
        ...toDataBucketBase(inserted),
        ops24h: 0,
        refused24h: 0,
        hasAcl: false,
        aclDefaultDeny: null,
        canaryEnabled: false,
        wormLocked: false,
        activeFreezes: 0,
      };
    } catch (error) {
      if (pgErrorCode(error) === UNIQUE_VIOLATION) {
        throw new ConflictException(`Bucket "${name}" is already registered.`);
      }
      throw error;
    }
  }

  async updateBucket(
    realmId: string,
    bucketId: string,
    dto: UpdateDataBucketDto,
    actor: Actor,
  ): Promise<DataBucketView> {
    const [updated] = await this.db
      .update(dataBuckets)
      .set({
        ...(dto.description !== undefined
          ? { description: dto.description.trim() || null }
          : {}),
        ...(dto.resilienceNote !== undefined
          ? { resilienceNote: dto.resilienceNote.trim() || null }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(eq(dataBuckets.realmId, realmId), eq(dataBuckets.id, bucketId)),
      )
      .returning();

    if (!updated) throw new NotFoundException('Bucket not found.');

    await this.events.record({
      actor,
      realmId,
      nodeId: null,
      action: 'data-bucket-updated',
      outcome: 'done',
      details: { bucketId: updated.id, bucket: updated.name },
    });

    const list = await this.listBuckets(realmId);
    return (
      list.find((b) => b.id === updated.id) ?? {
        ...toDataBucketBase(updated),
        ops24h: 0,
        refused24h: 0,
        hasAcl: false,
        aclDefaultDeny: null,
        canaryEnabled: false,
        wormLocked: false,
        activeFreezes: 0,
      }
    );
  }

  async deleteBucket(
    realmId: string,
    bucketId: string,
    actor: Actor,
  ): Promise<{ id: string; deleted: true }> {
    const [deleted] = await this.db
      .delete(dataBuckets)
      .where(
        and(eq(dataBuckets.realmId, realmId), eq(dataBuckets.id, bucketId)),
      )
      .returning();

    if (!deleted) throw new NotFoundException('Bucket not found.');

    await this.events.record({
      actor,
      realmId,
      nodeId: null,
      action: 'data-bucket-deleted',
      outcome: 'done',
      details: { bucketId: deleted.id, bucket: deleted.name },
    });

    return { id: deleted.id, deleted: true };
  }

  // --- data ACLs ------------------------------------------------------------

  async listAcls(
    realmId: string,
    includeTaints: boolean,
    includeIdpProvenance = false,
  ): Promise<DataAclView[]> {
    await this.sweepExpired(realmId);
    const rows = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.kind, 'data-acl'),
          inArray(realmPolicies.status, ['active', 'paused']),
        ),
      )
      .orderBy(desc(realmPolicies.updatedAt));
    const provenance = includeIdpProvenance
      ? await resolveIdpProvenance(this.db, rows)
      : null;
    return rows.map((r) =>
      toDataAclView(
        r,
        includeTaints,
        provenance?.get(r.id) ?? [],
        includeIdpProvenance,
      ),
    );
  }

  async getAcl(
    realmId: string,
    aclId: string,
    includeTaints: boolean,
    includeIdpProvenance = false,
  ): Promise<DataAclView> {
    const row = await this.findPolicy(realmId, aclId, 'data-acl');
    if (!row || row.status === 'deleted') {
      throw new NotFoundException('Data ACL not found.');
    }
    const provenance = includeIdpProvenance
      ? await resolveIdpProvenance(this.db, [row])
      : null;
    return toDataAclView(
      row,
      includeTaints,
      provenance?.get(row.id) ?? [],
      includeIdpProvenance,
    );
  }

  async createAcl(
    realmId: string,
    dto: CreateDataAclDto,
    actor: Actor,
    includeTaints: boolean,
    includeIdpProvenance = false,
    sourceIdpRuleId?: string | null,
  ): Promise<DataAclView> {
    const checked = validateDataAclSpec(dto.spec);
    if (checked.error || !checked.spec) {
      throw new BadRequestException(checked.error ?? 'Invalid ACL spec.');
    }
    const spec = checked.spec;
    const sensitive = collectPolicySpecTaints('data-acl', spec);
    const notAfter = parseFutureNotAfter(dto.notAfter, 'data ACL');
    const targetKey = spec.bucket;

    return this.turns.run(`${realmId}:data-acl:${targetKey}`, async () => {
      await this.sweepExpired(realmId);
      const existing = await this.findLiveAclByBucket(realmId, targetKey);
      if (existing) {
        throw new ConflictException(
          targetKey
            ? `A live data ACL already exists for bucket "${targetKey}".`
            : 'A live realm-default data ACL already exists.',
        );
      }

      const reached = await runWireAction({
        events: this.events,
        logger: this.logger,
        realmId,
        nodeId: null,
        action: 'data-acl-published',
        actor,
        details: {
          bucket: targetKey,
          taintCount: sensitive.length,
        },
        sensitive,
        fallbackMessage: 'Failed to publish data ACL.',
        fn: () =>
          this.adminNodes.withPower(realmId, 'data', async (client) => {
            const res = await client.publishDataAcl(
              toProtoDataAcl(spec),
              toNanos(notAfter),
              DATA_TIMEOUT_MS,
            );
            return res.reached;
          }),
      });

      let saved: RealmPolicyRow;
      try {
        const [inserted] = await this.db
          .insert(realmPolicies)
          .values({
            realmId,
            kind: 'data-acl',
            targetKey,
            targetSecondary: '',
            name:
              dto.name?.trim() ||
              (targetKey ? `${targetKey} ACL` : 'Realm default ACL'),
            spec: spec as unknown as Record<string, unknown>,
            status: 'active',
            notAfter,
            reached,
            publishedAt: new Date(),
            ...(sourceIdpRuleId !== undefined ? { sourceIdpRuleId } : {}),
            createdBySubject: actor.subject,
            createdByUsername: actor.username,
            updatedBySubject: actor.subject,
            updatedByUsername: actor.username,
          })
          .returning();
        saved = inserted;
      } catch (dbError) {
        await this.reconcileAclWireToDb(realmId, targetKey);
        if (pgErrorCode(dbError) === UNIQUE_VIOLATION) {
          throw new ConflictException(
            'A live data ACL for this bucket was published concurrently; please refresh and retry.',
          );
        }
        throw dbError;
      }

      await this.events.record({
        actor,
        realmId,
        nodeId: null,
        action: 'data-acl-published',
        outcome: 'done',
        details: {
          policyId: saved.id,
          bucket: targetKey,
          reached,
          notAfter: notAfter ? notAfter.toISOString() : null,
          taintCount: sensitive.length,
        },
      });

      const provenance = includeIdpProvenance
        ? await resolveIdpProvenance(this.db, [saved])
        : null;
      return toDataAclView(
        saved,
        includeTaints,
        provenance?.get(saved.id) ?? [],
        includeIdpProvenance,
      );
    });
  }

  async updateAcl(
    realmId: string,
    aclId: string,
    dto: UpdateDataAclDto,
    actor: Actor,
    includeTaints: boolean,
    expectedUpdatedAt?: Date,
    includeIdpProvenance = false,
  ): Promise<DataAclView> {
    const loaded = await this.findPolicy(realmId, aclId, 'data-acl');
    if (!loaded || loaded.status === 'deleted') {
      throw new NotFoundException('Data ACL not found.');
    }

    return this.turns.run(
      `${realmId}:data-acl:${loaded.targetKey}`,
      async () => {
        await this.sweepExpired(realmId);
        const existing = await this.findPolicy(realmId, aclId, 'data-acl');
        if (!existing || existing.status === 'deleted') {
          throw new NotFoundException('Data ACL not found.');
        }
        if (
          expectedUpdatedAt &&
          existing.updatedAt instanceof Date &&
          existing.updatedAt.getTime() !== expectedUpdatedAt.getTime()
        ) {
          throw new ConflictException(
            'Data ACL changed concurrently; please refresh and retry.',
          );
        }
        if (
          existing.status === 'expired' ||
          (existing.status === 'active' && isPast(existing.notAfter))
        ) {
          throw new ConflictException(
            'Cannot update an expired data ACL; create a new one.',
          );
        }
        if (existing.status === 'paused') {
          throw new ConflictException(
            'Cannot update a paused data ACL; resume or delete it first.',
          );
        }

        let nextSpec = existing.spec as unknown as DataAclSpec;
        if (dto.spec !== undefined) {
          const checked = validateDataAclSpec(dto.spec);
          if (checked.error || !checked.spec) {
            throw new BadRequestException(checked.error ?? 'Invalid ACL spec.');
          }
          if (checked.spec.bucket !== existing.targetKey) {
            throw new BadRequestException(
              'Cannot change the target bucket of an existing data ACL; delete and create a new one.',
            );
          }
          nextSpec = checked.spec;
        }

        const nextNotAfter =
          dto.notAfter === undefined
            ? existing.notAfter
            : parseFutureNotAfter(dto.notAfter, 'data ACL');

        const sensitive = [
          ...new Set([
            ...collectPolicySpecTaints('data-acl', existing.spec),
            ...collectPolicySpecTaints('data-acl', nextSpec),
          ]),
        ];

        const reached = await runWireAction({
          events: this.events,
          logger: this.logger,
          realmId,
          nodeId: null,
          action: 'data-acl-published',
          actor,
          details: {
            policyId: existing.id,
            bucket: existing.targetKey,
            taintCount: sensitive.length,
          },
          sensitive,
          fallbackMessage: 'Failed to update data ACL.',
          fn: () =>
            this.adminNodes.withPower(realmId, 'data', async (client) => {
              const res = await client.publishDataAcl(
                toProtoDataAcl(nextSpec),
                toNanos(nextNotAfter),
                DATA_TIMEOUT_MS,
              );
              return res.reached;
            }),
        });

        const clearSourceIdpRuleId = shouldClearSourceIdpRuleId(
          existing.sourceIdpRuleId,
          nextSpec,
          dto.spec !== undefined,
        );
        let updated: RealmPolicyRow | undefined;
        try {
          const rows = await this.db
            .update(realmPolicies)
            .set({
              name:
                dto.name !== undefined
                  ? dto.name.trim() || existing.name
                  : existing.name,
              spec: nextSpec as unknown as Record<string, unknown>,
              notAfter: nextNotAfter,
              reached,
              ...(clearSourceIdpRuleId ? { sourceIdpRuleId: null } : {}),
              publishedAt: new Date(),
              updatedAt: new Date(),
              updatedBySubject: actor.subject,
              updatedByUsername: actor.username,
            })
            .where(
              and(
                eq(realmPolicies.id, existing.id),
                eq(realmPolicies.status, existing.status),
                eq(realmPolicies.updatedAt, existing.updatedAt),
              ),
            )
            .returning();
          updated = rows[0];
        } catch (dbError) {
          await this.reconcileAclWireToDb(realmId, existing.targetKey);
          throw dbError;
        }

        if (!updated) {
          await this.reconcileAclWireToDb(realmId, existing.targetKey);
          throw new ConflictException(
            'Data ACL changed concurrently; please refresh and retry.',
          );
        }

        await this.events.record({
          actor,
          realmId,
          nodeId: null,
          action: 'data-acl-published',
          outcome: 'done',
          details: {
            policyId: updated.id,
            bucket: existing.targetKey,
            reached,
            notAfter: nextNotAfter ? nextNotAfter.toISOString() : null,
            taintCount: sensitive.length,
          },
        });

        const provenance = includeIdpProvenance
          ? await resolveIdpProvenance(this.db, [updated])
          : null;
        return toDataAclView(
          updated,
          includeTaints,
          provenance?.get(updated.id) ?? [],
          includeIdpProvenance,
        );
      },
    );
  }

  async deleteAcl(
    realmId: string,
    aclId: string,
    actor: Actor,
    expectedUpdatedAt?: Date,
  ): Promise<{ id: string; status: 'deleted'; reached: number }> {
    const loaded = await this.findPolicy(realmId, aclId, 'data-acl');
    if (!loaded || loaded.status === 'deleted') {
      throw new NotFoundException('Data ACL not found.');
    }

    return this.turns.run(
      `${realmId}:data-acl:${loaded.targetKey}`,
      async () => {
        const existing = await this.findPolicy(realmId, aclId, 'data-acl');
        if (!existing || existing.status === 'deleted') {
          throw new NotFoundException('Data ACL not found.');
        }
        if (
          expectedUpdatedAt &&
          existing.updatedAt instanceof Date &&
          existing.updatedAt.getTime() !== expectedUpdatedAt.getTime()
        ) {
          throw new ConflictException(
            'Data ACL changed concurrently; please reload and retry.',
          );
        }
        const sensitive = collectPolicySpecTaints('data-acl', existing.spec);
        let reached = 0;
        if (existing.status === 'active' && !isPast(existing.notAfter)) {
          reached = await runWireAction({
            events: this.events,
            logger: this.logger,
            realmId,
            nodeId: null,
            action: 'data-acl-deleted',
            actor,
            details: {
              policyId: existing.id,
              bucket: existing.targetKey,
              taintCount: sensitive.length,
            },
            sensitive,
            fallbackMessage: 'Failed to delete data ACL.',
            fn: () =>
              this.adminNodes.withPower(realmId, 'data', async (client) => {
                try {
                  const res = await client.deleteDataAcl(
                    existing.targetKey,
                    DATA_TIMEOUT_MS,
                  );
                  return res.reached;
                } catch (err) {
                  if (isMissingWirePolicyError(err)) return 0;
                  throw err;
                }
              }),
          });
        }

        const deletedRows = await this.db
          .update(realmPolicies)
          .set({
            status: 'deleted',
            reached,
            deletedAt: new Date(),
            deletedBySubject: actor.subject,
            deletedByUsername: actor.username,
            updatedAt: new Date(),
            updatedBySubject: actor.subject,
            updatedByUsername: actor.username,
          })
          .where(
            and(
              eq(realmPolicies.id, existing.id),
              eq(realmPolicies.status, existing.status),
              eq(realmPolicies.updatedAt, existing.updatedAt),
            ),
          )
          .returning();
        if (!deletedRows[0]) {
          await this.reconcileAclWireToDb(realmId, existing.targetKey);
          throw new ConflictException(
            'Data ACL changed concurrently; please refresh and retry.',
          );
        }

        await this.events.record({
          actor,
          realmId,
          nodeId: null,
          action: 'data-acl-deleted',
          outcome: 'done',
          details: {
            policyId: existing.id,
            bucket: existing.targetKey,
            reached,
            taintCount: sensitive.length,
          },
        });

        return { id: existing.id, status: 'deleted', reached };
      },
    );
  }

  async simulateAccess(
    realmId: string,
    dto: SimulateDataAclDto,
    includeTaints: boolean,
  ): Promise<DataSimulationResult> {
    const bucket = dto.bucket.trim();
    const bErr = validateBucketName(bucket);
    if (bErr) throw new BadRequestException(bErr);
    const key = dto.key ?? '';
    const kErr = validateKeyPrefix(key, false);
    if (kErr) throw new BadRequestException(kErr);

    const rows = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          inArray(realmPolicies.kind, ['data-acl', 'data-freeze']),
          eq(realmPolicies.status, 'active'),
        ),
      );

    const now = Date.now();
    let acls: DataAclSpec[] = rows
      .filter((r) => r.kind === 'data-acl' && !isPast(r.notAfter, now))
      .map((r) => r.spec as unknown as DataAclSpec);

    if (dto.draftSpec !== undefined) {
      const checked = validateDataAclSpec(dto.draftSpec);
      if (checked.error || !checked.spec) {
        throw new BadRequestException(checked.error ?? 'Invalid draftSpec.');
      }
      acls = [
        checked.spec,
        ...acls.filter((a) => a.bucket !== checked.spec!.bucket),
      ];
    }

    const freezes = rows
      .filter((r) => r.kind === 'data-freeze' && !isPast(r.notAfter, now))
      .map((r) => ({
        policy: r.spec as unknown as DataFreezeSpec,
        notAfter: r.notAfter,
      }));

    const effectiveAcl =
      acls.find((a) => a.bucket === bucket) ??
      acls.find((a) => a.bucket === '');
    const hasTaintInput =
      (dto.callerTaints?.length ?? 0) > 0 ||
      Boolean(
        effectiveAcl &&
        collectPolicySpecTaints('data-acl', effectiveAcl).length > 0,
      );
    if (hasTaintInput && !includeTaints) {
      throw new ForbiddenException(
        'Simulating taint-bearing data ACLs requires data-nodes:write operator access.',
      );
    }

    const result = evaluateDataAccess({
      callerAnchorId: dto.callerAnchorId,
      callerRealmPath: dto.callerRealmPath ?? [],
      callerTaints: includeTaints ? (dto.callerTaints ?? []) : [],
      callerQuarantined: dto.callerQuarantined === true,
      callerJitGrantIds: dto.callerJitGrantIds ?? [],
      bucket: dto.bucket.trim(),
      key,
      op: dto.op,
      acls,
      freezes,
      now,
    });

    return { ...result, taintsRedacted: false };
  }

  // --- data freezes ---------------------------------------------------------

  async listFreezes(realmId: string): Promise<DataFreezeView[]> {
    await this.sweepExpired(realmId);
    const rows = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.kind, 'data-freeze'),
          eq(realmPolicies.status, 'active'),
        ),
      )
      .orderBy(desc(realmPolicies.createdAt));
    return rows.map(toDataFreezeView);
  }

  async createFreeze(
    realmId: string,
    dto: CreateDataFreezeDto,
    actor: Actor,
    opts: { canDecoy: boolean; requireBoundedTtl: boolean },
  ): Promise<DataFreezeView> {
    const bucket = dto.bucket?.trim() ?? '';
    const suspect = dto.suspect?.trim() ?? '';
    const decoyBucket = dto.decoyBucket?.trim() ?? '';
    const reason = dto.reason?.trim() ?? '';
    const id = dto.id?.trim() || `frz-${Date.now()}`;

    const idErr = validateDataPolicyId(id, 'Freeze id');
    if (idErr) throw new BadRequestException(idErr);
    if (!bucket && !suspect) {
      throw new BadRequestException(
        'A data freeze must name a bucket, a suspect AnchorID, or both.',
      );
    }
    if (bucket) {
      const bErr = validateBucketName(bucket);
      if (bErr) throw new BadRequestException(bErr);
    }
    if (decoyBucket) {
      if (!opts.canDecoy) {
        throw new ForbiddenException(
          'Decoy-bucket redirects require both data-nodes:write and node-control:write permissions.',
        );
      }
      const dErr = validateBucketName(decoyBucket);
      if (dErr) throw new BadRequestException(dErr);
      if (!suspect) {
        throw new BadRequestException(
          'decoyBucket redirect requires a specific suspect AnchorID.',
        );
      }
      if (!bucket) {
        throw new BadRequestException(
          'decoyBucket redirect requires a target bucket.',
        );
      }
      if (decoyBucket === bucket) {
        throw new BadRequestException(
          'decoyBucket must differ from the target bucket.',
        );
      }
    }

    const notAfter = parseFutureNotAfter(dto.notAfter, 'data freeze');
    const mustBound =
      Boolean(suspect) || Boolean(decoyBucket) || opts.requireBoundedTtl;
    if (mustBound && !notAfter) {
      throw new BadRequestException(
        'A bounded future notAfter is required for suspect freezes, decoy redirects, and service-account calls.',
      );
    }
    if (
      notAfter &&
      mustBound &&
      notAfter.getTime() - Date.now() > MAX_DATA_FREEZE_TTL_MS
    ) {
      throw new BadRequestException('Freeze TTL must not exceed 7 days.');
    }

    const spec: DataFreezeSpec = { id, bucket, suspect, reason, decoyBucket };

    return this.turns.run(
      `${realmId}:data-freeze:${bucket}:${suspect}`,
      async () => {
        await this.sweepExpired(realmId);
        const existing = await this.findLiveFreeze(realmId, bucket, suspect);
        if (existing) {
          throw new ConflictException(
            'A live data freeze already exists for this target.',
          );
        }

        if (suspect) {
          await connectPeerBestEffort(this.adminNodes, realmId, suspect);
        }

        const reached = await runWireAction({
          events: this.events,
          logger: this.logger,
          realmId,
          nodeId: null,
          action: 'data-freeze-published',
          actor,
          details: {
            bucket,
            hasSuspect: Boolean(suspect),
            hasDecoy: Boolean(decoyBucket),
            notAfter: notAfter ? notAfter.toISOString() : null,
          },
          fallbackMessage: 'Failed to publish data freeze.',
          fn: () =>
            this.adminNodes.withPower(realmId, 'data', async (client) => {
              const res = await client.publishDataFreeze(
                spec,
                toNanos(notAfter),
                DATA_TIMEOUT_MS,
              );
              return res.reached;
            }),
        });

        let saved: RealmPolicyRow;
        try {
          const [inserted] = await this.db
            .insert(realmPolicies)
            .values({
              realmId,
              kind: 'data-freeze',
              targetKey: bucket,
              targetSecondary: suspect,
              name: bucket
                ? suspect
                  ? `${bucket} freeze (${suspect.slice(0, 12)})`
                  : `${bucket} WORM lock`
                : `Freeze (${suspect.slice(0, 12)})`,
              spec: spec as unknown as Record<string, unknown>,
              status: 'active',
              notAfter,
              reached,
              publishedAt: new Date(),
              createdBySubject: actor.subject,
              createdByUsername: actor.username,
              updatedBySubject: actor.subject,
              updatedByUsername: actor.username,
            })
            .returning();
          saved = inserted;
        } catch (dbError) {
          await this.reconcileFreezeWireToDb(realmId, bucket, suspect);
          if (pgErrorCode(dbError) === UNIQUE_VIOLATION) {
            throw new ConflictException(
              'A live data freeze for this target was published concurrently; please refresh and retry.',
            );
          }
          throw dbError;
        }

        await this.events.record({
          actor,
          realmId,
          nodeId: null,
          action: 'data-freeze-published',
          outcome: 'done',
          details: {
            policyId: saved.id,
            bucket,
            hasSuspect: Boolean(suspect),
            hasDecoy: Boolean(decoyBucket),
            reached,
            notAfter: notAfter ? notAfter.toISOString() : null,
          },
        });

        return toDataFreezeView(saved);
      },
    );
  }

  async deleteFreeze(
    realmId: string,
    freezeId: string,
    actor: Actor,
    canDecoy: boolean,
  ): Promise<{ id: string; status: 'deleted'; reached: number }> {
    const loaded = await this.findPolicy(realmId, freezeId, 'data-freeze');
    if (!loaded || loaded.status === 'deleted') {
      throw new NotFoundException('Data freeze not found.');
    }

    return this.turns.run(
      `${realmId}:data-freeze:${loaded.targetKey}:${loaded.targetSecondary}`,
      async () => {
        const existing = await this.findPolicy(
          realmId,
          freezeId,
          'data-freeze',
        );
        if (!existing || existing.status === 'deleted') {
          throw new NotFoundException('Data freeze not found.');
        }
        const spec = existing.spec as unknown as Partial<DataFreezeSpec>;
        if (spec.decoyBucket && !canDecoy) {
          throw new ForbiddenException(
            'Removing a decoy-bucket redirect requires both data-nodes:write and node-control:write permissions.',
          );
        }

        let reached = 0;
        if (existing.status === 'active' && !isPast(existing.notAfter)) {
          reached = await runWireAction({
            events: this.events,
            logger: this.logger,
            realmId,
            nodeId: null,
            action: 'data-freeze-deleted',
            actor,
            details: {
              policyId: existing.id,
              bucket: existing.targetKey,
              hasSuspect: Boolean(existing.targetSecondary),
              hasDecoy: Boolean(spec.decoyBucket),
            },
            fallbackMessage: 'Failed to remove data freeze.',
            fn: () =>
              this.adminNodes.withPower(realmId, 'data', async (client) => {
                try {
                  const res = await client.deleteDataFreeze(
                    existing.targetKey,
                    existing.targetSecondary,
                    DATA_TIMEOUT_MS,
                  );
                  return res.reached;
                } catch (err) {
                  if (isMissingWirePolicyError(err)) return 0;
                  throw err;
                }
              }),
          });
        }

        const deletedRows = await this.db
          .update(realmPolicies)
          .set({
            status: 'deleted',
            reached,
            deletedAt: new Date(),
            deletedBySubject: actor.subject,
            deletedByUsername: actor.username,
            updatedAt: new Date(),
            updatedBySubject: actor.subject,
            updatedByUsername: actor.username,
          })
          .where(
            and(
              eq(realmPolicies.id, existing.id),
              eq(realmPolicies.status, existing.status),
              eq(realmPolicies.updatedAt, existing.updatedAt),
            ),
          )
          .returning();
        if (!deletedRows[0]) {
          await this.reconcileFreezeWireToDb(
            realmId,
            existing.targetKey,
            existing.targetSecondary,
          );
          throw new ConflictException(
            'Data freeze changed concurrently; please refresh and retry.',
          );
        }

        await this.events.record({
          actor,
          realmId,
          nodeId: null,
          action: 'data-freeze-deleted',
          outcome: 'done',
          details: {
            policyId: existing.id,
            bucket: existing.targetKey,
            reached,
          },
        });

        return { id: existing.id, status: 'deleted', reached };
      },
    );
  }

  // --- data audit -----------------------------------------------------------

  private async buildAuditFilter(
    realmIds: readonly string[] | null,
    query: DataAuditQueryDto,
    ownedNodeFilter: string | null,
    db: Pick<Database, 'select'> = this.db,
  ): Promise<{
    empty: boolean;
    conds: SQL[];
    from: Date | undefined;
    to: Date | undefined;
  }> {
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    checkPeriod({ from, to });

    if (realmIds !== null && realmIds.length === 0) {
      return { empty: true, conds: [], from, to };
    }
    const realmList = realmIds === null ? null : [...realmIds];

    let allowedNodeIds: string[] | null = null;
    if (ownedNodeFilter) {
      const owned = await db
        .select({ id: nodes.id })
        .from(nodes)
        .where(
          and(
            realmList ? inArray(nodes.realmId, realmList) : undefined,
            eq(nodes.ownerSubject, ownedNodeFilter),
          ),
        );
      allowedNodeIds = owned.map((n) => n.id);
      if (allowedNodeIds.length === 0) {
        return { empty: true, conds: [], from, to };
      }
      if (query.nodeId && !allowedNodeIds.includes(query.nodeId)) {
        return { empty: true, conds: [], from, to };
      }
    }

    const conds: SQL[] = [];
    if (realmList) conds.push(inArray(dataOpRecords.realmId, realmList));
    if (allowedNodeIds) {
      conds.push(inArray(dataOpRecords.nodeId, allowedNodeIds));
    }
    if (query.bucket) conds.push(eq(dataOpRecords.bucket, query.bucket));
    if (query.op) conds.push(eq(dataOpRecords.op, query.op));
    if (query.outcome) conds.push(eq(dataOpRecords.outcome, query.outcome));
    if (query.nodeId) conds.push(eq(dataOpRecords.nodeId, query.nodeId));
    if (query.callerAnchorId) {
      conds.push(eq(dataOpRecords.callerAnchorId, query.callerAnchorId));
    }
    if (from) conds.push(gte(dataOpRecords.observedAt, from));
    if (to) conds.push(lte(dataOpRecords.observedAt, to));

    return { empty: false, conds, from, to };
  }

  private afterCursor(
    conds: SQL[],
    cursor: Cursor | undefined,
  ): SQL | undefined {
    const all = cursor
      ? [
          ...conds,
          or(
            lt(dataOpRecords.observedAt, cursor.at),
            and(
              eq(dataOpRecords.observedAt, cursor.at),
              lt(dataOpRecords.id, cursor.id),
            ),
          )!,
        ]
      : conds;
    return all.length > 0 ? and(...all) : undefined;
  }

  async queryAudit(
    realmIds: readonly string[] | null,
    query: DataAuditQueryDto,
    ownedNodeFilter: string | null,
  ): Promise<{ items: DataOpView[]; nextCursor: string | null }> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const filter = await this.buildAuditFilter(
      realmIds,
      query,
      ownedNodeFilter,
    );
    if (filter.empty) {
      return { items: [], nextCursor: null };
    }

    const limit = query.limit ?? 50;
    const rows = await this.db
      .select()
      .from(dataOpRecords)
      .where(this.afterCursor(filter.conds, cursor))
      .orderBy(desc(dataOpRecords.observedAt), desc(dataOpRecords.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);
    return {
      items: page.map(toDataOpView),
      nextCursor:
        hasMore && last
          ? encodeCursor({ at: last.observedAt, id: last.id })
          : null,
    };
  }

  /** Streams matching `data_op_records` as RFC-4180 CSV; see `streamCsv`. */
  auditCsv(
    realmIds: readonly string[] | null,
    query: DataAuditQueryDto,
    ownedNodeFilter: string | null,
  ): Readable {
    // Validate date range synchronously so bad periods return 400 before headers flush.
    checkPeriod({
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
    });

    type CsvRow = DataOpView & { at: Date };
    let cachedFilter: Awaited<
      ReturnType<DataNodesService['buildAuditFilter']>
    > | null = null;
    return streamCsv<CsvRow>(this.db, {
      header: [
        'observedAt',
        'id',
        'realmId',
        'nodeId',
        'op',
        'outcome',
        'callerAnchorId',
        'callerRealmPath',
        'bucket',
        'objectId',
        'manifestVersion',
        'shardIndex',
        'bytes',
        'latencyMs',
        'ruleId',
        'grantId',
        'pqcSuite',
      ],
      read: async (tx: Transaction, after, limit) => {
        cachedFilter ??= await this.buildAuditFilter(
          realmIds,
          query,
          ownedNodeFilter,
          tx,
        );
        if (cachedFilter.empty) return [];
        const rows = await tx
          .select()
          .from(dataOpRecords)
          .where(this.afterCursor(cachedFilter.conds, after))
          .orderBy(desc(dataOpRecords.observedAt), desc(dataOpRecords.id))
          .limit(limit);
        return rows.map((row) => ({
          ...toDataOpView(row),
          at: row.observedAt,
        }));
      },
      cells: (r) => [
        r.observedAt,
        r.id,
        r.realmId,
        r.nodeId,
        r.op,
        r.outcome,
        r.callerAnchorId,
        r.callerRealmPath,
        r.bucket,
        r.objectId,
        r.manifestVersion,
        r.shardIndex,
        r.bytes,
        r.latencyMs,
        r.ruleId,
        r.grantId,
        r.pqcSuite,
      ],
    });
  }

  // --- helpers & DB-truth wire reconciliation -------------------------------

  private async findPolicy(
    realmId: string,
    id: string,
    kind: 'data-acl' | 'data-freeze',
  ): Promise<RealmPolicyRow | null> {
    const [row] = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.id, id),
          eq(realmPolicies.kind, kind),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async findLiveAclByBucket(
    realmId: string,
    bucket: string,
  ): Promise<RealmPolicyRow | null> {
    const [row] = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.kind, 'data-acl'),
          eq(realmPolicies.targetKey, bucket),
          inArray(realmPolicies.status, ['active', 'paused']),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async findLiveFreeze(
    realmId: string,
    bucket: string,
    suspect: string,
  ): Promise<RealmPolicyRow | null> {
    const [row] = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.kind, 'data-freeze'),
          eq(realmPolicies.targetKey, bucket),
          eq(realmPolicies.targetSecondary, suspect),
          eq(realmPolicies.status, 'active'),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async sweepExpired(realmId: string): Promise<void> {
    const now = new Date();
    await this.db
      .update(realmPolicies)
      .set({ status: 'expired', updatedAt: now })
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          inArray(realmPolicies.kind, ['data-acl', 'data-freeze']),
          eq(realmPolicies.status, 'active'),
          lte(realmPolicies.notAfter, now),
        ),
      );
  }

  /** DB-truth reconciliation: only falls back to delete on lapsed expiry or BadRequestException. */
  private async reconcileWireToDb<S>(
    realmId: string,
    label: string,
    opts: {
      findLive: () => Promise<RealmPolicyRow | null>;
      prepare: (
        row: RealmPolicyRow,
      ) => { spec: S; sensitive?: readonly string[] } | null;
      publish: (
        client: AdminNodeClient,
        spec: S,
        notAfter: Date | null,
      ) => Promise<unknown>;
      remove: (client: AdminNodeClient) => Promise<unknown>;
    },
  ): Promise<void> {
    let live: RealmPolicyRow | null;
    try {
      live = await opts.findLive();
    } catch (readErr) {
      this.logger.error(
        `Failed to read DB truth while reconciling ${label} for ${realmId}: ${scrubBindings(readErr instanceof Error ? readErr.message : String(readErr))}`,
      );
      return;
    }

    if (live && live.status === 'active' && !isPast(live.notAfter)) {
      const prepared = opts.prepare(live);
      if (!prepared) {
        // Only delete on invalid/BadRequest spec, never on transient/403/404/409/5xx.
        await this.deleteWireBestEffort(realmId, label, opts.remove);
        return;
      }
      try {
        await this.adminNodes.withPower(
          realmId,
          'data',
          (client: AdminNodeClient) =>
            opts.publish(client, prepared.spec, live.notAfter),
        );
      } catch (err) {
        if (controlError(err) instanceof BadRequestException) {
          await this.deleteWireBestEffort(realmId, label, opts.remove);
          return;
        }
        this.logger.error(
          `Failed to restore ${label} wire state for ${realmId}: ${scrubBindings(err instanceof Error ? err.message : String(err), prepared.sensitive)}`,
        );
      }
      return;
    }

    await this.deleteWireBestEffort(realmId, label, opts.remove);
  }

  private async deleteWireBestEffort(
    realmId: string,
    label: string,
    remove: (client: AdminNodeClient) => Promise<unknown>,
  ): Promise<void> {
    try {
      await this.adminNodes.withPower(realmId, 'data', async (client) => {
        try {
          await remove(client);
        } catch (err) {
          if (isMissingWirePolicyError(err)) return;
          throw err;
        }
      });
    } catch (err) {
      this.logger.error(
        `Failed to delete stale ${label} wire state for ${realmId}: ${scrubBindings(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  private reconcileAclWireToDb(realmId: string, bucket: string): Promise<void> {
    return this.reconcileWireToDb(realmId, 'data ACL', {
      findLive: () => this.findLiveAclByBucket(realmId, bucket),
      prepare: (live) => {
        const checked = validateDataAclSpec(live.spec);
        if (checked.error || !checked.spec) return null;
        return {
          spec: checked.spec,
          sensitive: collectPolicySpecTaints('data-acl', checked.spec),
        };
      },
      publish: (client, spec, notAfter) =>
        client.publishDataAcl(
          toProtoDataAcl(spec),
          toNanos(notAfter),
          DATA_TIMEOUT_MS,
        ),
      remove: (client) => client.deleteDataAcl(bucket, DATA_TIMEOUT_MS),
    });
  }

  private reconcileFreezeWireToDb(
    realmId: string,
    bucket: string,
    suspect: string,
  ): Promise<void> {
    return this.reconcileWireToDb(realmId, 'data freeze', {
      findLive: () => this.findLiveFreeze(realmId, bucket, suspect),
      prepare: (live) => ({ spec: live.spec as unknown as DataFreezeSpec }),
      publish: (client, spec, notAfter) =>
        client.publishDataFreeze(spec, toNanos(notAfter), DATA_TIMEOUT_MS),
      remove: (client) =>
        client.deleteDataFreeze(bucket, suspect, DATA_TIMEOUT_MS),
    });
  }
}

function emptyMetrics(): DataClusterMetrics {
  return {
    opsTotal: null,
    readBytesTotal: null,
    writtenBytesTotal: null,
    refusedTotal: null,
    repairsTotal: null,
    bitrotTotal: null,
    canaryHitsTotal: null,
    buckets: null,
    objects: null,
    shards: null,
    maxBytes: null,
    storedBytes: null,
    availableBytes: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
    activeStreams: null,
  };
}
