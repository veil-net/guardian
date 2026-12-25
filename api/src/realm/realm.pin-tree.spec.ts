import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { AnchorClient } from '../anchor/anchor.client';
import { sealedAt } from '../crypto/seal';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { realms } from '../database/schema';
import { arrayRow, pgStandIn } from '../testing/pg-stand-in';
import { testSealer } from '../testing/sealer';
import type { RealmChainVerifier } from './realm.chain';
import { RealmService } from './realm.service';

describe('RealmService.pinTree', () => {
  const pg = pgStandIn();
  const sealer = testSealer();
  const db = drizzle({
    client: pg.client,
    schema,
  } as never) as unknown as Database;
  const service = new RealmService(
    db,
    {} as AnchorClient,
    {} as RealmChainVerifier,
    sealer,
    {} as ConfigService,
  );

  const seed = Buffer.alloc(32, 7);
  const notAfter = new Date('2027-01-01T00:00:00.000Z');
  const severedAt = new Date('2026-12-31T00:00:00.000Z');
  const rootRow = {
    id: 'root-id',
    parentRealmId: null,
    name: 'root',
    description: null,
    realmId: 'realm-root',
    rootPublicKey: 'aa',
    rootSeed: sealer.seal(seed, sealedAt(realms.rootSeed, 'realm-root')),
    chain: Buffer.from('root-chain').toString('base64'),
    notAfter,
    pathLen: 1,
    depth: 0,
    cidr: null,
    status: 'active',
    createdBy: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    archivedAt: null,
  };

  beforeEach(() => pg.reset());

  it('returns null when no root realm row exists', async () => {
    await expect(service.pinTree()).resolves.toBeNull();
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0].text).toMatch(/left join "guardian"/i);
  });

  it('returns the root realm joined with its guardian row', async () => {
    pg.answers.push([
      /from "realms"/i,
      [[...arrayRow(realms, rootRow), 'gen-hex', severedAt]],
    ]);

    const tree = await service.pinTree();
    expect(tree).toEqual({
      genesis: 'gen-hex',
      chain: Buffer.from('root-chain'),
      rootSeed: seed,
      notAfter,
      severedAt,
    });
  });

  it('throws ServiceUnavailableException when a root realm exists without a guardian row', async () => {
    pg.answers.push([
      /from "realms"/i,
      [[...arrayRow(realms, rootRow), null, null]],
    ]);

    await expect(service.pinTree()).rejects.toThrow(
      new ServiceUnavailableException('No realm credential is installed.'),
    );
  });
});
