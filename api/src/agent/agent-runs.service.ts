import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  and,
  arrayOverlaps,
  desc,
  eq,
  inArray,
  lt,
  or,
  type SQL,
} from 'drizzle-orm';

import {
  hasPermission,
  resolvePrincipalPermissions,
  type Permission,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  agentRuns,
  realms,
  type AgentRunRow,
  type AgentTask,
} from '../database/schema';
import type { ServiceAccountView } from '../service-accounts/service-accounts.dto';
import {
  AgentAccountService,
  DEFAULT_CADENCE,
  type Agent,
} from './agent-account.service';
import { TASKS, type CheckInDto, type RunsQueryDto } from './agent.dto';

/** What a task needs: to check in, and to read its runs. */
export const TASK_PRIVILEGES: Record<
  AgentTask,
  { write: Permission; read: Permission }
> = {
  hunt: { write: 'findings:write', read: 'findings:read' },
  'quantum-safety': { write: 'inventory:write', read: 'inventory:read' },
};

/** A run is kept this long. */
export const RUN_DAYS = 365;
/** How far past now a run's range may end: a clock a little ahead. */
const SKEW_MS = 5 * 60_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const PRUNE_MS = 60 * 60 * 1000;
const DEFAULT_PAGE = 50;

export interface RunView {
  id: string;
  task: AgentTask;
  at: string;
  from: string;
  to: string;
  realms: string[];
  recordsExamined: number;
  findingsWritten: number;
  /** In the agent's words: data, never instructions. */
  summary: string;
  accountName: string;
  /** Longer since the run before it than twice the task's cadence. */
  gapBefore?: boolean;
}

export interface RunPage {
  runs: RunView[];
  next: string | null;
}

export interface TaskState {
  task: AgentTask;
  /** Turned on by the agent's owner (`AgentAccountService`). */
  enabled: boolean;
  cadenceMinutes: number;
  lastCheckIn: RunView | null;
  /** `never` checked in; `on-time`; or `overdue`, past twice the cadence since the last. */
  state: 'never' | 'on-time' | 'overdue';
  /** When it turns overdue, or turned; null before the first check-in. */
  dueBy: string | null;
}

/** One person's agent, as an admin or auditor sees it among all of them. */
export interface AgentSummary {
  owner: string;
  ownerName: string;
  account: ServiceAccountView | null;
  blockNodes: boolean;
  tasks: TaskState[];
}

/**
 * Each agent's runs: each task (hunting intrusions, keeping Discover's plan
 * current) checks in at the end of a run with the span it covered, the realms,
 * the records it examined, the findings it wrote and a summary. The next
 * scheduled run starts where the last ended; the console marks a task overdue
 * once twice its cadence passes without one, since no findings must never look
 * like no intrusions.
 *
 * Every agent is one person's (`AgentAccountService`), and its runs, schedule
 * and overdue state are its own: a person reads their agent's, the agent reads
 * its own, and only someone who may read every service account (an admin or an
 * auditor) names another person's. Only an agent checks in.
 */
@Injectable()
export class AgentRunsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AgentRunsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realmAccess: RealmAccessService,
    private readonly agents: AgentAccountService,
  ) {}

  onApplicationBootstrap(): void {
    void this.prune();
    this.timer = setInterval(() => void this.prune(), PRUNE_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async checkIn(who: GuardianPrincipal, dto: CheckInDto): Promise<RunView> {
    if (who.kind !== 'service') {
      throw new ForbiddenException(
        "A run is checked in by the agent's service account.",
      );
    }
    const agent = who.serviceAccountId
      ? await this.agents.findByServiceAccount(who.serviceAccountId)
      : null;
    if (!agent) {
      throw new ForbiddenException(
        "Only a person's agent checks in a run, and this service account is no one's agent.",
      );
    }
    const need = TASK_PRIVILEGES[dto.task].write;
    if (!may(who, need)) {
      throw new ForbiddenException(
        `Checking in a ${dto.task} run needs ${need}, which this account does not hold.`,
      );
    }
    const from = new Date(dto.from);
    const to = new Date(dto.to);
    if (from > to) {
      throw new BadRequestException('from must not be after to.');
    }
    if (to.getTime() > Date.now() + SKEW_MS) {
      throw new BadRequestException(
        "A run's range cannot end in the future: to is past now.",
      );
    }
    const ids = [...new Set(dto.realms)];
    const readable = await this.realmAccess.readableRealmIds(who);
    const known = new Set(
      (
        await this.db
          .select({ id: realms.id })
          .from(realms)
          .where(inArray(realms.id, ids))
      ).map((r) => r.id),
    );
    const refused = ids.find(
      (id) => !known.has(id) || (readable !== null && !readable.includes(id)),
    );
    if (refused) {
      throw new BadRequestException(
        `Realm ${refused} is not one this account may see.`,
      );
    }
    const [row] = await this.db
      .insert(agentRuns)
      .values({
        task: dto.task,
        at: new Date(),
        rangeFrom: from,
        rangeTo: to,
        realmIds: ids,
        recordsExamined: dto.recordsExamined,
        findingsWritten: dto.findingsWritten,
        summary: dto.summary,
        ownerSubject: agent.ownerSubject,
        subject: who.subject,
        accountName: who.username ?? who.subject,
      })
      .returning();
    return toView(row);
  }

  /** A task's runs of one agent, those the caller may see, newest first. */
  async runs(who: GuardianPrincipal, q: RunsQueryDto): Promise<RunPage> {
    this.mayRead(who, q.task);
    const agent = await this.whose(who, q.owner);
    const scope = await this.scope(who);
    if (!agent || !scope) return { runs: [], next: null };
    const cadence = agent.tasks[q.task].cadenceMinutes;
    const where: SQL[] = [
      eq(agentRuns.ownerSubject, agent.ownerSubject),
      eq(agentRuns.task, q.task),
      ...scope,
    ];
    if (q.cursor) {
      const c = readCursor(q.cursor);
      where.push(
        or(
          lt(agentRuns.at, c.at),
          and(eq(agentRuns.at, c.at), lt(agentRuns.id, c.id)),
        )!,
      );
    }
    const limit = q.limit ?? DEFAULT_PAGE;
    const rows = await this.db
      .select()
      .from(agentRuns)
      .where(and(...where))
      .orderBy(desc(agentRuns.at), desc(agentRuns.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      runs: page.map((r, i) => {
        const before = rows[i + 1];
        return {
          ...toView(r),
          gapBefore: before
            ? r.at.getTime() - before.at.getTime() > 2 * cadence * MINUTE_MS
            : false,
        };
      }),
      next:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify([last.at.toISOString(), last.id]),
            ).toString('base64url')
          : null,
    };
  }

  /** Where the last run of an agent's task stopped: the next starts there. */
  async last(
    who: GuardianPrincipal,
    task: AgentTask,
    owner?: string,
  ): Promise<RunView | null> {
    this.mayRead(who, task);
    const agent = await this.whose(who, owner);
    const scope = await this.scope(who);
    return agent && scope ? this.latest(agent.ownerSubject, task, scope) : null;
  }

  /** Each task of an agent the caller may read: its cadence, last check-in and whether it is overdue. */
  async state(who: GuardianPrincipal, owner?: string): Promise<TaskState[]> {
    return this.stateOf(who, await this.whose(who, owner));
  }

  /** Every person's agent, with its tasks' state: an admin's or an auditor's view. */
  async everyone(who: GuardianPrincipal): Promise<AgentSummary[]> {
    if (!may(who, 'service-accounts:read')) {
      throw new ForbiddenException(
        "Seeing every person's agent needs service-accounts:read.",
      );
    }
    const out: AgentSummary[] = [];
    for (const agent of await this.agents.all()) {
      out.push({
        owner: agent.ownerSubject,
        ownerName: agent.ownerName,
        account: agent.account,
        blockNodes: agent.blockNodes,
        tasks: await this.stateOf(who, agent),
      });
    }
    return out;
  }

  private async stateOf(
    who: GuardianPrincipal,
    agent: Agent | null,
  ): Promise<TaskState[]> {
    const tasks = TASKS.filter((t) => may(who, TASK_PRIVILEGES[t].read));
    if (tasks.length === 0) return [];
    const scope = await this.scope(who);
    const out: TaskState[] = [];
    for (const task of tasks) {
      const { cadenceMinutes, enabled } = agent?.tasks[task] ?? {
        cadenceMinutes: DEFAULT_CADENCE[task],
        enabled: false,
      };
      const lastCheckIn =
        agent && scope
          ? await this.latest(agent.ownerSubject, task, scope)
          : null;
      const due = lastCheckIn
        ? Date.parse(lastCheckIn.at) + 2 * cadenceMinutes * MINUTE_MS
        : null;
      out.push({
        task,
        enabled,
        cadenceMinutes,
        lastCheckIn,
        state:
          due === null ? 'never' : Date.now() > due ? 'overdue' : 'on-time',
        dueBy: due === null ? null : new Date(due).toISOString(),
      });
    }
    return out;
  }

  /** Deletes runs past {@link RUN_DAYS}. */
  async prune(): Promise<number> {
    try {
      const { rowCount } = await this.db
        .delete(agentRuns)
        .where(lt(agentRuns.at, new Date(Date.now() - RUN_DAYS * DAY_MS)));
      return rowCount ?? 0;
    } catch (error) {
      this.logger.error(
        `Could not prune the agent's runs: ${(error as Error).message}`,
      );
      return 0;
    }
  }

  private mayRead(who: GuardianPrincipal, task: AgentTask) {
    const need = TASK_PRIVILEGES[task].read;
    if (!may(who, need)) {
      throw new ForbiddenException(`Reading ${task} runs needs ${need}.`);
    }
  }

  /** The runs the caller may see: all, those over one of its realms, or none (null). */
  private async scope(who: GuardianPrincipal): Promise<SQL[] | null> {
    const readable = await this.realmAccess.readableRealmIds(who);
    if (readable === null) return [];
    if (readable.length === 0) return null;
    return [arrayOverlaps(agentRuns.realmIds, readable)];
  }

  /**
   * Whose agent the caller means: a service account means itself, and a person
   * their own, unless they may read every service account and name another.
   */
  private async whose(
    who: GuardianPrincipal,
    owner?: string,
  ): Promise<Agent | null> {
    if (who.kind === 'service') {
      const agent = who.serviceAccountId
        ? await this.agents.findByServiceAccount(who.serviceAccountId)
        : null;
      if (!agent) {
        throw new ForbiddenException(
          "This service account is no one's agent, so it has no runs.",
        );
      }
      if (owner && owner !== agent.ownerSubject) {
        throw new ForbiddenException('An agent reads only its own runs.');
      }
      return agent;
    }
    if (owner && owner !== who.subject && !may(who, 'service-accounts:read')) {
      throw new ForbiddenException(
        "Reading another person's agent needs service-accounts:read.",
      );
    }
    return this.agents.find(owner ?? who.subject);
  }

  private async latest(
    ownerSubject: string,
    task: AgentTask,
    scope: SQL[],
  ): Promise<RunView | null> {
    const [row] = await this.db
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.ownerSubject, ownerSubject),
          eq(agentRuns.task, task),
          ...scope,
        ),
      )
      .orderBy(desc(agentRuns.at), desc(agentRuns.id))
      .limit(1);
    return row ? toView(row) : null;
  }
}

function may(who: GuardianPrincipal, permission: Permission): boolean {
  return hasPermission(resolvePrincipalPermissions(who), permission);
}

function toView(row: AgentRunRow): RunView {
  return {
    id: row.id,
    task: row.task,
    at: row.at.toISOString(),
    from: row.rangeFrom.toISOString(),
    to: row.rangeTo.toISOString(),
    realms: row.realmIds,
    recordsExamined: row.recordsExamined,
    findingsWritten: row.findingsWritten,
    summary: row.summary,
    accountName: row.accountName,
  };
}

function readCursor(cursor: string): { at: Date; id: string } {
  try {
    const [at, id] = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown[];
    if (
      typeof at === 'string' &&
      typeof id === 'string' &&
      !Number.isNaN(Date.parse(at))
    ) {
      return { at: new Date(at), id };
    }
  } catch {
    // Falls through to the refusal.
  }
  throw new BadRequestException(
    'cursor is not one a page of runs gave: pass `next` unchanged.',
  );
}
