import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { RealmService } from '../realm/realm.service';
import { ConfluxNodeController } from './conflux-node.controller';
import { ConfluxNodeService } from './conflux-node.service';

describe('deleting a retired (revoked) node', () => {
  const REVOKED_NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    realmId: 'realm-1',
    name: 'rugged-05',
    anchorId: `anchor${'a'.repeat(51)}q`,
    role: 'member',
    status: 'revoked',
    revokedAt: new Date('2030-01-10T00:00:00.000Z'),
    revokedBy: 'sub-mgr',
  };
  const ACTOR = { subject: 'sub-mgr', username: 'mo', sourceAddr: '10.0.0.9' };

  const setup = (node: Record<string, unknown> | null = REVOKED_NODE) => {
    const deleted: unknown[] = [];
    const recorded: Record<string, unknown>[] = [];
    const locks: string[] = [];
    const tx = {
      // An account's advisory lock: only that one was asked for is kept.
      execute: () => {
        locks.push('account');
        return Promise.resolve({ rows: [] });
      },
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: () => Promise.resolve(node ? [node] : []),
            }),
          }),
        }),
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
      delete: () => ({
        where: (condition: unknown) => {
          deleted.push(condition);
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
    return { service, deleted, recorded, locks };
  };

  it('deletes a revoked node and records node-deleted in the same transaction', async () => {
    const { service, deleted, recorded } = setup();

    await service.remove('realm-1', REVOKED_NODE.id, ACTOR);

    expect(deleted).toHaveLength(1);
    expect(recorded).toEqual([
      {
        actorSubject: 'sub-mgr',
        actorUsername: 'mo',
        realmId: 'realm-1',
        nodeId: null,
        action: 'node-deleted',
        outcome: 'done',
        details: {
          name: 'rugged-05',
          anchorId: REVOKED_NODE.anchorId,
          role: 'member',
          revokedAt: '2030-01-10T00:00:00.000Z',
          revokedBy: 'sub-mgr',
        },
        sourceAddr: '10.0.0.9',
      },
    ]);
  });

  it('runs the caller’s check, its owner’s account held, and deletes nothing when it refuses (S20)', async () => {
    const { service, deleted, recorded, locks } = setup();
    const seen: unknown[] = [];
    await expect(
      service.remove('realm-1', REVOKED_NODE.id, ACTOR, (row) => {
        seen.push(row.id);
        return Promise.reject(new ConflictException('last node'));
      }),
    ).rejects.toThrow('last node');
    expect(seen).toEqual([REVOKED_NODE.id]);
    expect(locks).toEqual(['account']);
    expect(deleted).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('says an active node is to be revoked before the caller’s check is asked', async () => {
    const { service } = setup({ ...REVOKED_NODE, status: 'active' });
    const guard = jest.fn().mockResolvedValue(undefined);
    await expect(
      service.remove('realm-1', REVOKED_NODE.id, ACTOR, guard),
    ).rejects.toThrow('revoke it before deleting');
    expect(guard).not.toHaveBeenCalled();
  });

  it('refuses an active node with 409 Conflict and deletes nothing', async () => {
    const { service, deleted, recorded } = setup({
      ...REVOKED_NODE,
      status: 'active',
      revokedAt: null,
      revokedBy: null,
    });

    await expect(
      service.remove('realm-1', REVOKED_NODE.id, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(deleted).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('returns 404 for a node not in this realm', async () => {
    const { service, deleted, recorded } = setup(null);

    await expect(
      service.remove('realm-1', REVOKED_NODE.id, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(deleted).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('requires nodes:write (scoped to allocated sub-realms via RealmAccessService)', () => {
    const perms = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      Object.getOwnPropertyDescriptor(
        ConfluxNodeController.prototype,
        'remove',
      )!.value as object,
    ) as string[];

    expect(perms).toEqual(['nodes:write']);
  });
});
