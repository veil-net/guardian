import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  SERVICE_ACCOUNT_PERMISSIONS,
  type ServiceAccountPermission,
} from '../auth/permissions';
import type { Actor } from '../common/actor';
import { Turns } from '../common/turns';
import { DRIZZLE, type Database } from '../database/database.module';
import { agentAccount, agentTasks, type AgentTask } from '../database/schema';
import type {
  RotatedServiceAccountView,
  ServiceAccountView,
} from '../service-accounts/service-accounts.dto';
import { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import type { TurnOnDto } from './agent.dto';
import { DEFAULT_CADENCE } from './agent-runs.service';

/** What the agent reads whatever it does: the realms, their nodes, their telemetry and inventory. */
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

/** The account's lifetime when made: a service account's longest. */
const EXPIRES_IN_DAYS = 365;

interface Wants {
  tasks: readonly AgentTask[];
  block: boolean;
}

function needs(w: Wants): Set<string> {
  const out = new Set<string>(BASE_SCOPES);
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
  const had = needs(before);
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

export interface AgentAccountView {
  /** The linked service account; null before the first task is turned on, or once revoked. */
  account: ServiceAccountView | null;
  tasks: Record<AgentTask, boolean>;
  blockNodes: boolean;
}

export interface AgentAccountChange extends AgentAccountView {
  /** Only when this change made the account: shown once, never kept. */
  clientSecret?: string;
}

/**
 * The one service account the AI agent links with. AI clients such as Claude
 * and ChatGPT link one account per server address, so guardian keeps one: made
 * the first time a task is turned on (from Discover or from Protect), widened
 * when the other is, narrowed when one is turned off. Every change is a change
 * of that service account (`ServiceAccountsService`), recorded as any is.
 */
@Injectable()
export class AgentAccountService {
  private readonly changes = new Turns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: ServiceAccountsService,
  ) {}

  view(): Promise<AgentAccountView> {
    return this.load();
  }

  /** Turns a task on: makes the account the first time, widens it after. */
  turnOn(
    task: AgentTask,
    dto: TurnOnDto,
    actor: Actor,
  ): Promise<AgentAccountChange> {
    return this.changes.run(async () => {
      const now = await this.load();
      const before = wants(now);
      const after: Wants = {
        tasks: [...new Set([...before.tasks, task])],
        block: dto.blockNodes ?? now.blockNodes,
      };
      let clientSecret: string | undefined;
      let account: ServiceAccountView;
      if (!now.account) {
        const made = await this.accounts.create(
          {
            name: dto.name ?? 'ai-agent',
            description:
              'The AI agent linked to guardian over MCP: its tasks set what it holds.',
            scopes: scopesAfter([], { tasks: [], block: false }, after),
            realmScope: dto.realmScope ?? 'all',
            realmIds: dto.realmIds,
            expiresInDays: EXPIRES_IN_DAYS,
          },
          actor,
        );
        account = made.serviceAccount;
        clientSecret = made.clientSecret;
      } else {
        account = await this.accounts.update(
          now.account.id,
          {
            scopes: scopesAfter(now.account.scopes, before, after),
            ...(dto.realmScope
              ? { realmScope: dto.realmScope, realmIds: dto.realmIds ?? [] }
              : {}),
          },
          actor,
        );
      }
      await this.link(account.id, after.block, actor);
      await this.setTask(task, true, actor);
      return {
        account,
        tasks: { ...now.tasks, [task]: true },
        blockNodes: after.block,
        ...(clientSecret ? { clientSecret } : {}),
      };
    });
  }

  /** Turns a task off, taking away what only it needed. */
  turnOff(task: AgentTask, actor: Actor): Promise<AgentAccountView> {
    return this.changes.run(async () => {
      const now = await this.load();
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
      await this.setTask(task, false, actor);
      return {
        account,
        tasks: { ...now.tasks, [task]: false },
        blockNodes: now.blockNodes,
      };
    });
  }

  /** "Let the agent block nodes itself": `node-control:write`, or not. */
  setBlock(blockNodes: boolean, actor: Actor): Promise<AgentAccountView> {
    return this.changes.run(async () => {
      const now = await this.load();
      const live = linkedOrNone(now.account);
      const before = wants(now);
      const account = await this.accounts.update(
        live.id,
        {
          scopes: scopesAfter(live.scopes, before, {
            ...before,
            block: blockNodes,
          }),
        },
        actor,
      );
      await this.link(live.id, blockNodes, actor);
      return { account, tasks: now.tasks, blockNodes };
    });
  }

  /** A new secret for the linked account; the old one stops working. */
  rotate(actor: Actor): Promise<RotatedServiceAccountView> {
    return this.changes.run(async () => {
      const now = await this.load();
      return this.accounts.rotate(linkedOrNone(now.account).id, actor);
    });
  }

  private async load(): Promise<AgentAccountView> {
    const [row] = await this.db.select().from(agentAccount).limit(1);
    const rows = await this.db.select().from(agentTasks);
    const tasks: Record<AgentTask, boolean> = {
      hunt: false,
      'quantum-safety': false,
    };
    for (const r of rows) tasks[r.task] = r.enabled;
    let account: ServiceAccountView | null = null;
    if (row) {
      const found = await this.accounts.findOne(row.serviceAccountId);
      account = found.revoked ? null : found;
    }
    return {
      account,
      tasks,
      blockNodes: account ? (row?.blockNodes ?? false) : false,
    };
  }

  private async link(
    serviceAccountId: string,
    blockNodes: boolean,
    actor: Actor,
  ) {
    const now = new Date();
    await this.db
      .insert(agentAccount)
      .values({
        id: 'agent',
        serviceAccountId,
        blockNodes,
        updatedAt: now,
        updatedBy: actor.subject,
      })
      .onConflictDoUpdate({
        target: agentAccount.id,
        set: {
          serviceAccountId,
          blockNodes,
          updatedAt: now,
          updatedBy: actor.subject,
        },
      });
  }

  private async setTask(task: AgentTask, enabled: boolean, actor: Actor) {
    const now = new Date();
    await this.db
      .insert(agentTasks)
      .values({
        task,
        enabled,
        cadenceMinutes: DEFAULT_CADENCE[task],
        updatedAt: now,
        updatedBy: actor.subject,
      })
      .onConflictDoUpdate({
        target: agentTasks.task,
        set: { enabled, updatedAt: now, updatedBy: actor.subject },
      });
  }
}

function wants(v: AgentAccountView): Wants {
  return {
    tasks: (Object.keys(v.tasks) as AgentTask[]).filter((t) => v.tasks[t]),
    block: v.blockNodes,
  };
}

function linkedOrNone(account: ServiceAccountView | null): ServiceAccountView {
  if (!account) {
    throw new NotFoundException(
      'No agent is linked yet: turn on a task first.',
    );
  }
  return account;
}
