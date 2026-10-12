import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { RealmService } from '../realm/realm.service';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * A renewal racing a revoke. The chain is signed between reading the node and
 * writing it back, so a revoke can commit in between; the write is the one
 * that decides, and a node it no longer finds active is refused, with nothing
 * handed over.
 */
describe('ConfluxNodeService.renew, against a revoke', () => {
  const NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    realmId: 'realm',
    anchorId: 'anchornode',
    status: 'active',
    renewalSecret: Buffer.from('secret'),
    taints: null,
  };

  const setup = (written: { id: string }[]) => {
    const where = jest.fn(() => ({
      returning: jest.fn(() => Promise.resolve(written)),
    }));
    const recorded: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([NODE]) }),
        }),
      }),
      update: () => ({ set: () => ({ where }) }),
      insert: () => ({
        values: (row: unknown) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const anchor = {
      issueAnchorCred: jest.fn(() =>
        Promise.resolve({ chain: Buffer.from('chain') }),
      ),
    };
    const realms = {
      findOne: () =>
        Promise.resolve({
          name: 'office',
          status: 'active',
          parentRealmId: 'root',
          notAfter: new Date(Date.now() + 30 * 86_400_000),
          chain: Buffer.from('parent').toString('base64'),
        }),
      rootSeed: () => Buffer.alloc(32),
    };
    const service = new ConfluxNodeService(
      db as unknown as Database,
      anchor as unknown as AnchorClient,
      realms as unknown as RealmService,
      { open: (b: Buffer) => b } as unknown as SealService,
      { getOrThrow: () => 90 } as unknown as ConfigService,
    );
    jest.spyOn(service, 'bootstrap').mockResolvedValue([]);

    return {
      renew: () => service.renew(NODE.id, 'secret', NODE.anchorId, '10.0.0.9'),
      where,
      recorded,
    };
  };

  it('hands the chain over while the node is still active', async () => {
    const { renew, recorded } = setup([{ id: NODE.id }]);

    await expect(renew()).resolves.toMatchObject({
      chain: Buffer.from('chain').toString('base64'),
    });
    expect(recorded).toEqual([expect.objectContaining({ outcome: 'renewed' })]);
  });

  it('refuses, and records why, when a revoke committed while it signed', async () => {
    const { renew, where, recorded } = setup([]);

    await expect(renew()).rejects.toThrow(ForbiddenException);
    expect(where).toHaveBeenCalledTimes(1);
    expect(recorded).toEqual([
      expect.objectContaining({
        outcome: 'refused',
        reason: 'the node was revoked while it renewed',
      }),
    ]);
  });
});
