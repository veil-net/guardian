import {
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { FlowQueryService, QueryRate } from './flow-query.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const NODE = '6f1c2a5e-0000-4000-8000-000000000001';
const AGENT: GuardianPrincipal = {
  subject: 'service-account-guardian-sa-ai-agent',
  roles: [],
  kind: 'service',
  serviceAccountId: '9c1b2a5e-0000-4000-8000-0000000000aa',
};
const PERSON: GuardianPrincipal = { subject: 'alice', roles: [] };
const NOW = Date.UTC(2026, 11, 13, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;

/**
 * The queries against Drizzle's own SQL, through a stand-in for `pg` that
 * records each statement and answers the rows a spec gives it: what is
 * checked is what Postgres would be sent, and that every read is the realm's.
 */
describe('FlowQueryService', () => {
  let statements: { text: string; values: unknown[] }[];
  /** The rows the next select answers, each as `pg` hands one in array mode. */
  let answer: unknown[][];
  let refuse: Error | null;

  const client = {
    query: jest.fn(
      (config: { text: string; rowMode?: string }, values: unknown[] = []) => {
        statements.push({ text: config.text, values });
        if (config.text.startsWith('select') && refuse) {
          return Promise.reject(refuse);
        }
        if (config.text.startsWith('select')) {
          const rows = answer;
          answer = [];
          return Promise.resolve({ rows, rowCount: rows.length });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    ),
  };

  let rate: QueryRate;
  const service = () =>
    new FlowQueryService(
      drizzle({ client, schema } as never) as unknown as Database,
      rate,
    );
  const selects = () => statements.filter((s) => s.text.startsWith('select'));

  beforeEach(() => {
    statements = [];
    answer = [];
    refuse = null;
    rate = new QueryRate();
    jest.useFakeTimers({
      now: NOW,
      doNotFake: ['nextTick', 'setImmediate'],
    });
  });
  afterEach(() => jest.useRealTimers());

  describe('search', () => {
    it('reads the realm’s records in the window, every filter as SQL', async () => {
      await service().search(REALM, AGENT, {
        from: iso(NOW - 2 * HOUR),
        to: iso(NOW),
        nodes: [NODE],
        source: 'interfaces',
        role: 'client',
        process: ['curl', 'sshd'],
        unit: ['sshd.service'],
        user: ['alice'],
        transport: ['tcp'],
        protocol: ['ssh'],
        application: ['http'],
        keyExchange: ['classical'],
        peer: ['anchorpeer1'],
        endReason: ['closed'],
        clientAddress: '10.0.0.0/8',
        serverAddress: '203.0.113.5',
        serverName: '*.Example.com',
        ports: [22, 443],
        minBytes: 1_000_000,
        joined: false,
      });

      const [{ text, values }] = selects();
      for (const part of [
        '"flow_records"."realm_id" = $',
        '"flow_records"."end_time" >= $',
        '"flow_records"."end_time" < $',
        '"flow_records"."node_id" in ($',
        '"flow_records"."source" = $',
        '"flow_records"."role" = $',
        '"flow_records"."process" in ($',
        '"flow_records"."unit" in ($',
        '"flow_records"."user_name" in ($',
        '"flow_records"."transport" in ($',
        '"flow_records"."protocol" in ($',
        '"flow_records"."app_protocol" in ($',
        '"flow_records"."key_exchange" in ($',
        '"flow_records"."peer" in ($',
        '"flow_records"."end_reason" in ($',
        '"flow_records"."client_address" <<= $',
        '"flow_records"."server_ip" <<= $',
        'lower("flow_records"."server") like $',
        'lower("flow_records"."server_name") like $',
        '"flow_records"."server_port" in ($',
        '"flow_records"."bytes_to_server" + "flow_records"."bytes_to_client" >= $',
        '"flow_records"."joined" = $',
        'order by "flow_records"."end_time" desc, "flow_records"."id" desc',
      ]) {
        expect(text).toContain(part);
      }
      expect(values).toEqual(
        expect.arrayContaining([
          REALM,
          NODE,
          'curl',
          'sshd',
          '10.0.0.0/8',
          '203.0.113.5',
          // Lower-cased, and LIKE's own characters taken literally.
          '%.example.com',
          22,
          443,
          1_000_000,
          // A page and one more, to say whether there is a next.
          101,
        ]),
      );
    });

    it('reads the last hour when no window is named', async () => {
      await service().search(REALM, AGENT, {});
      const [{ values }] = selects();
      expect(values).toEqual(
        expect.arrayContaining([iso(NOW - HOUR), iso(NOW)]),
      );
    });

    it('matches a server name exactly, its LIKE characters taken literally', async () => {
      await service().search(REALM, AGENT, { serverName: 'a_b%.example' });
      const [{ text, values }] = selects();
      expect(text).toContain('lower("flow_records"."server") = $');
      expect(values).toContain('a_b%.example');

      statements = [];
      await service().search(REALM, AGENT, { serverName: '*.a_b%.example' });
      expect(selects()[0].values).toContain('%.a\\_b\\%.example');
    });

    it('refuses a window past seven days, or one that ends before it starts, saying how to narrow it', async () => {
      const wide = service().search(REALM, AGENT, {
        from: iso(NOW - 8 * 24 * HOUR),
        to: iso(NOW),
      });
      await expect(wide).rejects.toThrow(BadRequestException);
      await expect(wide).rejects.toThrow(/at most 7 days.*8 days/);

      await expect(
        service().search(REALM, AGENT, { from: iso(NOW), to: iso(NOW - HOUR) }),
      ).rejects.toThrow(/from must be before to/);
      expect(selects()).toHaveLength(0);
    });

    it('answers the fields asked for, and a cursor that carries on where the page stopped', async () => {
      // id, endTime, then the fields asked for, as the select names them.
      answer = [
        [7, iso(NOW - 60_000), 'curl'],
        [6, iso(NOW - 120_000), 'wget'],
      ];
      const page = await service().search(REALM, AGENT, {
        fields: ['process'],
        limit: 1,
      });

      expect(page.records).toEqual([
        { id: '7', endTime: iso(NOW - 60_000), process: 'curl' },
      ]);
      expect(page.next).toEqual(expect.any(String));
      expect(page.untrusted).toEqual(
        expect.arrayContaining(['server', 'process', 'userName', 'details']),
      );

      statements = [];
      await service().search(REALM, AGENT, {
        fields: ['process'],
        limit: 1,
        cursor: page.next!,
      });
      const [{ text, values }] = selects();
      expect(text).toContain(
        '("flow_records"."end_time", "flow_records"."id") < ($',
      );
      expect(values).toEqual(expect.arrayContaining([iso(NOW - 60_000), 7]));
    });

    it('refuses a cursor it did not write', async () => {
      await expect(
        service().search(REALM, AGENT, { cursor: 'not-a-cursor' }),
      ).rejects.toThrow(/cursor/);
      // One written for another sort.
      answer = [
        [7, iso(NOW), 9],
        [6, iso(NOW), 8],
      ];
      const page = await service().search(REALM, AGENT, {
        fields: ['bytesToServer'],
        sort: 'bytes',
        limit: 1,
      });
      await expect(
        service().search(REALM, AGENT, { cursor: page.next! }),
      ).rejects.toThrow(/cursor/);
    });
  });

  describe('summarize', () => {
    it('groups by up to three keys, counting distinct flows rather than records', async () => {
      await service().summarize(REALM, AGENT, {
        groupBy: ['process', 'serverAddress', 'time'],
        bucket: '5m',
      });

      const [{ text }] = selects();
      // Drizzle names a lone table's columns bare in the select list and
      // whole elsewhere; Postgres matches them to the GROUP BY as columns.
      for (const part of [
        'select "process", host("server_ip"), date_bin(\'5 minutes\'::interval, "end_time", timestamptz \'2000-01-01\')',
        'count(DISTINCT ("node_id", "flow_id"))',
        'count(DISTINCT "server")',
        'min("start_time")',
        'max("end_time")',
        '"flow_records"."realm_id" = $',
        'group by "flow_records"."process", host("flow_records"."server_ip"), date_bin(',
      ]) {
        expect(text).toContain(part);
      }
    });

    it('answers each group with its totals, and says when there were more', async () => {
      // The keys, then flows, records, bytes each way, servers, first, last.
      answer = [
        ['curl', 3, 5, 10, 20, 2, iso(NOW - HOUR), iso(NOW)],
        ['wget', 1, 1, 1, 2, 1, iso(NOW - HOUR), iso(NOW)],
      ];
      const summary = await service().summarize(REALM, AGENT, {
        groupBy: ['process'],
        limit: 1,
      });

      expect(summary).toEqual({
        groups: [
          {
            key: { process: 'curl' },
            flows: 3,
            records: 5,
            bytesToServer: 10,
            bytesToClient: 20,
            servers: 2,
            firstSeen: iso(NOW - HOUR),
            lastSeen: iso(NOW),
          },
        ],
        truncated: true,
        untrusted: expect.any(Array) as unknown,
      });
    });
  });

  describe('compare', () => {
    it('answers the groups the window has and the baseline never had', async () => {
      await service().compare(REALM, AGENT, {
        baselineFrom: iso(NOW - 7 * 24 * HOUR),
        baselineTo: iso(NOW - HOUR),
        from: iso(NOW - HOUR),
        to: iso(NOW),
        groupBy: ['process', 'serverName'],
        process: ['sshd'],
      });

      const [{ text, values }] = selects();
      expect(text).toContain(
        'not exists (select 1 from "flow_records" "baseline"',
      );
      expect(text).toContain(
        '"baseline"."process" IS NOT DISTINCT FROM "flow_records"."process"',
      );
      expect(text).toContain('"baseline"."realm_id" = $');
      // The filters hold in the baseline too.
      expect(text).toContain('"baseline"."process" in ($');
      expect(values).toEqual(
        expect.arrayContaining([
          iso(NOW - 7 * 24 * HOUR),
          iso(NOW - HOUR),
          iso(NOW),
        ]),
      );
    });

    it('holds each window to seven days', async () => {
      await expect(
        service().compare(REALM, AGENT, {
          baselineFrom: iso(NOW - 30 * 24 * HOUR),
          baselineTo: iso(NOW - HOUR),
          groupBy: ['process'],
        }),
      ).rejects.toThrow(/baseline spans at most 7 days/);
    });
  });

  describe('get', () => {
    it('reads one record of the realm, and nothing of another', async () => {
      await expect(service().get(REALM, AGENT, 42)).rejects.toThrow(
        NotFoundException,
      );
      const [{ text, values }] = selects();
      expect(text).toContain('"flow_records"."id" in ($');
      expect(text).toContain('"flow_records"."realm_id" = $');
      expect(values).toEqual(expect.arrayContaining([42, REALM]));
    });
  });

  describe('coverage', () => {
    it('says which of the realm’s active nodes observe, are silent, or are off', async () => {
      // id, name, role, flows, exports, last record, records in the hour.
      answer = [
        [NODE, 'gateway-1', 'member', true, true, iso(NOW - 60_000), 12],
        ['n2', 'gateway-2', 'member', true, true, iso(NOW - 5 * HOUR), 0],
        ['n3', 'lab-1', 'member', false, true, null, 0],
      ];
      const coverage = await service().coverage(REALM, AGENT);

      expect(coverage.summary).toEqual({
        nodes: 3,
        observing: 1,
        silent: 1,
        off: 1,
      });
      expect(coverage.nodes.map((n) => [n.name, n.state])).toEqual([
        ['gateway-1', 'observing'],
        ['gateway-2', 'silent'],
        ['lab-1', 'off'],
      ]);
      const [{ text }] = selects();
      expect(text).toContain('"nodes"."realm_id" = $');
      expect(text).toContain('"nodes"."status" = $');
    });
  });

  describe('limits', () => {
    it('holds every query to 10 s, read only, and says so when one runs past it', async () => {
      await service().search(REALM, AGENT, {});
      expect(statements[0].text).toMatch(/^begin .*read only/);
      expect(statements[1].text).toBe('SET LOCAL statement_timeout = 10000');
      expect(statements[2].text).toMatch(/^select/);
      expect(statements.at(-1)!.text).toBe('commit');

      refuse = Object.assign(
        new Error('canceling statement due to statement timeout'),
        {
          code: '57014',
        },
      );
      await expect(
        service().summarize(REALM, AGENT, { groupBy: ['process'] }),
      ).rejects.toThrow(/10 s.*narrow/);
    });

    it('takes 60 queries a minute from one account, and says when the next may come', async () => {
      const queries = service();
      for (let i = 0; i < 60; i += 1) {
        await queries.search(REALM, AGENT, {});
      }
      const refused = queries.search(REALM, AGENT, {});
      await expect(refused).rejects.toThrow(HttpException);
      await expect(refused).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
      });
      await expect(refused).rejects.toThrow(/60 queries a minute/);

      // Another account's minute is its own.
      await expect(queries.search(REALM, PERSON, {})).resolves.toBeDefined();

      // A minute on, the first is forgotten.
      jest.advanceTimersByTime(60_001);
      await expect(queries.search(REALM, AGENT, {})).resolves.toBeDefined();
    });
  });
});
