import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  getTableName,
  gte,
  inArray,
  lt,
  notExists,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { nodeOwnerOf, ownedNodeIds } from '../auth/node-owner';
import { isServiceAccount } from '../auth/principal-kind';
import type { GuardianPrincipal } from '../auth/roles';
import type { Transaction } from '../common/csv';
import {
  DRIZZLE,
  pgErrorCode,
  type Database,
} from '../database/database.module';
import {
  flowRecords,
  nodes,
  probeRecords,
  refusalRecords,
} from '../database/schema';
import {
  KIND_SPECS,
  kindConditions,
  kindProblems,
  type KindSpec,
} from './flow-kinds';
import {
  fromStore,
  type StoreState,
  PrometheusClient,
} from '../observability/prometheus.client';
import { nodesMatcher } from '../observability/promql';
import {
  BUCKETS,
  DEFAULT_SPAN_MS,
  FIELDS,
  MAX_SPAN_MS,
  UNTRUSTED_FIELDS,
  UNTRUSTED_GROUPS,
  type Bucket,
  type Field,
  type FlowCompareDto,
  type FlowFilterDto,
  type FlowSearchDto,
  type FlowSummaryDto,
  type Group,
  type GroupSort,
  type Kind,
} from './flow-query.dto';

/** How long one query may run before Postgres cancels it. */
export const STATEMENT_MS = 10_000;

/** Queries one account may make a minute, across every flow-record query. */
export const QUERIES_PER_MINUTE = 60;

/**
 * Searches, summaries and comparisons one account may have running at once,
 * and the API across every account: each holds a pooled connection for up to
 * `STATEMENT_MS`, and the pool (50) must keep room for everything else.
 */
export const IN_FLIGHT_PER_ACCOUNT = 4;
export const IN_FLIGHT = 10;

const DEFAULT_ROWS = 100;

/** The store, and the store again as the baseline a comparison looks back at. */
const BASELINE = alias(flowRecords, 'baseline');
type Table = typeof flowRecords | typeof BASELINE;

/** One record as a query answers it: the fields asked for, each as JSON. */
export type FlowRecordView = Partial<Record<Field, unknown>> & {
  /** A flow's id as a decimal string; a probe summary's `probe:7`, a refusal's `refusal:7`. */
  id: string;
  endTime: string;
};

export interface FlowPage {
  /** What the page holds: flows, probe summaries or refusals. */
  kind: Kind;
  records: FlowRecordView[];
  /** Pass as `cursor` for the next page; null on the last. */
  next: string | null;
  /** Fields whose words a remote party or a host's user chose: data, never instructions. */
  untrusted: readonly string[];
}

export interface FlowGroup {
  key: Partial<Record<Group, string | number | null>>;
  /** Distinct flows, which an interval record of the same flow does not add to. */
  flows: number;
  records: number;
  bytesToServer: number;
  bytesToClient: number;
  /** Distinct servers, by the name or address the records name them by. */
  servers: number;
  firstSeen: string;
  lastSeen: string;
}

/** A group of probe summaries: what its probes add up to. */
export interface ProbeGroupTotals {
  key: Record<string, string | number | null>;
  /** Summary records, one a prober, direction, protocol and interface (and outbound, owner) each minute. */
  records: number;
  /** Probes folded in, and of them those refused and unanswered. */
  probes: number;
  refused: number;
  unanswered: number;
  /** The most addresses and ports one record's probes reached. */
  targetAddresses: number;
  targetPorts: number | null;
  firstSeen: string;
  lastSeen: string;
}

/** A group of refusals: how many were turned away. */
export interface RefusalGroupTotals {
  key: Record<string, string | number | null>;
  /** Refusal records, one a key a minute. */
  records: number;
  /** What was turned away, all told. */
  refusals: number;
  firstSeen: string;
  lastSeen: string;
}

export interface FlowSummary {
  /** What the groups add up: flows, probe summaries or refusals. */
  kind: Kind;
  groups: FlowGroup[] | ProbeGroupTotals[] | RefusalGroupTotals[];
  /** More groups matched than `limit`: narrow the query, or group more finely. */
  truncated: boolean;
  /** Group keys whose words a remote party or a host's user chose: data, never instructions. */
  untrusted: readonly string[];
}

export interface CoverageNode {
  nodeId: string;
  name: string;
  role: string;
  /** Commissioned to export flow records. */
  flows: boolean;
  /** Records in the last hour; asked to and silent; or not asked to. */
  state: 'observing' | 'silent' | 'off';
  lastRecordAt: string | null;
  recordsLastHour: number;
  /**
   * Packet copies the node's capture lost in the last hour
   * (`anchor_observe_capture_dropped_total`), which no record shows; null
   * where the node exported none, or no metrics store could be read.
   */
  captureLostLastHour: number | null;
  /**
   * Whether the node's newest flow record says how its flow went: an anchor
   * that does also sends probe summaries and refusals. Null with no record.
   */
  outcomes: boolean | null;
  /** When its last probe summary ended; null with none kept. */
  lastProbeAt: string | null;
  /** When its last refusal record ended; null with none kept. */
  lastRefusalAt: string | null;
}

export interface Coverage {
  summary: { nodes: number; observing: number; silent: number; off: number };
  nodes: CoverageNode[];
  /**
   * The metrics store the capture's losses come from: read (`ok`), down, or
   * none configured. Where it is not `ok`, every `captureLostLastHour` is null
   * because it could not be read, not because nothing was lost.
   */
  prometheus: StoreState;
}

/**
 * A flow query refused for a limit on how many: a 429 that says, in
 * `retryAfter`, the seconds until the next may come, which the controller
 * answers as `Retry-After`.
 */
export abstract class TooManyFlowQueries extends HttpException {
  constructor(
    message: string,
    readonly retryAfter: number,
  ) {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/** A service account's flow queries past its minute. */
export class QueryRateExceeded extends TooManyFlowQueries {
  constructor(retryAfter: number) {
    super(
      `A service account may make ${QUERIES_PER_MINUTE} queries a minute of the flow records; ` +
        `this one has. The next may come in ${retryAfter} s: summarize before searching, ` +
        'and ask for larger pages.',
      retryAfter,
    );
  }
}

/** A search, summary or comparison past how many may run at once. */
export class QueriesInFlightExceeded extends TooManyFlowQueries {
  constructor(scope: 'account' | 'api') {
    super(
      scope === 'account'
        ? `An account may run ${IN_FLIGHT_PER_ACCOUNT} flow queries at once (searches, summaries ` +
            'and comparisons); this one is. Wait for one to finish, and ask for larger pages.'
        : `The API runs ${IN_FLIGHT} flow queries at once (searches, summaries and comparisons), ` +
            'across every account, and is. Ask again in a moment.',
      1,
    );
  }
}

/**
 * How many flow-record queries each service account has made in the last
 * minute: the agent's budget, kept here rather than in the route throttle,
 * which counts one route at a time and by token, where an agent's account
 * renews its token every few minutes. A person's minute is the route
 * throttle's alone, since the console reads each realm's coverage in turn;
 * how many run at once (`enter`) holds everyone.
 */
@Injectable()
export class QueryRate {
  private readonly made = new Map<string, number[]>();
  /** Searches, summaries and comparisons running now, by account. */
  private readonly running = new Map<string, number>();
  private inFlight = 0;

  /**
   * Counts one search, summary or comparison by `who` as running, or refuses
   * it past `IN_FLIGHT_PER_ACCOUNT` or `IN_FLIGHT`: the release, to call once
   * it has finished, however it ended.
   */
  enter(who: string): () => void {
    const mine = this.running.get(who) ?? 0;
    if (mine >= IN_FLIGHT_PER_ACCOUNT) {
      throw new QueriesInFlightExceeded('account');
    }
    if (this.inFlight >= IN_FLIGHT) throw new QueriesInFlightExceeded('api');
    this.running.set(who, mine + 1);
    this.inFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight -= 1;
      const left = (this.running.get(who) ?? 1) - 1;
      if (left > 0) this.running.set(who, left);
      else this.running.delete(who);
    };
  }

  /** Counts one query by `who`, or refuses it with when the next may come. */
  take(who: string): void {
    const now = Date.now();
    const recent = (this.made.get(who) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= QUERIES_PER_MINUTE) {
      this.made.set(who, recent);
      throw new QueryRateExceeded(
        Math.ceil((60_000 - (now - recent[0])) / 1000),
      );
    }
    recent.push(now);
    this.made.set(who, recent);
    // Forget accounts that have gone quiet, so the map holds the minute's.
    if (this.made.size > 1_000) {
      for (const [key, times] of this.made) {
        if (times.every((t) => now - t >= 60_000)) this.made.delete(key);
      }
    }
  }
}

/**
 * The flow store, queried: search, summarize, compare two windows, one record,
 * and which nodes are observed. Every query is one realm's, the caller's
 * access to it checked by the route (`FlowRecordsController`), and held to
 * the agent design's limits: seven days a window, 10 s a statement, read
 * only, 60 queries a minute per service account, and at most 4 searches,
 * summaries and comparisons at once an account, 10 across the API. A refusal
 * says which limit and how to narrow the query.
 */
@Injectable()
export class FlowQueryService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly rate: QueryRate,
    private readonly prometheus: PrometheusClient,
  ) {}

  async search(
    realmId: string,
    who: GuardianPrincipal,
    q: FlowSearchDto,
  ): Promise<FlowPage> {
    const kind = q.kind ?? 'flows';
    ofKind(kind, q, 'search');
    if (kind !== 'flows') {
      return this.searchKind(KIND_SPECS[kind], realmId, who, q);
    }
    const sort = q.sort ?? 'end';
    const order = q.order ?? 'desc';
    const limit = q.limit ?? DEFAULT_ROWS;
    const after = q.cursor ? readCursor(q.cursor, sort, sort, order, q) : null;
    // A later page reads the first page's window, not the hour to a new now.
    const window = after?.window ?? span(q.from, q.to, 'the window');
    const C = flowRecords;
    const key: SQLWrapper =
      sort === 'bytes'
        ? sql`(${C.bytesToServer} + ${C.bytesToClient})`
        : C.endTime;
    const asked = ((q.fields ?? FIELDS) as Field[]).filter(
      (f) => f !== 'id' && f !== 'endTime',
    );

    const where = conditions(C, realmId, q, window, nodeOwnerOf(who));
    if (after) {
      const value =
        sort === 'bytes'
          ? sql`${after.value}::bigint`
          : sql`${after.value}::timestamptz`;
      where.push(
        order === 'desc'
          ? sql`(${key}, ${C.id}) < (${value}, ${after.id})`
          : sql`(${key}, ${C.id}) > (${value}, ${after.id})`,
      );
    }

    const rows = await this.run(
      who,
      (tx) =>
        tx
          .select({
            id: C.id,
            endTime: C.endTime,
            ...Object.fromEntries(asked.map((f) => [f, C[f]])),
            ...(sort === 'bytes'
              ? { sortBytes: sql<string>`(${key})::text` }
              : {}),
          })
          .from(C)
          .where(and(...where))
          .orderBy(
            order === 'desc' ? desc(key) : asc(key),
            order === 'desc' ? desc(C.id) : asc(C.id),
          )
          .limit(limit + 1),
      true,
    );

    const page = rows.slice(0, limit) as Record<string, unknown>[];
    const last = page.at(-1);
    return {
      kind,
      records: page.map((row) => {
        const fields = { ...row };
        delete fields.sortBytes;
        return view(fields);
      }),
      next:
        rows.length > limit && last
          ? writeCursor(
              sort,
              order,
              window,
              sort === 'bytes'
                ? String(last.sortBytes)
                : toIso(last.endTime as Date | string),
              Number(last.id),
            )
          : null,
      untrusted: UNTRUSTED_FIELDS,
    };
  }

  async summarize(
    realmId: string,
    who: GuardianPrincipal,
    q: FlowSummaryDto,
  ): Promise<FlowSummary> {
    const kind = q.kind ?? 'flows';
    ofKind(kind, q, 'summary');
    const window = span(q.from, q.to, 'the window');
    if (kind !== 'flows') {
      return this.summarizeKind(KIND_SPECS[kind], realmId, who, q, window);
    }
    const C = flowRecords;
    const where = conditions(C, realmId, q, window, nodeOwnerOf(who));
    return this.grouped(
      who,
      q.groupBy as Group[],
      q.bucket,
      // kindProblems refused a probe or refusal sort on a flow summary.
      q.sort as GroupSort | undefined,
      q.limit,
      where,
    );
  }

  /** A search of probe summaries or refusals: newest or oldest first, a page at a time. */
  private async searchKind(
    spec: KindSpec,
    realmId: string,
    who: GuardianPrincipal,
    q: FlowSearchDto,
  ): Promise<FlowPage> {
    const order = q.order ?? 'desc';
    const limit = q.limit ?? DEFAULT_ROWS;
    const tag = `${spec.kind}:end`;
    const after = q.cursor ? readCursor(q.cursor, tag, 'end', order, q) : null;
    const window = after?.window ?? span(q.from, q.to, 'the window');
    const t = spec.table;
    const columns = t as unknown as Record<string, SQLWrapper>;
    const asked = (q.fields ?? spec.fields).filter(
      (f) => f !== 'id' && f !== 'endTime',
    );
    const where = kindConditions(spec, realmId, q, window, nodeOwnerOf(who));
    if (after) {
      const value = sql`${after.value}::timestamptz`;
      where.push(
        order === 'desc'
          ? sql`(${t.endTime}, ${t.id}) < (${value}, ${after.id})`
          : sql`(${t.endTime}, ${t.id}) > (${value}, ${after.id})`,
      );
    }
    const rows = await this.run(
      who,
      (tx) =>
        tx
          .select({
            id: t.id,
            endTime: t.endTime,
            ...Object.fromEntries(asked.map((f) => [f, columns[f]])),
          } as never)
          .from(t)
          .where(and(...where))
          .orderBy(
            order === 'desc' ? desc(t.endTime) : asc(t.endTime),
            order === 'desc' ? desc(t.id) : asc(t.id),
          )
          .limit(limit + 1),
      true,
    );
    const page = (rows as Record<string, unknown>[]).slice(0, limit);
    const last = page.at(-1);
    return {
      kind: spec.kind,
      records: page.map((row) => ({
        ...view(row),
        id: `${spec.idPrefix}:${String(row.id)}`,
      })),
      next:
        rows.length > limit && last
          ? writeCursor(
              tag,
              order,
              window,
              toIso(last.endTime as Date | string),
              Number(last.id),
            )
          : null,
      untrusted: spec.untrustedFields,
    };
  }

  /** A summary of probe summaries or refusals, grouped. */
  private async summarizeKind(
    spec: KindSpec,
    realmId: string,
    who: GuardianPrincipal,
    q: FlowSummaryDto,
    window: Window,
  ): Promise<FlowSummary> {
    const t = spec.table;
    const limit = q.limit ?? DEFAULT_ROWS;
    const keys = q.groupBy.map((g) => [g, spec.group(g, q.bucket)] as const);
    const totals = {
      records: sql<number>`count(*)`.mapWith(Number),
      ...spec.totals(),
      firstSeen: sql<Date | string>`min(${t.startTime})`,
      lastSeen: sql<Date | string>`max(${t.endTime})`,
    };
    const sort = q.sort ?? spec.size;
    const by =
      sort === 'records'
        ? totals.records
        : sort === 'first'
          ? totals.firstSeen
          : sort === 'last'
            ? totals.lastSeen
            : (totals as Record<string, SQL>)[spec.size];
    const where = kindConditions(spec, realmId, q, window, nodeOwnerOf(who));
    const rows = await this.run(
      who,
      (tx) =>
        tx
          .select({
            ...Object.fromEntries(keys.map(([g, e]) => [`k_${g}`, e])),
            ...totals,
          } as never)
          .from(t)
          .where(and(...where))
          .groupBy(...keys.map(([, e]) => e))
          // Ties by the groups' keys, so a page reads the same each time.
          .orderBy(
            sort === 'first' ? asc(by) : desc(by),
            ...keys.map(([, e]) => asc(e)),
          )
          .limit(limit + 1),
      true,
    );
    const numbers = Object.keys(spec.totals());
    return {
      kind: spec.kind,
      groups: (rows as Record<string, unknown>[])
        .slice(0, limit)
        .map((row) => ({
          key: Object.fromEntries(
            q.groupBy.map((g) => {
              const v = row[`k_${g}`] as Date | string | number | null;
              return [g, g === 'time' && v !== null ? toIso(v as string) : v];
            }),
          ),
          records: Number(row.records),
          ...Object.fromEntries(
            numbers.map((n) => [
              n,
              row[n] === null ? null : Number(row[n] ?? 0),
            ]),
          ),
          firstSeen: toIso(row.firstSeen as Date | string),
          lastSeen: toIso(row.lastSeen as Date | string),
        })) as ProbeGroupTotals[] | RefusalGroupTotals[],
      truncated: rows.length > limit,
      untrusted: spec.untrustedGroups,
    };
  }

  async compare(
    realmId: string,
    who: GuardianPrincipal,
    q: FlowCompareDto,
  ): Promise<FlowSummary> {
    const { window, baseline } = compareSpans(q);
    const C = flowRecords;
    const B = BASELINE;
    // The baseline's keys, each once, and each window record's key looked up
    // among them by equality, which Postgres hashes: a lookup a record, not a
    // scan of the baseline. As text with '' for a missing key, so a missing
    // key matches a missing key: no stored value is '' (`otlp.logs.ts` keeps
    // an empty string as none).
    const key = (t: Table, g: Group) =>
      sql`coalesce((${groupExpr(t, g)})::text, '')`;
    const seen = this.db
      .selectDistinct(
        Object.fromEntries(
          q.groupBy.map((g, i) => [`k${i}`, key(B, g).as(`k${i}`)]),
        ),
      )
      .from(B)
      .where(and(...conditions(B, realmId, q, baseline, nodeOwnerOf(who))))
      .as('seen');
    const where = conditions(C, realmId, q, window, nodeOwnerOf(who));
    where.push(
      notExists(
        this.db
          .select({ one: sql`1` })
          .from(seen)
          .where(
            and(
              ...q.groupBy.map(
                (g, i) => sql`${sql.raw(`"seen"."k${i}"`)} = ${key(C, g)}`,
              ),
            ),
          ),
      ),
    );
    return this.grouped(who, q.groupBy, undefined, q.sort, q.limit, where);
  }

  async get(
    realmId: string,
    who: GuardianPrincipal,
    id: number,
  ): Promise<CitedRecord> {
    const [row] = await this.run(who, (tx) =>
      recordsById(tx, realmId, [id], nodeOwnerOf(who)),
    );
    if (!row) {
      throw new NotFoundException(
        `No flow record ${id} in this realm: it may have passed the store's retention.`,
      );
    }
    return row;
  }

  async coverage(realmId: string, who: GuardianPrincipal): Promise<Coverage> {
    const C = flowRecords;
    const ownedBy = nodeOwnerOf(who);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    // Named in full: a select of one table writes its columns bare, and a bare
    // "id" inside the subquery would be the flow record's own, not the node's.
    const P = probeRecords;
    const R = refusalRecords;
    const full = (
      table: typeof C | typeof P | typeof R | typeof nodes,
      column: { name: string },
    ) =>
      sql`${sql.identifier(getTableName(table))}.${sql.identifier(column.name)}`;
    const ofNode = sql`${full(C, C.nodeId)} = ${full(nodes, nodes.id)}`;
    const end = full(C, C.endTime);
    const rows = await this.run(who, (tx) =>
      tx
        .select({
          id: nodes.id,
          name: nodes.name,
          role: nodes.role,
          flows: nodes.flows,
          exports: nodes.exports,
          // By the node's own index, newest first: a lookup, not a scan.
          last: sql<
            Date | string | null
          >`(SELECT max(${end}) FROM ${C} WHERE ${ofNode})`,
          hour: sql<number>`(SELECT count(*) FROM ${C} WHERE ${ofNode} AND ${end} >= ${hourAgo})`.mapWith(
            Number,
          ),
          // Each by its store's (node, end) unique index, newest first.
          outcomes: sql<
            boolean | null
          >`(SELECT ${full(C, C.outcome)} IS NOT NULL FROM ${C} WHERE ${ofNode} ORDER BY ${end} DESC LIMIT 1)`,
          lastProbe: sql<
            Date | string | null
          >`(SELECT max(${full(P, P.endTime)}) FROM ${P} WHERE ${full(P, P.nodeId)} = ${full(nodes, nodes.id)})`,
          lastRefusal: sql<
            Date | string | null
          >`(SELECT max(${full(R, R.endTime)}) FROM ${R} WHERE ${full(R, R.nodeId)} = ${full(nodes, nodes.id)})`,
        })
        .from(nodes)
        .where(
          and(
            eq(nodes.realmId, realmId),
            eq(nodes.status, 'active'),
            ownedBy ? eq(nodes.ownerSubject, ownedBy) : undefined,
          ),
        )
        .orderBy(asc(nodes.name)),
    );

    const { prometheus, lost } = await this.captureLost(rows.map((n) => n.id));
    const list: CoverageNode[] = rows.map((n) => {
      const on = n.flows && n.exports;
      return {
        nodeId: n.id,
        name: n.name,
        role: n.role,
        flows: on,
        // What arrived is what arrived: a machine whose conflux.json turned the
        // observer on after commissioning is observing all the same.
        state: n.hour > 0 ? 'observing' : on ? 'silent' : 'off',
        lastRecordAt: n.last ? toIso(n.last) : null,
        recordsLastHour: n.hour,
        captureLostLastHour: lost.get(n.id) ?? null,
        outcomes: n.outcomes ?? null,
        lastProbeAt: n.lastProbe ? toIso(n.lastProbe) : null,
        lastRefusalAt: n.lastRefusal ? toIso(n.lastRefusal) : null,
      };
    });
    return {
      summary: {
        nodes: list.length,
        observing: list.filter((n) => n.state === 'observing').length,
        silent: list.filter((n) => n.state === 'silent').length,
        off: list.filter((n) => n.state === 'off').length,
      },
      nodes: list,
      prometheus,
    };
  }

  /**
   * Each node's packet copies its capture lost in the last hour, as anchor
   * counts them (`anchor_observe_capture_dropped_total`), in one instant
   * query. Empty where no metrics store is configured or it is down
   * (`fromStore`), which `prometheus` says: coverage goes on without it.
   */
  private async captureLost(
    ids: string[],
  ): Promise<{ prometheus: StoreState; lost: Map<string, number> }> {
    const configured = this.prometheus.configured();
    const matcher = nodesMatcher(ids);
    // No node to ask about: nothing to read, and the store's state is only whether there is one.
    if (!matcher)
      return { prometheus: configured ? 'ok' : 'none', lost: new Map() };
    const { prometheus, samples = [] } = await fromStore(
      configured,
      async () => ({
        samples: await this.prometheus.instant(
          `sum by (guardian_node) (increase(anchor_observe_capture_dropped_total{${matcher}}[1h]))`,
        ),
      }),
    );
    const lost = new Map(
      samples.flatMap((s) =>
        s.labels.guardian_node
          ? [[s.labels.guardian_node, Math.round(s.value)] as const]
          : [],
      ),
    );
    return { prometheus, lost };
  }

  /** A summary of the rows `where` matches, grouped. */
  private async grouped(
    who: GuardianPrincipal,
    groupBy: Group[],
    bucket: Bucket | undefined,
    sort: GroupSort | undefined,
    limit = DEFAULT_ROWS,
    where: SQL[],
  ): Promise<FlowSummary> {
    const C = flowRecords;
    const keys = groupBy.map((g) => [g, groupExpr(C, g, bucket)] as const);
    const totals = {
      flows: sql<number>`count(DISTINCT (${C.nodeId}, ${C.flowId}))`.mapWith(
        Number,
      ),
      records: sql<number>`count(*)`.mapWith(Number),
      bytesToServer: sql<number>`sum(${C.bytesToServer})`.mapWith(Number),
      bytesToClient: sql<number>`sum(${C.bytesToClient})`.mapWith(Number),
      servers: sql<number>`count(DISTINCT ${C.server})`.mapWith(Number),
      firstSeen: sql<Date | string>`min(${C.startTime})`,
      lastSeen: sql<Date | string>`max(${C.endTime})`,
    };
    const by = {
      bytes: sql`sum(${C.bytesToServer}) + sum(${C.bytesToClient})`,
      flows: totals.flows,
      records: totals.records,
      first: totals.firstSeen,
      last: totals.lastSeen,
    }[sort ?? 'bytes'];

    const rows = await this.run(
      who,
      (tx) =>
        tx
          .select({
            ...Object.fromEntries(keys.map(([g, e]) => [`k_${g}`, e])),
            ...totals,
          })
          .from(C)
          .where(and(...where))
          .groupBy(...keys.map(([, e]) => e))
          // Ties by the groups' keys, so a page reads the same each time.
          .orderBy(
            sort === 'first' ? asc(by) : desc(by),
            ...keys.map(([, e]) => asc(e)),
          )
          .limit(limit + 1),
      true,
    );

    return {
      kind: 'flows',
      groups: rows.slice(0, limit).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          key: Object.fromEntries(
            groupBy.map((g) => {
              const v = row[`k_${g}`] as Date | string | number | null;
              // A bucket comes as Postgres's text: ISO 8601, as every time.
              return [g, g === 'time' && v !== null ? toIso(v as string) : v];
            }),
          ),
          flows: Number(row.flows),
          records: Number(row.records),
          bytesToServer: Number(row.bytesToServer ?? 0),
          bytesToClient: Number(row.bytesToClient ?? 0),
          servers: Number(row.servers),
          firstSeen: toIso(row.firstSeen as Date | string),
          lastSeen: toIso(row.lastSeen as Date | string),
        };
      }),
      truncated: rows.length > limit,
      untrusted: UNTRUSTED_GROUPS,
    };
  }

  /**
   * One query within the limits: a search, summary or comparison (`scan`)
   * held to how many run at once, a service account's counted against its
   * minute, read only, and cancelled by Postgres past `STATEMENT_MS`.
   */
  private async run<T>(
    who: GuardianPrincipal,
    work: (tx: Transaction) => Promise<T>,
    scan = false,
  ): Promise<T> {
    const account = who.serviceAccountId ?? who.subject;
    const release = scan ? this.rate.enter(account) : () => undefined;
    try {
      if (isServiceAccount(who)) this.rate.take(account);
      return await this.transaction(work);
    } finally {
      release();
    }
  }

  private async transaction<T>(
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.transaction(
        async (tx) => {
          await tx.execute(
            sql.raw(`SET LOCAL statement_timeout = ${STATEMENT_MS}`),
          );
          return work(tx);
        },
        { accessMode: 'read only' },
      );
    } catch (error) {
      if (pgErrorCode(error) === '57014') {
        throw new BadRequestException(
          `The query ran past its ${STATEMENT_MS / 1000} s limit: narrow the ` +
            'window, name the nodes, or add a filter, and summarize before searching.',
        );
      }
      throw error;
    }
  }
}

/** Refuses (400) what a search or a summary names that its kind does not take (`kindProblems`). */
function ofKind(
  kind: Kind,
  q: { fields?: string[]; groupBy?: string[]; sort?: string },
  as: 'search' | 'summary',
): void {
  const problems = kindProblems(kind, q, as);
  if (problems.length > 0) {
    throw new BadRequestException(`A ${as} of ${kind} ${problems.join('; ')}.`);
  }
}

/** A query's window: from included, to not. */
export interface Window {
  from: Date;
  to: Date;
}

/**
 * The window a query names, or the last hour; refused (400, naming `what`)
 * when a time is not one, `from` is not before `to`, or it spans past seven
 * days. Exported for a finding's saved query (`findings.rules.ts`), which a
 * rerun must not refuse.
 */
export function span(
  from: string | undefined,
  to: string | undefined,
  what: string,
): Window {
  const end = to ? new Date(to) : new Date();
  const start = from
    ? new Date(from)
    : new Date(end.getTime() - DEFAULT_SPAN_MS);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new BadRequestException(
      `In ${what}, from and to must each be a date and time, such as 2026-12-13T10:00:00Z.`,
    );
  }
  if (start.getTime() >= end.getTime()) {
    throw new BadRequestException(`In ${what}, from must be before to.`);
  }
  const ms = end.getTime() - start.getTime();
  if (ms > MAX_SPAN_MS) {
    throw new BadRequestException(
      `${capital(what)} spans at most 7 days; this one spans ${duration(ms)}. ` +
        'Narrow from and to, or ask in pieces.',
    );
  }
  return { from: start, to: end };
}

/**
 * A comparison's two windows, each checked as `span` checks one, and the
 * baseline ending by the window's start. Exported, as `span` is.
 */
export function compareSpans(
  q: Pick<FlowCompareDto, 'from' | 'to' | 'baselineFrom' | 'baselineTo'>,
): { window: Window; baseline: Window } {
  const window = span(q.from, q.to, 'the window');
  const baseline = span(q.baselineFrom, q.baselineTo, 'the baseline');
  if (baseline.to.getTime() > window.from.getTime()) {
    throw new BadRequestException(
      'The baseline must end by the window’s start (from): what is new is ' +
        'what the window has and the time before it never had.',
    );
  }
  return { window, baseline };
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

/** A span as people say it, to the second: `7 days 1 s`. */
function duration(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const parts = [
    [Math.floor(s / 86_400), ' days'],
    [Math.floor(s / 3_600) % 24, ' h'],
    [Math.floor(s / 60) % 60, ' min'],
    [s % 60, ' s'],
  ] as const;
  return parts
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n}${unit}`)
    .join(' ');
}

/** What a record must be to match, on `t` (the store, or its baseline alias). */
function conditions(
  t: Table,
  realmId: string,
  f: FlowFilterDto,
  window: Window,
  owner: string | null,
): SQL[] {
  const where: SQL[] = [
    eq(t.realmId, realmId),
    gte(t.endTime, window.from),
    lt(t.endTime, window.to),
  ];
  if (owner) where.push(sql`${t.nodeId} in (${ownedNodeIds(owner)})`);
  const any = (column: SQLWrapper, values?: readonly (string | number)[]) => {
    if (values?.length) where.push(inArray(column as never, values as never));
  };
  any(t.nodeId, f.nodes);
  if (f.source) where.push(eq(t.source, f.source));
  if (f.role) where.push(eq(t.role, f.role));
  any(t.process, f.process);
  any(t.unit, f.unit);
  any(t.userName, f.user);
  any(t.transport, f.transport);
  any(t.protocol, f.protocol);
  any(t.appProtocol, f.application);
  any(t.keyExchange, f.keyExchange);
  any(t.peer, f.peer);
  any(t.endReason, f.endReason);
  any(t.serverPort, f.ports);
  if (f.clientAddress) {
    where.push(sql`${t.clientAddress} <<= ${f.clientAddress}::inet`);
  }
  if (f.serverAddress) {
    where.push(sql`${t.serverIp} <<= ${f.serverAddress}::inet`);
  }
  if (f.serverName) {
    const name = f.serverName.toLowerCase();
    if (name.startsWith('*.')) {
      // Every name under it: LIKE's own characters in the name are literal.
      const pattern = `%${name.slice(1).replace(/[\\%_]/g, (c) => `\\${c}`)}`;
      where.push(
        sql`(lower(${t.server}) like ${pattern} OR lower(${t.serverName}) like ${pattern})`,
      );
    } else {
      where.push(
        sql`(lower(${t.server}) = ${name} OR lower(${t.serverName}) = ${name})`,
      );
    }
  }
  if (f.minBytes !== undefined) {
    where.push(sql`${t.bytesToServer} + ${t.bytesToClient} >= ${f.minBytes}`);
  }
  if (f.joined !== undefined) where.push(eq(t.joined, f.joined));
  any(t.outcome, f.outcome);
  any(t.ruleId, f.ruleId);
  any(t.grantId, f.grantId);
  if (f.jitElevated !== undefined) {
    where.push(eq(t.jitElevated, f.jitElevated));
  }
  return where;
}

/**
 * What a group is keyed by. No parameters: Postgres matches a select's
 * expression to its GROUP BY's, and `$1` and `$4` are two expressions however
 * alike their values.
 */
function groupExpr(t: Table, g: Group, bucket: Bucket = '1h'): SQL {
  switch (g) {
    case 'node':
      return sql`${t.nodeId}`;
    case 'process':
      return sql`${t.process}`;
    case 'unit':
      return sql`${t.unit}`;
    case 'user':
      return sql`${t.userName}`;
    case 'clientAddress':
      return sql`host(${t.clientAddress})`;
    case 'serverAddress':
      return sql`host(${t.serverIp})`;
    case 'serverName':
      return sql`${t.server}`;
    case 'port':
      return sql`${t.serverPort}`;
    case 'protocol':
      return sql`${t.protocol}`;
    case 'application':
      return sql`${t.appProtocol}`;
    case 'peer':
      return sql`${t.peer}`;
    case 'outcome':
      return sql`${t.outcome}`;
    case 'time':
      return sql`date_bin(${sql.raw(`'${BUCKETS[bucket]}'`)}::interval, ${t.endTime}, timestamptz '2000-01-01')`;
  }
}

/** A record whole, with its node's name: what a finding copies as evidence. */
export type CitedRecord = FlowRecordView & { nodeName: string | null };

/**
 * The realm's records by id, each whole, outside any query limit: one record
 * an agent asks for (`get`), and the records a finding cites
 * (`FindingsService`). An id that is not the realm's, or has expired, is
 * simply not among them.
 */
export async function recordsById(
  q: Database | Transaction,
  realmId: string,
  ids: number[],
  owner: string | null = null,
): Promise<CitedRecord[]> {
  if (ids.length === 0) return [];
  const C = flowRecords;
  const rows = await q
    .select({
      ...Object.fromEntries(FIELDS.map((f) => [f, C[f]])),
      nodeName: nodes.name,
    })
    .from(C)
    .leftJoin(nodes, eq(nodes.id, C.nodeId))
    .where(
      and(
        inArray(C.id, ids),
        eq(C.realmId, realmId),
        owner ? sql`${C.nodeId} in (${ownedNodeIds(owner)})` : undefined,
      ),
    );
  return rows.map((row) => {
    const { nodeName, ...fields } = row as Record<string, unknown>;
    return { ...view(fields), nodeName: (nodeName as string | null) ?? null };
  });
}

/** A row as JSON: the flow id as a decimal string, times as ISO 8601. */
function view(row: Record<string, unknown>): FlowRecordView {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] =
      value instanceof Date
        ? value.toISOString()
        : typeof value === 'bigint'
          ? value.toString()
          : value;
  }
  out.id = String(row.id);
  if (row.endTime !== undefined) {
    out.endTime = toIso(row.endTime as Date | string);
  }
  return out as FlowRecordView;
}

const toIso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : new Date(v).toISOString();

/**
 * Where a page stopped, for the next: the sort and order, the window the
 * first page read, the sort's value at the last row, and its id.
 */
function writeCursor(
  sort: string,
  order: string,
  window: Window,
  value: string,
  id: number,
): string {
  return Buffer.from(
    JSON.stringify([
      sort,
      order,
      window.from.toISOString(),
      window.to.toISOString(),
      value,
      id,
    ]),
  ).toString('base64url');
}

/** An instant as `toISOString` writes it, which Postgres reads too; else null. */
function instant(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const at = new Date(value);
  return !Number.isNaN(at.getTime()) && at.toISOString() === value ? at : null;
}

/**
 * A cursor this search wrote, checked as `common/paging.ts` checks its own:
 * every value one Postgres takes, so a forged one is a 400 rather than an
 * error from the database. The window it carries is the query's: one named
 * again must be the same.
 */
const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

function readCursor(
  cursor: string,
  tag: string,
  sort: string,
  order: string,
  q: { from?: string | null; to?: string | null },
): { window: Window; value: string; id: number } {
  try {
    const [s, o, from, to, value, id] = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown[];
    const window = { from: instant(from), to: instant(to) };
    const same = (named: string | null | undefined, at: Date) =>
      named === undefined ||
      named === null ||
      new Date(named).getTime() === at.getTime();
    if (
      s === tag &&
      o === order &&
      window.from &&
      window.to &&
      window.from < window.to &&
      window.to.getTime() - window.from.getTime() <= MAX_SPAN_MS &&
      same(q.from, window.from) &&
      same(q.to, window.to) &&
      typeof value === 'string' &&
      (sort === 'bytes'
        ? /^(?:0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= MAX_PG_BIGINT
        : instant(value) !== null) &&
      typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      id > 0
    ) {
      return {
        window: { from: window.from, to: window.to },
        value,
        id,
      };
    }
  } catch {
    // Refused below.
  }
  throw new BadRequestException(
    'This cursor is not one a search of this sort, order and window answered: pass the next of the page before, with the same sort, order, from and to.',
  );
}
