import { PgDialect } from 'drizzle-orm/pg-core';

import type { AccountsService } from '../../accounts/accounts.service';
import { GuardianRole } from '../../auth/roles';
import type { Database } from '../../database/database.module';
import { accessReviews, pkiEvents } from '../../database/schema';
import { closing, ReviewsService, refusalToDecide } from './reviews.service';

const starter = { subject: 'admin-a', username: 'r.okafor' };
const other = { subject: 'admin-b', username: 'm.hale' };
const row = (
  accountSubject: string,
  role: string | null,
  username = accountSubject,
) => ({ accountSubject, role, username });

describe('access review separation of duties', () => {
  it('lets nobody decide their own row', () => {
    expect(
      refusalToDecide(row('admin-a', GuardianRole.Admin), starter, 'admin-a'),
    ).toMatch(/your own account/);
    expect(
      refusalToDecide(row('admin-b', GuardianRole.Admin), other, 'admin-a'),
    ).toMatch(/your own account/);
  });

  it("keeps an admin's row from the admin who started the review, always", () => {
    expect(
      refusalToDecide(
        row('admin-b', GuardianRole.Admin, 'm.hale'),
        starter,
        'admin-a',
      ),
    ).toBe(
      'm.hale is an admin. An admin other than the one who started the review must decide it.',
    );
    expect(
      refusalToDecide(row('user-1', GuardianRole.User), starter, 'admin-a'),
    ).toBeNull();
    expect(
      refusalToDecide(row('admin-c', GuardianRole.Admin), other, 'admin-a'),
    ).toBeNull();
  });

  it('closes by an admin other than the starter once every row someone may decide is decided', () => {
    const admins = ['admin-a', 'admin-b', 'admin-c'];
    expect(closing(other, 'admin-a', admins, [])).toEqual({
      refused: null,
      noIndependentReviewer: false,
    });
    expect(closing(starter, 'admin-a', admins, []).refused).toMatch(
      /other than the one who started/,
    );
    // admin-c's row is admin-b's to decide, and still open.
    expect(
      closing(other, 'admin-a', admins, [row('admin-c', GuardianRole.Admin)])
        .refused,
    ).toBe('1 account is still undecided.');
  });

  it("closes with two admins: the other one's row has nobody left to decide it, and the review says so", () => {
    // admin-a started it; admin-b decides every row but its own, which only
    // admin-a could and may not.
    expect(
      closing(
        other,
        'admin-a',
        ['admin-a', 'admin-b'],
        [row('admin-b', GuardianRole.Admin)],
      ),
    ).toEqual({ refused: null, noIndependentReviewer: true });
    // admin-a's own row, though, admin-b may decide: it has to.
    expect(
      closing(
        other,
        'admin-a',
        ['admin-a', 'admin-b'],
        [row('admin-a', GuardianRole.Admin)],
      ).refused,
    ).toBe('1 account is still undecided.');
  });

  it('closes by the one who started it when there is no other admin, and says so', () => {
    expect(
      closing(
        starter,
        'admin-a',
        ['admin-a'],
        [row('admin-a', GuardianRole.Admin)],
      ),
    ).toEqual({ refused: null, noIndependentReviewer: true });
    // Another admin disabled since the start can decide nothing: their row stays.
    expect(
      closing(
        starter,
        'admin-a',
        ['admin-a'],
        [row('admin-b', GuardianRole.Admin)],
      ),
    ).toEqual({ refused: null, noIndependentReviewer: true });
    // A user's row the starter may decide: it has to be.
    expect(
      closing(
        starter,
        'admin-a',
        ['admin-a'],
        [row('user-1', GuardianRole.User)],
      ).refused,
    ).toBe('1 account is still undecided.');
  });
});

/**
 * A decision against tables where the review stays open, recording whether
 * the transaction that wrote it had taken the review for share first: a close
 * takes the review's row for update, so a decision made holding it commits
 * before any close that lands while it is under way, and a closed review's
 * rows do not change.
 */
describe('an access review decision', () => {
  const REVIEW = '5f1c0a2e-0000-4000-8000-00000000e001';
  const item = {
    id: 'item-1',
    reviewId: REVIEW,
    accountSubject: 'user-1',
    username: 'p.ng',
    role: GuardianRole.User,
    decision: null,
  };

  it('holds the review open until it commits, so a close landing meanwhile waits for it', async () => {
    const written: { held: boolean }[] = [];
    const handle = (inTransaction: boolean) => {
      let held = false;
      const query = (table: unknown) => {
        const rows =
          table === accessReviews
            ? [{ id: REVIEW, status: 'open', startedBySubject: 'admin-a' }]
            : [item];
        const q = {
          where: () => q,
          for: (strength: string) => {
            if (
              inTransaction &&
              table === accessReviews &&
              strength === 'share'
            )
              held = true;
            return q;
          },
          then: (resolve: (r: unknown[]) => unknown) => resolve(rows),
        };
        return q;
      };
      return {
        select: () => ({ from: query }),
        update: () => ({
          set: (values: object) => ({
            where: () => ({
              returning: () => {
                written.push({ held });
                return Promise.resolve([{ ...item, ...values }]);
              },
            }),
          }),
        }),
        transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(handle(true)),
      };
    };
    const reviews = new ReviewsService(
      handle(false) as unknown as Database,
      {} as AccountsService,
    );

    await expect(
      reviews.decide(REVIEW, 'user-1', { decision: 'keep' }, other),
    ).resolves.toMatchObject({ accountId: 'user-1', decision: 'keep' });
    expect(written).toEqual([{ held: true }]);
  });

  it('counts only completed certificate issuances when starting a review', async () => {
    const dialect = new PgDialect();
    const wheres: { table: unknown; sql: string; params: unknown[] }[] = [];
    const person = {
      id: 'sub-1',
      username: 'k.lowe',
      role: GuardianRole.Admin,
      enabled: true,
      pending: [],
      federated: false,
      protected: null,
      lastSignInAt: null,
    };
    const created = {
      id: REVIEW,
      title: 'r',
      status: 'open',
      periodFrom: null,
      periodTo: null,
      startedBySubject: starter.subject,
      startedByUsername: starter.username,
      startedAt: new Date(),
      closedBySubject: null,
      closedByUsername: null,
      closedAt: null,
      noIndependentReviewer: false,
      note: null,
    };
    const db = {
      select: () => ({
        from: (table: unknown) => {
          const rows = table === accessReviews ? [created] : [];
          const q = {
            where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => {
              wheres.push({ table, ...dialect.sqlToQuery(cond) });
              return Object.assign(Promise.resolve(rows), {
                groupBy: () => Promise.resolve([]),
                orderBy: () => Promise.resolve([]),
              });
            },
          };
          return q;
        },
      }),
      insert: () => ({
        values: () => ({
          returning: () => Promise.resolve([created]),
        }),
      }),
      transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    };
    const reviews = new ReviewsService(
      db as unknown as Database,
      {
        list: () => Promise.resolve({ mode: 'standalone', accounts: [person] }),
      } as unknown as AccountsService,
    );

    await reviews.start({ title: 'Q4' }, starter);

    const pkiWhere = wheres.find((w) => w.table === pkiEvents);
    expect(pkiWhere).toBeDefined();
    expect(pkiWhere!.sql).toContain('"outcome" =');
    expect(pkiWhere!.params).toContain('done');
  });
});
