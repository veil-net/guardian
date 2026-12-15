import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Readable } from 'node:stream';

import type { Actor } from '../common/actor';
import { streamCsv, type Transaction } from '../common/csv';
import {
  newestFirst,
  rangeWhere,
  toPage,
  type Page,
  type Range,
} from '../common/paging';

import { DRIZZLE, type Database } from '../database/database.module';
import {
  controlEvents,
  realms,
  type ControlAction,
  type ControlEventRow,
  type ControlOutcome,
} from '../database/schema';
import {
  toControlEventView,
  toRealmControlEventView,
  type ControlEventView,
  type RealmControlEventView,
} from './realm-control.dto';

/** One action, as it is recorded. */
export interface ControlEntry {
  actor: Actor;
  realmId: string;
  nodeId: string | null;
  action: ControlAction;
  outcome: ControlOutcome;
  details?: Record<string, unknown>;
  message?: string | null;
}

/**
 * The record across realms as CSV: each action's realm by name beside the
 * columns a realm's own file has. Evidence's network-control-changes writes
 * the same, so the two files read alike.
 */
export const REALM_CONTROL_CSV = {
  header: [
    'at',
    'realm',
    'actor',
    'node_id',
    'action',
    'outcome',
    'details',
    'message',
    'source_addr',
  ],
  cells: (row: ControlEventRow & { realm: string }) => {
    const e = toControlEventView(row);
    return [
      e.at,
      row.realm,
      e.actor,
      e.nodeId,
      e.action,
      e.outcome,
      JSON.stringify(e.details),
      e.message,
      e.sourceAddr,
    ];
  },
};

/**
 * The AU-2 record of realm control: every action an operator took on a node,
 * and every control credential issued, written whether it worked or not.
 */
@Injectable()
export class ControlEventsService {
  private readonly logger = new Logger(ControlEventsService.name);

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /**
   * In the table and the log. The action has already happened, or been
   * refused, by the time this runs, so a record that fails to write is logged
   * loudly and does not fail the request.
   */
  async record(entry: ControlEntry): Promise<void> {
    const by = entry.actor.username ?? entry.actor.subject;
    const details = entry.details ?? {};
    this.logger.log(
      `Control ${entry.action} ${entry.outcome}: node ${entry.nodeId ?? '-'} ` +
        `in realm ${entry.realmId} by ${by} from ${entry.actor.sourceAddr ?? 'unknown'}` +
        (Object.keys(details).length ? ` ${JSON.stringify(details)}` : '') +
        (entry.message ? ` (${entry.message})` : ''),
    );

    try {
      await this.db.insert(controlEvents).values({
        actorSubject: entry.actor.subject,
        actorUsername: entry.actor.username,
        realmId: entry.realmId,
        nodeId: entry.nodeId,
        action: entry.action,
        outcome: entry.outcome,
        details,
        message: entry.message ?? null,
        sourceAddr: entry.actor.sourceAddr,
      });
    } catch (error) {
      this.logger.error(
        `Could not record that ${by} ${entry.action} node ${entry.nodeId ?? '-'}: ${String(error)}`,
      );
    }
  }

  /**
   * A realm's record over a period, a page at a time, newest first: every
   * node's, or `nodeId`'s alone.
   */
  async list(
    realmId: string,
    range: Range,
    nodeId?: string,
  ): Promise<Page<ControlEventView>> {
    const rows = await this.read(
      this.db,
      realmId,
      range,
      range.limit + 1,
      nodeId,
    );
    return toPage(rows, range.limit, toControlEventView);
  }

  /** A realm's record over a period as CSV, however long; see `streamCsv`. */
  csv(realmId: string, range: Pick<Range, 'from' | 'to'>): Readable {
    return streamCsv(this.db, {
      header: [
        'at',
        'actor',
        'node_id',
        'action',
        'outcome',
        'details',
        'message',
        'source_addr',
      ],
      read: (tx, cursor, limit) =>
        this.read(tx, realmId, { ...range, cursor }, limit),
      cells: (row) => {
        const e = toControlEventView(row);
        return [
          e.at,
          e.actor,
          e.nodeId,
          e.action,
          e.outcome,
          JSON.stringify(e.details),
          e.message,
          e.sourceAddr,
        ];
      },
    });
  }

  /**
   * Every realm's record over a period, archived realms' included, a page at
   * a time, newest first: one realm's read as `list` makes it, through
   * `control_events_realm_at`, for each realm, merged in the same order. The
   * page's cursor is the record's own `(at, id)`, whichever realm its last
   * row is in.
   */
  async listAll(
    range: Range,
    realmIds: readonly string[] | null = null,
  ): Promise<Page<RealmControlEventView>> {
    const rows = await this.readAll(this.db, range, range.limit + 1, realmIds);
    return toPage(rows, range.limit, toRealmControlEventView);
  }

  /** Every realm's record over a period as CSV, each row's realm named; see `streamCsv`. */
  csvAll(
    range: Pick<Range, 'from' | 'to'>,
    realmIds: readonly string[] | null = null,
  ): Readable {
    return streamCsv(this.db, {
      ...REALM_CONTROL_CSV,
      read: (tx, cursor, limit) =>
        this.readAll(tx, { ...range, cursor }, limit, realmIds),
    });
  }

  /**
   * At most `limit` rows of each realm's, read laterally over its index, and
   * the newest `limit` of them all: no realm's rows past the page are read,
   * however long its record or busy the others.
   */
  private readAll(
    db: Database | Transaction,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
    /** Only these realms' record (a scoped manager's); every realm's when null. */
    realmIds: readonly string[] | null = null,
  ) {
    const recent = db
      .select()
      .from(controlEvents)
      .where(
        and(
          eq(controlEvents.realmId, realms.id),
          ...rangeWhere(controlEvents.at, controlEvents.id, range),
        ),
      )
      .orderBy(...newestFirst(controlEvents.at, controlEvents.id))
      .limit(limit)
      .as('recent');

    return db
      .select({
        id: recent.id,
        at: recent.at,
        actorSubject: recent.actorSubject,
        actorUsername: recent.actorUsername,
        realmId: recent.realmId,
        nodeId: recent.nodeId,
        action: recent.action,
        outcome: recent.outcome,
        details: recent.details,
        message: recent.message,
        sourceAddr: recent.sourceAddr,
        realm: realms.name,
      })
      .from(realms)
      .crossJoinLateral(recent)
      .where(
        realmIds === null
          ? undefined
          : realmIds.length > 0
            ? inArray(realms.id, [...realmIds])
            : sql`false`,
      )
      .orderBy(desc(recent.at), desc(recent.id))
      .limit(limit);
  }

  private read(
    db: Database | Transaction,
    realmId: string,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
    nodeId?: string,
  ) {
    return db
      .select()
      .from(controlEvents)
      .where(
        and(
          eq(controlEvents.realmId, realmId),
          nodeId ? eq(controlEvents.nodeId, nodeId) : undefined,
          ...rangeWhere(controlEvents.at, controlEvents.id, range),
        ),
      )
      .orderBy(...newestFirst(controlEvents.at, controlEvents.id))
      .limit(limit);
  }
}
