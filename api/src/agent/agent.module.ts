import { Module } from '@nestjs/common';

import { ServiceAccountsModule } from '../service-accounts/service-accounts.module';
import { AgentAccountService } from './agent-account.service';
import { AgentController } from './agent.controller';
import { AgentRunsService } from './agent-runs.service';

/**
 * Each person's AI agent, linked over MCP: its account, its runs and their
 * schedule. Its own three tables (`agent_accounts`, `agent_runs`,
 * `agent_tasks`).
 */
@Module({
  imports: [ServiceAccountsModule],
  controllers: [AgentController],
  providers: [AgentRunsService, AgentAccountService],
  exports: [AgentRunsService, AgentAccountService],
})
export class AgentModule {}
