import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { eq, type SQL } from 'drizzle-orm';

import {
  SERVICE_ACCOUNT_PERMISSIONS,
  delegablePermissions,
  hasPermission,
  type ServiceAccountPermission,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import {
  isUserOnlyRole,
  mayHaveAgentRole,
  type GuardianPrincipal,
  type PrincipalRole,
} from '../auth/roles';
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
  UpdateServiceAccountDto,
} from '../service-accounts/service-accounts.dto';
import {
  ServiceAccountsService,
  type AdminChoices,
} from '../service-accounts/service-accounts.service';
import { TASKS, type TurnOnDto } from './agent.dto';
import { checkRedirect } from './redirects';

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

/**
 * Who a change guardian makes of its own accord is recorded under: an agent
 * following its owner on the hourly check, or when no person's request
 * carries an actor.
 */
export const GUARDIAN_ACTOR: Actor = {
  subject: 'guardian',
  username: 'guardian',
  sourceAddr: null,
};

/** The account's lifetime when made: a service account's longest. */
const EXPIRES_IN_DAYS = 365;
/** Within this of its end, turning a task on renews the account. */
const RENEW_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

/** Expired, or ending within 30 days: the owner's next task on renews it. */
function renewable(account: { expired: boolean; expiresAt: string }): boolean {
  return (
    account.expired ||
    Date.parse(account.expiresAt) - Date.now() <= RENEW_WITHIN_MS
  );
}

/**
 * Whether the account's end is the one guardian gave it, which turning a task
 * on may renew; one an admin set is theirs. An agent with none recorded
 * (migration 0010 gave each agent then its account's end) is taken as
 * guardian's.
 */
function endIsGuardians(
  agent: Pick<Agent, 'expiresAt'>,
  account: { expiresAt: string },
): boolean {
  return (
    !agent.expiresAt ||
    agent.expiresAt.getTime() === Date.parse(account.expiresAt)
  );
}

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
 * What `w` needs of an owner holding `held`: every task's and blocking's
 * scope, and those of the base reads they hold (a user reads no inventory,
 * so their agent reads none).
 */
function ownerNeeds(
  w: Wants,
  held: (s: ServiceAccountPermission) => boolean,
): ServiceAccountPermission[] {
  return [...needs(w)].filter((s) => !BASE_SCOPES.includes(s) || held(s));
}

/**
 * The account's scopes once its tasks change from `before` to `after`: what
 * `before` needed comes off, what `after` needs goes on (only what `within`
 * lets on, when given), and a scope the account holds that `before` does not
 * explain stays. What an admin chose on Service accounts (`admin`) holds over
 * the tasks: one they took off never goes on, and one they gave stays, and
 * goes back on where `within` lets it. Any other scope `before` does not
 * explain is drift: a change of the account whose task rows were not saved
 * after it (a turn-on, or blocking switched on), or a task saved off whose
 * account change then failed. A caller taking a task or blocking away passes
 * it in `before` whatever its row says, so its own scopes go; `followOwner`,
 * passing every task, takes back the rest. A write a task needs stands for its
 * read, so that read is not stored beside it; such a read is, so it stays when
 * the write goes.
 */
export function scopesAfter(
  current: readonly string[],
  before: Wants,
  after: Wants,
  within: (scope: ServiceAccountPermission) => boolean = () => true,
  admin: AdminChoices = { withheld: [], granted: [] },
): ServiceAccountPermission[] {
  const had = needs(before) as Set<string>;
  const byHand = new Set(
    current.filter((s) => !had.has(s) || admin.granted.includes(s)),
  );
  const held = new Set([
    ...byHand,
    ...[...needs(after)].filter(within),
    ...SERVICE_ACCOUNT_PERMISSIONS.filter(
      (p) => admin.granted.includes(p) && within(p),
    ),
  ]);
  return SERVICE_ACCOUNT_PERMISSIONS.filter(
    (p) =>
      held.has(p) &&
      !admin.withheld.includes(p) &&
      (byHand.has(p) ||
        !(
          p.endsWith(':read') &&
          held.has(`${p.slice(0, -':read'.length)}:write`)
        )),
  );
}

/**
 * What a change that only narrows may put on: what the account holds, and
 * the base reads (the read a write that goes stood for). A scope whose row
 * says on but that the account does not hold stays off: blocking switched
 * off whose row write then failed, or any other drift.
 */
const heldOrBase =
  (current: readonly string[]) => (s: ServiceAccountPermission) =>
    BASE_SCOPES.includes(s) || current.includes(s);

/** What its owner's narrowing change may put on: `heldOrBase`, of what they may give it. */
const narrowing =
  (who: Pick<GuardianPrincipal, 'roles'>, current: readonly string[]) =>
  (s: ServiceAccountPermission) =>
    heldOrBase(current)(s) && ownerMay(who)(s);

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
  /**
   * Guardian disabled its account because every task went off, or its owner
   * was left nothing: the next task turned on enables it.
   */
  pausedByTasks?: boolean;
  redirectUris: string[];
  /** The end guardian last gave its account (`agent_accounts.expires_at`). */
  expiresAt?: Date | null;
  /** What an admin took off it and gave it on Service accounts. */
  admin: AdminChoices;
  tasks: Record<AgentTask, TaskSetting>;
}

/** Who the agent's owner now is: their subject, and the roles they now hold. */
export interface Owner {
  subject: string;
  username?: string;
  /**
   * What they now hold, as Keycloak has it: never guessed, since an admin's
   * realms are read otherwise than a manager's. Empty for a person disabled or
   * deleted. A function is asked only when they have a live agent, inside its
   * turn: a person with none costs Keycloak nothing.
   */
  roles: readonly PrincipalRole[] | (() => Promise<readonly PrincipalRole[]>);
}

export interface AgentAccountView {
  /** The person's agent account; null before their first task is turned on, or once revoked. */
  account: ServiceAccountView | null;
  tasks: Record<AgentTask, boolean>;
  blockNodes: boolean;
  /**
   * Guardian disabled the account because every task went off, or its owner
   * was left nothing: the next task turned on enables it. False when it is
   * enabled, or someone else disabled it (an admin, on Service accounts).
   */
  pausedByTasks: boolean;
  /** Where an AI client may send the person back after they approve linking it. */
  redirectUris: string[];
  /**
   * An admin set the account's end on Service accounts: turning a task on
   * never renews it, and only an admin moves it again there.
   */
  expiryByAdmin: boolean;
  /**
   * Privileges its owner or an admin took off the agent's account: a task
   * that needs one runs without it, since turning it on never puts it back.
   */
  withheld: string[];
  /** What its owner may give it: the service-account privileges their role hands on (`delegablePermissions`). */
  mayHold: ServiceAccountPermission[];
}

export interface AgentAccountChange extends AgentAccountView {
  /** Only when this change made the account: shown once, never kept. */
  clientSecret?: string;
}

const NO_TASKS = (): Record<AgentTask, TaskSetting> =>
  Object.fromEntries(
    TASKS.map((t) => [
      t,
      { enabled: false, cadenceMinutes: DEFAULT_CADENCE[t] },
    ]),
  ) as Record<AgentTask, TaskSetting>;

const NOTHING: Wants = { tasks: [], block: false };
/** Every task and blocking: what explains every task's scope. */
const EVERY_TASK: Wants = { tasks: TASKS, block: true };

/** What an agent's realms come to: unchanged, these, or none left. */
type Narrowed =
  | null
  | 'none'
  | { realmScope: 'specific' | 'owned-nodes'; realmIds: string[] };

/** A user's agent's boundary: their own nodes, wherever they are. */
const OWNED_NODES = { realmScope: 'owned-nodes' as const, realmIds: [] };

/**
 * Each person's AI agent: one service account per person (an admin, a
 * manager or a user), because AI clients such as Claude and ChatGPT link one account per
 * server address. It is made the first time its owner turns a task on (from
 * Discover or from Protect), widened when they turn the other on, narrowed
 * when they turn one off.
 *
 * **Never more than its owner.** Each scope it would hold is one its owner's
 * role hands on (`delegablePermissions`), and a manager limited to some realms gives it only the realms
 * they operate. That holds after a change of the owner too: `AccountsService`
 * calls {@link followOwner} when a person's role, realms (for
 * `RealmMembersService`) or account change, and the agent comes down to what
 * they now hold in the same change, or is disabled when nothing is left.
 *
 * **Off is off.** With every task off the account is disabled, so its tokens
 * stop; turning one on again enables it, when guardian disabled it, never
 * when an admin did. A revoked account is gone: the next task turned on makes
 * a new one, from nothing.
 *
 * Every change is a change of that service account (`ServiceAccountsService`),
 * worked out from the account as it stands in that service's own turn, its
 * pause by guardian included, and recorded as any is.
 */
@Injectable()
export class AgentAccountService {
  private readonly logger = new Logger(AgentAccountService.name);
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

  /** Whose agents there are: each owner's subject. */
  async owners(): Promise<string[]> {
    const rows = await this.db
      .select({ ownerSubject: agentAccounts.ownerSubject })
      .from(agentAccounts);
    return rows.map((r) => r.ownerSubject);
  }

  /** Every person's agent: their rows, their tasks and their accounts, a query each. */
  async all(): Promise<Agent[]> {
    const rows = await this.db.select().from(agentAccounts);
    if (rows.length === 0) return [];
    const [tasks, found] = await Promise.all([
      this.db.select().from(agentTasks),
      this.accounts.findMany(rows.map((r) => r.serviceAccountId)),
    ]);
    const byId = new Map(found.map((a) => [a.id, a]));
    return rows.flatMap((row) => {
      const account = byId.get(row.serviceAccountId);
      return account
        ? [
            toAgent(
              row,
              tasks.filter((t) => t.ownerSubject === row.ownerSubject),
              account,
            ),
          ]
        : [];
    });
  }

  async view(who: GuardianPrincipal): Promise<AgentAccountView> {
    return toView(await this.find(who.subject), who);
  }

  /**
   * Turns a task on: makes the person's account the first time (or once the
   * last was revoked, from nothing), widens it after, and enables it again
   * when guardian disabled it because every task was off.
   */
  turnOn(
    who: GuardianPrincipal,
    task: AgentTask,
    dto: TurnOnDto,
    actor: Actor,
  ): Promise<AgentAccountChange> {
    return this.turns.run(who.subject, async () => {
      // Whether they have an agent at all, before what an existing one keeps.
      refuseNoAgentRole(who);
      if (dto.realmIds !== undefined && dto.realmScope !== 'specific') {
        throw new BadRequestException(
          'realmIds may be given only with realmScope "specific".',
        );
      }
      const now = await this.find(who.subject);
      const live = now?.account ?? null;
      // A revoked account's tasks and switch went with it.
      const before = live ? wants(now) : NOTHING;
      const after: Wants = {
        tasks: [...new Set([...before.tasks, task])],
        block: dto.blockNodes ?? before.block,
      };
      capped(who, after);
      if (live && dto.name !== undefined) {
        throw new BadRequestException(
          'name is given only when the account is made: rename it on Service accounts.',
        );
      }
      let clientSecret: string | undefined;
      let account: ServiceAccountView;
      // A new account's end is guardian's, and so is one it just renewed.
      let expiryByAdmin = false;
      if (!live) {
        const made = await this.make(who, dto, after, actor);
        account = made.serviceAccount;
        clientSecret = made.clientSecret;
        try {
          await this.save(who, account.id, after, new Date(account.expiresAt));
        } catch (error) {
          // Nobody holds its secret and nothing names it the person's agent.
          await this.accounts
            .revoke(account.id, actor)
            .catch((e: unknown) =>
              this.logger.error(
                `Could not take back ${account.name}, made for ${who.username ?? who.subject} and never linked: ${String(e)}`,
              ),
            );
          throw error;
        }
      } else {
        // Re-checked each time: what the owner operates may have changed. With
        // none of its realms left, or after promotion out of a user-only
        // owned-nodes boundary, it takes those they operate now.
        const promotedFromOwnedNodes =
          live.realmScope === 'owned-nodes' && !isUserOnlyRole(who.roles);
        const still =
          dto.realmScope || promotedFromOwnedNodes
            ? null
            : await this.realmsStill(who, live);
        const realms =
          dto.realmScope || promotedFromOwnedNodes || still === 'none'
            ? await this.realms(who, dto)
            : still;
        // An expired account is renewed only with a new secret, shown once:
        // renewing it alone would bring back a secret it gave up. Rotated
        // first, so a renewal that then fails leaves it expired, never live
        // with the old secret. An end an admin set is theirs, and stays.
        const given = now ?? {};
        const revive = live.expired && endIsGuardians(given, live);
        if (revive) {
          // Re-check inside ServiceAccountsService's turn so a concurrent
          // admin extension of expiresAt never rotates a live secret.
          clientSecret = (
            await this.accounts.rotateIf(
              live.id,
              (current) => current.expired && endIsGuardians(given, current),
              actor,
            )
          )?.clientSecret;
        }
        let renewed = false;
        try {
          account = await this.accounts.update(
            live.id,
            (current, paused, admin) => {
              renewed =
                renewable(current) &&
                endIsGuardians(given, current) &&
                (!current.expired || Boolean(clientSecret));
              return {
                // Never more than its owner may give it, whatever it drifted to.
                scopes: scopesAfter(
                  current.scopes.filter(ownerMay(who)),
                  before,
                  after,
                  ownerMay(who),
                  admin,
                ),
                ...(realms ?? {}),
                // Guardian paused it when every task went off: on again with
                // this one. An account an admin disabled stays as it is.
                ...(paused && !current.enabled ? { enabled: true } : {}),
                ...(renewed ? { expiresInDays: EXPIRES_IN_DAYS } : {}),
              };
            },
            actor,
            'agent',
          );
        } catch (error) {
          if (!clientSecret) throw error;
          // With a new secret nobody was shown: say so, rather than an error
          // that leaves the owner's clients failing with no reason.
          this.logger.error(
            `Gave ${live.name} a new secret for ${who.username ?? who.subject}, then could not update it: ${String(error)}`,
          );
          throw new ServiceUnavailableException(
            "Your agent's account was given a new secret, but the change could not be finished: rotate its secret on Setup for one to give your AI clients, and turn the task on again.",
          );
        }
        // A renewal's end was kept with the account's, in its turn
        // (`ServiceAccountsService.update`).
        try {
          await this.save(who, account.id, after);
        } catch (error) {
          if (!clientSecret) throw error;
          // With a new secret nobody was shown: say so, rather than an error
          // that leaves the owner's clients failing with no reason.
          this.logger.error(
            `${renewed ? 'Renewed' : 'Gave'} ${account.name} ${renewed ? 'with' : ''} a new secret for ${who.username ?? who.subject}, then could not save its tasks: ${String(error)}`,
          );
          throw new ServiceUnavailableException(
            `Your agent's account was ${renewed ? 'renewed with' : 'given'} a new secret, but the change could not be finished: rotate its secret on Setup for one to give your AI clients, and turn the task on again.`,
          );
        }
        expiryByAdmin = !renewed && !endIsGuardians(given, account);
      }
      return {
        ...toView(now, who),
        account,
        tasks: tasksOn(after),
        blockNodes: after.block,
        // Enabled again if guardian paused it, and saved unpaused (`save`).
        pausedByTasks: false,
        expiryByAdmin,
        ...(clientSecret ? { clientSecret } : {}),
      };
    });
  }

  /** Turns a task off, taking away what only it needed; with none left on, disables the account. */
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
      // The task goes off first, so an admin's enable in between reads it
      // off (`ServiceAccountsService`). A change of the account that fails
      // after it is finished by the request sent again, since the task's
      // scopes come off whatever its row says, or by the hourly follow.
      await this.setTask(this.db, who.subject, task, { enabled: false });
      const had: Wants = { ...before, tasks: [...before.tasks, task] };
      let paused = false;
      const account = now.account
        ? await this.accounts.update(
            now.account.id,
            (current, _paused, admin) => {
              const change: UpdateServiceAccountDto = {
                scopes: scopesAfter(
                  current.scopes,
                  had,
                  after,
                  narrowing(who, current.scopes),
                  admin,
                ),
              };
              // Off is off: guardian pauses it, recorded with the disable in
              // the same turn, so the next task turned on enables it again.
              // One an admin disabled stays theirs.
              if (after.tasks.length === 0 && current.enabled) {
                change.enabled = false;
                paused = true;
              }
              return change;
            },
            actor,
            'agent',
          )
        : null;
      const view = toView(now, who);
      return {
        ...view,
        account,
        tasks: { ...view.tasks, [task]: false },
        pausedByTasks: paused || view.pausedByTasks,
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
      // Taking blocking away is anyone's; turning it on needs an agent role.
      if (blockNodes) refuseNoAgentRole(who);
      const now = await this.find(who.subject);
      const live = linked(now);
      const before = wants(now);
      const after = { ...before, block: blockNodes };
      // Taking blocking away is never refused, whatever the owner now holds,
      // and takes `node-control:write` off whatever the switch's row says
      // (one switched on whose row was never written).
      if (blockNodes) capped(who, after);
      const had = blockNodes ? before : { ...before, block: true };
      const account = await this.accounts.update(
        live.id,
        (current, _paused, admin) => ({
          scopes: blockNodes
            ? scopesAfter(current.scopes, had, after, ownerMay(who), admin)
            : scopesAfter(
                current.scopes,
                had,
                after,
                narrowing(who, current.scopes),
                admin,
              ),
        }),
        actor,
        'agent',
      );
      await this.link(this.db, who, live.id, blockNodes);
      return { ...toView(now, who), account, blockNodes };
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

  /**
   * Its owner's change of their agent's account, as an admin's on Service
   * accounts (`ServiceAccountsService.update`, `owner`): its privileges and
   * realms within what they hold, whether it is enabled, its end and its
   * description. What they take off stays off, as an admin's does.
   */
  change(
    who: GuardianPrincipal,
    body: UpdateServiceAccountDto,
    actor: Actor,
  ): Promise<AgentAccountView> {
    return this.turns.run(who.subject, async () => {
      const id = linked(await this.find(who.subject)).id;
      await this.accounts.update(id, body, actor, 'owner', {
        ownerRoles: () => Promise.resolve(who.roles),
      });
      return this.view(who);
    });
  }

  /** Its owner revokes their agent's account; the next task turned on makes a new one. */
  revoke(who: GuardianPrincipal, actor: Actor): Promise<AgentAccountView> {
    return this.turns.run(who.subject, async () => {
      await this.accounts.revoke(
        linked(await this.find(who.subject)).id,
        actor,
      );
      return this.view(who);
    });
  }

  /** How often the person's agent is expected to run a task; recorded in its account's events. */
  setCadence(
    who: GuardianPrincipal,
    task: AgentTask,
    cadenceMinutes: number,
    actor: Actor,
  ): Promise<{ task: AgentTask; cadenceMinutes: number }> {
    return this.turns.run(who.subject, async () => {
      const now = await this.find(who.subject);
      if (!now) throw noAgent();
      await this.setTask(this.db, who.subject, task, { cadenceMinutes });
      if (now.account) {
        await this.accounts.note(now.account.id, 'updated', actor, {
          task,
          cadenceMinutes,
        });
      }
      return { task, cadenceMinutes };
    });
  }

  /**
   * Where AI clients may send the person back after they approve a link;
   * recorded in its account's events, since a code is sent only there.
   */
  setRedirects(
    who: GuardianPrincipal,
    redirectUris: string[],
    actor: Actor,
  ): Promise<string[]> {
    const uris = [...new Set(redirectUris.map(checkRedirect))];
    return this.turns.run(who.subject, async () => {
      const now = await this.find(who.subject);
      if (!now) throw noAgent();
      await this.db
        .update(agentAccounts)
        .set({ redirectUris: uris, updatedAt: new Date() })
        .where(eq(agentAccounts.ownerSubject, who.subject));
      if (now.account) {
        await this.accounts.note(now.account.id, 'updated', actor, {
          redirectUris: uris,
        });
      }
      return uris;
    });
  }

  /**
   * Brings a person's agent down to what they now hold, after their role,
   * realms or account changed (`AccountsService`, which `RealmMembersService`
   * asks), and every hour: a task their role no longer allows goes off, and
   * blocking when they may not block; a scope their role lacks goes, and one
   * only a task now off needs; its realms narrow to those they still operate.
   * With no realm left, nothing their role lets it read, or no task their
   * role may turn on, it is disabled, every task off; with no task on it holds what an agent with no task
   * holds, and stays enabled or not as its owner or an admin left it. It
   * never widens anything, a scope its tasks need that it lacks included (a
   * base read aside, which a write made for another reason may put back), and
   * an agent already brought down is left alone.
   */
  followOwner(owner: Owner, actor: Actor): Promise<void> {
    return this.turns.run(owner.subject, async () => {
      const now = await this.find(owner.subject);
      const live = now?.account;
      if (!now || !live) return;
      const roles =
        typeof owner.roles === 'function' ? await owner.roles() : owner.roles;
      const before = wants(now);
      const held = delegablePermissions(roles);
      const allowed = (s: ServiceAccountPermission) => hasPermission(held, s);
      const holds = (w: Wants) => ownerNeeds(w, allowed).every(allowed);
      let after: Wants = {
        tasks: before.tasks.filter((t) => holds({ tasks: [t], block: false })),
        block: before.block && holds({ tasks: [], block: true }),
      };
      const realms = await this.realmsStill(
        { subject: owner.subject, roles: [...roles] },
        live,
      );
      // An owner left no realm, nothing to read, or no task their role may
      // turn on (no longer one who may have an agent) brings it down. One
      // with every task off holds what an agent with none holds and, its
      // owner still holding something of its own, stays as its owner or an
      // admin left it, enabled or not: either may enable it whatever its
      // tasks (`ServiceAccountsService`).
      const none =
        realms === 'none' ||
        !mayHaveAgentRole(roles) ||
        !holds(NOTHING) ||
        !TASKS.some((t) => holds({ tasks: [t], block: false }));
      if (none) after = { ...after, tasks: [] };
      const idle = after.tasks.length === 0;
      // Never more than its owner, a scope its tasks do not explain included,
      // nor a task's or blocking's scope its tasks now on do not need (one
      // whose task went off while the account change after it failed); with
      // every task off, only what an agent with none holds. Never wider than
      // it is: a task's or blocking's scope it does not hold stays off (one
      // whose account change landed and task write did not), the base reads
      // aside. An owner left none of the base reads leaves them on the
      // disabled account, since a service account holds at least one scope:
      // an enable, by a task, its owner or an admin, checks them again.
      // Left nothing of theirs (`left`), it is disabled whatever else, so
      // what it keeps is never used until an enable checks it again
      // (`ServiceAccountsService`).
      const scopesFor = (
        current: ServiceAccountView['scopes'],
        admin: AdminChoices,
      ): { scopes: ServiceAccountPermission[]; left: boolean } => {
        const held = heldOrBase(current);
        const within = (s: ServiceAccountPermission) => allowed(s) && held(s);
        const kept = idle
          ? scopesAfter([], NOTHING, after, within, admin)
          : scopesAfter(
              current.filter(allowed),
              EVERY_TASK,
              after,
              within,
              admin,
            );
        if (kept.length > 0) return { scopes: kept, left: true };
        const base = BASE_SCOPES.filter((s) => !admin.withheld.includes(s));
        const theirs = base.filter(allowed);
        if (theirs.length > 0) return { scopes: theirs, left: true };
        return {
          scopes: base.length > 0 ? base : [...BASE_SCOPES],
          left: false,
        };
      };
      const off = before.tasks.filter((t) => !after.tasks.includes(t));
      const next = scopesFor(live.scopes, now.admin);
      const narrower =
        off.length > 0 ||
        after.block !== before.block ||
        (realms !== null && realms !== 'none') ||
        live.scopes.some((s) => !next.scopes.includes(s)) ||
        ((none || !next.left) && live.enabled);
      if (!narrower) return;
      // The tasks go off first, so an admin's enable in between reads them
      // off (`ServiceAccountsService`); a change of the account that fails
      // after them is narrowed on the next follow.
      await this.db.transaction(async (tx) => {
        for (const task of off) {
          await this.setTask(tx, owner.subject, task, { enabled: false });
        }
        if (after.block !== before.block) {
          await tx
            .update(agentAccounts)
            .set({ blockNodes: after.block, updatedAt: new Date() })
            .where(eq(agentAccounts.ownerSubject, owner.subject));
        }
      });
      let disabled = false;
      await this.accounts.update(
        live.id,
        (current, _paused, admin) => {
          const { scopes, left } = scopesFor(current.scopes, admin);
          const change: UpdateServiceAccountDto = { scopes };
          if (realms && realms !== 'none') Object.assign(change, realms);
          // Guardian's pause, recorded with the disable in the same turn.
          disabled = none || !left;
          if (disabled && current.enabled) change.enabled = false;
          return change;
        },
        actor,
        'agent',
      );
      this.logger.log(
        `${owner.username ?? owner.subject}'s agent followed them down: ${disabled ? 'disabled' : 'narrowed'} by ${actor.username ?? actor.subject}`,
      );
    });
  }

  /**
   * Makes the person's account. Its default name, `agent-<username>`, may be
   * another's already (two usernames can come out the same): then once more
   * with a short suffix.
   */
  private async make(
    who: GuardianPrincipal,
    dto: TurnOnDto,
    after: Wants,
    actor: Actor,
  ) {
    const realms = await this.realms(who, dto);
    const create = (name: string) =>
      this.accounts.create(
        {
          name,
          description: `${who.username ?? who.subject}'s AI agent, linked to guardian over MCP: its tasks set what it holds.`,
          scopes: scopesAfter([], NOTHING, after, ownerMay(who)),
          realmScope: realms.realmScope,
          realmIds: realms.realmIds,
          expiresInDays: EXPIRES_IN_DAYS,
        },
        actor,
      );
    if (dto.name) return create(dto.name);
    const name = defaultName(who);
    try {
      return await create(name);
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const base = name.slice(0, 58).replace(/[._-]+$/, '');
      return create(`${base}-${randomBytes(2).toString('hex')}`);
    }
  }

  /**
   * Links the account to its owner and sets its tasks to `after`, together: a
   * task is on, so it is not paused. `expiresAt`: the end guardian just gave it.
   */
  private async save(
    who: GuardianPrincipal,
    serviceAccountId: string,
    after: Wants,
    expiresAt?: Date,
  ) {
    await this.db.transaction(async (tx) => {
      await this.link(tx, who, serviceAccountId, after.block, false, expiresAt);
      for (const task of TASKS) {
        await this.setTask(tx, who.subject, task, {
          enabled: after.tasks.includes(task),
        });
      }
    });
  }

  /**
   * The realms an agent keeps when its owner may give it only some: those of
   * its realms the owner still operates (every one they operate, for an agent
   * of every realm). Null when nothing changes, `none` when nothing is left.
   */
  private async realmsStill(
    owner: GuardianPrincipal,
    account: ServiceAccountView,
  ): Promise<Narrowed> {
    // A user's: their own nodes. Bounded so, it is never widened.
    if (isUserOnlyRole(owner.roles)) {
      return account.realmScope === 'owned-nodes'
        ? null
        : { ...OWNED_NODES, realmIds: [] };
    }
    const operated = await this.realmAccess.operatedRealmIds(owner);
    if (operated === null) return null;
    // A specific-scoped manager cannot keep an owned-nodes boundary (which
    // would still reach nodes in realms they get 404 on) or widen an
    // own-created boundary to every operated realm. Pause until they re-scope.
    if (
      account.realmScope === 'owned-nodes' ||
      account.realmScope === 'own-created'
    ) {
      return 'none';
    }
    const kept =
      account.realmScope === 'specific'
        ? account.realmIds.filter((id) => operated.includes(id))
        : operated;
    if (kept.length === 0) return 'none';
    if (
      account.realmScope === 'specific' &&
      kept.length === account.realmIds.length
    ) {
      return null;
    }
    return { realmScope: 'specific', realmIds: kept };
  }

  /**
   * The realms a new or re-scoped agent may see: what its owner asked for, all
   * of it theirs. An admin, or a manager of every realm, may give it every realm
   * or some; a manager of some realms gives it only realms they operate.
   */
  private async realms(
    who: GuardianPrincipal,
    dto: TurnOnDto,
  ): Promise<{
    realmScope: 'all' | 'specific' | 'owned-nodes';
    realmIds: string[];
  }> {
    refuseNoAgentRole(who);
    if (isUserOnlyRole(who.roles)) {
      if (dto.realmScope !== undefined) {
        throw new ForbiddenException(
          'Your agent can see only your own nodes, not realms.',
        );
      }
      return { ...OWNED_NODES, realmIds: [] };
    }
    const operated = await this.realmAccess.operatedRealmIds(who);
    if (operated === null) {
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
    const tasks = await this.db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.ownerSubject, row.ownerSubject));
    return toAgent(
      row,
      tasks,
      await this.accounts.findOne(row.serviceAccountId),
    );
  }

  private async link(
    db: Pick<Database, 'insert'>,
    who: GuardianPrincipal,
    serviceAccountId: string,
    blockNodes: boolean,
    /** Whether guardian paused it; left as it is when not given. */
    pausedByTasks?: boolean,
    /** The end guardian just gave its account; left as it is when not given. */
    expiresAt?: Date,
  ) {
    const now = new Date();
    const ownerName = who.username ?? who.subject;
    // A new account (one guardian just gave its end) starts afresh: no admin's
    // choice about the revoked one it replaces carries over.
    const paused = {
      ...(pausedByTasks === undefined ? {} : { pausedByTasks }),
      ...(expiresAt === undefined
        ? {}
        : { expiresAt, withheldScopes: [], grantedScopes: [] }),
    };
    await db
      .insert(agentAccounts)
      .values({
        ownerSubject: who.subject,
        ownerName,
        serviceAccountId,
        blockNodes,
        ...paused,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentAccounts.ownerSubject,
        set: {
          ownerName,
          serviceAccountId,
          blockNodes,
          ...paused,
          updatedAt: now,
        },
      });
  }

  private async setTask(
    db: Pick<Database, 'insert'>,
    ownerSubject: string,
    task: AgentTask,
    change: Partial<TaskSetting>,
  ) {
    const now = new Date();
    await db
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

/**
 * Whether the person may give their agent a scope: one their role holds and
 * hands on (`delegablePermissions`: a manager's reach into PKI, endpoints and
 * the records is theirs alone). What an admin gave it goes back on only then.
 */
const ownerMay = (who: Pick<GuardianPrincipal, 'roles'>) => {
  const held = new Set<string>(delegablePermissions(who.roles));
  return (scope: ServiceAccountPermission): boolean =>
    hasPermission(held, scope);
};

/** Refuses an agent holding anything its owner may not give it. */
function capped(who: GuardianPrincipal, w: Wants) {
  const may = ownerMay(who);
  for (const scope of ownerNeeds(w, may)) {
    if (!may(scope)) {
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

function tasksOn(w: Wants): Record<AgentTask, boolean> {
  return Object.fromEntries(
    TASKS.map((t) => [t, w.tasks.includes(t)]),
  ) as Record<AgentTask, boolean>;
}

function toAgent(
  row: typeof agentAccounts.$inferSelect,
  taskRows: (typeof agentTasks.$inferSelect)[],
  account: ServiceAccountView,
): Agent {
  const tasks = NO_TASKS();
  for (const r of taskRows) {
    tasks[r.task] = { enabled: r.enabled, cadenceMinutes: r.cadenceMinutes };
  }
  return {
    ownerSubject: row.ownerSubject,
    ownerName: row.ownerName,
    account: account.revoked ? null : account,
    blockNodes: row.blockNodes,
    pausedByTasks: row.pausedByTasks,
    redirectUris: row.redirectUris,
    expiresAt: row.expiresAt,
    admin: {
      withheld: row.withheldScopes ?? [],
      granted: row.grantedScopes ?? [],
    },
    tasks,
  };
}

/** A revoked agent shows every task off and blocking off: the next starts from nothing. */
function toView(agent: Agent | null, who: GuardianPrincipal): AgentAccountView {
  return {
    account: agent?.account ?? null,
    tasks: tasksOn(agent?.account ? wants(agent) : NOTHING),
    blockNodes: agent?.account ? agent.blockNodes : false,
    pausedByTasks: agent?.account ? (agent.pausedByTasks ?? false) : false,
    redirectUris: agent?.redirectUris ?? [...DEFAULT_AGENT_REDIRECTS],
    expiryByAdmin: agent?.account
      ? !endIsGuardians(agent, agent.account)
      : false,
    withheld: agent?.account ? [...agent.admin.withheld] : [],
    mayHold: SERVICE_ACCOUNT_PERMISSIONS.filter(ownerMay(who)),
  };
}

function linked(agent: Agent | null): ServiceAccountView {
  if (!agent?.account) throw noAgent();
  return agent.account;
}

const noAgent = () =>
  new NotFoundException('You have no agent linked yet: turn on a task first.');

/** `agent-<username>`, as a service account's name may be. */
function defaultName(who: GuardianPrincipal): string {
  const base = (who.username ?? 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '');
  const name = `agent-${base}`.slice(0, 63).replace(/[._-]+$/, '');
  return SLUG_ID.test(name) ? name : 'agent';
}

/**
 * One whose roles have no agent of their own (an auditor, a user who is one
 * too) neither makes one nor turns an existing one back on.
 */
function refuseNoAgentRole(who: GuardianPrincipal): void {
  if (!mayHaveAgentRole(who.roles)) {
    throw new ForbiddenException(
      'An auditor has no AI agent of their own: it would read as an auditor does.',
    );
  }
}
