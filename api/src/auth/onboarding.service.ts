import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import { DRIZZLE, type Database } from '../database/database.module';
import {
  accountOnboarding,
  agentAccounts,
  type OnboardingOutcome,
} from '../database/schema';
import { isServiceAccount } from './principal-kind';
import { mayHaveAgentRole, type GuardianPrincipal } from './roles';

/** Where a person stands with "Connect your AI": still to be asked, answered, or never asked. */
export type OnboardingState = 'due' | OnboardingOutcome | 'none';

/**
 * Whether this caller has an AI agent of their own to connect (`mayHaveAgentRole`);
 * a service account is itself an account, not a person.
 */
const mayHaveAgent = (who: GuardianPrincipal): boolean =>
  !isServiceAccount(who) && mayHaveAgentRole(who.roles);

/**
 * The console's first-sign-in step, kept per account: once a person connects an
 * AI or skips it, the step never comes back, on this browser or any other.
 */
@Injectable()
export class OnboardingService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async stateOf(who: GuardianPrincipal): Promise<OnboardingState> {
    if (!mayHaveAgent(who)) return 'none';
    const [row] = await this.db
      .select({ outcome: accountOnboarding.outcome })
      .from(accountOnboarding)
      .where(eq(accountOnboarding.subject, who.subject))
      .limit(1);
    if (row) return row.outcome;
    // Someone with an agent has connected one: made before the step was
    // answered, here or on Agent.
    const [agent] = await this.db
      .select({ owner: agentAccounts.ownerSubject })
      .from(agentAccounts)
      .where(eq(agentAccounts.ownerSubject, who.subject))
      .limit(1);
    return agent ? 'connected' : 'due';
  }

  async record(
    who: GuardianPrincipal,
    outcome: OnboardingOutcome,
  ): Promise<{ onboarding: OnboardingOutcome }> {
    if (!mayHaveAgent(who)) {
      throw new ForbiddenException(
        'Only an admin, a manager, or a user who is no auditor connects an AI agent of their own.',
      );
    }
    await this.db
      .insert(accountOnboarding)
      .values({ subject: who.subject, outcome })
      .onConflictDoUpdate({
        target: accountOnboarding.subject,
        set: { outcome, at: sql`now()` },
      });
    return { onboarding: outcome };
  }
}
