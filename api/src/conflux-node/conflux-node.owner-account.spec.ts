import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { PgDialect } from 'drizzle-orm/pg-core';

import type { AccountsService } from '../accounts/accounts.service';
import type { AnchorClient } from '../anchor/anchor.client';
import { HUMAN_ONLY_KEY, REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import {
  accountEvents,
  nodes as nodesTable,
  realms as realmsTable,
} from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import type { CollectorCredentials } from './conflux-node.collector';
import { ConfluxNodeController } from './conflux-node.controller';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * A manager makes a user together with the node they will own, and hands a
 * node only to a user they answer for, or keeps it: no user they make or
 * give a node to is one their People list would not show.
 */
describe('a node’s owner, as a manager gives it', () => {
  const REALM = '6f1c2a5e-0000-4000-8000-0000000000aa';
  const NODE_ID = '6f1c2a5e-0000-4000-8000-000000000001';
  const NODE = {
    id: NODE_ID,
    realmId: REALM,
    name: 'bench-4',
    anchorId: 'anchornode',
    status: 'active',
    ownerSubject: 'sub-mgr',
    ownerUsername: 'mo',
    issuedAt: new Date('2026-12-01T00:00:00Z'),
    notAfter: new Date('2027-03-01T00:00:00Z'),
  };
  const ADMIN: GuardianPrincipal = {
    subject: 'sub-admin',
    roles: [
      GuardianRole.Admin,
      GuardianRole.Manager,
      GuardianRole.Auditor,
      GuardianRole.User,
    ],
  };
  const MANAGER: GuardianPrincipal = {
    subject: 'sub-mgr',
    username: 'mo',
    roles: [GuardianRole.Manager, GuardianRole.User],
  };
  const ACTOR = { subject: 'sub-mgr', username: 'mo', sourceAddr: null };
  const MADE = {
    account: { id: 'sub-new', username: 'j.okafor' },
    temporaryPassword: 'tmp',
  };
  const ROLES: Record<string, GuardianRole[]> = {
    'sub-user-1': [GuardianRole.User],
    'sub-user-2': [GuardianRole.User],
    'sub-mgr-2': [GuardianRole.Manager],
    'sub-mgr': [GuardianRole.Manager],
  };

  const setup = () => {
    const nodes = {
      genesisHex: jest.fn().mockResolvedValue(null),
      findOne: jest.fn().mockResolvedValue(NODE),
      // Runs the hand-over's guard on the row it locks, as the service does.
      updateNode: jest.fn(
        async (
          realmId: string,
          id: string,
          _changes: unknown,
          _actor: unknown,
          guard?: (row: typeof NODE) => Promise<void>,
        ) => {
          await guard?.((await nodes.findOne(realmId, id)) as typeof NODE);
          return {
            ...NODE,
            ownerSubject: 'sub-new',
            ownerUsername: 'j.okafor',
          };
        },
      ),
      remove: jest.fn(
        async (
          realmId: string,
          id: string,
          _actor: unknown,
          guard?: (row: typeof NODE) => Promise<void>,
        ) => {
          await guard?.((await nodes.findOne(realmId, id)) as typeof NODE);
        },
      ),
      ownerStillKeptInTx: jest.fn().mockResolvedValue(true),
    };
    const accounts = {
      create: jest.fn().mockResolvedValue(MADE),
      rollbackCreatedUser: jest.fn().mockResolvedValue(undefined),
      ownerFor: jest.fn((id: string) =>
        Promise.resolve({ subject: id, username: id }),
      ),
      rolesOf: jest.fn((id: string) => Promise.resolve(ROLES[id] ?? [])),
      // Keycloak no longer has `sub-gone`.
      rolesIfThere: jest.fn((id: string) =>
        Promise.resolve(id === 'sub-gone' ? null : (ROLES[id] ?? [])),
      ),
      usersAmong: jest.fn((ids: string[]) =>
        Promise.resolve(
          new Set(
            ids.filter(
              (id) =>
                (ROLES[id] ?? []).length === 1 &&
                ROLES[id][0] === GuardianRole.User,
            ),
          ),
        ),
      ),
    };
    const realmAccess = {
      assertRealmAccess: jest.fn().mockResolvedValue(undefined),
      isServiceAccount: (u: GuardianPrincipal) => u.kind === 'service',
      serviceAccountCreator: jest.fn().mockResolvedValue('sub-mgr'),
      isAdmin: (u: GuardianPrincipal) => u === ADMIN,
      operatedRealmIds: jest.fn((u: GuardianPrincipal) =>
        Promise.resolve(
          u === ADMIN || u.roles.includes(GuardianRole.Admin) ? null : [REALM],
        ),
      ),
      // The manager answers for sub-user-1 and sub-mgr-2 (who own a node in their realms), and themselves.
      managedPeople: jest.fn((u: GuardianPrincipal) =>
        Promise.resolve(
          u === ADMIN || u.roles.includes(GuardianRole.Admin)
            ? null
            : ['sub-user-1', 'sub-mgr-2', 'sub-mgr'],
        ),
      ),
    };
    const controller = new ConfluxNodeController(
      nodes as unknown as ConfluxNodeService,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as CollectorCredentials,
      accounts as unknown as AccountsService,
      realmAccess as unknown as RealmAccessService,
    );
    return { controller, nodes, accounts, realmAccess };
  };

  const BODY = { username: 'j.okafor', firstName: 'Jo', lastName: 'Okafor' };

  it('makes a user who owns the node, in a realm the manager operates', async () => {
    const { controller, nodes, accounts, realmAccess } = setup();
    const made = await controller.ownerAccount(
      REALM,
      NODE_ID,
      BODY,
      MANAGER,
      ACTOR,
    );
    expect(realmAccess.assertRealmAccess).toHaveBeenCalledWith(
      REALM,
      MANAGER,
      'operator',
    );
    expect(accounts.create).toHaveBeenCalledWith(
      { ...BODY, role: GuardianRole.User },
      ACTOR,
    );
    expect(nodes.updateNode).toHaveBeenCalledWith(
      REALM,
      NODE_ID,
      { owner: { subject: 'sub-new', username: 'j.okafor' } },
      ACTOR,
      expect.any(Function),
    );
    expect(made).toMatchObject({
      account: MADE.account,
      temporaryPassword: 'tmp',
      node: { id: NODE_ID },
    });
  });

  it('takes the account back when the node cannot be handed to it', async () => {
    const { controller, nodes, accounts } = setup();
    nodes.updateNode.mockRejectedValueOnce(new Error('database down'));
    await expect(
      controller.ownerAccount(REALM, NODE_ID, BODY, MANAGER, ACTOR),
    ).rejects.toThrow('database down');
    expect(accounts.rollbackCreatedUser).toHaveBeenCalledWith('sub-new');
  });

  it('looks the node up before making anyone', async () => {
    const { controller, nodes, accounts } = setup();
    nodes.findOne.mockRejectedValueOnce(new Error('Node not found.'));
    await expect(
      controller.ownerAccount(REALM, NODE_ID, BODY, MANAGER, ACTOR),
    ).rejects.toThrow('Node not found.');
    expect(accounts.create).not.toHaveBeenCalled();
  });

  it('is a people write, for people only', () => {
    const handler = Object.getOwnPropertyDescriptor(
      ConfluxNodeController.prototype,
      'ownerAccount',
    )?.value as object;
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual([
      'accounts:write',
    ]);
    expect(Reflect.getMetadata(HUMAN_ONLY_KEY, handler)).toBe(true);
  });

  it('hands a node only to a user the manager answers for, or back to themselves', async () => {
    const { controller, nodes } = setup();
    for (const owner of ['sub-user-1', 'sub-mgr']) {
      await controller.update(REALM, NODE_ID, { owner }, MANAGER, ACTOR);
    }
    expect(nodes.updateNode).toHaveBeenCalledTimes(2);
    for (const owner of ['sub-user-2', 'sub-mgr-2']) {
      await expect(
        controller.update(REALM, NODE_ID, { owner }, MANAGER, ACTOR),
      ).rejects.toThrow(ForbiddenException);
    }
    expect(nodes.updateNode).toHaveBeenCalledTimes(2);
    // An admin hands it to anyone a node may be handed to.
    await controller.update(
      REALM,
      NODE_ID,
      { owner: 'sub-mgr-2' },
      ADMIN,
      ACTOR,
    );
    expect(nodes.updateNode).toHaveBeenCalledTimes(3);
  });

  it('makes no owner for a revoked node, before making anyone (S9)', async () => {
    const { controller, nodes, accounts } = setup();
    nodes.findOne.mockResolvedValueOnce({ ...NODE, status: 'revoked' });
    await expect(
      controller.ownerAccount(REALM, NODE_ID, BODY, MANAGER, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(accounts.create).not.toHaveBeenCalled();
  });

  it('lets a service account hand a node on only as the person who made it may (S10)', async () => {
    const { controller, nodes, realmAccess } = setup();
    const SA: GuardianPrincipal = {
      subject: 'sa-sub',
      roles: [],
      kind: 'service',
      serviceAccountId: 'sa-1',
      realmScope: 'all',
      scopes: ['nodes:write'],
    };
    await expect(
      controller.update(REALM, NODE_ID, { owner: 'sub-user-2' }, SA, ACTOR),
    ).rejects.toThrow(ForbiddenException);
    await controller.update(REALM, NODE_ID, { owner: 'sub-user-1' }, SA, ACTOR);
    expect(nodes.updateNode).toHaveBeenCalledTimes(1);
    // One an admin made hands it to anyone a node may be handed to.
    realmAccess.serviceAccountCreator.mockResolvedValue('sub-admin');
    ROLES['sub-admin'] = [GuardianRole.Admin];
    await controller.update(REALM, NODE_ID, { owner: 'sub-user-2' }, SA, ACTOR);
    expect(nodes.updateNode).toHaveBeenCalledTimes(2);
    delete ROLES['sub-admin'];
  });

  it('says a service account whose maker is gone hands a node to no one, in its own words (R2A-6)', async () => {
    const { controller, nodes, realmAccess } = setup();
    // Its row names its maker still; Keycloak no longer has them (R3 L-1).
    realmAccess.serviceAccountCreator.mockResolvedValue('sub-gone');
    const SA: GuardianPrincipal = {
      subject: 'sa-sub',
      roles: [],
      kind: 'service',
      serviceAccountId: 'sa-1',
      realmScope: 'all',
      scopes: ['nodes:write'],
    };
    await expect(
      controller.update(REALM, NODE_ID, { owner: 'sub-user-1' }, SA, ACTOR),
    ).rejects.toThrow(
      'The person who made this service account no longer has an account, so it hands nodes on to no one: an admin does.',
    );
    expect(nodes.updateNode).not.toHaveBeenCalled();
  });

  it('never hands away the last node that keeps a user among the manager’s people (S20)', async () => {
    const { controller, nodes, realmAccess } = setup();
    nodes.findOne.mockResolvedValue({
      ...NODE,
      ownerSubject: 'sub-user-1',
      ownerUsername: 'u1',
    });
    // Without this node, sub-user-1 owns nothing in the manager's realms.
    nodes.ownerStillKeptInTx.mockResolvedValue(false);
    realmAccess.managedPeople.mockImplementation(
      (u: GuardianPrincipal, except?: string) =>
        Promise.resolve(
          u === ADMIN
            ? null
            : except === NODE_ID
              ? ['sub-mgr-2', 'sub-mgr']
              : ['sub-user-1', 'sub-mgr-2', 'sub-mgr'],
        ),
    );
    await expect(
      controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
    ).rejects.toThrow(ConflictException);
    // An admin may.
    await controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, ADMIN, ACTOR);
    expect(nodes.updateNode).toHaveBeenCalledTimes(2);
  });

  /** sub-user-1 owns this node and nothing else in the manager's realms. */
  const lastNode = (
    nodes: ReturnType<typeof setup>['nodes'],
    realmAccess: ReturnType<typeof setup>['realmAccess'],
  ) => {
    nodes.ownerStillKeptInTx.mockResolvedValue(false);
    realmAccess.managedPeople.mockImplementation(
      (u: GuardianPrincipal, except?: string) =>
        Promise.resolve(
          u === ADMIN
            ? null
            : except === NODE_ID
              ? ['sub-mgr-2', 'sub-mgr']
              : ['sub-user-1', 'sub-mgr-2', 'sub-mgr'],
        ),
    );
  };
  const USERS_NODE = {
    ...NODE,
    ownerSubject: 'sub-user-1',
    ownerUsername: 'u1',
  };

  it('makes no new owner for the last node keeping its user among the manager’s people (R2A-1)', async () => {
    const { controller, nodes, accounts, realmAccess } = setup();
    nodes.findOne.mockResolvedValue(USERS_NODE);
    lastNode(nodes, realmAccess);
    await expect(
      controller.ownerAccount(REALM, NODE_ID, BODY, MANAGER, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(accounts.create).not.toHaveBeenCalled();
  });

  it('hands on a node whose owner still runs one elsewhere (R2A-2)', async () => {
    const { controller, nodes } = setup();
    nodes.findOne.mockResolvedValue(USERS_NODE);
    nodes.ownerStillKeptInTx.mockResolvedValue(true);
    await controller.update(
      REALM,
      NODE_ID,
      { owner: 'sub-mgr' },
      MANAGER,
      ACTOR,
    );
    expect(nodes.ownerStillKeptInTx).toHaveBeenCalledWith(
      undefined,
      'sub-user-1',
      NODE_ID,
      REALM,
      [REALM],
    );
    expect(nodes.updateNode).toHaveBeenCalledTimes(1);
  });

  it('never lets a manager delete the last node keeping its user among their people (R2C-1)', async () => {
    const { controller, nodes, realmAccess } = setup();
    nodes.findOne.mockResolvedValue({ ...USERS_NODE, status: 'revoked' });
    lastNode(nodes, realmAccess);
    await expect(
      controller.remove(REALM, NODE_ID, MANAGER, ACTOR),
    ).rejects.toThrow('delete their account first');
    // An admin may.
    await controller.remove(REALM, NODE_ID, ADMIN, ACTOR);
    expect(nodes.remove).toHaveBeenCalledTimes(2);
  });

  it('never calls Keycloak HTTP or outer-pool DB queries while holding the transaction in update/remove', async () => {
    let inTx = false;
    let keycloakCalledInTx = false;
    let outerPoolCalledInTx = false;
    let hasOtherActiveNode = false;

    const makeRow = (status: 'active' | 'revoked') => ({
      ...USERS_NODE,
      status,
      revokedAt: status === 'revoked' ? new Date() : null,
      revokedBy: status === 'revoked' ? 'sub-mgr' : null,
    });
    let currentRow = makeRow('active');

    const tx = {
      execute: (query: unknown) => {
        const rendered = new PgDialect().sqlToQuery(
          query as Parameters<PgDialect['sqlToQuery']>[0],
        );
        if (rendered.sql.includes('END AS kept')) {
          return Promise.resolve({ rows: [{ kept: hasOtherActiveNode }] });
        }
        return Promise.resolve({ rows: [] });
      },
      select: () => ({
        from: (table: unknown) => ({
          innerJoin: () => ({
            where: () => ({
              limit: () =>
                Promise.resolve(hasOtherActiveNode ? [{ id: 'other-1' }] : []),
            }),
          }),
          where: () => {
            if (table === accountEvents) {
              return Object.assign(Promise.resolve([]), {
                limit: () => Promise.resolve([]),
              });
            }
            if (table === realmsTable) {
              return { limit: () => Promise.resolve([{ id: REALM }]) };
            }
            return {
              limit: () => {
                // `for('update')` returns the locked node row; plain `.limit(1)` checks other nodes on tx
                const result = Promise.resolve(
                  hasOtherActiveNode ? [{ id: 'other-1' }] : [],
                );
                return Object.assign(result, {
                  for: () => Promise.resolve([currentRow]),
                });
              },
            };
          },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => ({
            returning: () => Promise.resolve([{ ...currentRow, ...values }]),
          }),
        }),
      }),
      insert: () => ({
        values: () => Promise.resolve(),
      }),
      delete: () => ({
        where: () => Promise.resolve(),
      }),
    };

    const db = {
      select: () => ({
        from: (table: unknown) => ({
          limit: () => Promise.resolve([]),
          where: () => ({
            limit: () =>
              Promise.resolve(table === nodesTable ? [currentRow] : []),
          }),
        }),
      }),
      transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
        inTx = true;
        try {
          return await fn(tx);
        } finally {
          inTx = false;
        }
      },
    };

    const realNodes = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as SealService,
      {} as ConfigService,
    );

    const accounts = {
      ownerFor: jest.fn((id: string) =>
        Promise.resolve({ subject: id, username: id }),
      ),
      usersAmong: jest.fn((ids: string[]) => {
        if (inTx) keycloakCalledInTx = true;
        return Promise.resolve(
          new Set(ids.filter((id) => id === 'sub-user-1')),
        );
      }),
    };
    const realmAccess = {
      assertRealmAccess: jest.fn().mockResolvedValue(undefined),
      isServiceAccount: () => false,
      isAdmin: (u: GuardianPrincipal) => u === ADMIN,
      operatedRealmIds: jest.fn(() => {
        if (inTx) outerPoolCalledInTx = true;
        return Promise.resolve([REALM]);
      }),
      managedPeople: jest.fn((_u: GuardianPrincipal, except?: string) => {
        if (inTx) outerPoolCalledInTx = true;
        return Promise.resolve(
          except === NODE_ID ? ['sub-mgr'] : ['sub-user-1', 'sub-mgr'],
        );
      }),
    };

    const controller = new ConfluxNodeController(
      realNodes,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as CollectorCredentials,
      accounts as unknown as AccountsService,
      realmAccess as unknown as RealmAccessService,
    );

    // 1. Hand-over refused when no other node exists on tx — without in-tx Keycloak/outer-pool calls.
    await expect(
      controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(keycloakCalledInTx).toBe(false);
    expect(outerPoolCalledInTx).toBe(false);

    // 2. Hand-over allowed when another active node exists on tx — without in-tx Keycloak/outer-pool calls.
    hasOtherActiveNode = true;
    await controller.update(
      REALM,
      NODE_ID,
      { owner: 'sub-mgr' },
      MANAGER,
      ACTOR,
    );
    expect(keycloakCalledInTx).toBe(false);
    expect(outerPoolCalledInTx).toBe(false);

    // 3. Permanent delete refused when no other node exists on tx — without in-tx Keycloak/outer-pool calls.
    hasOtherActiveNode = false;
    currentRow = makeRow('revoked');
    await expect(
      controller.remove(REALM, NODE_ID, MANAGER, ACTOR),
    ).rejects.toThrow('delete their account first');
    expect(keycloakCalledInTx).toBe(false);
    expect(outerPoolCalledInTx).toBe(false);
  });

  it('allows an all-realms manager to delete or reassign a node in an archived realm without deadlock', async () => {
    let currentRow = {
      ...USERS_NODE,
      status: 'revoked' as 'active' | 'revoked',
      revokedAt: new Date() as Date | null,
      revokedBy: 'sub-mgr' as string | null,
    };

    let keptChecks = 0;
    const tx = {
      execute: (query: unknown) => {
        const rendered = new PgDialect().sqlToQuery(
          query as Parameters<PgDialect['sqlToQuery']>[0],
        );
        if (rendered.sql.includes('END AS kept')) {
          keptChecks++;
          expect(rendered.sql.replace(/\s+/g, ' ')).toMatch(
            /NOT EXISTS\s*\(\s*SELECT 1 FROM realms WHERE id = \$1 AND status = 'active'\s*\)/,
          );
          return Promise.resolve({ rows: [{ kept: true }] });
        }
        return Promise.resolve({ rows: [] });
      },
      select: () => ({
        from: (table: unknown) => ({
          innerJoin: () => ({
            where: () => ({
              limit: () => Promise.resolve([]),
            }),
          }),
          where: () => {
            if (table === accountEvents) {
              return Object.assign(Promise.resolve([]), {
                limit: () => Promise.resolve([]),
              });
            }
            if (table === realmsTable) {
              // Archived realm -> no active realm row matches status = 'active'
              return { limit: () => Promise.resolve([]) };
            }
            return {
              limit: () =>
                Object.assign(Promise.resolve([]), {
                  for: () => Promise.resolve([currentRow]),
                }),
            };
          },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => ({
            returning: () => Promise.resolve([{ ...currentRow, ...values }]),
          }),
        }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
      delete: () => ({ where: () => Promise.resolve() }),
    };

    const db = {
      select: () => ({
        from: (table: unknown) => ({
          limit: () => Promise.resolve([]),
          where: () => ({
            limit: () =>
              Promise.resolve(table === nodesTable ? [currentRow] : []),
          }),
        }),
      }),
      transaction: <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => fn(tx),
    };

    const realNodes = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    const accounts = {
      ownerFor: jest.fn((id: string) =>
        Promise.resolve({ subject: id, username: id }),
      ),
      usersAmong: jest.fn((ids: string[]) =>
        Promise.resolve(new Set(ids.filter((id) => id === 'sub-user-1'))),
      ),
    };
    const realmAccess = {
      assertRealmAccess: jest.fn().mockResolvedValue(undefined),
      isServiceAccount: () => false,
      isAdmin: () => false,
      // All-realms manager -> operatedRealmIds returns null.
      operatedRealmIds: jest.fn().mockResolvedValue(null),
      managedPeople: jest.fn().mockResolvedValue(['sub-user-1', 'sub-mgr']),
    };

    const controller = new ConfluxNodeController(
      realNodes,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as CollectorCredentials,
      accounts as unknown as AccountsService,
      realmAccess as unknown as RealmAccessService,
    );

    await expect(
      controller.remove(REALM, NODE_ID, MANAGER, ACTOR),
    ).resolves.toBeUndefined();

    currentRow = {
      ...USERS_NODE,
      status: 'active',
      revokedAt: null,
      revokedBy: null,
    };
    await expect(
      controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
    ).resolves.toMatchObject({ id: NODE_ID, owner: { subject: 'sub-mgr' } });
    expect(keptChecks).toBe(2);
  });

  it('retries outside tx on concurrent owner change so Keycloak HTTP is never called inside tx', async () => {
    let inTx = false;
    let keycloakCalledInTx = false;
    let txAttempts = 0;

    const initialRow = {
      ...NODE,
      ownerSubject: 'sub-user-1',
      ownerUsername: 'u1',
      revokedAt: null,
      revokedBy: null,
    };
    const changedRow = {
      ...NODE,
      ownerSubject: 'sub-user-2',
      ownerUsername: 'u2',
      revokedAt: null,
      revokedBy: null,
    };

    const tx = {
      execute: () => Promise.resolve({ rows: [] }),
      select: () => ({
        from: (table: unknown) => ({
          innerJoin: () => ({
            where: () => ({
              limit: () => Promise.resolve([]),
            }),
          }),
          where: () => {
            if (table === accountEvents) {
              return Object.assign(Promise.resolve([]), {
                limit: () => Promise.resolve([]),
              });
            }
            if (table === realmsTable) {
              return { limit: () => Promise.resolve([{ id: REALM }]) };
            }
            return {
              limit: () =>
                Object.assign(Promise.resolve([]), {
                  for: () => Promise.resolve([changedRow]),
                }),
            };
          },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => ({
            returning: () => Promise.resolve([{ ...changedRow, ...values }]),
          }),
        }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
      delete: () => ({ where: () => Promise.resolve() }),
    };

    const db = {
      select: () => ({
        from: (table: unknown) => ({
          limit: () => Promise.resolve([]),
          where: () => ({
            limit: () =>
              Promise.resolve(table === nodesTable ? [initialRow] : []),
          }),
        }),
      }),
      transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
        txAttempts += 1;
        inTx = true;
        try {
          return await fn(tx);
        } finally {
          inTx = false;
        }
      },
    };

    const realNodes = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    const accounts = {
      ownerFor: jest.fn((id: string) =>
        Promise.resolve({ subject: id, username: id }),
      ),
      usersAmong: jest.fn((ids: string[]) => {
        if (inTx) keycloakCalledInTx = true;
        return Promise.resolve(
          new Set(
            ids.filter((id) => id === 'sub-user-1' || id === 'sub-user-2'),
          ),
        );
      }),
    };
    const realmAccess = {
      assertRealmAccess: jest.fn().mockResolvedValue(undefined),
      isServiceAccount: () => false,
      isAdmin: () => false,
      operatedRealmIds: jest.fn().mockResolvedValue([REALM]),
      managedPeople: jest
        .fn()
        .mockResolvedValue(['sub-user-1', 'sub-user-2', 'sub-mgr']),
    };

    const controller = new ConfluxNodeController(
      realNodes,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as CollectorCredentials,
      accounts as unknown as AccountsService,
      realmAccess as unknown as RealmAccessService,
    );

    await expect(
      controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
    ).rejects.toThrow('revoke it instead, then delete their account');
    expect(keycloakCalledInTx).toBe(false);
    expect(txAttempts).toBe(2);
    expect(accounts.usersAmong).toHaveBeenNthCalledWith(1, ['sub-user-1']);
    expect(accounts.usersAmong).toHaveBeenNthCalledWith(2, ['sub-user-2']);
  });

  it('retries to success on concurrent owner change, fails after retry exhaustion, rolls back ownerAccount on retry failure, and checks operatedRealmIds: null on active realms', async () => {
    const makeTxDb = (
      initialOwner: string,
      lockedOwners: string[],
      keptForOwner: (owner: string, renderedSql: string) => boolean,
    ) => {
      let txAttempts = 0;
      const baseRow = (owner: string) => ({
        ...NODE,
        ownerSubject: owner,
        ownerUsername: owner,
        revokedAt: null,
        revokedBy: null,
      });
      const tx = {
        execute: (query: unknown) => {
          const rendered = new PgDialect().sqlToQuery(
            query as Parameters<PgDialect['sqlToQuery']>[0],
          );
          if (rendered.sql.includes('END AS kept')) {
            const owner =
              lockedOwners[Math.min(txAttempts - 1, lockedOwners.length - 1)];
            return Promise.resolve({
              rows: [{ kept: keptForOwner(owner, rendered.sql) }],
            });
          }
          return Promise.resolve({ rows: [] });
        },
        select: () => ({
          from: (table: unknown) => ({
            where: () => {
              if (table === accountEvents) {
                return Object.assign(Promise.resolve([]), {
                  limit: () => Promise.resolve([]),
                });
              }
              return {
                limit: () =>
                  Object.assign(Promise.resolve([]), {
                    for: () => {
                      const owner =
                        lockedOwners[
                          Math.min(txAttempts - 1, lockedOwners.length - 1)
                        ];
                      return Promise.resolve([baseRow(owner)]);
                    },
                  }),
              };
            },
          }),
        }),
        update: () => ({
          set: (values: Record<string, unknown>) => ({
            where: () => ({
              returning: () =>
                Promise.resolve([{ ...baseRow(initialOwner), ...values }]),
            }),
          }),
        }),
        insert: () => ({ values: () => Promise.resolve() }),
        delete: () => ({ where: () => Promise.resolve() }),
      };
      const db = {
        select: () => ({
          from: (table: unknown) => ({
            limit: () => Promise.resolve([]),
            where: () => ({
              limit: () =>
                Promise.resolve(
                  table === nodesTable ? [baseRow(initialOwner)] : [],
                ),
            }),
          }),
        }),
        transaction: async <T>(
          fn: (t: typeof tx) => Promise<T>,
        ): Promise<T> => {
          txAttempts += 1;
          return fn(tx);
        },
      };
      return {
        realNodes: new ConfluxNodeService(
          db as unknown as Database,
          {} as AnchorClient,
          {
            genesisOrNull: jest.fn().mockResolvedValue(null),
          } as unknown as RealmService,
          {} as SealService,
          {} as ConfigService,
        ),
        attempts: () => txAttempts,
      };
    };

    // (a) Retry-to-success when the concurrently changed owner is allowed (e.g. non-user sub-mgr-2).
    {
      const { realNodes, attempts } = makeTxDb(
        'sub-user-1',
        ['sub-mgr-2'],
        () => false,
      );
      const accounts = {
        ownerFor: jest.fn((id: string) =>
          Promise.resolve({ subject: id, username: id }),
        ),
        usersAmong: jest.fn((ids: string[]) =>
          Promise.resolve(new Set(ids.filter((id) => id === 'sub-user-1'))),
        ),
      };
      const realmAccess = {
        assertRealmAccess: jest.fn().mockResolvedValue(undefined),
        isServiceAccount: () => false,
        isAdmin: () => false,
        operatedRealmIds: jest.fn().mockResolvedValue([REALM]),
        managedPeople: jest
          .fn()
          .mockResolvedValue(['sub-user-1', 'sub-mgr-2', 'sub-mgr']),
      };
      const controller = new ConfluxNodeController(
        realNodes,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
        {} as CollectorCredentials,
        accounts as unknown as AccountsService,
        realmAccess as unknown as RealmAccessService,
      );
      await expect(
        controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
      ).resolves.toMatchObject({ id: NODE_ID, owner: { subject: 'sub-mgr' } });
      expect(attempts()).toBe(2);
      expect(accounts.usersAmong).toHaveBeenNthCalledWith(2, ['sub-mgr-2']);
    }

    // (b) Retry exhaustion after owner changes again inside retry tx.
    {
      const { realNodes, attempts } = makeTxDb(
        'sub-user-1',
        ['sub-user-2', 'sub-user-3'],
        () => false,
      );
      const accounts = {
        ownerFor: jest.fn((id: string) =>
          Promise.resolve({ subject: id, username: id }),
        ),
        usersAmong: jest.fn((ids: string[]) => Promise.resolve(new Set(ids))),
      };
      const realmAccess = {
        assertRealmAccess: jest.fn().mockResolvedValue(undefined),
        isServiceAccount: () => false,
        isAdmin: () => false,
        operatedRealmIds: jest.fn().mockResolvedValue([REALM]),
        managedPeople: jest
          .fn()
          .mockResolvedValue(['sub-user-1', 'sub-user-2', 'sub-mgr']),
      };
      const controller = new ConfluxNodeController(
        realNodes,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
        {} as CollectorCredentials,
        accounts as unknown as AccountsService,
        realmAccess as unknown as RealmAccessService,
      );
      await expect(
        controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
      ).rejects.toThrow('Node owner changed concurrently; please retry.');
      expect(attempts()).toBe(2);
    }

    // (c) ownerAccount retry + rollbackCreatedUser when retry fails.
    {
      const { realNodes, attempts } = makeTxDb(
        'sub-mgr',
        ['sub-user-2'],
        () => false,
      );
      const accounts = {
        create: jest.fn().mockResolvedValue(MADE),
        rollbackCreatedUser: jest.fn().mockResolvedValue(undefined),
        usersAmong: jest.fn((ids: string[]) =>
          Promise.resolve(new Set(ids.filter((id) => id === 'sub-user-2'))),
        ),
      };
      const realmAccess = {
        assertRealmAccess: jest.fn().mockResolvedValue(undefined),
        isServiceAccount: () => false,
        isAdmin: () => false,
        operatedRealmIds: jest.fn().mockResolvedValue([REALM]),
      };
      const controller = new ConfluxNodeController(
        realNodes,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
        {} as CollectorCredentials,
        accounts as unknown as AccountsService,
        realmAccess as unknown as RealmAccessService,
      );
      await expect(
        controller.ownerAccount(REALM, NODE_ID, BODY, MANAGER, ACTOR),
      ).rejects.toThrow('revoke it instead, then delete their account');
      expect(attempts()).toBe(2);
      expect(accounts.usersAmong).toHaveBeenCalledWith(['sub-user-2']);
      expect(accounts.rollbackCreatedUser).toHaveBeenCalledWith('sub-new');
    }

    // (d) operatedRealmIds: null against an active realm rejects with no other node and allows with a revoked node elsewhere.
    {
      let hasRevokedInOtherActiveRealm = false;
      const executedSql: string[] = [];
      const { realNodes } = makeTxDb(
        'sub-user-1',
        ['sub-user-1'],
        (_owner, renderedSql) => {
          executedSql.push(renderedSql);
          return hasRevokedInOtherActiveRealm;
        },
      );
      const accounts = {
        ownerFor: jest.fn((id: string) =>
          Promise.resolve({ subject: id, username: id }),
        ),
        usersAmong: jest.fn().mockResolvedValue(new Set(['sub-user-1'])),
      };
      const realmAccess = {
        assertRealmAccess: jest.fn().mockResolvedValue(undefined),
        isServiceAccount: () => false,
        isAdmin: () => false,
        operatedRealmIds: jest.fn().mockResolvedValue(null),
        managedPeople: jest.fn().mockResolvedValue(['sub-user-1', 'sub-mgr']),
      };
      const controller = new ConfluxNodeController(
        realNodes,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
        {} as CollectorCredentials,
        accounts as unknown as AccountsService,
        realmAccess as unknown as RealmAccessService,
      );
      await expect(
        controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
      ).rejects.toThrow('revoke it instead, then delete their account');
      expect(executedSql[0]).toContain('AND TRUE');

      hasRevokedInOtherActiveRealm = true;
      await expect(
        controller.update(REALM, NODE_ID, { owner: 'sub-mgr' }, MANAGER, ACTOR),
      ).resolves.toMatchObject({ id: NODE_ID, owner: { subject: 'sub-mgr' } });
    }
  });

  it('issues a single SELECT CASE query in ownerStillKeptInTx across all operatedRealmIds shapes', async () => {
    const executed: { sql: string; params: unknown[] }[] = [];
    let nextKept = false;
    const execute = jest.fn((query: unknown) => {
      const rendered = new PgDialect().sqlToQuery(
        query as Parameters<PgDialect['sqlToQuery']>[0],
      );
      executed.push({ sql: rendered.sql, params: rendered.params });
      return Promise.resolve({ rows: [{ kept: nextKept }] });
    });
    const realNodes = new ConfluxNodeService(
      { execute } as unknown as Database,
      {} as AnchorClient,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as SealService,
      {} as ConfigService,
    );

    expect(
      await realNodes.ownerStillKeptInTx(
        undefined,
        'sub-user-1',
        NODE_ID,
        REALM,
        [],
      ),
    ).toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(executed[0].sql).toContain('NOT EXISTS');
    expect(executed[0].sql).toContain('AND FALSE');

    expect(
      await realNodes.ownerStillKeptInTx(
        undefined,
        'sub-user-1',
        NODE_ID,
        REALM,
        null,
      ),
    ).toBe(false);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(executed[1].sql).toContain('AND TRUE');

    nextKept = true;
    expect(
      await realNodes.ownerStillKeptInTx(
        undefined,
        'sub-user-1',
        NODE_ID,
        REALM,
        [REALM, 'r-2'],
      ),
    ).toBe(true);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(executed[2].sql).toContain('nodes.realm_id IN ($6, $7)');
    expect(executed[2].params).toContain('r-2');
  });

  it('skips Keycloak usersAmong and OwnerChangedInTx retry when operatedRealmIds excludes the realm', async () => {
    let txAttempts = 0;
    const initialRow = {
      ...NODE,
      status: 'revoked',
      ownerSubject: 'sub-user-1',
      ownerUsername: 'u1',
      revokedAt: new Date(),
      revokedBy: 'sub-mgr',
    };
    const changedRow = {
      ...NODE,
      status: 'revoked',
      ownerSubject: 'sub-user-2',
      ownerUsername: 'u2',
      revokedAt: new Date(),
      revokedBy: 'sub-mgr',
    };
    const tx = {
      execute: () => Promise.resolve({ rows: [] }),
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === accountEvents) {
              return Object.assign(Promise.resolve([]), {
                limit: () => Promise.resolve([]),
              });
            }
            return {
              limit: () =>
                Object.assign(Promise.resolve([]), {
                  for: () => Promise.resolve([changedRow]),
                }),
            };
          },
        }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
      delete: () => ({ where: () => Promise.resolve() }),
    };
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          limit: () => Promise.resolve([]),
          where: () => ({
            limit: () =>
              Promise.resolve(table === nodesTable ? [initialRow] : []),
          }),
        }),
      }),
      transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
        txAttempts += 1;
        return fn(tx);
      },
    };
    const realNodes = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    const accounts = {
      usersAmong: jest.fn().mockResolvedValue(new Set(['sub-user-2'])),
    };
    const realmAccess = {
      assertRealmAccess: jest.fn().mockResolvedValue(undefined),
      isServiceAccount: () => false,
      isAdmin: () => false,
      operatedRealmIds: jest.fn().mockResolvedValue([]),
    };
    const controller = new ConfluxNodeController(
      realNodes,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
      {} as CollectorCredentials,
      accounts as unknown as AccountsService,
      realmAccess as unknown as RealmAccessService,
    );

    await controller.remove(REALM, NODE_ID, MANAGER, ACTOR);
    expect(accounts.usersAmong).toHaveBeenCalledTimes(0);
    expect(txAttempts).toBe(1);

    // Non-empty operatedRealmIds excluding REALM also skips usersAmong and OwnerChangedInTx retry.
    txAttempts = 0;
    realmAccess.operatedRealmIds.mockResolvedValueOnce(['other-realm']);
    await controller.remove(REALM, NODE_ID, MANAGER, ACTOR);
    expect(accounts.usersAmong).toHaveBeenCalledTimes(0);
    expect(txAttempts).toBe(1);
  });

  it('skips withPreparedKeepsOwner and guard for admin node hand-overs', async () => {
    const { controller, nodes } = setup();
    await controller.update(
      REALM,
      NODE_ID,
      { owner: 'sub-mgr-2' },
      ADMIN,
      ACTOR,
    );
    expect(nodes.updateNode).toHaveBeenCalledTimes(1);
    expect(nodes.updateNode.mock.calls[0]?.[4]).toBeUndefined();
  });
});
