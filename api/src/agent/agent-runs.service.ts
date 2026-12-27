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
import { serviceAccountOf } from '../auth/principal-kind';
import {
  RealmAccessService,
  type BoundedServiceAccount,
} from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { everyHour, type Hourly } from '../common/hourly';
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
import { SKEW_MS } from '../findings/findings.rules';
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
  /**
   * When it turns overdue, or turned: twice the cadence after the earliest of
   * when each covered realm was last checked in (a realm never named counting
   * from when it was made); null before the first check-in, and while the task
   * is off.
   */
  dueBy: string | null;
  /**
   * The realm furthest behind (a realm never named in a check-in first, then
   * the one checked in longest ago), as `GET /agent/runs/last`
   * names it; null while the task is off or never ran, or the agent covers no
   * realm the caller sees.
   */
  behind: string | null;
}

/** `GET /agent/runs/last`: where the next run of a task starts. */
export interface NextRun {
  task: AgentTask;
  /**
   * Where it starts: the earliest of where each realm's checked-in spans
   * ended (the latest of each), and, for a realm never named in one, one
   * cadence back.
   */
  from: string;
  /** The realm furthest behind; the realm asked for, for a run of one. */
  behind: string;
  /** That realm's last check-in, the newest run naming it; null while it was never named in one. */
  run: RunView | null;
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
          .where(and(inArray(realms.id, ids), eq(realms.status, 'active')))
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
   * Where the next run of an agent's task starts, over the realms it covers
   * that the caller sees, or over `realm` alone: the earliest of where each
   * realm's latest checked-in span ended, and, for a realm never named in a
   * check-in, one cadence back. Beside it, `run` is the newest check-in that
   * named the realm furthest behind, whose span may end before `from`. No
   * realm's span since its latest checked-in one is skipped; an overlap is
   * fine. Null while there is no agent, or it covers no realm the caller sees.
   */
  async last(
    who: GuardianPrincipal,
    task: AgentTask,
    owner?: string,
    realm?: string,
  ): Promise<NextRun | null> {
    this.mayRead(who, task);
    const agent = await this.whose(who, owner);
    const readable = await this.realmAccess.readableRealmIds(who);
    if (realm && readable !== null && !readable.includes(realm)) {
      throw new ForbiddenException(`Realm ${realm} is not one you may see.`);
    }
    if (!agent?.account) return null;
    const realmsOf = (
      await this.covering(agent, readable, await this.activeRealms())
    ).filter((r) => !realm || r.id === realm);
    if (realmsOf.length === 0) return null;
    const standing = furthestBehind(
      realmsOf,
      await this.latestPerRealm(agent.ownerSubject, task, realmsOf),
    );
    const oneCadenceBack =
      Date.now() - agent.tasks[task].cadenceMinutes * MINUTE_MS;
    const from = Math.min(...standing.map((s) => s.last?.to ?? oneCadenceBack));
    const [behind] = standing;
    const [row] = behind.last
      ? await this.db
          .select()
          .from(agentRuns)
          .where(eq(agentRuns.id, behind.last.id))
          .limit(1)
      : [];
    return {
      task,
      from: new Date(from).toISOString(),
      behind: behind.realm.id,
      run: row ? toView(row, readable) : null,
    };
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

  /**
   * Every person's agent, with its tasks' state: an admin's or an auditor's
   * view, and a manager's of their own alone.
   */
  async everyone(who: GuardianPrincipal): Promise<AgentSummary[]> {
    // The route holds this too; kept because the answer names every person.
    if (!may(who, 'service-accounts:read')) {
      throw new ForbiddenException(
        "Seeing every person's agent needs service-accounts:read.",
      );
    }
    const readable = await this.realmAccess.readableRealmIds(who);
    const bound = await this.realmAccess.serviceAccountBound(who, 'read');
    const tasks = readableTasks(who);
    let active: Promise<ActiveRealm[]> | undefined;
    const realmsOnce = () => (active ??= this.activeRealms());
    const visible = (await this.agents.all()).filter(
      (agent) => !bound || seesAgent(who, agent, bound),
    );
    return Promise.all(
      visible.map(async (agent) => ({
        owner: agent.ownerSubject,
        ownerName: agent.ownerName,
        account: agent.account,
        blockNodes: agent.account ? agent.blockNodes : false,
        tasks: await this.stateOf(agent, readable, tasks, realmsOnce),
      })),
    );
  }

  /**
   * A task is overdue once twice its cadence has passed since the earliest of
   * each covered realm's last check-in (when it was made, not where its span
   * ended: a plan's span ends at the inventory's newest record, however
   * recently it ran): a realm left out of every run shows, however often the
   * others are hunted. A realm
   * never named counts from when it was made, so a new one has twice the
   * cadence to be covered. `behind` is the realm furthest behind
   * ({@link furthestBehind}), the one `last` names too.
   */
  private async stateOf(
    agent: Agent | null,
    readable: string[] | null,
    tasks: readonly AgentTask[],
    activeRealms: () => Promise<ActiveRealm[]>,
  ): Promise<TaskState[]> {
    const scope = scopeOf(readable);
    const live = agent?.account != null;
    const out: TaskState[] = [];
    // The realms the agent covers, read once for all its tasks.
    let realmsOfAgent: Promise<ActiveRealm[]> | undefined;
    for (const task of tasks) {
      const { cadenceMinutes, enabled: rawEnabled } = agent?.tasks[task] ?? {
        cadenceMinutes: DEFAULT_CADENCE[task],
        enabled: false,
      };
      const enabled = live && rawEnabled;
      const lastCheckIn =
        agent && scope
          ? await this.latest(agent.ownerSubject, task, scope, readable)
          : null;
      let due: number | null = null;
      let behind: string | null = null;
      if (agent && live && lastCheckIn && enabled) {
        const realmsOf = await (realmsOfAgent ??= activeRealms().then(
          (active) => this.covering(agent, readable, active),
        ));
        let since = Date.parse(lastCheckIn.at);
        if (realmsOf.length > 0) {
          const standing = furthestBehind(
            realmsOf,
            await this.latestPerRealm(agent.ownerSubject, task, realmsOf),
          );
          behind = standing[0].realm.id;
          since = Math.min(
            ...standing.map((s) => s.last?.at ?? s.realm.createdAt.getTime()),
          );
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

  /**
   * `covered`, and for an agent bounded to its owner's nodes, only the realms
   * those nodes run in: it reaches no other, so is behind in none.
   */
  private async covering(
    agent: Agent,
    readable: string[] | null,
    active: readonly ActiveRealm[],
  ): Promise<ActiveRealm[]> {
    const realmsOf = covered(agent, readable, active);
    if (agent.account?.realmScope !== 'owned-nodes') return realmsOf;
    const owned = new Set(
      await this.realmAccess.realmsOfNodesOwnedBy(agent.ownerSubject, true),
    );
    return realmsOf.filter((r) => owned.has(r.id));
  }

  /** Every active realm, when it was made, and who made it. */
  private async activeRealms(): Promise<ActiveRealm[]> {
    return this.db
      .select({
        id: realms.id,
        createdAt: realms.createdAt,
        createdBy: realms.createdBy,
      })
      .from(realms)
      .where(eq(realms.status, 'active'));
  }

  /**
   * Each of these realms' last check-in of an agent's task: the newest run
   * naming it (`at`, that run), and where the span that ended latest of the
   * runs naming it ended (`to`), where the next run starts.
   *
   * Each realm walks its runs newest first (`agent_runs_agent_task_at`) to the
   * first that names it, then reads only the runs checked in since that one's
   * span ended, less the clock skew a check-in may have: a run's span never
   * ends later than that past when it was checked in, so no older run can have
   * ended later. A realm never named reads every run of the task the agent
   * kept, once.
   */
  private async latestPerRealm(
    ownerSubject: string,
    task: AgentTask,
    of: readonly ActiveRealm[],
  ): Promise<Map<string, PerRealm>> {
    const { rows } = await this.db.execute<{
      realm: string;
      last_to: number | string;
      last_at: number | string;
      last_id: string;
    }>(sql`
      SELECT r.id::text AS realm,
        (extract(epoch FROM best.range_to) * 1000)::float8 AS last_to,
        (extract(epoch FROM newest.at) * 1000)::float8 AS last_at,
        newest.id::text AS last_id
      FROM unnest(${sql.param(of.map((r) => r.id))}::uuid[]) AS r(id)
      CROSS JOIN LATERAL (
        SELECT run.id, run.at, run.range_to FROM ${agentRuns} run
        WHERE run.owner_subject = ${ownerSubject}
          AND run.task = ${task}
          AND run.realm_ids @> ARRAY[r.id]
        ORDER BY run.at DESC, run.id DESC
        LIMIT 1
      ) newest
      CROSS JOIN LATERAL (
        SELECT run.range_to FROM ${agentRuns} run
        WHERE run.owner_subject = ${ownerSubject}
          AND run.task = ${task}
          AND run.realm_ids @> ARRAY[r.id]
          AND run.at >= newest.range_to - ${sql.raw(`interval '${SKEW_MS} milliseconds'`)}
        ORDER BY run.range_to DESC, run.at DESC, run.id DESC
        LIMIT 1
      ) best`);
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
    const agent = await this.agents.find(owner ?? who.subject);
    if (owner && owner !== who.subject) {
      const bound = await this.realmAccess.serviceAccountBound(who, 'read');
      if (bound && !(agent && seesAgent(who, agent, bound))) {
        throw new ForbiddenException('A manager reads only their own agent.');
      }
    }
    return agent;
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
  createdBy: string | null;
}

/**
 * A realm's last check-in: when the newest run naming it was checked in (ms),
 * and that run; and where the span that ended latest of those runs ended (ms).
 */
interface PerRealm {
  at: number;
  to: number;
  id: string;
}

/** A covered realm, and its last check-in: null while it was never named in one. */
interface Standing {
  realm: ActiveRealm;
  last: PerRealm | null;
}

/**
 * The realms, furthest behind first: every realm never named in a check-in
 * (the one made first, first), then each by when it was last checked in,
 * longest ago first; ties by id. The first is the realm furthest behind, which
 * `GET /agent/runs/last` and the overdue state both name.
 */
function furthestBehind(
  of: readonly ActiveRealm[],
  latest: ReadonlyMap<string, PerRealm>,
): Standing[] {
  const key = (s: Standing): [number, number] =>
    s.last ? [1, s.last.at] : [0, s.realm.createdAt.getTime()];
  return of
    .map((realm) => ({ realm, last: latest.get(realm.id) ?? null }))
    .sort((a, b) => {
      const [ka, kb] = [key(a), key(b)];
      return (
        ka[0] - kb[0] ||
        ka[1] - kb[1] ||
        (a.realm.id < b.realm.id ? -1 : a.realm.id > b.realm.id ? 1 : 0)
      );
    });
}

/** The active realms an agent covers that the caller sees: its own, every one for an agent of every realm, none once revoked. */
function covered(
  agent: Agent,
  readable: string[] | null,
  active: readonly ActiveRealm[],
): ActiveRealm[] {
  if (!agent.account) return [];
  const scope = agent.account.realmScope;
  const own = scope === 'specific' ? agent.account.realmIds : null;
  const creator = scope === 'own-created' ? agent.account.subject : null;
  return active.filter(
    (r) =>
      (own === null || own.includes(r.id)) &&
      (creator === null || r.createdBy === creator) &&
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

/** A manager sees their own agent alone: another's is its owner's or an admin's (`serviceAccountBound`). */
function seesAgent(
  who: GuardianPrincipal,
  agent: Agent,
  bound: (sa: BoundedServiceAccount) => boolean,
): boolean {
  return (
    agent.ownerSubject === who.subject ||
    (agent.account !== null &&
      bound({ ...agent.account, agentOwner: agent.ownerSubject }))
  );
}
