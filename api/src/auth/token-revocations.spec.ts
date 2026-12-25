import type { Database } from '../database/database.module';
import { TokenRevocations } from './token-revocations';

/** Boot seed queries: account_events first, service_account_events second. */
const dbAnswering = (
  rows: { subject: string; at: Date | null }[],
  saRows: { subject: string; at: Date | null }[] = [],
) =>
  ({
    select: () => ({
      from: () => ({
        where: () => ({ groupBy: () => Promise.resolve(rows) }),
        innerJoin: () => ({
          where: () => ({ groupBy: () => Promise.resolve(saRows) }),
        }),
      }),
    }),
  }) as unknown as Database;

describe('TokenRevocations', () => {
  const change = new Date('2026-10-09T10:00:00.500Z');
  const second = Math.floor(change.getTime() / 1000);

  beforeEach(() => jest.useFakeTimers({ now: change }));
  afterEach(() => jest.useRealTimers());

  it('refuses a token from before the change at once, and one from its second once that has passed', () => {
    const revocations = new TokenRevocations(dbAnswering([]));
    revocations.revoke('person', change);

    // Within the change's own second: what came before is refused; what was
    // issued in it, a refresh included, is not, so a refresh cannot loop.
    jest.setSystemTime(new Date(change.getTime() + 100));
    expect(revocations.refuses('person', second - 1)).toBe(true);
    expect(revocations.refuses('person', second)).toBe(false);

    // Once it has passed, a token from that second -- which may have been
    // issued a moment before the change -- is refused too.
    jest.setSystemTime(new Date((second + 1) * 1000));
    expect(revocations.refuses('person', second - 1)).toBe(true);
    expect(revocations.refuses('person', second)).toBe(true);
    expect(revocations.refuses('person', second + 1)).toBe(false);
    expect(revocations.refuses('someone-else', second - 1)).toBe(false);
  });

  it('refuses a token that cannot say when it was issued, once its holder changed', () => {
    const revocations = new TokenRevocations(dbAnswering([]));
    expect(revocations.refuses('person', undefined)).toBe(false);
    revocations.revoke('person');
    expect(revocations.refuses('person', undefined)).toBe(true);
  });

  it('never moves the line back, and a later change does not reopen an earlier one', () => {
    const revocations = new TokenRevocations(dbAnswering([]));
    revocations.revoke('person', change);
    jest.setSystemTime(new Date((second + 5) * 1000 + 300));
    revocations.revoke('person', new Date('2026-10-09T09:00:00Z'));
    revocations.revoke('person', new Date((second + 5) * 1000 + 300));

    // The first change's second stays refused while the second one's lasts.
    expect(revocations.refuses('person', second)).toBe(true);
    expect(revocations.refuses('person', second + 4)).toBe(true);
    expect(revocations.refuses('person', second + 5)).toBe(false);
  });

  it('remembers recent changes across a restart, their seconds long over', async () => {
    const revocations = new TokenRevocations(
      dbAnswering([{ subject: 'person', at: change }]),
    );
    const prune = jest.spyOn(
      revocations as unknown as { pruneExpired: () => void },
      'pruneExpired',
    );
    jest.setSystemTime(new Date((second + 60) * 1000));

    await revocations.onModuleInit();

    expect(prune).not.toHaveBeenCalled();
    expect(revocations.refuses('person', second)).toBe(true);
    expect(revocations.refuses('person', second + 1)).toBe(false);
  });
});
