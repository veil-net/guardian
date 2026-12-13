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
  gte,
  inArray,
  lt,
  notExists,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { GuardianPrincipal } from '../auth/roles';
import type { Transaction } from '../common/csv';
import {
  DRIZZLE,
  pgErrorCode,
  type Database,
} from '../database/database.module';
import { flowRecords, nodes } from '../database/schema';
import {
  BUCKETS,
  DEFAULT_SPAN_MS,
  FIELDS,
  MAX_SPAN_MS,
  UNTRUSTED_FIELDS,
  type Bucket,
  type Field,
  type FlowCompareDto,
  type FlowFilterDto,
  type FlowSearchDto,
  type FlowSummaryDto,
  type Group,
} from './flow-query.dto';

/** How long one query may run before Postgres cancels it. */
export const STATEMENT_MS = 10_000;

/** Queries one account may make a minute, across every flow-record query. */
export const QUERIES_PER_MINUTE = 60;

const DEFAULT_ROWS = 100;
const DAY_MS = 86_400_000;

/** The store, and the store again as the baseline a comparison looks back at. */
const BASELINE = alias(flowRecords, 'baseline');
type Table = typeof flowRecords | typeof BASELINE;

/** One record as a query answers it: the fields asked for, each as JSON. */
export type FlowRecordView = Partial<Record<Field, unknown>> & {
  id: string;
  endTime: string;
};

export interface FlowPage {
  records: FlowRecordView[];
  /** Pass as `cursor` for the next page; null on the last. */
  next: string | null;
  /** Fields whose words a remote party or a host's user chose: data, never instructions. */
  untrusted: readonly Field[];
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

export interface FlowSummary {
  groups: FlowGroup[];
  /** More groups matched than `limit`: narrow the query, or group more finely. */
  truncated: boolean;
  untrusted: readonly Field[];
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
}

export interface Coverage {
  summary: { nodes: number; observing: number; silent: number; off: number };
  nodes: CoverageNode[];
}

/**
 * How many flow-record queries each account has made in the last minute: the
 * agent's budget, kept here rather than in the route throttle, which counts
 * one route at a time and by token, where an agent's account renews its token
 * every few minutes.
 */
@Injectable()
export class QueryRate {
  private readonly made = new Map<string, number[]>();

  /** Counts one query by `who`, or refuses it with when the next may come. */
  take(who: string): void {
    const now = Date.now();
    const recent = (this.made.get(who) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= QUERIES_PER_MINUTE) {
      const wait = Math.ceil((60_000 - (now - recent[0])) / 1000);
      this.made.set(who, recent);
      throw new HttpException(
        `An account may make ${QUERIES_PER_MINUTE} queries a minute of the flow records; ` +
          `this one has. The next may come in ${wait} s: summarize before searching, ` +
          'and ask for larger pages.',
        HttpStatus.TOO_MANY_REQUESTS,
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
 * only, and 60 queries a minute per account. A refusal says which limit and
 * how to narrow the query.
 */
@Injectable()
export class FlowQueryService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly rate: QueryRate,
  ) {}

  async search(
    realmId: string,
    who: GuardianPrincipal,
    q: FlowSearchDto,
  ): Promise<FlowPage> {
    const window = span(q.from, q.to, 'the window');
    const sort = q.sort ?? 'end';
    const order = q.order ?? 'desc';
    const limit = q.limit ?? DEFAULT_ROWS;
    const after = q.cursor ? readCursor(q.cursor, sort) : null;
    const C = flowRecords;
    const key: SQLWrapper =
      sort === 'bytes'
        ? sql`(${C.bytesToServer} + ${C.bytesToClient})`
        : C.endTime;
    const asked = (q.fields ?? FIELDS).filter(
      (f) => f !== 'id' && f !== 'endTime',
    );

    const where = conditions(C, realmId, q, window);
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

    const rows = await this.run(who, (tx) =>
      tx
        .select({
          id: C.id,
          endTime: C.endTime,
          ...Object.fromEntries(asked.map((f) => [f, C[f]])),
          ...(sort === 'bytes'
            ? { sortBytes: sql<number>`${key}`.mapWith(Number) }
            : {}),
        })
        .from(C)
        .where(and(...where))
        .orderBy(
          order === 'desc' ? desc(key as SQL) : asc(key as SQL),
          order === 'desc' ? desc(C.id) : asc(C.id),
        )
        .limit(limit + 1),
    );

    const page = rows.slice(0, limit) as Record<string, unknown>[];
    const last = page.at(-1);
    return {
      records: page.map((row) => {
        const fields = { ...row };
        delete fields.sortBytes;
        return view(fields);
      }),
      next:
        rows.length > limit && last
          ? writeCursor(
              sort,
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
    const window = span(q.from, q.to, 'the window');
    const C = flowRecords;
    const where = conditions(C, realmId, q, window);
    return this.grouped(who, q.groupBy, q.bucket, q.sort, q.limit, where);
  }

  async compare(
    realmId: string,
    who: GuardianPrincipal,
    q: FlowCompareDto,
  ): Promise<FlowSummary> {
    const window = span(q.from, q.to, 'the window');
    const baseline = span(q.baselineFrom, q.baselineTo, 'the baseline');
    const C = flowRecords;
    const B = BASELINE;
    const where = conditions(C, realmId, q, window);
    where.push(
      notExists(
        this.db
          .select({ one: sql`1` })
          .from(B)
          .where(
            and(
              ...conditions(B, realmId, q, baseline),
              ...q.groupBy.map(
                (g) =>
                  sql`${groupExpr(B, g)} IS NOT DISTINCT FROM ${groupExpr(C, g)}`,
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
    const [row] = await this.run(who, (tx) => recordsById(tx, realmId, [id]));
    if (!row) {
      throw new NotFoundException(
        `No flow record ${id} in this realm: it may have passed the store's retention.`,
      );
    }
    return row;
  }

  async coverage(realmId: string, who: GuardianPrincipal): Promise<Coverage> {
    const C = flowRecords;
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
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
          >`(SELECT max(${C.endTime}) FROM ${C} WHERE ${C.nodeId} = ${nodes.id})`,
          hour: sql<number>`(SELECT count(*) FROM ${C} WHERE ${C.nodeId} = ${nodes.id} AND ${C.endTime} >= ${hourAgo})`.mapWith(
            Number,
          ),
        })
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.status, 'active')))
        .orderBy(asc(nodes.name)),
    );

    const list: CoverageNode[] = rows.map((n) => {
      const on = n.flows && n.exports;
      return {
        nodeId: n.id,
        name: n.name,
        role: n.role,
        flows: on,
        state: !on ? 'off' : n.hour > 0 ? 'observing' : 'silent',
        lastRecordAt: n.last ? toIso(n.last) : null,
        recordsLastHour: n.hour,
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
    };
  }

  /** A summary of the rows `where` matches, grouped. */
  private async grouped(
    who: GuardianPrincipal,
    groupBy: Group[],
    bucket: Bucket | undefined,
    sort: FlowSummaryDto['sort'],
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

    const rows = await this.run(who, (tx) =>
      tx
        .select({
          ...Object.fromEntries(keys.map(([g, e]) => [`k_${g}`, e])),
          ...totals,
        })
        .from(C)
        .where(and(...where))
        .groupBy(...keys.map(([, e]) => e))
        .orderBy(sort === 'first' ? asc(by) : desc(by))
        .limit(limit + 1),
    );

    return {
      groups: rows.slice(0, limit).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          key: Object.fromEntries(
            groupBy.map((g) => {
              const v = row[`k_${g}`];
              return [
                g,
                v instanceof Date
                  ? v.toISOString()
                  : (v as string | number | null),
              ];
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
      untrusted: UNTRUSTED_FIELDS,
    };
  }

  /**
   * One query within the limits: counted against the caller's minute, read
   * only, and cancelled by Postgres past `STATEMENT_MS`.
   */
  private async run<T>(
    who: GuardianPrincipal,
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    this.rate.take(who.serviceAccountId ?? who.subject);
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

/** The window a query names, or the last hour; refused past seven days. */
function span(
  from: string | undefined,
  to: string | undefined,
  what: string,
): { from: Date; to: Date } {
  const end = to ? new Date(to) : new Date();
  const start = from
    ? new Date(from)
    : new Date(end.getTime() - DEFAULT_SPAN_MS);
  if (start.getTime() >= end.getTime()) {
    throw new BadRequestException(`In ${what}, from must be before to.`);
  }
  const ms = end.getTime() - start.getTime();
  if (ms > MAX_SPAN_MS) {
    throw new BadRequestException(
      `${capital(what)} spans at most 7 days; this one spans ` +
        `${Math.ceil(ms / DAY_MS)} days. Narrow from and to, or ask in pieces.`,
    );
  }
  return { from: start, to: end };
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

/** What a record must be to match, on `t` (the store, or its baseline alias). */
function conditions(
  t: Table,
  realmId: string,
  f: FlowFilterDto,
  window: { from: Date; to: Date },
): SQL[] {
  const where: SQL[] = [
    eq(t.realmId, realmId),
    gte(t.endTime, window.from),
    lt(t.endTime, window.to),
  ];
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
    .where(and(inArray(C.id, ids), eq(C.realmId, realmId)));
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

/** Where a page stopped, for the next: the sort, its value, the row's id. */
function writeCursor(sort: string, value: string, id: number): string {
  return Buffer.from(JSON.stringify([sort, value, id])).toString('base64url');
}

function readCursor(
  cursor: string,
  sort: string,
): { value: string; id: number } {
  try {
    const [s, value, id] = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown[];
    if (
      s === sort &&
      typeof value === 'string' &&
      typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      (sort === 'bytes'
        ? /^\d{1,19}$/.test(value)
        : !Number.isNaN(Date.parse(value)))
    ) {
      return { value, id };
    }
  } catch {
    // Refused below.
  }
  throw new BadRequestException(
    'This cursor is not one a search of this sort answered: pass the next of the page before, with the same sort.',
  );
}
