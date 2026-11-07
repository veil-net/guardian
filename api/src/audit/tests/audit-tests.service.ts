import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, isNotNull, sql } from 'drizzle-orm';

import { AccountsService } from '../../accounts/accounts.service';
import { DRIZZLE, type Database } from '../../database/database.module';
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
/** Items kept per test in the latest result; the count is kept whole. */
const ITEMS_KEPT = 200;

/**
 * Guardian's tests of its own records, each tied to the requirements it bears
 * on (the catalogue). Run hourly, and on demand by a manager; only a change of
 * status is stored, so how long a test has been failing is exact. An owner and
 * a deadline make a test overdue once it has been wrong longer than allowed.
 */
@Injectable()
export class AuditTestsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AuditTestsService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<Latest>;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: AccountsService,
    private readonly inventory: InventoryService,
    private readonly pki: PkiService,
    private readonly endpoints: EndpointsService,
    private readonly control: RealmControlService,
  ) {}

  onApplicationBootstrap(): void {
    // A first run once the stack has settled, then hourly.
    setTimeout(() => void this.run().catch(() => undefined), 60_000).unref();
    this.timer = setInterval(
      () => void this.run().catch(() => undefined),
      HOUR,
    );
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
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
    if (!test) throw new NotFoundException(`There is no test ${id}`);
    const [latest, settings, history] = await Promise.all([
      this.latest(),
      this.settings(),
      this.db
        .select()
        .from(auditTestTransitions)
        .where(eq(auditTestTransitions.testId, id))
        .orderBy(desc(auditTestTransitions.at))
        .limit(500),
    ]);
    return {
      ...this.view(test.id, latest, settings.get(id)),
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
    if (!CATALOGUE.tests.some((t) => t.id === id))
      throw new NotFoundException(`There is no test ${id}`);
    let owner: { subject: string; username: string } | null | undefined;
    if (body.owner !== undefined) {
      if (body.owner === null) owner = null;
      else {
        const { accounts } = await this.accounts.list('');
        const a = accounts.find((x) => x.id === body.owner);
        if (!a || !a.enabled)
          throw new BadRequestException(
            'The owner must be an enabled account.',
          );
        owner = { subject: a.id, username: a.username };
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
    return (await this.list()).find((t) => t.id === id)!;
  }

  // --- running -------------------------------------------------------------

  private async runOnce(): Promise<Latest> {
    const g = await this.gather();
    const before = await this.latest();
    const results: Latest['results'] = {};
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
              detail: `Could not run: ${(error as Error).message}`,
            },
          ],
        };
      }
      const previous = before?.results[test.id];
      const changed = previous?.status !== r.status;
      if (changed) {
        await this.db.insert(auditTestTransitions).values({
          testId: test.id,
          at: g.now,
          status: r.status,
          total: r.total,
          found: r.items.length,
        });
      }
      results[test.id] = {
        ...r,
        found: r.items.length,
        items: r.items.slice(0, ITEMS_KEPT),
        since: changed || !previous ? g.now.toISOString() : previous.since,
      };
    }
    const latest: Latest = { checkedAt: g.now.toISOString(), results };
    await this.db
      .insert(auditState)
      .values({ key: STATE_KEY, value: { ...latest } })
      .onConflictDoUpdate({
        target: auditState.key,
        set: { value: { ...latest }, updatedAt: new Date() },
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
    const activeRealms = await this.db
      .select({ id: realms.id, name: realms.name })
      .from(realms)
      .where(eq(realms.status, 'active'))
      .orderBy(asc(realms.name));

    const accounts = await this.accounts
      .list('')
      .then((v) => v.accounts)
      .catch(() => null);
    const events = await this.db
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
      .where(gte(accountEvents.at, quarterAgo));
    const machines = await this.db
      .select({
        realm: realms.name,
        name: nodes.name,
        status: nodes.status,
        notAfter: nodes.notAfter,
        issuedBy: nodes.issuedBy,
        revokedAt: nodes.revokedAt,
      })
      .from(nodes)
      .innerJoin(realms, eq(realms.id, nodes.realmId));
    const refused = await this.db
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
        and(eq(nodeRenewals.outcome, 'refused'), gte(nodeRenewals.at, dayAgo)),
      );
    const afterRevocation = await this.db
      .select({ realm: realms.name, machine: nodes.name, at: nodeRenewals.at })
      .from(nodeRenewals)
      .innerJoin(nodes, eq(nodes.id, nodeRenewals.nodeId))
      .innerJoin(realms, eq(realms.id, nodeRenewals.realmId))
      .where(
        and(
          eq(nodeRenewals.outcome, 'renewed'),
          isNotNull(nodes.revokedAt),
          gt(nodeRenewals.at, nodes.revokedAt),
        ),
      );

    const services: Gathered['services'] = [];
    let blocks: Gathered['blocks'] = [];
    for (const realm of activeRealms) {
      const view = await this.inventory
        .inventory(realm.id, {
          window: '7d',
          source: 'interfaces',
          policy: 'nist',
        })
        .catch(() => null);
      for (const s of view?.services ?? []) {
        services.push({
          realm: realm.name,
          server: s.server,
          port: s.port,
          risk: s.risk,
          tlsVersion: s.tlsVersion,
          protocol: s.protocol,
          reason: s.riskReason,
        });
      }
      if (blocks) {
        try {
          for (const b of await this.control.blocks(realm.id))
            blocks.push({ realm: realm.name, block: b });
        } catch {
          blocks = null;
        }
      }
    }

    const [certificates, authorities, endpoints] = await Promise.all([
      this.pki.certificates().catch(() => []),
      this.pki.authorities().catch(() => []),
      this.endpoints.list().catch(() => []),
    ]);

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

  private async latest(): Promise<Latest | null> {
    const [row] = await this.db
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
      total: r?.total ?? 0,
      found: r?.found ?? r?.items.length ?? 0,
      owner: settings?.ownerUsername ?? null,
      deadlineDays: settings?.deadlineDays ?? null,
      overdue: r
        ? overdue(r.status, since, settings?.deadlineDays ?? null, new Date())
        : false,
    };
  }
}
