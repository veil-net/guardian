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
    expect(insertedBuckets).toHaveLength(1);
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
});
