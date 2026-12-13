import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { eq, type SQL } from 'drizzle-orm';

import {
  SERVICE_ACCOUNT_PERMISSIONS,
  hasPermission,
  resolveHumanPermissions,
  type ServiceAccountPermission,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import { SLUG_ID } from '../common/dto';
import { KeyedTurns } from '../common/turns';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  agentAccounts,
  agentTasks,
  DEFAULT_AGENT_REDIRECTS,
  type AgentTask,
} from '../database/schema';
import type {
  RotatedServiceAccountView,
  ServiceAccountView,
} from '../service-accounts/service-accounts.dto';
import { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import { TASKS, type TurnOnDto } from './agent.dto';

/** What an agent reads whatever it does: the realms, their nodes, their telemetry and inventory. */
export const BASE_SCOPES: readonly ServiceAccountPermission[] = [
  'realms:read',
  'nodes:read',
  'telemetry:read',
  'inventory:read',
];

/** What each task adds. */
export const TASK_SCOPES: Record<
  AgentTask,
  readonly ServiceAccountPermission[]
> = {
  hunt: ['flow-records:read', 'findings:write'],
  'quantum-safety': ['inventory:write'],
};

/** "Let the agent block nodes itself". */
export const BLOCK_SCOPE: ServiceAccountPermission = 'node-control:write';

/** How often a run is expected when its owner has set nothing: hourly hunts, weekly plans. */
export const DEFAULT_CADENCE: Record<AgentTask, number> = {
  hunt: 60,
  'quantum-safety': 7 * 24 * 60,
};

/** The account's lifetime when made: a service account's longest. */
const EXPIRES_IN_DAYS = 365;

interface Wants {
  tasks: readonly AgentTask[];
  block: boolean;
}

function needs(w: Wants): Set<ServiceAccountPermission> {
  const out = new Set<ServiceAccountPermission>(BASE_SCOPES);
  for (const t of w.tasks) for (const s of TASK_SCOPES[t]) out.add(s);
  if (w.block) out.add(BLOCK_SCOPE);
  return out;
}

/**
 * The account's scopes once its tasks change from `before` to `after`: what
 * `before` needed comes off, what `after` needs goes on, and anything an admin
 * gave it by hand stays. A write stands for its read, so the read is dropped.
 */
export function scopesAfter(
  current: readonly string[],
  before: Wants,
  after: Wants,
): ServiceAccountPermission[] {
  const had = needs(before) as Set<string>;
  const held = new Set(current.filter((s) => !had.has(s)));
  for (const s of needs(after)) held.add(s);
  return SERVICE_ACCOUNT_PERMISSIONS.filter(
    (p) =>
      held.has(p) &&
      !(
        p.endsWith(':read') && held.has(`${p.slice(0, -':read'.length)}:write`)
      ),
  );
}

export interface TaskSetting {
  enabled: boolean;
  cadenceMinutes: number;
}

/** A person's agent, as the store and its service account hold it. */
export interface Agent {
  ownerSubject: string;
  ownerName: string;
  /** Null once its service account was revoked: a new task turned on makes another. */
  account: ServiceAccountView | null;
  blockNodes: boolean;
  redirectUris: string[];
  tasks: Record<AgentTask, TaskSetting>;
}

export interface AgentAccountView {
  /** The person's agent account; null before their first task is turned on, or once revoked. */
  account: ServiceAccountView | null;
  tasks: Record<AgentTask, boolean>;
  blockNodes: boolean;
  /** Where an AI client may send the person back after they approve linking it. */
  redirectUris: string[];
}

export interface AgentAccountChange extends AgentAccountView {
  /** Only when this change made the account: shown once, never kept. */
  clientSecret?: string;
}

const NO_TASKS = (): Record<AgentTask, TaskSetting> => ({
  hunt: { enabled: false, cadenceMinutes: DEFAULT_CADENCE.hunt },
  'quantum-safety': {
    enabled: false,
    cadenceMinutes: DEFAULT_CADENCE['quantum-safety'],
  },
});

/**
 * Each person's AI agent: one service account per person (an admin or a
 * manager), because AI clients such as Claude and ChatGPT link one account per
 * server address. It is made the first time its owner turns a task on (from
 * Discover or from Protect), widened when they turn the other on, narrowed
 * when they turn one off.
 *
 * **Never more than its owner.** Each scope it would hold is one its owner's
 * role holds, and a manager limited to some realms gives it only the realms
 * they operate. Every change is a change of that service account
 * (`ServiceAccountsService`), recorded as any is.
 */
@Injectable()
export class AgentAccountService {
  private readonly turns = new KeyedTurns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: ServiceAccountsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** A person's agent, or null. */
  find(ownerSubject: string): Promise<Agent | null> {
    return this.load(eq(agentAccounts.ownerSubject, ownerSubject));
  }

  /** The agent a service account is, or null when it is no person's agent. */
  findByServiceAccount(serviceAccountId: string): Promise<Agent | null> {
    return this.load(eq(agentAccounts.serviceAccountId, serviceAccountId));
  }

  /** Every person's agent. */
  async all(): Promise<Agent[]> {
    const rows = await this.db.select().from(agentAccounts);
    const out: Agent[] = [];
    for (const r of rows) {
      const agent = await this.find(r.ownerSubject);
      if (agent) out.push(agent);
    }
    return out;
  }

  async view(who: GuardianPrincipal): Promise<AgentAccountView> {
    return toView(await this.find(who.subject));
  }

  /** Turns a task on: makes the person's account the first time, widens it after. */
  turnOn(
    who: GuardianPrincipal,
    task: AgentTask,
    dto: TurnOnDto,
    actor: Actor,
  ): Promise<AgentAccountChange> {
    return this.turns.run(who.subject, async () => {
      const now = await this.find(who.subject);
      const before = wants(now);
      const after: Wants = {
        tasks: [...new Set([...before.tasks, task])],
        block: dto.blockNodes ?? now?.blockNodes ?? false,
      };
      capped(who, after);
      let clientSecret: string | undefined;
      let account: ServiceAccountView;
      if (!now?.account) {
        const realms = await this.realms(who, dto);
        const made = await this.accounts.create(
          {
            name: dto.name ?? defaultName(who),
            description: `${who.username ?? who.subject}'s AI agent, linked to guardian over MCP: its tasks set what it holds.`,
            scopes: scopesAfter([], { tasks: [], block: false }, after),
            realmScope: realms.realmScope,
            realmIds: realms.realmIds,
            expiresInDays: EXPIRES_IN_DAYS,
          },
          actor,
        );
        account = made.serviceAccount;
        clientSecret = made.clientSecret;
      } else {
        const realms = dto.realmScope ? await this.realms(who, dto) : null;
        account = await this.accounts.update(
          now.account.id,
          {
            scopes: scopesAfter(now.account.scopes, before, after),
            ...(realms ?? {}),
          },
          actor,
        );
      }
      await this.link(who, account.id, after.block);
      await this.setTask(who.subject, task, { enabled: true });
      const tasks = { ...toView(now).tasks, [task]: true };
      return {
        ...toView(now),
        account,
        tasks,
        blockNodes: after.block,
        ...(clientSecret ? { clientSecret } : {}),
      };
    });
  }

  /** Turns a task off, taking away what only it needed. */
  turnOff(
    who: GuardianPrincipal,
    task: AgentTask,
    actor: Actor,
  ): Promise<AgentAccountView> {
    return this.turns.run(who.subject, async () => {
      const now = await this.find(who.subject);
      if (!now) throw noAgent();
      const before = wants(now);
      const after: Wants = {
        tasks: before.tasks.filter((t) => t !== task),
        block: now.blockNodes,
      };
      const account = now.account
        ? await this.accounts.update(
            now.account.id,
            { scopes: scopesAfter(now.account.scopes, before, after) },
            actor,
          )
        : null;
      await this.setTask(who.subject, task, { enabled: false });
      return {
        ...toView(now),
        account,
        tasks: { ...toView(now).tasks, [task]: false },
        blockNodes: now.blockNodes,
      };
    });
  }

  /** "Let the agent block nodes itself": `node-control:write`, or not. */
  setBlock(
    who: GuardianPrincipal,
    blockNodes: boolean,
    actor: Actor,
  ): Promise<AgentAccountView> {
    return this.turns.run(who.subject, async () => {
      const now = await this.find(who.subject);
      const live = linked(now);
      const before = wants(now);
      const after = { ...before, block: blockNodes };
      capped(who, after);
      const account = await this.accounts.update(
        live.id,
        { scopes: scopesAfter(live.scopes, before, after) },
        actor,
      );
      await this.link(who, live.id, blockNodes);
      return { ...toView(now), account, blockNodes };
    });
  }

  /** A new secret for the person's agent; the old one stops working. */
  rotate(
    who: GuardianPrincipal,
    actor: Actor,
  ): Promise<RotatedServiceAccountView> {
    return this.turns.run(who.subject, async () =>
      this.accounts.rotate(linked(await this.find(who.subject)).id, actor),
    );
  }

  /** How often the person's agent is expected to run a task. */
  async setCadence(
    who: GuardianPrincipal,
    task: AgentTask,
    cadenceMinutes: number,
  ): Promise<{ task: AgentTask; cadenceMinutes: number }> {
    if (!(await this.find(who.subject))) throw noAgent();
    await this.setTask(who.subject, task, { cadenceMinutes });
    return { task, cadenceMinutes };
  }

  /** Where AI clients may send the person back after they approve a link. */
  async setRedirects(
    who: GuardianPrincipal,
    redirectUris: string[],
  ): Promise<string[]> {
    const uris = [...new Set(redirectUris.map(checkRedirect))];
    if (!(await this.find(who.subject))) throw noAgent();
    await this.db
      .update(agentAccounts)
      .set({ redirectUris: uris, updatedAt: new Date() })
      .where(eq(agentAccounts.ownerSubject, who.subject));
    return uris;
  }

  /**
   * The realms a new or re-scoped agent may see: what its owner asked for, all
   * of it theirs. An admin, or a manager of every realm, may give it every realm
   * or some; a manager of some realms gives it only realms they operate.
   */
  private async realms(
    who: GuardianPrincipal,
    dto: TurnOnDto,
  ): Promise<{ realmScope: 'all' | 'specific'; realmIds: string[] }> {
    const unlimited =
      this.realmAccess.isAdmin(who) ||
      (await this.realmAccess.managerRealmScope(who)) === 'all';
    if (unlimited) {
      const realmScope = dto.realmScope ?? 'all';
      return {
        realmScope,
        realmIds: realmScope === 'specific' ? (dto.realmIds ?? []) : [],
      };
    }
    if (dto.realmScope === 'all') {
      throw new ForbiddenException(
        'Your agent can see only the realms you operate, not every realm.',
      );
    }
    const operated = (await this.realmAccess.membershipsForSubject(who.subject))
      .filter((m) => m.access === 'operator')
      .map((m) => m.realmId);
    const realmIds = dto.realmIds ?? operated;
    const outside = realmIds.find((id) => !operated.includes(id));
    if (outside) {
      throw new ForbiddenException(
        `Your agent can see only the realms you operate, and you do not operate ${outside}.`,
      );
    }
    if (realmIds.length === 0) {
      throw new BadRequestException(
        'You operate no realm, so your agent would see none.',
      );
    }
    return { realmScope: 'specific', realmIds };
  }

  private async load(where: SQL): Promise<Agent | null> {
    const [row] = await this.db
      .select()
      .from(agentAccounts)
      .where(where)
      .limit(1);
    if (!row) return null;
    const rows = await this.db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.ownerSubject, row.ownerSubject));
    const tasks = NO_TASKS();
    for (const r of rows) {
      tasks[r.task] = { enabled: r.enabled, cadenceMinutes: r.cadenceMinutes };
    }
    const found = await this.accounts.findOne(row.serviceAccountId);
    return {
      ownerSubject: row.ownerSubject,
      ownerName: row.ownerName,
      account: found.revoked ? null : found,
      blockNodes: row.blockNodes,
      redirectUris: row.redirectUris,
      tasks,
    };
  }

  private async link(
    who: GuardianPrincipal,
    serviceAccountId: string,
    blockNodes: boolean,
  ) {
    const now = new Date();
    const ownerName = who.username ?? who.subject;
    await this.db
      .insert(agentAccounts)
      .values({
        ownerSubject: who.subject,
        ownerName,
        serviceAccountId,
        blockNodes,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentAccounts.ownerSubject,
        set: { ownerName, serviceAccountId, blockNodes, updatedAt: now },
      });
  }

  private async setTask(
    ownerSubject: string,
    task: AgentTask,
    change: Partial<TaskSetting>,
  ) {
    const now = new Date();
    await this.db
      .insert(agentTasks)
      .values({
        ownerSubject,
        task,
        enabled: change.enabled ?? false,
        cadenceMinutes: change.cadenceMinutes ?? DEFAULT_CADENCE[task],
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [agentTasks.ownerSubject, agentTasks.task],
        set: { ...change, updatedAt: now },
      });
  }
}

/** Refuses an agent holding anything its owner's role does not. */
function capped(who: GuardianPrincipal, w: Wants) {
  const held = resolveHumanPermissions(who.roles);
  for (const scope of needs(w)) {
    if (!hasPermission(held, scope)) {
      throw new ForbiddenException(
        `Your agent can hold only what you hold, and your role does not hold ${scope}.`,
      );
    }
  }
}

function wants(agent: Agent | null): Wants {
  return {
    tasks: agent ? TASKS.filter((t) => agent.tasks[t].enabled) : [],
    block: agent?.blockNodes ?? false,
  };
}

function toView(agent: Agent | null): AgentAccountView {
  return {
    account: agent?.account ?? null,
    tasks: {
      hunt: agent?.tasks.hunt.enabled ?? false,
      'quantum-safety': agent?.tasks['quantum-safety'].enabled ?? false,
    },
    blockNodes: agent?.account ? agent.blockNodes : false,
    redirectUris: agent?.redirectUris ?? [...DEFAULT_AGENT_REDIRECTS],
  };
}

function linked(agent: Agent | null): ServiceAccountView {
  if (!agent?.account) throw noAgent();
  return agent.account;
}

const noAgent = () =>
  new NotFoundException('You have no agent linked yet: turn on a task first.');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A place an AI client may send its owner back to: an https address, or http
 * on this machine's loopback (a desktop client's), whole, with no fragment and
 * no user name or password in it (RFC 6749 3.1.2, OAuth 2.1 2.3.1).
 */
export function checkRedirect(uri: string): string {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new BadRequestException(`${uri} is not an address.`);
  }
  const secure =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure) {
    throw new BadRequestException(
      `${uri} must use https, or http only to localhost.`,
    );
  }
  if (url.hash || uri.includes('#') || url.username || url.password) {
    throw new BadRequestException(
      `${uri} must carry no fragment and no user name or password.`,
    );
  }
  return uri;
}

/** `agent-<username>`, as a service account's name may be. */
function defaultName(who: GuardianPrincipal): string {
  const base = (who.username ?? 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '');
  const name = `agent-${base}`.slice(0, 63).replace(/[._-]+$/, '');
  return SLUG_ID.test(name) ? name : 'agent';
}
