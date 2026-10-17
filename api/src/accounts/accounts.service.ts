import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { desc } from 'drizzle-orm';

import { GuardianRole } from '../auth/roles';
import { TokenRevocations } from '../auth/token-revocations';
import { DRIZZLE, type Database } from '../database/database.module';
import { accountEvents, type AccountAction } from '../database/schema';
import type { AccountsConfig } from './accounts.config';
import {
  toAccountEventView,
  type AccountEventView,
  type AccountView,
  type AccountsView,
  type CreateAccountDto,
  type CreatedAccountView,
  type UpdateAccountDto,
} from './accounts.dto';
import {
  KeycloakAdmin,
  type KeycloakRole,
  type KeycloakUser,
} from './keycloak-admin.client';
import { temporaryPassword } from './temporary-password';

/** Whoever is asking, and from where: what every record of a change carries. */
export interface Actor {
  subject: string;
  username?: string;
  sourceAddr: string | null;
}

/** What guardian read about one account, beyond Keycloak's user record. */
interface Inspected {
  /** The highest guardian role held, through composites and groups. */
  role: GuardianRole | null;
  /** The guardian roles mapped to the user directly: what a role change edits. */
  direct: KeycloakRole[];
  federated: boolean;
  protected: string | null;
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
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name);
  private readonly mode: AccountsConfig['mode'];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly keycloak: KeycloakAdmin,
    private readonly revocations: TokenRevocations,
    @Inject(DRIZZLE) private readonly db: Database,
    config: ConfigService,
  ) {
    this.mode = config.getOrThrow<AccountsConfig>('accounts').mode;
  }

  async list(caller: string): Promise<AccountsView> {
    const users = await this.keycloak.listUsers();
    const inspected = await inBatches(users, (user) => this.inspect(user));

    return {
      mode: this.mode,
      accounts: users
        .map((user, i) => toView(user, inspected[i], caller))
        .sort((a, b) => a.username.localeCompare(b.username)),
    };
  }

  async create(
    body: CreateAccountDto,
    actor: Actor,
  ): Promise<CreatedAccountView> {
    this.standaloneOnly('created');

    return this.serial(async () => {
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

      return {
        account: toView(user, await this.inspect(user), actor.subject),
        temporaryPassword: password,
      };
    });
  }

  async update(
    id: string,
    body: UpdateAccountDto,
    actor: Actor,
  ): Promise<AccountView> {
    if (body.role === undefined && body.enabled === undefined) {
      throw new BadRequestException(
        'Say what to change: role, enabled, or both',
      );
    }

    return this.serial(async () => {
      const { user, inspected } = await this.target(id, actor);

      if (body.role !== undefined && body.role !== inspected.role) {
        this.standaloneOnly('re-roled');
        if (inspected.role === GuardianRole.Admin && user.enabled) {
          await this.assertAnotherAdmin(id);
        }
        await this.grant(id, body.role, inspected.direct);
        this.revocations.revoke(id);
        await this.record(actor, 'role-changed', id, user.username, {
          from: inspected.role,
          to: body.role,
        });
      }

      if (body.enabled !== undefined && body.enabled !== user.enabled) {
        if (this.mode === 'brokered' && !inspected.federated) {
          throw new ConflictException(
            `${user.username} is a local account in a brokered deployment -- the break-glass one, ` +
              'most likely -- and is changed in Keycloak itself, deliberately, not here',
          );
        }
        // The role as it now stands: one demoted above needs no second check.
        if (
          !body.enabled &&
          (body.role ?? inspected.role) === GuardianRole.Admin
        ) {
          await this.assertAnotherAdmin(id);
        }
        await this.keycloak.setEnabled(id, body.enabled);
        // Disabled whatever logging out does: the token is refused and the
        // change recorded even if Keycloak fails to end the sessions, and
        // the failure still reaches the admin who asked.
        try {
          if (!body.enabled) await this.keycloak.logout(id);
        } finally {
          if (!body.enabled) this.revocations.revoke(id);
          await this.record(
            actor,
            body.enabled ? 'enabled' : 'disabled',
            id,
            user.username,
            {},
          );
        }
      }

      // What it is now, from what was just written rather than asked again:
      // the one guardian role it was given, and whether it is enabled.
      return toView(
        { ...user, enabled: body.enabled ?? user.enabled },
        {
          ...inspected,
          role: body.role !== undefined ? body.role : inspected.role,
        },
        actor.subject,
      );
    });
  }

  async resetPassword(
    id: string,
    actor: Actor,
  ): Promise<{ temporaryPassword: string }> {
    this.standaloneOnly('given a new password');

    return this.serial(async () => {
      const { user } = await this.target(id, actor);
      const password = temporaryPassword();

      await this.keycloak.setTemporaryPassword(id, password);
      // Whoever held the old one is out, wherever they were signed in -- and
      // their token refused and the reset recorded even if Keycloak fails to
      // end the sessions.
      try {
        await this.keycloak.logout(id);
      } finally {
        this.revocations.revoke(id);
        await this.record(actor, 'password-reset', id, user.username, {});
      }

      return { temporaryPassword: password };
    });
  }

  async remove(id: string, actor: Actor): Promise<void> {
    this.standaloneOnly('deleted');

    await this.serial(async () => {
      const { user, inspected } = await this.target(id, actor);
      if (inspected.role === GuardianRole.Admin && user.enabled) {
        await this.assertAnotherAdmin(id);
      }

      await this.keycloak.deleteUser(id);
      this.revocations.revoke(id);
      await this.record(actor, 'deleted', id, user.username, {
        role: inspected.role,
      });
    });
  }

  /** Ends every session the account has; it signs in again to go on. */
  async signOut(id: string, actor: Actor): Promise<void> {
    await this.serial(async () => {
      const { user } = await this.target(id, actor);

      await this.keycloak.logout(id);
      this.revocations.revoke(id);
      await this.record(actor, 'signed-out', id, user.username, {});
    });
  }

  async events(limit = 100): Promise<AccountEventView[]> {
    const rows = await this.db
      .select()
      .from(accountEvents)
      .orderBy(desc(accountEvents.at))
      .limit(limit);

    return rows.map(toAccountEventView);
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
        'That is your own account. Another admin changes it, so nobody can lock themselves ' +
          'out or promote themselves.',
      );
    }

    const user = await this.keycloak.getUser(id);
    const inspected = await this.inspect(user);
    if (inspected.protected) {
      throw new ConflictException(
        `${user.username} ${inspected.protected}, so guardian leaves it alone. Change it in Keycloak.`,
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
      .filter((name) => !GRANTABLE.has(name) && !IMPLICIT.has(name));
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

    return {
      role: highest(effective.map((role) => role.name)),
      direct: direct.filter((role) => GRANTABLE.has(role.name)),
      federated: federated.length > 0,
      protected: reason,
    };
  }

  /** Makes `role` the account's one guardian role, or leaves it with none. */
  private async grant(
    id: string,
    role: GuardianRole | null,
    direct: KeycloakRole[],
  ): Promise<void> {
    // Keycloak's names are strings; compared as such.
    const name: string | null = role;
    await this.keycloak.removeRealmRoles(
      id,
      direct.filter((held) => held.name !== name),
    );
    if (!name || direct.some((held) => held.name === name)) return;

    // The service account cannot list the realm's roles; the ones it could map
    // to this user, with their ids, it can read.
    const available = await this.keycloak.availableRealmRoles(id);
    const wanted = available.find((candidate) => candidate.name === name);
    if (!wanted) {
      throw new ConflictException(
        `Keycloak offers no ${role} role to map. The realm is missing it; see docs/deployment.md#upgrades.`,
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
    await inBatches(others, async (user) => {
      if (found) return;
      const held = await this.keycloak.effectiveRealmRoles(user.id);
      if (held.some((role) => role.name === ADMIN)) found = true;
    });

    if (!found) {
      throw new ConflictException(
        'That would leave no enabled guardian admin. Make another admin first.',
      );
    }
  }

  private standaloneOnly(what: string): void {
    if (this.mode === 'brokered') {
      throw new ConflictException(
        `Accounts are not ${what} here: in brokered mode the agency identity provider holds them, ` +
          'and its groups grant the roles at every sign-in. Change them there.',
      );
    }
  }

  /**
   * The AU-2 record of a change, in the table and the log. Keycloak has already
   * changed by now, so a record that fails to write is logged loudly and does
   * not fail the request: the change happened either way.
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

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** The roles guardian grants, lowest first. */
const LADDER: GuardianRole[] = [
  GuardianRole.User,
  GuardianRole.Auditor,
  GuardianRole.Manager,
  GuardianRole.Admin,
];

const GRANTABLE = new Set<string>(LADDER);

const ADMIN: string = GuardianRole.Admin;

/** What Keycloak maps to every user by itself, and is no grant of anybody's. */
const IMPLICIT = new Set([
  'default-roles-guardian',
  'offline_access',
  'uma_authorization',
]);

function highest(names: string[]): GuardianRole | null {
  for (let i = LADDER.length - 1; i >= 0; i--) {
    if (names.includes(LADDER[i])) return LADDER[i];
  }
  return null;
}

function toView(
  user: KeycloakUser,
  inspected: Inspected,
  caller: string,
): AccountView {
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
    self: user.id === caller,
  };
}

/** Keycloak calls at once, per listing: Keycloak is shared with every sign-in. */
const CONCURRENCY = 8;

/**
 * `work` over every item, at most `CONCURRENCY` at a time, in order: each worker
 * takes the next item as it finishes one, so a slow call holds up nothing but
 * itself.
 */
async function inBatches<T, R>(
  items: T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker),
  );

  return out;
}
