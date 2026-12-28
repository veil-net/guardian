import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { GuardianConfig } from '../config/guardian.config';
import { RealmService } from '../realm/realm.service';
import { GuardianService } from './guardian.service';

/** How often the two renewals are considered when nothing is pending. */
const TICK_MS = 6 * 60 * 60 * 1000;

/** The first retry after a failure worth retrying, doubling to `TICK_MS`. */
const RETRY_MS = 60 * 1000;

/** Just after a held delegation lapses, when the issuer has a fresh one. */
const AFTER_LAPSE_MS = 60 * 1000;

/** For this long after it lapses, a refusal is asked again every `REFUSED_RETRY_MS`. */
const JUST_LAPSED_MS = 60 * 60 * 1000;
const REFUSED_RETRY_MS = 5 * 60 * 1000;

/**
 * Keeps the two kinds of delegation fresh, on a timer, unattended.
 *
 * **Two renewals, and only one of them leaves this host.**
 *
 *  - The sub-realm delegations are signed here, with a root key this deployment
 *    holds. Nothing can stop them.
 *  - This guardian's own delegation comes from the realm above, over the
 *    internet, and can fail for any of the reasons an HTTP call can — or, with
 *    no renewal pair, is never asked for at all.
 *
 * They run in that order and the second cannot affect the first. An upstream
 * failure is recorded and logged; the operator's own tree goes on being renewed
 * either way, which is the whole property a self-hosted deployment is bought
 * for. Reversing the order — or sharing a try block — would mean an expired
 * account on somebody else's billing system quietly stopping an operator's
 * sub-realms from being re-signed.
 *
 * **Paced by what happened, not by a fixed interval.** Every six hours when
 * nothing is pending. Sooner after a failure that could clear — a timeout, a
 * 429, a 5xx — backing off from a minute and honouring `Retry-After`. And just
 * after the held delegation lapses when the last answer renewed nothing new:
 * an issuer that renews to the end of a billing period answers with the same
 * date until that period rolls over, and waiting up to six hours past it would
 * cut the tree for no reason. For the same reason a refusal in the first hour
 * after the lapse is asked again every five minutes: traveller answers 403 to
 * every refusal, including the one it gives while that period has not yet
 * rolled, and the roll is asynchronous.
 *
 * A timer rather than a cron dependency: one schedule needs no expression, and
 * a tick that fires late renews whatever is due by then.
 */
@Injectable()
export class GuardianScheduler
  implements OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown
{
  private readonly logger = new Logger(GuardianScheduler.name);
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<void>;
  private stopped = false;
  private failures = 0;

  constructor(
    private readonly guardian: GuardianService,
    private readonly realms: RealmService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    // Once at start, after the mounted credential has been dealt with, then as
    // the tick decides. A deployment that was down for a month should renew
    // when it comes back rather than up to six hours later.
    void this.guardian.ready().then(() => this.run());
  }

  /**
   * Stops the timer and drains any in-flight tick during module destruction,
   * before `DatabaseModule.onApplicationShutdown()` closes the pool.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  onApplicationShutdown(): Promise<void> {
    return this.onModuleDestroy();
  }

  private async run(): Promise<void> {
    if (this.stopped) return;
    const delay = await this.tick();
    if (this.stopped) return;

    // `unref` keeps the timer from holding the process open at shutdown.
    this.timer = setTimeout(() => void this.run(), delay);
    this.timer.unref();
  }

  /**
   * One pass, and how long until the next. Public so a test can drive it
   * without waiting six hours. Never throws: it is a timer callback, and an
   * unhandled rejection here would take the process down for a call that is
   * allowed to fail.
   */
  tick(): Promise<number> {
    const work = this.guardian.exclusively(() => this.pass());
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    const tracked = this.inFlight ? this.inFlight.then(() => settled) : settled;
    this.inFlight = tracked;
    void tracked.finally(() => {
      if (this.inFlight === tracked) this.inFlight = undefined;
    });
    return work;
  }

  /** `tick`'s pass, run in turn with the readings of the mounted credential. */
  private async pass(): Promise<number> {
    if (this.stopped) return TICK_MS;

    try {
      // A credential still being read is adopted at the signer's next answer,
      // and renewed then rather than six hours on.
      if (!(await this.realms.adopted())) {
        return this.guardian.checking ? RETRY_MS : TICK_MS;
      }
    } catch (error) {
      this.logger.warn(`Could not read the realm: ${(error as Error).message}`);
      return TICK_MS;
    }

    if (this.stopped) return TICK_MS;

    // First, and in its own try. This is the half that cannot be stopped from
    // outside, so nothing above it is allowed to prevent it running.
    try {
      const renewed = await this.realms.renewDelegations();
      if (renewed > 0) {
        this.logger.log(`Renewed ${renewed} sub-realm delegation(s)`);
      }
    } catch (error) {
      this.logger.error(
        `Could not renew the sub-realm delegations: ${(error as Error).message}`,
      );
    }

    if (this.stopped) return TICK_MS;

    try {
      const lead = this.config.getOrThrow<GuardianConfig['renewalLeadDays']>(
        'guardian.renewalLeadDays',
      );
      const held = (await this.realms.root()).notAfter.getTime();
      const due = held - lead * 86_400_000;
      const now = Date.now();
      if (due > now) {
        this.failures = 0;
        return Math.min(TICK_MS, due - now);
      }

      if (this.stopped) return TICK_MS;

      const outcome = await this.guardian.renewDelegation();
      if (this.stopped) return TICK_MS;
      if (outcome.reason === 'offline') return TICK_MS;

      if (outcome.renewed) {
        this.failures = 0;
        const fresh = (await this.realms.root()).notAfter.getTime();
        // Renewed, but not past the lead: the issuer had nothing newer yet.
        return fresh - lead * 86_400_000 > Date.now()
          ? TICK_MS
          : untilAfterLapse(fresh);
      }

      if (outcome.retryable) {
        this.failures += 1;
        return Math.min(
          TICK_MS,
          outcome.retryAfterMs ?? RETRY_MS * 2 ** (this.failures - 1),
        );
      }

      const lapsedFor = Date.now() - held;
      return lapsedFor >= 0 && lapsedFor < JUST_LAPSED_MS
        ? REFUSED_RETRY_MS
        : TICK_MS;
    } catch (error) {
      // Already recorded on the row by renewDelegation; this catches the reads
      // around it.
      this.logger.warn(
        `The delegation renewal could not run: ${(error as Error).message}`,
      );
      return TICK_MS;
    }
  }
}

/** Just after `notAfter` if that is sooner than the next ordinary tick. */
function untilAfterLapse(notAfter: number): number {
  return Math.max(
    AFTER_LAPSE_MS,
    Math.min(TICK_MS, notAfter + AFTER_LAPSE_MS - Date.now()),
  );
}
