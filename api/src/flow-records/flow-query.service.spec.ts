import {
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import {
  FIELDS,
  GROUPS,
  PROBE_GROUPS,
  REFUSAL_GROUPS,
  type Group,
} from './flow-query.dto';
import { PROBES, REFUSALS } from './flow-kinds';
import type { PrometheusClient } from '../observability/prometheus.client';
import {
  FlowQueryService,
  QueriesInFlightExceeded,
  QueryRate,
  QueryRateExceeded,
} from './flow-query.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const NODE = '6f1c2a5e-0000-4000-8000-000000000001';
const AGENT: GuardianPrincipal = {
  subject: 'service-account-guardian-sa-ai-agent',
  roles: [],
  kind: 'service',
  serviceAccountId: '9c1b2a5e-0000-4000-8000-0000000000aa',
};
const PERSON: GuardianPrincipal = { subject: 'alice', roles: [] };
/** A person whose role is user alone: they read their own nodes' records. */
const USER: GuardianPrincipal = {
  subject: 'carol-sub',
  username: 'carol',
  roles: [GuardianRole.User],
};
/** What holds a read to the nodes `owner` owns: a subquery, named in full. */
const OWNED =
  /"node_id" in \(select "nodes"\."id" from "nodes" where "nodes"\."owner_subject" = \$\d+\)/;
const OTHER_AGENT: GuardianPrincipal = {
  ...AGENT,
  subject: 'service-account-guardian-sa-bob',
  serviceAccountId: '9c1b2a5e-0000-4000-8000-0000000000bb',
};
const cursor = (parts: unknown[]) =>
  Buffer.from(JSON.stringify(parts)).toString('base64url');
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
  /** Holds each query of the store until released: queries in flight. */
  let held: (() => void)[] | null;

  const client = {
    query: jest.fn(
      (config: { text: string; rowMode?: string }, values: unknown[] = []) => {
        statements.push({ text: config.text, values });
        if (config.text.startsWith('select') && refuse) {
          return Promise.reject(refuse);
        }
        if (
          held &&
          config.text.startsWith('select') &&
          /"(flow|probe|refusal)_records"\."realm_id" = \$/.test(config.text)
        ) {
          return new Promise((resolve) =>
            held!.push(() => resolve({ rows: [], rowCount: 0 })),
          );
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
  /** What the metrics store answers each instant query; null: none configured. */
  let metrics:
    { labels: Record<string, string>; value: number }[] | Error | null;
  const prometheus = {
    configured: () => metrics !== null,
    instant: jest.fn((query: string) => {
      void query;
      return metrics instanceof Error
        ? Promise.reject(metrics)
        : Promise.resolve(metrics ?? []);
    }),
  };
  const service = () =>
    new FlowQueryService(
      drizzle({ client, schema } as never) as unknown as Database,
      rate,
      prometheus as unknown as PrometheusClient,
    );
  const selects = () => statements.filter((s) => s.text.startsWith('select'));

  beforeEach(() => {
    statements = [];
    answer = [];
    refuse = null;
    held = null;
    metrics = null;
    prometheus.instant.mockClear();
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
        outcome: ['refused', 'unanswered'],
        ruleId: ['allow-https'],
        grantId: ['jit-42'],
        jitElevated: true,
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
        '"flow_records"."outcome" in ($',
        '"flow_records"."rule_id" in ($',
        '"flow_records"."grant_id" in ($',
        '"flow_records"."jit_elevated" = $',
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
          'refused',
          'unanswered',
          'allow-https',
          'jit-42',
          true,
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
        expect.arrayContaining([
          'server',
          'process',
          'userName',
          'group',
          'details',
        ]),
      );

      // Read three minutes on, with no window named: the first page's hour,
      // not a new one, or the records between would never be answered.
      jest.advanceTimersByTime(3 * 60_000);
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
      expect(values).toEqual(
        expect.arrayContaining([
          iso(NOW - HOUR),
          iso(NOW),
          iso(NOW - 60_000),
          7,
        ]),
      );
      expect(values).not.toContain(iso(NOW + 3 * 60_000));
    });

    it('carries on by bytes, smallest first, from where the page stopped', async () => {
      // id, endTime, the field asked for, then the bytes it is sorted by.
      answer = [
        [7, iso(NOW - 60_000), 100, 300],
        [6, iso(NOW - 120_000), 200, 400],
      ];
      const page = await service().search(REALM, AGENT, {
        fields: ['bytesToServer'],
        sort: 'bytes',
        order: 'asc',
        limit: 1,
      });
      expect(page.records).toEqual([
        { id: '7', endTime: iso(NOW - 60_000), bytesToServer: 100 },
      ]);
      expect(selects()[0].text).toContain(
        'order by ("flow_records"."bytes_to_server" + "flow_records"."bytes_to_client") asc, "flow_records"."id" asc',
      );

      statements = [];
      await service().search(REALM, AGENT, {
        sort: 'bytes',
        order: 'asc',
        cursor: page.next!,
      });
      const [{ text, values }] = selects();
      expect(text).toContain(
        '(("flow_records"."bytes_to_server" + "flow_records"."bytes_to_client"), "flow_records"."id") > ($',
      );
      expect(values).toEqual(expect.arrayContaining(['300', 7]));
    });

    it('preserves exact 64-bit bigint byte totals past MAX_SAFE_INTEGER in sort: bytes cursors and rejects overflow past PG bigint', async () => {
      const big = '9007199254740993'; // Number.MAX_SAFE_INTEGER + 2 (rounds under Number())
      answer = [
        [7, iso(NOW - 60_000), big],
        [6, iso(NOW - 120_000), '100'],
      ];
      const page = await service().search(REALM, AGENT, {
        fields: [],
        sort: 'bytes',
        order: 'desc',
        limit: 1,
      });
      expect(selects()[0].text).toContain('::text');
      expect(page.next).not.toBeNull();

      statements = [];
      await service().search(REALM, AGENT, {
        sort: 'bytes',
        order: 'desc',
        cursor: page.next!,
      });
      expect(selects()[0].values).toEqual(expect.arrayContaining([big, 7]));

      // Overflow past signed 64-bit PG bigint (2^63) must still be refused with 400.
      const from = iso(NOW - HOUR);
      const to = iso(NOW);
      await expect(
        service().search(REALM, AGENT, {
          sort: 'bytes',
          order: 'desc',
          cursor: cursor(['bytes', 'desc', from, to, '9223372036854775808', 7]),
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a cursor Postgres could not read, or one for another window or order, before querying', async () => {
      const from = iso(NOW - HOUR);
      const to = iso(NOW);
      for (const [sort, forged] of [
        // A time V8 reads and Postgres does not.
        ['end', cursor(['end', 'desc', from, to, '1', 5])],
        ['end', cursor(['end', 'desc', from, to, '2026-12-13 junk', 5])],
        // Bytes past what a sum can be.
        [
          'bytes',
          cursor(['bytes', 'desc', from, to, '9999999999999999999', 5]),
        ],
        // An id that is no record's.
        ['end', cursor(['end', 'desc', from, to, iso(NOW - 60_000), 1e20])],
        // A window past seven days, or one that ends before it starts.
        [
          'end',
          cursor([
            'end',
            'desc',
            iso(NOW - 30 * 24 * HOUR),
            to,
            iso(NOW - 60_000),
            5,
          ]),
        ],
        ['end', cursor(['end', 'desc', to, from, iso(NOW - 60_000), 5])],
        // A window that is not one.
        ['end', cursor(['end', 'desc', 'yesterday', to, iso(NOW - 60_000), 5])],
      ] as const) {
        await expect(
          service().search(REALM, AGENT, { cursor: forged, sort }),
        ).rejects.toThrow(BadRequestException);
      }
      const good = cursor(['end', 'desc', from, to, iso(NOW - 60_000), 5]);
      // Another order than it was written for.
      await expect(
        service().search(REALM, AGENT, { cursor: good, order: 'asc' }),
      ).rejects.toThrow(/cursor/);
      // Another window than it was written for.
      await expect(
        service().search(REALM, AGENT, {
          cursor: good,
          from: iso(NOW - 2 * HOUR),
          to,
        }),
      ).rejects.toThrow(/cursor/);
      expect(selects()).toHaveLength(0);
      // The same window, written another way, is the same window.
      await service().search(REALM, AGENT, {
        cursor: good,
        from: from.replace('.000Z', 'Z'),
        to,
      });
      expect(selects()).toHaveLength(1);
      // Explicit null on @IsOptional() from/to is treated as absent, matching span().
      await service().search(REALM, AGENT, {
        cursor: good,
        from: null,
        to: null,
      } as never);
      expect(selects()).toHaveLength(2);
      // Mixed null + mismatched non-null window is still rejected.
      await expect(
        service().search(REALM, AGENT, {
          cursor: good,
          from: null,
          to: iso(NOW - 2 * HOUR),
        } as never),
      ).rejects.toThrow(/cursor/);
    });

    it('refuses a time it cannot read, and says how far past seven days a window goes', async () => {
      await expect(
        service().search(REALM, AGENT, { from: '2026-W50' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service().search(REALM, AGENT, {
          from: iso(NOW - 7 * 24 * HOUR - 1_000),
          to: iso(NOW),
        }),
      ).rejects.toThrow(/at most 7 days; this one spans 7 days 1 s/);
      expect(selects()).toHaveLength(0);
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

  describe('kinds', () => {
    it('searches the realm’s probe summaries in the window, every probe filter as SQL', async () => {
      const page = await service().search(REALM, AGENT, {
        kind: 'probes',
        from: iso(NOW - 2 * HOUR),
        to: iso(NOW),
        nodes: [NODE],
        source: 'interfaces',
        process: ['nmap'],
        unit: ['session-3.scope'],
        user: ['mallory'],
        transport: ['tcp'],
        peer: ['anchorpeer1'],
        endReason: ['idle'],
        direction: 'inbound',
        prober: '198.51.100.0/24',
        overflow: false,
      });

      const [{ text, values }] = selects();
      for (const part of [
        'from "probe_records"',
        '"probe_records"."realm_id" = $',
        '"probe_records"."end_time" >= $',
        '"probe_records"."end_time" < $',
        '"probe_records"."node_id" in ($',
        '"probe_records"."source" = $',
        '"probe_records"."process" in ($',
        '"probe_records"."unit" in ($',
        '"probe_records"."user_name" in ($',
        '"probe_records"."transport" in ($',
        '"probe_records"."peer" in ($',
        '"probe_records"."end_reason" in ($',
        '"probe_records"."direction" = $',
        '"probe_records"."prober" <<= $',
        '"probe_records"."overflow" = $',
        'order by "probe_records"."end_time" desc, "probe_records"."id" desc',
      ]) {
        expect(text).toContain(part);
      }
      expect(text).not.toContain('"flow_records"');
      expect(values).toEqual(
        expect.arrayContaining([REALM, NODE, 'nmap', '198.51.100.0/24', 101]),
      );
      expect(page.kind).toBe('probes');
      expect([...page.untrusted].sort()).toEqual([
        'process',
        'unit',
        'userName',
      ]);
    });

    it('searches the realm’s refusals, every refusal filter as SQL, and answers the fields asked for', async () => {
      answer = [
        [
          11,
          '2026-12-13 11:59:00+00',
          'knock',
          40,
          'GET /v2/keys/admin HTTP/1.1',
          'GET /v2/keys/admin HTTP/1.1 Host: decoy',
        ],
      ];
      const page = await service().search(REALM, AGENT, {
        kind: 'refusals',
        stage: ['knock'],
        reason: ['signature'],
        sourceAddress: '203.0.113.0/24',
        peer: ['zvukrxk67n'],
        destination: ['[fd00:77::20]:22'],
        overflow: false,
        fields: ['stage', 'count', 'probeDetail', 'payloadSample'],
      });

      const [{ text }] = selects();
      for (const part of [
        'select "id", "end_time", "stage", "count", "probe_detail", "payload_sample" from "refusal_records"',
        '"refusal_records"."realm_id" = $',
        '"refusal_records"."stage" in ($',
        '"refusal_records"."reason" in ($',
        '"refusal_records"."source_address" <<= $',
        '"refusal_records"."peer" in ($',
        '"refusal_records"."destination" in ($',
        '"refusal_records"."overflow" = $',
      ]) {
        expect(text).toContain(part);
      }
      expect(page).toEqual({
        kind: 'refusals',
        records: [
          {
            // Never a bare number: no flow record's id, so neither
            // get_flow_record nor a finding's records can take it for one.
            id: 'refusal:11',
            endTime: '2026-12-13T11:59:00.000Z',
            stage: 'knock',
            count: 40,
            probeDetail: 'GET /v2/keys/admin HTTP/1.1',
            payloadSample: 'GET /v2/keys/admin HTTP/1.1 Host: decoy',
          },
        ],
        next: null,
        untrusted: ['destination', 'probeDetail', 'payloadSample'],
      });
    });

    it('carries a search of probes on where its page stopped, and takes no other kind’s cursor', async () => {
      answer = [
        [5, '2026-12-13 11:59:00+00'],
        [4, '2026-12-13 11:58:00+00'],
      ];
      const first = await service().search(REALM, AGENT, {
        kind: 'probes',
        fields: ['id'],
        limit: 1,
      });
      expect(first.records).toEqual([
        { id: 'probe:5', endTime: '2026-12-13T11:59:00.000Z' },
      ]);
      expect(first.next).toBeTruthy();

      statements = [];
      await service().search(REALM, AGENT, {
        kind: 'probes',
        fields: ['id'],
        limit: 1,
        cursor: first.next!,
      });
      expect(selects()[0].text).toContain(
        '("probe_records"."end_time", "probe_records"."id") < ($',
      );

      await expect(
        service().search(REALM, AGENT, { cursor: first.next! }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service().search(REALM, AGENT, {
          kind: 'refusals',
          cursor: first.next!,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('summarizes probe summaries by prober and direction, largest first by probes', async () => {
      answer = [
        [
          '198.51.100.7',
          'inbound',
          3,
          3_000,
          2_990,
          10,
          1,
          1_000,
          iso(NOW - HOUR),
          iso(NOW),
        ],
      ];
      const summary = await service().summarize(REALM, AGENT, {
        kind: 'probes',
        groupBy: ['prober', 'direction'],
      });

      const [{ text }] = selects();
      expect(text).toContain(
        'select host("prober"), "direction", count(*), sum("probes"), sum("refused"), sum("unanswered"), max("target_addresses"), max("target_ports"), min("start_time"), max("end_time") from "probe_records"',
      );
      // Ties go by the groups' own keys, so a page reads the same each time.
      expect(text).toContain(
        'order by sum("probe_records"."probes") desc, host("probe_records"."prober") asc, "probe_records"."direction" asc limit',
      );
      expect(summary).toEqual({
        kind: 'probes',
        groups: [
          {
            key: { prober: '198.51.100.7', direction: 'inbound' },
            records: 3,
            probes: 3_000,
            refused: 2_990,
            unanswered: 10,
            targetAddresses: 1,
            targetPorts: 1_000,
            firstSeen: iso(NOW - HOUR),
            lastSeen: iso(NOW),
          },
        ],
        truncated: false,
        untrusted: ['process', 'unit', 'user'],
      });
    });

    it('summarizes refusals by stage, reason and time bucket, last seen first when asked', async () => {
      answer = [
        [
          'knock',
          'signature',
          '2026-12-13 11:55:00+00',
          2,
          80,
          iso(NOW - HOUR),
          iso(NOW),
        ],
      ];
      const summary = await service().summarize(REALM, AGENT, {
        kind: 'refusals',
        groupBy: ['stage', 'reason', 'time'],
        bucket: '5m',
        sort: 'last',
      });
      const [{ text }] = selects();
      expect(text).toContain(
        `select "stage", "reason", date_bin('5 minutes'::interval, "end_time", timestamptz '2000-01-01'), count(*), sum("count")`,
      );
      expect(text).toContain(
        'order by max("refusal_records"."end_time") desc, "refusal_records"."stage" asc, "refusal_records"."reason" asc, date_bin(',
      );
      expect(summary).toEqual({
        kind: 'refusals',
        groups: [
          {
            key: {
              stage: 'knock',
              reason: 'signature',
              time: '2026-12-13T11:55:00.000Z',
            },
            records: 2,
            refusals: 80,
            firstSeen: iso(NOW - HOUR),
            lastSeen: iso(NOW),
          },
        ],
        truncated: false,
        untrusted: ['destination'],
      });
    });

    it.each([
      [{ stage: ['knock'] }, 'search', 'flows', /takes no `stage` filter/],
      [
        { kind: 'probes', serverName: 'example.com', outcome: ['refused'] },
        'search',
        'probes',
        /takes no `serverName`, `outcome` filter/,
      ],
      [
        { kind: 'probes', fields: ['serverName'] },
        'search',
        'probes',
        /has no `serverName` field/,
      ],
      [
        { kind: 'refusals', sort: 'bytes' },
        'search',
        'refusals',
        /sorts by no bytes/,
      ],
      [
        { kind: 'refusals', groupBy: ['process'] },
        'summary',
        'refusals',
        /groups by no `process`/,
      ],
      [{ groupBy: ['stage'] }, 'summary', 'flows', /groups by no `stage`/],
      [
        { groupBy: ['node'], sort: 'probes' },
        'summary',
        'flows',
        /sorts by no probes/,
      ],
      [
        { kind: 'probes', groupBy: ['node'], sort: 'bytes' },
        'summary',
        'probes',
        /sorts by no bytes/,
      ],
      [
        { kind: 'probes', stage: ['knock'] },
        'search',
        'probes',
        /takes no `stage` filter/,
      ],
      [
        { kind: 'refusals', direction: 'inbound', prober: '10.0.0.0/8' },
        'search',
        'refusals',
        /takes no `direction`, `prober` filter/,
      ],
      [
        { kind: 'refusals', groupBy: ['prober'] },
        'summary',
        'refusals',
        /groups by no `prober`/,
      ],
      [
        { kind: 'refusals', groupBy: ['stage'], sort: 'probes' },
        'summary',
        'refusals',
        /sorts by no probes/,
      ],
      [
        { kind: 'probes', ruleId: ['allow-https'] },
        'search',
        'probes',
        /takes no `ruleId` filter/,
      ],
      [
        { kind: 'probes', grantId: ['jit-42'] },
        'search',
        'probes',
        /takes no `grantId` filter/,
      ],
      [
        { kind: 'probes', jitElevated: true },
        'search',
        'probes',
        /takes no `jitElevated` filter/,
      ],
      [
        { kind: 'refusals', jitElevated: true },
        'search',
        'refusals',
        /takes no `jitElevated` filter/,
      ],
    ] as const)(
      'refuses what a kind does not take, by name: %j',
      async (q, as, kind, message) => {
        const ask =
          as === 'search'
            ? service().search(REALM, AGENT, q as never)
            : service().summarize(REALM, AGENT, q as never);
        await expect(ask).rejects.toThrow(BadRequestException);
        await expect(ask).rejects.toThrow(message);
        await expect(ask).rejects.toThrow(`A ${as} of ${kind}`);
        expect(selects()).toHaveLength(0);
      },
    );
    it.each(['probes', 'refusals'] as const)(
      'reads only the realm’s %s, in the window, with its filters, a search or a summary',
      async (kind) => {
        const table = kind === 'probes' ? 'probe_records' : 'refusal_records';
        const filter =
          kind === 'probes' ? { process: ['nmap'] } : { stage: ['knock'] };
        await service().search(REALM, AGENT, {
          kind,
          nodes: [NODE],
          ...filter,
        });
        await service().summarize(REALM, AGENT, {
          kind,
          nodes: [NODE],
          ...filter,
          groupBy: ['node'],
        });
        const [search, summary] = selects();
        for (const { text, values } of [search, summary]) {
          for (const part of [
            `from "${table}"`,
            `"${table}"."realm_id" = $`,
            `"${table}"."end_time" >= $`,
            `"${table}"."end_time" < $`,
            `"${table}"."node_id" in ($`,
            kind === 'probes'
              ? `"${table}"."process" in ($`
              : `"${table}"."stage" in ($`,
          ]) {
            expect(text).toContain(part);
          }
          expect(values).toEqual(
            expect.arrayContaining([
              REALM,
              NODE,
              kind === 'probes' ? 'nmap' : 'knock',
            ]),
          );
        }
      },
    );

    it('ties each probe and refusal filter to its own column', async () => {
      const bound = (text: string, values: unknown[], column: string) => {
        const m = new RegExp(`"${column}" (?:in \\(|= |<<= )\\$(\\d+)`).exec(
          text,
        );
        return m ? values[Number(m[1]) - 1] : undefined;
      };
      await service().search(REALM, AGENT, {
        kind: 'probes',
        source: 'overlay',
        process: ['p-process'],
        unit: ['p-unit'],
        user: ['p-user'],
        transport: ['p-transport'],
        peer: ['p-peer'],
        endReason: ['p-end'],
        direction: 'outbound',
        prober: '10.9.9.0/24',
        overflow: true,
      });
      const probes = selects()[0];
      expect(
        Object.fromEntries(
          [
            'source',
            'process',
            'unit',
            'user_name',
            'transport',
            'peer',
            'end_reason',
            'direction',
            'prober',
            'overflow',
          ].map((c) => [c, bound(probes.text, probes.values, c)]),
        ),
      ).toEqual({
        source: 'overlay',
        process: 'p-process',
        unit: 'p-unit',
        user_name: 'p-user',
        transport: 'p-transport',
        peer: 'p-peer',
        end_reason: 'p-end',
        direction: 'outbound',
        prober: '10.9.9.0/24',
        overflow: true,
      });

      statements = [];
      await service().search(REALM, AGENT, {
        kind: 'refusals',
        peer: ['r-peer'],
        stage: ['r-stage'],
        reason: ['r-reason'],
        sourceAddress: '10.8.8.0/24',
        destination: ['r-destination'],
        ruleId: ['r-rule'],
        grantId: ['r-grant'],
        overflow: false,
      });
      const refusals = selects()[0];
      expect(
        Object.fromEntries(
          [
            'peer',
            'stage',
            'reason',
            'source_address',
            'destination',
            'rule_id',
            'grant_id',
            'overflow',
          ].map((c) => [c, bound(refusals.text, refusals.values, c)]),
        ),
      ).toEqual({
        peer: 'r-peer',
        stage: 'r-stage',
        reason: 'r-reason',
        source_address: '10.8.8.0/24',
        destination: 'r-destination',
        rule_id: 'r-rule',
        grant_id: 'r-grant',
        overflow: false,
      });
    });

    it('sorts a kind’s summary by its size unless asked: first seen oldest first, records or its size largest first', async () => {
      await service().summarize(REALM, AGENT, {
        kind: 'refusals',
        groupBy: ['stage'],
      });
      await service().summarize(REALM, AGENT, {
        kind: 'probes',
        groupBy: ['node'],
        sort: 'first',
      });
      await service().summarize(REALM, AGENT, {
        kind: 'probes',
        groupBy: ['node'],
        sort: 'records',
      });
      const [byRefusals, byFirst, byRecords] = selects().map((s) => s.text);
      expect(byRefusals).toContain(
        'order by sum("refusal_records"."count") desc',
      );
      expect(byFirst).toContain(
        'order by min("probe_records"."start_time") asc',
      );
      expect(byRecords).toContain('order by count(*) desc');
    });

    it('says when a kind’s summary was cut at its limit, and keeps a group’s missing ports null', async () => {
      answer = [
        [
          '198.51.100.7',
          3,
          3_000,
          2_990,
          10,
          1,
          900,
          iso(NOW - HOUR),
          iso(NOW),
        ],
        // An ICMP prober reaches no ports.
        ['198.51.100.8', 1, 50, 50, 0, 50, null, iso(NOW - HOUR), iso(NOW)],
      ];
      const summary = await service().summarize(REALM, AGENT, {
        kind: 'probes',
        groupBy: ['prober'],
        limit: 1,
      });
      expect(selects()[0].text).toMatch(/limit \$\d+$/);
      expect(selects()[0].values.at(-1)).toBe(2);
      expect(summary.truncated).toBe(true);
      expect(summary.groups).toHaveLength(1);

      statements = [];
      answer = [
        ['198.51.100.8', 1, 50, 50, 0, 50, null, iso(NOW - HOUR), iso(NOW)],
      ];
      const icmp = await service().summarize(REALM, AGENT, {
        kind: 'probes',
        groupBy: ['prober'],
      });
      expect(icmp.groups[0]).toMatchObject({ targetPorts: null, probes: 50 });
    });

    it('carries a search of refusals on, oldest first, from its last row and in its first page’s window', async () => {
      answer = [
        [21, '2026-12-13 11:00:00+00'],
        [22, '2026-12-13 11:01:00+00'],
        [23, '2026-12-13 11:02:00+00'],
      ];
      const first = await service().search(REALM, AGENT, {
        kind: 'refusals',
        fields: ['id'],
        order: 'asc',
        limit: 2,
      });
      const [tag, order, from, to, end, id] = JSON.parse(
        Buffer.from(first.next!, 'base64url').toString('utf8'),
      ) as unknown[];
      expect([tag, order, end, id]).toEqual([
        'refusals:end',
        'asc',
        '2026-12-13T11:01:00.000Z',
        22,
      ]);

      // Three minutes on, the first page's window, not a new one.
      jest.advanceTimersByTime(3 * 60_000);
      statements = [];
      await service().search(REALM, AGENT, {
        kind: 'refusals',
        fields: ['id'],
        order: 'asc',
        limit: 2,
        cursor: first.next!,
      });
      const [{ text, values }] = selects();
      expect(text).toContain(
        '("refusal_records"."end_time", "refusal_records"."id") > ($',
      );
      expect(values).toEqual(
        expect.arrayContaining([
          '2026-12-13T11:01:00.000Z',
          22,
          new Date(from as string).toISOString(),
          new Date(to as string).toISOString(),
        ]),
      );
      expect(values).not.toContain(iso(NOW + 3 * 60_000));
      // A flow search's cursor is no refusal search's.
      answer = [
        [5, '2026-12-13 11:59:00+00', 10],
        [4, '2026-12-13 11:58:00+00', 10],
      ];
      const flows = await service().search(REALM, AGENT, {
        fields: ['id'],
        limit: 1,
      });
      await expect(
        service().search(REALM, AGENT, {
          kind: 'refusals',
          cursor: flows.next!,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('holds a kind’s window to seven days', async () => {
      await expect(
        service().search(REALM, AGENT, {
          kind: 'probes',
          from: iso(NOW - 8 * 24 * HOUR),
          to: iso(NOW),
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service().summarize(REALM, AGENT, {
          kind: 'refusals',
          groupBy: ['stage'],
          from: iso(NOW - 8 * 24 * HOUR),
          to: iso(NOW),
        }),
      ).rejects.toThrow(BadRequestException);
      expect(selects()).toHaveLength(0);
    });
  });

  describe('summarize', () => {
    it.each<[Group, string]>([
      ['node', '"node_id"'],
      ['process', '"process"'],
      ['unit', '"unit"'],
      ['user', '"user_name"'],
      ['clientAddress', 'host("client_address")'],
      ['serverAddress', 'host("server_ip")'],
      ['serverName', '"server"'],
      ['port', '"server_port"'],
      ['protocol', '"protocol"'],
      ['application', '"app_protocol"'],
      ['peer', '"peer"'],
      ['outcome', '"outcome"'],
      [
        'time',
        "date_bin('1 hour'::interval, \"end_time\", timestamptz '2000-01-01')",
      ],
    ])('groups by %s as %s', async (group, expression) => {
      await service().summarize(REALM, AGENT, { groupBy: [group] });
      expect(selects()[0].text.startsWith(`select ${expression}, count`)).toBe(
        true,
      );
    });

    it('names every grouping in a case above', () => {
      expect(GROUPS).toHaveLength(13);
    });

    const BIN =
      "date_bin('1 hour'::interval, \"end_time\", timestamptz '2000-01-01')";
    const PROBE_KEYS: Record<(typeof PROBE_GROUPS)[number], string> = {
      node: '"node_id"',
      direction: '"direction"',
      prober: 'host("prober")',
      process: '"process"',
      unit: '"unit"',
      user: '"user_name"',
      transport: '"transport"',
      peer: '"peer"',
      time: BIN,
    };
    const REFUSAL_KEYS: Record<(typeof REFUSAL_GROUPS)[number], string> = {
      node: '"node_id"',
      stage: '"stage"',
      reason: '"reason"',
      sourceAddress: 'host("source_address")',
      peer: '"peer"',
      destination: '"destination"',
      time: BIN,
    };
    it.each([
      ...Object.entries(PROBE_KEYS).map(([g, e]) => ['probes', g, e] as const),
      ...Object.entries(REFUSAL_KEYS).map(
        ([g, e]) => ['refusals', g, e] as const,
      ),
    ])('groups %s by %s as %s', async (kind, group, expression) => {
      await service().summarize(REALM, AGENT, { kind, groupBy: [group] });
      expect(selects()[0].text.startsWith(`select ${expression}, count`)).toBe(
        true,
      );
    });

    it('knows no grouping of a kind but its own, and says so rather than bucketing by time', () => {
      expect(() => PROBES.group('stage')).toThrow(
        'A summary of probes groups by no `stage`',
      );
      expect(() => REFUSALS.group('process')).toThrow(
        'A summary of refusals groups by no `process`',
      );
    });

    it('sorts by first seen oldest first, and by anything else largest first', async () => {
      await service().summarize(REALM, AGENT, {
        groupBy: ['process'],
        sort: 'first',
      });
      expect(selects()[0].text).toContain(
        'order by min("flow_records"."start_time") asc, "flow_records"."process" asc limit',
      );
      statements = [];
      await service().summarize(REALM, AGENT, {
        groupBy: ['process'],
        sort: 'flows',
      });
      expect(selects()[0].text).toContain(
        'order by count(DISTINCT ("flow_records"."node_id", "flow_records"."flow_id")) desc',
      );
    });

    it('answers a time bucket as ISO 8601, as every other time, and names the group keys a host or a remote party chose', async () => {
      // As drizzle's node-postgres session hands a timestamptz: Postgres's text.
      answer = [
        ['2026-12-13 10:00:00+00', 1, 1, 1, 2, 1, iso(NOW - HOUR), iso(NOW)],
      ];
      const summary = await service().summarize(REALM, AGENT, {
        groupBy: ['time'],
      });
      expect(summary.groups[0].key).toEqual({
        time: '2026-12-13T10:00:00.000Z',
      });
      expect([...summary.untrusted].sort()).toEqual([
        'process',
        'serverName',
        'unit',
        'user',
      ]);
    });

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
        kind: 'flows',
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
      // The baseline's keys once each, then each window record's key looked
      // up among them by equality, which Postgres hashes: no record-by-record
      // scan of the baseline. A missing key ('' stands for it, which no
      // stored value is) matches a missing key.
      expect(text).toContain(
        'not exists (select 1 from (select distinct coalesce(("baseline"."process")::text, \'\') as "k0", coalesce(("baseline"."server")::text, \'\') as "k1" from "flow_records" "baseline"',
      );
      expect(text).toContain(
        '"seen"."k0" = coalesce(("flow_records"."process")::text, \'\')',
      );
      expect(text).toContain(
        '"seen"."k1" = coalesce(("flow_records"."server")::text, \'\')',
      );
      expect(text).not.toContain('IS NOT DISTINCT FROM');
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

    it('refuses a baseline that does not end by the window’s start', async () => {
      await expect(
        service().compare(REALM, AGENT, {
          baselineFrom: iso(NOW - 2 * HOUR),
          baselineTo: iso(NOW - HOUR / 2),
          from: iso(NOW - HOUR),
          to: iso(NOW),
          groupBy: ['process'],
        }),
      ).rejects.toThrow(/baseline must end by the window’s start/);
      expect(selects()).toHaveLength(0);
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

  describe('a user', () => {
    it('reads only the records of the nodes they own, whatever they ask', async () => {
      await service().search(REALM, USER, { nodes: [NODE] });
      await service().summarize(REALM, USER, { groupBy: ['process'] });
      await service().search(REALM, USER, { kind: 'probes' });
      await service().compare(REALM, USER, {
        groupBy: ['process'],
        baselineFrom: iso(NOW - 3 * HOUR),
        baselineTo: iso(NOW - HOUR),
        from: iso(NOW - HOUR),
        to: iso(NOW),
      });
      await expect(service().get(REALM, USER, 42)).rejects.toThrow(
        NotFoundException,
      );
      await service().coverage(REALM, USER);
      const all = selects();
      expect(all.length).toBeGreaterThanOrEqual(6);
      for (const { text, values } of all) {
        expect(text).toMatch(/"owner_subject" = \$\d+/);
        expect(values).toContain('carol-sub');
      }
      expect(all[0].text).toMatch(OWNED);
    });

    it('holds no one else to their nodes', async () => {
      await service().search(REALM, AGENT, {});
      await service().coverage(REALM, PERSON);
      for (const { text } of selects())
        expect(text).not.toMatch(/owner_subject/);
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

    it('returns nodeName null via LEFT JOIN when the record belongs to a deleted node', async () => {
      const deletedNodeId = '6f1c2a5e-0000-4000-8000-00000000dead';
      const byField: Record<string, unknown> = {
        id: 42,
        nodeId: deletedNodeId,
        flowId: 7n,
        endReason: 'idle',
        startTime: new Date(NOW - 60_000),
        endTime: new Date(NOW - 30_000),
        source: 'interfaces',
        role: 'client',
        interfaceIndex: 1,
        networkType: 'ipv4',
        transport: 'tcp',
        ipProtocol: 6,
        clientAddress: '10.0.0.1',
        clientPort: 50000,
        server: 'example.com',
        serverIp: '198.51.100.1',
        serverPort: 443,
        serverName: 'example.com',
        protocol: 'tls',
        appProtocol: 'http/2',
        payload: null,
        joined: false,
        incomplete: false,
        keyExchange: 'pqc',
        group: 'X25519MLKEM768',
        standing: 'safe',
        lagging: null,
        clientOfferedPq: true,
        authentication: null,
        tlsVersion: 'TLS 1.3',
        cipher: 'TLS_AES_256_GCM_SHA384',
        process: 'curl',
        pid: 123,
        userId: '1000',
        userName: 'alice',
        unit: null,
        peer: null,
        relays: null,
        clientIpv4: null,
        serverIpv4: null,
        espClientSpi: null,
        espServerSpi: null,
        outcome: 'answered',
        icmpError: null,
        tcpFlagsToServer: ['SYN', 'ACK'],
        tcpFlagsToClient: ['SYN', 'ACK'],
        bytesToServer: 100,
        bytesToClient: 200,
        packetsToServer: 2,
        packetsToClient: 2,
        ruleId: null,
        grantId: null,
        jitElevated: false,
        details: {},
      };
      // `recordsById` selects FIELDS in order followed by `nodes.name`.
      answer = [[...FIELDS.map((f) => byField[f] ?? null), null]];

      const record = await service().get(REALM, AGENT, 42);
      expect(record.id).toBe('42');
      expect(record.nodeId).toBe(deletedNodeId);
      expect(record.nodeName).toBeNull();
      const [{ text }] = selects();
      expect(text).toContain('left join "nodes"');
    });

    it('searches and summarizes deleted-node records without joining nodes', async () => {
      const deletedNodeId = '6f1c2a5e-0000-4000-8000-00000000dead';
      answer = [[42, iso(NOW - 30_000), deletedNodeId]];
      const page = await service().search(REALM, AGENT, {
        fields: ['nodeId'],
      });
      expect(page.records).toEqual([
        { id: '42', endTime: iso(NOW - 30_000), nodeId: deletedNodeId },
      ]);
      expect(selects()[0].text).not.toContain('join "nodes"');

      statements = [];
      answer = [
        [
          deletedNodeId,
          1,
          1,
          100,
          200,
          1,
          iso(NOW - 60_000),
          iso(NOW - 30_000),
        ],
      ];
      const summary = await service().summarize(REALM, AGENT, {
        groupBy: ['node'],
      });
      expect(summary.groups).toHaveLength(1);
      expect(selects()[0].text).not.toContain('join "nodes"');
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
    });

    it('marks a node sending records in the last hour as observing even when commissioned with flows off', async () => {
      answer = [
        ['n4', 'lab-on-later', 'member', false, true, iso(NOW - 30_000), 5],
      ];
      const coverage = await service().coverage(REALM, AGENT);
      expect(coverage.summary).toEqual({
        nodes: 1,
        observing: 1,
        silent: 0,
        off: 0,
      });
      expect(coverage.nodes[0].state).toBe('observing');
      return;
    });

    it('checks SQL scoping and Prometheus absence in coverage', async () => {
      answer = [
        [NODE, 'gateway-1', 'member', true, true, iso(NOW - 60_000), 12],
        ['n2', 'gateway-2', 'member', true, true, iso(NOW - 5 * HOUR), 0],
        ['n3', 'lab-1', 'member', false, true, null, 0],
      ];
      const coverage = await service().coverage(REALM, AGENT);
      const [{ text }] = selects();
      expect(text).toContain('"nodes"."realm_id" = $');
      expect(text).toContain('"nodes"."status" = $');
      // Each count is the node's: its subqueries (the last record, the hour's
      // count, whether the newest has an outcome) name the outer row's id in
      // full, since a bare "id" there is the flow record's own (a bigint).
      expect(
        text.match(/"flow_records"\."node_id" = "nodes"\."id"/g),
      ).toHaveLength(3);
      expect(text).not.toMatch(/"node_id" = "id"/);
      // No metrics store: what the capture lost is not known.
      expect(coverage.nodes.map((n) => n.captureLostLastHour)).toEqual([
        null,
        null,
        null,
      ]);
      expect(coverage.prometheus).toBe('none');
      expect(prometheus.instant).not.toHaveBeenCalled();
    });

    it('says which nodes send outcomes, probe summaries and refusals, and when each last came', async () => {
      // … then whether the newest record has an outcome, the last probe summary, the last refusal.
      answer = [
        [
          NODE,
          'gateway-1',
          'member',
          true,
          true,
          iso(NOW - 60_000),
          12,
          true,
          iso(NOW - 2 * 60_000),
          iso(NOW - 3 * 60_000),
        ],
        [
          'n2',
          'gateway-2',
          'member',
          true,
          true,
          iso(NOW - 60_000),
          4,
          false,
          null,
          null,
        ],
        ['n3', 'lab-1', 'member', false, true, null, 0, null, null, null],
      ];
      const coverage = await service().coverage(REALM, AGENT);

      expect(
        coverage.nodes.map((n) => [
          n.name,
          n.outcomes,
          n.lastProbeAt,
          n.lastRefusalAt,
        ]),
      ).toEqual([
        ['gateway-1', true, iso(NOW - 2 * 60_000), iso(NOW - 3 * 60_000)],
        // An anchor from before outcomes: it sends neither probes nor refusals.
        ['gateway-2', false, null, null],
        // No record yet: not known.
        ['lab-1', null, null, null],
      ]);
      const [{ text }] = selects();
      // Each is the node's own, read by the stores' (node, end) index.
      expect(text).toMatch(
        /"flow_records"\."outcome" IS NOT NULL FROM "flow_records" WHERE "flow_records"\."node_id" = "nodes"\."id" ORDER BY "flow_records"\."end_time" DESC LIMIT 1/,
      );
      expect(text).toMatch(
        /max\("probe_records"\."end_time"\) FROM "probe_records" WHERE "probe_records"\."node_id" = "nodes"\."id"/,
      );
      expect(text).toMatch(
        /max\("refusal_records"\."end_time"\) FROM "refusal_records" WHERE "refusal_records"\."node_id" = "nodes"\."id"/,
      );
    });

    it('says how many copies each node’s capture lost in the last hour, from one metrics query', async () => {
      answer = [
        [NODE, 'gateway-1', 'member', true, true, iso(NOW - 60_000), 12],
        ['n2', 'gateway-2', 'member', true, true, iso(NOW - 5 * HOUR), 0],
      ];
      metrics = [{ labels: { guardian_node: NODE }, value: 41.6 }];
      const coverage = await service().coverage(REALM, AGENT);

      expect(prometheus.instant).toHaveBeenCalledTimes(1);
      const [query] = prometheus.instant.mock.calls[0];
      expect(query).toBe(
        `sum by (guardian_node) (increase(anchor_observe_capture_dropped_total{guardian_node=~"${NODE}|n2"}[1h]))`,
      );
      // Rounded: increase() extrapolates. A node that exported none: unknown.
      expect(coverage.nodes.map((n) => n.captureLostLastHour)).toEqual([
        42,
        null,
      ]);
      expect(coverage.prometheus).toBe('ok');
    });

    it('answers coverage without the capture’s losses when the metrics store cannot', async () => {
      answer = [
        [NODE, 'gateway-1', 'member', true, true, iso(NOW - 60_000), 12],
      ];
      metrics = new ServiceUnavailableException(
        'The metrics store is unreachable',
      );
      const coverage = await service().coverage(REALM, AGENT);
      expect(coverage.nodes[0]).toMatchObject({
        state: 'observing',
        captureLostLastHour: null,
      });
      // Said, so an agent tells a store that is down from a capture that lost nothing.
      expect(coverage.prometheus).toBe('down');
    });

    it('does not hide an error that is not the metrics store’s being down', async () => {
      answer = [
        [NODE, 'gateway-1', 'member', true, true, iso(NOW - 60_000), 12],
      ];
      metrics = new TypeError('a bug');
      await expect(service().coverage(REALM, AGENT)).rejects.toThrow('a bug');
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

    it('takes 60 queries a minute from one service account across every query, and says when the next may come', async () => {
      const queries = service();
      for (let i = 0; i < 12; i += 1) {
        await queries.search(REALM, AGENT, {});
        await queries.summarize(REALM, AGENT, { groupBy: ['process'] });
        await queries.compare(REALM, AGENT, {
          baselineFrom: iso(NOW - 2 * HOUR),
          baselineTo: iso(NOW - HOUR),
          groupBy: ['process'],
        });
        await queries.coverage(REALM, AGENT);
        await expect(queries.get(REALM, AGENT, 1)).rejects.toThrow(
          NotFoundException,
        );
      }
      jest.advanceTimersByTime(20_000);
      const refused = queries.search(REALM, AGENT, {});
      await expect(refused).rejects.toThrow(HttpException);
      await expect(refused).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
        // What a client backs off by: the controller's `Retry-After`.
        retryAfter: 40,
      });
      await expect(refused).rejects.toThrow(QueryRateExceeded);
      await expect(refused).rejects.toThrow(/60 queries a minute/);

      // Another account's minute is its own.
      await expect(
        queries.search(REALM, OTHER_AGENT, {}),
      ).resolves.toBeDefined();

      // A minute on, the first is forgotten.
      jest.advanceTimersByTime(40_001);
      await expect(queries.search(REALM, AGENT, {})).resolves.toBeDefined();
    });

    it('runs at most 4 searches, summaries or comparisons of one account at once, and 10 across the API', async () => {
      held = [];
      const queries = service();
      const settle = (p: Promise<unknown>): Promise<unknown> =>
        p.then(
          () => 'done',
          (e: unknown) => e,
        );
      // Probe summaries and refusals count among them, as flows do.
      const running = [
        settle(queries.search(REALM, AGENT, {})),
        settle(queries.search(REALM, AGENT, { kind: 'probes' })),
        settle(
          queries.summarize(REALM, AGENT, {
            kind: 'refusals',
            groupBy: ['stage'],
          }),
        ),
        settle(queries.search(REALM, AGENT, { kind: 'refusals' })),
      ];
      await new Promise((resolve) => setImmediate(resolve));

      const fifth = await settle(
        queries.summarize(REALM, AGENT, { groupBy: ['process'] }),
      );
      expect(fifth).toBeInstanceOf(QueriesInFlightExceeded);
      expect(fifth).toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
        retryAfter: 1,
      });
      expect(String((fifth as Error).message)).toMatch(
        /4 flow queries at once/,
      );
      // Coverage looks each node's records up by its index, not a scan: not held to it.
      await expect(queries.coverage(REALM, AGENT)).resolves.toBeDefined();

      // Six more, of other accounts, fill the API's ten.
      const accounts = Array.from({ length: 6 }, (_, i) => ({
        ...AGENT,
        serviceAccountId: `9c1b2a5e-0000-4000-8000-00000000010${i}`,
      }));
      for (const who of accounts) {
        running.push(settle(queries.search(REALM, who, {})));
      }
      await new Promise((resolve) => setImmediate(resolve));
      const eleventh = await settle(queries.search(REALM, PERSON, {}));
      expect(eleventh).toBeInstanceOf(QueriesInFlightExceeded);
      expect(String((eleventh as Error).message)).toMatch(
        /10 flow queries at once/,
      );

      // As each finishes, its place is free again.
      for (const release of held) release();
      held = null;
      expect(await Promise.all(running)).toEqual(Array(10).fill('done'));
      await expect(queries.search(REALM, AGENT, {})).resolves.toBeDefined();
      await expect(queries.search(REALM, PERSON, {})).resolves.toBeDefined();
    });

    it('frees a place when a query fails', async () => {
      const queries = service();
      refuse = new Error('the database is gone');
      for (let i = 0; i < 5; i += 1) {
        await expect(queries.search(REALM, AGENT, {})).rejects.toBeTruthy();
      }
      refuse = null;
      await expect(queries.search(REALM, AGENT, {})).resolves.toBeDefined();
    });

    it('leaves a person to the route throttle: the console reads each realm’s coverage', async () => {
      const queries = service();
      for (let i = 0; i < 61; i += 1) {
        await queries.coverage(REALM, PERSON);
      }
      await expect(queries.search(REALM, PERSON, {})).resolves.toBeDefined();
    });
  });
});
