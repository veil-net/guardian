import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  AccountsService,
  DELETION_UNDER_WAY_MS,
} from '../accounts/accounts.service';
import type { KeycloakAdmin } from '../accounts/keycloak-admin.client';
import type { AnchorClient } from '../anchor/anchor.client';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import { accountEvents, type RealmRow } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { ConfluxNodeController } from './conflux-node.controller';
import { ListNodesDto, toNodeView, UpdateNodeDto } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Whose machine it is: handed on by a manager, to an enabled person, with the
 * change and its record written together.
 */
describe('a node’s owner', () => {
  const NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    realmId: 'realm-1',
    name: 'gateway-1',
    anchorId: 'anchornode',
    status: 'active',
    ownerSubject: 'sub-commissioner',
    ownerUsername: 'rhea',
  };
  const ACTOR = { subject: 'sub-mgr', username: 'mo', sourceAddr: '10.0.0.9' };
  const NEW_OWNER = { subject: 'sub-ops', username: 'ops-lead' };
  /** A deletion of the new owner's account, recorded `ago` ms before now. */
  const deleting = (outcome: 'pending' | 'done', ago = 1_000) => ({
    outcome,
    at: new Date(Date.now() - ago),
  });

  const setup = (
    node: Record<string, unknown> | null = NODE,
    /** What the read for the new owner's deletions finds. */
    deletions: { outcome: string; at: Date }[] = [],
  ) => {
    const written: unknown[] = [];
    const recorded: unknown[] = [];
    const locks: string[] = [];
    const dialect = new PgDialect();
    const tx = {
      // The account's advisory lock, by its key.
      execute: (query: Parameters<typeof dialect.sqlToQuery>[0]) => {
        locks.push(String(dialect.sqlToQuery(query).params[0]));
        return Promise.resolve({ rows: [] });
      },
      select: () => ({
        from: (table: unknown) => ({
          where: () =>
            table === accountEvents
              ? Object.assign(Promise.resolve(deletions), {
                  limit: (n: number) => Promise.resolve(deletions.slice(0, n)),
                })
              : {
                  limit: () => ({
                    for: (strength: string) => {
                      locks.push(strength);
                      return Promise.resolve(node ? [node] : []);
                    },
                  }),
                },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values);
          return {
            where: () => ({
              returning: () => Promise.resolve([{ ...node, ...values }]),
            }),
          };
        },
      }),
      insert: () => ({
        values: (row: unknown) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const db = {
      transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    return { db, service, written, recorded, locks };
  };

  it('hands an active node on, and records it in the same transaction', async () => {
    const { service, written, recorded, locks } = setup();

    const row = await service.updateNode(
      'realm-1',
      NODE.id,
      { owner: NEW_OWNER },
      ACTOR,
    );

    // The row, then the new owner's account, so a deletion of it waits or is seen.
    expect(locks).toEqual(['update', 'account:sub-ops']);
    expect(written).toEqual([
      { ownerSubject: 'sub-ops', ownerUsername: 'ops-lead' },
    ]);
    expect(recorded).toEqual([
      {
        actorSubject: 'sub-mgr',
        actorUsername: 'mo',
        realmId: 'realm-1',
        nodeId: NODE.id,
        action: 'owner-changed',
        outcome: 'done',
        details: {
          from: { subject: 'sub-commissioner', username: 'rhea' },
          to: { subject: 'sub-ops', username: 'ops-lead' },
        },
        sourceAddr: '10.0.0.9',
      },
    ]);
    expect(row).toMatchObject({ ownerSubject: 'sub-ops' });
  });

  it('runs the caller’s check on the locked row, its present owner’s account held, before writing (S20)', async () => {
    const { service, written, recorded, locks } = setup();
    const seen: unknown[] = [];
    await service.updateNode(
      'realm-1',
      NODE.id,
      { owner: NEW_OWNER },
      ACTOR,
      (row) => {
        seen.push(row.ownerSubject);
        locks.push('checked');
        return Promise.resolve();
      },
    );
    expect(seen).toEqual(['sub-commissioner']);
    expect(locks).toEqual([
      'update',
      'account:sub-commissioner',
      'account:sub-ops',
      'checked',
    ]);
    expect(written).toHaveLength(1);
    expect(recorded).toHaveLength(1);
  });

  it('holds both owners’ accounts in one order whichever way a node goes, so two swaps at once never wait on each other (R3 A-1)', async () => {
    // X from sub-commissioner to sub-zed, and Y the other way, both lock
    // sub-commissioner first: neither holds what the other waits for.
    const { service, locks } = setup();
    await service.updateNode(
      'realm-1',
      NODE.id,
      { owner: { subject: 'sub-zed', username: 'zed' } },
      ACTOR,
      () => Promise.resolve(),
    );
    expect(locks).toEqual([
      'update',
      'account:sub-commissioner',
      'account:sub-zed',
    ]);
    // And to one that sorts before it: the new owner's first (R4 A-1).
    const other = setup();
    await other.service.updateNode(
      'realm-1',
      NODE.id,
      { owner: { subject: 'sub-abc', username: 'abc' } },
      ACTOR,
      () => Promise.resolve(),
    );
    expect(other.locks).toEqual([
      'update',
      'account:sub-abc',
      'account:sub-commissioner',
    ]);
  });

  it('says a revoked node keeps its owner before the caller’s check judges it (R3 F-2)', async () => {
    const { service, written, recorded } = setup({
      ...NODE,
      status: 'revoked',
    });
    const guard = jest.fn(() => Promise.reject(new Error('last node')));
    await expect(
      service.updateNode(
        'realm-1',
        NODE.id,
        { owner: NEW_OWNER },
        ACTOR,
        guard,
      ),
    ).rejects.toThrow(
      new ConflictException(
        'Node is revoked; its owner remains as recorded at revocation.',
      ),
    );
    expect(guard).not.toHaveBeenCalled();
    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('writes and records nothing when the caller’s check refuses (S20)', async () => {
    const { service, written, recorded } = setup();
    await expect(
      service.updateNode('realm-1', NODE.id, { owner: NEW_OWNER }, ACTOR, () =>
        Promise.reject(new Error('last node')),
      ),
    ).rejects.toThrow('last node');
    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('refuses an account whose deletion is under way or done, and writes nothing', async () => {
    for (const deletion of [deleting('pending'), deleting('done', 3_600_000)]) {
      const { service, written, recorded, locks } = setup(NODE, [deletion]);

      await expect(
        service.updateNode('realm-1', NODE.id, { owner: NEW_OWNER }, ACTOR),
      ).rejects.toThrow(
        new ConflictException(
          'ops-lead is being deleted, or was. Choose another account.',
        ),
      );
      expect(locks).toEqual(['update', 'account:sub-ops']);
      expect(written).toEqual([]);
      expect(recorded).toEqual([]);
    }
  });

  it('hands it to an account whose deletion is still pending past the longest Keycloak takes to answer', async () => {
    // Answered long ago and never settled -- the API stopped, or its
    // database failed under the settle -- so Keycloak alone says whether the
    // account is there, and `ownerFor` found it.
    const { service, written } = setup(NODE, [
      deleting('pending', DELETION_UNDER_WAY_MS + 1_000),
      deleting('pending', 3_600_000),
    ]);

    await service.updateNode('realm-1', NODE.id, { owner: NEW_OWNER }, ACTOR);
    expect(written).toEqual([
      { ownerSubject: 'sub-ops', ownerUsername: 'ops-lead' },
    ]);
  });

  it('writes and records nothing when the owner named is the owner it has', async () => {
    const { service, written, recorded } = setup();

    await service.updateNode(
      'realm-1',
      NODE.id,
      { owner: { subject: 'sub-commissioner', username: 'rhea' } },
      ACTOR,
    );

    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('leaves a revoked node with the owner it had when it was withdrawn', async () => {
    const { service, written, recorded } = setup({
      ...NODE,
      status: 'revoked',
    });

    await expect(
      service.updateNode('realm-1', NODE.id, { owner: NEW_OWNER }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('is not given to a commissioner whose account’s deletion has begun or is done', async () => {
    // Signed before the transaction, refused inside it under the account's
    // lock, where a deletion of it waits or is seen: no node is written.
    const { db, recorded, locks } = setup(NODE, [deleting('pending')]);
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {
        generateIdentity: () =>
          Promise.resolve({ id: 'anchornew', identity: Buffer.alloc(32) }),
        issueAnchorCred: () => Promise.resolve({ chain: Buffer.from('c') }),
      } as unknown as AnchorClient,
      {
        rootSeed: () => Buffer.alloc(32),
        resignable: () => Promise.resolve(true),
      } as unknown as RealmService,
      {} as SealService,
      { getOrThrow: () => 90 } as unknown as ConfigService,
    );
    jest
      .spyOn(
        service as unknown as { guardianRow: () => Promise<unknown> },
        'guardianRow',
      )
      .mockResolvedValue({ bootstrap: [] });

    await expect(
      service.commission({
        realm: {
          id: 'realm-1',
          name: 'office',
          parentRealmId: 'root',
          notAfter: new Date(Date.now() + 86_400_000),
          chain: '',
        } as unknown as RealmRow,
        name: 'gateway-2',
        description: '',
        issuedBy: NEW_OWNER,
      }),
    ).rejects.toThrow(
      new ConflictException(
        'ops-lead is being deleted, or was. Choose another account.',
      ),
    );
    expect(locks).toEqual(['account:sub-ops']);
    expect(recorded).toEqual([]);
  });

  it('is a 404 for a node that is not this realm’s', async () => {
    const { service } = setup(null);

    await expect(
      service.updateNode('realm-1', NODE.id, { owner: NEW_OWNER }, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('shows the owner in the node’s view', () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const row = { ...NODE, notAfter: at, issuedAt: at, lastRenewedAt: null };
    expect(toNodeView(row as never, null).owner).toEqual({
      subject: 'sub-commissioner',
      username: 'rhea',
    });
  });

  it('is named by its Keycloak id, and nothing that is not a UUID reaches a Keycloak path', async () => {
    for (const owner of ['.', '..', '../users', 'rhea', '']) {
      expect(
        await validate(plainToInstance(UpdateNodeDto, { owner })),
      ).not.toEqual([]);
      expect(
        await validate(plainToInstance(ListNodesDto, { owner })),
      ).not.toEqual([]);
    }
    const id = '0b6c1a5e-0000-4000-8000-0000000000cc';
    expect(
      await validate(plainToInstance(UpdateNodeDto, { owner: id })),
    ).toEqual([]);
    expect(
      await validate(plainToInstance(ListNodesDto, { owner: id })),
    ).toEqual([]);
  });

  it('requires nodes:write to change', () => {
    const perms = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      Object.getOwnPropertyDescriptor(
        ConfluxNodeController.prototype,
        'update',
      )!.value as object,
    ) as string[];

    expect(perms).toEqual(['nodes:write']);
  });

  describe('the account it is handed to', () => {
    const accounts = (user: Record<string, unknown>) =>
      new AccountsService(
        {
          getUser: jest.fn(() => Promise.resolve(user)),
          effectiveRealmRoles: jest.fn(() => Promise.resolve([])),
        } as unknown as KeycloakAdmin,
        {} as never,
        {} as Database,
        {} as never,
        {
          getOrThrow: () => ({ mode: 'local' }),
        } as unknown as ConfigService,
      );

    it('is an enabled person', async () => {
      await expect(
        accounts({
          id: 'sub-ops',
          username: 'ops-lead',
          enabled: true,
        }).ownerFor('sub-ops'),
      ).resolves.toEqual({ subject: 'sub-ops', username: 'ops-lead' });
    });

    it('is never a disabled account', async () => {
      await expect(
        accounts({
          id: 'sub-ops',
          username: 'ops-lead',
          enabled: false,
        }).ownerFor('sub-ops'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('is never a service account', async () => {
      await expect(
        accounts({
          id: 'sub-svc',
          username: 'service-account-guardian-audit',
          enabled: true,
          serviceAccountClientId: 'guardian-audit',
        }).ownerFor('sub-svc'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
