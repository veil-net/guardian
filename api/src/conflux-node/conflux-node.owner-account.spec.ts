import { ConflictException, ForbiddenException } from '@nestjs/common';

import type { AccountsService } from '../accounts/accounts.service';
import { HUMAN_ONLY_KEY, REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { RealmService } from '../realm/realm.service';
import type { CollectorCredentials } from './conflux-node.collector';
import { ConfluxNodeController } from './conflux-node.controller';
import type { ConfluxNodeService } from './conflux-node.service';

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
      // No one runs a node outside the manager's realms unless a test says so.
      runsNodeBesides: jest.fn().mockResolvedValue(false),
      isAdmin: (u: GuardianPrincipal) => u === ADMIN,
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
      {} as RealmService,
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
  const lastNode = (realmAccess: ReturnType<typeof setup>['realmAccess']) => {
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
    lastNode(realmAccess);
    await expect(
      controller.ownerAccount(REALM, NODE_ID, BODY, MANAGER, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(accounts.create).not.toHaveBeenCalled();
  });

  it('hands on a node whose owner still runs one elsewhere (R2A-2)', async () => {
    const { controller, nodes, realmAccess } = setup();
    nodes.findOne.mockResolvedValue(USERS_NODE);
    lastNode(realmAccess);
    realmAccess.runsNodeBesides.mockResolvedValue(true);
    await controller.update(
      REALM,
      NODE_ID,
      { owner: 'sub-mgr' },
      MANAGER,
      ACTOR,
    );
    expect(realmAccess.runsNodeBesides).toHaveBeenCalledWith(
      'sub-user-1',
      NODE_ID,
    );
    expect(nodes.updateNode).toHaveBeenCalledTimes(1);
  });

  it('never lets a manager delete the last node keeping its user among their people (R2C-1)', async () => {
    const { controller, nodes, realmAccess } = setup();
    nodes.findOne.mockResolvedValue({ ...USERS_NODE, status: 'revoked' });
    lastNode(realmAccess);
    await expect(
      controller.remove(REALM, NODE_ID, MANAGER, ACTOR),
    ).rejects.toThrow('delete their account first');
    // An admin may.
    await controller.remove(REALM, NODE_ID, ADMIN, ACTOR);
    expect(nodes.remove).toHaveBeenCalledTimes(2);
  });
});
