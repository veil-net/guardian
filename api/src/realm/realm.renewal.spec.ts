import type { ConfigService } from '@nestjs/config';
import { is, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { AnchorClient } from '../anchor/anchor.client';
import { CredentialLink_Kind } from '../anchor/gen/anchor/v1/credentials';
import { sealedAt } from '../crypto/seal';
import type { Database } from '../database/database.module';
import { guardian, realms, type RealmRow } from '../database/schema';
import { testSealer } from '../testing/sealer';
import type { RealmChainVerifier, VerifiedChain } from './realm.chain';
import { RealmService } from './realm.service';

/**
 * What a renewal of this guardian's own delegation re-signs beneath it, with
 * the signer and the database reduced to fakes: everything, once, for a chain
 * that changed something; nothing for one that changed nothing; and a
 * sub-realm whose re-sign failed is due again on the next pass rather than at
 * its own expiry, without holding up the others.
 */
describe('RealmService delegation renewal', () => {
  const DAY = 86_400_000;
  const ALL = {
    telemetry: true,
    block: true,
    taint: true,
    subnets: true,
    policy: true,
    data: true,
    defense: true,
    discovery: true,
    protect: true,
    dataNode: true,
  };

  /** Each realm's seed sealed for its row, as the root's is opened from there. */
  const sealer = testSealer();

  const realm = (name: string, over: Partial<RealmRow> = {}): RealmRow =>
    ({
      id: name,
      name,
      parentRealmId: 'root',
      status: 'active',
      realmId: `realm-${name}`,
      rootPublicKey: Buffer.from(name).toString('hex'),
      rootSeed: sealer.seal(
        Buffer.alloc(32),
        sealedAt(realms.rootSeed, `realm-${name}`),
      ),
      chain: Buffer.from(`chain-${name}`).toString('base64'),
      notAfter: new Date(Date.now() + 5 * DAY),
      pathLen: 0,
      updatedAt: new Date(Date.now() - DAY),
      ...over,
    }) as RealmRow;

  const setup = () => {
    const root = realm('root', {
      parentRealmId: null,
      pathLen: 1,
      notAfter: new Date('2027-01-01T00:00:00.000Z'),
      updatedAt: new Date(Date.now() - 60_000),
    });
    const children = [realm('a'), realm('b'), realm('c')];
    const updates: Record<string, unknown>[] = [];
    let failFor: string | null = null;
    let signedWindow = root.notAfter;

    const query = (rows: () => unknown[]) => ({
      where: () => {
        const result = Promise.resolve(rows());
        return Object.assign(result, {
          limit: () => Promise.resolve([root]),
        });
      },
      limit: () => Promise.resolve(rows()),
    });
    const db = {
      select: () => ({
        from: (table: unknown) =>
          table === guardian
            ? query(() => [{ genesis: 'ab', severedAt: null }])
            : query(() => children),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            updates.push(values);
            return Object.assign(Promise.resolve(), {
              returning: () => Promise.resolve([{ ...root, ...values }]),
            });
          },
        }),
      }),
      transaction: <T>(fn: (tx: Database) => Promise<T>) => fn(db),
    } as unknown as Database;

    const anchor = {
      issueRealmCred: (request: { subjectPublicKey: Buffer }) => {
        const name = request.subjectPublicKey.toString();
        return name === failFor
          ? Promise.reject(new Error('anchord is restarting'))
          : Promise.resolve({ chain: Buffer.from(`renewed-${name}`) });
      },
      inspectCredential: () =>
        Promise.resolve({
          links: [
            {
              kind: CredentialLink_Kind.KIND_REALM,
              caps:
                (1n << 16n) |
                (1n << 17n) |
                (1n << 18n) |
                (1n << 19n) |
                (1n << 20n) |
                (1n << 21n) |
                (1n << 22n) |
                (1n << 23n) |
                (1n << 24n) |
                (1n << 25n),
            },
          ],
        }),
    } as unknown as AnchorClient;
    const verifier = {
      verify: (): Promise<VerifiedChain> =>
        Promise.resolve({
          realmPath: ['genesis', root.realmId],
          pathLen: 1,
          grants: ALL,
          maxRealms: 0,
          maxNodes: 0,
          notBefore: new Date(),
          notAfter: signedWindow,
        }),
    } as unknown as RealmChainVerifier;
    const config = {
      getOrThrow: (key: string) =>
        ({ 'guardian.delegationDays': 180, 'guardian.renewalLeadDays': 14 })[
          key
        ],
    } as unknown as ConfigService;
    const service = new RealmService(db, anchor, verifier, sealer, config);
    const resigned = () =>
      updates
        .map((u) => Buffer.from(u.chain as string, 'base64').toString())
        .filter((chain) => chain.startsWith('renewed-'))
        .map((chain) => chain.slice('renewed-'.length));

    return {
      service,
      root,
      children,
      updates,
      resigned,
      failFor: (name: string | null) => (failFor = name),
      signs: (notAfter: Date) => (signedWindow = notAfter),
    };
  };

  it('re-signs the rest when one fails, and that one on the next pass', async () => {
    const { service, children, resigned, failFor } = setup();
    failFor('b');

    await expect(service.renewDelegations({ all: true })).resolves.toBe(2);
    expect(resigned().sort()).toEqual(['a', 'c']);

    // Written, the two now postdate the root's chain; the one that failed does
    // not, and is due on that alone however far its own expiry is.
    failFor(null);
    for (const child of children) {
      child.notAfter = new Date(Date.now() + 100 * DAY);
      if (child.name !== 'b') child.updatedAt = new Date();
    }
    await expect(service.renewDelegations()).resolves.toBe(1);
    expect(resigned().at(-1)).toBe('b');
  });

  it('leaves a renamed realm as due as it was: a name is not a signature', async () => {
    const { service, updates } = setup();

    await service.rename('root', { name: 'renamed' }, 'subject-1');
    expect(updates).toStrictEqual([{ name: 'renamed' }]);
  });

  it('throws 409 Realm is archived when the realm is archived between check and rename UPDATE', async () => {
    const { service } = setup();
    const db = (service as unknown as { db: Database }).db;
    jest.spyOn(db, 'update').mockReturnValueOnce({
      set: () => ({
        where: () => ({
          returning: () => Promise.resolve([]),
        }),
      }),
    } as never);

    await expect(
      service.rename('root', { name: 'renamed' }, 'subject-1'),
    ).rejects.toThrow('Realm is archived');
  });

  it('adopts a renewal that changes nothing material as nothing at all', async () => {
    const { service, root, updates } = setup();

    // The same date, budget, powers and severed date, in a new signature.
    await expect(
      service.adoptRenewedChain('bmV3', root.notAfter, null),
    ).resolves.toBe(false);
    expect(updates).toEqual([]);
  });

  it('adopts a later end, and re-signs every sub-realm under it', async () => {
    const { service, root, resigned, signs } = setup();
    const later = new Date(root.notAfter.getTime() + 30 * DAY);
    signs(later);

    await expect(service.adoptRenewedChain('bmV3', later, null)).resolves.toBe(
      true,
    );
    expect(resigned().sort()).toEqual(['a', 'b', 'c']);
  });

  it('recovers from an expired delegation when reading held grants fails with ErrCredExpired', async () => {
    const { service, root, resigned, signs } = setup();
    const later = new Date(root.notAfter.getTime() + 30 * DAY);
    signs(later);
    jest
      .spyOn(service, 'chainInfo')
      .mockRejectedValueOnce(new Error('credential expired'));

    await expect(service.adoptRenewedChain('bmV3', later, null)).resolves.toBe(
      true,
    );
    expect(resigned().sort()).toEqual(['a', 'b', 'c']);
  });

  it('re-signs active sub-realms lacking capabilities the parent grants, leaving current ones alone', async () => {
    const { service, children, resigned } = setup();
    for (const child of children) {
      child.notAfter = new Date(Date.now() + 100 * DAY);
      child.updatedAt = new Date();
    }
    const FOUR_CAPS = (1n << 16n) | (1n << 17n) | (1n << 18n) | (1n << 19n);
    const TEN_CAPS =
      FOUR_CAPS |
      (1n << 20n) |
      (1n << 21n) |
      (1n << 22n) |
      (1n << 23n) |
      (1n << 24n) |
      (1n << 25n);
    const inspectCredential = jest.fn((chain: Buffer) => {
      const name = chain.toString();
      if (name === 'chain-b') {
        return Promise.reject(new Error('transient parse error'));
      }
      const caps = name === 'chain-a' ? FOUR_CAPS : TEN_CAPS;
      const links =
        name === 'chain-c'
          ? [
              { kind: CredentialLink_Kind.KIND_REALM, caps },
              { kind: CredentialLink_Kind.KIND_ANCHOR, caps: 0n },
            ]
          : [{ kind: CredentialLink_Kind.KIND_REALM, caps }];
      return Promise.resolve({ links });
    });
    (
      service as unknown as {
        anchor: { inspectCredential: typeof inspectCredential };
      }
    ).anchor.inspectCredential = inspectCredential;

    await expect(service.renewDelegations()).resolves.toBe(1);
    expect(inspectCredential).toHaveBeenCalledTimes(3);
    expect(resigned()).toEqual(['a']);
  });

  it('fails closed and re-signs a sub-realm whose inspected chain has no KIND_REALM link', async () => {
    const { service, children, resigned } = setup();
    for (const child of children) {
      child.notAfter = new Date(Date.now() + 100 * DAY);
      child.updatedAt = new Date();
    }
    const inspectCredential = jest.fn((chain: Buffer) => {
      const name = chain.toString();
      if (name === 'chain-a') return Promise.resolve({ links: [] });
      if (name === 'chain-b') {
        return Promise.resolve({
          links: [{ kind: CredentialLink_Kind.KIND_ANCHOR, caps: 0n }],
        });
      }
      return Promise.resolve({
        links: [
          {
            kind: CredentialLink_Kind.KIND_REALM,
            caps:
              (1n << 16n) |
              (1n << 17n) |
              (1n << 18n) |
              (1n << 19n) |
              (1n << 20n) |
              (1n << 21n) |
              (1n << 22n) |
              (1n << 23n) |
              (1n << 24n) |
              (1n << 25n),
          },
        ],
      });
    });
    (
      service as unknown as {
        anchor: { inspectCredential: typeof inspectCredential };
      }
    ).anchor.inspectCredential = inspectCredential;

    await expect(service.renewDelegations()).resolves.toBe(2);
    expect(resigned().sort()).toEqual(['a', 'b']);
  });

  it('adopts a renewed chain when only maxNodes or maxRealms changed', async () => {
    const { service, root, resigned, signs } = setup();
    signs(root.notAfter);
    jest.spyOn(service, 'chainInfo').mockResolvedValueOnce({
      grants: {
        telemetry: true,
        subnets: true,
        block: true,
        taint: true,
        policy: true,
        data: true,
        defense: true,
        discovery: true,
        protect: true,
        dataNode: true,
      },
      maxRealms: 2,
      maxNodes: 20,
    });
    const verifyOwnSpy = jest
      .spyOn(
        service as unknown as {
          verifyOwn: () => Promise<{
            notAfter: Date;
            pathLen: number;
            maxRealms: number;
            maxNodes: number;
            grants: Record<string, boolean>;
          }>;
        },
        'verifyOwn',
      )
      .mockResolvedValueOnce({
        notAfter: root.notAfter,
        pathLen: root.pathLen,
        maxRealms: 5,
        maxNodes: 50,
        grants: {
          telemetry: true,
          subnets: true,
          block: true,
          taint: true,
          policy: true,
          data: true,
          defense: true,
          discovery: true,
          protect: true,
          dataNode: true,
        },
      });

    await expect(
      service.adoptRenewedChain('bmV3', root.notAfter, null),
    ).resolves.toBe(true);
    expect(verifyOwnSpy).toHaveBeenCalledTimes(1);
    expect(resigned().sort()).toEqual(['a', 'b', 'c']);
  });

  it('stamps updatedAt with Postgres clock_timestamp() in replaceRootChain (with and without onWrite) and renewDelegations', async () => {
    const dialect = new PgDialect();
    const assertClockTimestamp = (values: Record<string, unknown>) => {
      expect(values.updatedAt).not.toBeInstanceOf(Date);
      expect(is(values.updatedAt, SQL)).toBe(true);
      expect(dialect.sqlToQuery(values.updatedAt as SQL).sql).toBe(
        'clock_timestamp()',
      );
    };

    // Without onWrite (direct UPDATE) + child re-signs
    const first = setup();
    const later = new Date(first.root.notAfter.getTime() + 30 * DAY);
    first.signs(later);
    await expect(
      first.service.adoptRenewedChain('bmV3', later, null),
    ).resolves.toBe(true);
    expect(first.updates).toHaveLength(4); // 1 root + 3 children
    for (const u of first.updates) assertClockTimestamp(u);

    // With onWrite (transactional UPDATE) + child re-signs
    const second = setup();
    second.signs(later);
    const onWrite = jest.fn(() => Promise.resolve());
    await expect(
      second.service.adoptRenewedChain('bmV3', later, null, onWrite),
    ).resolves.toBe(true);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(second.updates).toHaveLength(4);
    for (const u of second.updates) assertClockTimestamp(u);
  });

  it('defers cleanly without issuing sub-realm credentials when reading parent grants fails transiently', async () => {
    const { service, updates, resigned } = setup();
    jest
      .spyOn(service, 'grants')
      .mockRejectedValueOnce(new Error('anchord unavailable'));
    const issueSpy = jest.spyOn(
      (service as unknown as { anchor: AnchorClient }).anchor,
      'issueRealmCred',
    );

    await expect(service.renewDelegations({ all: true })).resolves.toBe(0);
    expect(issueSpy).not.toHaveBeenCalled();
    expect(resigned()).toEqual([]);
    expect(updates).toEqual([]);
  });
});
