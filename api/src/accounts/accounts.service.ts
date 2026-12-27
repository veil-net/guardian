import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { Turns } from '../common/turns';
import {
  AgentAccountService,
  GUARDIAN_ACTOR,
  type Owner,
} from '../agent/agent-account.service';
import { KeycloakEventsService } from '../audit/keycloak-events.service';
import { signInFacts, type SignInFacts } from '../audit/sign-in-facts';
import {
  ASSIGNABLE_ROLES,
  type AssignableRole,
  EXTERNAL_AUDITOR,
  GuardianRole,
  highest,
} from '../auth/roles';
import type { Actor } from '../common/actor';
import { inBatches } from '../common/batches';
import { streamCsv, type Transaction } from '../common/csv';
import { CALL_MS } from '../common/keycloak';
import {
  newestFirst,
  rangeWhere,
  toPage,
  type Page,
  type Range,
} from '../common/paging';
import {
  endsAccess,
  revokes,
  TokenRevocations,
} from '../auth/token-revocations';
import { setAccountRealmScope } from '../database/account-scope';
import {
  DRIZZLE,
  lockUntilCommit,
  type Database,
} from '../database/database.module';
import {
  accountEvents,
  accountOnboarding,
  accountRealmScopes,
  nodes,
  realmMembers,
  type AccountAction,
  type AccountRealmScope,
} from '../database/schema';
import type { AccountsConfig } from './accounts.config';
import {
  toAccountEventView,
  type AccountEventView,
  type AccountView,
  type AccountsView,
  type CreateAccountDto,
  type CreatedAccountView,
  type OwnerDirectoryEntry,
  type UpdateAccountDto,
} from './accounts.dto';
import {
  isServiceAccount,
  KeycloakAdmin,
  type KeycloakRole,
  type KeycloakUser,
} from './keycloak-admin.client';
import { temporaryPassword } from './temporary-password';
import { everyHour, type Hourly } from '../common/hourly';

/** What guardian read about one account, beyond Keycloak's user record. */
interface Inspected {
  /** The highest guardian role held, through composites and groups. */
  role: GuardianRole | null;
  /** All effective grantable guardian roles held (for agent scoping). */
  roles: GuardianRole[];
  /** The guardian roles mapped to the user directly: what a role change edits. */
  direct: KeycloakRole[];
  federated: boolean;
  protected: string | null;
  /** Holds guardian-external-auditor, which guardian neither grants nor takes away. */
  externalAuditor: boolean;
}

/** A manager's account record: what was done to the people they answer for, and what they did. */
export interface RecordScope {
  subjects: string[];
  actor: string;
}

/**
 * People and their roles, kept in Keycloak and changed here by admins.
 *
 * **What guardian will and will not touch.** It grants exactly one of the four
 * guardian roles, or none, as a direct realm-role mapping, and nothing else. An
 * account holding anything else -- a client role such as realm-management's, a
 * realm role guardian does not define, a group -- is *protected*: listed, and
 * left alone, because guardian did not grant it and changing the account would
 * be acting on authority it does not understand. Keycloak would let it: the
 * service account's manage-users can reset any user in the realm.
 *
 * **Nobody changes their own account here,** and the last enabled admin cannot
 * be demoted, disabled or deleted. Both guard against the same thing, a
 * deployment nobody can administer, from two directions.
 *
 * **Brokered:** the agency IdP holds the accounts and grants the roles at every
 * sign-in through FORCE-synced mappers, so a role set here would be overwritten
 * at the next one and an account made here would be one the agency's
 * joiner-leaver process never sees. Only disabling a federated account -- an
 * emergency lock the IdP cannot undo -- lifting that lock, and signing one out
 * are allowed there.
 *
 * Every change revokes the holder's current tokens (TokenRevocations), so it
 * applies at their next request, and is recorded in `account_events` with the
 * admin who asked; Keycloak's own admin events name only the service account.
 * Writes run one at a time: the last-admin rule is a read and a write, and two
 * admins demoting each other at once must not both succeed.
 */
@Injectable()
export class AccountsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AccountsService.name);
  private readonly mode: AccountsConfig['mode'];
  /** Every change to an account, one at a time. */
  private readonly changes = new Turns();
  private hourly?: Hourly;

  constructor(
    private readonly keycloak: KeycloakAdmin,
    private readonly revocations: TokenRevocations,
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly records: KeycloakEventsService,
    config: ConfigService,
    /** Each person's AI agent, which follows them down. Always given by Nest; optional for specs that build this by hand. */
    private readonly agents?: AgentAccountService,
  ) {
    this.mode = config.getOrThrow<AccountsConfig>('accounts').mode;
  }

  onApplicationBootstrap(): void {
    this.hourly = everyHour(() => this.followAgents());
  }

  onApplicationShutdown(): void {
    this.hourly?.stop();
  }

  /**
   * Every hour, each person's AI agent brought down to what they hold now in
   * Keycloak, the backstop for a change that did not pass through here: a
   * role the agency IdP granted or took at sign-in (brokered), or one made in
   * Keycloak's own console. A person Keycloak no longer has holds nothing; one
   * it cannot be asked about is left for the next hour, never narrowed on a
   * guess. Answers how many agents were followed.
   */
  async followAgents(): Promise<number> {
    if (!this.agents) return 0;
    let followed = 0;
    let owners: string[];
    try {
      owners = await this.agents.owners();
    } catch (error) {
      this.logger.error(`Could not list the AI agents: ${String(error)}`);
      return 0;
    }
    for (const subject of owners) {
      let owner: { subject: string; username?: string; roles: GuardianRole[] };
      try {
        const { username, roles } = await this.holds(subject);
        owner = { subject, username, roles };
      } catch (error) {
        this.logger.warn(
          `Could not ask Keycloak about ${subject}, whose AI agent waits for the next hour: ${String(error)}`,
        );
        continue;
      }
      try {
        await this.agents.followOwner(owner, GUARDIAN_ACTOR);
        followed++;
      } catch (error) {
        this.logger.error(
          `${owner.username ?? subject}'s AI agent could not follow them: ${String(error)}`,
        );
      }
    }
    return followed;
  }

  /**
   * The roles a person holds now, as Keycloak has them: none once they are
   * disabled or gone. Keycloak being unreachable is thrown, never guessed.
   */
  async rolesOf(subject: string): Promise<GuardianRole[]> {
    return (await this.holds(subject)).roles;
  }

  /**
   * As `rolesOf`, but null once Keycloak no longer has the person at all:
   * a disabled account is still there, and holds nothing.
   */
  async rolesIfThere(subject: string): Promise<GuardianRole[] | null> {
    const held = await this.holds(subject);
    return held.gone ? null : held.roles;
  }

  /**
   * What a person holds now, as Keycloak has it: their role, or nothing once
   * they are disabled or Keycloak no longer has them. Any other failure is
   * thrown: nobody is narrowed on a guess.
   */
  private async holds(
    subject: string,
  ): Promise<{ username?: string; roles: GuardianRole[]; gone?: true }> {
    try {
      const user = await this.keycloak.getUser(subject);
      if (!user.enabled) return { username: user.username, roles: [] };
      const effective = await this.keycloak.effectiveRealmRoles(user.id);
      const roles = effective
        .map((r) => r.name)
        .filter((name): name is GuardianRole => GRANTABLE.has(name));
      return { username: user.username, roles };
    } catch (error) {
      if (error instanceof NotFoundException) return { roles: [], gone: true };
      throw error;
    }
  }

  /**
   * Brings a realm member's AI agent down to what they now hold, after their
   * realms changed (`RealmMembersService`), with the role Keycloak holds for
   * them now: an admin's realms are not a manager's. Keycloak is asked only
   * for a person who has a live agent, in its own turn (`followOwner`), so a
   * member with none is never refused for Keycloak being down.
   */
  async followAgent(
    subject: string,
    username: string,
    actor: Actor,
  ): Promise<void> {
    await this.follow(
      subject,
      username,
      async () => (await this.holds(subject)).roles,
      actor,
      'realm access was changed',
    );
  }

  /**
   * Brings the person's AI agent down to what they now hold, in the same
   * change (`AgentAccountService.followOwner`). Their own change is made by
   * then, so a failure here says that, and how the agent is stopped: by hand,
   * or by the hourly check (`followAgents`), which a retry of a deletion or a
   * removal from a realm, refused as not found, never reaches.
   */
  private async follow(
    subject: string,
    username: string,
    roles: Owner['roles'],
    actor: Actor,
    done = 'account was changed',
  ): Promise<void> {
    if (!this.agents) return;
    try {
      await this.agents.followOwner({ subject, username, roles }, actor);
    } catch (error) {
      this.logger.error(
        `${username}'s AI agent could not follow their change: ${String(error)}`,
      );
      throw new ServiceUnavailableException(
        `${username}'s ${done}, but their AI agent could not follow: disable it on Service accounts, or guardian brings it down within the hour.`,
      );
    }
  }

  async list(
    caller: string,
    only?: ReadonlySet<string>,
  ): Promise<AccountsView> {
    if (only && only.size === 0) {
      return { mode: this.mode, accounts: [] };
    }
    const allUsers = await this.keycloak.listUsers();
    const users = only ? allUsers.filter((u) => only.has(u.id)) : allUsers;
    return {
      mode: this.mode,
      accounts: (await this.views(users, caller)).sort((a, b) =>
        a.username.localeCompare(b.username),
      ),
    };
  }

  /**
   * One account, as the list shows it, read for it alone: a 404 for one that
   * does not exist, and for a service account, which the list leaves out.
   */
  async one(id: string, caller: string): Promise<AccountView> {
    const user = await this.keycloak.getUser(id);
    if (isServiceAccount(user))
      throw new NotFoundException('Account not found.');
    const [view] = await this.views([user], caller);
    return view;
  }

  /**
   * Minimal enabled-person directory for node-ownership assignment (no role or
   * audit metadata). Excludes service accounts, disabled accounts, and
   * `guardian-external-auditor` accounts.
   */
  async owners(
    /**
     * Kept to those it names, by each one's highest role: a manager's own
     * directory, the users they answer for and themselves.
     */
    keep: (id: string, role: GuardianRole | null) => boolean = () => true,
  ): Promise<OwnerDirectoryEntry[]> {
    const users = (await this.keycloak.listUsers()).filter(
      (u) => !isServiceAccount(u) && u.enabled,
    );
    const rolesByUser = await inBatches(users, CONCURRENCY, (u) =>
      this.keycloak.effectiveRealmRoles(u.id),
    );
    return users
      .filter(
        (u, i) =>
          !rolesByUser[i].some((r) => r.name === EXTERNAL_AUDITOR) &&
          keep(u.id, highest(rolesByUser[i].map((r) => r.name))),
      )
      .map((u) => ({
        id: u.id,
        username: u.username,
        firstName: u.firstName ?? '',
        lastName: u.lastName ?? '',
        enabled: u.enabled,
      }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  /**
   * Which of these are users a manager may answer for: whose highest role is
   * user, and no outside auditor. Asked of Keycloak one by one, so a manager's
   * own people cost what they number.
   */
  async usersAmong(ids: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    const rolesByUser = await inBatches(unique, CONCURRENCY, (id) =>
      this.keycloak
        .effectiveRealmRoles(id)
        .catch((error: unknown): KeycloakRole[] => {
          // One deleted since its node was handed on is no one's to answer for.
          if (error instanceof NotFoundException) return [];
          throw error;
        }),
    );
    return new Set(
      unique.filter((_, i) => {
        const names = rolesByUser[i].map((r) => r.name);
        return (
          !names.includes(EXTERNAL_AUDITOR) &&
          highest(names) === GuardianRole.User
        );
      }),
    );
  }

  /** The list's view of each of these accounts: one pipeline for many or one. */
  private async views(
    users: KeycloakUser[],
    caller: string,
  ): Promise<AccountView[]> {
    const ids = users.map((user) => user.id);
    const [inspected, signIns, disables, scopes] = await Promise.all([
      inBatches(users, CONCURRENCY, (user) => this.inspect(user)),
      this.signIns(ids),
      this.disables(users),
      this.realmScopes(ids),
    ]);
    return users.map((user, i) =>
      toView(
        user,
        inspected[i],
        caller,
        signIns,
        disables,
        scopes.get(user.id) ?? 'all',
      ),
    );
  }

  private async realmScopes(
    subjects: string[],
  ): Promise<Map<string, AccountRealmScope>> {
    const map = new Map<string, AccountRealmScope>();
    if (subjects.length === 0) return map;
    const rows = await this.db
      .select({
        subject: accountRealmScopes.subject,
        realmScope: accountRealmScopes.realmScope,
      })
      .from(accountRealmScopes)
      .where(inArray(accountRealmScopes.subject, subjects));
    for (const row of rows) map.set(row.subject, row.realmScope);
    return map;
  }

  /**
   * An account a machine can be handed to, or an audit test: one that exists,
   * is enabled, and is a person rather than a service account. Its username as
   * it is now, for the record. Read-only: naming an owner changes nothing in
   * Keycloak.
   */
  async ownerFor(id: string): Promise<{ subject: string; username: string }> {
    const user = await this.keycloak.getUser(id);
    if (isServiceAccount(user)) {
      throw new BadRequestException(
        `${user.username} is a service account and cannot own a node. Choose a person's account.`,
      );
    }
    if (!user.enabled) {
      throw new ConflictException(
        `${user.username} is disabled. Enable the account first, or choose another.`,
      );
    }
    const roles = await this.keycloak.effectiveRealmRoles(user.id);
    if (roles.some((r) => r.name === EXTERNAL_AUDITOR)) {
      throw new ConflictException(
        `${user.username} is an external auditor and cannot own a node. Choose an internal account.`,
      );
    }

    return { subject: user.id, username: user.username };
  }

  /**
   * Serializes a caller's check-and-mutate sequence on `subject` inside
   * `AccountsService`'s change turn so a concurrent role or scope change
   * (`update`, `remove`, etc.) cannot race between the check and the write.
   */
  withAccountTurn<T>(_subject: string, fn: () => Promise<T>): Promise<T> {
    return this.changes.run(fn);
  }

  /**
   * Direct Keycloak cleanup used when a downstream Postgres transaction fails
   * immediately after `create()` (so rollback never depends on Postgres being
   * reachable). Never throws; logs loudly if Keycloak deletion also fails.
   */
  async rollbackCreatedUser(id: string): Promise<void> {
    try {
      await this.keycloak.deleteUser(id);
    } catch (error) {
      this.logger.error(
        `Rollback failed to delete newly created Keycloak user ${id}: ${(error as Error).message}`,
      );
    }
  }

  async create(
    body: CreateAccountDto,
    actor: Actor,
  ): Promise<CreatedAccountView> {
    this.standaloneOnly('created');

    return this.changes.run(async () => {
      let id: string;
      try {
        id = await this.keycloak.createUser({
          username: body.username,
          firstName: body.firstName,
          lastName: body.lastName,
          ...(body.email ? { email: body.email } : {}),
          // CONFIGURE_TOTP is also the realm's default action; said here so
          // an account made by guardian asks for both whatever the realm says.
          requiredActions: ['CONFIGURE_TOTP', 'UPDATE_PASSWORD'],
        });
      } catch (error) {
        if (error instanceof ConflictException) {
          throw new ConflictException(
            /email/i.test(error.message)
              ? `An account with the email ${body.email} already exists`
              : `An account named ${body.username} already exists`,
          );
        }
        throw error;
      }

      const password = temporaryPassword();
      try {
        await this.keycloak.setTemporaryPassword(id, password);
        if (body.role) await this.grant(id, body.role, []);
      } catch (error) {
        // Half an account -- no password, or no role -- is worse than none.
        await this.keycloak
          .deleteUser(id)
          .catch((cause: unknown) =>
            this.logger.error(
              `Could not remove ${body.username} after failing to finish creating it: ${String(cause)}`,
            ),
          );
        throw error;
      }

      await this.record(actor, 'created', id, body.username, {
        role: body.role,
      });
      const user = await this.keycloak.getUser(id);
      const [inspected, signIns, disables] = await Promise.all([
        this.inspect(user),
        this.signIns([id]),
        this.disables([user]),
      ]);

      return {
        account: toView(user, inspected, actor.subject, signIns, disables),
        temporaryPassword: password,
      };
    });
  }

  async update(
    id: string,
    body: UpdateAccountDto,
    actor: Actor,
    /** The caller's check, run first inside the change's own turn. */
    within?: () => Promise<void>,
  ): Promise<AccountView> {
    if (
      body.role === undefined &&
      body.enabled === undefined &&
      body.realmScope === undefined
    ) {
      throw new BadRequestException(
        'Specify a change: role, enabled, realmScope, or a combination.',
      );
    }

    return this.changes.run(async () => {
      await within?.();
      const { user, inspected } = await this.target(id, actor);

      const currentRole: AssignableRole | null = inspected.role;
      const nextRole = body.role !== undefined ? body.role : currentRole;

      // Validate realmScope and brokered-mode rules BEFORE mutating Keycloak or
      // Postgres so a 400/409 never leaves partial state.
      if (body.realmScope !== undefined && nextRole !== GuardianRole.Manager) {
        throw new BadRequestException(
          'realmScope applies only to guardian-manager accounts.',
        );
      }
      if (
        body.enabled !== undefined &&
        body.enabled !== user.enabled &&
        this.mode === 'brokered' &&
        !inspected.federated
      ) {
        throw new ConflictException(
          `${user.username} is a local account in a brokered deployment (typically ` +
            'the break-glass account) and can only be changed in Keycloak.',
        );
      }

      let appliedRoles = inspected.roles;
      let appliedEnabled = user.enabled;
      let changed = false;
      let threw = false;

      try {
        if (body.role !== undefined && body.role !== currentRole) {
          this.standaloneOnly('assigned roles');
          if (inspected.role === GuardianRole.Admin && user.enabled) {
            await this.assertAnotherAdmin(id);
          }
          const to = body.role;
          await this.change(
            actor,
            'role-changed',
            user,
            { from: currentRole, to },
            () =>
              this.grant(id, to, inspected.direct, (remaining) => {
                changed = true;
                appliedRoles = remaining.map((r) => r.name as GuardianRole);
              }),
          );
          changed = true;
          appliedRoles = to ? [to] : [];
          if (
            currentRole === GuardianRole.Manager &&
            to !== GuardianRole.Manager
          ) {
            await this.clearManagerScope(id, actor);
          }
        }

        // Run Keycloak enable/disable/logout BEFORE committing realmScope or
        // realm_members DB changes so a Keycloak failure leaves DB scope intact.
        if (body.enabled !== undefined && body.enabled !== user.enabled) {
          // The role as it now stands: one demoted above needs no second check.
          if (!body.enabled && nextRole === GuardianRole.Admin) {
            await this.assertAnotherAdmin(id);
          }
          const enabled = body.enabled;
          // Disabled whatever logging out does: the token is refused even if
          // Keycloak fails to end the sessions, and the failure is recorded and
          // still reaches the admin who asked.
          await this.change(
            actor,
            enabled ? 'enabled' : 'disabled',
            user,
            {},
            async () => {
              await this.keycloak.setEnabled(id, enabled);
              changed = true;
              appliedEnabled = enabled;
              if (!enabled) await this.keycloak.logout(id);
            },
          );
        }

        if (body.realmScope !== undefined) {
          const now = new Date();
          const prevScope =
            (await this.realmScopes([id])).get(id) ?? ('all' as const);
          await this.db.transaction(async (tx) => {
            await setAccountRealmScope(tx, id, body.realmScope!, actor, now);
            if (body.realmScope === 'all') {
              // Close active sub-realm allocations when promoting back to all-realms
              // so stale rows never appear on /members or resurrect old access later.
              await tx
                .update(realmMembers)
                .set({
                  removedBySubject: actor.subject,
                  removedByUsername: actor.username,
                  removedAt: now,
                })
                .where(
                  and(
                    eq(realmMembers.subject, id),
                    isNull(realmMembers.removedAt),
                  ),
                );
            }
            if (prevScope !== body.realmScope) {
              await tx.insert(accountEvents).values({
                actorSubject: actor.subject,
                actorUsername: actor.username,
                sourceAddr: actor.sourceAddr,
                action: 'role-changed',
                targetSubject: id,
                targetUsername: user.username,
                details: {
                  outcome: 'done',
                  realmScopeFrom: prevScope,
                  realmScopeTo: body.realmScope,
                },
              });
            }
          });
          if (prevScope !== body.realmScope) {
            changed = true;
            this.revocations.revoke(id);
            this.logger.log(
              `Manager realm scope for ${user.username} changed ${prevScope} -> ${body.realmScope} by ${actor.username ?? actor.subject}`,
            );
          }
        }
      } catch (error) {
        threw = true;
        throw error;
      } finally {
        // Whatever changed, the agent holds no more than the person now does:
        // nothing once they are disabled. Keep all effective roles when role
        // itself did not change (so dual-role Manager+Auditor keeps read).
        const followRoles = appliedEnabled ? appliedRoles : [];
        if (threw) {
          if (changed) {
            await this.follow(id, user.username, followRoles, actor).catch(
              () => undefined,
            );
          }
        } else {
          await this.follow(id, user.username, followRoles, actor);
        }
      }

      const now = { ...user, enabled: body.enabled ?? user.enabled };
      const [scope, signIns, disables] = await Promise.all([
        body.realmScope !== undefined
          ? Promise.resolve(body.realmScope)
          : nextRole === GuardianRole.Manager
            ? this.realmScopes([id]).then((m) => m.get(id) ?? 'all')
            : Promise.resolve('all' as const),
        this.signIns([id]),
        this.disables([now]),
      ]);
      return toView(
        now,
        {
          ...inspected,
          role: nextRole,
          roles: appliedRoles,
        },
        actor.subject,
        signIns,
        disables,
        scope,
      );
    });
  }

  async resetPassword(
    id: string,
    actor: Actor,
    /** The caller's check, run first inside the change's own turn. */
    within?: () => Promise<void>,
  ): Promise<{ temporaryPassword: string }> {
    this.standaloneOnly('given new passwords');

    return this.changes.run(async () => {
      await within?.();
      const { user } = await this.target(id, actor);
      const password = temporaryPassword();

      // Whoever held the old one is out, wherever they were signed in -- and
      // their token refused even if Keycloak fails to end the sessions.
      await this.change(actor, 'password-reset', user, {}, async () => {
        await this.keycloak.setTemporaryPassword(id, password);
        await this.keycloak.logout(id);
      });

      return { temporaryPassword: password };
    });
  }

  async remove(
    id: string,
    actor: Actor,
    /** The caller's check, run first inside the change's own turn. */
    within?: () => Promise<void>,
  ): Promise<void> {
    this.standaloneOnly('deleted');

    await this.changes.run(async () => {
      await within?.();
      const { user, inspected } = await this.target(id, actor);
      if (inspected.role === GuardianRole.Admin && user.enabled) {
        await this.assertAnotherAdmin(id);
      }

      await this.change(
        actor,
        'deleted',
        user,
        { role: inspected.role },
        () => this.keycloak.deleteUser(id),
        // Counted and recorded under the account's lock, which a node's new
        // owner takes too (`holdOwner`): a hand-over that commits first is
        // counted here, and one that waits finds the deletion recorded.
        async (tx) => {
          await lockAccount(tx, id);
          await this.assertOwnsNoMachines(tx, id, user.username);
        },
      );
      let clearError: Error | undefined;
      try {
        try {
          await this.clearManagerScope(id, actor);
        } catch (error) {
          clearError =
            error instanceof Error ? error : new Error(String(error));
          this.logger.error(
            `Could not clear manager scope for deleted account ${user.username}: ${String(error)}`,
          );
        }
        await this.follow(id, user.username, [], actor, 'account was deleted');
      } finally {
        // Its answer to "Connect your AI" goes with it, whatever the agent
        // did. A subject is never reused, so a row left behind asks no one
        // anything: logged, not thrown over what the agent's follow says.
        await this.db
          .delete(accountOnboarding)
          .where(eq(accountOnboarding.subject, id))
          .catch((error: unknown) =>
            this.logger.warn(
              `Could not forget ${user.username}'s answer to "Connect your AI": ${String(error)}`,
            ),
          );
      }
      if (clearError !== undefined) throw clearError;
    });
  }

  private async clearManagerScope(
    subject: string,
    actor: Actor,
  ): Promise<void> {
    await Promise.all([
      this.db
        .delete(accountRealmScopes)
        .where(eq(accountRealmScopes.subject, subject)),
      this.db
        .update(realmMembers)
        .set({
          removedAt: new Date(),
          removedBySubject: actor.subject,
          removedByUsername: actor.username,
        })
        .where(
          and(
            eq(realmMembers.subject, subject),
            isNull(realmMembers.removedAt),
          ),
        ),
    ]);
  }

  /**
   * Refuses to delete an account that still answers for a running machine.
   * Every machine has an owner who is an enabled person (`ownerFor`), and an
   * account deleted from under its machines would leave them answering to
   * nobody, with nothing to say who should. Its machines are handed on first
   * -- a manager's `PATCH /realms/:r/nodes/:id { owner }`, recorded -- and
   * then it goes. A revoked machine keeps its owner as a record, and holds up
   * nothing.
   */
  private async assertOwnsNoMachines(
    tx: Pick<Transaction, 'select'>,
    id: string,
    username: string,
  ): Promise<void> {
    const [{ owned }] = await tx
      .select({ owned: sql<number>`count(*)::int` })
      .from(nodes)
      .where(and(eq(nodes.ownerSubject, id), eq(nodes.status, 'active')));
    if (owned > 0) {
      throw new ConflictException(
        `${username} still owns ${owned === 1 ? 'an active node' : `${owned} active nodes`}. ` +
          'Transfer ownership first (Nodes, Owner), then delete the account.',
      );
    }
  }

  /**
   * Lets in an account Keycloak's brute-force detection has locked out, by
   * clearing its failures. Recorded like any change; it revokes nothing, since
   * it takes nothing away. Allowed in brokered mode too: a lockout is
   * Keycloak's, whoever holds the account.
   */
  async unlock(
    id: string,
    actor: Actor,
    /** The caller's check, run first inside the change's own turn. */
    within?: () => Promise<void>,
  ): Promise<AccountView> {
    return this.changes.run(async () => {
      await within?.();
      const { user, inspected } = await this.target(id, actor);
      await this.change(actor, 'unlocked', user, {}, () =>
        this.keycloak.unlock(id),
      );
      const [scopes, signIns, disables] = await Promise.all([
        this.realmScopes([id]),
        this.signIns([id]),
        this.disables([user]),
      ]);
      return toView(
        user,
        inspected,
        actor.subject,
        signIns,
        disables,
        scopes.get(id) ?? 'all',
      );
    });
  }

  /** Ends every session the account has; it signs in again to go on. */
  async signOut(
    id: string,
    actor: Actor,
    /** The caller's check, run first inside the change's own turn. */
    within?: () => Promise<void>,
  ): Promise<void> {
    await this.changes.run(async () => {
      await within?.();
      const { user } = await this.target(id, actor);

      await this.change(actor, 'signed-out', user, {}, () =>
        this.keycloak.logout(id),
      );
    });
  }

  /** The record over a period, a page at a time, newest first. */
  async events(
    range: Range,
    scope: RecordScope | null = null,
  ): Promise<Page<AccountEventView>> {
    const rows = await this.readEvents(this.db, range, range.limit + 1, scope);
    return toPage(rows, range.limit, toAccountEventView);
  }

  /** The record over a period as CSV, however long; see `streamCsv`. */
  eventsCsv(
    range: Pick<Range, 'from' | 'to'>,
    scope: RecordScope | null = null,
  ): Readable {
    return streamCsv(this.db, {
      header: [
        'at',
        'actor',
        'action',
        'target',
        'outcome',
        'details',
        'source_addr',
      ],
      read: (tx, cursor, limit) =>
        this.readEvents(tx, { ...range, cursor }, limit, scope),
      cells: (row) => {
        const e = toAccountEventView(row);
        return [
          e.at,
          e.actor,
          e.action,
          e.target,
          e.outcome,
          JSON.stringify(e.details),
          e.sourceAddr,
        ];
      },
    });
  }

  private readEvents(
    db: Database | Transaction,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
    scope: RecordScope | null = null,
  ) {
    return db
      .select()
      .from(accountEvents)
      .where(
        and(
          ...rangeWhere(accountEvents.at, accountEvents.id, range),
          scope
            ? or(
                eq(accountEvents.actorSubject, scope.actor),
                scope.subjects.length > 0
                  ? inArray(accountEvents.targetSubject, scope.subjects)
                  : undefined,
              )
            : undefined,
        ),
      )
      .orderBy(...newestFirst(accountEvents.at, accountEvents.id))
      .limit(limit);
  }

  /**
   * Last sign-in and lockout for these accounts, or null when Keycloak's
   * records have never been read here. Keycloak is asked about a lockout only
   * for an account whose last failed sign-in came after its last good one --
   * any other cannot be locked out -- rather than once for every account.
   */
  private async signIns(ids: string[]): Promise<SignInsOf | null> {
    if (!this.records.configured) return null;
    if (!(await this.records.state()).syncedAt) return null;

    const facts = await signInFacts(this.db, ids);
    const suspects = ids.filter((id) => {
      const f = facts.get(id);
      return (
        !!f?.lastFailureAt &&
        (!f.lastSignInAt || f.lastFailureAt > f.lastSignInAt)
      );
    });
    const locked = new Map<string, boolean | null>();
    await inBatches(suspects, CONCURRENCY, async (id) => {
      try {
        locked.set(id, (await this.keycloak.bruteForceStatus(id)).disabled);
      } catch {
        // Unknown, not unlocked: Keycloak did not say.
        locked.set(id, null);
      }
    });
    return { facts, locked };
  }

  /**
   * When and by whom each of these accounts was disabled, for the disabled
   * ones whose latest enable or disable done here is a disable: each one's
   * newest such row of `account_events`, in one read, and none when no
   * account is disabled. One disabled in Keycloak's own console has no row
   * here, and one enabled here since has an `enabled` row: neither is named.
   * Each account's rows newest first are `account_events_target`'s.
   */
  private async disables(
    users: Pick<KeycloakUser, 'id' | 'enabled'>[],
  ): Promise<Map<string, Disable>> {
    const ids = users.filter((user) => !user.enabled).map((user) => user.id);
    if (!ids.length) return new Map();
    const rows = await this.db
      .selectDistinctOn([accountEvents.targetSubject], {
        subject: accountEvents.targetSubject,
        action: accountEvents.action,
        at: accountEvents.at,
        actorSubject: accountEvents.actorSubject,
        actorUsername: accountEvents.actorUsername,
      })
      .from(accountEvents)
      .where(
        and(
          inArray(accountEvents.targetSubject, ids),
          inArray(accountEvents.action, ['disabled', 'enabled']),
          // Settled by Keycloak's answer (`change`): one that failed or never
          // settled did not disable anybody.
          sql`${accountEvents.details}->>'outcome' = 'done'`,
        ),
      )
      .orderBy(
        accountEvents.targetSubject,
        desc(accountEvents.at),
        desc(accountEvents.id),
      );
    return new Map(
      rows
        .filter((row) => row.action === 'disabled')
        .map((row) => [
          row.subject,
          { at: row.at, by: row.actorUsername ?? row.actorSubject },
        ]),
    );
  }

  /**
   * The account an admin is about to change, refused if it is their own or is
   * protected. Everything a write does starts here.
   */
  private async target(
    id: string,
    actor: Actor,
  ): Promise<{ user: KeycloakUser; inspected: Inspected }> {
    if (id === actor.subject) {
      throw new ConflictException(
        'You cannot change your own account. Another admin must make the change, so ' +
          'that no one can lock themselves out or grant themselves a role.',
      );
    }

    const user = await this.keycloak.getUser(id);
    if (isServiceAccount(user)) {
      throw new NotFoundException('Account not found.');
    }
    const inspected = await this.inspect(user);
    if (inspected.protected) {
      throw new ConflictException(
        `${user.username} ${inspected.protected}, so guardian does not manage it. Change it in Keycloak.`,
      );
    }

    return { user, inspected };
  }

  private async inspect(user: KeycloakUser): Promise<Inspected> {
    const [mappings, effective, groups, federated] = await Promise.all([
      this.keycloak.roleMappings(user.id),
      this.keycloak.effectiveRealmRoles(user.id),
      this.keycloak.groups(user.id),
      this.keycloak.federatedIdentities(user.id),
    ]);

    const direct = mappings.realmMappings ?? [];
    const foreign = direct
      .map((role) => role.name)
      .filter(
        (name) =>
          !GRANTABLE.has(name) &&
          !IMPLICIT.has(name) &&
          name !== EXTERNAL_AUDITOR,
      );
    const clientRoles = Object.entries(mappings.clientMappings ?? {}).flatMap(
      ([client, { mappings: roles = [] }]) =>
        roles.map((role) => `${client} ${role.name}`),
    );

    let reason: string | null = null;
    if (clientRoles.length) {
      reason = `holds ${clientRoles.join(', ')} in Keycloak`;
    } else if (foreign.length) {
      reason = `holds the Keycloak realm role ${foreign.join(', ')}`;
    } else if (groups.length) {
      reason = `is in the Keycloak group ${groups.map((g) => g.name).join(', ')}`;
    }

    const effectiveNames = effective.map((role) => role.name);
    return {
      role: highest(effectiveNames),
      roles: effectiveNames.filter((name): name is GuardianRole =>
        GRANTABLE.has(name),
      ),
      direct: direct.filter((role) => GRANTABLE.has(role.name)),
      federated: federated.length > 0,
      protected: reason,
      externalAuditor: effectiveNames.includes(EXTERNAL_AUDITOR),
    };
  }

  /** Makes `role` the account's one guardian role, or leaves it with none. */
  private async grant(
    id: string,
    role: AssignableRole | null,
    direct: KeycloakRole[],
    onRemoved?: (remaining: KeycloakRole[]) => void,
  ): Promise<void> {
    // Keycloak's names are strings; compared as such.
    const name: string | null = role;
    const toRemove = direct.filter((held) => held.name !== name);
    await this.keycloak.removeRealmRoles(id, toRemove);
    if (toRemove.length > 0) {
      onRemoved?.(direct.filter((held) => held.name === name));
    }
    if (!name || direct.some((held) => held.name === name)) return;

    // The service account cannot list the realm's roles; the ones it could map
    // to this user, with their ids, it can read.
    const available = await this.keycloak.availableRealmRoles(id);
    const wanted = available.find((candidate) => candidate.name === name);
    if (!wanted) {
      throw new ConflictException(
        `Keycloak has no ${role} role to assign. The realm is missing it; see docs/deployment.md#upgrades.`,
      );
    }
    await this.keycloak.addRealmRoles(id, [wanted]);
  }

  /** Refuses a change that would leave no enabled admin but `id`. */
  private async assertAnotherAdmin(id: string): Promise<void> {
    const users = await this.keycloak.listUsers();
    const others = users.filter((user) => user.id !== id && user.enabled);
    // Stops at the first other admin found, rather than asking after everyone.
    let found = false;
    await inBatches(others, CONCURRENCY, async (user) => {
      if (found) return;
      const held = await this.keycloak.effectiveRealmRoles(user.id);
      if (held.some((role) => role.name === ADMIN)) found = true;
    });

    if (!found) {
      throw new ConflictException(
        'This would leave no enabled admin. Make another account an admin first.',
      );
    }
  }

  private standaloneOnly(what: string): void {
    if (this.mode === 'brokered') {
      throw new ConflictException(
        `Accounts cannot be ${what} here. In brokered mode the agency identity provider ` +
          'manages accounts, and its groups assign roles at each sign-in. Make the change there.',
      );
    }
  }

  /**
   * Makes a change to an account in Keycloak under its AU-2 record, **written
   * first**.
   *
   * The record is also what `TokenRevocations` reads back at boot, so one lost
   * after the change was made would let a restart forget a revocation: the
   * demoted or disabled holder's token would work again for the rest of its
   * fifteen minutes. So it is written before Keycloak is asked, and a write
   * that fails changes nothing (503). It is written `pending`, and settled
   * once Keycloak has answered: `done`, at the moment Keycloak finished, which
   * is the moment the change took effect; or `failed`, at the moment it was
   * asked, with the error still reaching the admin. One the API never settled
   * -- it stopped while Keycloak was answering -- stays `pending`, which is
   * what it is: asked, outcome unknown.
   *
   * Tokens issued before it are refused (`revokes`) whatever Keycloak
   * answered: a change that failed half way -- a role removed and the new one
   * not added, an account disabled whose sessions did not end -- has still
   * changed something, and a refused token costs its holder one refresh. A
   * change that takes access away (`endsAccess`) refuses them before Keycloak
   * is asked as well, once the record is written, so an old token stops at
   * once however long Keycloak takes to answer.
   */
  private async change<T>(
    actor: Actor,
    action: AccountAction,
    target: Pick<KeycloakUser, 'id' | 'username'>,
    details: Record<string, unknown>,
    act: () => Promise<T>,
    /**
     * Checked in one transaction with the pending record, before it is
     * written: a refusal there writes nothing and is answered as it is.
     */
    claim?: (tx: Transaction) => Promise<void>,
  ): Promise<T> {
    const by = actor.username ?? actor.subject;
    const what = `${by} ${action} ${target.username}`;
    const pending = (db: Pick<Database, 'insert'>) =>
      db
        .insert(accountEvents)
        .values({
          actorSubject: actor.subject,
          actorUsername: actor.username ?? null,
          action,
          targetSubject: target.id,
          targetUsername: target.username,
          details: { ...details, outcome: 'pending' },
          sourceAddr: actor.sourceAddr,
        })
        .returning({ id: accountEvents.id });
    let id: string;
    try {
      [{ id }] = claim
        ? await this.db.transaction(async (tx) => {
            await claim(tx);
            return pending(tx);
          })
        : await pending(this.db);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `Could not record that ${what}, so it was not done: ${String(error)}`,
      );
      throw new ServiceUnavailableException(
        'The change could not be recorded, so it was not made. Try again when ' +
          "guardian's database is available.",
      );
    }

    const settle = async (outcome: 'done' | 'failed') => {
      try {
        await this.db
          .update(accountEvents)
          .set({
            details: { ...details, outcome },
            ...(outcome === 'done' ? { at: new Date() } : {}),
          })
          .where(eq(accountEvents.id, id));
      } catch (error) {
        this.logger.error(
          `Could not record that ${what} was ${outcome}; it reads pending: ${String(error)}`,
        );
      }
    };

    if (endsAccess(action)) this.revocations.revoke(target.id);
    try {
      const result = await act();
      await settle('done');
      this.logger.log(
        `Account ${action}: ${target.username} by ${by} from ${actor.sourceAddr ?? 'unknown'}` +
          (Object.keys(details).length ? ` ${JSON.stringify(details)}` : ''),
      );

      return result;
    } catch (error) {
      await settle('failed');
      this.logger.error(
        `Account ${action} failed: ${target.username} by ${by}: ${String(error)}`,
      );
      throw error;
    } finally {
      if (revokes(action)) this.revocations.revoke(target.id);
    }
  }

  /**
   * The record of an account made here, written once Keycloak has made it,
   * since only then has it a subject to name. Nothing is revoked by a creation,
   * so a record that fails to write is logged loudly and does not fail the
   * request: what it costs is the history, not a token.
   */
  private async record(
    actor: Actor,
    action: AccountAction,
    target: string,
    targetUsername: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const by = actor.username ?? actor.subject;
    this.logger.log(
      `Account ${action}: ${targetUsername} by ${by} from ${actor.sourceAddr ?? 'unknown'}` +
        (Object.keys(details).length ? ` ${JSON.stringify(details)}` : ''),
    );

    try {
      await this.db.insert(accountEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username ?? null,
        action,
        targetSubject: target,
        targetUsername,
        details,
        sourceAddr: actor.sourceAddr,
      });
    } catch (error) {
      this.logger.error(
        `Could not record that ${by} ${action} ${targetUsername}: ${String(error)}`,
      );
    }
  }
}

/**
 * Holds an account until the transaction ends, between its deletion and a
 * node handed to it: `remove` counts its machines and records the deletion
 * under it, and `holdOwner` takes it before a node is given to the account.
 * Two at once wait for each other, and the second sees what the first wrote.
 */
function lockAccount(
  tx: Pick<Transaction, 'execute'>,
  subject: string,
): Promise<void> {
  return lockUntilCommit(tx, `account:${subject}`);
}

/**
 * Holds a node's present owner until the transaction ends (`lockAccount`), so
 * a check of what a node's deletion leaves them runs one at a time. A
 * hand-over holds them through `holdOwner`'s `also`, in order with the new one.
 */
export function holdAccount(
  tx: Pick<Transaction, 'execute'>,
  subject: string,
): Promise<void> {
  return lockAccount(tx, subject);
}

/**
 * How long a deletion recorded `pending` may still be under way: Keycloak's
 * longest answer to the call (`CALL_MS`), and a margin for the record's own
 * writes around it. One older was answered, and its record not settled -- the
 * API stopped, or its database failed under the settle -- so Keycloak alone
 * says whether the account is there, as `ownerFor` asked it.
 */
export const DELETION_UNDER_WAY_MS = CALL_MS + 20_000;

/**
 * Lets a node be given to an account in the caller's transaction, which
 * commits the node's owner: holds the account (`lockAccount`) and refuses one
 * whose deletion is done, or under way -- recorded pending before Keycloak is
 * asked, so one in flight is seen. A deletion that failed left the account,
 * which may own again, and so did one still pending past the longest
 * Keycloak takes to answer (`DELETION_UNDER_WAY_MS`), which would otherwise
 * refuse it for good. `ownerFor` has checked it in Keycloak beforehand.
 */
export async function holdOwner(
  tx: Pick<Transaction, 'execute' | 'select'>,
  owner: { subject: string; username: string | null },
  /**
   * Another account to hold with it (a node's present owner): both are
   * taken in one order, by subject, so two hand-overs the opposite ways
   * never each hold what the other waits for.
   */
  also?: string,
): Promise<void> {
  const held = [...new Set([owner.subject, ...(also ? [also] : [])])].sort();
  for (const subject of held) await lockAccount(tx, subject);
  const deletions = await tx
    .select({
      outcome: sql<string>`${accountEvents.details}->>'outcome'`,
      at: accountEvents.at,
    })
    .from(accountEvents)
    .where(
      and(
        eq(accountEvents.targetSubject, owner.subject),
        eq(accountEvents.action, 'deleted'),
        sql`${accountEvents.details}->>'outcome' in ('pending', 'done')`,
      ),
    );
  const since = Date.now() - DELETION_UNDER_WAY_MS;
  if (deletions.some((d) => d.outcome === 'done' || d.at.getTime() > since)) {
    throw new ConflictException(
      `${owner.username ?? owner.subject} is being deleted, or was. Choose another account.`,
    );
  }
}

/** The roles guardian grants. */
const GRANTABLE = new Set<string>(ASSIGNABLE_ROLES);

const ADMIN: string = GuardianRole.Admin;

/** What Keycloak maps to every user by itself, and is no grant of anybody's. */
const IMPLICIT = new Set([
  'default-roles-guardian',
  'offline_access',
  'uma_authorization',
]);

/** Sign-in facts for a set of accounts, and which of them are locked out. */
interface SignInsOf {
  facts: Map<string, SignInFacts>;
  locked: Map<string, boolean | null>;
}

/** A disable recorded here: when it took effect, and the admin who asked. */
interface Disable {
  at: Date;
  by: string;
}

function toView(
  user: KeycloakUser,
  inspected: Inspected,
  caller: string,
  signIns: SignInsOf | null,
  disables: Map<string, Disable>,
  realmScope: AccountRealmScope = 'all',
): AccountView {
  const last = signIns?.facts.get(user.id)?.lastSignInAt ?? null;
  const disable = user.enabled ? undefined : disables.get(user.id);
  return {
    id: user.id,
    username: user.username,
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? '',
    email: user.email ?? null,
    enabled: user.enabled,
    role: inspected.role,
    createdAt: user.createdTimestamp
      ? new Date(user.createdTimestamp).toISOString()
      : null,
    pending: user.requiredActions ?? [],
    federated: inspected.federated,
    protected: inspected.protected,
    externalAuditor: inspected.externalAuditor,
    realmScope: inspected.role === GuardianRole.Manager ? realmScope : null,
    self: user.id === caller,
    lastSignInAt: last?.toISOString() ?? null,
    lockedOut: signIns ? (signIns.locked.get(user.id) ?? false) : null,
    disabledAt: disable?.at.toISOString() ?? null,
    disabledBy: disable?.by ?? null,
  };
}

/** Keycloak calls at once, per listing: Keycloak is shared with every sign-in. */
const CONCURRENCY = 8;
