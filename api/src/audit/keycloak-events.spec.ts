import { ServiceUnavailableException } from '@nestjs/common';

import type { Database } from '../database/database.module';
import { auditState, keycloakEvents } from '../database/schema';
import type {
  EventWindow,
  KeycloakAudit,
  KeycloakUserEvent,
} from './keycloak-audit.client';
import {
  fromAdmin,
  fromUser,
  KeycloakEventsService,
  readForward,
  type NewKeycloakEvent,
} from './keycloak-events.service';

/**
 * Keycloak's `/events` as 26.8.2 answers it: oldest first with
 * `direction=asc`, `dateFrom` in milliseconds and inclusive, then `first` and
 * `max` over that.
 */
function keycloakRecord(events: KeycloakUserEvent[]) {
  const sorted = [...events].sort((a, b) => a.time - b.time);
  const asked: EventWindow[] = [];
  const read = (window: EventWindow) => {
    asked.push(window);
    const from = window.from ?? -Infinity;
    const page = sorted
      .filter((e) => e.time >= from)
      .slice(window.first, window.first + window.max);
    return Promise.resolve(page.map(fromUser));
  };
  return { read, asked };
}

/** `keycloak_events` as the unique (kind, kc_id) index keeps it. */
function heldTable() {
  const held = new Map<string, NewKeycloakEvent>();
  const keep = (rows: NewKeycloakEvent[]) => {
    let added = 0;
    for (const row of rows) {
      if (held.has(row.kcId)) continue;
      held.set(row.kcId, row);
      added++;
    }
    return Promise.resolve(added);
  };
  return { held, keep };
}

const at = Date.UTC(2026, 10, 7, 9, 0, 0);
const event = (n: number, time: number): KeycloakUserEvent => ({
  id: `ev-${n}`,
  time,
  type: n % 3 ? 'LOGIN' : 'LOGIN_ERROR',
  userId: `user-${n % 7}`,
  details: { username: `person-${n % 7}` },
});

describe('reading Keycloak forward', () => {
  it('keeps every record once, a long record and a crowded millisecond included', async () => {
    // 1,050 records: most a millisecond apart, and 250 in one millisecond --
    // more than two pages that a window by time alone could never get past.
    const events = Array.from({ length: 1050 }, (_, n) =>
      event(n, n >= 400 && n < 650 ? at + 400 : at + n),
    );
    const keycloak = keycloakRecord(events);
    const table = heldTable();

    const kept = await readForward(undefined, keycloak.read, table.keep, 100);

    expect(kept).toBe(1050);
    expect(table.held.size).toBe(1050);
    // It got through the crowded millisecond by offset, then by time again.
    expect(keycloak.asked.some((w) => w.from === at + 400 && w.first > 0)).toBe(
      true,
    );
    expect(keycloak.asked.length).toBeLessThan(25);
  });

  it('carries on from the newest instant held, re-reading only that instant', async () => {
    const events = Array.from({ length: 30 }, (_, n) => event(n, at + n));
    const keycloak = keycloakRecord(events);
    const table = heldTable();
    await readForward(undefined, keycloak.read, table.keep, 100);

    const later = [...events, event(30, at + 30), event(31, at + 31)];
    const again = keycloakRecord(later);
    const kept = await readForward(at + 29, again.read, table.keep, 100);

    expect(kept).toBe(2);
    expect(again.asked).toEqual([{ from: at + 29, first: 0, max: 100 }]);
  });
});

describe('what is kept of a record', () => {
  it('keeps a sign-in as Keycloak gave it, the username from its details', () => {
    expect(
      fromUser({
        id: 'e1',
        time: at,
        type: 'LOGIN_ERROR',
        clientId: 'guardian-app',
        ipAddress: '192.0.2.7',
        error: 'invalid_user_credentials',
        details: { username: 'rhea', auth_method: 'openid-connect' },
      }),
    ).toEqual({
      kcId: 'e1',
      kind: 'user',
      at: new Date(at),
      type: 'LOGIN_ERROR',
      userSubject: null,
      username: 'rhea',
      clientId: 'guardian-app',
      ipAddress: '192.0.2.7',
      error: 'invalid_user_credentials',
      details: { username: 'rhea', auth_method: 'openid-connect' },
    });
  });

  it('keeps who changed what and from where, never what was set', () => {
    const row = fromAdmin({
      id: 'a1',
      time: at,
      operationType: 'UPDATE',
      resourceType: 'CLIENT',
      resourcePath: 'clients/abc',
      authDetails: {
        userId: 'admin-id',
        clientId: 'cid',
        ipAddress: '10.0.0.2',
      },
      // As Keycloak sends it: the client, secret masked or not.
      representation: '{"secret":"**********"}',
    } as Parameters<typeof fromAdmin>[0] & { representation: string });

    expect(row).toMatchObject({
      kind: 'admin',
      type: 'UPDATE',
      resourceType: 'CLIENT',
      resourcePath: 'clients/abc',
      userSubject: 'admin-id',
      ipAddress: '10.0.0.2',
    });
    expect(JSON.stringify(row)).not.toContain('secret');
  });
});

/**
 * Enough of drizzle for the service: the newest instant held per kind, the
 * inserts, and `audit_state`'s one row.
 */
function fakeDb(newest: Date | null = null) {
  let state: Record<string, unknown> | undefined;
  const rows: NewKeycloakEvent[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () =>
          Promise.resolve(
            table === auditState
              ? state
                ? [{ value: state }]
                : []
              : [{ newest }],
          ),
      }),
    }),
    insert: (table: unknown) => ({
      values: (value: unknown) => {
        if (table === keycloakEvents) {
          rows.push(...(value as NewKeycloakEvent[]));
          return {
            onConflictDoNothing: () => ({
              returning: () =>
                Promise.resolve((value as unknown[]).map(() => ({}))),
            }),
          };
        }
        return {
          onConflictDoUpdate: () => {
            state = (value as { value: Record<string, unknown> }).value;
            return Promise.resolve();
          },
        };
      },
    }),
  };
  return { db: db as unknown as Database, rows };
}

describe('KeycloakEventsService', () => {
  const audit = (over: Partial<KeycloakAudit>) =>
    ({
      configured: true,
      requireConfigured: () => undefined,
      userEvents: () => Promise.resolve([]),
      adminEvents: () => Promise.resolve([]),
      ...over,
    }) as unknown as KeycloakAudit;

  it('refuses, naming the client, when there is none to read with', async () => {
    const unset = audit({
      configured: false,
      requireConfigured: () => {
        throw new ServiceUnavailableException(
          'Access to … requires the guardian-audit client and its secret.',
        );
      },
    });
    const service = new KeycloakEventsService(unset, fakeDb().db);
    await expect(service.fresh()).rejects.toThrow(/guardian-audit/);
  });

  it("refuses in Keycloak's words until a read has once succeeded, then answers through a failure", async () => {
    let refuse = true;
    const keycloak = audit({
      userEvents: () =>
        refuse
          ? Promise.reject(
              new ServiceUnavailableException(
                'Keycloak denied this call to the guardian-audit client.',
              ),
            )
          : Promise.resolve([
              { id: 'e1', time: at, type: 'LOGIN', userId: 'u1' },
            ]),
    });
    const { db, rows } = fakeDb();
    const service = new KeycloakEventsService(keycloak, db);

    await expect(service.fresh()).rejects.toThrow(
      /denied this call to the guardian-audit/,
    );

    refuse = false;
    const synced = await service.sync();
    expect(synced).toMatchObject({ error: null });
    expect(rows.map((r) => r.kcId)).toEqual(['e1']);

    refuse = true;
    const failed = await service.sync();
    expect(failed.syncedAt).toBe(synced.syncedAt);
    expect(failed.error).toMatch(/denied/);
    // Stale, and said so, but readable.
    await expect(service.fresh()).resolves.toMatchObject({
      syncedAt: synced.syncedAt,
    });
  });

  it('reads again from a few minutes before the newest record held, so one committed late is kept', async () => {
    // Held: everything up to `at`. Keycloak stamped `late` a second before it,
    // and committed it only after that read.
    const events = [event(1, at - 1000), event(2, at), event(3, at + 1000)];
    const asked: EventWindow[] = [];
    const keycloak = audit({
      userEvents: (window: EventWindow) => {
        asked.push(window);
        return Promise.resolve(
          events
            .filter((e) => e.time >= (window.from ?? -Infinity))
            .slice(window.first, window.first + window.max),
        );
      },
    });
    const { db, rows } = fakeDb(new Date(at));

    await new KeycloakEventsService(keycloak, db).sync();

    expect(asked[0].from).toBe(at - 5 * 60_000);
    expect(rows.map((r) => r.kcId)).toContain('ev-1');
  });

  it('never throws, the database failing around the read included', async () => {
    const lost = () => Promise.reject(new Error('Connection terminated'));
    // Its own state unreadable: nothing is read from Keycloak either.
    const down = {
      select: () => ({ from: () => ({ where: lost }) }),
      insert: () => ({ values: () => ({ onConflictDoUpdate: lost }) }),
    } as unknown as Database;
    const service = new KeycloakEventsService(audit({}), down);
    await expect(service.sync()).resolves.toMatchObject({
      error: 'Connection terminated',
    });

    // Read through, and the state it reached unwritable.
    const { db } = fakeDb();
    const unwritable = {
      ...db,
      insert: (table: unknown) =>
        table === auditState
          ? { values: () => ({ onConflictDoUpdate: lost }) }
          : db.insert(table as never),
    } as unknown as Database;
    await expect(
      new KeycloakEventsService(audit({}), unwritable).sync(),
    ).resolves.toMatchObject({ error: 'Connection terminated' });
  });

  it('runs one read at a time, and a caller during one shares it', async () => {
    let calls = 0;
    const keycloak = audit({
      userEvents: () => {
        calls++;
        return new Promise((resolve) => setTimeout(() => resolve([]), 20));
      },
    });
    const service = new KeycloakEventsService(keycloak, fakeDb().db);
    await Promise.all([service.sync(), service.sync(), service.sync()]);
    expect(calls).toBe(1);
  });
});
