import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import type { GuardianPrincipal } from '../auth/roles';
import type { AgentTask } from '../database/schema';
import {
  TASKS,
  CadenceDto,
  CheckInDto,
  LastRunQueryDto,
  RunsQueryDto,
} from './agent.dto';
import {
  AgentRunsService,
  type RunPage,
  type RunView,
  type TaskState,
} from './agent-runs.service';

/**
 * The one AI agent's runs: each task checks in at a run's end, and the
 * console reads the runs and whether a task is overdue.
 *
 * A check-in needs the task's own privilege (`findings:write` for the hunt,
 * `inventory:write` for the quantum-safety plan); reading needs
 * `findings:read` or `inventory:read` for that task (`AgentRunsService`).
 * The schedule each task is held to is an admin's to set, in Setup.
 */
@Controller('agent')
export class AgentController {
  constructor(private readonly runs: AgentRunsService) {}

  @Post('check-ins')
  @RequirePermission('findings:write', 'inventory:write')
  checkIn(
    @Body() body: CheckInDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RunView> {
    return this.runs.checkIn(user, body);
  }

  @Get('runs')
  @RequirePermission('findings:read', 'inventory:read')
  list(
    @Query() query: RunsQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RunPage> {
    return this.runs.runs(user, query);
  }

  @Get('runs/last')
  @RequirePermission('findings:read', 'inventory:read')
  last(
    @Query() query: LastRunQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RunView | null> {
    return this.runs.last(user, query.task);
  }

  @Get('tasks')
  @RequirePermission('findings:read', 'inventory:read')
  tasks(@CurrentUser() user: GuardianPrincipal): Promise<TaskState[]> {
    return this.runs.state(user);
  }

  @Put('tasks/:task')
  @RequirePermission('service-accounts:write')
  cadence(
    @Param(
      'task',
      new ParseEnumPipe(Object.fromEntries(TASKS.map((t) => [t, t]))),
    )
    task: AgentTask,
    @Body() body: CadenceDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ task: AgentTask; cadenceMinutes: number }> {
    return this.runs.setCadence(user, task, body.cadenceMinutes);
  }
}
