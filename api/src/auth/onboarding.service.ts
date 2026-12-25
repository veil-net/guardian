import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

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
    // Both PK lookups in one round trip: someone with an agent has connected
    // one even if they have not answered the onboarding row yet.
    const [row] = await this.db
      .select({
        outcome: sql<OnboardingOutcome | null>`(select ${accountOnboarding.outcome} from ${accountOnboarding} where ${accountOnboarding.subject} = ${who.subject} limit 1)`,
        hasAgent: sql<boolean>`exists (select 1 from ${agentAccounts} where ${agentAccounts.ownerSubject} = ${who.subject})`,
      })
      .from(sql`(select 1) as _`);
    if (row?.outcome) return row.outcome;
    return row?.hasAgent ? 'connected' : 'due';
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
