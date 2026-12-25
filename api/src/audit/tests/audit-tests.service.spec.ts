import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type { Database } from '../../database/database.module';
import {
  auditState,
  auditTestSettings,
  auditTestTransitions,
  realms,
  type InventoryFlowRow,
} from '../../database/schema';
import { inventoryView } from '../../inventory/inventory.view';
import { CATALOGUE } from '../catalogue';
import type { Gathered } from './checks';
import { AuditTestsService } from './audit-tests.service';

/** `audit_state`, the transitions and the settings, enough for a run. */
function store() {
  let state: Record<string, unknown> | undefined;
  const transitions: { testId: string; status: string }[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => {
        if (table === auditTestSettings) {
          return Object.assign(Promise.resolve([]), {
            where: () => ({ limit: () => Promise.resolve([]) }),
          });
        }
        return {
          where: () =>
            Promise.resolve(
              table === auditState && state ? [{ value: state }] : [],
            ),
        };
      },
    }),
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => {
        if (table === auditTestTransitions) {
          transitions.push(
            ...([v].flat() as { testId: string; status: string }[]),
          );
          return Promise.resolve();
        }
        return {
          onConflictDoUpdate: () => {
            state = (v as { value: Record<string, unknown> }).value;
            return Promise.resolve();
          },
        };
      },
    }),
  };
  // One run's read and writes in a transaction, under an advisory lock.
  Object.assign(db, {
    execute: () => Promise.resolve(),
    transaction: <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
  });
  return { db: db as unknown as Database, transitions };
}

const gathered = (now: Date, expired: boolean): Gathered => ({
  now,
  accounts: [],
  accountEvents: [],
  refusedRenewals: [],
  renewedAfterRevocation: [],
  revokedMachines: 0,
  services: [],
  blocks: [],
  certificates: [],
  authorities: [],
  endpoints: [],
  machines: [
    {
      realm: 'field',
      name: 'late',
      status: 'active',
      notAfter: new Date(
        expired ? '2026-11-01T00:00:00Z' : '2027-01-01T00:00:00Z',
      ),
      issuedBy: '0b0f1c55-1a51-4d7e-9a0b-000000000001',
      revokedAt: null,
    },
  ],
});

const service = (db: Database) =>
  new AuditTestsService(
    db,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

describe('AuditTestsService', () => {
  it('stores only a change of status, and keeps since across runs that change nothing', async () => {
    const { db, transitions } = store();
    const tests = service(db);
    const gather = jest.spyOn(
      tests as unknown as { gather: () => Promise<Gathered> },
      'gather',
    );

    gather.mockResolvedValueOnce(
      gathered(new Date('2026-11-07T10:00:00Z'), false),
    );
    await tests.run();
    const first = transitions.length;
    expect(first).toBe(16);

    gather.mockResolvedValueOnce(
      gathered(new Date('2026-11-07T11:00:00Z'), true),
    );
    await tests.run();
    expect(transitions.slice(first)).toEqual([
      expect.objectContaining({
        testId: 'no-expired-machine-credential',
        status: 'failing',
      }),
    ]);

    gather.mockResolvedValueOnce(
      gathered(new Date('2026-11-07T12:00:00Z'), true),
    );
    await tests.run();
    expect(transitions.length).toBe(first + 1);

    const [test] = (await tests.list()).filter(
      (t) => t.id === 'no-expired-machine-credential',
    );
    expect(test).toMatchObject({
      status: 'failing',
      since: '2026-11-07T11:00:00.000Z',
      checkedAt: '2026-11-07T12:00:00.000Z',
      found: 1,
      total: 1,
    });
  });

  describe('the schedule', () => {
    const start = new Date('2026-11-07T10:00:00Z');
    beforeEach(() => jest.useFakeTimers({ now: start }));
    afterEach(() => jest.useRealTimers());

    const next = async (tests: AuditTestsService) => {
      const listed = await tests.list();
      expect(new Set(listed.map((t) => t.everySeconds))).toEqual(
        new Set([3600]),
      );
      const at = new Set(listed.map((t) => t.nextRunAt));
      expect(at.size).toBe(1);
      return [...at][0];
    };

    it('says when the timers next run: a minute after the start, then on each hour from it, and Run now moves neither', async () => {
      const { db } = store();
      const tests = service(db);
      const gather = jest
        .spyOn(
          tests as unknown as { gather: () => Promise<Gathered> },
          'gather',
        )
        .mockImplementation(() =>
          Promise.resolve(gathered(new Date(Date.now()), false)),
        );

      // Nothing is scheduled before the API has started.
      expect(await next(tests)).toBeNull();

      tests.onApplicationBootstrap();
      expect(await next(tests)).toBe('2026-11-07T10:01:00.000Z');

      // The first run, a minute in: the next is the first hourly tick.
      await jest.advanceTimersByTimeAsync(60_000);
      expect(gather).toHaveBeenCalledTimes(1);
      expect(await next(tests)).toBe('2026-11-07T11:00:00.000Z');

      // A manager's run now leaves the schedule where it was.
      await tests.run();
      expect(gather).toHaveBeenCalledTimes(2);
      expect(await next(tests)).toBe('2026-11-07T11:00:00.000Z');

      // The hourly tick, an hour after the start, moves it on an hour.
      await jest.advanceTimersByTimeAsync(59 * 60_000);
      expect(gather).toHaveBeenCalledTimes(3);
      expect(await next(tests)).toBe('2026-11-07T12:00:00.000Z');
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(await next(tests)).toBe('2026-11-07T13:00:00.000Z');

      // Stopped, it runs no more.
      await tests.onApplicationShutdown();
      expect(await next(tests)).toBeNull();
    });
  });
});

describe("an audit test's owner", () => {
  it('is the account named, read alone, and an enabled person', async () => {
    const refusals: Record<string, Error> = {
      'sub-gone': new NotFoundException('Account not found.'),
      'sub-robot': new BadRequestException('robot is a service account.'),
      'sub-disabled': new ConflictException('k.lowe is disabled.'),
    };
    const ownerFor = jest.fn((id: string) =>
      id in refusals
        ? Promise.reject(refusals[id])
        : Promise.resolve({ subject: id, username: 'k.lowe' }),
    );
    const tests = new AuditTestsService(
      store().db,
      { ownerFor } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const [{ id }] = CATALOGUE.tests;

    await expect(
      tests.configure(id, { owner: 'sub-ops' }, 'admin'),
    ).resolves.toMatchObject({ id });
    // Gone, a service account, or disabled: one refusal for each.
    for (const owner of Object.keys(refusals)) {
      await expect(tests.configure(id, { owner }, 'admin')).rejects.toThrow(
        new BadRequestException('The owner must be an enabled account.'),
      );
    }
    expect(ownerFor.mock.calls.map(([owner]) => owner)).toEqual([
      'sub-ops',
      ...Object.keys(refusals),
    ]);
  });
});

describe('AuditTestsService.gather', () => {
  it('reads uncapped service rows so a resumed TLS 1.1 pair past 1,000 high pairs fails no-weak-transport', async () => {
    const now = new Date('2026-11-07T12:00:00Z');
    const makeRow = (
      i: number,
      over: Partial<InventoryFlowRow> = {},
    ): InventoryFlowRow => ({
      id: String(i),
      nodeId: 'n1',
      source: 'interfaces',
      role: 'client',
      server: `10.1.${Math.floor(i / 250)}.${i % 250}`,
      serverPort: 443,
      transport: 'tcp',
      protocol: 'tls',
      application: null,
      keyExchange: 'classical',
      group: 'x25519',
      lagging: null,
      tlsVersion: 'TLS 1.3',
      cipher: 'TLS_AES_128_GCM_SHA256',
      flows: 1,
      bytesToServer: 100,
      bytesToClient: 100,
      packetsToServer: 1,
      packetsToClient: 1,
      clientOfferedPq: false,
      standing: null,
      authentication: null,
      peer: null,
      unit: null,
      evidence: {},
      firstSeen: now,
      lastSeen: now,
      ...over,
    });
    const rows: InventoryFlowRow[] = [
      ...Array.from({ length: 1_000 }, (_, i) => makeRow(i + 1)),
      makeRow(1_001, {
        server: '10.9.9.9',
        tlsVersion: 'TLS 1.1',
        keyExchange: 'resumed',
        group: null,
        cipher: 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
      }),
    ];
    const scope = {
      nodes: [],
      rows,
      now: now.getTime(),
      since: now.getTime() - 7 * 86_400_000,
      lastRecord: new Map<string, Date>(),
      changes: [],
      trend: [],
    };
    // Confirm the capped inventory view really drops the resumed TLS 1.1 pair.
    const capped = inventoryView(scope, {
      window: '7d',
      source: 'interfaces',
      policy: 'nist',
    });
    expect(capped.services).toHaveLength(1_000);
    expect(capped.services.some((s) => s.server === '10.9.9.9')).toBe(false);
    const scopeFn = jest.fn().mockResolvedValue(scope);
    const inventoryFn = jest
      .fn()
      .mockImplementation(
        (_realmId: string, q: Parameters<typeof inventoryView>[1]) =>
          Promise.resolve(inventoryView(scope, q)),
      );
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === realms) {
            return {
              where: () => ({
                orderBy: () => Promise.resolve([{ id: 'r1', name: 'corp' }]),
              }),
            };
          }
          if (table === auditTestSettings) {
            return Object.assign(Promise.resolve([]), {
              where: () => ({ limit: () => Promise.resolve([]) }),
            });
          }
          const empty = Promise.resolve([]);
          return Object.assign(empty, {
            where: () => empty,
            innerJoin: () =>
              Object.assign(empty, {
                innerJoin: () => ({ where: () => empty }),
              }),
          });
        },
      }),
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: () => Promise.resolve(),
          then: (resolve: () => unknown) => resolve(),
        }),
      }),
      execute: () => Promise.resolve(),
      transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    };
    const tests = new AuditTestsService(
      db as unknown as Database,
      { list: () => Promise.resolve({ accounts: [] }) } as never,
      { scope: scopeFn, inventory: inventoryFn } as never,
      {
        certificates: () => Promise.resolve([]),
        authorities: () => Promise.resolve([]),
      } as never,
      { list: () => Promise.resolve([]) } as never,
      { blocks: () => Promise.resolve([]) } as never,
    );

    const latest = await tests.run();
    const result = latest.results['no-weak-transport'];
    expect(scopeFn).toHaveBeenCalledWith('r1', {
      window: '7d',
      source: 'interfaces',
      policy: 'nist',
    });
    expect(inventoryFn).not.toHaveBeenCalled();
    expect(result.status).toBe('failing');
    expect(result.total).toBe(1_001);
    expect(result.items).toEqual([
      expect.objectContaining({ label: '10.9.9.9:443' }),
    ]);
  });
});
