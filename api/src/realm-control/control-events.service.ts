import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Readable } from 'node:stream';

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
  type ControlAction,
  type ControlOutcome,
} from '../database/schema';
import { toControlEventView, type ControlEventView } from './realm-control.dto';

/** Who asked, as the request carried them. */
export interface ControlActor {
  subject: string;
  username: string | null;
  sourceAddr: string | null;
}

/** One action, as it is recorded. */
export interface ControlEntry {
  actor: ControlActor;
  realmId: string;
  nodeId: string | null;
  action: ControlAction;
  outcome: ControlOutcome;
  details?: Record<string, unknown>;
  message?: string | null;
}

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

  /** A realm's record over a period, a page at a time, newest first. */
  async list(realmId: string, range: Range): Promise<Page<ControlEventView>> {
    const rows = await this.read(this.db, realmId, range, range.limit + 1);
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

  private read(
    db: Database | Transaction,
    realmId: string,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
  ) {
    return db
      .select()
      .from(controlEvents)
      .where(
        and(
          eq(controlEvents.realmId, realmId),
          ...rangeWhere(controlEvents.at, controlEvents.id, range),
        ),
      )
      .orderBy(...newestFirst(controlEvents.at, controlEvents.id))
      .limit(limit);
  }
}
