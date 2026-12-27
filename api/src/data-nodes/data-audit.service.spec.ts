import type { ConfigService } from '@nestjs/config';

import type { Database } from '../database/database.module';
import { dataBuckets, dataOpRecords } from '../database/schema';
import type { DataOp } from '../inventory/otlp.logs';
import { DataAuditService } from './data-audit.service';

const NODE_ID = '6f1c2a5e-0000-4000-8000-000000000001';
const REALM_ID = '6f1c2a5e-0000-4000-8000-0000000000aa';

function makeOp(over: Partial<DataOp> = {}): DataOp {
  return {
    nodeId: NODE_ID,
    op: 'PUT',
    outcome: 'ok',
    bytes: 1024,
    latencyMs: 5.5,
    callerAnchorId: 'anchor1caller',
    callerRealmPath: 'office',
    bucket: 'backups',
    objectId: 'snap-1',
    manifestVersion: 'v1',
    shardIndex: 0,
    ruleId: null,
    grantId: null,
    pqcSuite: 'ML-KEM-1024+AES-256-GCM',
    observedAt: new Date(Date.now() - 60_000),
    dedupeKey: 'a'.repeat(64),
    ...over,
  };
}

function makeDb() {
  const seenKeys = new Set<string>();
  const insertedOps: Array<{ dedupeKey: string; bucket: string | null }> = [];
  const insertedBuckets: unknown[] = [];
  const updatedBuckets: unknown[] = [];
  let bucketUpdateStatements = 0;
  const deletedOps: number[] = [];

  const db = {
    transaction: async (fn: (tx: Database) => Promise<unknown>) => fn(db),
    insert: (table: unknown) => ({
      values: (
        rows: Array<{
          realmId?: string;
          bucket?: string | null;
          op?: string;
          outcome?: string;
          dedupeKey?: string;
        }>,
      ) => ({
        onConflictDoNothing: () => {
          if (table === dataOpRecords) {
            const fresh = rows.filter((r) => {
              if (!r.dedupeKey || seenKeys.has(r.dedupeKey)) return false;
              seenKeys.add(r.dedupeKey);
              return true;
            });
            insertedOps.push(
              ...fresh.map((r) => ({
                dedupeKey: r.dedupeKey!,
                bucket: r.bucket ?? null,
              })),
            );
            return {
              returning: () =>
                Promise.resolve(
                  fresh.map((r) => ({
                    realmId: r.realmId,
                    bucket: r.bucket,
                    op: r.op,
                    outcome: r.outcome,
                  })),
                ),
            };
          }
          if (table === dataBuckets) {
            insertedBuckets.push(...rows);
          }
          return Promise.resolve({ rowCount: rows.length });
        },
        onConflictDoUpdate: () => {
          if (table === dataBuckets) {
            bucketUpdateStatements += 1;
            updatedBuckets.push(...rows);
          }
          return Promise.resolve({ rowCount: rows.length });
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => ({}),
        }),
      }),
    }),
    delete: () => ({
      where: () => {
        deletedOps.push(1);
        return Promise.resolve({ rowCount: 0 });
      },
    }),
  } as unknown as Database;

  const config = {
    getOrThrow: (key: string) => {
      if (key === 'guardian.recordRetentionDays') return 30;
      throw new Error(key);
    },
  } as unknown as ConfigService;

  return {
    service: new DataAuditService(db, config),
    insertedOps,
    insertedBuckets,
    updatedBuckets,
    getBucketUpdateStatements: () => bucketUpdateStatements,
    deletedOps,
  };
}

describe('DataAuditService', () => {
  it('stores valid data ops idempotently, registers discovered buckets, and bumps epoch only on fresh KEY_ROTATE', async () => {
    const { service, insertedOps, insertedBuckets, updatedBuckets } = makeDb();
    const realms = new Map([[NODE_ID, REALM_ID]]);
    const res = await service.ingest(
      {
        dataOps: [
          makeOp({ dedupeKey: '1'.repeat(64), bucket: 'backups', op: 'PUT' }),
          makeOp({
            dedupeKey: '2'.repeat(64),
            bucket: 'backups',
            op: 'KEY_ROTATE',
            outcome: 'ok',
          }),
          // Unknown node dropped
          makeOp({ dedupeKey: '3'.repeat(64), nodeId: 'unknown-node' }),
          // Outside retention dropped
          makeOp({
            dedupeKey: '4'.repeat(64),
            observedAt: new Date(Date.now() - 40 * 86_400_000),
          }),
          // Too far in future dropped
          makeOp({
            dedupeKey: '5'.repeat(64),
            observedAt: new Date(Date.now() + 60 * 60_000),
          }),
        ],
      },
      realms,
    );

    expect(res).toEqual({ stored: 2, dropped: 3 });
    expect(insertedOps).toHaveLength(2);
    // 'backups' had a KEY_ROTATE so it is registered + bumped via onConflictDoUpdate alone.
    expect(insertedBuckets).toHaveLength(0);
    expect(updatedBuckets).toHaveLength(1);

    // Replaying the same KEY_ROTATE must not double-bump the bucket epoch.
    await service.ingest(
      {
        dataOps: [
          makeOp({
            dedupeKey: '2'.repeat(64),
            bucket: 'backups',
            op: 'KEY_ROTATE',
            outcome: 'ok',
          }),
        ],
      },
      realms,
    );
    expect(updatedBuckets).toHaveLength(1);
  });

  it('does not bump bucket key epoch when KEY_ROTATE fails or is refused, and skips invalid bucket names', async () => {
    const { service, insertedBuckets, updatedBuckets } = makeDb();
    const realms = new Map([[NODE_ID, REALM_ID]]);
    await service.ingest(
      {
        dataOps: [
          makeOp({
            dedupeKey: '6'.repeat(64),
            bucket: 'backups',
            op: 'KEY_ROTATE',
            outcome: 'refused',
          }),
          makeOp({
            dedupeKey: '7'.repeat(64),
            bucket: 'INVALID..BUCKET',
            op: 'PUT',
            outcome: 'ok',
          }),
        ],
      },
      realms,
    );
    expect(updatedBuckets).toHaveLength(0);
    expect(insertedBuckets).toEqual([{ realmId: REALM_ID, name: 'backups' }]);
  });

  it('prunes expired records in bounded slices', async () => {
    const { service, deletedOps } = makeDb();
    await expect(service.prune()).resolves.toBe(0);
    expect(deletedOps).toHaveLength(1);
  });

  it('isolates refused rows (SQLSTATE 23503) with savepoints without bumping lastKeyEpoch for rolled-back rows', async () => {
    const POISON_NODE = '6f1c2a5e-0000-4000-8000-0000000000ff';
    const committedOps: string[] = [];
    const committedBuckets: unknown[] = [];
    const bumpedBuckets: unknown[] = [];
    let savepoints = 0;

    const makePgError = (code: string) =>
      Object.assign(new Error(`pg ${code}`), { code });

    const runTx = async (
      isOuter: boolean,
      fn: (tx: Database) => Promise<unknown>,
    ): Promise<unknown> => {
      if (!isOuter) savepoints += 1;
      const pendingOps: string[] = [];
      const pendingBuckets: unknown[] = [];
      const pendingBumps: unknown[] = [];

      const tx = {
        transaction: (inner: (t: Database) => Promise<unknown>) =>
          runTx(false, inner),
        insert: (table: unknown) => ({
          values: (
            rows: Array<{
              nodeId?: string;
              realmId?: string;
              bucket?: string | null;
              op?: string;
              outcome?: string;
              dedupeKey?: string;
            }>,
          ) => ({
            onConflictDoNothing: () => {
              if (table === dataOpRecords) {
                return {
                  returning: () => {
                    if (rows.some((r) => r.nodeId === POISON_NODE)) {
                      return Promise.reject(makePgError('23503'));
                    }
                    pendingOps.push(...rows.map((r) => r.dedupeKey!));
                    return Promise.resolve(
                      rows.map((r) => ({
                        realmId: r.realmId,
                        bucket: r.bucket,
                        op: r.op,
                        outcome: r.outcome,
                      })),
                    );
                  },
                };
              }
              if (table === dataBuckets) {
                pendingBuckets.push(...rows);
              }
              return Promise.resolve({ rowCount: rows.length });
            },
            onConflictDoUpdate: () => {
              if (table === dataBuckets) {
                pendingBumps.push(...rows);
              }
              return Promise.resolve({ rowCount: rows.length });
            },
          }),
        }),
      } as unknown as Database;

      const result = await fn(tx);
      committedOps.push(...pendingOps);
      committedBuckets.push(...pendingBuckets);
      bumpedBuckets.push(...pendingBumps);
      return result;
    };

    const db = {
      transaction: (fn: (tx: Database) => Promise<unknown>) => runTx(true, fn),
    } as unknown as Database;

    const config = {
      getOrThrow: (key: string) => {
        if (key === 'guardian.recordRetentionDays') return 30;
        throw new Error(key);
      },
    } as unknown as ConfigService;

    const service = new DataAuditService(db, config);
    const realms = new Map([
      [NODE_ID, REALM_ID],
      [POISON_NODE, REALM_ID],
    ]);

    const res = await service.ingest(
      {
        dataOps: [
          makeOp({
            dedupeKey: 'a'.repeat(64),
            nodeId: NODE_ID,
            bucket: 'good',
            op: 'PUT',
          }),
          // Poison-pill KEY_ROTATE whose node vanished mid-ingest (23503).
          makeOp({
            dedupeKey: 'b'.repeat(64),
            nodeId: POISON_NODE,
            bucket: 'ghost',
            op: 'KEY_ROTATE',
            outcome: 'ok',
          }),
          makeOp({
            dedupeKey: 'c'.repeat(64),
            nodeId: NODE_ID,
            bucket: 'rotated',
            op: 'KEY_ROTATE',
            outcome: 'ok',
          }),
        ],
      },
      realms,
    );

    expect(res).toEqual({ stored: 2, dropped: 1 });
    expect(savepoints).toBeGreaterThanOrEqual(4); // 1 failed slice + 3 row savepoints
    expect(committedOps).toEqual(['a'.repeat(64), 'c'.repeat(64)]);
    expect(committedBuckets).toEqual([{ realmId: REALM_ID, name: 'good' }]);
    expect(bumpedBuckets).toEqual([
      { realmId: REALM_ID, name: 'rotated', lastKeyEpoch: 2 },
    ]);
  });

  it('rethrows non-22/23 database errors without dropping rows', async () => {
    const db = {
      transaction: async (fn: (tx: Database) => Promise<unknown>) => fn(db),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({
            returning: () =>
              Promise.reject(
                Object.assign(new Error('connection lost'), { code: '08006' }),
              ),
          }),
        }),
      }),
    } as unknown as Database;

    const config = {
      getOrThrow: (key: string) => {
        if (key === 'guardian.recordRetentionDays') return 30;
        throw new Error(key);
      },
    } as unknown as ConfigService;

    const service = new DataAuditService(db, config);
    await expect(
      service.ingest({ dataOps: [makeOp()] }, new Map([[NODE_ID, REALM_ID]])),
    ).rejects.toThrow('connection lost');
  });

  it('excludes rotated buckets from discovered insert and batches all rotateCounts upserts into one statement', async () => {
    const realms = new Map([[NODE_ID, REALM_ID]]);

    // Large (K=10 rotated buckets + 2 plain buckets): must execute O(1) upsert statement
    const large = makeDb();
    const ops: DataOp[] = [];
    for (let i = 0; i < 10; i++) {
      ops.push(
        makeOp({
          dedupeKey: `${String(i).padStart(2, '0')}${'a'.repeat(62)}`,
          bucket: `rot-bucket-${i}`,
          op: 'KEY_ROTATE',
          outcome: 'ok',
        }),
      );
    }
    ops.push(
      makeOp({
        dedupeKey: `${'f'.repeat(63)}1`,
        bucket: 'plain-1',
        op: 'PUT',
        outcome: 'ok',
      }),
      makeOp({
        dedupeKey: `${'f'.repeat(63)}2`,
        bucket: 'plain-2',
        op: 'GET',
        outcome: 'ok',
      }),
    );

    const res = await large.service.ingest({ dataOps: ops }, realms);
    expect(res).toEqual({ stored: 12, dropped: 0 });
    expect(large.getBucketUpdateStatements()).toBe(1);
    expect(large.updatedBuckets).toHaveLength(10);
    // Rotated buckets must NOT be redundantly inserted via discovered's ON CONFLICT DO NOTHING.
    expect(large.insertedBuckets).toEqual([
      { realmId: REALM_ID, name: 'plain-1' },
      { realmId: REALM_ID, name: 'plain-2' },
    ]);
  });
});
