import type { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { observedFlows, type Batch } from '../inventory/otlp.logs';
import {
  exportLogs,
  observedFlow,
  observedProbe,
  refusedRecord,
} from '../testing/otlp';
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
  /** What each delete of each table answers it took, in turn. */
  let deletes: Record<string, number[]>;

  const client = {
    query: jest.fn((config: { text: string }, values: unknown[] = []) => {
      statements.push({ text: config.text, values });
      const refusal = refuses(config.text, values);
      if (refusal) return Promise.reject(refusal);
      if (config.text.startsWith('select "id", "realm_id" from "nodes"')) {
        const rows = active.filter((id) => values.includes(id));
        return Promise.resolve({ rows: rows.map((id) => [id, REALM]) });
      }
      const deleted = /^delete from "(\w+)"/.exec(config.text)?.[1];
      if (deleted) {
        return Promise.resolve({
          rows: [],
          rowCount: deletes[deleted]?.shift() ?? 0,
        });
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

  /** A batch in, its nodes' realms read first, as `OtlpController` reads them. */
  const ingest = async (b: Batch) => {
    const store = service();
    return store.ingest(b, await store.activeRealms(b));
  };

  beforeEach(() => {
    statements = [];
    active = [A];
    refuses = () => null;
    deletes = {};
    days = 14;
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  /**
   * An insert's row (the first unless asked), by column name: `undefined`
   * where it is the column's default.
   */
  const rowOf =
    (table: string) =>
    ({ text, values }: { text: string; values: unknown[] }, index = 0) => {
      const columns = new RegExp(`^insert into "${table}" \\(([^)]*)\\)`)
        .exec(text)![1]
        .split(', ')
        .map((c) => c.replace(/"/g, ''));
      const rows = text.slice(
        text.indexOf(' values '),
        text.indexOf(' on conflict'),
      );
      const tuple = [...rows.matchAll(/\(([^)]*)\)/g)][index][1].split(', ');
      return Object.fromEntries(
        columns.map((c, i) => [
          c,
          tuple[i] === 'default'
            ? undefined
            : values[Number(tuple[i].slice(1)) - 1],
        ]),
      );
    };
  const firstRow = rowOf('flow_records');

  it('keeps each record of a batch as a row of its own, in one statement', async () => {
    const result = await ingest(
      batch([
        observedFlow({ [`${P}id`]: 1 }),
        observedFlow({ [`${P}id`]: 2 }),
        observedFlow({ [`${P}id`]: 3, 'process.executable.name': 'wget' }),
      ]),
    );

    expect(result).toEqual({ stored: 3, dropped: 0 });
    expect(inserts()).toHaveLength(1);
    const [{ text, values }] = inserts();
    // A record already held is skipped: a batch sent again is stored once.
    expect(text).toContain(
      'on conflict ("node_id","end_time","flow_id","start_time") do nothing',
    );
    expect(values).toEqual(expect.arrayContaining([1n, 2n, 3n, 'wget']));
  });

  it('puts every field of a record in its own column', async () => {
    const end = Date.now() - 60_000;
    await ingest(
      batch([observedFlow({ [`${P}id`]: 1 }, { start: end - 30_000, end })]),
    );

    const row = firstRow(inserts()[0]);
    expect({
      ...row,
      details: JSON.parse(row.details as string) as unknown,
    }).toEqual({
      id: undefined,
      realm_id: REALM,
      node_id: A,
      flow_id: 1n,
      end_reason: 'closed',
      start_time: new Date(end - 30_000).toISOString(),
      end_time: new Date(end).toISOString(),
      source: 'interfaces',
      role: 'client',
      interface_index: 2,
      network_type: 'ipv4',
      transport: 'tcp',
      ip_protocol: 6,
      client_address: '192.0.2.10',
      client_port: 50_123,
      server: 'api.example.com',
      server_ip: '203.0.113.5',
      server_port: 443,
      server_name: 'api.example.com',
      protocol: 'tls',
      app_protocol: null,
      payload: null,
      joined: false,
      incomplete: false,
      key_exchange: 'hybrid',
      kex_group: 'X25519MLKEM768',
      standing: 'nist',
      lagging: null,
      client_offered_pq: true,
      authentication: 'unobservable',
      tls_version: 'TLS 1.3',
      cipher: 'TLS_AES_128_GCM_SHA256',
      process: 'curl',
      pid: 4242,
      user_id: '1000',
      user_name: 'alice',
      unit: null,
      peer: null,
      relays: null,
      client_ipv4: null,
      server_ipv4: null,
      esp_client_spi: null,
      esp_server_spi: null,
      outcome: 'answered',
      icmp_error: null,
      tcp_flags_to_server: '{"SYN","ACK","FIN","PSH"}',
      tcp_flags_to_client: '{"SYN","ACK","FIN","PSH"}',
      bytes_to_server: 1_400,
      bytes_to_client: 9_800,
      packets_to_server: 12,
      packets_to_client: 15,
      rule_id: null,
      grant_id: null,
      jit_elevated: false,
      // The handshake's facts that have no column of their own: what has one
      // is kept once, in it.
      details: {
        'tls.protocol.name': 'tls',
        'tls.curve': 'X25519MLKEM768',
        'tls.resumed': false,
        'tls.supported_groups': ['X25519MLKEM768', 'x25519', 'secp256r1'],
        'tls.key_share_groups': ['X25519MLKEM768', 'x25519'],
        'tls.signature_schemes': ['ECDSAWithP256AndSHA256', 'PSSWithSHA256'],
        'tls.alpn': ['h2', 'http/1.1'],
        'tls.ech': false,
        // The store's alone: the inventory never reads what a client offered.
        'tls.client.supported_ciphers': [
          'TLS_AES_128_GCM_SHA256',
          'TLS_AES_256_GCM_SHA384',
          'TLS_CHACHA20_POLY1305_SHA256',
        ],
      },
    });
  });

  it('keeps rule_id, grant_id, and jit_elevated from anchor.observed_flow', async () => {
    await ingest(
      batch([
        observedFlow({
          [`${P}rule_id`]: 'allow-https',
          [`${P}grant_id`]: 'jit-42',
          [`${P}jit_elevated`]: true,
        }),
      ]),
    );

    expect(firstRow(inserts()[0])).toMatchObject({
      rule_id: 'allow-https',
      grant_id: 'jit-42',
      jit_elevated: true,
    });
  });

  it('keeps how a refused flow went: its outcome, the ICMP error and the flags each end sent', async () => {
    await ingest(
      batch([
        observedFlow({
          [`${P}outcome`]: 'refused',
          [`${P}icmp_error`]: 'port-unreachable',
          [`${P}tcp.flags_to_server`]: ['SYN'],
          [`${P}tcp.flags_to_client`]: ['RST', 'ACK'],
        }),
      ]),
    );

    expect(firstRow(inserts()[0])).toMatchObject({
      outcome: 'refused',
      icmp_error: 'port-unreachable',
      tcp_flags_to_server: '{"SYN"}',
      // In anchor's order, whichever order they came in.
      tcp_flags_to_client: '{"ACK","RST"}',
    });
  });

  it('keeps no outcome or flags for a record from an anchor that sent none', async () => {
    await ingest(
      batch([
        observedFlow({
          [`${P}outcome`]: undefined,
          [`${P}tcp.flags_to_server`]: undefined,
          [`${P}tcp.flags_to_client`]: undefined,
        }),
      ]),
    );

    expect(firstRow(inserts()[0])).toMatchObject({
      outcome: null,
      icmp_error: null,
      tcp_flags_to_server: null,
      tcp_flags_to_client: null,
    });
  });

  it('reads an outcome it does not know as unknown, and keeps only the flags TCP has, once each', async () => {
    await ingest(
      batch([
        observedFlow({
          [`${P}outcome`]: 'ignored-me',
          [`${P}tcp.flags_to_server`]: [
            'SYN',
            'SYN',
            'ECE',
            'x'.repeat(5_000),
            'ACK',
          ],
          [`${P}tcp.flags_to_client`]: [],
        }),
      ]),
    );

    expect(firstRow(inserts()[0])).toMatchObject({
      outcome: 'unknown',
      tcp_flags_to_server: '{"SYN","ACK"}',
      tcp_flags_to_client: '{}',
    });
  });

  it('keeps beside a list the collector cut how many entries the client offered', async () => {
    await ingest(
      batch([
        observedFlow({
          'guardian.offered.tls.client.supported_ciphers': 4_000,
          [`guardian.offered.${P}tls.alpn`]: 70,
          // A count is kept whether or not its list came with it.
          [`${P}ssh.client_kex`]: undefined,
          [`guardian.offered.${P}ssh.client_kex`]: 1,
        }),
      ]),
    );

    const details = JSON.parse(
      firstRow(inserts()[0]).details as string,
    ) as Record<string, unknown>;
    expect(details).toMatchObject({
      'tls.client.supported_ciphers.offered': 4_000,
      'tls.alpn.offered': 70,
      'ssh.client_kex.offered': 1,
    });
    expect(details['tls.alpn']).toEqual(['h2', 'http/1.1']);
    expect(details).not.toHaveProperty('ssh.client_kex');
  });

  it('puts an overlay record’s path, its owner and its payload in their columns', async () => {
    await ingest(
      batch([
        observedFlow({
          [`${P}source`]: 'overlay',
          [`${P}role`]: 'forwarded',
          'anchor.peer': 'anchorpeer1',
          [`${P}relays`]: ['relayone', 'relaytwo'],
          [`${P}client.ipv4`]: '10.0.0.4',
          [`${P}server.ipv4`]: '10.0.0.9',
          [`${P}esp.client_spi`]: 7,
          [`${P}esp.server_spi`]: 8,
          [`${P}unit`]: 'curl.service',
          [`${P}lagging`]: 'server',
          [`${P}payload`]: 'high-entropy',
          [`${P}joined`]: true,
          [`${P}incomplete`]: true,
          'network.protocol.name': 'http',
        }),
      ]),
    );

    expect(firstRow(inserts()[0])).toMatchObject({
      source: 'overlay',
      role: 'forwarded',
      peer: 'anchorpeer1',
      // As Postgres's array literal, which Drizzle writes a text[] as.
      relays: '{"relayone","relaytwo"}',
      client_ipv4: '10.0.0.4',
      server_ipv4: '10.0.0.9',
      esp_client_spi: 7,
      esp_server_spi: 8,
      unit: 'curl.service',
      lagging: 'server',
      payload: 'high-entropy',
      joined: true,
      incomplete: true,
      app_protocol: 'http',
    });
  });

  it('keeps the record that ends a flow beside the last one of it still going, at the same end', async () => {
    // anchor's last `active` record of a flow runs to the tick; one that
    // ends it idle after no further packet starts and ends there.
    const tick = Date.now() - 60_000;
    const result = await ingest(
      batch([
        observedFlow(
          { [`${P}id`]: 7, [`${P}end_reason`]: 'active' },
          { start: tick - 60_000, end: tick },
        ),
        observedFlow(
          { [`${P}id`]: 7, [`${P}end_reason`]: 'idle' },
          { start: tick, end: tick },
        ),
      ]),
    );

    expect(result).toEqual({ stored: 2, dropped: 0 });
    const [{ text, values }] = inserts();
    expect(values).toEqual(expect.arrayContaining(['active', 'idle']));
    // Told apart by the interval's start: neither is skipped as the other.
    expect(text).toContain('"start_time"');
    expect(text).toMatch(/on conflict \([^)]*"start_time"[^)]*\)/);
  });

  it('drops a record dated past the next few minutes, which would outlive the retention', async () => {
    const now = Date.now();
    const result = await ingest(
      batch([
        observedFlow({ [`${P}id`]: 1 }, { end: now + 60_000 }),
        observedFlow({ [`${P}id`]: 2 }, { end: now + 86_400_000 }),
      ]),
    );

    expect(result).toEqual({ stored: 1, dropped: 1 });
    expect(inserts()[0].values).toContain(1n);
    expect(inserts()[0].values).not.toContain(2n);
  });

  it('drops what a node it does not know, or has revoked, sent', async () => {
    const result = await ingest({
      flows: [
        ...batch([observedFlow({ [`${P}id`]: 1 })]).flows,
        ...batch([observedFlow({ [`${P}id`]: 2 })], REVOKED).flows,
        ...batch([observedFlow({ [`${P}id`]: 3 })], 'not-a-uuid').flows,
      ],
      probes: [],
      refusals: [],
      dataOps: [],
      skipped: 1,
    });

    expect(result).toEqual({ stored: 1, dropped: 3 });
    const lookup = statements.find((s) => s.text.includes('from "nodes"'))!;
    expect(lookup.text).toContain('"status" = $');
    expect(lookup.values).toEqual(
      expect.arrayContaining([A, REVOKED, 'active']),
    );
    expect(lookup.values).not.toContain('not-a-uuid');
    const [{ values }] = inserts();
    expect(values).toContain(A);
    expect(values).not.toContain(REVOKED);
  });

  it('writes nothing, and asks nothing, for a batch of no records it can keep', async () => {
    active = [];
    expect(await ingest(batch([observedFlow()]))).toEqual({
      stored: 0,
      dropped: 1,
    });
    expect(inserts()).toHaveLength(0);

    statements = [];
    expect(
      await ingest({
        flows: [],
        probes: [],
        refusals: [],
        dataOps: [],
        skipped: 0,
      }),
    ).toEqual({
      stored: 0,
      dropped: 0,
    });
    expect(statements).toHaveLength(0);
  });

  it('fails a batch the database could not take, with none of the store written', async () => {
    refuses = (text) =>
      text.startsWith('insert into "flow_records"')
        ? new Error('Connection terminated unexpectedly')
        : null;

    await expect(ingest(batch([observedFlow()]))).rejects.toMatchObject({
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

    const result = await ingest(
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
    const result = await ingest(batch(many));

    expect(result).toEqual({ stored: 1_500, dropped: 0 });
    expect(inserts()).toHaveLength(2);
    const verbs = statements.map((s) => s.text.split(' ')[0]);
    expect(verbs[1]).toBe('begin');
    expect(verbs.at(-1)).toBe('commit');
  });

  describe('probe summaries', () => {
    const probeInserts = () =>
      statements.filter((s) =>
        s.text.startsWith('insert into "probe_records"'),
      );
    const firstProbe = rowOf('probe_records');

    it('keeps each summary as a row of its own, every field in its column, stored once if sent again', async () => {
      const end = Date.now() - 60_000;
      const result = await ingest(
        batch([
          observedProbe({}, { start: end - 60_000, end }),
          observedFlow(),
        ]),
      );

      expect(result).toEqual({ stored: 2, dropped: 0 });
      expect(inserts()).toHaveLength(1);
      expect(probeInserts()).toHaveLength(1);
      expect(probeInserts()[0].text).toContain(
        'on conflict ("node_id","end_time","probe_id","start_time") do nothing',
      );
      expect(firstProbe(probeInserts()[0])).toEqual({
        id: undefined,
        realm_id: REALM,
        node_id: A,
        probe_id: 7n,
        end_reason: 'idle',
        start_time: new Date(end - 60_000).toISOString(),
        end_time: new Date(end).toISOString(),
        direction: 'inbound',
        overflow: false,
        source: 'interfaces',
        prober: '198.51.100.7',
        peer: null,
        interface_index: 2,
        transport: 'tcp',
        ip_protocol: 6,
        target_addresses: 1,
        target_addresses_estimated: false,
        target_ports: 900,
        target_ports_estimated: false,
        address_sample: '{"192.0.2.10"}',
        port_sample: '{22,23,25,80,443}',
        probes: 1_000,
        refused: 990,
        unanswered: 10,
        process: null,
        pid: null,
        user_id: null,
        user_name: null,
        unit: null,
      });
    });

    it('keeps an overlay summary’s peer', async () => {
      await ingest(
        batch([
          observedProbe({
            'anchor.observed_probe.source': 'overlay',
            'anchor.peer': 'zvukrxk67n',
          }),
        ]),
      );
      expect(firstProbe(probeInserts()[0])).toMatchObject({
        overflow: false,
        source: 'overlay',
        peer: 'zvukrxk67n',
        prober: '198.51.100.7',
      });
    });

    it('keeps an overflow summary as anchor sends one: no prober, peer, protocol or ports, and what it estimated', async () => {
      // anchor's overflow summary is of any protocol, interface and peer, so
      // it names none of them, nor how many ports (otelbridge/records.go).
      await ingest(
        batch([
          observedProbe({
            'anchor.observed_probe.overflow': true,
            'anchor.observed_probe.source': 'overlay',
            'anchor.observed_probe.prober': undefined,
            'anchor.observed_probe.interface': undefined,
            'anchor.observed_probe.ip_protocol': undefined,
            'network.transport': undefined,
            'anchor.observed_probe.targets.addresses': 4_000,
            'anchor.observed_probe.targets.addresses_estimated': true,
            'anchor.observed_probe.targets.ports': undefined,
            'anchor.observed_probe.targets.ports_estimated': undefined,
            'anchor.observed_probe.targets.port_sample': undefined,
          }),
        ]),
      );
      expect(firstProbe(probeInserts()[0])).toMatchObject({
        overflow: true,
        source: 'overlay',
        peer: null,
        prober: null,
        interface_index: null,
        transport: null,
        ip_protocol: null,
        target_addresses: 4_000,
        target_addresses_estimated: true,
        target_ports: null,
        target_ports_estimated: false,
        port_sample: '{}',
        probes: 1_000,
      });
    });

    it('keeps an outbound summary’s owner', async () => {
      await ingest(
        batch([
          observedProbe({
            'anchor.observed_probe.direction': 'outbound',
            'anchor.observed_probe.prober': '192.0.2.10',
            'process.pid': 4242,
            'process.executable.name': 'nmap',
            'user.id': '1000',
            'user.name': 'mallory',
            'anchor.observed_probe.unit': 'session-3.scope',
          }),
        ]),
      );
      expect(firstProbe(probeInserts()[0])).toMatchObject({
        direction: 'outbound',
        prober: '192.0.2.10',
        pid: 4242,
        process: 'nmap',
        user_id: '1000',
        user_name: 'mallory',
        unit: 'session-3.scope',
      });
    });

    it('drops a summary from a node it does not know, or past the retention', async () => {
      const result = await ingest({
        flows: [],
        probes: [
          ...batch([observedProbe()]).probes,
          ...batch([observedProbe()], REVOKED).probes,
          ...batch([observedProbe({}, { end: Date.now() - 15 * 86_400_000 })])
            .probes,
        ],
        refusals: [],
        dataOps: [],
        skipped: 0,
      });
      expect(result).toEqual({ stored: 1, dropped: 2 });
      expect(probeInserts()).toHaveLength(1);
      expect(probeInserts()[0].values).not.toContain(REVOKED);
    });

    it('fails a batch whose summaries the database could not take, for the collector to send again', async () => {
      refuses = (text) =>
        text.startsWith('insert into "probe_records"')
          ? new Error('Connection terminated unexpectedly')
          : null;
      await expect(
        ingest(batch([observedFlow(), observedProbe()])),
      ).rejects.toMatchObject({
        cause: { message: 'Connection terminated unexpectedly' },
      });
    });
  });

  describe('refusals', () => {
    const refusalInserts = () =>
      statements.filter((s) =>
        s.text.startsWith('insert into "refusal_records"'),
      );
    const firstRefusal = rowOf('refusal_records');

    it('keeps each minute of each key as a row of its own, stored once if sent again', async () => {
      const end = Date.now() - 60_000;
      const result = await ingest(
        batch([
          refusedRecord({}, { start: end - 60_000, end }),
          refusedRecord({
            'anchor.refused.stage': 'introduction',
            'anchor.refused.reason': 'blocked',
            'anchor.refused.source.address': undefined,
            'anchor.peer': 'zvukrxk67n',
            'anchor.refused.destination': '[fd00:77::20]:22',
            'anchor.refused.count': 3,
          }),
        ]),
      );

      expect(result).toEqual({ stored: 2, dropped: 0 });
      expect(refusalInserts()).toHaveLength(1);
      // A key that leaves a part out matches one that leaves it out too.
      expect(refusalInserts()[0].text).toContain(
        'on conflict ("node_id","end_time","stage","reason","source_address","peer","destination","rule_id","grant_id","overflow","start_time") do nothing',
      );
      expect(firstRefusal(refusalInserts()[0])).toEqual({
        id: undefined,
        realm_id: REALM,
        node_id: A,
        stage: 'knock',
        reason: 'signature',
        source_address: '203.0.113.5',
        peer: null,
        destination: null,
        rule_id: null,
        grant_id: null,
        probe_detail: null,
        payload_sample: null,
        overflow: false,
        count: 40,
        start_time: new Date(end - 60_000).toISOString(),
        end_time: new Date(end).toISOString(),
      });
      expect(firstRefusal(refusalInserts()[0], 1)).toMatchObject({
        stage: 'introduction',
        reason: 'blocked',
        source_address: null,
        peer: 'zvukrxk67n',
        destination: '[fd00:77::20]:22',
        rule_id: null,
        grant_id: null,
        probe_detail: null,
        payload_sample: null,
        overflow: false,
        count: 3,
      });
    });

    it('keeps host_defense refusals with rule_id, grant_id, probe_detail, and payload_sample', async () => {
      await ingest(
        batch([
          refusedRecord({
            'anchor.refused.stage': 'host_defense',
            'anchor.refused.reason': 'host-canary',
            'anchor.refused.rule_id': 'decoy-smb',
            'anchor.refused.grant_id': 'jit-99',
            'anchor.refused.probe_detail': 'SMB tree connect \\\\IPC$ probe',
            'anchor.refused.payload_sample': 'SMB2 NEGOTIATE 0x0311',
          }),
        ]),
      );
      expect(firstRefusal(refusalInserts()[0])).toMatchObject({
        stage: 'host_defense',
        reason: 'host-canary',
        rule_id: 'decoy-smb',
        grant_id: 'jit-99',
        probe_detail: 'SMB tree connect \\\\IPC$ probe',
        payload_sample: 'SMB2 NEGOTIATE 0x0311',
      });
    });

    it('keeps a stage’s overflow row, which names only its stage', async () => {
      await ingest(
        batch([
          refusedRecord({
            'anchor.refused.stage': 'gate',
            'anchor.refused.overflow': true,
            'anchor.refused.reason': undefined,
            'anchor.refused.source.address': undefined,
            'anchor.refused.count': 9_001,
          }),
        ]),
      );
      expect(firstRefusal(refusalInserts()[0])).toMatchObject({
        stage: 'gate',
        reason: null,
        source_address: null,
        peer: null,
        destination: null,
        overflow: true,
        count: 9_001,
      });
    });

    it('drops a refusal the database refuses for what it holds, saying so, and keeps the rest', async () => {
      refuses = (text, values) =>
        text.startsWith('insert into "refusal_records"') &&
        values.includes('bad')
          ? Object.assign(new Error('invalid input'), { code: '22P02' })
          : null;
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const result = await ingest(
        batch([
          refusedRecord(),
          refusedRecord({ 'anchor.refused.reason': 'bad' }),
        ]),
      );
      expect(result).toEqual({ stored: 1, dropped: 1 });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('refusal record'),
      );
    });

    it('fails a batch whose refusals the database could not take, for the collector to send again', async () => {
      refuses = (text) =>
        text.startsWith('insert into "refusal_records"')
          ? new Error('Connection terminated unexpectedly')
          : null;
      await expect(
        ingest(batch([observedFlow(), observedProbe(), refusedRecord()])),
      ).rejects.toMatchObject({
        cause: { message: 'Connection terminated unexpectedly' },
      });
    });

    it('drops refusals from a node it does not know', async () => {
      const result = await ingest(batch([refusedRecord()], REVOKED));
      expect(result).toEqual({ stored: 0, dropped: 1 });
      expect(refusalInserts()).toHaveLength(0);
    });
  });

  describe('retention', () => {
    const DAY = 86_400_000;

    it('drops a record already past the retention as it comes', async () => {
      days = 7;
      const now = Date.now();
      const result = await ingest(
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
      deletes = { flow_records: [5_000, 5_000, 12] };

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

    it('drops flows, probes, and refusals from deleted, unknown, or revoked nodes', async () => {
      const DELETED = '6f1c2a5e-0000-4000-8000-00000000dead';
      const UNKNOWN = '6f1c2a5e-0000-4000-8000-000000000999';
      const result = await ingest({
        flows: [
          ...batch([observedFlow({ [`${P}id`]: 1 })], DELETED).flows,
          ...batch([observedFlow({ [`${P}id`]: 2 })], UNKNOWN).flows,
        ],
        probes: [
          ...batch([observedProbe()], DELETED).probes,
          ...batch([observedProbe()], REVOKED).probes,
        ],
        refusals: [
          ...batch([refusedRecord()], DELETED).refusals,
          ...batch([refusedRecord()], REVOKED).refusals,
        ],
        dataOps: [],
        skipped: 0,
      });

      expect(result).toEqual({ stored: 0, dropped: 6 });
      const lookup = statements.find((s) => s.text.includes('from "nodes"'))!;
      expect(lookup.text).toContain('"status" = $');
      expect(lookup.values).toEqual(
        expect.arrayContaining([DELETED, UNKNOWN, REVOKED, 'active']),
      );
      expect(inserts()).toHaveLength(0);
      expect(
        statements.filter((s) =>
          s.text.startsWith('insert into "probe_records"'),
        ),
      ).toHaveLength(0);
      expect(
        statements.filter((s) =>
          s.text.startsWith('insert into "refusal_records"'),
        ),
      ).toHaveLength(0);
    });

    it('deletes the probe summaries and refusals that ended before the retention as well', async () => {
      deletes = {
        flow_records: [3],
        probe_records: [5_000, 2],
        refusal_records: [7],
      };

      expect(await service().prune()).toBe(5_012);
      const refusalDeletes = statements.filter((s) =>
        s.text.startsWith('delete from "refusal_records"'),
      );
      expect(refusalDeletes).toHaveLength(1);
      expect(refusalDeletes[0].text).not.toContain('nodes');
      expect(refusalDeletes[0].text).toContain(
        'where "refusal_records"."id" in (select "id" from "refusal_records" where "refusal_records"."end_time" < $1 limit $2)',
      );

      const flowDeletes = statements.filter((s) =>
        s.text.startsWith('delete from "flow_records"'),
      );
      expect(flowDeletes[0].text).not.toContain('nodes');

      const sent = statements.filter((s) =>
        s.text.startsWith('delete from "probe_records"'),
      );
      expect(sent).toHaveLength(2);
      expect(sent[0].text).not.toContain('nodes');
      expect(sent[0].text).toContain(
        'where "probe_records"."id" in (select "id" from "probe_records" where "probe_records"."end_time" < $1 limit $2)',
      );
    });

    it('prunes one store when another cannot be', async () => {
      refuses = (text) =>
        text.startsWith('delete from "flow_records"')
          ? new Error('the flow store is locked')
          : null;
      deletes = { probe_records: [4] };
      await expect(service().prune()).resolves.toBe(4);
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
