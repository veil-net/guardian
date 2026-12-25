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
    // One round trip, coalesced so Postgres skips agent_accounts when the
    // person already has an onboarding row.
    const [row] = await this.db
      .select({
        state: sql<OnboardingOutcome | 'due'>`coalesce(
          (select ${accountOnboarding.outcome} from ${accountOnboarding} where ${accountOnboarding.subject} = ${who.subject} limit 1),
          case when exists (select 1 from ${agentAccounts} where ${agentAccounts.ownerSubject} = ${who.subject}) then 'connected' else 'due' end
        )`,
      })
      .from(sql`(select 1) as _`);
    return row?.state ?? 'due';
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
