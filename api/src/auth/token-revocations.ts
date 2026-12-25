import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, eq, gt, inArray, max } from 'drizzle-orm';

import { DRIZZLE, type Database } from '../database/database.module';
import {
  accountEvents,
  serviceAccountEvents,
  serviceAccounts,
  type AccountAction,
} from '../database/schema';

/**
 * Tokens issued before a change to their holder's account, refused.
 *
 * **Why this exists at all.** The API checks a token offline against Keycloak's
 * keys, and a token lives fifteen minutes; ending someone's Keycloak sessions
 * stops the next refresh and nothing else. So without this, a demoted manager
 * keeps a manager's token, and a disabled account keeps working, for whatever
 * is left of fifteen minutes.
 *
 * With it, the first request after the change answers 401. The console's BFF
 * then refreshes: a disabled or deleted account cannot, and its session ends;
 * a re-roled one comes back with a token carrying the new role, issued after
 * the change, and goes on -- which is how a role change applies at once
 * without signing anybody out.
 *
 * Seconds, as `iat` is, and **in two steps**, because a token issued earlier
 * in the second of a change carries the same `iat` as one issued after it:
 *
 *  - while that second lasts, tokens from before it are refused and tokens
 *    from it are not, so a refresh that lands in it is not refused into a loop;
 *  - once it has passed, tokens from it are refused too. A refresh then carries
 *    a later second, so a holder is asked to refresh once more at most.
 *
 * Accepting the change's own second for good would leave a token issued a
 * moment before the change working for its whole fifteen minutes.
 *
 * In memory, because the API is one instance (see the throttler in
 * app.module.ts), and seeded at boot from `account_events` so a restart does
 * not forget a change still inside a token's lifetime.
 */
@Injectable()
export class TokenRevocations implements OnModuleInit {
  private readonly logger = new Logger(TokenRevocations.name);

  /**
   * Keycloak subject, to its line: `settled`, the last second whose tokens are
   * refused; `pending`, the second of a change not yet over, before which they
   * are.
   */
  private readonly lines = new Map<
    string,
    { settled?: number; pending?: number }
  >();

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async onModuleInit(): Promise<void> {
    const since = new Date(Date.now() - SEED_WINDOW_MS);
    const [rows, saRows] = await Promise.all([
      this.db
        .select({
          subject: accountEvents.targetSubject,
          at: max(accountEvents.at),
        })
        .from(accountEvents)
        .where(
          and(
            gt(accountEvents.at, since),
            inArray(accountEvents.action, REVOKING),
          ),
        )
        .groupBy(accountEvents.targetSubject),
      // Also seed recent service-account secret rotations / disables / revokes so
      // pre-rotation JWTs stay refused across an API restart.
      this.db
        .select({
          subject: serviceAccounts.subject,
          at: max(serviceAccountEvents.at),
        })
        .from(serviceAccountEvents)
        .innerJoin(
          serviceAccounts,
          eq(serviceAccounts.id, serviceAccountEvents.serviceAccountId),
        )
        .where(
          and(
            gt(serviceAccountEvents.at, since),
            inArray(serviceAccountEvents.action, [
              'secret-rotated',
              'disabled',
              'revoked',
            ]),
          ),
        )
        .groupBy(serviceAccounts.subject),
    ]);

    for (const row of rows) {
      if (row.at) this.record(row.subject, row.at);
    }

    for (const row of saRows) {
      if (row.at) this.record(row.subject, row.at);
    }

    const total = rows.length + saRows.length;
    if (total) {
      this.logger.log(
        `Refusing tokens issued before recent changes to ${total} account(s)`,
      );
    }
  }

  /** Refuses the subject's tokens issued before `at`, and in its second once that is over. */
  revoke(subject: string, at: Date = new Date()): void {
    this.pruneExpired();
    this.record(subject, at);
  }

  private record(subject: string, at: Date): void {
    const second = Math.floor(at.getTime() / 1000);
    const line = this.settle(subject) ?? {};
    if (Date.now() >= (second + 1) * 1000) {
      line.settled = Math.max(line.settled ?? second, second);
    } else {
      line.pending = Math.max(line.pending ?? second, second);
    }
    this.lines.set(subject, line);
  }

  /** Lazy-prune revocation lines older than the maximum token lifetime window. */
  private pruneExpired(): void {
    const cutoffSec = Math.floor((Date.now() - SEED_WINDOW_MS) / 1000);
    for (const [sub, entry] of this.lines) {
      const latest = Math.max(entry.settled ?? 0, entry.pending ?? 0);
      if (latest > 0 && latest < cutoffSec) {
        this.lines.delete(sub);
      }
    }
  }

  /** Whether a token for `subject` issued at `iat` (epoch seconds) was revoked. */
  refuses(subject: string, iat: number | undefined): boolean {
    const line = this.settle(subject);
    if (!line) return false;
    // A token without `iat` cannot show it postdates the change.
    if (iat === undefined) return true;

    return (
      (line.settled !== undefined && iat <= line.settled) ||
      (line.pending !== undefined && iat < line.pending)
    );
  }

  /** The subject's line, with a change whose second has passed folded into it. */
  private settle(subject: string) {
    const line = this.lines.get(subject);
    if (
      line?.pending !== undefined &&
      Date.now() >= (line.pending + 1) * 1000
    ) {
      line.settled = Math.max(line.settled ?? line.pending, line.pending);
      line.pending = undefined;
    }
    return line;
  }
}

/** Every change that leaves the holder's current token saying too much. */
const REVOKING: AccountAction[] = [
  'role-changed',
  'disabled',
  'password-reset',
  'deleted',
  'signed-out',
];

/** Whether a change leaves the holder's current token saying too much. */
export function revokes(action: AccountAction): boolean {
  return REVOKING.includes(action);
}

/**
 * The changes that take the holder's access away rather than alter it. Their
 * tokens are refused before Keycloak is asked as well as after, so an old one
 * stops at once however long Keycloak takes. A role change is refused after
 * only: refused before, the holder's refresh would fetch the old role again.
 */
const ENDS_ACCESS: AccountAction[] = [
  'disabled',
  'password-reset',
  'deleted',
  'signed-out',
];

/** Whether a change takes the holder's access away: see `ENDS_ACCESS`. */
export function endsAccess(action: AccountAction): boolean {
  return ENDS_ACCESS.includes(action);
}

/** Comfortably longer than any token Keycloak issues here (900 s). */
const SEED_WINDOW_MS = 24 * 60 * 60 * 1000;
