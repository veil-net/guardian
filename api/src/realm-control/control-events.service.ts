import { Inject, Injectable, Logger } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';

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

  /** A realm's record, newest first. */
  async list(realmId: string, limit = 100): Promise<ControlEventView[]> {
    const rows = await this.db
      .select()
      .from(controlEvents)
      .where(eq(controlEvents.realmId, realmId))
      .orderBy(desc(controlEvents.at))
      .limit(limit);

    return rows.map(toControlEventView);
  }
}
