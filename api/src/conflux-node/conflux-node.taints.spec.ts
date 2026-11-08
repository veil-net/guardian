import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { RealmService } from '../realm/realm.service';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Where a Taints order moved a node, as guardian writes it down: the newest
 * generation, whatever order two moves' writes land in.
 */
describe('a node’s move, written down', () => {
  const NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    anchorId: 'anchordb',
  };
  const sealed = (gen: string, taints: string[]) => ({
    plain: JSON.stringify({ gen, taints }),
  });

  const setup = (held: { plain: string } | null) => {
    const row: Record<string, unknown> = {
      ...NODE,
      taintGrant: held,
      taintsMovedAt: held ? new Date('2030-01-01T00:00:00Z') : null,
      taintsMovedBy: held ? 'sub-earlier' : null,
    };
    const written: Record<string, unknown>[] = [];
    const locks: string[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: (strength: string) => {
                locks.push(strength);
                return Promise.resolve([{ ...row }]);
              },
            }),
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values);
          Object.assign(row, values);
          return {
            where: () => ({ returning: () => Promise.resolve([{ ...row }]) }),
          };
        },
      }),
    };
    const sealer = {
      seal: (plaintext: Buffer) => ({ plain: plaintext.toString('utf8') }),
      open: (value: { plain: string }) => {
        if (value.plain === 'tampered')
          throw new Error('authentication failed');
        return Buffer.from(value.plain, 'utf8');
      },
    };
    const service = new ConfluxNodeService(
      {
        transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      } as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      sealer as unknown as SealService,
      {} as ConfigService,
    );
    return { service, written, locks, row };
  };

  it('writes a move newer than the one held, with the row locked', async () => {
    const { service, written, locks } = setup(sealed('4', ['ops']));

    const row = await service.recordTaintMove(NODE, {
      gen: 5n,
      taints: ['finance'],
      by: 'sub-1',
    });

    expect(locks).toEqual(['update']);
    expect(written).toHaveLength(1);
    expect(row).toMatchObject({
      taintGrant: sealed('5', ['finance']),
      taintsMovedBy: 'sub-1',
    });
  });

  it('keeps the newer move when an older one’s write lands after it', async () => {
    const { service, written } = setup(sealed('6', ['finance']));

    const row = await service.recordTaintMove(NODE, {
      gen: 5n,
      taints: ['ops'],
      by: 'sub-2',
    });

    expect(written).toEqual([]);
    expect(row).toMatchObject({
      taintGrant: sealed('6', ['finance']),
      taintsMovedBy: 'sub-earlier',
    });
  });

  it('writes the first move, and replaces a held one that will not unseal', async () => {
    const first = setup(null);
    await first.service.recordTaintMove(NODE, {
      gen: 1n,
      taints: [],
      by: 'sub-1',
    });
    expect(first.written).toHaveLength(1);

    const tampered = setup({ plain: 'tampered' });
    const row = await tampered.service.recordTaintMove(NODE, {
      gen: 2n,
      taints: ['ops'],
      by: 'sub-1',
    });
    expect(row).toMatchObject({ taintGrant: sealed('2', ['ops']) });
  });
});
