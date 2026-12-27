import { randomUUID } from 'node:crypto';

import { getTableName } from 'drizzle-orm';
import { PgDialect, type PgTable } from 'drizzle-orm/pg-core';

import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { KeycloakEventsService } from '../audit/keycloak-events.service';
import { GuardianRole } from '../auth/roles';
import { TokenRevocations } from '../auth/token-revocations';
import type { Database } from '../database/database.module';
import type { Actor } from '../common/actor';
import type {
  AgentAccountService,
  Owner,
} from '../agent/agent-account.service';
import { AccountsService } from './accounts.service';
import type {
  KeycloakAdmin,
  KeycloakRole,
  KeycloakUser,
  NewKeycloakUser,
} from './keycloak-admin.client';

/**
 * Keycloak as the admin API presents it to guardian-accounts: users, their
 * direct realm and client roles, the composites that expand the ladder, groups,
 * and links to an identity provider. Enough to hold the service to its rules
 * without a Keycloak.
 */
class FakeKeycloak {
  readonly users = new Map<
    string,
    {
      user: KeycloakUser;
      realm: Set<string>;
      client: Record<string, string[]>;
      groups: string[];
      federated: boolean;
      password?: string;
    }
  >();
  readonly loggedOut: string[] = [];
  /** Accounts brute-force detection has locked out, and who was asked about. */
  readonly locked = new Set<string>();
  readonly lockAsked: string[] = [];
  failPassword = false;
  /** How many changes Keycloak has been asked to make. */
  calls = 0;

  add(
    username: string,
    opts: {
      realm?: string[];
      client?: Record<string, string[]>;
      groups?: string[];
      federated?: boolean;
      enabled?: boolean;
    } = {},
  ): string {
    const id = randomUUID();
    this.users.set(id, {
      user: { id, username, enabled: opts.enabled ?? true },
      realm: new Set(opts.realm ?? []),
      client: opts.client ?? {},
      groups: opts.groups ?? [],
      federated: opts.federated ?? false,
    });
    return id;
  }

  private entry(id: string) {
    const entry = this.users.get(id);
    if (!entry) throw new NotFoundException('Account not found.');
    return entry;
  }

  listUsers = (): Promise<KeycloakUser[]> =>
    Promise.resolve([...this.users.values()].map((e) => ({ ...e.user })));
  getUser = (id: string): Promise<KeycloakUser> =>
    Promise.resolve({ ...this.entry(id).user });
  roleMappings = (id: string) => {
    const e = this.entry(id);
    const clientMappings = Object.fromEntries(
      Object.entries(e.client).map(([client, roles]) => [
        client,
        { mappings: roles.map(role) },
      ]),
    );
    return Promise.resolve({
      realmMappings: ['default-roles-guardian', ...e.realm].map(role),
      ...(Object.keys(clientMappings).length ? { clientMappings } : {}),
    });
  };
  effectiveRealmRoles = (id: string): Promise<KeycloakRole[]> => {
    const names = new Set<string>(['default-roles-guardian', 'offline_access']);
    for (const name of this.entry(id).realm) {
      for (const expanded of COMPOSITES[name] ?? [name]) names.add(expanded);
    }
    return Promise.resolve([...names].map(role));
  };
  availableRealmRoles = (id: string): Promise<KeycloakRole[]> => {
    const held = this.entry(id).realm;
    return Promise.resolve(
      [...Object.values(GuardianRole), 'offline_access']
        .filter((name) => !held.has(name))
        .map(role),
    );
  };
  groups = (id: string) =>
    Promise.resolve(this.entry(id).groups.map((name) => ({ name })));
  federatedIdentities = (id: string) =>
    Promise.resolve(
      this.entry(id).federated ? [{ identityProvider: 'agency-idp' }] : [],
    );
  createUser = (user: NewKeycloakUser): Promise<string> => {
    if (
      [...this.users.values()].some((e) => e.user.username === user.username)
    ) {
      throw new ConflictException('User exists with same username');
    }
    const id = this.add(user.username);
    Object.assign(this.entry(id).user, {
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      requiredActions: user.requiredActions,
    });
    return Promise.resolve(id);
  };
  setTemporaryPassword = (id: string, value: string): Promise<void> => {
    this.calls++;
    if (this.failPassword) throw new Error('policy refused it');
    this.entry(id).password = value;
    return Promise.resolve();
  };
  addRealmRoles = (id: string, roles: KeycloakRole[]): Promise<void> => {
    this.calls++;
    for (const r of roles) this.entry(id).realm.add(r.name);
    return Promise.resolve();
  };
  removeRealmRoles = (id: string, roles: KeycloakRole[]): Promise<void> => {
    this.calls++;
    for (const r of roles) this.entry(id).realm.delete(r.name);
    return Promise.resolve();
  };
  setEnabled = (id: string, enabled: boolean): Promise<void> => {
    this.calls++;
    this.entry(id).user.enabled = enabled;
    return Promise.resolve();
  };
  /** The next logout fails, as Keycloak restarting would make it. */
  logoutFails = false;
  logout = (id: string): Promise<void> => {
    this.calls++;
    if (this.logoutFails) {
      this.logoutFails = false;
      return Promise.reject(new Error('Keycloak is restarting'));
    }
    this.loggedOut.push(id);
    return Promise.resolve();
  };
  deleteUser = (id: string): Promise<void> => {
    this.calls++;
    this.entry(id);
    this.users.delete(id);
    return Promise.resolve();
  };
  bruteForceStatus = (id: string) => {
    this.lockAsked.push(id);
    return Promise.resolve({
      disabled: this.locked.has(id),
      numFailures: this.locked.has(id) ? 3 : 0,
      lastFailure: 0,
    });
  };
  unlock = (id: string): Promise<void> => {
    this.calls++;
    this.entry(id);
    this.locked.delete(id);
    return Promise.resolve();
  };
}

const role = (name: string): KeycloakRole => ({ id: `role-${name}`, name });

const COMPOSITES: Record<string, string[]> = {
  [GuardianRole.Admin]: Object.values(GuardianRole),
  [GuardianRole.Manager]: [GuardianRole.Manager, GuardianRole.User],
  [GuardianRole.Auditor]: [GuardianRole.Auditor],
  [GuardianRole.User]: [GuardianRole.User],
};

/** Keycloak's records as `keycloak_events` holds them: per subject, the last good and failed sign-in. */
type SignInRows = Record<
  string,
  { last_sign_in: string | null; last_failure: string | null }
>;

function setup(
  mode: 'standalone' | 'brokered' = 'standalone',
  records: { read: boolean; signIns?: SignInRows } = { read: false },
) {
  const keycloak = new FakeKeycloak();
  const recorded: Record<string, unknown>[] = [];
  /** What Keycloak had been asked by the time each record was written. */
  const askedBefore: number[] = [];
  const store = { fails: false };
  /** Running machines each account owns, as `nodes` would count them. */
  const machines: Record<string, number> = {};
  /** How many times the record was read for who disabled whom. */
  const disableReads = { count: 0 };
  /** Per-subject manager realm scopes, as `account_realm_scopes` holds them. */
  const realmScopesStore = new Map<string, 'all' | 'specific'>();
  /** Subjects whose active `realm_members` rows were closed via update(). */
  const closedMemberships: string[] = [];
  /** Each transaction's statements, in order: a lock by its SQL. */
  const transactions: string[][] = [];
  /** Each table a row was deleted from, in order. */
  const deletes: string[] = [];
  /** A table whose delete fails, as if the database went away. */
  const deleteFails: { table: string | null } = { table: null };
  const dialect = new PgDialect();
  const db = {
    transaction: (run: (tx: unknown) => Promise<unknown>) => {
      const steps: string[] = [];
      transactions.push(steps);
      return run({
        execute: (query: Parameters<typeof dialect.sqlToQuery>[0]) => {
          const { sql: text, params } = dialect.sqlToQuery(query);
          steps.push(`${text} ${JSON.stringify(params)}`);
          return Promise.resolve({ rows: [] });
        },
        select: (...args: unknown[]) => {
          steps.push('select');
          return (db.select as (...a: unknown[]) => unknown)(...args);
        },
        insert: (...args: unknown[]) => {
          steps.push('insert');
          return (db.insert as (...a: unknown[]) => unknown)(...args);
        },
        update: (...args: unknown[]) => {
          steps.push('update');
          return (db.update as (...a: unknown[]) => unknown)(...args);
        },
      });
    },
    select: (fields?: Record<string, unknown>) => ({
      from: () => {
        const res = Promise.resolve([]);
        return Object.assign(res, {
          where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => {
            const { params } = dialect.sqlToQuery(cond);
            if (fields && 'realmScope' in fields) {
              return Promise.resolve(
                params
                  .filter(
                    (p): p is string =>
                      typeof p === 'string' && realmScopesStore.has(p),
                  )
                  .map((subject) => ({
                    subject,
                    realmScope: realmScopesStore.get(subject)!,
                  })),
              );
            }
            const asked = params.find(
              (p): p is string => typeof p === 'string' && p in machines,
            );
            return Promise.resolve([{ owned: asked ? machines[asked] : 0 }]);
          },
        });
      },
    }),
    delete: (table: PgTable) => ({
      where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => {
        if (deleteFails.table === getTableName(table)) {
          return Promise.reject(new Error('database is down'));
        }
        deletes.push(getTableName(table));
        for (const p of dialect.sqlToQuery(cond).params) {
          if (typeof p === 'string') realmScopesStore.delete(p);
        }
        return Promise.resolve();
      },
    }),
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        if ('realmScope' in row && typeof row.subject === 'string') {
          const subject = row.subject;
          const scope = row.realmScope as 'all' | 'specific';
          return Object.assign(Promise.resolve(), {
            onConflictDoUpdate: () => {
              realmScopesStore.set(subject, scope);
              return Promise.resolve();
            },
          });
        }
        if (store.fails) {
          const refused = Promise.reject(new Error('database is down'));
          refused.catch(() => undefined);
          return Object.assign(refused, { returning: () => refused });
        }
        const id = randomUUID();
        recorded.push({ ...row, id });
        askedBefore.push(keycloak.calls);
        return Object.assign(Promise.resolve(), {
          returning: () => Promise.resolve([{ id }]),
        });
      },
    }),
    // Each asked-about account's newest enable or disable that Keycloak
    // carried out, as DISTINCT ON reads it: the latest by `at`, and of two at
    // the same instant the one written last.
    selectDistinctOn: () => ({
      from: () => ({
        where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => ({
          orderBy: () => {
            disableReads.count++;
            const { params } = dialect.sqlToQuery(cond);
            const newest = new Map<string, Record<string, unknown>>();
            const rows = recorded
              .map((row, i) => ({ row, i }))
              .filter(
                ({ row }) =>
                  params.includes(row.targetSubject) &&
                  (row.action === 'disabled' || row.action === 'enabled') &&
                  (row.details as { outcome?: string }).outcome === 'done',
              )
              .sort((x, y) => Number(y.row.at) - Number(x.row.at) || y.i - x.i);
            for (const { row } of rows) {
              const subject = row.targetSubject as string;
              if (!newest.has(subject)) {
                newest.set(subject, {
                  subject,
                  action: row.action,
                  at: row.at,
                  actorSubject: row.actorSubject,
                  actorUsername: row.actorUsername,
                });
              }
            }
            return Promise.resolve([...newest.values()]);
          },
        }),
      }),
    }),
    execute: () =>
      Promise.resolve({
        rows: Object.entries(records.signIns ?? {}).map(([subject, r]) => ({
          subject,
          ...r,
        })),
      }),
    // A change settles the one record it began, the newest: they run in turn.
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: (cond?: Parameters<typeof dialect.sqlToQuery>[0]) => {
          if ('removedAt' in patch && cond) {
            for (const p of dialect.sqlToQuery(cond).params) {
              if (typeof p === 'string') closedMemberships.push(p);
            }
            return Promise.resolve();
          }
          if (recorded.at(-1)) Object.assign(recorded.at(-1)!, patch);
          return Promise.resolve();
        },
      }),
    }),
  } as unknown as Database;
  const revocations = new TokenRevocations(db);
  /** The person's AI agent, which follows them down (`AgentAccountService`). */
  const agents = {
    followOwner: jest.fn<Promise<void>, [Owner, Actor]>(() =>
      Promise.resolve(),
    ),
    owners: jest.fn(() => Promise.resolve([] as string[])),
  };
  const service = new AccountsService(
    keycloak as unknown as KeycloakAdmin,
    revocations,
    db,
    {
      configured: records.read,
      state: () =>
        Promise.resolve({
          syncedAt: records.read ? '2026-11-07T10:00:00.000Z' : null,
          error: null,
          failedAt: null,
        }),
    } as unknown as KeycloakEventsService,
    new ConfigService({ accounts: { mode } }),
    agents as unknown as AgentAccountService,
  );

  const adminId = keycloak.add('first-admin', { realm: [GuardianRole.Admin] });
  const actor: Actor = {
    subject: adminId,
    username: 'first-admin',
    sourceAddr: '192.0.2.10',
  };

  return {
    agents,
    keycloak,
    recorded,
    askedBefore,
    machines,
    transactions,
    deletes,
    deleteFails,
    disableReads,
    store,
    revocations,
    service,
    adminId,
    actor,
    realmScopesStore,
    closedMemberships,
  };
}

const POLICY = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[!@#$%^&*\-_=+]).{15,}$/;

describe('AccountsService', () => {
  describe('a person’s AI agent', () => {
    it('comes down to the role they are given, in the same change', async () => {
      const { agents, keycloak, service, actor } = setup();
      const id = keycloak.add('boss', { realm: [GuardianRole.Admin] });
      await service.update(id, { role: GuardianRole.Manager }, actor);
      expect(agents.followOwner).toHaveBeenCalledWith(
        { subject: id, username: 'boss', roles: [GuardianRole.Manager] },
        actor,
      );
    });

    it('is left nothing when they lose every role, are disabled or are deleted', async () => {
      const { agents, keycloak, service, actor } = setup();
      const a = keycloak.add('a', { realm: [GuardianRole.Manager] });
      await service.update(a, { role: null }, actor);
      const b = keycloak.add('b', { realm: [GuardianRole.Manager] });
      await service.update(b, { enabled: false }, actor);
      const c = keycloak.add('c', { realm: [GuardianRole.Manager] });
      await service.remove(c, actor);
      expect(agents.followOwner.mock.calls).toEqual([
        [{ subject: a, username: 'a', roles: [] }, actor],
        [{ subject: b, username: 'b', roles: [] }, actor],
        [{ subject: c, username: 'c', roles: [] }, actor],
      ]);
    });

    it('follows a manager limited to some realms', async () => {
      const { agents, keycloak, service, actor } = setup();
      const id = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      await service.update(id, { realmScope: 'specific' }, actor);
      expect(agents.followOwner).toHaveBeenCalledWith(
        {
          subject: id,
          username: 'mgr',
          roles: [GuardianRole.Manager, GuardianRole.User],
        },
        actor,
      );
    });

    it('follows each owner every hour as Keycloak holds them now, a role the IdP changed included', async () => {
      const { agents, keycloak, service } = setup();
      // Demoted by the agency IdP at sign-in: nothing passed through guardian.
      const demoted = keycloak.add('demoted', {
        realm: [GuardianRole.Manager],
      });
      const dual = keycloak.add('dual', {
        realm: [GuardianRole.Manager, GuardianRole.Auditor],
      });
      const off = keycloak.add('off', {
        realm: [GuardianRole.Admin],
        enabled: false,
      });
      const gone = randomUUID();
      const roleMappings = jest.spyOn(keycloak, 'roleMappings');
      const federated = jest.spyOn(keycloak, 'federatedIdentities');
      const seen: {
        subject: string;
        roles: readonly string[];
        actor: Actor;
      }[] = [];
      agents.followOwner.mockImplementation(async (owner, actor) => {
        const roles =
          typeof owner.roles === 'function' ? await owner.roles() : owner.roles;
        seen.push({ subject: owner.subject, roles, actor });
      });
      agents.owners.mockResolvedValueOnce([demoted, dual, off, gone]);
      await expect(service.followAgents()).resolves.toBe(4);
      const guardian = {
        subject: 'guardian',
        username: 'guardian',
        sourceAddr: null,
      };
      expect(seen).toEqual([
        {
          subject: demoted,
          roles: [GuardianRole.Manager, GuardianRole.User],
          actor: guardian,
        },
        {
          subject: dual,
          roles: [
            GuardianRole.Manager,
            GuardianRole.User,
            GuardianRole.Auditor,
          ],
          actor: guardian,
        },
        { subject: off, roles: [], actor: guardian },
        { subject: gone, roles: [], actor: guardian },
      ]);
      // Skips inspect()'s extra roleMappings/federatedIdentities calls.
      expect(roleMappings).not.toHaveBeenCalled();
      expect(federated).not.toHaveBeenCalled();
    });

    it('narrows no one on a guess when Keycloak cannot be asked, and goes on to the next', async () => {
      const { agents, keycloak, service } = setup();
      const a = keycloak.add('a', { realm: [GuardianRole.Manager] });
      const b = keycloak.add('b', { realm: [GuardianRole.Manager] });
      const getUser = keycloak.getUser;
      keycloak.getUser = (id: string) =>
        id === a ? Promise.reject(new Error('Keycloak is down')) : getUser(id);
      const narrowed: string[] = [];
      agents.followOwner.mockImplementation(async (owner) => {
        if (typeof owner.roles === 'function') await owner.roles();
        narrowed.push(owner.subject);
      });
      agents.owners.mockResolvedValueOnce([a, b]);
      await expect(service.followAgents()).resolves.toBe(1);
      expect(narrowed).toEqual([b]);
    });

    it('passes a lazy roles callback in followAgents() and never queries Keycloak for a revoked agent', async () => {
      const { agents, keycloak, service } = setup();
      const revokedOwner = keycloak.add('revoked', {
        realm: [GuardianRole.Manager],
      });
      const getUser = jest.spyOn(keycloak, 'getUser');
      agents.owners.mockResolvedValueOnce([revokedOwner]);
      // Revoked agent: followOwner returns early without invoking owner.roles().
      agents.followOwner.mockResolvedValueOnce(undefined);

      await expect(service.followAgents()).resolves.toBe(1);
      expect(getUser).not.toHaveBeenCalled();
      expect(agents.followOwner).toHaveBeenCalledWith(
        { subject: revokedOwner, roles: expect.any(Function) as unknown },
        { subject: 'guardian', username: 'guardian', sourceAddr: null },
      );
    });

    it('says so when it could not follow, after the person’s change was made', async () => {
      const { agents, keycloak, service, actor } = setup();
      const id = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      agents.followOwner.mockRejectedValueOnce(new Error('Keycloak is down'));
      await expect(
        service.update(id, { role: GuardianRole.User }, actor),
      ).rejects.toThrow(/AI agent could not follow.*Service accounts/);
      expect([...keycloak.users.get(id)!.realm]).toEqual([GuardianRole.User]);
    });

    it('says a deletion was made, and that guardian tries again within the hour, when the agent could not follow', async () => {
      const { agents, keycloak, service, actor } = setup();
      const id = keycloak.add('gone', { realm: [GuardianRole.Manager] });
      agents.followOwner.mockRejectedValueOnce(new Error('database is down'));
      const refused = service.remove(id, actor);
      await expect(refused).rejects.toThrow(
        /gone's account was deleted, but their AI agent could not follow/,
      );
      await expect(refused).rejects.toThrow(/within the hour/);
      await expect(refused).rejects.not.toThrow(/make the change again/);
    });

    it('forgets a deleted account’s answer to "Connect your AI" when its agent could not follow (R2A-5)', async () => {
      const { agents, keycloak, service, actor, deletes } = setup();
      const id = keycloak.add('gone', { realm: [GuardianRole.User] });
      agents.followOwner.mockRejectedValueOnce(new Error('database is down'));
      await expect(service.remove(id, actor)).rejects.toThrow(
        /could not follow/,
      );
      expect(deletes).toContain('account_onboarding');
    });
  });

  describe('a realm member’s AI agent', () => {
    /** As `AgentAccountService.followOwner` does: the roles are asked for only of a person with a live agent. */
    const live = (agents: ReturnType<typeof setup>['agents']) => {
      const asked: (readonly string[])[] = [];
      agents.followOwner.mockImplementation(async (owner: Owner) => {
        asked.push(
          typeof owner.roles === 'function' ? await owner.roles() : owner.roles,
        );
      });
      return asked;
    };

    it('follows a change of their realms with the role Keycloak holds for them now, an admin’s included', async () => {
      const { agents, keycloak, service, actor } = setup();
      const asked = live(agents);
      // Made admin by the agency IdP while still a member of some realms.
      const id = keycloak.add('promoted', { realm: [GuardianRole.Admin] });
      await service.followAgent(id, 'promoted', actor);
      expect(agents.followOwner).toHaveBeenCalledWith(
        expect.objectContaining({ subject: id, username: 'promoted' }),
        actor,
      );
      expect(asked).toEqual([
        [
          GuardianRole.Admin,
          GuardianRole.Manager,
          GuardianRole.Auditor,
          GuardianRole.User,
        ],
      ]);
    });

    it('asks Keycloak nothing for a person with no agent, so its being down refuses nothing', async () => {
      const { keycloak, service, actor } = setup();
      const id = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      let asked = 0;
      keycloak.getUser = () => {
        asked++;
        return Promise.reject(new Error('Keycloak is down'));
      };
      // No agent: followOwner finds none and never asks for the roles.
      await expect(service.followAgent(id, 'mgr', actor)).resolves.toBe(
        undefined,
      );
      expect(asked).toBe(0);
    });

    it('says the realm change was made when the agent could not follow it, Keycloak unreachable included', async () => {
      const { agents, keycloak, service, actor } = setup();
      const id = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      agents.followOwner.mockRejectedValueOnce(new Error('database is down'));
      await expect(service.followAgent(id, 'mgr', actor)).rejects.toThrow(
        /mgr's realm access was changed, but their AI agent could not follow.*Service accounts.*within the hour/,
      );
      live(agents);
      keycloak.getUser = () => Promise.reject(new Error('Keycloak is down'));
      await expect(
        service.followAgent(id, 'mgr', actor),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(agents.followOwner).toHaveBeenCalledTimes(2);
    });
  });

  describe('creating', () => {
    it('makes an account that must set up a code and a password, with one role', async () => {
      const { keycloak, recorded, service, actor } = setup();

      const created = await service.create(
        {
          username: 'mgr',
          firstName: 'Mo',
          lastName: 'Ger',
          role: GuardianRole.Manager,
        },
        actor,
      );

      expect(created.temporaryPassword).toMatch(POLICY);
      expect(created.account).toMatchObject({
        username: 'mgr',
        role: GuardianRole.Manager,
        pending: ['CONFIGURE_TOTP', 'UPDATE_PASSWORD'],
        protected: null,
        self: false,
      });
      const entry = keycloak.users.get(created.account.id)!;
      expect([...entry.realm]).toEqual([GuardianRole.Manager]);
      expect(entry.password).toBe(created.temporaryPassword);
      // Recorded with the person who asked, and never the password.
      expect(recorded).toEqual([
        expect.objectContaining({
          action: 'created',
          actorUsername: 'first-admin',
          targetUsername: 'mgr',
          details: { role: GuardianRole.Manager },
          sourceAddr: '192.0.2.10',
        }),
      ]);
      expect(JSON.stringify(recorded)).not.toContain(created.temporaryPassword);
    });

    it('says which name is taken', async () => {
      const { service, actor } = setup();

      await expect(
        service.create(
          {
            username: 'first-admin',
            firstName: 'A',
            lastName: 'B',
            role: null,
          },
          actor,
        ),
      ).rejects.toThrow('An account named first-admin already exists');
    });

    it('takes back half an account rather than leave one without a password', async () => {
      const { keycloak, service, actor } = setup();
      keycloak.failPassword = true;

      await expect(
        service.create(
          {
            username: 'half',
            firstName: 'A',
            lastName: 'B',
            role: GuardianRole.User,
          },
          actor,
        ),
      ).rejects.toThrow('policy refused it');
      expect([...keycloak.users.values()].map((e) => e.user.username)).toEqual([
        'first-admin',
      ]);
    });

    it('creates nobody in brokered mode, where the agency IdP holds the accounts', async () => {
      const { service, actor } = setup('brokered');

      await expect(
        service.create(
          { username: 'x1', firstName: 'A', lastName: 'B', role: null },
          actor,
        ),
      ).rejects.toThrow(/agency identity provider/);
    });
  });

  describe('listing', () => {
    it('shows the highest role, marks the caller, and protects what guardian did not grant', async () => {
      const { keycloak, service, adminId } = setup();
      keycloak.add('kc-admin', {
        client: { 'realm-management': ['realm-admin'] },
      });
      keycloak.add('odd-role', { realm: ['some-other-role'] });
      keycloak.add('grouped', { groups: ['ops'] });
      keycloak.add('aud', { realm: [GuardianRole.Auditor] });

      const { mode, accounts } = await service.list(adminId);
      const byName = Object.fromEntries(accounts.map((a) => [a.username, a]));

      expect(mode).toBe('standalone');
      expect(byName['first-admin']).toMatchObject({
        role: GuardianRole.Admin,
        self: true,
        protected: null,
      });
      expect(byName.aud.role).toBe(GuardianRole.Auditor);
      expect(byName['kc-admin'].protected).toBe(
        'holds realm-management realm-admin in Keycloak',
      );
      expect(byName['odd-role'].protected).toMatch(/some-other-role/);
      expect(byName.grouped.protected).toMatch(/group ops/);
    });

    it("says nothing of signing in until Keycloak's records have been read", async () => {
      const { keycloak, service, adminId } = setup();
      const { accounts } = await service.list(adminId);

      expect(accounts[0]).toMatchObject({
        lastSignInAt: null,
        lockedOut: null,
      });
      expect(keycloak.lockAsked).toEqual([]);
    });

    it('gives each last sign-in, and asks Keycloak about a lockout only after a failure', async () => {
      const keycloakIds: Record<string, string> = {};
      const signIns: SignInRows = {};
      const { keycloak, service, adminId } = setup('standalone', {
        read: true,
        signIns,
      });
      for (const name of ['fine', 'failed-then-in', 'locked', 'never']) {
        keycloakIds[name] = keycloak.add(name, { realm: [GuardianRole.User] });
      }
      signIns[keycloakIds.fine] = {
        last_sign_in: '2026-11-06T09:00:00.000Z',
        last_failure: null,
      };
      signIns[keycloakIds['failed-then-in']] = {
        last_sign_in: '2026-11-06T09:05:00.000Z',
        last_failure: '2026-11-06T09:04:00.000Z',
      };
      signIns[keycloakIds.locked] = {
        last_sign_in: '2026-11-01T08:00:00.000Z',
        last_failure: '2026-11-06T09:10:00.000Z',
      };
      keycloak.locked.add(keycloakIds.locked);

      const { accounts } = await service.list(adminId);
      const byName = Object.fromEntries(accounts.map((a) => [a.username, a]));

      expect(byName.fine).toMatchObject({
        lastSignInAt: '2026-11-06T09:00:00.000Z',
        lockedOut: false,
      });
      expect(byName['failed-then-in'].lockedOut).toBe(false);
      expect(byName.locked).toMatchObject({
        lastSignInAt: '2026-11-01T08:00:00.000Z',
        lockedOut: true,
      });
      expect(byName.never).toMatchObject({
        lastSignInAt: null,
        lockedOut: false,
      });
      // One call, not one per account.
      expect(keycloak.lockAsked).toEqual([keycloakIds.locked]);
    });

    it('reads one account as the list shows it, and is a 404 for a service account or nobody', async () => {
      const signIns: SignInRows = {};
      const { keycloak, service, adminId } = setup('standalone', {
        read: true,
        signIns,
      });
      const aud = keycloak.add('aud', {
        realm: [GuardianRole.Auditor],
        enabled: false,
      });
      signIns[aud] = {
        last_sign_in: '2026-11-01T08:00:00.000Z',
        last_failure: '2026-11-06T09:10:00.000Z',
      };
      keycloak.locked.add(aud);
      const robot = keycloak.add('service-account-guardian-accounts');

      const { accounts } = await service.list(adminId);
      expect(await service.one(aud, adminId)).toEqual(
        accounts.find((a) => a.id === aud),
      );
      await expect(service.one(robot, adminId)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.one(randomUUID(), adminId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('unlocking', () => {
    it('lets a locked-out account in, records it, and takes no token away', async () => {
      const { keycloak, recorded, revocations, service, actor } = setup();
      const before = Math.floor(Date.now() / 1000) - 1;
      const id = keycloak.add('locked', { realm: [GuardianRole.User] });
      keycloak.locked.add(id);

      const view = await service.unlock(id, actor);

      expect(keycloak.locked.has(id)).toBe(false);
      expect(view.username).toBe('locked');
      expect(recorded.at(-1)).toMatchObject({
        action: 'unlocked',
        targetSubject: id,
        details: { outcome: 'done' },
      });
      expect(revocations.refuses(id, before)).toBe(false);
    });

    it("leaves the admin's own account, and one guardian did not grant, alone", async () => {
      const { keycloak, service, actor, adminId } = setup();
      const odd = keycloak.add('odd', { realm: ['some-other-role'] });

      await expect(service.unlock(adminId, actor)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.unlock(odd, actor)).rejects.toThrow(
        /does not manage it/,
      );
    });
  });

  describe('who disabled an account, and when', () => {
    /** An enable or disable as `change` leaves it once Keycloak has answered. */
    const done = (
      action: 'disabled' | 'enabled',
      target: string,
      at: string,
      actor: { subject: string; username: string | null },
      outcome: 'done' | 'failed' = 'done',
    ) => ({
      id: randomUUID(),
      at: new Date(at),
      actorSubject: actor.subject,
      actorUsername: actor.username,
      action,
      targetSubject: target,
      targetUsername: 'whoever',
      details: { outcome },
      sourceAddr: null,
    });
    const okafor = { subject: randomUUID(), username: 'r.okafor' };

    it('names the admin and the moment of the latest disable done here, while the account stays disabled', async () => {
      const { keycloak, recorded, service, adminId } = setup();
      const wren = keycloak.add('j.wren', { enabled: false });
      const quiet = keycloak.add('quiet', { enabled: false });
      const tokenless = { subject: randomUUID(), username: null };
      recorded.push(
        done('enabled', wren, '2026-09-01T09:00:00Z', okafor),
        done('disabled', wren, '2026-09-18T07:02:00Z', okafor),
        // Asked later and refused by Keycloak: it disabled nobody.
        done('disabled', wren, '2026-09-20T10:00:00Z', tokenless, 'failed'),
        done('disabled', quiet, '2026-10-02T08:00:00Z', tokenless),
      );

      const { accounts } = await service.list(adminId);
      const byName = Object.fromEntries(accounts.map((a) => [a.username, a]));

      expect(byName['j.wren']).toMatchObject({
        enabled: false,
        disabledAt: '2026-09-18T07:02:00.000Z',
        disabledBy: 'r.okafor',
      });
      // A token with no username: the admin by their subject.
      expect(byName.quiet).toMatchObject({
        disabledAt: '2026-10-02T08:00:00.000Z',
        disabledBy: tokenless.subject,
      });
      expect(byName['first-admin']).toMatchObject({
        disabledAt: null,
        disabledBy: null,
      });
    });

    it('names nobody for an account disabled around guardian, or enabled here since its disable', async () => {
      const { keycloak, recorded, service, adminId } = setup();
      // Disabled in Keycloak's own console: no row here at all.
      keycloak.add('elsewhere', { enabled: false });
      // Disabled and enabled here, then disabled again in Keycloak's console.
      const again = keycloak.add('again', { enabled: false });
      recorded.push(
        done('disabled', again, '2026-09-18T07:02:00Z', okafor),
        done('enabled', again, '2026-09-19T07:02:00Z', okafor),
      );

      const { accounts } = await service.list(adminId);
      for (const name of ['elsewhere', 'again']) {
        expect(accounts.find((a) => a.username === name)).toMatchObject({
          enabled: false,
          disabledAt: null,
          disabledBy: null,
        });
      }
    });

    it('names nobody for an enabled account, and reads nothing when none is disabled', async () => {
      const { keycloak, recorded, disableReads, service, adminId } = setup();
      // Disabled here, then enabled in Keycloak's own console.
      const back = keycloak.add('back');
      recorded.push(done('disabled', back, '2026-09-18T07:02:00Z', okafor));

      const { accounts } = await service.list(adminId);

      expect(accounts.find((a) => a.username === 'back')).toMatchObject({
        enabled: true,
        disabledAt: null,
        disabledBy: null,
      });
      expect(disableReads.count).toBe(0);
    });

    it('answers a disable with who did it and when, and an enable with neither', async () => {
      const { keycloak, service, actor } = setup();
      const id = keycloak.add('aud', { realm: [GuardianRole.Auditor] });
      const before = Date.now();

      const disabled = await service.update(id, { enabled: false }, actor);

      expect(disabled.disabledBy).toBe('first-admin');
      expect(Date.parse(disabled.disabledAt!)).toBeGreaterThanOrEqual(
        before - 1,
      );
      // An answer for the disabled account carries it as well.
      expect(await service.unlock(id, actor)).toMatchObject({
        disabledAt: disabled.disabledAt,
        disabledBy: 'first-admin',
      });

      expect(await service.update(id, { enabled: true }, actor)).toMatchObject({
        enabled: true,
        disabledAt: null,
        disabledBy: null,
      });
    });
  });

  describe('changing a role', () => {
    it('replaces the one guardian role, refuses the old tokens at once, and records both', async () => {
      const { keycloak, recorded, revocations, service, actor } = setup();
      const id = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      const before = Math.floor(Date.now() / 1000) - 5;

      const view = await service.update(
        id,
        { role: GuardianRole.Auditor },
        actor,
      );

      expect(view.role).toBe(GuardianRole.Auditor);
      expect([...keycloak.users.get(id)!.realm]).toEqual([
        GuardianRole.Auditor,
      ]);
      expect(revocations.refuses(id, before)).toBe(true);
      // Still signed in: the refreshed token carries the new role.
      expect(keycloak.loggedOut).toEqual([]);
      expect(recorded.at(-1)).toMatchObject({
        action: 'role-changed',
        details: { from: GuardianRole.Manager, to: GuardianRole.Auditor },
      });
    });

    it('can leave an account with no role', async () => {
      const { keycloak, service, actor } = setup();
      const id = keycloak.add('usr', { realm: [GuardianRole.User] });

      expect((await service.update(id, { role: null }, actor)).role).toBeNull();
      expect(keycloak.users.get(id)!.realm.size).toBe(0);
    });

    it('never lets an admin change their own account', async () => {
      const { service, adminId, actor } = setup();

      for (const change of [
        () => service.update(adminId, { role: GuardianRole.User }, actor),
        () => service.update(adminId, { enabled: false }, actor),
        () => service.resetPassword(adminId, actor),
        () => service.remove(adminId, actor),
      ]) {
        await expect(change()).rejects.toThrow(/your own account/);
      }
    });

    it('leaves a protected account alone', async () => {
      const { keycloak, service, actor } = setup();
      const id = keycloak.add('kc-admin', {
        client: { 'realm-management': ['realm-admin'] },
      });

      await expect(service.resetPassword(id, actor)).rejects.toThrow(
        /realm-admin in Keycloak, so guardian does not manage it/,
      );
      expect(keycloak.users.get(id)!.password).toBeUndefined();
    });

    it('keeps one enabled admin, even when two admins demote each other at once', async () => {
      const { keycloak, service, adminId, actor } = setup();
      const other = keycloak.add('second-admin', {
        realm: [GuardianRole.Admin],
      });
      const otherActor: Actor = {
        subject: other,
        username: 'second-admin',
        sourceAddr: null,
      };

      const results = await Promise.allSettled([
        service.update(other, { role: GuardianRole.User }, actor),
        service.update(adminId, { role: GuardianRole.User }, otherActor),
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
      expect([...keycloak.users.get(adminId)!.realm]).toEqual([
        GuardianRole.Admin,
      ]);
    });
  });

  describe('disabling, resetting and deleting', () => {
    it('disabling signs the person out and refuses their tokens', async () => {
      const { keycloak, revocations, service, actor } = setup();
      const id = keycloak.add('aud', { realm: [GuardianRole.Auditor] });

      const view = await service.update(id, { enabled: false }, actor);

      expect(view.enabled).toBe(false);
      expect(keycloak.loggedOut).toEqual([id]);
      expect(revocations.refuses(id, Math.floor(Date.now() / 1000) - 1)).toBe(
        true,
      );
    });

    it('refuses an old token before Keycloak is asked to take access away, and a role change only after', async () => {
      const { keycloak, revocations, service, actor } = setup();
      const before = Math.floor(Date.now() / 1000) - 1;
      const refusedWhenAsked: Record<string, boolean> = {};
      const asked = (what: string, id: string) =>
        (refusedWhenAsked[what] ??= revocations.refuses(id, before));
      const { setEnabled, setTemporaryPassword, deleteUser, logout } = keycloak;
      const { removeRealmRoles } = keycloak;
      keycloak.setEnabled = (id, enabled) => {
        asked('disabled', id);
        return setEnabled(id, enabled);
      };
      keycloak.setTemporaryPassword = (id, value) => {
        asked('password-reset', id);
        return setTemporaryPassword(id, value);
      };
      keycloak.deleteUser = (id) => {
        asked('deleted', id);
        return deleteUser(id);
      };
      keycloak.logout = (id) => {
        asked('logout', id);
        return logout(id);
      };
      keycloak.removeRealmRoles = (id, roles) => {
        asked('role-changed', id);
        return removeRealmRoles(id, roles);
      };

      const disabled = keycloak.add('aud', { realm: [GuardianRole.Auditor] });
      const reset = keycloak.add('usr', { realm: [GuardianRole.User] });
      const deleted = keycloak.add('old', { realm: [GuardianRole.User] });
      const signedOut = keycloak.add('away', { realm: [GuardianRole.User] });
      const reroled = keycloak.add('mgr', { realm: [GuardianRole.Manager] });

      await service.update(disabled, { enabled: false }, actor);
      await service.resetPassword(reset, actor);
      await service.remove(deleted, actor);
      delete refusedWhenAsked.logout;
      await service.signOut(signedOut, actor);
      await service.update(reroled, { role: GuardianRole.User }, actor);

      expect(refusedWhenAsked).toEqual({
        disabled: true,
        'password-reset': true,
        deleted: true,
        logout: true,
        'role-changed': false,
      });
      expect(revocations.refuses(reroled, before)).toBe(true);
    });

    it('refuses the token and records the change even when ending the sessions fails', async () => {
      const { keycloak, recorded, revocations, service, actor } = setup();
      const before = Math.floor(Date.now() / 1000) - 1;
      const disabled = keycloak.add('aud', { realm: [GuardianRole.Auditor] });
      const reset = keycloak.add('mgr', { realm: [GuardianRole.Manager] });

      keycloak.logoutFails = true;
      await expect(
        service.update(disabled, { enabled: false }, actor),
      ).rejects.toThrow(/restarting/);
      expect(revocations.refuses(disabled, before)).toBe(true);
      expect(recorded.at(-1)).toMatchObject({
        action: 'disabled',
        details: { outcome: 'failed' },
      });

      keycloak.logoutFails = true;
      await expect(service.resetPassword(reset, actor)).rejects.toThrow(
        /restarting/,
      );
      expect(revocations.refuses(reset, before)).toBe(true);
      expect(recorded.at(-1)).toMatchObject({
        action: 'password-reset',
        details: { outcome: 'failed' },
      });
    });

    /**
     * The record is what TokenRevocations reads back at boot. Written after
     * the change, a write that failed lost the revocation at the next restart;
     * so it is written first, and settled once Keycloak has answered.
     */
    it('writes the record before Keycloak is asked, and settles it done', async () => {
      const { keycloak, recorded, askedBefore, service, actor } = setup();
      const id = keycloak.add('aud', { realm: [GuardianRole.Auditor] });
      const asked = keycloak.calls;

      await service.update(id, { role: GuardianRole.Manager }, actor);

      expect(askedBefore.at(-1)).toBe(asked);
      expect(keycloak.calls).toBeGreaterThan(asked);
      expect(recorded.at(-1)).toMatchObject({
        action: 'role-changed',
        details: {
          from: GuardianRole.Auditor,
          to: GuardianRole.Manager,
          outcome: 'done',
        },
      });
      // Moved to when Keycloak finished: the moment the change took effect.
      expect(recorded.at(-1)!.at).toBeInstanceOf(Date);
    });

    it('changes nothing, in Keycloak or in tokens, when the record cannot be written', async () => {
      const { keycloak, store, revocations, service, actor } = setup();
      const before = Math.floor(Date.now() / 1000) - 1;
      const id = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      const asked = keycloak.calls;
      store.fails = true;

      for (const attempt of [
        () => service.update(id, { role: GuardianRole.User }, actor),
        () => service.update(id, { enabled: false }, actor),
        () => service.resetPassword(id, actor),
        () => service.signOut(id, actor),
        () => service.remove(id, actor),
      ]) {
        await expect(attempt()).rejects.toThrow(/could not be recorded/);
      }

      expect(keycloak.calls).toBe(asked);
      expect([...keycloak.users.get(id)!.realm]).toEqual([
        GuardianRole.Manager,
      ]);
      expect(keycloak.users.get(id)!.user.enabled).toBe(true);
      expect(revocations.refuses(id, before)).toBe(false);
    });

    it('a reset answers a fresh temporary password and signs the person out', async () => {
      const { keycloak, recorded, service, actor } = setup();
      const id = keycloak.add('usr', { realm: [GuardianRole.User] });

      const { temporaryPassword } = await service.resetPassword(id, actor);

      expect(temporaryPassword).toMatch(POLICY);
      expect(keycloak.users.get(id)!.password).toBe(temporaryPassword);
      expect(keycloak.loggedOut).toEqual([id]);
      expect(recorded.at(-1)).toMatchObject({
        action: 'password-reset',
        details: {},
      });
    });

    it('deletes an account, another admin included while the one asking remains', async () => {
      const { keycloak, service, actor, adminId } = setup();
      const usr = keycloak.add('usr', { realm: [GuardianRole.User] });

      await service.remove(usr, actor);
      expect(keycloak.users.has(usr)).toBe(false);

      const other = keycloak.add('second-admin', {
        realm: [GuardianRole.Admin],
      });
      await service.remove(other, actor);
      expect(keycloak.users.has(other)).toBe(false);
      expect(keycloak.users.has(adminId)).toBe(true);
    });

    it('runs its caller’s check inside the change’s own turn, changing nothing when it refuses (S8)', async () => {
      const { keycloak, service, actor, recorded } = setup();
      const usr = keycloak.add('usr', { realm: [GuardianRole.User] });
      const refuse = () => Promise.reject(new Error('not theirs'));
      for (const change of [
        () => service.update(usr, { enabled: false }, actor, refuse),
        () => service.unlock(usr, actor, refuse),
        () => service.resetPassword(usr, actor, refuse),
        () => service.signOut(usr, actor, refuse),
        () => service.remove(usr, actor, refuse),
      ]) {
        await expect(change()).rejects.toThrow('not theirs');
      }
      expect(keycloak.users.get(usr)!.user.enabled).toBe(true);
      expect(keycloak.users.has(usr)).toBe(true);
      expect(recorded).toHaveLength(0);
    });

    it('holds the turn through its caller’s check, so no other change runs between the check and its own (S8, R2A-7)', async () => {
      const { keycloak, service, actor } = setup();
      const a = keycloak.add('a', { realm: [GuardianRole.User] });
      const b = keycloak.add('b', { realm: [GuardianRole.User] });
      const order: string[] = [];
      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      const first = service.unlock(a, actor, async () => {
        order.push('first checks');
        await gate;
        order.push('first checked');
      });
      const second = service.signOut(b, actor, () => {
        order.push('second checks');
        return Promise.resolve();
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(order).toEqual(['first checks']);
      release();
      await Promise.all([first, second]);
      expect(order).toEqual(['first checks', 'first checked', 'second checks']);
    });

    it('forgets whether a deleted account answered "Connect your AI" (S19)', async () => {
      const { keycloak, service, actor, deletes } = setup();
      const usr = keycloak.add('usr', { realm: [GuardianRole.User] });
      await service.remove(usr, actor);
      expect(deletes).toContain('account_onboarding');
    });

    it('has the agent follow a deleted account even when its answer to "Connect your AI" cannot be forgotten (R2A-5)', async () => {
      const { agents, keycloak, service, actor, deleteFails } = setup();
      const usr = keycloak.add('usr', { realm: [GuardianRole.User] });
      deleteFails.table = 'account_onboarding';
      await service.remove(usr, actor);
      expect(keycloak.users.has(usr)).toBe(false);
      expect(agents.followOwner).toHaveBeenCalledWith(
        expect.objectContaining({ subject: usr }),
        expect.anything(),
      );
    });

    it('refuses to delete an account that still owns an active node, until it is handed on', async () => {
      const { keycloak, service, actor, recorded, machines } = setup();
      const mgr = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      machines[mgr] = 2;

      await expect(service.remove(mgr, actor)).rejects.toThrow(
        new ConflictException(
          'mgr still owns 2 active nodes. Transfer ownership first (Nodes, Owner), then delete the account.',
        ),
      );
      expect(keycloak.users.has(mgr)).toBe(true);
      expect(recorded).toHaveLength(0);

      machines[mgr] = 0;
      await service.remove(mgr, actor);
      expect(keycloak.users.has(mgr)).toBe(false);
    });

    it('holds the account while it counts its machines and records the deletion, before Keycloak is asked', async () => {
      // The lock a node's new owner takes (`holdOwner`): a hand-over to this
      // account either commits before the count, which then sees the node, or
      // waits and finds the deletion recorded.
      const { keycloak, service, actor, transactions, askedBefore } = setup();
      const mgr = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      const asked = keycloak.calls;

      await service.remove(mgr, actor);

      expect(transactions).toEqual([
        [
          `select pg_advisory_xact_lock(hashtext($1)) ${JSON.stringify([`account:${mgr}`])}`,
          'select',
          'insert',
        ],
      ]);
      expect(askedBefore).toEqual([asked]);
      expect(keycloak.users.has(mgr)).toBe(false);
    });

    it('in brokered mode, locks a federated account and nothing else', async () => {
      const { keycloak, service, actor } = setup('brokered');
      const agency = keycloak.add('agency-person', {
        realm: [GuardianRole.User],
        federated: true,
      });
      const breakGlass = keycloak.add('break-glass', {
        realm: [GuardianRole.User],
      });

      expect(
        (await service.update(agency, { enabled: false }, actor)).enabled,
      ).toBe(false);
      await expect(
        service.update(breakGlass, { enabled: false }, actor),
      ).rejects.toThrow(/local account in a brokered deployment/);
      await expect(
        service.update(agency, { role: GuardianRole.Admin }, actor),
      ).rejects.toThrow(/agency identity provider/);
    });

    it('owners() excludes disabled accounts, service accounts, and external auditors', async () => {
      const { keycloak, service } = setup();
      const usr = keycloak.add('usr-active', { realm: [GuardianRole.User] });
      keycloak.add('usr-disabled', {
        realm: [GuardianRole.User],
        enabled: false,
      });
      keycloak.add('service-account-guardian-sa-1', {
        realm: ['guardian-service-account'],
      });
      keycloak.add('ext-aud', { realm: ['guardian-external-auditor'] });

      const list = await service.owners();
      expect(list.map((o) => o.username)).toEqual([
        'first-admin',
        'usr-active',
      ]);
      expect(list.find((o) => o.id === usr)?.enabled).toBe(true);
    });

    it('ownerFor() refuses an external auditor', async () => {
      const { keycloak, service } = setup();
      const ext = keycloak.add('ext-aud', {
        realm: ['guardian-external-auditor'],
      });

      await expect(service.ownerFor(ext)).rejects.toThrow(ConflictException);
    });

    it('update() validates realmScope before mutating Keycloak', async () => {
      const { keycloak, service, actor } = setup();
      const mgr = keycloak.add('mgr', { realm: [GuardianRole.Manager] });
      const beforeCalls = keycloak.calls;

      await expect(
        service.update(
          mgr,
          { role: GuardianRole.User, realmScope: 'specific' },
          actor,
        ),
      ).rejects.toThrow(/realmScope applies only to guardian-manager/);

      expect(keycloak.calls).toBe(beforeCalls);
      expect([...keycloak.users.get(mgr)!.realm]).toEqual([
        GuardianRole.Manager,
      ]);
    });

    it('update() closes active sub-realm allocations, revokes tokens, and audits when switching specific -> all', async () => {
      const {
        keycloak,
        service,
        actor,
        realmScopesStore,
        closedMemberships,
        recorded,
        revocations,
      } = setup();
      const mgr = keycloak.add('scoped-mgr', { realm: [GuardianRole.Manager] });
      realmScopesStore.set(mgr, 'specific');
      const before = Math.floor(Date.now() / 1000) - 5;

      const updated = await service.update(mgr, { realmScope: 'all' }, actor);

      expect(updated.realmScope).toBe('all');
      expect(realmScopesStore.get(mgr)).toBe('all');
      expect(closedMemberships).toContain(mgr);
      expect(revocations.refuses(mgr, before)).toBe(true);
      expect(recorded.at(-1)).toMatchObject({
        action: 'role-changed',
        targetSubject: mgr,
        details: {
          outcome: 'done',
          realmScopeFrom: 'specific',
          realmScopeTo: 'all',
        },
      });
    });

    it('unlock() preserves realmScope in the returned AccountView', async () => {
      const { keycloak, service, actor, realmScopesStore } = setup();
      const mgr = keycloak.add('scoped-mgr', { realm: [GuardianRole.Manager] });
      realmScopesStore.set(mgr, 'specific');
      keycloak.locked.add(mgr);

      const view = await service.unlock(mgr, actor);
      expect(view.realmScope).toBe('specific');
    });

    it('preserves all effective guardian roles (Manager+Auditor) in followOwner when only realmScope changes', async () => {
      const { keycloak, service, actor, realmScopesStore, agents } = setup();
      const dual = keycloak.add('dual-mgr-aud', {
        realm: [GuardianRole.Manager, GuardianRole.Auditor],
      });
      realmScopesStore.set(dual, 'all');

      await service.update(dual, { realmScope: 'specific' }, actor);

      expect(agents.followOwner).toHaveBeenCalledTimes(1);
      const [ownerArg] = agents.followOwner.mock.calls[0] as unknown as [Owner];
      expect(ownerArg.roles).toEqual(
        expect.arrayContaining([GuardianRole.Manager, GuardianRole.Auditor]),
      );
    });

    it('runs Keycloak setEnabled before committing realmScope/realm_members DB changes', async () => {
      const { keycloak, service, actor, realmScopesStore } = setup();
      const mgr = keycloak.add('scoped-mgr', { realm: [GuardianRole.Manager] });
      realmScopesStore.set(mgr, 'specific');
      jest
        .spyOn(keycloak, 'setEnabled')
        .mockRejectedValueOnce(new Error('Keycloak down'));

      await expect(
        service.update(mgr, { enabled: false, realmScope: 'all' }, actor),
      ).rejects.toThrow('Keycloak down');
      expect(realmScopesStore.get(mgr)).toBe('specific');
    });

    it('still calls follow() when role changed and a follow-up step fails in update()', async () => {
      const { keycloak, service, actor, agents } = setup();
      const mgr = keycloak.add('mgr-fail', { realm: [GuardianRole.Manager] });
      jest
        .spyOn(keycloak, 'setEnabled')
        .mockRejectedValueOnce(new Error('Keycloak down'));

      await expect(
        service.update(mgr, { role: GuardianRole.User, enabled: false }, actor),
      ).rejects.toThrow('Keycloak down');
      expect(agents.followOwner).toHaveBeenCalledTimes(1);
    });

    it('still calls follow() and deletes accountOnboarding when clearManagerScope fails in remove()', async () => {
      const { keycloak, service, actor, agents } = setup();
      const mgr = keycloak.add('mgr-del', { realm: [GuardianRole.Manager] });
      const db = (service as unknown as { db: Database }).db;
      const origDelete = db.delete.bind(db) as Database['delete'];
      const deletedTables: unknown[] = [];
      jest.spyOn(db, 'delete').mockImplementation(((table: PgTable) => {
        const name = getTableName(table);
        deletedTables.push(name);
        if (name === 'account_realm_scopes') {
          return { where: () => Promise.reject(new Error('db blip')) };
        }
        return origDelete(table);
      }) as Database['delete']);

      await expect(service.remove(mgr, actor)).rejects.toThrow('db blip');
      expect(agents.followOwner).toHaveBeenCalledTimes(1);
      expect(deletedTables).toContain('account_onboarding');
    });

    it('still calls follow() with roles: [] when setEnabled succeeds and logout fails (single and compound update)', async () => {
      const { keycloak, service, actor, agents } = setup();
      const single = keycloak.add('mgr-single', {
        realm: [GuardianRole.Manager],
      });
      keycloak.logoutFails = true;
      await expect(
        service.update(single, { enabled: false }, actor),
      ).rejects.toThrow(/restarting/);
      expect(agents.followOwner).toHaveBeenCalledWith(
        { subject: single, username: 'mgr-single', roles: [] },
        actor,
      );

      agents.followOwner.mockClear();
      const compound = keycloak.add('mgr-compound', {
        realm: [GuardianRole.Manager],
      });
      keycloak.logoutFails = true;
      await expect(
        service.update(
          compound,
          { role: GuardianRole.User, enabled: false },
          actor,
        ),
      ).rejects.toThrow(/restarting/);
      expect(agents.followOwner).toHaveBeenCalledWith(
        { subject: compound, username: 'mgr-compound', roles: [] },
        actor,
      );
    });

    it('still calls follow() with partial role removal when removeRealmRoles succeeds before a later grant step fails', async () => {
      const { keycloak, service, actor, agents } = setup();
      const mgr = keycloak.add('mgr-partial', {
        realm: [GuardianRole.Manager],
      });
      jest
        .spyOn(keycloak, 'addRealmRoles')
        .mockRejectedValueOnce(new Error('add role failed'));

      await expect(
        service.update(mgr, { role: GuardianRole.User }, actor),
      ).rejects.toThrow('add role failed');
      expect(agents.followOwner).toHaveBeenCalledWith(
        { subject: mgr, username: 'mgr-partial', roles: [] },
        actor,
      );
    });

    it('logs clearError when both clearManagerScope and follow() fail in remove()', async () => {
      const { keycloak, service, actor, agents } = setup();
      const mgr = keycloak.add('mgr-dual-fail', {
        realm: [GuardianRole.Manager],
      });
      const db = (service as unknown as { db: Database }).db;
      const origDelete = db.delete.bind(db) as Database['delete'];
      jest.spyOn(db, 'delete').mockImplementation(((table: PgTable) => {
        if (getTableName(table) === 'account_realm_scopes') {
          return { where: () => Promise.reject(new Error('scope clear boom')) };
        }
        return origDelete(table);
      }) as Database['delete']);
      const logError = jest
        .spyOn(
          (service as unknown as { logger: { error: (m: string) => void } })
            .logger,
          'error',
        )
        .mockImplementation(() => undefined);
      agents.followOwner.mockRejectedValueOnce(new Error('follow boom'));

      await expect(service.remove(mgr, actor)).rejects.toThrow(
        /AI agent could not follow/,
      );
      expect(logError).toHaveBeenCalledWith(
        expect.stringContaining('scope clear boom'),
      );
    });
  });
});
