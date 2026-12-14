import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import {
  exportLogs,
  observedFlow,
  observedProbe,
  refusedRecord,
} from '../testing/otlp';
import { InventoryService } from './inventory.service';
import { QUIET_MS } from './inventory.view';
import { observedFlows as parsed } from './otlp.logs';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const A = '6f1c2a5e-0000-4000-8000-000000000001';
const REVOKED = '6f1c2a5e-0000-4000-8000-000000000009';
const P = 'anchor.observed_flow.';
const Q = { window: '7d', source: 'interfaces', policy: 'nist' } as const;

/**
 * The service against Drizzle's own SQL, through a stand-in for `pg` that
 * records each statement: what is checked is the statement Postgres would be
 * sent, one per batch. A batch comes with its active nodes (`known`), as the
 * controller reads them.
 */
describe('InventoryService', () => {
  let statements: { text: string; values: unknown[] }[];
  let active: string[];
  let deleted: number;
  /** A statement the stand-in refuses, as Postgres would a row it cannot take. */
  let refuses: (text: string, values: unknown[]) => boolean;
  /** How it refuses: by default for what the row holds, as Postgres says it. */
  let refusal: () => Error;
  /** Postgres's refusal of a value: bigint out of range, SQLSTATE 22003. */
  const outOfRange = () =>
    Object.assign(new Error('bigint out of range'), { code: '22003' });
  /** pg's word for a connection the server ended: no SQLSTATE at all. */
  const terminated = () => new Error('Connection terminated unexpectedly');
  /**
   * While set, each write waits here until the spec fails it: a write in
   * flight, as long as the spec needs.
   */
  let held: (() => void)[] | null;

  const client = {
    query: jest.fn((config: { text: string }, values: unknown[] = []) => {
      statements.push({ text: config.text, values });
      if (held && config.text.startsWith('insert into "inventory_flows"')) {
        const waiting = held;
        return new Promise((_, reject) =>
          waiting.push(() => reject(new Error('the database is gone'))),
        );
      }
      if (refuses(config.text, values)) {
        return Promise.reject(refusal());
      }
      if (config.text.startsWith('delete from "inventory_flows"')) {
        return Promise.resolve({ rows: [], rowCount: deleted });
      }
      if (config.text.startsWith('select count(*)')) {
        return Promise.resolve({ rows: [['3']] });
      }
      return Promise.resolve({ rows: [] });
    }),
  };
  const realms = { findOne: jest.fn(), findAll: jest.fn() };
  const nodes = { roster: jest.fn() };
  let profile = 'us-dod';

  const service = () =>
    new InventoryService(
      drizzle({ client, schema } as never) as unknown as Database,
      realms as unknown as RealmService,
      nodes as unknown as ConfluxNodeService,
      {
        getOrThrow: (key: string) =>
          key === 'guardian.profile' ? profile : undefined,
      } as unknown as ConfigService,
    );

  const inserts = () =>
    statements.filter((s) =>
      s.text.startsWith('insert into "inventory_flows"'),
    );

  /** The batch's active nodes, as `OtlpController` hands them in. */
  const known = () => new Set(active);

  beforeEach(() => {
    statements = [];
    active = [A];
    deleted = 0;
    refuses = () => false;
    refusal = outOfRange;
    held = null;
    profile = 'us-dod';
    jest.clearAllMocks();
  });

  describe('ingest', () => {
    it('writes a batch in one upsert that adds to what each row holds', async () => {
      const result = await service().ingest(
        parsed(
          exportLogs({ id: A }, [
            observedFlow({ [`${P}id`]: 1 }),
            observedFlow({ [`${P}id`]: 2 }),
            observedFlow({ [`${P}id`]: 3, 'process.executable.name': 'wget' }),
          ]),
        ),
        known(),
      );

      expect(result).toEqual({ accepted: 3, dropped: 0, rows: 2 });
      expect(inserts()).toHaveLength(1);
      // The one statement, and nothing around it: no transaction to open.
      expect(
        statements.filter((s) => !s.text.startsWith('select')),
      ).toHaveLength(1);
      const [{ text }] = inserts();
      expect(text).toContain(
        'on conflict ("node_id","source","role","server","server_port",' +
          '"transport","protocol","application","key_exchange","kex_group",' +
          '"lagging","tls_version","cipher") do update set',
      );
      for (const set of [
        '"flows" = "inventory_flows"."flows" + excluded."flows"',
        '"bytes_to_server" = "inventory_flows"."bytes_to_server" + excluded."bytes_to_server"',
        '"client_offered_pq" = "inventory_flows"."client_offered_pq" OR excluded."client_offered_pq"',
        '"first_seen" = LEAST("inventory_flows"."first_seen", excluded."first_seen")',
        '"last_seen" = GREATEST("inventory_flows"."last_seen", excluded."last_seen")',
      ]) {
        expect(text).toContain(set);
      }
    });

    it('drops what a node outside the batch’s active nodes sent, and asks the database nothing of nodes', async () => {
      const result = await service().ingest(
        parsed({
          resourceLogs: [
            ...(exportLogs({ id: A }, [observedFlow()]).resourceLogs as []),
            ...(exportLogs({ id: REVOKED }, [observedFlow()])
              .resourceLogs as []),
            ...(exportLogs({ id: 'not-a-uuid' }, [observedFlow()])
              .resourceLogs as []),
          ],
        }),
        known(),
      );

      expect(result).toEqual({ accepted: 1, dropped: 2, rows: 1 });
      // The set the controller read is the one lookup (FlowRecordsService).
      expect(statements.some((s) => s.text.includes('from "nodes"'))).toBe(
        false,
      );
      expect(inserts()[0].values).toContain(A);
      expect(inserts()[0].values).not.toContain(REVOKED);
    });

    it('folds no probe summary or refusal: a batch of them leaves the inventory as it was', async () => {
      expect(
        await service().ingest(
          parsed(exportLogs({ id: A }, [observedProbe(), refusedRecord()])),
          known(),
        ),
      ).toEqual({ accepted: 0, dropped: 0, rows: 0 });
      expect(statements).toEqual([]);
    });

    it('writes nothing, and asks nothing, for a batch with nothing in it', async () => {
      expect(
        await service().ingest(parsed({ resourceLogs: [] }), known()),
      ).toEqual({
        accepted: 0,
        dropped: 0,
        rows: 0,
      });
      expect(statements).toEqual([]);

      active = [];
      await service().ingest(
        parsed(exportLogs({ id: A }, [observedFlow()])),
        known(),
      );
      expect(inserts()).toEqual([]);
    });

    it('loses only the row the database refuses, not the rest of the batch', async () => {
      // A batch the API failed is sent again and fails again, so one bad row
      // would otherwise cost every other node's records in it.
      refuses = (text, values) =>
        text.startsWith('insert into "inventory_flows"') &&
        values.includes('refused.example');
      const result = await service().ingest(
        parsed(
          exportLogs({ id: A }, [
            observedFlow({ 'server.address': 'a.example' }),
            observedFlow({ 'server.address': 'refused.example' }),
            observedFlow({ 'server.address': 'c.example' }),
          ]),
        ),
        known(),
      );

      expect(result).toEqual({ accepted: 3, dropped: 1, rows: 2 });
      // The batch's statement, then each row on its own, in one transaction.
      expect(inserts()).toHaveLength(4);
      expect(statements.at(-1)?.text).toBe('commit');
    });

    it('drops a lone row, and every row, the database refuses for what it holds: the batch is not sent again', async () => {
      refuses = (text) => text.startsWith('insert into "inventory_flows"');

      await expect(
        service().ingest(
          parsed(exportLogs({ id: A }, [observedFlow()])),
          known(),
        ),
      ).resolves.toEqual({ accepted: 1, dropped: 1, rows: 0 });
      // Refused once, and not asked again on its own.
      expect(inserts()).toHaveLength(1);

      await expect(
        service().ingest(
          parsed(
            exportLogs({ id: A }, [
              observedFlow({ 'server.address': 'a.example' }),
              observedFlow({ 'server.address': 'b.example' }),
            ]),
          ),
          known(),
        ),
      ).resolves.toEqual({ accepted: 2, dropped: 2, rows: 0 });
    });

    it('fails the batch when the database cannot take it, as when it is down, and asks no row again', async () => {
      refuses = (text) => text.startsWith('insert into "inventory_flows"');
      refusal = terminated;

      const failed = await service()
        .ingest(
          parsed(
            exportLogs({ id: A }, [
              observedFlow({ 'server.address': 'a.example' }),
              observedFlow({ 'server.address': 'b.example' }),
            ]),
          ),
          known(),
        )
        .then(
          () => null,
          (error: Error) => error,
        );

      // Drizzle wraps the driver's error; the statement's own is its cause.
      expect((failed?.cause as Error | undefined)?.message).toBe(
        'Connection terminated unexpectedly',
      );
      expect(inserts()).toHaveLength(1);
    });

    it('drops a refused row of a batch past one statement, in the batch transaction alone', async () => {
      // 2,001 rows are two statements; the first is refused for one row.
      refuses = (text, values) =>
        text.startsWith('insert into "inventory_flows"') &&
        values.includes('s7.example');

      const result = await service().ingest(
        parsed(
          exportLogs(
            { id: A },
            Array.from({ length: 2_001 }, (_, i) =>
              observedFlow({ 'server.address': `s${i}.example` }),
            ),
          ),
        ),
        known(),
      );

      expect(result).toEqual({ accepted: 2_001, dropped: 1, rows: 2_000 });
      const texts = statements.map((s) => s.text);
      expect(texts.filter((t) => t === 'begin')).toHaveLength(1);
      // A savepoint for the refused statement, then one per row: no third
      // level around the rows.
      const first = texts.findIndex((t) =>
        t.startsWith('insert into "inventory_flows"'),
      );
      expect(texts[first - 1]).toMatch(/^savepoint/);
      expect(texts[first + 1]).toMatch(/^rollback to savepoint/);
      expect(texts[first + 2]).toMatch(/^savepoint/);
      expect(texts[first + 3]).toMatch(/^insert into "inventory_flows"/);
      expect(texts.at(-1)).toBe('commit');
    });

    it('writes none of a batch past one statement when the database goes after the first', async () => {
      // 2,001 rows are two statements; the database goes at the second.
      refuses = (text) =>
        text.startsWith('insert into "inventory_flows"') &&
        inserts().length === 2;
      refusal = terminated;

      const failed = await service()
        .ingest(
          parsed(
            exportLogs(
              { id: A },
              Array.from({ length: 2_001 }, (_, i) =>
                observedFlow({ 'server.address': `s${i}.example` }),
              ),
            ),
          ),
          known(),
        )
        .then(
          () => null,
          (error: Error) => error,
        );

      expect(failed).not.toBeNull();
      expect(inserts()).toHaveLength(2);
      // The first statement's rows went with the transaction it was part of.
      const texts = statements.map((s) => s.text);
      expect(texts.indexOf('begin')).toBeLessThan(
        texts.findIndex((t) => t.startsWith('insert into "inventory_flows"')),
      );
      expect(texts).not.toContain('commit');
      expect(texts.at(-1)).toBe('rollback');
    });

    it('writes none of a batch whose rows the database stopped taking part way, so it is counted once when sent again', async () => {
      // The batch refused for a row; then, row by row, the database goes.
      refuses = (text, values) =>
        text.startsWith('insert into "inventory_flows"') &&
        (inserts().length === 1 || values.includes('c.example'));
      refusal = () => (inserts().length === 1 ? outOfRange() : terminated());

      await expect(
        service().ingest(
          parsed(
            exportLogs({ id: A }, [
              observedFlow({ 'server.address': 'a.example' }),
              observedFlow({ 'server.address': 'c.example' }),
            ]),
          ),
          known(),
        ),
      ).rejects.toThrow();
      // The row written before it went is rolled back with the rest.
      const after = statements
        .slice(statements.findIndex((s) => s.text === 'begin'))
        .map((s) => s.text);
      expect(after).toContain('rollback');
      expect(after).not.toContain('commit');
    });

    it('drops a record older than the inventory keeps', async () => {
      const old = Date.now() - 91 * 86_400_000;
      const result = await service().ingest(
        parsed(exportLogs({ id: A }, [observedFlow({}, { end: old })])),
        known(),
      );
      expect(result).toMatchObject({ accepted: 0, dropped: 1 });
      expect(inserts()).toEqual([]);
    });

    it('counts a flow once across batches', async () => {
      const inventory = service();
      await inventory.ingest(
        parsed(
          exportLogs({ id: A }, [
            observedFlow({ [`${P}end_reason`]: 'active' }),
          ]),
        ),
        known(),
      );
      await inventory.ingest(
        parsed(exportLogs({ id: A }, [observedFlow()])),
        known(),
      );

      // `flows` is the first column after the shape in each row's values.
      const flows = (s: { values: unknown[] }) => s.values[13];
      expect(inserts().map(flows)).toEqual([1, 0]);
    });

    it('counts a flow whose batch failed to write when the collector sends it again', async () => {
      const inventory = service();
      const batch = exportLogs({ id: A }, [
        observedFlow({ [`${P}end_reason`]: 'active' }),
      ]);
      refuses = (text) => text.startsWith('insert into "inventory_flows"');
      refusal = terminated;
      await expect(inventory.ingest(parsed(batch), known())).rejects.toThrow();

      refuses = () => false;
      await inventory.ingest(parsed(batch), known());
      await inventory.ingest(
        parsed(exportLogs({ id: A }, [observedFlow()])),
        known(),
      );

      const flows = (s: { values: unknown[] }) => s.values[13];
      // The refused statement, then the one sent again, then the flow's end.
      expect(inserts().map(flows)).toEqual([1, 1, 0]);
    });

    it('counts a flow once when two batches carrying it both fail to write, the first first', async () => {
      // The collector sends two batches at once. Were the second folded while
      // the first's write was in flight, the first's undo would put back what
      // was there before it, then the second's what the first had noted, and
      // the flow would be left noted as counted when neither was written.
      const inventory = service();
      const batch = () =>
        exportLogs({ id: A }, [observedFlow({ [`${P}end_reason`]: 'active' })]);
      /** Every write that can be in flight now is. */
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      held = [];
      const both = Promise.allSettled([
        inventory.ingest(parsed(batch()), known()),
        inventory.ingest(parsed(batch()), known()),
      ]);

      await settle();
      held.shift()!();
      await settle();
      held.shift()!();
      expect((await both).map((r) => r.status)).toEqual([
        'rejected',
        'rejected',
      ]);

      // Both sent again, once the database is back: counted once.
      held = null;
      await inventory.ingest(parsed(batch()), known());
      await inventory.ingest(parsed(batch()), known());
      const flows = (s: { values: unknown[] }) => s.values[13];
      expect(inserts().slice(-2).map(flows)).toEqual([1, 0]);
    });

    it('splits a batch only where Postgres’s parameter limit would', async () => {
      await service().ingest(
        parsed(
          exportLogs(
            { id: A },
            Array.from({ length: 2_500 }, (_, i) =>
              observedFlow({
                [`${P}id`]: i,
                'server.address': `s${i}.example`,
              }),
            ),
          ),
        ),
        known(),
      );

      expect(inserts()).toHaveLength(2);
      expect(inserts().every((s) => s.values.length < 65_535)).toBe(true);
    });
  });

  describe('prune', () => {
    it('deletes rows last seen over ninety days ago', async () => {
      deleted = 3;
      const before = Date.now();
      expect(await service().prune()).toBe(3);
      const after = Date.now();

      const [{ text, values }] = statements;
      expect(text).toBe(
        'delete from "inventory_flows" where "inventory_flows"."last_seen" < $1',
      );
      const cutoff = new Date(values[0] as string).getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 90 * 86_400_000);
      expect(cutoff).toBeLessThanOrEqual(after - 90 * 86_400_000);
    });

    it('logs a failure and carries on: it is a timer', async () => {
      client.query.mockRejectedValueOnce(new Error('connection lost'));
      await expect(service().prune()).resolves.toBe(0);
    });
  });

  describe('reading', () => {
    beforeEach(() => {
      realms.findOne.mockResolvedValue({ id: REALM, name: 'Office' });
      nodes.roster.mockResolvedValue([
        { id: A, name: 'alpha', realmId: REALM, flows: true },
      ]);
    });

    it('reads the realm’s active nodes’ rows in the window, and their newest', async () => {
      const view = await service().inventory(REALM, Q);

      expect(nodes.roster).toHaveBeenCalledWith(REALM, 'active');
      expect(view.coverage).toEqual({
        machines: 1,
        observing: 1,
        reporting: 0,
        lastRecordAt: null,
      });
      const [rows, newest] = statements;
      expect(rows.text).toMatch(
        /from "inventory_flows" where \("inventory_flows"\."node_id" in \(\$1\) and "inventory_flows"\."last_seen" >= \$2\)$/,
      );
      expect(rows.values[0]).toBe(A);
      expect(newest.text).toMatch(
        /^select "node_id", max\("last_seen"\) from "inventory_flows" .* group by "inventory_flows"\."node_id"$/,
      );
    });

    it('reads no newest row for what does not say it: a CBOM, the CSV, a service', async () => {
      await service().cbom(REALM, Q);
      await service().csv(REALM, Q);
      await service()
        .service(REALM, 'f'.repeat(32), Q)
        .catch(() => undefined);

      expect(statements).toHaveLength(3);
      expect(statements.some((s) => s.text.includes('max('))).toBe(false);
    });

    it('reads every realm’s CBOM at once, from the rows the listing gave', async () => {
      const B = '6f1c2a5e-0000-4000-8000-000000000002';
      const OTHER = '0b6c1a5e-0000-4000-8000-0000000000bb';
      realms.findAll.mockResolvedValue([
        { id: REALM, name: 'Office', parentRealmId: null },
        { id: OTHER, name: 'Field', parentRealmId: REALM },
      ]);
      // Each realm's roster answers only once both have been asked for.
      let asked = 0;
      let release!: () => void;
      const both = new Promise<void>((resolve) => (release = resolve));
      nodes.roster.mockImplementation(async (realmId: string) => {
        if (++asked === 2) release();
        await both;
        return [
          {
            id: realmId === REALM ? A : B,
            name: realmId === REALM ? 'alpha' : 'bravo',
            realmId,
            flows: true,
          },
        ];
      });

      const bom = await service().allRealmsCbom(Q);

      expect(realms.findOne).not.toHaveBeenCalled();
      expect(statements).toHaveLength(2);
      expect(statements.some((s) => s.text.includes('max('))).toBe(false);
      expect(bom.metadata).toMatchObject({ component: { name: 'Office' } });
      expect(bom.metadata.properties).toEqual(
        expect.arrayContaining([
          { name: 'guardian:inventory:realms', value: '2' },
          { name: 'guardian:inventory:window', value: '7d' },
        ]),
      );
    });

    it('dates the plan by the deployment’s profile', async () => {
      profile = 'au-ism';
      const plan = await service().plan(REALM, Q);

      expect(plan.deadlines.map((d) => d.source)).toEqual(['ASD ISM']);
    });

    it('asks the database nothing for a realm with no active node', async () => {
      nodes.roster.mockResolvedValue([]);
      const view = await service().inventory(REALM, Q);

      expect(statements).toEqual([]);
      expect(view.coverage.machines).toBe(0);
    });

    it('is 404 for a service id not in scope, or not an id at all', async () => {
      await expect(service().service(REALM, 'f'.repeat(32), Q)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service().service(REALM, '../x', Q)).rejects.toThrow(
        NotFoundException,
      );
    });

    describe('changedSince', () => {
      const AT = new Date('2026-12-08T06:00:00.000Z');

      it('counts in one statement the services of the realm’s active nodes seen anew, or gone quiet, since the moment: every network’s, uncapped', async () => {
        await expect(service().changedSince(REALM, AT)).resolves.toBe(3);

        expect(statements).toHaveLength(1);
        const [{ text, values }] = statements;
        expect(text).toMatch(/^select count\(\*\) from \(select /);
        // Rows seen since the moment, of the realm's active nodes, from either source.
        expect(text).toContain(
          'inner join "nodes" on "nodes"."id" = "inventory_flows"."node_id"',
        );
        expect(text).toMatch(
          /where \("nodes"\."realm_id" = \$\d+ and "nodes"\."status" = \$\d+ and "inventory_flows"\."last_seen" > \$\d+\)/,
        );
        expect(text).not.toMatch(/"inventory_flows"\."source" = /);
        // A service is a pair, as the inventory names one, in its realm.
        expect(text).toContain(
          `group by "nodes"."realm_id", "inventory_flows"."source", "inventory_flows"."server", "inventory_flows"."server_port", "inventory_flows"."transport", coalesce("inventory_flows"."protocol", ''), coalesce("inventory_flows"."application", '')`,
        );
        // A row first seen since (a new pair, machine or handshake: how a
        // service turns safe or regresses), or the pair quiet for a day since.
        expect(text).toMatch(
          /having \(max\("inventory_flows"\."first_seen"\) > \$\d+ or max\("inventory_flows"\."last_seen"\) < \$\d+\)/,
        );
        // Rows seen since a day before the moment: a pair last seen in that
        // day was still observed at the moment, and may have gone quiet since.
        expect(values).toEqual(
          expect.arrayContaining([
            REALM,
            'active',
            new Date(AT.getTime() - QUIET_MS).toISOString(),
          ]),
        );
        const [firstSeen, lastSeen] = values.filter(
          (v): v is Date => v instanceof Date,
        );
        expect(firstSeen).toEqual(AT);
        expect(
          Math.abs(lastSeen.getTime() - (Date.now() - QUIET_MS)),
        ).toBeLessThan(5_000);
        expect(text).not.toMatch(/ limit /);
        // No inventory read, and no realm read: the caller reads the realm.
        expect(nodes.roster).not.toHaveBeenCalled();
        expect(realms.findOne).not.toHaveBeenCalled();
      });

      it('counts across every active realm, a realm’s services apart from another’s', async () => {
        await expect(service().changedSince(null, AT)).resolves.toBe(3);

        const [{ text, values }] = statements;
        expect(text).toContain(
          'inner join "realms" on "realms"."id" = "nodes"."realm_id"',
        );
        expect(text).toMatch(/"realms"\."status" = \$\d+/);
        expect(text).not.toMatch(/"nodes"\."realm_id" = \$/);
        expect(values.filter((v) => v === 'active')).toHaveLength(2);
        expect(realms.findAll).not.toHaveBeenCalled();
      });
    });

    it('is 404 for a realm that is not one, as the realm lookup says', async () => {
      realms.findOne.mockRejectedValue(
        new NotFoundException('Realm not found'),
      );
      await expect(service().machines(REALM, Q)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
