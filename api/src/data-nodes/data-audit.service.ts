import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { inArray, lt, sql } from 'drizzle-orm';

import { everyHour, type Hourly } from '../common/hourly';
import type { GuardianConfig } from '../config/guardian.config';
import {
  DRIZZLE,
  pgErrorCode,
  type Database,
} from '../database/database.module';
import { dataBuckets, dataOpRecords } from '../database/schema';
import { refusedRow } from '../database/slices';
import type { Batch } from '../inventory/otlp.logs';
import { validateBucketName } from './data-nodes.dto';

const ROWS_PER_STATEMENT = 1_000;
const PRUNE_SLICE = 5_000;
const DAY_MS = 86_400_000;
const AHEAD_MS = 5 * 60 * 1000;

type NewDataOp = typeof dataOpRecords.$inferInsert;

/**
 * Persists `anchor.data_op` audit records from OTLP batches, auto-registers
 * discovered buckets in `data_buckets`, increments `last_key_epoch` ONLY on
 * newly inserted successful `KEY_ROTATE` records (safe across collector retries),
 * and prunes expired records hourly.
 */
@Injectable()
export class DataAuditService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DataAuditService.name);
  private hourly?: Hourly;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.hourly = everyHour(() => this.prune());
  }

  onApplicationShutdown(): void {
    this.hourly?.stop();
  }

  private retentionMs(): number {
    return (
      this.config.getOrThrow<GuardianConfig['recordRetentionDays']>(
        'guardian.recordRetentionDays',
      ) * DAY_MS
    );
  }

  async ingest(
    batch: Pick<Batch, 'dataOps'>,
    realms: ReadonlyMap<string, string>,
  ): Promise<{ stored: number; dropped: number }> {
    const ops = batch.dataOps;
    if (ops.length === 0) return { stored: 0, dropped: 0 };

    const now = Date.now();
    const since = now - this.retentionMs();
    const latest = now + AHEAD_MS;

    const rows: NewDataOp[] = [];
    let dropped = 0;

    for (const op of ops) {
      const realmId = realms.get(op.nodeId);
      const t = op.observedAt.getTime();
      if (!realmId || t < since || t > latest) {
        dropped += 1;
        continue;
      }
      rows.push({
        realmId,
        nodeId: op.nodeId,
        op: op.op,
        outcome: op.outcome,
        callerAnchorId: op.callerAnchorId,
        callerRealmPath: op.callerRealmPath,
        bucket: op.bucket,
        objectId: op.objectId,
        manifestVersion: op.manifestVersion,
        shardIndex: op.shardIndex,
        bytes: op.bytes,
        latencyMs: op.latencyMs,
        ruleId: op.ruleId,
        grantId: op.grantId,
        pqcSuite: op.pqcSuite,
        observedAt: op.observedAt,
        dedupeKey: op.dedupeKey,
      });
    }

    if (rows.length === 0) return { stored: 0, dropped };

    const discovered = new Map<string, { realmId: string; name: string }>();
    const rotateCounts = new Map<
      string,
      { realmId: string; name: string; count: number }
    >();

    const recordInserted = (
      inserted: Array<{
        realmId: string;
        bucket: string | null;
        op: string;
        outcome: string;
      }>,
    ) => {
      for (const row of inserted) {
        if (!row.bucket || validateBucketName(row.bucket) !== null) continue;
        const key = `${row.realmId}\0${row.bucket}`;
        if (!discovered.has(key)) {
          discovered.set(key, { realmId: row.realmId, name: row.bucket });
        }
        if (row.op === 'KEY_ROTATE' && row.outcome === 'ok') {
          const prev = rotateCounts.get(key);
          if (prev) prev.count += 1;
          else
            rotateCounts.set(key, {
              realmId: row.realmId,
              name: row.bucket,
              count: 1,
            });
        }
      }
    };

    const insertChunk = (db: Pick<Database, 'insert'>, chunk: NewDataOp[]) =>
      db
        .insert(dataOpRecords)
        .values(chunk)
        .onConflictDoNothing({ target: dataOpRecords.dedupeKey })
        .returning({
          realmId: dataOpRecords.realmId,
          bucket: dataOpRecords.bucket,
          op: dataOpRecords.op,
          outcome: dataOpRecords.outcome,
        });

    let refused = 0;

    await this.db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
        const slice = rows.slice(i, i + ROWS_PER_STATEMENT);
        try {
          const inserted = await tx.transaction((one) =>
            insertChunk(one, slice),
          );
          recordInserted(inserted);
        } catch (error) {
          if (!refusedRow(error)) throw error;
          if (slice.length === 1) {
            this.logger.warn(
              `Dropping refused data op record (${pgErrorCode(error) ?? 'unknown'}) for node ${slice[0].nodeId}`,
            );
            refused += 1;
            continue;
          }
          // Retry row by row under individual savepoints so a poison-pill row
          // (e.g., 23503 for a node deleted mid-ingest) does not drop the slice
          // or abort the surrounding transaction.
          for (const row of slice) {
            try {
              const inserted = await tx.transaction((one) =>
                insertChunk(one, [row]),
              );
              recordInserted(inserted);
            } catch (rowError) {
              if (!refusedRow(rowError)) throw rowError;
              this.logger.warn(
                `Dropping refused data op record (${pgErrorCode(rowError) ?? 'unknown'}) for node ${row.nodeId}`,
              );
              refused += 1;
            }
          }
        }
      }

      if (discovered.size > 0) {
        await tx
          .insert(dataBuckets)
          .values(
            [...discovered.values()].map((b) => ({
              realmId: b.realmId,
              name: b.name,
            })),
          )
          .onConflictDoNothing({
            target: [dataBuckets.realmId, dataBuckets.name],
          });
      }

      for (const rot of rotateCounts.values()) {
        await tx
          .insert(dataBuckets)
          .values([
            {
              realmId: rot.realmId,
              name: rot.name,
              lastKeyEpoch: 1 + rot.count,
            },
          ])
          .onConflictDoUpdate({
            target: [dataBuckets.realmId, dataBuckets.name],
            set: {
              lastKeyEpoch: sql`${dataBuckets.lastKeyEpoch} + ${rot.count}`,
              updatedAt: new Date(),
            },
          });
      }
    });

    return { stored: rows.length - refused, dropped: dropped + refused };
  }

  async prune(): Promise<number> {
    const before = new Date(Date.now() - this.retentionMs());
    let deleted = 0;
    try {
      while (true) {
        const { rowCount } = await this.db
          .delete(dataOpRecords)
          .where(
            inArray(
              dataOpRecords.id,
              this.db
                .select({ id: dataOpRecords.id })
                .from(dataOpRecords)
                .where(lt(dataOpRecords.observedAt, before))
                .limit(PRUNE_SLICE),
            ),
          );
        deleted += rowCount ?? 0;
        if ((rowCount ?? 0) < PRUNE_SLICE) break;
      }
    } catch (error) {
      this.logger.error(
        `Could not prune data_op_records: ${(error as Error).message}`,
      );
    }
    if (deleted > 0) {
      this.logger.log(
        `Pruned ${deleted} data operation records observed before ${before.toISOString()}`,
      );
    }
    return deleted;
  }
}
