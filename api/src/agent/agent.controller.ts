import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentUser, HumanOnly, RequirePermission } from '../auth/decorators';
import type { GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import type { AgentTask } from '../database/schema';
import {
  UpdateServiceAccountDto,
  type RotatedServiceAccountView,
} from '../service-accounts/service-accounts.dto';
import {
  TASKS,
  CadenceDto,
  CheckInDto,
  BlockNodesDto,
  LastRunQueryDto,
  RedirectsDto,
  RunsQueryDto,
  TasksQueryDto,
  TurnOnDto,
} from './agent.dto';
import {
  AgentAccountService,
  type AgentAccountChange,
  type AgentAccountView,
} from './agent-account.service';
import {
  AgentRunsService,
  type AgentSummary,
  type NextRun,
  type RunPage,
  type RunView,
  type TaskState,
} from './agent-runs.service';

const TASK_PIPE = () =>
  new ParseEnumPipe(Object.fromEntries(TASKS.map((t) => [t, t])));

/**
 * Each person's AI agent: one per admin, manager, or user alone, linked over
 * MCP, holding no more than its owner does (`AgentAccountService`).
 *
 * The agent checks in at a run's end (`findings:write` for the hunt,
 * `inventory:write` for the quantum-safety plan); its owner reads its runs and
 * whether a task is overdue (`findings:read` or `inventory:read`), and an admin
 * or an auditor may name anyone's (`service-accounts:read`). Its account, its
 * tasks and their schedule are its owner's alone to change: a person's routes,
 * never a service account's.
 */
@Controller()
export class AgentController {
  constructor(
    private readonly runs: AgentRunsService,
    private readonly account: AgentAccountService,
  ) {}

  @Post('agent/check-ins')
  @RequirePermission('findings:write', 'inventory:write')
  checkIn(
    @Body() body: CheckInDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RunView> {
    return this.runs.checkIn(user, body);
  }

  @Get('agent/runs')
  @RequirePermission('findings:read', 'inventory:read')
  list(
    @Query() query: RunsQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RunPage> {
    return this.runs.runs(user, query);
  }

  @Get('agent/runs/last')
  @RequirePermission('findings:read', 'inventory:read')
  last(
    @Query() query: LastRunQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<NextRun | null> {
    return this.runs.last(user, query.task, query.owner, query.realm);
  }

  @Get('agent/tasks')
  @RequirePermission('findings:read', 'inventory:read')
  tasks(
    @Query() query: TasksQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<TaskState[]> {
    return this.runs.state(user, query.owner);
  }

  @Get('agents')
  @RequirePermission('service-accounts:read')
  @HumanOnly()
  everyone(@CurrentUser() user: GuardianPrincipal): Promise<AgentSummary[]> {
    return this.runs.everyone(user);
  }

  @Get('agent/account')
  @RequirePermission('findings:read', 'inventory:read')
  @HumanOnly()
  getAccount(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AgentAccountView> {
    return this.account.view(user);
  }

  @Post('agent/tasks/:task/on')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  turnOn(
    @Param('task', TASK_PIPE()) task: AgentTask,
    @Body() body: TurnOnDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountChange> {
    return this.account.turnOn(user, task, body, actor);
  }

  @Post('agent/tasks/:task/off')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  turnOff(
    @Param('task', TASK_PIPE()) task: AgentTask,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountView> {
    return this.account.turnOff(user, task, actor);
  }

  @Put('agent/tasks/:task')
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  cadence(
    @Param('task', TASK_PIPE()) task: AgentTask,
    @Body() body: CadenceDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ task: AgentTask; cadenceMinutes: number }> {
    return this.account.setCadence(user, task, body.cadenceMinutes, actor);
  }

  @Put('agent/account/block')
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  block(
    @Body() body: BlockNodesDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountView> {
    return this.account.setBlock(user, body.blockNodes, actor);
  }

  @Put('agent/account/redirects')
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  redirects(
    @Body() body: RedirectsDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<string[]> {
    return this.account.setRedirects(user, body.redirectUris, actor);
  }

  /** Its owner changes their agent's account as an admin would, within what they hold. */
  @Patch('agent/account')
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  change(
    @Body() body: UpdateServiceAccountDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountView> {
    return this.account.change(user, body, actor);
  }

  /** Its owner revokes their agent's account. */
  @Delete('agent/account')
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  revoke(
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AgentAccountView> {
    return this.account.revoke(user, actor);
  }

  @Post('agent/account/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  rotate(
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<RotatedServiceAccountView> {
    return this.account.rotate(user, actor);
  }
}
