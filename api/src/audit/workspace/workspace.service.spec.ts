import { ConflictException, NotFoundException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect, QueryBuilder } from 'drizzle-orm/pg-core';

import type { AccountsService } from '../../accounts/accounts.service';
import { EXTERNAL_AUDITOR, GuardianRole } from '../../auth/roles';
import type { Database } from '../../database/database.module';
import {
  auditMembers,
  auditRequests,
  audits,
  type AuditRequestRow,
  type AuditRow,
} from '../../database/schema';
import type { EvidenceService } from '../evidence/evidence.service';
import type { PackService } from '../evidence/pack.service';
import { WorkspaceService } from './workspace.service';

const AUDIT = '5f1c0a2e-0000-4000-8000-00000000c001';
const REQUEST = '5f1c0a2e-0000-4000-8000-00000000d001';

const audit: AuditRow = {
  id: AUDIT,
  name: 'SOC 2 Type II',
  frameworks: ['soc2'],
  periodFrom: new Date('2026-01-01T00:00:00Z'),
  periodTo: new Date('2027-01-01T00:00:00Z'),
  status: 'open',
  createdBySubject: 'admin-a',
  createdByUsername: 'r.okafor',
  createdAt: new Date('2026-10-20T09:00:00Z'),
  closedBySubject: null,
  closedByUsername: null,
  closedAt: null,
};

const answered: AuditRequestRow = {
  id: REQUEST,
  auditId: AUDIT,
  title: 'Access reviews',
  body: 'Show the last one.',
  raisedBySubject: 'auditor-b',
  raisedByUsername: 'j.ade',
  raisedAt: new Date('2026-10-21T08:00:00Z'),
  status: 'answered',
  answer: 'Attached.',
  evidence: [],
  answeredBySubject: 'manager-a',
  answeredByUsername: 'm.hale',
  answeredAt: new Date('2026-10-22T08:00:00Z'),
  decidedBySubject: null,
  decidedByUsername: null,
  decidedAt: null,
};

/** A `then` that answers what `compute` gives when the statement is awaited. */
const settles =
  <T>(compute: () => T) =>
  <R>(resolve: (rows: T) => R, reject: (error: unknown) => R) =>
    Promise.resolve().then(compute).then(resolve, reject);

/**
 * The workspace's tables with an audit that an admin closes the moment the
 * write's own check has read it open: every statement after that first read
 * runs against the closed audit, as Postgres would run it. A statement that
 * asks for the audit open finds nothing; one that does not, writes. Reads are
 * drizzle's own builder, so a subquery renders as it would against Postgres.
 */
function closingDb() {
  const dialect = new PgDialect();
  const builder = new QueryBuilder();
  const written: string[] = [];
  let reads = 0;
  const asksOpen = (cond: SQL) => {
    const { sql, params } = dialect.sqlToQuery(cond);
    return sql.includes('"audits"."status" = ') && params.includes('open');
  };
  const rows = (table: unknown, fields: object, query: SQL): unknown[] => {
    if (table === audits) {
      reads++;
      if (reads === 1) return [audit];
      return asksOpen(query) ? [] : [{ ...audit, status: 'closed' }];
    }
    if (table === auditRequests) return [answered];
    // Whether the asker is a current member, asked by id: they are. No
    // member or comment is listed.
    return Object.keys(fields).join() === 'id' ? [{ id: 'member-1' }] : [];
  };

  const db = {
    select: (fields: Record<string, never> = {}) => ({
      from: (table: never) => {
        const query = builder.select(fields).from(table);
        return Object.assign(query, {
          then: settles(() => rows(table, fields, query.getSQL())),
        });
      },
    }),
    update: (table: unknown) => ({
      set: () => ({
        where: (cond: SQL) => {
          const write = () => {
            if (asksOpen(cond)) return [];
            written.push(table === audits ? 'audits' : 'a row');
            return [{ id: 'written' }];
          };
          return {
            returning: () => ({ then: settles(write) }),
            then: settles(write),
          };
        },
      }),
    }),
    insert: () => ({
      values: (value: object) => {
        const write = () => {
          written.push('a row');
          return [{ ...answered, ...value }];
        };
        return {
          onConflictDoNothing: () => ({
            returning: () => ({ then: settles(write) }),
          }),
          returning: () => ({ then: settles(write) }),
          then: settles(write),
        };
      },
    }),
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  return { db: db as unknown as Database, written };
}

/**
 * The workspace's tables with the audit open throughout, recording each write
 * and whether the transaction it was made in had taken the audit for share
 * first: a close takes the audit's row for update, so a write made holding it
 * commits before any close that lands while it is under way, and one made
 * without it can commit after.
 */
function holdingDb() {
  const written: { held: boolean }[] = [];
  /** How many times each table was read. */
  const reads = new Map<unknown, number>();
  const handle = (inTransaction: boolean) => {
    let held = false;
    const rowsOf = (table: unknown, fields: object): unknown[] => {
      if (table === audits) return [audit];
      if (table === auditRequests) return [answered];
      return Object.keys(fields).join() === 'id' ? [{ id: 'member-1' }] : [];
    };
    const write = (rows: unknown[]) => () => {
      written.push({ held });
      return rows;
    };
    const statement = (run: () => unknown[]) => ({
      onConflictDoNothing: () => ({
        returning: () => ({ then: settles(run) }),
      }),
      returning: () => ({ then: settles(run) }),
      then: settles(run),
    });
    const db = {
      select: (fields: object = {}) => ({
        from: (table: unknown) => {
          reads.set(table, (reads.get(table) ?? 0) + 1);
          const query = {
            where: () => query,
            orderBy: () => query,
            limit: () => query,
            for: (strength: string) => {
              if (inTransaction && table === audits && strength === 'share')
                held = true;
              return query;
            },
            then: settles(() => rowsOf(table, fields)),
          };
          return query;
        },
      }),
      update: () => ({
        set: (values: object) => ({
          where: () => statement(write([{ ...answered, ...values }])),
        }),
      }),
      insert: () => ({
        values: (value: object) =>
          statement(write([{ ...answered, ...value }])),
      }),
      transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(handle(true)),
    };
    return db;
  };
  return { db: handle(false) as unknown as Database, written, reads };
}

describe('WorkspaceService writes', () => {
  const manager = {
    subject: 'manager-b',
    username: 'k.lowe',
    roles: [GuardianRole.Manager, GuardianRole.User],
  };
  const outsider = {
    subject: 'auditor-c',
    username: 'e.marsh',
    roles: [EXTERNAL_AUDITOR],
  };
  const accounts = {
    one: (id: string) =>
      Promise.resolve({
        id,
        username: 'p.ng',
        enabled: true,
        externalAuditor: true,
        role: null,
      }),
  } as unknown as AccountsService;

  const writes: [string, (s: WorkspaceService) => Promise<unknown>][] = [
    ['closing it again', (s) => s.close(AUDIT, manager)],
    ['admitting a member', (s) => s.addMember(AUDIT, 'auditor-d', manager)],
    ['removing a member', (s) => s.removeMember(AUDIT, 'auditor-c', manager)],
    [
      'raising a request',
      (s) => s.raise(AUDIT, { title: 'Logs', body: 'Show them.' }, outsider),
    ],
    [
      'commenting',
      (s) => s.comment(AUDIT, REQUEST, 'And the one before.', manager),
    ],
    [
      'answering',
      (s) =>
        s.answer(AUDIT, REQUEST, { answer: 'Here.', evidence: [] }, manager),
    ],
    ['deciding', (s) => s.decide(AUDIT, REQUEST, 'accepted', outsider)],
  ];

  it.each(writes)(
    'refuses %s once a close lands after the audit was read open, and writes nothing',
    async (_what, write) => {
      const { db, written } = closingDb();
      const service = new WorkspaceService(
        db,
        accounts,
        {} as EvidenceService,
        {} as PackService,
      );

      await expect(write(service)).rejects.toThrow(
        new ConflictException('This audit is closed.'),
      );
      expect(written).toEqual([]);
    },
  );

  // Closing is the write that takes the audit's row, not one that holds it.
  it.each(writes.filter(([what]) => what !== 'closing it again'))(
    'holds the audit open until %s commits, so a close landing while it is under way waits for it',
    async (_what, write) => {
      const { db, written } = holdingDb();
      const service = new WorkspaceService(
        db,
        accounts,
        {} as EvidenceService,
        {} as PackService,
      );

      await write(service);
      expect(written).not.toEqual([]);
      expect(written).toEqual(written.map(() => ({ held: true })));
    },
  );

  // Answered from the row the write read, or the one it wrote, with its
  // comments: never read again.
  it.each(writes.filter(([what]) => /comment|answer|decid/.test(what)))(
    'reads the request once for %s',
    async (_what, write) => {
      const { db, reads } = holdingDb();
      const service = new WorkspaceService(
        db,
        accounts,
        {} as EvidenceService,
        {} as PackService,
      );

      await expect(write(service)).resolves.toMatchObject({ id: REQUEST });
      expect(reads.get(auditRequests)).toBe(1);
    },
  );

  it('admits a guardian-manager (without guardian-auditor) to read an audit workspace', async () => {
    const { db } = holdingDb();
    const service = new WorkspaceService(
      db,
      accounts,
      {} as EvidenceService,
      {} as PackService,
    );

    await expect(service.detail(AUDIT, manager)).resolves.toMatchObject({
      id: AUDIT,
    });
  });

  describe('concurrent removeMember() serialization', () => {
    const outsiderWrites: [
      string,
      (s: WorkspaceService) => Promise<unknown>,
    ][] = [
      [
        'raising a request',
        (s) => s.raise(AUDIT, { title: 'Logs', body: 'Show them.' }, outsider),
      ],
      [
        'commenting',
        (s) => s.comment(AUDIT, REQUEST, 'Follow-up question.', outsider),
      ],
      ['deciding', (s) => s.decide(AUDIT, REQUEST, 'accepted', outsider)],
    ];

    /**
     * Simulates an external auditor who is still a member when `writable()`
     * runs outside the transaction, then is removed by `removeMember()` before
     * `whileOpen()` runs its transaction.
     */
    function removingMemberDb() {
      const written: string[] = [];
      const memberLocks: {
        strength: string;
        sql: string;
        params: unknown[];
      }[] = [];
      const dialect = new PgDialect();
      const builder = new QueryBuilder();

      const makeHandle = (inTransaction: boolean) => {
        const handle = {
          select: (fields: Record<string, never> = {}) => ({
            from: (table: never) => {
              const query = builder.select(fields).from(table);
              const wrapped = Object.assign(query, {
                for: (strength: string) => {
                  if (inTransaction && table === auditMembers) {
                    const compiled = dialect.sqlToQuery(query.getSQL());
                    memberLocks.push({ strength, ...compiled });
                  }
                  return wrapped;
                },
                then: settles(() => {
                  if (table === audits) return [audit];
                  if (table === auditRequests) return [answered];
                  // Inside the transaction, the member row has been soft-removed.
                  if (table === auditMembers && inTransaction) return [];
                  return Object.keys(fields).join() === 'id'
                    ? [{ id: 'member-1' }]
                    : [];
                }),
              });
              return wrapped;
            },
          }),
          update: () => ({
            set: (values: object) => ({
              where: () => ({
                returning: () => ({
                  then: settles(() => {
                    written.push('update');
                    return [{ ...answered, ...values }];
                  }),
                }),
              }),
            }),
          }),
          insert: () => ({
            values: (value: object) => ({
              returning: () => ({
                then: settles(() => {
                  written.push('insert');
                  return [{ ...answered, ...value }];
                }),
              }),
              then: settles(() => {
                written.push('insert');
                return [{ ...answered, ...value }];
              }),
            }),
          }),
          transaction: <T>(fn: (tx: unknown) => Promise<T>) =>
            fn(makeHandle(true)),
        };
        return handle;
      };
      return {
        db: makeHandle(false) as unknown as Database,
        written,
        memberLocks,
      };
    }

    it.each(outsiderWrites)(
      'locks active audit_members FOR SHARE inside whileOpen and refuses %s if concurrently removed',
      async (_what, write) => {
        const { db, written, memberLocks } = removingMemberDb();
        const service = new WorkspaceService(
          db,
          accounts,
          {} as EvidenceService,
          {} as PackService,
        );

        await expect(write(service)).rejects.toThrow(NotFoundException);
        expect(written).toEqual([]);
        expect(memberLocks).toHaveLength(1);
        expect(memberLocks[0].strength).toBe('share');
        expect(memberLocks[0].sql).toContain(
          '"audit_members"."removed_at" is null',
        );
        expect(memberLocks[0].params).toEqual([AUDIT, outsider.subject]);
      },
    );
  });
});
