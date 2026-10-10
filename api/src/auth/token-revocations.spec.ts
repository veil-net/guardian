import type { Database } from '../database/database.module';
import { TokenRevocations } from './token-revocations';

/** The one query the boot seed makes, answering `rows`. */
const dbAnswering = (rows: { subject: string; at: Date | null }[]) =>
  ({
    select: () => ({
      from: () => ({ where: () => ({ groupBy: () => Promise.resolve(rows) }) }),
    }),
  }) as unknown as Database;

describe('TokenRevocations', () => {
  it('refuses a token issued before the change, and accepts one issued after', () => {
    const revocations = new TokenRevocations(dbAnswering([]));
    const at = new Date('2026-10-09T10:00:00.500Z');
    const second = Math.floor(at.getTime() / 1000);

    revocations.revoke('person', at);

    expect(revocations.refuses('person', second - 1)).toBe(true);
    // The same second is accepted, so a refresh that lands in it cannot loop.
    expect(revocations.refuses('person', second)).toBe(false);
    expect(revocations.refuses('person', second + 60)).toBe(false);
    expect(revocations.refuses('someone-else', second - 1)).toBe(false);
  });

  it('refuses a token that cannot say when it was issued, once its holder changed', () => {
    const revocations = new TokenRevocations(dbAnswering([]));
    expect(revocations.refuses('person', undefined)).toBe(false);
    revocations.revoke('person');
    expect(revocations.refuses('person', undefined)).toBe(true);
  });

  it('never moves the line back', () => {
    const revocations = new TokenRevocations(dbAnswering([]));
    revocations.revoke('person', new Date('2026-10-09T10:00:00Z'));
    revocations.revoke('person', new Date('2026-10-09T09:00:00Z'));

    expect(
      revocations.refuses('person', Date.parse('2026-10-09T09:30:00Z') / 1000),
    ).toBe(true);
  });

  it('remembers recent changes across a restart', async () => {
    const at = new Date();
    const revocations = new TokenRevocations(
      dbAnswering([{ subject: 'person', at }]),
    );

    await revocations.onModuleInit();

    expect(
      revocations.refuses('person', Math.floor(at.getTime() / 1000) - 1),
    ).toBe(true);
  });
});
