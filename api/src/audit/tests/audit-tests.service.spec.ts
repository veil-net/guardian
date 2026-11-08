import type { Database } from '../../database/database.module';
import {
  auditState,
  auditTestSettings,
  auditTestTransitions,
} from '../../database/schema';
import type { Gathered } from './checks';
import { AuditTestsService } from './audit-tests.service';

/** `audit_state`, the transitions and the settings, enough for a run. */
function store() {
  let state: Record<string, unknown> | undefined;
  const transitions: { testId: string; status: string }[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => {
        if (table === auditTestSettings) return Promise.resolve([]);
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

describe('AuditTestsService', () => {
  it('stores only a change of status, and keeps since across runs that change nothing', async () => {
    const { db, transitions } = store();
    const service = new AuditTestsService(
      db,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const gather = jest.spyOn(
      service as unknown as { gather: () => Promise<Gathered> },
      'gather',
    );

    gather.mockResolvedValueOnce(
      gathered(new Date('2026-11-07T10:00:00Z'), false),
    );
    await service.run();
    const first = transitions.length;
    expect(first).toBe(16);

    gather.mockResolvedValueOnce(
      gathered(new Date('2026-11-07T11:00:00Z'), true),
    );
    await service.run();
    expect(transitions.slice(first)).toEqual([
      expect.objectContaining({
        testId: 'no-expired-machine-credential',
        status: 'failing',
      }),
    ]);

    gather.mockResolvedValueOnce(
      gathered(new Date('2026-11-07T12:00:00Z'), true),
    );
    await service.run();
    expect(transitions.length).toBe(first + 1);

    const [test] = (await service.list()).filter(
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
});
