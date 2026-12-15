import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  max,
  min,
  ne,
  type SQL,
} from 'drizzle-orm';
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
import { keycloakEvents, type KeycloakEventKind } from '../database/schema';
import {
  toKeycloakChangeView,
  toSignInView,
  type KeycloakChangeView,
  type KeycloakRecordsView,
  type NamedKeycloakEvent,
  type SignInView,
} from './audit.dto';
import { KeycloakEventsService } from './keycloak-events.service';

/** What a sign-in read is filtered to. */
export interface SignInFilter {
  type?: string;
  /** One person's, by Keycloak `sub`: `keycloak_events_user_at` serves it. */
  user?: string;
  /** Only these people's: a manager's, those in their realms and their own. */
  users?: readonly string[];
}

/**
 * Keycloak's records, as kept in `keycloak_events`, read the way every log is
 * (`common/paging.ts`): sign-ins, and changes made through Keycloak's admin
 * API. Each read first brings the table up to date (`KeycloakEventsService.fresh`).
 *
 * A sign-in read leaves out `CLIENT_LOGIN`: a service account taking a token,
 * which guardian's own two clients do every few minutes and no person does.
 * It is kept, and a read for that type returns it.
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly events: KeycloakEventsService,
    @Inject(DRIZZLE) private readonly db: Database,
  ) {}

  /** Whether Keycloak's records are read here at all: the `guardian-audit` client exists. */
  get configured(): boolean {
    return this.events.configured;
  }

  async signIns(
    range: Range,
    filter: SignInFilter = {},
  ): Promise<Page<SignInView>> {
    await this.events.fresh();
    const rows = await this.read(
      this.db,
      'user',
      range,
      range.limit + 1,
      filter,
    );
    return toPage(rows, range.limit, toSignInView);
  }

  async signInsCsv(
    range: Pick<Range, 'from' | 'to'>,
    filter: SignInFilter = {},
  ): Promise<Readable> {
    await this.events.fresh();
    return streamCsv(this.db, {
      header: [
        'at',
        'type',
        'username',
        'user_id',
        'client',
        'ip_address',
        'error',
        'details',
      ],
      read: (tx, cursor, limit) =>
        this.read(tx, 'user', { ...range, cursor }, limit, filter),
      cells: (row) => {
        const v = toSignInView(row);
        return [
          v.at,
          v.type,
          v.username,
          v.userId,
          v.client,
          v.ipAddress,
          v.error,
          JSON.stringify(v.details),
        ];
      },
    });
  }

  async keycloakChanges(range: Range): Promise<Page<KeycloakChangeView>> {
    await this.events.fresh();
    const rows = await this.read(this.db, 'admin', range, range.limit + 1);
    return toPage(rows, range.limit, toKeycloakChangeView);
  }

  async keycloakChangesCsv(
    range: Pick<Range, 'from' | 'to'>,
  ): Promise<Readable> {
    await this.events.fresh();
    return streamCsv(this.db, {
      header: [
        'at',
        'operation',
        'resource_type',
        'resource_path',
        'actor',
        'actor_id',
        'ip_address',
        'error',
      ],
      read: (tx, cursor, limit) =>
        this.read(tx, 'admin', { ...range, cursor }, limit),
      cells: (row) => {
        const v = toKeycloakChangeView(row);
        return [
          v.at,
          v.operation,
          v.resourceType,
          v.resourcePath,
          v.actor,
          v.actorId,
          v.ipAddress,
          v.error,
        ];
      },
    });
  }

  /** How far each record reaches here, and how the last read went. Never reads Keycloak. */
  async records(): Promise<KeycloakRecordsView> {
    const [state, reach] = await Promise.all([
      this.events.state(),
      this.db
        .select({
          kind: keycloakEvents.kind,
          oldest: min(keycloakEvents.at),
          newest: max(keycloakEvents.at),
        })
        .from(keycloakEvents)
        .groupBy(keycloakEvents.kind),
    ]);
    const of = (kind: KeycloakEventKind) => {
      const r = reach.find((x) => x.kind === kind);
      return {
        oldest: r?.oldest?.toISOString() ?? null,
        newest: r?.newest?.toISOString() ?? null,
      };
    };
    return {
      configured: this.events.configured,
      ...state,
      signIns: of('user'),
      changes: of('admin'),
    };
  }

  private async read(
    db: Database | Transaction,
    kind: KeycloakEventKind,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
    filter: SignInFilter = {},
  ): Promise<NamedKeycloakEvent[]> {
    const where: SQL[] = [
      eq(keycloakEvents.kind, kind),
      ...rangeWhere(keycloakEvents.at, keycloakEvents.id, range),
    ];
    if (kind === 'user') {
      where.push(
        filter.type
          ? eq(keycloakEvents.type, filter.type)
          : ne(keycloakEvents.type, 'CLIENT_LOGIN'),
      );
      if (filter.user) where.push(eq(keycloakEvents.userSubject, filter.user));
      if (filter.users) {
        where.push(inArray(keycloakEvents.userSubject, [...filter.users]));
      }
    }
    const rows = await db
      .select()
      .from(keycloakEvents)
      .where(and(...where))
      .orderBy(...newestFirst(keycloakEvents.at, keycloakEvents.id))
      .limit(limit);
    const names = await usernames(
      db,
      rows.filter((r) => !r.username).map((r) => r.userSubject),
    );
    return rows.map((r) => ({
      ...r,
      name: r.userSubject ? (names.get(r.userSubject) ?? null) : null,
    }));
  }
}

/**
 * The latest username Keycloak recorded for each person, from their own
 * sign-ins: what an admin event, which carries only an id, is named by. A
 * service account's comes from its token requests (`CLIENT_LOGIN`).
 */
export async function usernames(
  db: Database | Transaction,
  subjects: (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(subjects.filter((s): s is string => !!s))];
  if (!wanted.length) return new Map();
  const rows = await db
    .selectDistinctOn([keycloakEvents.userSubject], {
      subject: keycloakEvents.userSubject,
      username: keycloakEvents.username,
    })
    .from(keycloakEvents)
    .where(
      and(
        eq(keycloakEvents.kind, 'user'),
        isNotNull(keycloakEvents.username),
        inArray(keycloakEvents.userSubject, wanted),
      ),
    )
    .orderBy(keycloakEvents.userSubject, desc(keycloakEvents.at));
  return new Map(rows.map((r) => [r.subject as string, r.username as string]));
}
