import {
  eq,
  gte,
  inArray,
  lt,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';

import { ownedNodeIds } from '../auth/node-owner';
import { probeRecords, refusalRecords } from '../database/schema';
import {
  BUCKETS,
  FIELDS,
  GROUPS,
  GROUP_SORTS,
  PROBE_FIELDS,
  PROBE_GROUPS,
  PROBE_UNTRUSTED_FIELDS,
  PROBE_UNTRUSTED_GROUPS,
  REFUSAL_FIELDS,
  REFUSAL_GROUPS,
  REFUSAL_UNTRUSTED_FIELDS,
  REFUSAL_UNTRUSTED_GROUPS,
  SEARCH_SORTS,
  type Bucket,
  type FlowSearchDto,
  type Kind,
} from './flow-query.dto';

/**
 * The probe summaries and refusals as a search or a summary reads them
 * (`kind`): each kind's table, the fields it answers, the filters and
 * groupings it takes, and what a group of it adds up to. Flows are
 * `FlowQueryService`'s own, as they were before there were kinds.
 */

/** Every filter a search or a summary may name, by kind; `from`, `to` and `nodes` are every kind's. */
export const FLOW_FILTERS = [
  'source',
  'role',
  'process',
  'unit',
  'user',
  'transport',
  'protocol',
  'application',
  'keyExchange',
  'peer',
  'endReason',
  'clientAddress',
  'serverAddress',
  'serverName',
  'ports',
  'minBytes',
  'joined',
  'outcome',
  'ruleId',
  'grantId',
  'jitElevated',
] as const;
export const PROBE_FILTERS = [
  'source',
  'process',
  'unit',
  'user',
  'transport',
  'peer',
  'endReason',
  'direction',
  'prober',
  'overflow',
] as const;
export const REFUSAL_FILTERS = [
  'peer',
  'stage',
  'reason',
  'sourceAddress',
  'destination',
  'ruleId',
  'grantId',
  'overflow',
] as const;

/** Every kind's filters together: one named that its kind lacks is refused. */
export const KIND_FILTERS = [
  ...new Set<string>([...FLOW_FILTERS, ...PROBE_FILTERS, ...REFUSAL_FILTERS]),
];

type Filters = Omit<Partial<FlowSearchDto>, 'sort'>;

/** What one kind other than flows is, to a search and a summary. */
export interface KindSpec {
  kind: 'probes' | 'refusals';
  /**
   * What its record ids start with. Its ids count from 1 as flow records' do,
   * so it answers them as `probe:7`, which nothing that takes a flow record's
   * id (get, a finding's records) takes.
   */
  idPrefix: 'probe' | 'refusal';
  table: typeof probeRecords | typeof refusalRecords;
  fields: readonly string[];
  filters: readonly string[];
  groups: readonly string[];
  untrustedFields: readonly string[];
  untrustedGroups: readonly string[];
  /** The sort a summary of it takes by default, and the one size it also sorts by. */
  size: 'probes' | 'refusals';
  /** Its own filters, as SQL. */
  where: (f: Filters) => SQL[];
  /** What a group is keyed by. */
  group: (g: string, bucket?: Bucket) => SQL;
  /** What a group of it adds up to, beside its records and when it was first and last seen. */
  totals: () => Record<string, SQL.Aliased | SQL>;
}

const any = (
  where: SQL[],
  column: SQLWrapper,
  values?: readonly (string | number)[],
) => {
  if (values?.length) where.push(inArray(column as never, values as never));
};

const bucketed = (end: SQLWrapper, bucket: Bucket = '1h') =>
  sql`date_bin(${sql.raw(`'${BUCKETS[bucket]}'`)}::interval, ${end}, timestamptz '2000-01-01')`;

const P = probeRecords;
const R = refusalRecords;

export const PROBES: KindSpec = {
  kind: 'probes',
  idPrefix: 'probe',
  table: P,
  fields: PROBE_FIELDS,
  filters: PROBE_FILTERS,
  groups: PROBE_GROUPS,
  untrustedFields: PROBE_UNTRUSTED_FIELDS,
  untrustedGroups: PROBE_UNTRUSTED_GROUPS,
  size: 'probes',
  where: (f) => {
    const where: SQL[] = [];
    if (f.source) where.push(eq(P.source, f.source));
    any(where, P.process, f.process);
    any(where, P.unit, f.unit);
    any(where, P.userName, f.user);
    any(where, P.transport, f.transport);
    any(where, P.peer, f.peer);
    any(where, P.endReason, f.endReason);
    if (f.direction) where.push(eq(P.direction, f.direction));
    if (f.prober) where.push(sql`${P.prober} <<= ${f.prober}::inet`);
    if (f.overflow !== undefined) where.push(eq(P.overflow, f.overflow));
    return where;
  },
  group: (g, bucket) => {
    switch (g) {
      case 'node':
        return sql`${P.nodeId}`;
      case 'direction':
        return sql`${P.direction}`;
      case 'prober':
        return sql`host(${P.prober})`;
      case 'process':
        return sql`${P.process}`;
      case 'unit':
        return sql`${P.unit}`;
      case 'user':
        return sql`${P.userName}`;
      case 'transport':
        return sql`${P.transport}`;
      case 'peer':
        return sql`${P.peer}`;
      case 'time':
        return bucketed(P.endTime, bucket);
      default:
        // kindProblems refused any other first.
        throw new Error(`A summary of probes groups by no \`${g}\``);
    }
  },
  totals: () => ({
    probes: sql<number>`sum(${P.probes})`,
    refused: sql<number>`sum(${P.refused})`,
    unanswered: sql<number>`sum(${P.unanswered})`,
    targetAddresses: sql<number>`max(${P.targetAddresses})`,
    targetPorts: sql<number | null>`max(${P.targetPorts})`,
  }),
};

export const REFUSALS: KindSpec = {
  kind: 'refusals',
  idPrefix: 'refusal',
  table: R,
  fields: REFUSAL_FIELDS,
  filters: REFUSAL_FILTERS,
  groups: REFUSAL_GROUPS,
  untrustedFields: REFUSAL_UNTRUSTED_FIELDS,
  untrustedGroups: REFUSAL_UNTRUSTED_GROUPS,
  size: 'refusals',
  where: (f) => {
    const where: SQL[] = [];
    any(where, R.peer, f.peer);
    any(where, R.stage, f.stage);
    any(where, R.reason, f.reason);
    any(where, R.destination, f.destination);
    any(where, R.ruleId, f.ruleId);
    any(where, R.grantId, f.grantId);
    if (f.sourceAddress) {
      where.push(sql`${R.sourceAddress} <<= ${f.sourceAddress}::inet`);
    }
    if (f.overflow !== undefined) where.push(eq(R.overflow, f.overflow));
    return where;
  },
  group: (g, bucket) => {
    switch (g) {
      case 'node':
        return sql`${R.nodeId}`;
      case 'stage':
        return sql`${R.stage}`;
      case 'reason':
        return sql`${R.reason}`;
      case 'sourceAddress':
        return sql`host(${R.sourceAddress})`;
      case 'peer':
        return sql`${R.peer}`;
      case 'destination':
        return sql`${R.destination}`;
      case 'time':
        return bucketed(R.endTime, bucket);
      default:
        // kindProblems refused any other first.
        throw new Error(`A summary of refusals groups by no \`${g}\``);
    }
  },
  totals: () => ({ refusals: sql<number>`sum(${R.count})` }),
};

/** A kind's records of the realm in the window, its own filters and the nodes named; only those of `owner`'s nodes, when given. */
export function kindConditions(
  spec: KindSpec,
  realmId: string,
  f: Filters,
  window: { from: Date; to: Date },
  owner: string | null,
): SQL[] {
  const t = spec.table;
  const where: SQL[] = [
    eq(t.realmId, realmId),
    gte(t.endTime, window.from),
    lt(t.endTime, window.to),
  ];
  if (owner) where.push(sql`${t.nodeId} in (${ownedNodeIds(owner)})`);
  any(where, t.nodeId, f.nodes);
  return [...where, ...spec.where(f)];
}

/** Each kind beside flows, by its name: the one table its search, summary and checks read. */
export const KIND_SPECS: Record<Exclude<Kind, 'flows'>, KindSpec> = {
  probes: PROBES,
  refusals: REFUSALS,
};

/** What a flow's search and summary take beside the filters, `FlowQueryService`'s own. */
const FLOWS = {
  fields: FIELDS as readonly string[],
  filters: FLOW_FILTERS as readonly string[],
  groups: GROUPS as readonly string[],
  sorts: {
    search: SEARCH_SORTS as readonly string[],
    summary: GROUP_SORTS as readonly string[],
  },
};

/**
 * What a search or a summary names that its kind does not take: another
 * kind's filter, field, grouping or sort, each by name and with what the kind
 * does take; empty when it takes them all. The query refuses them (400), and
 * so does a finding that would save them.
 */
export function kindProblems(
  kind: Kind,
  q: { fields?: string[]; groupBy?: string[]; sort?: string },
  as: 'search' | 'summary',
): string[] {
  const spec = kind === 'flows' ? FLOWS : KIND_SPECS[kind];
  const sorts =
    kind === 'flows'
      ? FLOWS.sorts[as]
      : as === 'search'
        ? ['end']
        : ['records', 'first', 'last', KIND_SPECS[kind].size];
  const named = q as Record<string, unknown>;
  const problems: string[] = [];
  const filters = KIND_FILTERS.filter(
    (f) =>
      named[f] !== undefined && named[f] !== null && !spec.filters.includes(f),
  );
  if (filters.length > 0) {
    problems.push(
      `takes no ${names(filters)} filter (its filters: from, to, nodes, ${spec.filters.join(', ')})`,
    );
  }
  const fields = (q.fields ?? []).filter((f) => !spec.fields.includes(f));
  if (fields.length > 0) {
    problems.push(
      `has no ${names(fields)} field (its fields: ${spec.fields.join(', ')})`,
    );
  }
  const groups = (q.groupBy ?? []).filter((g) => !spec.groups.includes(g));
  if (groups.length > 0) {
    problems.push(
      `groups by no ${names(groups)} (its groupings: ${spec.groups.join(', ')})`,
    );
  }
  if (q.sort !== undefined && q.sort !== null && !sorts.includes(q.sort)) {
    problems.push(`sorts by no ${q.sort} (its sorts: ${sorts.join(', ')})`);
  }
  return problems;
}

const names = (list: string[]) => list.map((n) => `\`${n}\``).join(', ');
