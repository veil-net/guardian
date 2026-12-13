import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  eq,
  gte,
  inArray,
  lt,
  max,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';

import { Turns } from '../common/turns';
import type { GuardianConfig } from '../config/guardian.config';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { Transaction } from '../common/csv';
import {
  DRIZZLE,
  pgErrorCode,
  type Database,
} from '../database/database.module';
import { inventoryFlows, nodes, type RealmRow } from '../database/schema';
import { RealmService } from '../realm/realm.service';
import { cbom, mergeBoms, type CycloneDx } from './inventory.cbom';
import { csv } from './inventory.csv';
import {
  WINDOWS,
  type InventoryQuery,
  type InventoryView,
  type MachineView,
  type ServiceDetail,
} from './inventory.dto';
import { planView, type PlanView } from './inventory.plan';
import {
  fold,
  RETENTION_MS,
  RunningFlows,
  type RowDelta,
} from './inventory.ingest';
import {
  inventoryView,
  machinesView,
  serviceDetail,
  type CoverageScope,
  type Scope,
} from './inventory.view';
import type { Batch, ObservedFlow } from './otlp.logs';

/** How often rows past the retention are deleted, and running flows swept. */
const PRUNE_MS = 60 * 60 * 1000;

/**
 * Postgres binds at most 65,535 parameters to one statement; a row is 26. A
 * batch is one statement unless it is larger than this, which the collector's
 * 512-record batches never are.
 */
const ROWS_PER_STATEMENT = 2_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether the database refused a statement for what a row holds -- SQLSTATE
 * class 22, a data exception (a sum past a bigint), or 23, an integrity
 * constraint -- which it would refuse again however often it was sent.
 * Anything else is the database unable to take a statement at all: a
 * connection lost or refused (08), resources short (53), an operator's
 * shutdown (57P0x), a connection ended under a query, which carries no code.
 */
function refusedRow(error: unknown): boolean {
  return /^2[23]/.test(pgErrorCode(error) ?? '');
}

/** The value `ON CONFLICT DO UPDATE` would have inserted, for a column. */
const excluded = (column: string) => sql.raw(`excluded."${column}"`);

/**
 * The post-quantum inventory: observed flows in, a realm's inventory out.
 *
 * **In** from the collector, a batch at a time: each record is checked to come
 * from an active node, folded into its row (`fold`) and the batch written in
 * one `INSERT … ON CONFLICT DO UPDATE`, adding to what the rows hold. **Out**
 * to auditors, per realm and window: the realm's active nodes, their rows last
 * seen in the window, and every figure computed from those (`inventory.view`).
 *
 * Rows last seen more than ninety days ago are deleted hourly, from boot.
 */
@Injectable()
export class InventoryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(InventoryService.name);
  private readonly running = new RunningFlows();
  /**
   * One batch at a time from its fold to its write's end, whether that write
   * landed or not. The collector sends two at once; a batch's running-flow
   * notes are taken back when its write fails (`RunningFlows.batch`), and taken
   * back in turn, so a second batch's notes never lie between one batch's and
   * their undoing.
   */
  private readonly batches = new Turns();
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realms: RealmService,
    private readonly nodes: ConfluxNodeService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    void this.prune();
    // `unref`, so the timer never holds the process open at shutdown.
    this.timer = setInterval(() => void this.prune(), PRUNE_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.batches.idle();
  }

  // --- in ------------------------------------------------------------------

  /**
   * One OTLP batch, as `observedFlows` read it. Records from a node this guardian does not know, or has
   * revoked, are dropped — the collector refuses a revoked node's credential
   * from its next export, so these are the last of one — and so are records
   * older than the retention, which the next prune would take anyway.
   */
  async ingest(
    batch: Batch,
  ): Promise<{ accepted: number; dropped: number; rows: number }> {
    const { flows, skipped } = batch;
    const now = Date.now();

    const named = [...new Set(flows.map((f) => f.nodeId))].filter((id) =>
      UUID.test(id),
    );
    const known = new Set(
      named.length === 0
        ? []
        : (
            await this.db
              .select({ id: nodes.id })
              .from(nodes)
              .where(and(inArray(nodes.id, named), eq(nodes.status, 'active')))
          ).map((n) => n.id),
    );

    const kept = flows.filter(
      (f) => known.has(f.nodeId) && now - f.end.getTime() < RETENTION_MS,
    );
    const dropped = flows.length - kept.length;
    if (dropped > 0) {
      this.logger.warn(
        `Dropped ${dropped} observed flow record(s): from a node this guardian ` +
          'does not know or has revoked, or older than the inventory keeps',
      );
    }

    const { rows, refused } = await this.batches.run(() =>
      this.write(kept, now),
    );

    return {
      accepted: kept.length,
      dropped: dropped + skipped + refused,
      rows: rows - refused,
    };
  }

  /** A batch's records, folded into rows and written: how many rows, and how many the database refused. */
  private async write(
    kept: ObservedFlow[],
    now: number,
  ): Promise<{ rows: number; refused: number }> {
    const running = this.running.batch();
    const rows = fold(kept, running, now);
    if (rows.length === 0) return { rows: 0, refused: 0 };
    let refused: number;
    try {
      // One statement is all or nothing on its own, and the collector's
      // batches are one. One that takes several is one transaction, so a
      // database lost after the first leaves none of it written.
      refused =
        rows.length <= ROWS_PER_STATEMENT
          ? await this.upsertEach(this.db, rows)
          : await this.db.transaction(async (tx) => {
              let n = 0;
              for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
                n += await this.upsertEach(
                  tx,
                  rows.slice(i, i + ROWS_PER_STATEMENT),
                );
              }
              return n;
            });
    } catch (error) {
      // Not written, so not counted: the collector sends the batch again on
      // the 503 this becomes (`OtlpController`), and counts it then.
      running.undo();
      throw error;
    }
    return { rows: rows.length, refused };
  }

  /**
   * A statement for the rows. Refused for what a row holds (`refusedRow`),
   * each row is written again on its own, and one the database refuses is
   * dropped: it would be refused again however often the collector sent it,
   * and must not cost the batch every other node's records with it -- nor,
   * alone in its batch, have the batch sent again for minutes. Answers how
   * many rows were refused.
   *
   * Anything else -- the database down, restarting or out of connections --
   * fails the batch with none of it written: its rows one by one are written
   * in one transaction, each under a savepoint, so the 503 the collector sends
   * the batch again on is counted then as if never seen. `db` is the pool, or
   * the transaction of a batch of several statements, in which the statement
   * runs under a savepoint too: a refused one would otherwise end it.
   */
  private async upsertEach(
    db: Database | Transaction,
    rows: RowDelta[],
  ): Promise<number> {
    try {
      await (db === this.db
        ? this.upsert(db, rows)
        : db.transaction((all) => this.upsert(all, rows)));
      return 0;
    } catch (error) {
      if (!refusedRow(error)) throw error;
      if (rows.length === 1) return this.dropped(rows[0], error);
    }
    // Row by row, each under a savepoint, in a transaction of their own, or
    // in the batch's: it already holds them all or none.
    const each = async (tx: Transaction) => {
      let refused = 0;
      for (const row of rows) {
        try {
          await tx.transaction((one) => this.upsert(one, [row]));
        } catch (error) {
          if (!refusedRow(error)) throw error;
          refused += this.dropped(row, error);
        }
      }
      return refused;
    };
    return db === this.db ? this.db.transaction(each) : each(db as Transaction);
  }

  /** Says a row was dropped, and why; counts it. */
  private dropped(row: RowDelta, error: unknown): number {
    this.logger.warn(
      `Dropped an inventory row for node ${row.nodeId} the database ` +
        `refused: ${(error as Error).message}`,
    );
    return 1;
  }

  /**
   * One statement for the batch: new rows inserted, and each existing one
   * added to — flows, bytes and packets summed, `client_offered_pq` OR'd, the
   * first and last sightings widened, and the latest record's facts kept.
   */
  private async upsert(
    db: Pick<Database, 'insert'>,
    rows: RowDelta[],
  ): Promise<void> {
    if (rows.length === 0) return;
    const t = inventoryFlows;
    const sum = (held: SQLWrapper, column: string) =>
      sql`${held} + ${excluded(column)}`;
    // The newer record's value, and the held one where the newer says nothing.
    const latest = (held: SQLWrapper, column: string) =>
      sql`CASE WHEN ${excluded('last_seen')} >= ${t.lastSeen} THEN COALESCE(${excluded(column)}, ${held}) ELSE COALESCE(${held}, ${excluded(column)}) END`;

    await db
      .insert(t)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          t.nodeId,
          t.source,
          t.role,
          t.server,
          t.serverPort,
          t.transport,
          t.protocol,
          t.application,
          t.keyExchange,
          t.group,
          t.lagging,
          t.tlsVersion,
          t.cipher,
        ],
        set: {
          flows: sum(t.flows, 'flows'),
          bytesToServer: sum(t.bytesToServer, 'bytes_to_server'),
          bytesToClient: sum(t.bytesToClient, 'bytes_to_client'),
          packetsToServer: sum(t.packetsToServer, 'packets_to_server'),
          packetsToClient: sum(t.packetsToClient, 'packets_to_client'),
          clientOfferedPq: sql`${t.clientOfferedPq} OR ${excluded('client_offered_pq')}`,
          standing: latest(t.standing, 'standing'),
          authentication: latest(t.authentication, 'authentication'),
          peer: latest(t.peer, 'peer'),
          unit: latest(t.unit, 'unit'),
          evidence: sql`CASE WHEN ${excluded('last_seen')} >= ${t.lastSeen} THEN ${excluded('evidence')} ELSE ${t.evidence} END`,
          firstSeen: sql`LEAST(${t.firstSeen}, ${excluded('first_seen')})`,
          lastSeen: sql`GREATEST(${t.lastSeen}, ${excluded('last_seen')})`,
        },
      });
  }

  /** Deletes rows past the retention, and forgets flows gone quiet. */
  async prune(): Promise<number> {
    this.running.sweep(Date.now());
    try {
      // Counted, not returned: a quarter's rows can be many, and nothing here
      // needs their ids.
      const { rowCount } = await this.db
        .delete(inventoryFlows)
        .where(
          lt(inventoryFlows.lastSeen, new Date(Date.now() - RETENTION_MS)),
        );
      const deleted = rowCount ?? 0;
      if (deleted > 0) {
        this.logger.log(
          `Pruned ${deleted} inventory row(s) last seen over 90 days ago`,
        );
      }
      return deleted;
    } catch (error) {
      // A timer callback: logged, and tried again in an hour.
      this.logger.error(
        `Could not prune the inventory: ${(error as Error).message}`,
      );
      return 0;
    }
  }

  // --- out -----------------------------------------------------------------

  async inventory(realmId: string, q: InventoryQuery): Promise<InventoryView> {
    const [, scope] = await Promise.all([
      this.realms.findOne(realmId),
      this.scope(realmId, q, true),
    ]);
    return inventoryView(scope, q);
  }

  async service(
    realmId: string,
    id: string,
    q: InventoryQuery,
  ): Promise<ServiceDetail> {
    const [, scope] = await Promise.all([
      this.realms.findOne(realmId),
      this.scope(realmId, q),
    ]);
    const detail = /^[0-9a-f]{32}$/.test(id)
      ? serviceDetail(scope, q, id)
      : null;
    if (!detail) throw new NotFoundException('Service not found');
    return detail;
  }

  /** The migration plan over every pair in scope; see `planView`. */
  async plan(realmId: string, q: InventoryQuery): Promise<PlanView> {
    const [, scope] = await Promise.all([
      this.realms.findOne(realmId),
      this.scope(realmId, q),
    ]);
    return planView(scope, q, this.profile());
  }

  /** The deployment's jurisdiction profile, which dates the plan. */
  private profile(): GuardianConfig['profile'] {
    return this.config.getOrThrow<GuardianConfig['profile']>(
      'guardian.profile',
    );
  }

  async machines(realmId: string, q: InventoryQuery): Promise<MachineView[]> {
    const [, scope] = await Promise.all([
      this.realms.findOne(realmId),
      this.scope(realmId, q, true),
    ]);
    return machinesView(scope, q);
  }

  async cbom(
    realmId: string,
    q: InventoryQuery,
  ): Promise<{ realm: RealmRow; bom: CycloneDx }> {
    const [realm, scope] = await Promise.all([
      this.realms.findOne(realmId),
      this.scope(realmId, q),
    ]);
    return { realm, bom: cbom(scope, q, realm) };
  }

  /**
   * Every active realm's CBOM in one (`mergeBoms`): the "all realms" view an
   * inventory tool hands over, the root realm's name naming the deployment.
   * The realms are read at once, each from the row the listing gave.
   */
  async allRealmsCbom(q: InventoryQuery): Promise<CycloneDx> {
    const realms = await this.realms.findAll('active');
    const boms = await Promise.all(
      realms.map(async (realm) => ({
        realm: { id: realm.id, name: realm.name },
        bom: cbom(await this.scope(realm.id, q), q, realm),
      })),
    );
    const root = realms.find((r) => r.parentRealmId === null) ?? realms[0];
    return mergeBoms(
      boms,
      { name: root?.name ?? 'guardian', at: new Date() },
      q,
    );
  }

  async csv(
    realmId: string,
    q: InventoryQuery,
  ): Promise<{ realm: RealmRow; csv: string }> {
    const [realm, scope] = await Promise.all([
      this.realms.findOne(realmId),
      this.scope(realmId, q),
    ]);
    return { realm, csv: csv(scope, q) };
  }

  /**
   * What every route reads, scoped as the realm's telemetry is: the realm's
   * active nodes, and their rows last seen in the window -- both sources,
   * since coverage and machines count either. With `newest`, each node's
   * newest row whatever the window as well, which only coverage and the
   * machines say. The realm itself (its 404) is the caller's to read, beside
   * this. A readiness report reads each realm's through it too.
   */
  scope(realmId: string, q: InventoryQuery): Promise<Scope>;
  scope(
    realmId: string,
    q: InventoryQuery,
    newest: true,
  ): Promise<CoverageScope>;
  async scope(
    realmId: string,
    q: InventoryQuery,
    newest = false,
  ): Promise<Scope | CoverageScope> {
    const active = await this.nodes.roster(realmId, 'active');
    const now = Date.now();
    const since = now - WINDOWS[q.window];
    const ids = active.map((n) => n.id);

    const [rows, last] =
      ids.length === 0
        ? [[], []]
        : await Promise.all([
            this.db
              .select()
              .from(inventoryFlows)
              .where(
                and(
                  inArray(inventoryFlows.nodeId, ids),
                  gte(inventoryFlows.lastSeen, new Date(since)),
                ),
              ),
            newest
              ? this.db
                  .select({
                    nodeId: inventoryFlows.nodeId,
                    at: max(inventoryFlows.lastSeen),
                  })
                  .from(inventoryFlows)
                  .where(inArray(inventoryFlows.nodeId, ids))
                  .groupBy(inventoryFlows.nodeId)
              : [],
          ]);

    const scope: Scope = {
      nodes: active.map((n) => ({
        id: n.id,
        name: n.name,
        realmId: n.realmId,
        flows: n.flows,
      })),
      rows,
      now,
      since,
    };
    if (!newest) return scope;
    return {
      ...scope,
      lastRecord: new Map(
        last
          .filter((l) => l.at !== null)
          .map((l) => [l.nodeId, new Date(l.at!)]),
      ),
    };
  }
}
