import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import { REQUIRED_ROLES_KEY } from '../auth/decorators';
import { GuardianRole, REALM_MEMBER } from '../auth/roles';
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
    const tx = {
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
    return { service, deleted, recorded };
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

  it('is guarded by Manager role (or scoped realm operator via RealmAccessService)', () => {
    const roles = Reflect.getMetadata(
      REQUIRED_ROLES_KEY,
      Object.getOwnPropertyDescriptor(
        ConfluxNodeController.prototype,
        'remove',
      )!.value as object,
    ) as string[];

    expect(roles).toEqual([GuardianRole.Manager, REALM_MEMBER]);
  });
});
