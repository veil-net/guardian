import type { ConfigService } from '@nestjs/config';

import { Turns } from '../common/turns';
import type { RealmService } from '../realm/realm.service';
import { GuardianScheduler } from './guardian.scheduler';
import type { GuardianService, RenewalOutcome } from './guardian.service';

/**
 * How the next pass is paced by what this one came to. The sub-realms are
 * renewed first, whatever happens above; the delegation from above is asked for
 * when it is due, sooner after a failure that could clear, and — for the first
 * hour after it lapses — every few minutes after a refusal too, since the
 * issuer refuses while its billing period has not rolled.
 */
describe('GuardianScheduler', () => {
  const HOUR = 3_600_000;
  const TICK = 6 * HOUR;

  const setup = (options: {
    heldFor: number;
    outcome?: RenewalOutcome;
    upstream?: () => Promise<RenewalOutcome>;
    adopted?: boolean;
    checking?: boolean;
    /** The turns `exclusively` takes, as GuardianService keeps them. */
    turns?: Turns;
  }) => {
    const renewDelegations = jest.fn(() => Promise.resolve(2));
    const renewDelegation = jest.fn(
      options.upstream ?? (() => Promise.resolve(options.outcome!)),
    );
    const scheduler = new GuardianScheduler(
      {
        renewDelegation,
        checking: options.checking ?? false,
        exclusively: <T>(work: () => Promise<T>) =>
          (options.turns ?? new Turns()).run(work),
      } as unknown as GuardianService,
      {
        adopted: jest.fn(() => Promise.resolve(options.adopted ?? true)),
        renewDelegations,
        root: jest.fn(() =>
          Promise.resolve({ notAfter: new Date(Date.now() + options.heldFor) }),
        ),
      } as unknown as RealmService,
      { getOrThrow: () => 0 } as unknown as ConfigService,
    );
    return { scheduler, renewDelegations, renewDelegation };
  };

  it('waits for the delegation to fall due, and renews the sub-realms meanwhile', async () => {
    const { scheduler, renewDelegations, renewDelegation } = setup({
      heldFor: 2 * HOUR,
    });

    const next = await scheduler.tick();

    expect(renewDelegations).toHaveBeenCalled();
    expect(renewDelegation).not.toHaveBeenCalled();
    expect(next).toBeLessThanOrEqual(2 * HOUR);
    expect(next).toBeGreaterThan(2 * HOUR - 1000);
  });

  it('backs off from a minute after a failure that could clear', async () => {
    const { scheduler } = setup({
      heldFor: -10 * HOUR,
      outcome: { renewed: false, reason: 'timeout', retryable: true },
    });

    expect(await scheduler.tick()).toBe(60_000);
    expect(await scheduler.tick()).toBe(120_000);
  });

  it('waits as long as a 429 says, within the ordinary tick', async () => {
    const { scheduler } = setup({
      heldFor: -10 * HOUR,
      outcome: {
        renewed: false,
        reason: '429',
        retryable: true,
        retryAfterMs: 90_000,
      },
    });

    expect(await scheduler.tick()).toBe(90_000);
  });

  it('asks again every five minutes when refused in the first hour after the lapse', async () => {
    const { scheduler } = setup({
      heldFor: -10 * 60_000,
      outcome: {
        renewed: false,
        reason: '403 Not renewable',
        retryable: false,
      },
    });

    expect(await scheduler.tick()).toBe(5 * 60_000);
  });

  it('leaves a refusal to the ordinary tick once that hour has passed', async () => {
    const { scheduler } = setup({
      heldFor: -2 * HOUR,
      outcome: {
        renewed: false,
        reason: '403 Not renewable',
        retryable: false,
      },
    });

    expect(await scheduler.tick()).toBe(TICK);
  });

  it('asks nothing of an offline deployment', async () => {
    const { scheduler } = setup({
      heldFor: -10 * 60_000,
      outcome: { renewed: false, reason: 'offline' },
    });

    expect(await scheduler.tick()).toBe(TICK);
  });

  it('asks again in a minute while the mounted credential is still being read, and in six hours once none is', async () => {
    const checking = setup({ heldFor: HOUR, adopted: false, checking: true });
    const none = setup({ heldFor: HOUR, adopted: false });

    expect(await checking.scheduler.tick()).toBe(60_000);
    expect(await none.scheduler.tick()).toBe(TICK);
    expect(checking.renewDelegations).not.toHaveBeenCalled();
  });

  it('waits for a reading of the mounted credential under way before it renews anything', async () => {
    const turns = new Turns();
    let read!: () => void;
    void turns.run(() => new Promise<void>((resolve) => (read = resolve)));
    const { scheduler, renewDelegations } = setup({ heldFor: HOUR, turns });

    const tick = scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(renewDelegations).not.toHaveBeenCalled();

    read();
    await tick;
    expect(renewDelegations).toHaveBeenCalledTimes(1);
  });

  it('renews the sub-realms even when the delegation above cannot be asked for', async () => {
    const { scheduler, renewDelegations } = setup({
      heldFor: -HOUR,
      upstream: () => Promise.reject(new Error('no route')),
    });

    expect(await scheduler.tick()).toBe(TICK);
    expect(renewDelegations).toHaveBeenCalled();
  });

  it('stops timers and awaits any in-flight tick in onModuleDestroy()', async () => {
    let finishTick!: () => void;
    let tickFinished = false;
    const { scheduler } = setup({
      heldFor: -HOUR,
      upstream: () =>
        new Promise<RenewalOutcome>((resolve) => {
          finishTick = () => {
            tickFinished = true;
            resolve({ renewed: false, reason: 'offline' });
          };
        }),
    });

    const inFlight = scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));

    let destroyDone = false;
    const destroying = scheduler.onModuleDestroy().then(() => {
      destroyDone = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(destroyDone).toBe(false);

    finishTick();
    await destroying;
    await inFlight;
    expect(tickFinished).toBe(true);
    expect(destroyDone).toBe(true);
  });
});
