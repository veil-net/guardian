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
  eq,
  inArray,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';

import {
  hasPermission,
  resolvePrincipalPermissions,
  type Permission,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import {
  newestFirst,
  rangeWhere,
  toPage,
  toRange,
  type Page,
} from '../common/paging';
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
import { everyHour, type Hourly } from '../common/hourly';
import { serviceAccountOf } from '../auth/principal-kind';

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

/** A page of runs, as every log is paged (`common/paging.ts`). */
export type RunPage = Page<RunView>;

export interface TaskState {
  task: AgentTask;
  /** Turned on by the agent's owner (`AgentAccountService`). */
  enabled: boolean;
  cadenceMinutes: number;
  lastCheckIn: RunView | null;
  /**
   * `never` checked in; `on-time`; or `overdue`, past twice the cadence since
   * the last. A task that is off is never overdue: nothing is due of it.
   */
  state: 'never' | 'on-time' | 'overdue';
  /** When it turns overdue, or turned; null before the first check-in, and while the task is off. */
  dueBy: string | null;
  /** The realm furthest behind, which the overdue state is judged by; null while the task is off or never ran. */
  behind: string | null;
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
  private hourly?: Hourly;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realmAccess: RealmAccessService,
    private readonly agents: AgentAccountService,
  ) {}

  onApplicationBootstrap(): void {
    this.hourly = everyHour(() => this.prune());
  }

  onApplicationShutdown(): void {
    this.hourly?.stop();
  }

  async checkIn(who: GuardianPrincipal, dto: CheckInDto): Promise<RunView> {
    const agent = await this.agents.findByServiceAccount(
      serviceAccountOf(
        who,
        "A run is checked in by the agent's service account.",
      ),
    );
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
    // A scoped account's readable realms are realms that exist; only an
    // account of every realm needs asking which do.
    const readable = await this.realmAccess.readableRealmIds(who);
    const known =
      readable ??
      (
        await this.db
          .select({ id: realms.id })
          .from(realms)
          .where(inArray(realms.id, ids))
      ).map((r) => r.id);
    const refused = ids.find((id) => !known.includes(id));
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

  /** A task's runs of one agent, those the caller may see, newest first, a page at a time. */
  async runs(who: GuardianPrincipal, q: RunsQueryDto): Promise<RunPage> {
    this.mayRead(who, q.task);
    const range = toRange(q);
    const agent = await this.whose(who, q.owner);
    const readable = await this.realmAccess.readableRealmIds(who);
    const scope = scopeOf(readable);
    if (!agent || !scope) return { items: [], next: null };
    const cadence = agent.tasks[q.task].cadenceMinutes;
    const rows = await this.db
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.ownerSubject, agent.ownerSubject),
          eq(agentRuns.task, q.task),
          ...scope,
          ...rangeWhere(agentRuns.at, agentRuns.id, range),
        ),
      )
      .orderBy(...newestFirst(agentRuns.at, agentRuns.id))
      .limit(range.limit + 1);
    // The extra row a page reads says whether the last it keeps follows a gap.
    const page = toPage(rows, range.limit, (r) => toView(r, readable));
    return {
      ...page,
      items: page.items.map((run, i) => {
        const before = rows[i + 1];
        return {
          ...run,
          gapBefore: before
            ? rows[i].at.getTime() - before.at.getTime() >
              2 * cadence * MINUTE_MS
            : false,
        };
      }),
    };
  }

  /**
   * Where the next run of an agent's task starts: the run that last covered
   * `realm`, or, for a run of every realm it covers, the last run of the realm
   * furthest behind, so no realm's span is skipped. Null while one of them was
   * never named in a check-in: the run starts from its own default. The
   * realms are the agent's own that the caller sees.
   */
  async last(
    who: GuardianPrincipal,
    task: AgentTask,
    owner?: string,
    realm?: string,
  ): Promise<RunView | null> {
    this.mayRead(who, task);
    const agent = await this.whose(who, owner);
    const readable = await this.realmAccess.readableRealmIds(who);
    if (realm && readable !== null && !readable.includes(realm)) {
      throw new ForbiddenException(`Realm ${realm} is not one you may see.`);
    }
    if (!agent) return null;
    const realmsOf = covered(agent, readable, await this.activeRealms()).filter(
      (r) => !realm || r.id === realm,
    );
    if (realmsOf.length === 0) return null;
    const latest = await this.latestPerRealm(
      agent.ownerSubject,
      task,
      realmsOf,
    );
    if (latest.size < realmsOf.length) return null;
    const [furthest] = [...latest.values()].sort((a, b) => a.to - b.to);
    const [row] = await this.db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.id, furthest.id))
      .limit(1);
    return row ? toView(row, readable) : null;
  }

  /** Each task of an agent the caller may read: its cadence, last check-in and whether it is overdue. */
  async state(who: GuardianPrincipal, owner?: string): Promise<TaskState[]> {
    const agent = await this.whose(who, owner);
    return this.stateOf(
      agent,
      await this.realmAccess.readableRealmIds(who),
      readableTasks(who),
      () => this.activeRealms(),
    );
  }

  /** Every person's agent, with its tasks' state: an admin's or an auditor's view. */
  async everyone(who: GuardianPrincipal): Promise<AgentSummary[]> {
    // The route holds this too; kept because the answer names every person.
    if (!may(who, 'service-accounts:read')) {
      throw new ForbiddenException(
        "Seeing every person's agent needs service-accounts:read.",
      );
    }
    const readable = await this.realmAccess.readableRealmIds(who);
    const tasks = readableTasks(who);
    let active: Promise<ActiveRealm[]> | undefined;
    const realmsOnce = () => (active ??= this.activeRealms());
    const out: AgentSummary[] = [];
    for (const agent of await this.agents.all()) {
      out.push({
        owner: agent.ownerSubject,
        ownerName: agent.ownerName,
        account: agent.account,
        blockNodes: agent.blockNodes,
        tasks: await this.stateOf(agent, readable, tasks, realmsOnce),
      });
    }
    return out;
  }

  /**
   * A task is overdue once twice its cadence has passed since the last
   * check-in of the realm furthest behind: a realm left out of every run
   * shows, however often the others are hunted. A realm never named counts
   * from when it was made, so a new one has twice the cadence to be covered.
   */
  private async stateOf(
    agent: Agent | null,
    readable: string[] | null,
    tasks: readonly AgentTask[],
    activeRealms: () => Promise<ActiveRealm[]>,
  ): Promise<TaskState[]> {
    const scope = scopeOf(readable);
    const out: TaskState[] = [];
    for (const task of tasks) {
      const { cadenceMinutes, enabled } = agent?.tasks[task] ?? {
        cadenceMinutes: DEFAULT_CADENCE[task],
        enabled: false,
      };
      const lastCheckIn =
        agent && scope
          ? await this.latest(agent.ownerSubject, task, scope, readable)
          : null;
      let due: number | null = null;
      let behind: string | null = null;
      if (agent && lastCheckIn && enabled) {
        const realmsOf = covered(agent, readable, await activeRealms());
        const latest = realmsOf.length
          ? await this.latestPerRealm(agent.ownerSubject, task, realmsOf)
          : new Map<string, PerRealm>();
        let since = Date.parse(lastCheckIn.at);
        for (const r of realmsOf) {
          const at = latest.get(r.id)?.at ?? r.createdAt.getTime();
          if (behind === null || at < since) {
            since = at;
            behind = r.id;
          }
        }
        due = since + 2 * cadenceMinutes * MINUTE_MS;
      }
      out.push({
        task,
        enabled,
        cadenceMinutes,
        lastCheckIn,
        state: !lastCheckIn
          ? 'never'
          : due !== null && Date.now() > due
            ? 'overdue'
            : 'on-time',
        dueBy: due === null ? null : new Date(due).toISOString(),
        behind,
      });
    }
    return out;
  }

  /** Every active realm and when it was made. */
  private async activeRealms(): Promise<ActiveRealm[]> {
    return this.db
      .select({ id: realms.id, createdAt: realms.createdAt })
      .from(realms)
      .where(eq(realms.status, 'active'));
  }

  /**
   * Each of these realms' newest check-in of an agent's task, by when it was
   * made (`at`) and by where its span ended (`to`, and that run's id).
   */
  private async latestPerRealm(
    ownerSubject: string,
    task: AgentTask,
    of: readonly ActiveRealm[],
  ): Promise<Map<string, PerRealm>> {
    const { rows } = await this.db.execute<{
      realm: string;
      last_at: number | string;
      last_to: number | string;
      last_id: string;
    }>(sql`
      SELECT r.realm_id::text AS realm,
        (extract(epoch FROM max(run.at)) * 1000)::float8 AS last_at,
        (extract(epoch FROM max(run.range_to)) * 1000)::float8 AS last_to,
        (array_agg(run.id::text ORDER BY run.range_to DESC, run.at DESC, run.id DESC))[1] AS last_id
      FROM ${agentRuns} run
      CROSS JOIN LATERAL unnest(run.realm_ids) AS r(realm_id)
      WHERE run.owner_subject = ${ownerSubject}
        AND run.task = ${task}
        AND r.realm_id = ANY(${sql.param(of.map((r) => r.id))}::uuid[])
      GROUP BY r.realm_id`);
    return new Map(
      rows.map((r) => [
        r.realm,
        { at: Number(r.last_at), to: Number(r.last_to), id: r.last_id },
      ]),
    );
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
    readable: string[] | null,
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
      .orderBy(...newestFirst(agentRuns.at, agentRuns.id))
      .limit(1);
    return row ? toView(row, readable) : null;
  }
}

function may(who: GuardianPrincipal, permission: Permission): boolean {
  return hasPermission(resolvePrincipalPermissions(who), permission);
}

interface ActiveRealm {
  id: string;
  createdAt: Date;
}

/** A realm's newest check-in: when (ms), where its span ended (ms), and the run that ended latest. */
interface PerRealm {
  at: number;
  to: number;
  id: string;
}

/** The active realms an agent covers that the caller sees: its own, every one for an agent of every realm. */
function covered(
  agent: Agent,
  readable: string[] | null,
  active: readonly ActiveRealm[],
): ActiveRealm[] {
  const own =
    agent.account?.realmScope === 'specific' ? agent.account.realmIds : null;
  return active.filter(
    (r) =>
      (own === null || own.includes(r.id)) &&
      (readable === null || readable.includes(r.id)),
  );
}

/** The tasks whose runs the caller may read. */
function readableTasks(who: GuardianPrincipal): AgentTask[] {
  return TASKS.filter((t) => may(who, TASK_PRIVILEGES[t].read));
}

/** The runs a caller with these realms may see: all, those over one of its realms, or none (null). */
function scopeOf(readable: string[] | null): SQL[] | null {
  if (readable === null) return [];
  if (readable.length === 0) return null;
  return [arrayOverlaps(agentRuns.realmIds, readable)];
}

/**
 * A run as the caller sees it: its realms, those of them the caller may see
 * (`readable`, null for every realm). Its summary is the agent's words, whole.
 */
function toView(row: AgentRunRow, readable: string[] | null = null): RunView {
  return {
    id: row.id,
    task: row.task,
    at: row.at.toISOString(),
    from: row.rangeFrom.toISOString(),
    to: row.rangeTo.toISOString(),
    realms:
      readable === null
        ? row.realmIds
        : row.realmIds.filter((id) => readable.includes(id)),
    recordsExamined: row.recordsExamined,
    findingsWritten: row.findingsWritten,
    summary: row.summary,
    accountName: row.accountName,
  };
}
