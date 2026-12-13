import { Global, Module } from '@nestjs/common';

import { ServiceAccountsModule } from '../service-accounts/service-accounts.module';
import { AgentAccountService } from './agent-account.service';
import { AgentController } from './agent.controller';
import { AgentLinksService } from './agent-links.service';
import { AgentOAuthController } from './agent-oauth.controller';
import { AgentRunsService } from './agent-runs.service';

/**
 * Each person's AI agent, linked over MCP: its account, its runs and their
 * schedule, and the AI clients its owner linked over OAuth. Its own tables
 * (`agent_accounts`, `agent_tasks`, `agent_runs`, `agent_links`,
 * `agent_oauth_codes`).
 *
 * `@Global` for `AgentAccountService` alone: `AccountsService` and
 * `RealmMembersService` call it when a person's role or realms change, so
 * their agent follows them down, and neither module should have to know
 * where agents live to do that.
 */
@Global()
@Module({
  imports: [ServiceAccountsModule],
  controllers: [AgentController, AgentOAuthController],
  providers: [AgentRunsService, AgentAccountService, AgentLinksService],
  exports: [AgentAccountService],
})
export class AgentModule {}
