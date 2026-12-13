import { Module } from '@nestjs/common';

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
 */
@Module({
  imports: [ServiceAccountsModule],
  controllers: [AgentController, AgentOAuthController],
  providers: [AgentRunsService, AgentAccountService, AgentLinksService],
  exports: [AgentRunsService, AgentAccountService],
})
export class AgentModule {}
