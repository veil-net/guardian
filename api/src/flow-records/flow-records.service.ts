import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, lt } from 'drizzle-orm';

import type { Transaction } from '../common/csv';
import type { GuardianConfig } from '../config/guardian.config';
import {
  DRIZZLE,
  pgErrorCode,
  type Database,
} from '../database/database.module';
import { flowRecords, nodes } from '../database/schema';
import type { Batch, ObservedFlow } from '../inventory/otlp.logs';

/**
 * Postgres binds at most 65,535 parameters to one statement; a row is about
 * fifty. A collector batch (512 records) is one statement.
 */
const ROWS_PER_STATEMENT = 1_000;

/** How often records past the retention are deleted. */
const PRUNE_MS = 60 * 60 * 1000;

/**
 * Rows one prune statement deletes: a slice, so no statement holds the table
 * long, and the hourly prune goes on until a slice comes back short.
 */
const PRUNE_SLICE = 5_000;

const DAY_MS = 86_400_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type NewRecord = typeof flowRecords.$inferInsert;

/**
 * Whether the database refused a statement for what a row holds (SQLSTATE
 * class 22 or 23), which it would refuse again however often it was sent, as
 * the inventory tells it (`inventory.service.ts`).
 */
function refusedRow(error: unknown): boolean {
  return /^2[23]/.test(pgErrorCode(error) ?? '');
}

/**
 * The flow store: every observed flow record kept as it came, one row each,
 * for an agent to query (`flow_records`, schema.ts).
 *
 * **In**, a collector batch at a time, before the inventory folds the same
 * batch (`OtlpController`): records from a node this guardian does not know,
 * or has revoked, are dropped, as the inventory drops them; the rest are
 * inserted, and one already held is skipped, so a batch the collector sends
 * again after a 503 is stored once.
 *
 * **Kept** `GUARDIAN_RECORD_RETENTION_DAYS` from each interval's end: a record
 * already older is dropped as it comes, and the rest deleted hourly, from boot.
 */
@Injectable()
export class FlowRecordsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(FlowRecordsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    void this.prune();
    // `unref`, so the timer never holds the process open at shutdown.
    this.timer = setInterval(() => void this.prune(), PRUNE_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** How long a record is kept, in milliseconds. */
  private retentionMs(): number {
    return (
      this.config.getOrThrow<GuardianConfig['recordRetentionDays']>(
        'guardian.recordRetentionDays',
      ) * DAY_MS
    );
  }

  /**
   * One batch: how many records were stored (or already held), and how many
   * dropped. Throws when the database could not take the batch at all, with
   * none of it written, which the controller answers 503.
   */
  async ingest(batch: Batch): Promise<{ stored: number; dropped: number }> {
    const { flows, skipped } = batch;
    const realms = await this.realmsOf(flows);
    const since = Date.now() - this.retentionMs();
    const rows = flows.flatMap((flow) => {
      const realmId = realms.get(flow.nodeId);
      return realmId && flow.end.getTime() >= since ? [row(flow, realmId)] : [];
    });
    if (rows.length < flows.length) {
      this.logger.warn(
        `Dropped ${flows.length - rows.length} flow record(s): from a node ` +
          'this guardian does not know or has revoked, or older than the ' +
          'store keeps',
      );
    }

    const refused = await this.write(rows);
    return {
      stored: rows.length - refused,
      dropped: flows.length - rows.length + skipped + refused,
    };
  }

  /**
   * Deletes the records that ended before the retention, a slice at a time:
   * how many. Logged and tried again next hour when the database cannot.
   */
  async prune(): Promise<number> {
    const before = new Date(Date.now() - this.retentionMs());
    let deleted = 0;
    try {
      for (;;) {
        const { rowCount } = await this.db
          .delete(flowRecords)
          .where(
            inArray(
              flowRecords.id,
              this.db
                .select({ id: flowRecords.id })
                .from(flowRecords)
                .where(lt(flowRecords.endTime, before))
                .limit(PRUNE_SLICE),
            ),
          );
        deleted += rowCount ?? 0;
        if ((rowCount ?? 0) < PRUNE_SLICE) break;
      }
    } catch (error) {
      this.logger.error(
        `Could not prune the flow store: ${(error as Error).message}`,
      );
    }
    if (deleted > 0) {
      this.logger.log(
        `Pruned ${deleted} flow record(s) that ended before ${before.toISOString()}`,
      );
    }
    return deleted;
  }

  /** The realm of each active node the batch names. */
  private async realmsOf(flows: ObservedFlow[]): Promise<Map<string, string>> {
    const named = [...new Set(flows.map((f) => f.nodeId))].filter((id) =>
      UUID.test(id),
    );
    if (named.length === 0) return new Map();
    const found = await this.db
      .select({ id: nodes.id, realmId: nodes.realmId })
      .from(nodes)
      .where(and(inArray(nodes.id, named), eq(nodes.status, 'active')));
    return new Map(found.map((n) => [n.id, n.realmId]));
  }

  /**
   * The rows, in one statement where they fit and one transaction where they
   * do not. Answers how many the database refused for what they hold.
   */
  private async write(rows: NewRecord[]): Promise<number> {
    if (rows.length === 0) return 0;
    if (rows.length <= ROWS_PER_STATEMENT)
      return this.insertEach(this.db, rows);
    return this.db.transaction(async (tx) => {
      let refused = 0;
      for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
        refused += await this.insertEach(
          tx,
          rows.slice(i, i + ROWS_PER_STATEMENT),
        );
      }
      return refused;
    });
  }

  /**
   * A statement for the rows. Refused for what a row holds, each is written
   * again under a savepoint and one the database refuses is dropped: it would
   * be refused however often the collector sent it, and must not cost the
   * batch every other record. Anything else fails the batch, none of it
   * written. `db` is the pool, or the transaction of a larger batch, in which
   * the statement runs under a savepoint: a refusal would otherwise end it.
   */
  private async insertEach(
    db: Database | Transaction,
    rows: NewRecord[],
  ): Promise<number> {
    try {
      await (db === this.db
        ? insert(db, rows)
        : db.transaction((one) => insert(one, rows)));
      return 0;
    } catch (error) {
      if (!refusedRow(error)) throw error;
      if (rows.length === 1) return this.dropped(rows[0], error);
    }
    const each = async (tx: Transaction) => {
      let refused = 0;
      for (const r of rows) {
        try {
          await tx.transaction((one) => insert(one, [r]));
        } catch (error) {
          if (!refusedRow(error)) throw error;
          refused += this.dropped(r, error);
        }
      }
      return refused;
    };
    return db === this.db ? this.db.transaction(each) : each(db as Transaction);
  }

  private dropped(r: NewRecord, error: unknown): number {
    this.logger.warn(
      `Dropped a flow record from node ${r.nodeId} the database refused: ` +
        (error as Error).message,
    );
    return 1;
  }
}

/** Inserted, or skipped where the same interval of the same flow is held. */
async function insert(
  db: Pick<Database, 'insert'>,
  rows: NewRecord[],
): Promise<void> {
  await db
    .insert(flowRecords)
    .values(rows)
    .onConflictDoNothing({
      target: [flowRecords.nodeId, flowRecords.flowId, flowRecords.endTime],
    });
}

/** One record as its row. */
function row(f: ObservedFlow, realmId: string): NewRecord {
  const r = f.record;
  return {
    realmId,
    nodeId: f.nodeId,
    flowId: BigInt(f.flowId),
    endReason: f.endReason,
    startTime: f.start,
    endTime: f.end,
    source: f.source,
    role: f.role,
    interfaceIndex: r.interfaceIndex,
    networkType: r.networkType,
    transport: f.transport,
    ipProtocol: r.ipProtocol,
    clientAddress: r.clientAddress,
    clientPort: r.clientPort,
    server: f.server,
    serverIp: r.serverIp,
    serverPort: f.serverPort,
    serverName: r.serverName,
    protocol: f.protocol,
    appProtocol: r.appProtocol,
    payload: r.payload,
    joined: r.joined,
    incomplete: r.incomplete,
    keyExchange: f.keyExchange,
    group: f.group,
    standing: f.standing,
    lagging: f.lagging,
    clientOfferedPq: f.clientOfferedPq,
    authentication: f.authentication,
    tlsVersion: f.tlsVersion,
    cipher: f.cipher,
    process: f.application,
    pid: r.pid,
    userId: r.userId,
    userName: r.userName,
    unit: f.unit,
    peer: f.peer,
    relays: r.relays,
    clientIpv4: r.clientIpv4,
    serverIpv4: r.serverIpv4,
    espClientSpi: r.espClientSpi,
    espServerSpi: r.espServerSpi,
    bytesToServer: f.bytesToServer,
    bytesToClient: f.bytesToClient,
    packetsToServer: f.packetsToServer,
    packetsToClient: f.packetsToClient,
    details: f.evidence,
  };
}
