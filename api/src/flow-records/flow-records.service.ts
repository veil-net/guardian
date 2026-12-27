import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, lt } from 'drizzle-orm';

import { everyHour, type Hourly } from '../common/hourly';
import { UUID } from '../common/paging';
import type { GuardianConfig } from '../config/guardian.config';
import { DRIZZLE, type Database } from '../database/database.module';
import { writeInSlices } from '../database/slices';
import {
  flowRecords,
  nodes,
  probeRecords,
  refusalRecords,
} from '../database/schema';
import type {
  Batch,
  ObservedFlow,
  ObservedProbe,
  Refusal,
} from '../inventory/otlp.logs';

/**
 * Postgres binds at most 65,535 parameters to one statement; a row is about
 * fifty. A collector batch (at most 256 records) is one statement.
 */
const ROWS_PER_STATEMENT = 1_000;

/**
 * Rows one prune statement deletes: a slice, so no statement holds the table
 * long, and the hourly prune goes on until a slice comes back short.
 */
const PRUNE_SLICE = 5_000;

const DAY_MS = 86_400_000;

/**
 * How far past now a record may end: a host's clock a little ahead. One dated
 * later would outlive the retention, which counts from its end, and keep its
 * node looking observed (coverage) after it fell silent.
 */
const AHEAD_MS = 5 * 60 * 1000;

type NewRecord = typeof flowRecords.$inferInsert;
type NewProbe = typeof probeRecords.$inferInsert;
type NewRefusal = typeof refusalRecords.$inferInsert;

/** The stores a batch is kept in, each pruned alike: what `prune` deletes from. */
const STORES = [
  { table: flowRecords, name: 'flow records' },
  { table: probeRecords, name: 'probe summaries' },
  { table: refusalRecords, name: 'refusal records' },
] as const;

/**
 * The flow store: every observed flow record kept as it came, one row each,
 * for an agent to query (`flow_records`, schema.ts), and beside it anchor's
 * probe summaries (`probe_records`) and refusals (`refusal_records`), kept
 * the same way and never handed on to the inventory.
 *
 * **In**, a collector batch at a time, before the inventory folds the same
 * batch (`OtlpController`): records from a node this guardian does not know,
 * or has revoked, are dropped, as the inventory drops them; the rest are
 * inserted, and one already held is skipped, so a batch the collector sends
 * again after a 503 is stored once.
 *
 * **Kept** `GUARDIAN_RECORD_RETENTION_DAYS` from each interval's end: a record
 * already older, or ending more than a few minutes from now (`AHEAD_MS`), is
 * dropped as it comes, and the rest deleted hourly, from boot.
 */
@Injectable()
export class FlowRecordsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(FlowRecordsService.name);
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

  /** How long a record is kept, in milliseconds. */
  private retentionMs(): number {
    return (
      this.config.getOrThrow<GuardianConfig['recordRetentionDays']>(
        'guardian.recordRetentionDays',
      ) * DAY_MS
    );
  }

  /**
   * One batch, and the realm of each active node it names (`activeRealms`,
   * read once for both stores by `OtlpController`): how many records were
   * stored (or already held), and how many dropped. Throws when the database
   * could not take a store's rows at all, with none of that store's written,
   * which the controller answers 503; a store written before it keeps its
   * rows, which the batch sent again skips.
   */
  async ingest(
    batch: Batch,
    realms: ReadonlyMap<string, string>,
  ): Promise<{ stored: number; dropped: number }> {
    const { flows, probes, refusals, skipped } = batch;
    const now = Date.now();
    const since = now - this.retentionMs();
    // From an active node, and within the retention: no older, nor dated ahead.
    const keep = <T extends { nodeId: string; end: Date }, R>(
      items: T[],
      as: (item: T, realmId: string) => R,
    ): R[] =>
      items.flatMap((item) => {
        const realmId = realms.get(item.nodeId);
        const end = item.end.getTime();
        return realmId && end >= since && end <= now + AHEAD_MS
          ? [as(item, realmId)]
          : [];
      });
    const rows = keep(flows, row);
    const probeRows = keep(probes, probeRow);
    const refusalRows = keep(refusals, refusalRow);
    const given = flows.length + probes.length + refusals.length;
    const kept = rows.length + probeRows.length + refusalRows.length;
    if (kept < given) {
      this.logger.warn(
        `Dropped ${given - kept} record(s): from a node this guardian does ` +
          'not know or has revoked, older than the store keeps, or dated ' +
          'ahead of now',
      );
    }

    // Each store skips what it already holds, so a batch sent again after a
    // failure part way lands once in each. Independent tables run side by side.
    const [r1, r2, r3] = await Promise.all([
      this.write(rows),
      this.writeProbes(probeRows),
      this.writeRefusals(refusalRows),
    ]);
    const refused = r1 + r2 + r3;
    return {
      stored: kept - refused,
      dropped: given - kept + skipped + refused,
    };
  }

  /**
   * Deletes the records that ended before the retention, a slice at a time:
   * how many. Logged and tried again next hour when the database cannot.
   */
  async prune(): Promise<number> {
    const before = new Date(Date.now() - this.retentionMs());
    let deleted = 0;
    for (const { table, name } of STORES) {
      let pruned = 0;
      try {
        for (;;) {
          const { rowCount } = await this.db
            .delete(table)
            .where(
              inArray(
                table.id,
                this.db
                  .select({ id: table.id })
                  .from(table)
                  .where(lt(table.endTime, before))
                  .limit(PRUNE_SLICE),
              ),
            );
          pruned += rowCount ?? 0;
          if ((rowCount ?? 0) < PRUNE_SLICE) break;
        }
      } catch (error) {
        this.logger.error(
          `Could not prune the ${name}: ${(error as Error).message}`,
        );
      }
      if (pruned > 0) {
        this.logger.log(
          `Pruned ${pruned} ${name} that ended before ${before.toISOString()}`,
        );
      }
      deleted += pruned;
    }
    return deleted;
  }

  /**
   * The realm of each active node the batch names: read once a batch, and
   * handed to both stores' ingest (`OtlpController`). The one lookup of a
   * batch's nodes: what it counts as active holds for the inventory too.
   */
  async activeRealms(
    batch: Pick<Batch, 'flows' | 'probes' | 'refusals' | 'dataOps'>,
  ): Promise<Map<string, string>> {
    const named = [
      ...new Set(
        [
          ...batch.flows,
          ...batch.probes,
          ...batch.refusals,
          ...batch.dataOps,
        ].map((r) => r.nodeId),
      ),
    ].filter((id) => UUID.test(id));
    if (named.length === 0) return new Map();
    const found = await this.db
      .select({ id: nodes.id, realmId: nodes.realmId })
      .from(nodes)
      .where(and(inArray(nodes.id, named), eq(nodes.status, 'active')));
    return new Map(found.map((n) => [n.id, n.realmId]));
  }

  /** The rows, written in slices: how many the database refused for what they hold. */
  private write(rows: NewRecord[]): Promise<number> {
    return writeInSlices(this.db, rows, {
      perStatement: ROWS_PER_STATEMENT,
      statement: insert,
      dropped: (r, error) => this.dropped(r, error),
    });
  }

  private writeProbes(rows: NewProbe[]): Promise<number> {
    return writeInSlices(this.db, rows, {
      perStatement: ROWS_PER_STATEMENT,
      statement: insertProbes,
      dropped: (r, error) => this.dropped(r, error, 'probe summary'),
    });
  }

  private writeRefusals(rows: NewRefusal[]): Promise<number> {
    return writeInSlices(this.db, rows, {
      perStatement: ROWS_PER_STATEMENT,
      statement: insertRefusals,
      dropped: (r, error) => this.dropped(r, error, 'refusal record'),
    });
  }

  private dropped(
    r: { nodeId: string },
    error: unknown,
    what = 'flow record',
  ): void {
    this.logger.warn(
      `Dropped a ${what} from node ${r.nodeId} the database refused: ` +
        (error as Error).message,
    );
  }
}

/** Inserted, or skipped where the same interval of the same summary is held. */
async function insertProbes(
  db: Pick<Database, 'insert'>,
  rows: NewProbe[],
): Promise<void> {
  await db
    .insert(probeRecords)
    .values(rows)
    .onConflictDoNothing({
      target: [
        probeRecords.nodeId,
        probeRecords.endTime,
        probeRecords.probeId,
        probeRecords.startTime,
      ],
    });
}

/** Inserted, or skipped where the same minute of the same key is held. */
async function insertRefusals(
  db: Pick<Database, 'insert'>,
  rows: NewRefusal[],
): Promise<void> {
  await db
    .insert(refusalRecords)
    .values(rows)
    .onConflictDoNothing({
      target: [
        refusalRecords.nodeId,
        refusalRecords.endTime,
        refusalRecords.stage,
        refusalRecords.reason,
        refusalRecords.sourceAddress,
        refusalRecords.peer,
        refusalRecords.destination,
        refusalRecords.ruleId,
        refusalRecords.grantId,
        refusalRecords.overflow,
        refusalRecords.startTime,
      ],
    });
}

/** One minute's refusals of one key as its row. */
function refusalRow(r: Refusal, realmId: string): NewRefusal {
  return {
    realmId,
    nodeId: r.nodeId,
    stage: r.stage,
    reason: r.reason,
    sourceAddress: r.sourceAddress,
    peer: r.peer,
    destination: r.destination,
    ruleId: r.ruleId,
    grantId: r.grantId,
    probeDetail: r.probeDetail,
    payloadSample: r.payloadSample,
    overflow: r.overflow,
    count: r.count,
    startTime: r.start,
    endTime: r.end,
  };
}

/** One probe summary as its row. */
function probeRow(p: ObservedProbe, realmId: string): NewProbe {
  return {
    realmId,
    nodeId: p.nodeId,
    probeId: BigInt(p.probeId),
    endReason: p.endReason,
    startTime: p.start,
    endTime: p.end,
    direction: p.direction,
    overflow: p.overflow,
    source: p.source,
    prober: p.prober,
    peer: p.peer,
    interfaceIndex: p.interfaceIndex,
    transport: p.transport,
    ipProtocol: p.ipProtocol,
    targetAddresses: p.targetAddresses,
    targetAddressesEstimated: p.targetAddressesEstimated,
    targetPorts: p.targetPorts,
    targetPortsEstimated: p.targetPortsEstimated,
    addressSample: p.addressSample,
    portSample: p.portSample,
    probes: p.probes,
    refused: p.refused,
    unanswered: p.unanswered,
    process: p.process,
    pid: p.pid,
    userId: p.userId,
    userName: p.userName,
    unit: p.unit,
  };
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
      target: [
        flowRecords.nodeId,
        flowRecords.endTime,
        flowRecords.flowId,
        flowRecords.startTime,
      ],
    });
}

/**
 * The handshake facts a row has a column for (`row`), which its `details`
 * leave out rather than keep twice.
 */
const IN_COLUMNS = new Set([
  'network.protocol.name',
  'payload',
  'incomplete',
  'joined',
  'tls.protocol.version',
  'tls.cipher',
  'tls.client.server_name',
]);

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
    outcome: r.outcome,
    icmpError: r.icmpError,
    tcpFlagsToServer: r.tcpFlagsToServer,
    tcpFlagsToClient: r.tcpFlagsToClient,
    bytesToServer: f.bytesToServer,
    bytesToClient: f.bytesToClient,
    packetsToServer: f.packetsToServer,
    packetsToClient: f.packetsToClient,
    ruleId: r.ruleId,
    grantId: r.grantId,
    jitElevated: r.jitElevated,
    details: {
      ...Object.fromEntries(
        Object.entries(f.evidence).filter(([key]) => !IN_COLUMNS.has(key)),
      ),
      // The store's alone: the inventory never reads what a client offered.
      ...(r.offeredCiphers
        ? { 'tls.client.supported_ciphers': r.offeredCiphers }
        : {}),
      // How many entries a client offered of a list the collector cut,
      // beside the list (`tls.alpn.offered`): the store's alone too.
      ...r.offered,
    },
  };
}
