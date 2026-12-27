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

  it('skips queued pass work and outbound renewal when onModuleDestroy() fires during shutdown', async () => {
    const turns = new Turns();
    let releaseTurn!: () => void;
    void turns.run(
      () => new Promise<void>((resolve) => (releaseTurn = resolve)),
    );
    const { scheduler, renewDelegations, renewDelegation } = setup({
      heldFor: -HOUR,
      outcome: { renewed: true },
      turns,
    });

    const queued = scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
    const destroying = scheduler.onModuleDestroy();
    releaseTurn();

    expect(await queued).toBe(TICK);
    await destroying;
    expect(renewDelegations).not.toHaveBeenCalled();
    expect(renewDelegation).not.toHaveBeenCalled();
  });

  it('skips sub-realm and outbound renewal when stopped while adopted() or renewDelegations() is pending', async () => {
    let finishAdopted!: (v: boolean) => void;
    const adopted = jest.fn(
      () => new Promise<boolean>((resolve) => (finishAdopted = resolve)),
    );
    const renewDelegations1 = jest.fn(() => Promise.resolve(0));
    const renewDelegation1 = jest.fn(() =>
      Promise.resolve<RenewalOutcome>({ renewed: true }),
    );
    const scheduler1 = new GuardianScheduler(
      {
        renewDelegation: renewDelegation1,
        checking: false,
        exclusively: <T>(work: () => Promise<T>) => new Turns().run(work),
      } as unknown as GuardianService,
      {
        adopted,
        renewDelegations: renewDelegations1,
        root: jest.fn(() =>
          Promise.resolve({ notAfter: new Date(Date.now() - HOUR) }),
        ),
      } as unknown as RealmService,
      { getOrThrow: () => 0 } as unknown as ConfigService,
    );

    const tick1 = scheduler1.tick();
    await new Promise((resolve) => setImmediate(resolve));
    const destroying1 = scheduler1.onModuleDestroy();
    finishAdopted(true);
    expect(await tick1).toBe(TICK);
    await destroying1;
    expect(renewDelegations1).not.toHaveBeenCalled();
    expect(renewDelegation1).not.toHaveBeenCalled();

    // Stopped while renewDelegations() is pending -> must not start outbound renewDelegation().
    let finishRenewDelegations!: (n: number) => void;
    const renewDelegations2 = jest.fn(
      () =>
        new Promise<number>((resolve) => (finishRenewDelegations = resolve)),
    );
    const renewDelegation2 = jest.fn(() =>
      Promise.resolve<RenewalOutcome>({ renewed: true }),
    );
    const scheduler2 = new GuardianScheduler(
      {
        renewDelegation: renewDelegation2,
        checking: false,
        exclusively: <T>(work: () => Promise<T>) => new Turns().run(work),
      } as unknown as GuardianService,
      {
        adopted: jest.fn(() => Promise.resolve(true)),
        renewDelegations: renewDelegations2,
        root: jest.fn(() =>
          Promise.resolve({ notAfter: new Date(Date.now() - HOUR) }),
        ),
      } as unknown as RealmService,
      { getOrThrow: () => 0 } as unknown as ConfigService,
    );

    const tick2 = scheduler2.tick();
    await new Promise((resolve) => setImmediate(resolve));
    const destroying2 = scheduler2.onModuleDestroy();
    finishRenewDelegations(1);
    expect(await tick2).toBe(TICK);
    await destroying2;
    expect(renewDelegation2).not.toHaveBeenCalled();
  });

  it('skips outbound renewal when stopped while realms.root() is pending', async () => {
    let finishRoot!: (v: { notAfter: Date }) => void;
    const root = jest.fn(
      () =>
        new Promise<{ notAfter: Date }>((resolve) => (finishRoot = resolve)),
    );
    const renewDelegation = jest.fn(() =>
      Promise.resolve<RenewalOutcome>({ renewed: true }),
    );
    const scheduler = new GuardianScheduler(
      {
        renewDelegation,
        checking: false,
        exclusively: <T>(work: () => Promise<T>) => new Turns().run(work),
      } as unknown as GuardianService,
      {
        adopted: jest.fn(() => Promise.resolve(true)),
        renewDelegations: jest.fn(() => Promise.resolve(0)),
        root,
      } as unknown as RealmService,
      { getOrThrow: () => 0 } as unknown as ConfigService,
    );

    const ticking = scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
    const destroying = scheduler.onModuleDestroy();
    finishRoot({ notAfter: new Date(Date.now() - HOUR) });
    expect(await ticking).toBe(TICK);
    await destroying;
    expect(root).toHaveBeenCalledTimes(1);
    expect(renewDelegation).not.toHaveBeenCalled();
  });

  it('skips post-renewal realms.root() reload when stopped during renewDelegation()', async () => {
    let finishRenewal!: (v: RenewalOutcome) => void;
    const renewDelegation = jest.fn(
      () => new Promise<RenewalOutcome>((resolve) => (finishRenewal = resolve)),
    );
    const root = jest.fn(() =>
      Promise.resolve({ notAfter: new Date(Date.now() - HOUR) }),
    );
    const scheduler = new GuardianScheduler(
      {
        renewDelegation,
        checking: false,
        exclusively: <T>(work: () => Promise<T>) => new Turns().run(work),
      } as unknown as GuardianService,
      {
        adopted: jest.fn(() => Promise.resolve(true)),
        renewDelegations: jest.fn(() => Promise.resolve(0)),
        root,
      } as unknown as RealmService,
      { getOrThrow: () => 0 } as unknown as ConfigService,
    );

    const ticking = scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
    const destroying = scheduler.onModuleDestroy();
    finishRenewal({ renewed: true });
    expect(await ticking).toBe(TICK);
    await destroying;
    expect(renewDelegation).toHaveBeenCalledTimes(1);
    expect(root).toHaveBeenCalledTimes(1);
  });
});
