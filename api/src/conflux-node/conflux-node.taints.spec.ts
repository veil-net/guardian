import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import { sealedAt, type Sealed } from '../crypto/seal';
import type { Database } from '../database/database.module';
import { nodes } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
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
  const sealer = testSealer();
  /** A move sealed for `anchorId`'s row: the node's own, unless another's. */
  const sealed = (gen: string, taints: string[], anchorId = NODE.anchorId) =>
    sealer.seal(
      Buffer.from(JSON.stringify({ gen, taints })),
      sealedAt(nodes.taintGrant, anchorId),
    );
  /** The move a row holds, opened from where the node's own is sealed. */
  const opened = (row: Record<string, unknown>) =>
    JSON.parse(
      sealer
        .open(
          row.taintGrant as Sealed,
          sealedAt(nodes.taintGrant, NODE.anchorId),
        )
        .toString('utf8'),
    ) as { gen: string; taints: string[] };

  const setup = (held: Sealed | null) => {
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
    const service = new ConfluxNodeService(
      {
        transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      } as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      sealer,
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
    expect(row).toMatchObject({ taintsMovedBy: 'sub-1' });
    expect(opened(row)).toEqual({ gen: '5', taints: ['finance'] });
  });

  it('keeps the newer move when an older one’s write lands after it', async () => {
    const { service, written } = setup(sealed('6', ['finance']));

    const row = await service.recordTaintMove(NODE, {
      gen: 5n,
      taints: ['ops'],
      by: 'sub-2',
    });

    expect(written).toEqual([]);
    expect(row).toMatchObject({ taintsMovedBy: 'sub-earlier' });
    expect(opened(row)).toEqual({ gen: '6', taints: ['finance'] });
  });

  it('writes the first move, and replaces a held one that will not unseal', async () => {
    const first = setup(null);
    await first.service.recordTaintMove(NODE, {
      gen: 1n,
      taints: [],
      by: 'sub-1',
    });
    expect(first.written).toHaveLength(1);

    // Another node's move, copied onto this row: sealed for that row, it
    // does not open on this one, however new its generation.
    const moved = setup(sealed('9', ['finance'], 'anchorother'));
    const row = await moved.service.recordTaintMove(NODE, {
      gen: 2n,
      taints: ['ops'],
      by: 'sub-1',
    });
    expect(moved.written).toHaveLength(1);
    expect(opened(row)).toEqual({ gen: '2', taints: ['ops'] });
  });
});
