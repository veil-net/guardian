import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from '../database/schema';
import { pgStandIn } from '../testing/pg-stand-in';

import {
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from './roles';
import { nodeOwnerOf } from './node-owner';
import { RealmAccessService } from './realm-access.service';

/**
 * Minimal Drizzle mock matching the chained `.select().from().where()...`
 * calls `RealmAccessService` executes. Each test configures the returned rows
 * by table / query sequence.
 */
function fakeDb(results: unknown[][]) {
  let idx = 0;
  const next = () => Promise.resolve(results[idx++] ?? []);
  const chain = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      from: () => obj,
      innerJoin: () => obj,
      where: () => obj,
      limit: () => next(),
      orderBy: () => next(),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => next().then(onFulfilled, onRejected),
    };
    return obj;
  };
  return {
    select: () => chain(),
    selectDistinct: () => chain(),
  };
}

describe('RealmAccessService', () => {
  const admin: GuardianPrincipal = {
    subject: 'u-admin',
    roles: [
      GuardianRole.Admin,
      GuardianRole.Manager,
      GuardianRole.Auditor,
      GuardianRole.User,
    ],
  };

  const auditor: GuardianPrincipal = {
    subject: 'u-auditor',
    username: 'aud',
    roles: [GuardianRole.Auditor],
  };

  const manager: GuardianPrincipal = {
    subject: 'u-manager',
    username: 'mgr',
    roles: [GuardianRole.Manager, GuardianRole.User],
  };

  const nodeUser: GuardianPrincipal = {
    subject: 'u-user-1',
    username: 'alice',
    roles: [GuardianRole.User],
  };

  const saAll: GuardianPrincipal = {
    subject: 'sa-sub-all',
    username: 'service-account-guardian-sa-1',
    roles: [SERVICE_ACCOUNT_ROLE],
    kind: 'service',
    serviceAccountId: 'sa-1',
    scopes: ['realms:read', 'telemetry:read'],
    realmScope: 'all',
  };

  const saSpecific: GuardianPrincipal = {
    subject: 'sa-sub-spec',
    username: 'service-account-guardian-sa-2',
    roles: [SERVICE_ACCOUNT_ROLE],
    kind: 'service',
    serviceAccountId: 'sa-2',
    scopes: ['realms:read', 'nodes:write'],
    realmScope: 'specific',
  };

  const saOwn: GuardianPrincipal = {
    subject: 'sa-sub-own',
    username: 'service-account-guardian-sa-3',
    roles: [SERVICE_ACCOUNT_ROLE],
    kind: 'service',
    serviceAccountId: 'sa-3',
    scopes: ['realms:write', 'nodes:write'],
    realmScope: 'own-created',
  };

  it('grants unrestricted realm visibility to admin, auditor, all-scope managers, and all-scope SAs', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [], // managerRealmScope lookup -> no row -> defaults to 'all'
        [], // assertRealmAccess -> managerRealmScope -> 'all'
      ]) as never,
    );
    await expect(svc.readableRealmIds(admin)).resolves.toBeNull();
    await expect(svc.readableRealmIds(auditor)).resolves.toBeNull();
    await expect(svc.readableRealmIds(saAll)).resolves.toBeNull();
    await expect(svc.readableRealmIds(manager)).resolves.toBeNull();
    await expect(
      svc.assertRealmAccess('any-realm', admin, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('any-realm', manager, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('any-realm', saAll, 'operator'),
    ).resolves.toBeUndefined();
  });

  it('restricts a scoped guardian-manager (realm_scope=specific) strictly to active allocated sub-realms', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmScope: 'specific' }],
        [{ realmId: 'sub-1' }, { realmId: 'sub-2' }],
        [{ realmScope: 'specific' }],
        [{ access: 'operator' }],
        [{ realmScope: 'specific' }],
        [],
      ]) as never,
    );
    await expect(svc.readableRealmIds(manager)).resolves.toEqual([
      'sub-1',
      'sub-2',
    ]);
    await expect(
      svc.assertRealmAccess('sub-1', manager, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('other-realm', manager, 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  it('fails closed (0 realms) when a scoped manager has no active realm_members rows', async () => {
    const svc = new RealmAccessService(
      fakeDb([[{ realmScope: 'specific' }], []]) as never,
    );
    await expect(svc.readableRealmIds(manager)).resolves.toEqual([]);
  });

  it('says which realms a person operates: every one for an admin or an all-realms manager, a scoped manager’s operator rows, none for anyone else', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        // The all-realms manager's scope row: none.
        [],
        // The scoped manager's scope row, then their allocations.
        [{ realmScope: 'specific' }],
        [
          { realmId: 'sub-1', realmName: 'lab', access: 'operator' },
          { realmId: 'sub-2', realmName: 'office', access: 'viewer' },
        ],
      ]) as never,
    );
    await expect(svc.operatedRealmIds(admin)).resolves.toBeNull();
    await expect(svc.operatedRealmIds(manager)).resolves.toBeNull();
    await expect(svc.operatedRealmIds(manager)).resolves.toEqual(['sub-1']);
    await expect(svc.operatedRealmIds(auditor)).resolves.toEqual([]);
    await expect(svc.operatedRealmIds(nodeUser)).resolves.toEqual([]);
    await expect(svc.operatedRealmIds(saAll)).resolves.toEqual([]);
  });

  it('names the people a manager answers for: whoever owns a node in a realm they operate; everyone for an admin', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmScope: 'specific' }],
        [{ realmId: 'sub-1', realmName: 'lab', access: 'operator' }],
        [
          { ownerSubject: 'u-user-1', status: 'active' },
          { ownerSubject: 'u-manager', status: 'active' },
        ],
        // A scoped manager who operates nothing answers for nobody, without a read of nodes.
        [{ realmScope: 'specific' }],
        [{ realmId: 'sub-2', realmName: 'office', access: 'viewer' }],
      ]) as never,
    );
    await expect(svc.managedPeople(admin)).resolves.toBeNull();
    await expect(svc.managedPeople(manager)).resolves.toEqual([
      'u-user-1',
      'u-manager',
    ]);
    await expect(svc.managedPeople(manager)).resolves.toEqual([]);
    await expect(svc.managedPeople(auditor)).resolves.toEqual([]);
  });

  it('answers for one whose node in their realms is revoked only while they run no node elsewhere (S7)', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmScope: 'specific' }],
        [{ realmId: 'sub-1', realmName: 'lab', access: 'operator' }],
        [
          { ownerSubject: 'u-active', status: 'active' },
          { ownerSubject: 'u-moved', status: 'revoked' },
          { ownerSubject: 'u-gone', status: 'revoked' },
        ],
        // Of those with only a revoked node here, who runs one elsewhere.
        [{ ownerSubject: 'u-moved' }],
      ]) as never,
    );
    await expect(svc.managedPeople(manager)).resolves.toEqual([
      'u-active',
      'u-gone',
    ]);
  });

  it('bounds the service accounts a manager sees to the realms they operate and the privileges they hold', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        // The all-realms manager's scope row: none.
        [],
        // The scoped manager's scope row, then their allocations.
        [{ realmScope: 'specific' }],
        [
          { realmId: 'sub-1', realmName: 'lab', access: 'operator' },
          { realmId: 'sub-2', realmName: 'office', access: 'viewer' },
        ],
      ]) as never,
    );
    const sa = (
      realmScope: string,
      realmIds: string[],
      scopes: string[] = ['nodes:read'],
    ) => ({ realmScope, realmIds, scopes });
    await expect(svc.serviceAccountBound(admin)).resolves.toBeNull();
    await expect(svc.serviceAccountBound(auditor, 'read')).resolves.toBeNull();
    const everyRealm = (await svc.serviceAccountBound(manager))!;
    expect(everyRealm(sa('all', []))).toBe(true);
    expect(everyRealm(sa('all', [], ['inventory:write']))).toBe(false);
    const scoped = (await svc.serviceAccountBound(manager))!;
    expect(scoped(sa('specific', ['sub-1']))).toBe(true);
    expect(scoped(sa('specific', ['sub-1', 'sub-2']))).toBe(false);
    expect(scoped(sa('specific', []))).toBe(false);
    expect(scoped(sa('all', []))).toBe(false);
    expect(scoped(sa('own-created', []))).toBe(false);
    expect(scoped(sa('specific', ['sub-1'], ['realms:write']))).toBe(false);
    const none = (await svc.serviceAccountBound(nodeUser))!;
    expect(none(sa('all', []))).toBe(false);
  });

  it('never lets a manager reach PKI, endpoints or the records through a service account, nor another person’s agent', async () => {
    const svc = new RealmAccessService(fakeDb([[], []]) as never);
    const everyRealm = (await svc.serviceAccountBound(manager))!;
    // What a manager reaches only by who made it, or a part of: an account
    // of every realm holding it would reach every admin's.
    for (const scope of [
      'pki-authorities:write',
      'pki-certificates:read',
      'endpoints:write',
      'audit-logs:read',
    ]) {
      expect(
        everyRealm({ realmScope: 'all', realmIds: [], scopes: [scope] }),
      ).toBe(false);
    }
    // An agent is its owner's or an admin's to manage: a manager's own.
    const agent = (agentOwner: string) => ({
      realmScope: 'all',
      realmIds: [],
      scopes: ['nodes:read'],
      agentOwner,
    });
    expect(everyRealm(agent('u-manager'))).toBe(true);
    expect(everyRealm(agent('u-admin'))).toBe(false);
    expect(everyRealm(agent('u-other-manager'))).toBe(false);
  });

  it('reads as an auditor for one who is a manager and an auditor both (L4)', async () => {
    const svc = new RealmAccessService(fakeDb([]) as never);
    const both: GuardianPrincipal = {
      subject: 'u-both',
      roles: [GuardianRole.Manager, GuardianRole.Auditor, GuardianRole.User],
    };
    expect(svc.readsEveryone(both)).toBe(true);
    expect(svc.readsEveryone(auditor)).toBe(true);
    expect(svc.readsEveryone(admin)).toBe(true);
    expect(svc.readsEveryone(manager)).toBe(false);
    expect(svc.readsEveryone(saAll)).toBe(false);
    await expect(svc.serviceAccountBound(both, 'read')).resolves.toBeNull();
  });

  it('gives a dual-role scoped manager + auditor all-realms read scope while keeping humanRealmScope and write scope scoped', async () => {
    const both: GuardianPrincipal = {
      subject: 'u-both',
      roles: [GuardianRole.Manager, GuardianRole.Auditor, GuardianRole.User],
    };
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmScope: 'specific' }], // humanRealmScope -> managerRealmScope
        [{ realmScope: 'specific' }], // assertAllRealms(write) -> isScopedManager
        [{ realmScope: 'specific' }], // assertRealmAccess(operator) -> managerRealmScope
        [], // assertRealmAccess(operator) -> realmMembers lookup
      ]) as never,
    );

    await expect(svc.humanRealmScope(both)).resolves.toBe('specific');
    await expect(svc.readableRealmIds(both)).resolves.toBeNull();
    await expect(svc.assertAllRealms(both)).resolves.toBeUndefined();
    // Write-level deployment-wide and per-realm access still respect the manager's scoped allocation.
    await expect(svc.assertAllRealms(both, undefined, 'write')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      svc.assertRealmAccess('sub-other', both, 'operator'),
    ).rejects.toThrow(NotFoundException);
  });

  it('lets every person who reads the Audit product read it whole, a scoped manager too; a service account needs every realm', async () => {
    const svc = new RealmAccessService(fakeDb([]) as never);
    await expect(svc.assertStackReader(manager)).resolves.toBeUndefined();
    await expect(svc.assertStackReader(auditor)).resolves.toBeUndefined();
    await expect(svc.assertStackReader(nodeUser)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.assertStackReader(saAll)).resolves.toBeUndefined();
    await expect(
      svc.assertStackReader({ ...saAll, realmScope: 'specific' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces viewer vs operator access for a scoped manager', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmScope: 'specific' }],
        [{ access: 'viewer' }],
        [{ realmScope: 'specific' }],
        [{ access: 'viewer' }],
      ]) as never,
    );
    await expect(
      svc.assertRealmAccess('sub-1', manager, 'viewer'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-1', manager, 'operator'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('scopes guardian-user strictly to realms containing owned nodes and rejects operator writes', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmId: 'sub-a' }, { realmId: 'sub-b' }],
        [{ id: 'node-1' }],
        [],
      ]) as never,
    );
    expect(svc.ownedNodeFilter(nodeUser)).toBe(nodeUser.subject);
    expect(svc.ownedNodeFilter(manager)).toBeNull();
    expect(svc.ownedNodeFilter(auditor)).toBeNull();

    await expect(svc.readableRealmIds(nodeUser)).resolves.toEqual([
      'sub-a',
      'sub-b',
    ]);
    await expect(
      svc.assertRealmAccess('sub-a', nodeUser, 'viewer'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-other', nodeUser, 'viewer'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      svc.assertRealmAccess('sub-a', nodeUser, 'operator'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('assertNodeAccess allows guardian-user on owned nodes and throws 404 on unowned nodes', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ id: 'n-mine' }], // single query -> owned node in active realm
        [], // single query -> target node is NOT owned
      ]) as never,
    );
    await expect(
      svc.assertNodeAccess('sub-a', 'n-mine', nodeUser),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertNodeAccess('sub-a', 'n-theirs', nodeUser),
    ).rejects.toThrow(NotFoundException);
  });

  it('holds a person’s agent bounded to its owner’s nodes to those nodes, as the owner is held', async () => {
    const agent: GuardianPrincipal = {
      subject: 'sa-sub-agent',
      username: 'sa:agent-alice',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      serviceAccountId: 'sa-4',
      scopes: ['realms:read', 'nodes:read', 'findings:write'],
      realmScope: 'owned-nodes',
      nodeOwner: nodeUser.subject,
    };
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmId: 'sub-a' }], // the realms of the owner's nodes
        [{ id: 'node-1' }], // the owner has a node in sub-a
        [], // and none in sub-other
        [{ id: 'n-mine' }], // the owner's node
        [], // another person's node
      ]) as never,
    );
    expect(svc.ownedNodeFilter(agent)).toBe(nodeUser.subject);
    expect(nodeOwnerOf(agent)).toBe(nodeUser.subject);
    expect(nodeOwnerOf(saAll)).toBeNull();
    await expect(svc.readableRealmIds(agent)).resolves.toEqual(['sub-a']);
    // Its own report is a realm operator's route: an agent reports there.
    await expect(
      svc.assertRealmAccess('sub-a', agent, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-other', agent, 'viewer'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      svc.assertNodeAccess('sub-a', 'n-mine', agent),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertNodeAccess('sub-a', 'n-theirs', agent),
    ).rejects.toThrow(NotFoundException);
    await expect(svc.assertAllRealms(agent)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.assertStackReader(agent)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('restricts specific-scope service accounts to service_account_realms rows (404 outside)', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmId: 'sub-allowed' }],
        [{ realmId: 'sub-allowed' }],
        [],
      ]) as never,
    );
    await expect(svc.readableRealmIds(saSpecific)).resolves.toEqual([
      'sub-allowed',
    ]);
    await expect(
      svc.assertRealmAccess('sub-allowed', saSpecific, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-denied', saSpecific, 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  it('restricts own-created service accounts to sub-realms they minted (404 outside)', async () => {
    const svc = new RealmAccessService(
      fakeDb([[{ id: 'sub-mine' }], [{ id: 'sub-mine' }], []]) as never,
    );
    await expect(svc.readableRealmIds(saOwn)).resolves.toEqual(['sub-mine']);
    await expect(
      svc.assertRealmAccess('sub-mine', saOwn, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-prod', saOwn, 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  it('assertAllRealms allows admin, auditor, all-scope manager, and all-scope SA; blocks scoped manager, user, and scoped SAs', async () => {
    const svc = new RealmAccessService(
      fakeDb([[], [{ realmScope: 'specific' }]]) as never,
    );
    await expect(svc.assertAllRealms(admin)).resolves.toBeUndefined();
    await expect(svc.assertAllRealms(auditor)).resolves.toBeUndefined();
    await expect(svc.assertAllRealms(saAll)).resolves.toBeUndefined();
    await expect(svc.assertAllRealms(manager)).resolves.toBeUndefined();
    await expect(svc.assertAllRealms(manager)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.assertAllRealms(nodeUser)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.assertAllRealms(saSpecific)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.assertAllRealms(saOwn)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

/**
 * What a manager's people and a node's owner are read from, in Drizzle's own
 * SQL (R2C-4): running nodes where it says so, and the node set aside left out.
 */
describe('RealmAccessService, its reads of nodes', () => {
  const pg = pgStandIn();
  const svc = () =>
    new RealmAccessService(
      drizzle({ client: pg.client, schema } as never) as never,
    );
  const manager: GuardianPrincipal = {
    subject: 'u-manager',
    roles: [GuardianRole.Manager, GuardianRole.User],
  };
  const nodesRead = () =>
    pg.statements.filter((s) => /from "nodes"/.test(s.text));
  beforeEach(() => pg.reset());

  it('reads a manager’s people without the node a change sets aside', async () => {
    await svc().managedPeople(manager, 'node-1');
    const [read] = nodesRead();
    expect(read.text).toMatch(/^select distinct /);
    expect(read.text).toMatch(/"nodes"."id" <> \$\d+/);
    expect(read.values).toContain('node-1');
    pg.reset();
    await svc().managedPeople(manager);
    expect(nodesRead()[0].text).not.toMatch(/"nodes"."id" <>/);
  });

  it('asks whether someone runs an active node besides one, in any realm', async () => {
    await svc().runsNodeBesides('u-user-1', 'node-1');
    const [read] = nodesRead();
    expect(read.text).toMatch(/"nodes"."owner_subject" = \$\d+/);
    expect(read.text).toMatch(/"nodes"."status" = \$\d+/);
    expect(read.text).toMatch(/"nodes"."id" <> \$\d+/);
    expect(read.text).not.toMatch(/"realms"/);
    expect(read.values).toEqual(
      expect.arrayContaining(['u-user-1', 'active', 'node-1']),
    );
  });

  it('reads the realms of someone’s running nodes for their agent, and of any for them', async () => {
    await svc().realmsOfNodesOwnedBy('u-user-1', true);
    expect(nodesRead()[0].text).toMatch(/"nodes"."status" = \$\d+/);
    pg.reset();
    await svc().realmsOfNodesOwnedBy('u-user-1');
    expect(nodesRead()[0].text).not.toMatch(/"nodes"."status"/);
    expect(nodesRead()[0].text).toMatch(/"realms"."status" = \$\d+/);
  });
});
