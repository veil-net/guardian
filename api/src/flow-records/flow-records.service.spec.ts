import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { observedFlows } from '../inventory/otlp.logs';
import { exportLogs, observedFlow } from '../testing/otlp';
import { FlowRecordsService } from './flow-records.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const A = '6f1c2a5e-0000-4000-8000-000000000001';
const REVOKED = '6f1c2a5e-0000-4000-8000-000000000009';
const P = 'anchor.observed_flow.';

/**
 * The store against Drizzle's own SQL, through a stand-in for `pg` that
 * records each statement and answers the node lookup, as the inventory's spec
 * does: what is checked is the statement Postgres would be sent.
 */
describe('FlowRecordsService', () => {
  let statements: { text: string; values: unknown[] }[];
  let active: string[];
  let refuses: (text: string, values: unknown[]) => Error | null;
  /** What each delete answers it took, in turn. */
  let deletes: number[];

  const client = {
    query: jest.fn((config: { text: string }, values: unknown[] = []) => {
      statements.push({ text: config.text, values });
      const refusal = refuses(config.text, values);
      if (refusal) return Promise.reject(refusal);
      if (config.text.startsWith('select "id", "realm_id" from "nodes"')) {
        const rows = active.filter((id) => values.includes(id));
        return Promise.resolve({ rows: rows.map((id) => [id, REALM]) });
      }
      if (config.text.startsWith('delete from "flow_records"')) {
        return Promise.resolve({ rows: [], rowCount: deletes.shift() ?? 0 });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    }),
  };
  let days = 14;

  const service = () =>
    new FlowRecordsService(
      drizzle({ client, schema } as never) as unknown as Database,
      {
        getOrThrow: (key: string) =>
          key === 'guardian.recordRetentionDays' ? days : undefined,
      } as unknown as ConfigService,
    );

  const inserts = () =>
    statements.filter((s) => s.text.startsWith('insert into "flow_records"'));

  const batch = (records: Record<string, unknown>[], node = A) =>
    observedFlows(exportLogs({ id: node }, records));

  beforeEach(() => {
    statements = [];
    active = [A];
    refuses = () => null;
    deletes = [];
    days = 14;
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('keeps each record of a batch as a row of its own, in one statement', async () => {
    const result = await service().ingest(
      batch([
        observedFlow({ [`${P}id`]: 1 }),
        observedFlow({ [`${P}id`]: 2 }),
        // The same flow and interval as the first: the inventory folds them;
        // the store keeps what came.
        observedFlow({ [`${P}id`]: 3, 'process.executable.name': 'wget' }),
      ]),
    );

    expect(result).toEqual({ stored: 3, dropped: 0 });
    expect(inserts()).toHaveLength(1);
    const [{ text, values }] = inserts();
    // A record already held is skipped: a batch sent again is stored once.
    expect(text).toContain(
      'on conflict ("node_id","flow_id","end_time") do nothing',
    );
    // Every field, the realm the node is in among them.
    for (const value of [
      REALM,
      A,
      1n,
      'closed',
      '192.0.2.10',
      50_123,
      'api.example.com',
      '203.0.113.5',
      'hybrid',
      'X25519MLKEM768',
      'curl',
      'wget',
      4242,
      '1000',
      'alice',
      1_400,
      9_800,
    ]) {
      expect(values).toContain(value);
    }
    expect(values).toContainEqual(
      JSON.stringify({
        incomplete: false,
        joined: false,
        'tls.protocol.name': 'tls',
        'tls.protocol.version': 'TLS 1.3',
        'tls.cipher': 'TLS_AES_128_GCM_SHA256',
        'tls.curve': 'X25519MLKEM768',
        'tls.client.server_name': 'api.example.com',
        'tls.resumed': false,
        'tls.supported_groups': ['X25519MLKEM768', 'x25519', 'secp256r1'],
        'tls.key_share_groups': ['X25519MLKEM768', 'x25519'],
        'tls.signature_schemes': ['ECDSAWithP256AndSHA256', 'PSSWithSHA256'],
        'tls.alpn': ['h2', 'http/1.1'],
        'tls.ech': false,
      }),
    );
  });

  it('keeps an overlay record’s path', async () => {
    await service().ingest(
      batch([
        observedFlow({
          [`${P}source`]: 'overlay',
          'anchor.peer': 'anchorpeer1',
          [`${P}relays`]: ['relayone', 'relaytwo'],
          [`${P}client.ipv4`]: '10.0.0.4',
        }),
      ]),
    );

    const [{ values }] = inserts();
    expect(values).toEqual(
      expect.arrayContaining(['overlay', 'anchorpeer1', '10.0.0.4']),
    );
    // As Postgres's array literal, which Drizzle writes a text[] as.
    expect(values).toContain('{"relayone","relaytwo"}');
  });

  it('drops what a node it does not know, or has revoked, sent', async () => {
    const result = await service().ingest({
      flows: [
        ...batch([observedFlow({ [`${P}id`]: 1 })]).flows,
        ...batch([observedFlow({ [`${P}id`]: 2 })], REVOKED).flows,
        ...batch([observedFlow({ [`${P}id`]: 3 })], 'not-a-uuid').flows,
      ],
      skipped: 1,
    });

    expect(result).toEqual({ stored: 1, dropped: 3 });
    const lookup = statements.find((s) => s.text.includes('from "nodes"'))!;
    expect(lookup.text).toContain('"status" = $');
    expect(lookup.values).toEqual(expect.arrayContaining([A, REVOKED]));
    expect(lookup.values).not.toContain('not-a-uuid');
    const [{ values }] = inserts();
    expect(values).toContain(A);
    expect(values).not.toContain(REVOKED);
  });

  it('writes nothing, and asks nothing, for a batch of no records it can keep', async () => {
    active = [];
    expect(await service().ingest(batch([observedFlow()]))).toEqual({
      stored: 0,
      dropped: 1,
    });
    expect(inserts()).toHaveLength(0);

    statements = [];
    expect(await service().ingest({ flows: [], skipped: 0 })).toEqual({
      stored: 0,
      dropped: 0,
    });
    expect(statements).toHaveLength(0);
  });

  it('fails a batch the database could not take, with none of it written', async () => {
    refuses = (text) =>
      text.startsWith('insert into "flow_records"')
        ? new Error('Connection terminated unexpectedly')
        : null;

    await expect(
      service().ingest(batch([observedFlow()])),
    ).rejects.toMatchObject({
      cause: { message: 'Connection terminated unexpectedly' },
    });
    // Not tried again row by row: nothing a row holds was refused.
    expect(inserts()).toHaveLength(1);
  });

  it('drops a row the database refuses for what it holds, and keeps the rest', async () => {
    // A value past what a column takes: refused however often it is sent.
    refuses = (text, values) =>
      text.startsWith('insert into "flow_records"') && values.includes('bad')
        ? Object.assign(new Error('value too long'), { code: '22001' })
        : null;

    const result = await service().ingest(
      batch([
        observedFlow({ [`${P}id`]: 1 }),
        observedFlow({ [`${P}id`]: 2, 'user.name': 'bad' }),
      ]),
    );

    expect(result).toEqual({ stored: 1, dropped: 1 });
    // The batch, then each row under a savepoint in one transaction.
    expect(statements.map((s) => s.text.split(' ')[0])).toEqual([
      'select',
      'insert',
      'begin',
      'savepoint',
      'insert',
      'release',
      'savepoint',
      'insert',
      'rollback',
      'commit',
    ]);
  });

  it('writes a batch larger than one statement takes in one transaction', async () => {
    const many = Array.from({ length: 1_500 }, (_, i) =>
      observedFlow({ [`${P}id`]: i + 1 }),
    );
    const result = await service().ingest(batch(many));

    expect(result).toEqual({ stored: 1_500, dropped: 0 });
    expect(inserts()).toHaveLength(2);
    const verbs = statements.map((s) => s.text.split(' ')[0]);
    expect(verbs[1]).toBe('begin');
    expect(verbs.at(-1)).toBe('commit');
  });

  describe('retention', () => {
    const DAY = 86_400_000;

    it('drops a record already past the retention as it comes', async () => {
      days = 7;
      const now = Date.now();
      const result = await service().ingest(
        batch([
          observedFlow({ [`${P}id`]: 1 }, { end: now - 6 * DAY }),
          observedFlow({ [`${P}id`]: 2 }, { end: now - 8 * DAY }),
        ]),
      );

      expect(result).toEqual({ stored: 1, dropped: 1 });
      expect(inserts()[0].values).toContain(1n);
      expect(inserts()[0].values).not.toContain(2n);
    });

    it('deletes what ended before the retention, a slice at a time, and keeps the rest', async () => {
      jest.useFakeTimers({
        now: Date.UTC(2026, 11, 13, 12),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      days = 14;
      deletes = [5_000, 5_000, 12];

      expect(await service().prune()).toBe(10_012);

      const sent = statements.filter((s) =>
        s.text.startsWith('delete from "flow_records"'),
      );
      // Until a slice comes back short: the table is never locked for long.
      expect(sent).toHaveLength(3);
      expect(sent[0].text).toContain(
        'where "flow_records"."id" in (select "id" from "flow_records" where "flow_records"."end_time" < $1 limit $2)',
      );
      // Fourteen days before now: a record that ended after it is kept.
      expect(sent[0].values).toEqual([
        new Date(Date.UTC(2026, 10, 29, 12)).toISOString(),
        5_000,
      ]);
    });

    it('says, and tries again later, when the database cannot be pruned', async () => {
      refuses = (text) =>
        text.startsWith('delete') ? new Error('the database is gone') : null;
      await expect(service().prune()).resolves.toBe(0);
    });

    it('prunes at boot and hourly after, and stops at shutdown', () => {
      jest.useFakeTimers();
      const store = service();
      const prune = jest.spyOn(store, 'prune').mockResolvedValue(0);

      store.onApplicationBootstrap();
      expect(prune).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60 * 60 * 1000);
      expect(prune).toHaveBeenCalledTimes(2);

      store.onApplicationShutdown();
      jest.advanceTimersByTime(3 * 60 * 60 * 1000);
      expect(prune).toHaveBeenCalledTimes(2);
    });
  });
});
