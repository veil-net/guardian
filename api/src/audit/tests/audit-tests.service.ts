import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, isNotNull, sql } from 'drizzle-orm';

import { AccountsService } from '../../accounts/accounts.service';
import {
  DRIZZLE,
  lockUntilCommit,
  type Database,
} from '../../database/database.module';
import {
  accountEvents,
  auditState,
  auditTestSettings,
  auditTestTransitions,
  nodeRenewals,
  nodes,
  realms,
} from '../../database/schema';
import { InventoryService } from '../../inventory/inventory.service';
import { serviceRows } from '../../inventory/inventory.view';
import { EndpointsService } from '../../pki/pki.endpoints';
import { PkiService } from '../../pki/pki.service';
import { RealmControlService } from '../../realm-control/realm-control.service';
import { CATALOGUE, type TestId } from '../catalogue';
import {
  CHECKS,
  overdue,
  type Gathered,
  type TestItem,
  type TestResult,
  type TestStatus,
} from './checks';

/** The latest run, as `audit_state` keeps it. */
interface Latest {
  checkedAt: string;
  results: Record<string, TestResult & { since: string; found: number }>;
}

export interface TestView {
  id: TestId;
  title: string;
  area: 'discover' | 'protect' | 'manage';
  status: TestStatus | null;
  /** When it came to be in this status. */
  since: string | null;
  checkedAt: string | null;
  /** When the next scheduled run falls; null before the schedule starts. */
  nextRunAt: string | null;
  /** How far apart the scheduled runs are, in seconds. */
  everySeconds: number;
  total: number;
  found: number;
  owner: string | null;
  deadlineDays: number | null;
  overdue: boolean;
}

export interface TestDetail extends TestView {
  items: TestItem[];
  history: { at: string; status: TestStatus; total: number; found: number }[];
}

const STATE_KEY = 'tests';
const HOUR = 3_600_000;
/** How long after the API starts the first run waits, for the stack to settle. */
const FIRST_RUN = 60_000;
/** Items kept per test in the latest result; the count is kept whole. */
const ITEMS_KEPT = 200;

/**
 * Guardian's tests of its own records, each tied to the requirements it bears
 * on (the catalogue). Run hourly, and on demand by a manager; each says when
 * the next hourly run falls. Only a change of status is stored, so how long a
 * test has been failing is exact. An owner and a deadline make a test overdue
 * once it has been wrong longer than allowed.
 */
@Injectable()
export class AuditTestsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AuditTestsService.name);
  private first?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private running?: Promise<Latest>;
  /**
   * When the timers next fire, kept beside them rather than worked out: a
   * minute after the start until the first run, then the hourly ticks, which
   * count from the start too. A run a manager asks for moves neither.
   */
  private nextAt: Date | null = null;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: AccountsService,
    private readonly inventory: InventoryService,
    private readonly pki: PkiService,
    private readonly endpoints: EndpointsService,
    private readonly control: RealmControlService,
  ) {}

  onApplicationBootstrap(): void {
    // A first run once the stack has settled, then hourly from the start.
    const start = Date.now();
    this.nextAt = new Date(start + FIRST_RUN);
    this.first = setTimeout(() => {
      this.nextAt = new Date(start + HOUR);
      void this.run().catch((error: unknown) => {
        this.logger.warn(
          `Scheduled compliance test run failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, FIRST_RUN);
    this.first.unref();
    this.timer = setInterval(() => {
      this.nextAt = new Date(Date.now() + HOUR);
      void this.run().catch((error: unknown) => {
        this.logger.warn(
          `Scheduled compliance test run failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, HOUR);
    this.timer.unref();
  }

  /** No run starts after this, and one under way finishes before the pool is drained. */
  async onApplicationShutdown(): Promise<void> {
    clearTimeout(this.first);
    clearInterval(this.timer);
    this.nextAt = null;
    await this.running?.catch(() => undefined);
  }

  /** One run of every test. One at a time; a caller during a run shares it. */
  run(): Promise<Latest> {
    this.running ??= this.runOnce().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  async list(): Promise<TestView[]> {
    const [latest, settings] = await Promise.all([
      this.latest(),
      this.settings(),
    ]);
    return CATALOGUE.tests.map((t) =>
      this.view(t.id, latest, settings.get(t.id)),
    );
  }

  async detail(id: string): Promise<TestDetail> {
    const test = CATALOGUE.tests.find((t) => t.id === id);
    if (!test) throw new NotFoundException(`Audit test ${id} not found.`);
    const [latest, setting, history] = await Promise.all([
      this.latest(),
      this.setting(id),
      this.db
        .select()
        .from(auditTestTransitions)
        .where(eq(auditTestTransitions.testId, id))
        .orderBy(desc(auditTestTransitions.at))
        .limit(500),
    ]);
    return {
      ...this.view(test.id, latest, setting),
      items: latest?.results[id]?.items ?? [],
      history: history.map((h) => ({
        at: h.at.toISOString(),
        status: h.status,
        total: h.total,
        found: h.found,
      })),
    };
  }

  /** The latest status of every test, for working out each requirement's. */
  async statuses(): Promise<Map<string, TestStatus>> {
    const latest = await this.latest();
    return new Map(
      Object.entries(latest?.results ?? {}).map(([id, r]) => [id, r.status]),
    );
  }

  async configure(
    id: string,
    body: { owner?: string | null; deadlineDays?: number | null },
    by: string,
  ): Promise<TestView> {
    const test = CATALOGUE.tests.find((t) => t.id === id);
    if (!test) throw new NotFoundException(`Audit test ${id} not found.`);
    let owner: { subject: string; username: string } | null | undefined;
    if (body.owner !== undefined) {
      if (body.owner === null) owner = null;
      else {
        // Who a node may be handed to may own a test: one that is none, a
        // service account or a disabled one is refused alike.
        owner = await this.accounts
          .ownerFor(body.owner)
          .catch((error: unknown) => {
            if (
              error instanceof NotFoundException ||
              error instanceof BadRequestException ||
              error instanceof ConflictException
            )
              throw new BadRequestException(
                'The owner must be an enabled account.',
              );
            throw error;
          });
      }
    }
    const patch = {
      ...(owner !== undefined
        ? {
            ownerSubject: owner?.subject ?? null,
            ownerUsername: owner?.username ?? null,
          }
        : {}),
      ...(body.deadlineDays !== undefined
        ? { deadlineDays: body.deadlineDays }
        : {}),
      updatedAt: new Date(),
      updatedBy: by,
    };
    await this.db
      .insert(auditTestSettings)
      .values({ testId: id, ...patch })
      .onConflictDoUpdate({ target: auditTestSettings.testId, set: patch });
    const [latest, saved] = await Promise.all([
      this.latest(),
      this.setting(id),
    ]);
    return this.view(test.id, latest, saved);
  }

  private async setting(
    id: string,
  ): Promise<typeof auditTestSettings.$inferSelect | undefined> {
    const [row] = await this.db
      .select()
      .from(auditTestSettings)
      .where(eq(auditTestSettings.testId, id))
      .limit(1);
    return row;
  }

  // --- running -------------------------------------------------------------

  private async runOnce(): Promise<Latest> {
    const g = await this.gather();
    const results: Latest['results'] = {};
    // What a run compares with is the record the last one stored, read and
    // written under one lock: two runs at once -- the hourly one and Run now --
    // store one change once, and a write that fails leaves the record whole.
    const latest = await this.db.transaction(async (tx) => {
      await lockUntilCommit(tx, STATE_KEY);
      const before = await this.latest(tx);
      const changes: (typeof auditTestTransitions.$inferInsert)[] = [];
      for (const test of CATALOGUE.tests) {
        let r: TestResult;
        try {
          r = CHECKS[test.id](g);
        } catch (error) {
          r = {
            status: 'attention',
            total: 0,
            items: [
              {
                label: test.title,
                detail: `The test could not run: ${(error as Error).message}`,
              },
            ],
          };
        }
        const previous = before?.results[test.id];
        const changed = previous?.status !== r.status;
        if (changed)
          changes.push({
            testId: test.id,
            at: g.now,
            status: r.status,
            total: r.total,
            found: r.items.length,
          });
        results[test.id] = {
          ...r,
          found: r.items.length,
          items: r.items.slice(0, ITEMS_KEPT),
          since: changed ? g.now.toISOString() : previous.since,
        };
      }
      if (changes.length) await tx.insert(auditTestTransitions).values(changes);
      const stored: Latest = { checkedAt: g.now.toISOString(), results };
      await tx
        .insert(auditState)
        .values({ key: STATE_KEY, value: { ...stored } })
        .onConflictDoUpdate({
          target: auditState.key,
          set: { value: { ...stored }, updatedAt: new Date() },
        });
      return stored;
    });
    const failing = Object.values(results).filter(
      (r) => r.status === 'failing',
    ).length;
    if (failing) this.logger.warn(`Audit tests: ${failing} failing`);
    return latest;
  }

  /** Everything the tests read, once per run. */
  private async gather(): Promise<Gathered> {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const quarterAgo = new Date(now.getTime() - 90 * 86_400_000);

    const perRealmPromise = this.db
      .select({ id: realms.id, name: realms.name })
      .from(realms)
      .where(eq(realms.status, 'active'))
      .orderBy(asc(realms.name))
      .then((activeRealms) =>
        Promise.all(
          activeRealms.map(async (realm) => {
            const q = {
              window: '7d' as const,
              source: 'interfaces' as const,
              policy: 'nist' as const,
            };
            const [rows, realmBlocks] = await Promise.all([
              this.inventory
                .scope(realm.id, q)
                .then((scope) => serviceRows(scope, q))
                .catch(() => null),
              this.control.blocks(realm.id).catch(() => null),
            ]);
            return { realm, rows, realmBlocks };
          }),
        ),
      );

    const [
      perRealm,
      accounts,
      events,
      machines,
      refused,
      afterRevocation,
      certificates,
      authorities,
      endpoints,
    ] = await Promise.all([
      perRealmPromise,
      this.accounts
        .list('')
        .then((v) => v.accounts)
        .catch(() => null),
      this.db
        .select({
          actorSubject: accountEvents.actorSubject,
          actorUsername: accountEvents.actorUsername,
          targetSubject: accountEvents.targetSubject,
          targetUsername: accountEvents.targetUsername,
          action: accountEvents.action,
          at: accountEvents.at,
          outcome: sql<string>`${accountEvents.details}->>'outcome'`,
        })
        .from(accountEvents)
        .where(gte(accountEvents.at, quarterAgo)),
      this.db
        .select({
          realm: realms.name,
          name: nodes.name,
          status: nodes.status,
          notAfter: nodes.notAfter,
          issuedBy: nodes.issuedBy,
          revokedAt: nodes.revokedAt,
        })
        .from(nodes)
        .innerJoin(realms, eq(realms.id, nodes.realmId)),
      this.db
        .select({
          realm: realms.name,
          machine: nodes.name,
          at: nodeRenewals.at,
          reason: nodeRenewals.reason,
        })
        .from(nodeRenewals)
        .innerJoin(nodes, eq(nodes.id, nodeRenewals.nodeId))
        .innerJoin(realms, eq(realms.id, nodeRenewals.realmId))
        .where(
          and(
            eq(nodeRenewals.outcome, 'refused'),
            gte(nodeRenewals.at, dayAgo),
          ),
        ),
      this.db
        .select({
          realm: realms.name,
          machine: nodes.name,
          at: nodeRenewals.at,
        })
        .from(nodeRenewals)
        .innerJoin(nodes, eq(nodes.id, nodeRenewals.nodeId))
        .innerJoin(realms, eq(realms.id, nodeRenewals.realmId))
        .where(
          and(
            eq(nodeRenewals.outcome, 'renewed'),
            isNotNull(nodes.revokedAt),
            gt(nodeRenewals.at, nodes.revokedAt),
          ),
        ),
      this.pki.certificates().catch(() => null),
      this.pki.authorities().catch(() => null),
      this.endpoints.list().catch(() => null),
    ]);

    const services: Gathered['services'] = perRealm.some((r) => !r.rows)
      ? null
      : perRealm.flatMap(({ realm, rows }) =>
          rows!.map((s) => ({
            realm: realm.name,
            server: s.server,
            port: s.port,
            risk: s.risk,
            tlsVersion: s.tlsVersion,
            protocol: s.protocol,
            riskCode: s.riskCode,
            reason: s.riskReason,
          })),
        );
    const blocks: Gathered['blocks'] = perRealm.some((r) => !r.realmBlocks)
      ? null
      : perRealm.flatMap(({ realm, realmBlocks }) =>
          realmBlocks!.map((block) => ({ realm: realm.name, block })),
        );

    return {
      now,
      accounts,
      accountEvents: events.map((e) => ({
        ...e,
        outcome: e.outcome ?? 'done',
      })),
      machines,
      refusedRenewals: refused,
      renewedAfterRevocation: afterRevocation,
      revokedMachines: machines.filter((m) => m.revokedAt).length,
      services,
      blocks,
      certificates,
      authorities,
      endpoints,
    };
  }

  private async latest(
    db: Pick<Database, 'select'> = this.db,
  ): Promise<Latest | null> {
    const [row] = await db
      .select({ value: auditState.value })
      .from(auditState)
      .where(eq(auditState.key, STATE_KEY));
    return (row?.value as unknown as Latest | undefined) ?? null;
  }

  private async settings() {
    const rows = await this.db.select().from(auditTestSettings);
    return new Map(rows.map((r) => [r.testId, r]));
  }

  private view(
    id: TestId,
    latest: Latest | null,
    settings:
      { ownerUsername: string | null; deadlineDays: number | null } | undefined,
  ): TestView {
    const test = CATALOGUE.tests.find((t) => t.id === id)!;
    const r = latest?.results[id];
    const since = r?.since ? new Date(r.since) : null;
    return {
      id,
      title: test.title,
      area: test.area,
      status: r?.status ?? null,
      since: r?.since ?? null,
      checkedAt: latest?.checkedAt ?? null,
      nextRunAt: this.nextAt?.toISOString() ?? null,
      everySeconds: HOUR / 1000,
      total: r?.total ?? 0,
      found: r?.found ?? 0,
      owner: settings?.ownerUsername ?? null,
      deadlineDays: settings?.deadlineDays ?? null,
      overdue: r
        ? overdue(r.status, since, settings?.deadlineDays ?? null, new Date())
        : false,
    };
  }
}
