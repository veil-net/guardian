import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { GuardianConfig } from '../config/guardian.config';
import { RealmService } from '../realm/realm.service';
import { GuardianService } from './guardian.service';

/** How often the two renewals are considered. */
const TICK_MS = 6 * 60 * 60 * 1000;

/**
 * Keeps the two kinds of delegation fresh, on a timer, unattended.
 *
 * **Two renewals, and only one of them leaves this host.**
 *
 *  - The sub-realm delegations are signed here, with a root key this deployment
 *    holds. Nothing can stop them.
 *  - This guardian's own delegation comes from the realm above, over the
 *    internet, and can fail for any of the reasons an HTTP call can.
 *
 * They run in that order and the second cannot affect the first. An upstream
 * failure is recorded and logged; the operator's own tree goes on being renewed
 * either way, which is the whole property a self-hosted deployment is bought
 * for. Reversing the order — or sharing a try block — would mean an expired
 * account on somebody else's billing system quietly stopping an operator's
 * sub-realms from being re-signed, and the symptom would arrive weeks later as
 * machines dropping off a fleet.
 *
 * A plain interval rather than a cron dependency. There is one schedule here and
 * it does not need an expression; what it does need is to survive a process that
 * was asleep, which `setInterval` plus a lead time measured against a stored
 * date already gives — a tick that fires late renews whatever is due, and a tick
 * that fires on a machine whose clock jumped renews nothing that is not.
 */
@Injectable()
export class GuardianScheduler
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(GuardianScheduler.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly guardian: GuardianService,
    private readonly realms: RealmService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    // Once at start, then on the interval. A deployment that was down for a
    // month should renew when it comes back rather than up to six hours later,
    // and `unref` keeps the timer from holding the process open at shutdown.
    void this.tick();

    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Public so a test can drive it without waiting six hours. */
  async tick(): Promise<void> {
    if (!(await this.realms.adopted())) return;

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

    try {
      const row = await this.guardian.row();
      const lead = this.config.getOrThrow<GuardianConfig['renewalLeadDays']>(
        'guardian.renewalLeadDays',
      );

      const realm = await this.realms.root();
      const due = new Date(Date.now() + lead * 86_400_000);
      if (realm.notAfter > due) return;

      await this.guardian.renewDelegation();
      void row;
    } catch (error) {
      // Already recorded on the row by renewDelegation; this catches the reads
      // around it. Never rethrown: the tick is a timer callback and an unhandled
      // rejection here would take the process down for a call that is allowed to
      // fail.
      this.logger.warn(
        `The delegation renewal could not run: ${(error as Error).message}`,
      );
    }
  }
}
