import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import type { GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import type { AgentTask } from '../database/schema';
import type { RotatedServiceAccountView } from '../service-accounts/service-accounts.dto';
import {
  TASKS,
  CadenceDto,
  CheckInDto,
  BlockNodesDto,
  LastRunQueryDto,
  RunsQueryDto,
  TurnOnDto,
} from './agent.dto';
import {
  AgentAccountService,
  type AgentAccountChange,
  type AgentAccountView,
} from './agent-account.service';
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
 * The schedule each task is held to, and the one account the agent links
 * with (made, widened and narrowed as tasks are turned on and off), are an
 * admin's to set, in Setup; an auditor may read the account.
 */
@Controller('agent')
export class AgentController {
  constructor(
    private readonly runs: AgentRunsService,
    private readonly account: AgentAccountService,
  ) {}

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

  @Get('account')
  @RequirePermission('service-accounts:read')
  getAccount(): Promise<AgentAccountView> {
    return this.account.view();
  }

  @Post('tasks/:task/on')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('service-accounts:write')
  turnOn(
    @Param(
      'task',
      new ParseEnumPipe(Object.fromEntries(TASKS.map((t) => [t, t]))),
    )
    task: AgentTask,
    @Body() body: TurnOnDto,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountChange> {
    return this.account.turnOn(task, body, actor);
  }

  @Post('tasks/:task/off')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('service-accounts:write')
  turnOff(
    @Param(
      'task',
      new ParseEnumPipe(Object.fromEntries(TASKS.map((t) => [t, t]))),
    )
    task: AgentTask,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountView> {
    return this.account.turnOff(task, actor);
  }

  @Put('account/block')
  @RequirePermission('service-accounts:write')
  block(
    @Body() body: BlockNodesDto,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountView> {
    return this.account.setBlock(body.blockNodes, actor);
  }

  @Post('account/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('service-accounts:write')
  rotate(@CurrentActor() actor: Actor): Promise<RotatedServiceAccountView> {
    return this.account.rotate(actor);
  }
}
