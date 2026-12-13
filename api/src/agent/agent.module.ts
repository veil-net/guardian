import { Module } from '@nestjs/common';

import { AgentController } from './agent.controller';
import { AgentRunsService } from './agent-runs.service';

/**
 * The one AI agent a guardian links over MCP: its runs and their schedule.
 * Its own two tables (`agent_runs`, `agent_tasks`).
 */
@Module({
  controllers: [AgentController],
  providers: [AgentRunsService],
  exports: [AgentRunsService],
})
export class AgentModule {}
