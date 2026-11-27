import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import { sealedAt } from '../crypto/seal';
import type { Database } from '../database/database.module';
import { realms, type RealmRow } from '../database/schema';
import { testSealer } from '../testing/sealer';
import type { RealmChainVerifier } from './realm.chain';
import { RealmService } from './realm.service';

/**
 * A sub-realm minted while a renewal of this guardian's own delegation is
 * adopted. It is signed under the guardian realm's chain as read before the
 * signing; if that chain was replaced meanwhile, the renewal's re-sign pass
 * could not see the new row, and nothing would ever re-sign it.
 */
describe('RealmService.mint, against a renewal adopted while it signs', () => {
  /** The root's seed opened from its row, and the sub-realm's sealed for its own. */
  const sealer = testSealer();
  const root = {
    id: 'root',
    parentRealmId: null,
    depth: 0,
    pathLen: 1,
    realmId: 'realm-root',
    rootSeed: sealer.seal(
      Buffer.alloc(32),
      sealedAt(realms.rootSeed, 'realm-root'),
    ),
    chain: Buffer.from('chain-before').toString('base64'),
    notAfter: new Date('2027-01-01T00:00:00.000Z'),
  } as unknown as RealmRow;

  const setup = (chainAtInsert: string) => {
    const inserted: unknown[] = [];
    const locks: string[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: (strength: string) => {
              locks.push(strength);
              return Promise.resolve([{ chain: chainAtInsert }]);
            },
          }),
        }),
      }),
      insert: () => ({
        values: (row: unknown) => {
          inserted.push(row);
          return {
            returning: () =>
              Promise.resolve([{ id: 'new', ...(row as object) }]),
          };
        },
      }),
    };
    const db = {
      transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx),
    } as unknown as Database;
    const anchor = {
      generateRealmRoot: () =>
        Promise.resolve({
          realmId: 'realm-new',
          publicKey: Buffer.from('pub'),
          seed: Buffer.alloc(32),
        }),
      issueRealmCred: () => Promise.resolve({ chain: Buffer.from('signed') }),
      generateIdentity: () =>
        Promise.resolve({ id: 'anchor-admin', identity: Buffer.alloc(32) }),
      issueAnchorCred: () => Promise.resolve({ chain: Buffer.from('admin') }),
    } as unknown as AnchorClient;
    const verifier = {
      read: () => Promise.resolve({}),
    } as unknown as RealmChainVerifier;
    const config = {
      getOrThrow: () => 180,
    } as unknown as ConfigService;
    const service = new RealmService(db, anchor, verifier, sealer, config);
    // What mint does around the race, stood in: the tree's root, a free range,
    // the guardian row, the root's grants, and the admin node beside the realm.
    const stub = (name: string, value: unknown) =>
      jest
        .spyOn(service as unknown as Record<string, () => unknown>, name)
        .mockImplementation(() => value);
    const rootRead = stub('root', Promise.resolve(root));
    stub('assertUsable', Promise.resolve());
    stub('guardianRow', Promise.resolve({ genesis: 'ab' }));
    stub('grants', Promise.resolve({}));
    const prepareAdminNode = stub(
      'prepareAdminNode',
      Promise.resolve({ chain: 'YWRtaW4=' }),
    );
    stub('insertAdminNode', Promise.resolve());

    const mint = () =>
      service.mint({
        name: 'office',
        description: '',
        cidr: '10.20.0.0/24',
        createdBy: 'admin',
      });

    return { mint, inserted, locks, rootRead, prepareAdminNode };
  };

  it('creates the sub-realm when the guardian realm still holds the chain it signed under', async () => {
    const { mint, inserted, locks } = setup(root.chain);

    await expect(mint()).resolves.toMatchObject({ id: 'new' });
    expect(inserted).toHaveLength(1);
    // Its seed sealed for its own row, where every later signing opens it.
    const [{ rootSeed }] = inserted as RealmRow[];
    expect(
      sealer.open(rootSeed, sealedAt(realms.rootSeed, 'realm-new')),
    ).toEqual(Buffer.alloc(32));
    // Held for share, so a renewal still to be adopted waits, then sees it.
    expect(locks).toEqual(['share']);
  });

  it("reads the guardian realm once, its admin node's window included", async () => {
    // mint has checked the root's pathLen ≥ 1, so the sub-realm's admin node
    // is signed clamped to the sub-realm without the root read again.
    const { mint, rootRead, prepareAdminNode } = setup(root.chain);
    prepareAdminNode.mockRestore();

    await expect(mint()).resolves.toMatchObject({ id: 'new' });
    expect(rootRead).toHaveBeenCalledTimes(1);
  });

  it('creates nothing when the guardian realm was renewed while it signed', async () => {
    const { mint, inserted } = setup(
      Buffer.from('chain-after').toString('base64'),
    );

    await expect(mint()).rejects.toThrow(ConflictException);
    await expect(mint()).rejects.toThrow(
      /renewed while the sub-realm was being signed/,
    );
    expect(inserted).toEqual([]);
  });
});
