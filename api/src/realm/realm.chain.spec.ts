import type { ConfigService } from '@nestjs/config';
import type { AnchorClient } from '../anchor/anchor.client';
import { CredentialLink_Kind } from '../anchor/gen/anchor/v1/credentials';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { RealmRow } from '../database/schema';
import {
  grantsOf,
  pathBudget,
  quotaBudget,
  type Grants,
  type RealmChainVerifier,
} from './realm.chain';
import { RealmService } from './realm.service';

/**
 * The delegation budget, against anchor's arithmetic (`narrow` in
 * `internal/realm/realm.go`), which is what refuses to sign past it.
 */
describe('pathBudget', () => {
  it('is the last pathLen when nothing above left less', () => {
    // genesis → traveller's realm (7) → this guardian (pathLen 1)
    expect(pathBudget([7, 1])).toBe(1);
    expect(pathBudget([6, 0])).toBe(0);
  });

  it('is never more than a link above left, less the levels spent', () => {
    // A guardian signed pathLen 5 beneath a realm that allowed only 1 more
    // level has none left, whatever its own link says.
    expect(pathBudget([1, 5])).toBe(0);
    expect(pathBudget([3, 7, 7])).toBe(1);
  });

  it('counts down from seven below the genesis', () => {
    expect(pathBudget([255])).toBe(6);
    expect(pathBudget([])).toBe(7);
    expect(pathBudget(new Array<number>(9).fill(255))).toBe(0);
  });
});

describe('quotaBudget', () => {
  it('returns 0 (unlimited) when all links are 0 or empty', () => {
    expect(quotaBudget([])).toBe(0);
    expect(quotaBudget([0, 0])).toBe(0);
  });

  it('returns the minimum positive limit across delegation links', () => {
    expect(quotaBudget([0, 50, 0])).toBe(50);
    expect(quotaBudget([100, 25, 50])).toBe(25);
    expect(quotaBudget([5, 0, 12])).toBe(5);
  });
});

describe('grantsOf', () => {
  const TELEMETRY = 1n << 16n;
  const SUBNETS = 1n << 17n;
  const BLOCK = 1n << 18n;
  const TAINT = 1n << 19n;
  const POLICY = 1n << 20n;
  const DATA = 1n << 21n;
  const DEFENSE = 1n << 22n;
  const DISCOVERY = 1n << 23n;
  const PROTECT = 1n << 24n;
  const DATA_NODE = 1n << 25n;
  const ALL = 1n << 63n;

  const EVERY_KEY = [
    'telemetry',
    'subnets',
    'block',
    'taint',
    'policy',
    'data',
    'defense',
    'discovery',
    'protect',
    'dataNode',
  ] as const;

  it.each([
    ['telemetry', TELEMETRY],
    ['subnets', SUBNETS],
    ['block', BLOCK],
    ['taint', TAINT],
    ['policy', POLICY],
    ['data', DATA],
    ['defense', DEFENSE],
    ['discovery', DISCOVERY],
    ['protect', PROTECT],
    ['dataNode', DATA_NODE],
  ] as const)('reads the individual %s bit', (power, bit) => {
    const grants = grantsOf([bit]);
    expect(grants[power]).toBe(true);
    for (const other of EVERY_KEY) {
      if (other !== power) expect(grants[other]).toBe(false);
    }
  });

  it('treats ALL as granting every power', () => {
    expect(grantsOf([ALL])).toEqual({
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
    });
  });

  it('intersects powers across delegation links', () => {
    expect(grantsOf([ALL, TELEMETRY | POLICY | DATA | DEFENSE])).toEqual({
      telemetry: true,
      block: false,
      taint: false,
      subnets: false,
      policy: true,
      data: true,
      defense: true,
      discovery: false,
      protect: false,
      dataNode: false,
    });
    expect(grantsOf([POLICY | DATA, DATA])).toEqual({
      telemetry: false,
      block: false,
      taint: false,
      subnets: false,
      policy: false,
      data: true,
      defense: false,
      discovery: false,
      protect: false,
      dataNode: false,
    });
  });

  it('fails closed for empty links, zero caps, and unknown reserved bits', () => {
    const NONE = {
      telemetry: false,
      block: false,
      taint: false,
      subnets: false,
      policy: false,
      data: false,
      defense: false,
      discovery: false,
      protect: false,
      dataNode: false,
    };
    expect(grantsOf([])).toEqual(NONE);
    expect(grantsOf([0n])).toEqual(NONE);
    expect(grantsOf([ALL, 0n])).toEqual(NONE);
    expect(grantsOf([1n << 26n])).toEqual(NONE);
  });
});

describe('RealmService.grantsFor', () => {
  const makeGrants = (defense: boolean): Grants => ({
    telemetry: true,
    block: true,
    taint: true,
    subnets: true,
    policy: true,
    data: true,
    defense,
    discovery: true,
    protect: true,
    dataNode: true,
  });

  const makeService = (rootDefense: boolean, childCaps: bigint) => {
    const inspectCredential = jest.fn(() =>
      Promise.resolve({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: childCaps }],
      }),
    );
    const service = new RealmService(
      {} as Database,
      { inspectCredential } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(service, 'grants').mockResolvedValue(makeGrants(rootDefense));
    return { service, inspectCredential };
  };

  it('returns root grants directly for the root realm', async () => {
    const { service, inspectCredential } = makeService(true, 0n);
    const root = {
      parentRealmId: null,
      chain: Buffer.from('root').toString('base64'),
    } as RealmRow;
    const grants = await service.grantsFor(root);
    expect(grants.defense).toBe(true);
    expect(inspectCredential).not.toHaveBeenCalled();
  });

  it('intersects root grants with inspected sub-realm chain links and caches per realm.id', async () => {
    const DEFENSE = 1n << 22n;
    const subWithDefense = {
      id: 'sub-1',
      parentRealmId: 'root-id',
      chain: Buffer.from('sub-defense').toString('base64'),
    } as RealmRow;
    const subWithoutDefense = {
      id: 'sub-2',
      parentRealmId: 'root-id',
      chain: Buffer.from('sub-no-defense').toString('base64'),
    } as RealmRow;

    const granted = makeService(true, DEFENSE);
    expect((await granted.service.grantsFor(subWithDefense)).defense).toBe(
      true,
    );
    expect((await granted.service.grantsFor(subWithDefense)).defense).toBe(
      true,
    );
    expect(granted.inspectCredential).toHaveBeenCalledTimes(1);

    const childMissing = makeService(true, 1n << 24n);
    expect(
      (await childMissing.service.grantsFor(subWithoutDefense)).defense,
    ).toBe(false);

    const rootMissing = makeService(false, DEFENSE);
    expect((await rootMissing.service.grantsFor(subWithDefense)).defense).toBe(
      false,
    );
  });

  it('replaces and evicts the old chain entry when a sub-realm rotates its chain', async () => {
    const DEFENSE = 1n << 22n;
    const PROTECT = 1n << 24n;
    const inspectCredential = jest
      .fn()
      .mockResolvedValueOnce({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: DEFENSE }],
      })
      .mockResolvedValueOnce({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: PROTECT }],
      });
    const service = new RealmService(
      {} as Database,
      { inspectCredential } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(service, 'grants').mockResolvedValue(makeGrants(true));

    const v1 = {
      id: 'sub-rot',
      parentRealmId: 'root-id',
      chain: Buffer.from('chain-v1').toString('base64'),
    } as RealmRow;
    const v2 = {
      id: 'sub-rot',
      parentRealmId: 'root-id',
      chain: Buffer.from('chain-v2').toString('base64'),
    } as RealmRow;

    expect((await service.grantsFor(v1)).defense).toBe(true);
    expect((await service.grantsFor(v2)).defense).toBe(false);
    expect((await service.grantsFor(v2)).protect).toBe(true);
    expect(inspectCredential).toHaveBeenCalledTimes(2);
    const cache = (
      service as unknown as { childGrantsCache: Map<string, unknown> }
    ).childGrantsCache;
    expect(cache.size).toBe(1);
    expect(cache.has('sub-rot')).toBe(true);
  });

  it('evicts childGrantsCache when a sub-realm is archived', async () => {
    const DEFENSE = 1n << 22n;
    const archivedRow = {
      id: 'sub-arch',
      name: 'office',
      parentRealmId: 'root-id',
      status: 'archived',
      archivedAt: new Date(),
      chain: Buffer.from('chain-arch').toString('base64'),
    } as RealmRow;
    const activeRow = {
      ...archivedRow,
      status: 'active',
      archivedAt: null,
    } as RealmRow;

    const tx = {
      select: jest
        .fn()
        .mockReturnValueOnce({
          from: () => ({
            where: () => ({
              for: () => Promise.resolve([activeRow]),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: () => ({
            where: () => Promise.resolve([{ count: 0 }]),
          }),
        }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve([archivedRow]),
          }),
        }),
      }),
    };
    const db = {
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    } as unknown as Database;
    const inspectCredential = jest.fn(() =>
      Promise.resolve({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: DEFENSE }],
      }),
    );
    const service = new RealmService(
      db,
      { inspectCredential } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(service, 'grants').mockResolvedValue(makeGrants(true));

    await service.grantsFor(activeRow);
    const cache = (
      service as unknown as { childGrantsCache: Map<string, unknown> }
    ).childGrantsCache;
    expect(cache.has(activeRow.id)).toBe(true);

    await service.archive(activeRow.id, 'admin');
    expect(cache.has(activeRow.id)).toBe(false);
  });

  it('does not re-insert into childGrantsCache if archive() completes while grants() is awaiting', async () => {
    const DEFENSE = 1n << 22n;
    const archivedRow = {
      id: 'sub-race',
      name: 'office-race',
      parentRealmId: 'root-id',
      status: 'archived',
      archivedAt: new Date(),
      chain: Buffer.from('chain-race').toString('base64'),
    } as RealmRow;
    const activeRow = {
      ...archivedRow,
      status: 'active',
      archivedAt: null,
    } as RealmRow;

    const tx = {
      select: jest
        .fn()
        .mockReturnValueOnce({
          from: () => ({
            where: () => ({
              for: () => Promise.resolve([activeRow]),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: () => ({
            where: () => Promise.resolve([{ count: 0 }]),
          }),
        }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve([archivedRow]),
          }),
        }),
      }),
    };
    const db = {
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    } as unknown as Database;
    const inspectCredential = jest.fn(() =>
      Promise.resolve({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: DEFENSE }],
      }),
    );
    const service = new RealmService(
      db,
      { inspectCredential } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );

    let resolveGrants!: (g: Grants) => void;
    jest.spyOn(service, 'grants').mockImplementation(
      () =>
        new Promise<Grants>((resolve) => {
          resolveGrants = resolve;
        }),
    );

    const pendingGrants = service.grantsFor(activeRow);
    await service.archive(activeRow.id, 'admin');
    resolveGrants(makeGrants(true));
    await pendingGrants;

    const cache = (
      service as unknown as { childGrantsCache: Map<string, unknown> }
    ).childGrantsCache;
    expect(cache.has(activeRow.id)).toBe(false);
  });

  it('evicts a rejected inspectCredential entry and retries cleanly on the next call', async () => {
    const DEFENSE = 1n << 22n;
    const inspectCredential = jest
      .fn()
      .mockRejectedValueOnce(new Error('transient RPC failure'))
      .mockResolvedValueOnce({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: DEFENSE }],
      });
    const service = new RealmService(
      {} as Database,
      { inspectCredential } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(service, 'grants').mockResolvedValue(makeGrants(true));

    const sub = {
      id: 'sub-retry',
      parentRealmId: 'root-id',
      chain: Buffer.from('chain-retry').toString('base64'),
    } as RealmRow;

    await expect(service.grantsFor(sub)).rejects.toThrow(
      'transient RPC failure',
    );
    expect((await service.grantsFor(sub)).defense).toBe(true);
    expect(inspectCredential).toHaveBeenCalledTimes(2);
  });

  it('filters out non-realm links, fails closed on empty links, and intersects non-defense powers', async () => {
    const DEFENSE = 1n << 22n;
    const PROTECT = 1n << 24n;

    const mixedInspect = jest.fn(() =>
      Promise.resolve({
        links: [
          { kind: CredentialLink_Kind.KIND_REALM, caps: DEFENSE | PROTECT },
          { kind: CredentialLink_Kind.KIND_ANCHOR, caps: 0n },
        ],
      }),
    );
    const mixedSvc = new RealmService(
      {} as Database,
      { inspectCredential: mixedInspect } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(mixedSvc, 'grants').mockResolvedValue(makeGrants(true));
    const mixed = await mixedSvc.grantsFor({
      id: 'sub-mixed',
      parentRealmId: 'root-id',
      chain: Buffer.from('chain-mixed').toString('base64'),
    } as RealmRow);
    expect(mixed.defense).toBe(true);
    expect(mixed.protect).toBe(true);

    const emptyInspect = jest.fn(() => Promise.resolve({ links: [] }));
    const emptySvc = new RealmService(
      {} as Database,
      { inspectCredential: emptyInspect } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(emptySvc, 'grants').mockResolvedValue(makeGrants(true));
    const empty = await emptySvc.grantsFor({
      id: 'sub-empty',
      parentRealmId: 'root-id',
      chain: Buffer.from('chain-empty').toString('base64'),
    } as RealmRow);
    expect(empty.defense).toBe(false);
    expect(empty.protect).toBe(false);

    const noProtectInspect = jest.fn(() =>
      Promise.resolve({
        links: [{ kind: CredentialLink_Kind.KIND_REALM, caps: DEFENSE }],
      }),
    );
    const noProtectSvc = new RealmService(
      {} as Database,
      { inspectCredential: noProtectInspect } as unknown as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(noProtectSvc, 'grants').mockResolvedValue(makeGrants(true));
    const noProtect = await noProtectSvc.grantsFor({
      id: 'sub-noprotect',
      parentRealmId: 'root-id',
      chain: Buffer.from('chain-noprotect').toString('base64'),
    } as RealmRow);
    expect(noProtect.protect).toBe(false);
    expect(noProtect.defense).toBe(true);
  });
});
