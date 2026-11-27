import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { eq, max } from 'drizzle-orm';

import { DRIZZLE, type Database } from '../database/database.module';
import {
  auditState,
  keycloakEvents,
  type KeycloakEventKind,
} from '../database/schema';
import {
  KeycloakAudit,
  type EventWindow,
  type KeycloakAdminEvent,
  type KeycloakUserEvent,
} from './keycloak-audit.client';

/** How the last read of Keycloak's records went, as `audit_state` keeps it. */
export interface KeycloakSyncState {
  /** When both records were last read through to the end. */
  syncedAt: string | null;
  /** Why the last read failed, if it did; cleared by the next that succeeds. */
  error: string | null;
  failedAt: string | null;
}

/** Records per request: Keycloak's own default page. */
export const SYNC_PAGE = 100;

/** Requests per record per run: 100,000 records, after which the next run carries on. */
const MAX_PAGES = 1000;

/** How often both records are read: well inside Keycloak's own expiry, and light on it. */
const SYNC_INTERVAL_MS = 5 * 60_000;

/** A read on behalf of a route waits this long for Keycloak, then answers from what is held. */
const READ_WAIT_MS = 5000;

/** A route reads Keycloak again only when the last read is older than this. */
const FRESH_MS = 30_000;

/**
 * How far before the newest record held a read starts. Keycloak stamps a
 * record when it happens and commits it after, so one can land behind a newer
 * one already read; reading from the newest instant alone would pass it by for
 * good.
 */
const LOOKBACK_MS = 5 * 60_000;

const STATE_KEY = 'keycloak-sync';

export type NewKeycloakEvent = typeof keycloakEvents.$inferInsert;

/**
 * Keycloak's records of the guardian realm, read into `keycloak_events`.
 *
 * Every five minutes, and on a route's read when the last is more than half a
 * minute old, both records -- sign-ins (`/events`) and admin changes
 * (`/admin-events`) -- are read oldest first from five minutes before the
 * newest instant already held (`LOOKBACK_MS`): Keycloak's `dateFrom` takes
 * milliseconds, and a record read twice is kept once (`kind`, Keycloak's id).
 * On an empty table that is everything Keycloak still holds, so a database
 * started over fills again with as much as Keycloak kept. One run at a time; a
 * caller during a run shares it.
 */
@Injectable()
export class KeycloakEventsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(KeycloakEventsService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<KeycloakSyncState>;
  private finishedAt = 0;

  constructor(
    private readonly keycloak: KeycloakAudit,
    @Inject(DRIZZLE) private readonly db: Database,
  ) {}

  get configured(): boolean {
    return this.keycloak.configured;
  }

  onApplicationBootstrap(): void {
    if (!this.configured) {
      this.logger.warn(
        "No guardian-audit client: Keycloak's sign-in and change records are not read. " +
          'Run ./setup.sh; see docs/identity.md#keycloaks-own-records.',
      );
      return;
    }
    void this.sync();
    this.timer = setInterval(() => void this.sync(), SYNC_INTERVAL_MS);
    this.timer.unref();
  }

  /** No read starts after this, and one under way finishes before the pool is drained. */
  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }

  /**
   * One read of both records. Never throws: how it went is the state it
   * returns. The database failing around the read -- its state unreadable, or
   * the state it reached unwritable -- is logged and answered as a failed
   * read, so the timer's reads, which nothing awaits, never reject unhandled.
   */
  sync(): Promise<KeycloakSyncState> {
    this.running ??= this.run()
      .catch((error: unknown): KeycloakSyncState => {
        const message = (error as Error).message;
        this.logger.warn(`Could not keep Keycloak's records: ${message}`);
        return {
          syncedAt: null,
          error: message,
          failedAt: new Date().toISOString(),
        };
      })
      .finally(() => {
        this.running = undefined;
        this.finishedAt = Date.now();
      });
    return this.running;
  }

  /**
   * Before a route answers: a read if the last is stale, waited for up to five
   * seconds. Refuses only when nothing has ever been read -- no client, or one
   * Keycloak has always refused -- so a Keycloak that is down for a while
   * leaves the records readable as far as they go.
   */
  async fresh(): Promise<KeycloakSyncState> {
    this.keycloak.requireConfigured();
    if (this.running || Date.now() - this.finishedAt > FRESH_MS) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        this.sync(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, READ_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    const state = await this.state();
    if (!state.syncedAt) {
      throw new ServiceUnavailableException(
        state.error ??
          'Keycloak records have not been synchronised yet. Try again shortly.',
      );
    }
    return state;
  }

  async state(): Promise<KeycloakSyncState> {
    const [row] = await this.db
      .select({ value: auditState.value })
      .from(auditState)
      .where(eq(auditState.key, STATE_KEY));
    return {
      syncedAt: null,
      error: null,
      failedAt: null,
      ...(row?.value as Partial<KeycloakSyncState> | undefined),
    };
  }

  private async run(): Promise<KeycloakSyncState> {
    const before = await this.state();
    let next: KeycloakSyncState;
    try {
      const users = await this.pull('user', (window) =>
        this.keycloak.userEvents(window).then((page) => page.map(fromUser)),
      );
      const admins = await this.pull('admin', (window) =>
        this.keycloak.adminEvents(window).then((page) => page.map(fromAdmin)),
      );
      if (users + admins > 0) {
        this.logger.log(
          `Kept ${users} sign-in and ${admins} change records from Keycloak`,
        );
      }
      next = {
        syncedAt: new Date().toISOString(),
        error: null,
        failedAt: null,
      };
    } catch (error) {
      const message = (error as Error).message;
      if (message !== before.error) {
        this.logger.warn(`Could not read Keycloak's records: ${message}`);
      }
      next = { ...before, error: message, failedAt: new Date().toISOString() };
    }
    await this.db
      .insert(auditState)
      .values({ key: STATE_KEY, value: { ...next } })
      .onConflictDoUpdate({
        target: auditState.key,
        set: { value: { ...next }, updatedAt: new Date() },
      });
    return next;
  }

  /** One record, from `LOOKBACK_MS` before the newest instant held; see `readForward`. */
  private async pull(
    kind: KeycloakEventKind,
    read: (window: EventWindow) => Promise<NewKeycloakEvent[]>,
  ): Promise<number> {
    const [held] = await this.db
      .select({ newest: max(keycloakEvents.at) })
      .from(keycloakEvents)
      .where(eq(keycloakEvents.kind, kind));
    const from = held?.newest ? held.newest.getTime() - LOOKBACK_MS : undefined;
    return readForward(from, read, async (rows) => {
      const added = await this.db
        .insert(keycloakEvents)
        .values(rows)
        .onConflictDoNothing({
          target: [keycloakEvents.kind, keycloakEvents.kcId],
        })
        .returning({ id: keycloakEvents.id });
      return added.length;
    });
  }
}

/**
 * Reads one of Keycloak's records oldest first, from `from` (inclusive) to its
 * end, handing each page to `keep`, which answers how many it had not held.
 *
 * The window moves to the last record of each full page, so a page re-reads
 * the instant it ends on, which `keep` dedupes; a page whose records all share
 * the instant it started from moves by offset instead, so it always gets
 * further. Bounded per run; the next carries on.
 */
export async function readForward(
  from: number | undefined,
  read: (window: EventWindow) => Promise<NewKeycloakEvent[]>,
  keep: (rows: NewKeycloakEvent[]) => Promise<number>,
  page = SYNC_PAGE,
): Promise<number> {
  let first = 0;
  let kept = 0;
  for (let n = 0; n < MAX_PAGES; n++) {
    const rows = await read({ from, first, max: page });
    if (rows.length) kept += await keep(rows);
    if (rows.length < page) break;

    const last = rows[rows.length - 1].at.getTime();
    if (last === from) {
      first += page;
    } else {
      from = last;
      first = 0;
    }
  }
  return kept;
}

/** A sign-in, a failure, a logout, as `keycloak_events` keeps it. */
export function fromUser(event: KeycloakUserEvent): NewKeycloakEvent {
  return {
    kcId: event.id,
    kind: 'user',
    at: new Date(event.time),
    type: event.type,
    userSubject: event.userId ?? null,
    username: event.details?.username ?? null,
    clientId: event.clientId ?? null,
    ipAddress: event.ipAddress ?? null,
    error: event.error ?? null,
    details: event.details ?? {},
  };
}

/**
 * A change made through the admin API, as `keycloak_events` keeps it: who made
 * it, from where, to what -- never `representation`, which can carry what was
 * set.
 */
export function fromAdmin(event: KeycloakAdminEvent): NewKeycloakEvent {
  return {
    kcId: event.id,
    kind: 'admin',
    at: new Date(event.time),
    type: event.operationType,
    resourceType: event.resourceType ?? null,
    resourcePath: event.resourcePath ?? null,
    userSubject: event.authDetails?.userId ?? null,
    username: null,
    clientId: event.authDetails?.clientId ?? null,
    ipAddress: event.authDetails?.ipAddress ?? null,
    error: event.error ?? null,
    details: event.details ?? {},
  };
}
