import { BadRequestException } from '@nestjs/common';

import {
  dataOpRecord,
  exportLogs,
  keyValue,
  nanos,
  observedFlow,
  observedProbe,
  refusedRecord,
} from '../testing/otlp';
import { anyValue, attributes, clean, observedFlows } from './otlp.logs';

const NODE = { id: '6f1c2a5e-0000-4000-8000-000000000001' };
const P = 'anchor.observed_flow.';

describe('anyValue', () => {
  it('reads each AnyValue OTLP’s JSON writes', () => {
    expect(anyValue({ stringValue: 'tls' })).toBe('tls');
    expect(anyValue({ boolValue: false })).toBe(false);
    // An int64 is a decimal string, exactly, past 2^53 too; a number is taken.
    // anchor writes its uint64 flow id as an int64, so a large one is negative.
    expect(anyValue({ intValue: '-6917529027641081857' })).toBe(
      -6917529027641081857n,
    );
    expect(anyValue({ intValue: '9223372036854775807' })).toBe(
      9223372036854775807n,
    );
    expect(anyValue({ intValue: 443 })).toBe(443n);
    expect(anyValue({ doubleValue: 0.5 })).toBe(0.5);
    expect(
      anyValue({
        arrayValue: { values: [{ stringValue: 'h2' }, { stringValue: 'h3' }] },
      }),
    ).toEqual(['h2', 'h3']);
    // protobuf's JSON writes an empty list as an empty message.
    expect(anyValue({ arrayValue: {} })).toEqual([]);
  });

  it('carries nothing for what it does not read, or cannot', () => {
    expect(anyValue({})).toBeUndefined();
    expect(anyValue(null)).toBeUndefined();
    expect(anyValue({ kvlistValue: { values: [] } })).toBeUndefined();
    expect(anyValue({ bytesValue: 'AAE=' })).toBeUndefined();
    expect(anyValue({ intValue: '12abc' })).toBeUndefined();
    // Past int64, which the collector itself refuses.
    expect(anyValue({ intValue: '18446744073709551615' })).toBeUndefined();
    expect(anyValue({ intValue: 1.5 })).toBeUndefined();
  });

  it('keeps the last of a key given twice, and skips what is not a KeyValue', () => {
    const map = attributes([
      keyValue('a', 'one'),
      keyValue('a', 'two'),
      { key: 3, value: { stringValue: 'x' } },
      'junk',
      { key: 'b' },
    ]);
    expect([...map.entries()]).toEqual([['a', 'two']]);
  });
});

describe('observedFlows', () => {
  it('reads one of anchor’s records whole', () => {
    const end = Date.UTC(2026, 10, 2, 12, 0, 0);
    const { flows, skipped } = observedFlows(
      exportLogs(NODE, [observedFlow({}, { start: end - 30_000, end })]),
    );

    expect(skipped).toBe(0);
    expect(flows).toEqual([
      {
        nodeId: NODE.id,
        flowId: '1',
        endReason: 'closed',
        start: new Date(end - 30_000),
        end: new Date(end),
        source: 'interfaces',
        role: 'client',
        server: 'api.example.com',
        serverPort: 443,
        transport: 'tcp',
        protocol: 'tls',
        application: 'curl',
        keyExchange: 'hybrid',
        group: 'X25519MLKEM768',
        standing: 'nist',
        lagging: null,
        clientOfferedPq: true,
        authentication: 'unobservable',
        tlsVersion: 'TLS 1.3',
        cipher: 'TLS_AES_128_GCM_SHA256',
        peer: null,
        unit: null,
        bytesToServer: 1_400,
        bytesToClient: 9_800,
        packetsToServer: 12,
        packetsToClient: 15,
        evidence: {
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
        },
        record: {
          networkType: 'ipv4',
          ipProtocol: 6,
          clientAddress: '192.0.2.10',
          clientPort: 50_123,
          interfaceIndex: 2,
          serverIp: '203.0.113.5',
          serverName: 'api.example.com',
          appProtocol: null,
          payload: null,
          joined: false,
          incomplete: false,
          pid: 4242,
          userId: '1000',
          userName: 'alice',
          relays: null,
          clientIpv4: null,
          serverIpv4: null,
          espClientSpi: null,
          espServerSpi: null,
          // The flow store's alone: the inventory's evidence leaves it out.
          offeredCiphers: [
            'TLS_AES_128_GCM_SHA256',
            'TLS_AES_256_GCM_SHA384',
            'TLS_CHACHA20_POLY1305_SHA256',
          ],
          // No list was cut, so no count.
          offered: {},
          outcome: 'answered',
          icmpError: null,
          tcpFlagsToServer: ['SYN', 'ACK', 'FIN', 'PSH'],
          tcpFlagsToClient: ['SYN', 'ACK', 'FIN', 'PSH'],
          ruleId: null,
          grantId: null,
          jitElevated: false,
        },
      },
    ]);
  });

  it('reads what an overlay, ESP or unrecognised flow’s record adds', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          [`${P}source`]: 'overlay',
          [`${P}interface`]: 0,
          'anchor.peer': 'anchorpeer1',
          [`${P}relays`]: ['relayone', 'relaytwo'],
          [`${P}client.ipv4`]: '10.0.0.4',
          [`${P}server.ipv4`]: '10.0.0.9',
          [`${P}esp.client_spi`]: 4_000_000_000,
          [`${P}esp.server_spi`]: 17,
          [`${P}payload`]: 'random',
          [`${P}joined`]: true,
          [`${P}incomplete`]: true,
          'network.protocol.name': 'http',
          'network.type': 'ipv6',
          'tls.client.server_name': undefined,
          'process.pid': undefined,
          'user.id': undefined,
          'user.name': undefined,
        }),
      ]),
    ).flows;

    expect(flow.record).toEqual({
      networkType: 'ipv6',
      ipProtocol: 6,
      clientAddress: '192.0.2.10',
      clientPort: 50_123,
      interfaceIndex: 0,
      serverIp: '203.0.113.5',
      serverName: null,
      appProtocol: 'http',
      payload: 'random',
      joined: true,
      incomplete: true,
      pid: null,
      userId: null,
      userName: null,
      relays: ['relayone', 'relaytwo'],
      clientIpv4: '10.0.0.4',
      serverIpv4: '10.0.0.9',
      espClientSpi: 4_000_000_000,
      espServerSpi: 17,
      offeredCiphers: [
        'TLS_AES_128_GCM_SHA256',
        'TLS_AES_256_GCM_SHA384',
        'TLS_CHACHA20_POLY1305_SHA256',
      ],
      offered: {},
      outcome: 'answered',
      icmpError: null,
      tcpFlagsToServer: ['SYN', 'ACK', 'FIN', 'PSH'],
      tcpFlagsToClient: ['SYN', 'ACK', 'FIN', 'PSH'],
      ruleId: null,
      grantId: null,
      jitElevated: false,
    });

    // A direct path names no relays, which is not the same as none recorded.
    const [direct] = observedFlows(
      exportLogs(NODE, [
        observedFlow({ [`${P}source`]: 'overlay', [`${P}relays`]: [] }),
      ]),
    ).flows;
    expect(direct.record.relays).toEqual([]);
  });

  it('keeps an address only as an address, without its zone', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          'client.address': 'fe80::1%eth0',
          [`${P}server.ip`]: 'not an address',
          [`${P}client.ipv4`]: '10.0.0.4',
          [`${P}server.ipv4`]: '10.0.0.300',
        }),
      ]),
    ).flows;

    // Postgres's inet takes no zone, and refuses what is not an address.
    expect(flow.record).toMatchObject({
      clientAddress: 'fe80::1',
      serverIp: null,
      clientIpv4: '10.0.0.4',
      serverIpv4: null,
    });
  });

  it('bounds what a client can put in the record’s own fields', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          'tls.client.server_name': `a\u0000${'b'.repeat(2_000)}`,
          'user.name': 'x'.repeat(1_000),
          [`${P}relays`]: Array.from({ length: 500 }, (_, i) => `r${i}`),
          'client.port': 99_999,
          'process.pid': -1,
        }),
      ]),
    ).flows;

    expect(flow.record.serverName).toBe(`a${'b'.repeat(254)}`);
    expect(flow.record.userName).toHaveLength(255);
    expect(flow.record.relays).toHaveLength(128);
    expect(flow.record.clientPort).toBeNull();
    expect(flow.record.pid).toBeNull();
  });

  it('reads an overlay flow’s peer, an SSH handshake, and a flow id past 2^53', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          [`${P}id`]: -6917529027641081857n,
          [`${P}source`]: 'overlay',
          [`${P}role`]: 'server',
          'anchor.peer': 'anchorpeer1',
          [`${P}relays`]: [],
          [`${P}protocol`]: 'ssh',
          [`${P}key_exchange`]: 'classical',
          [`${P}group`]: 'curve25519-sha256',
          [`${P}standing`]: undefined,
          [`${P}lagging`]: 'server',
          [`${P}ssh.kex`]: 'curve25519-sha256',
          [`${P}ssh.client_kex`]: [
            'mlkem768x25519-sha256',
            'curve25519-sha256',
          ],
          [`${P}ssh.server_software`]: 'SSH-2.0-OpenSSH_8.9',
          [`${P}unit`]: 'sshd.service',
          'tls.protocol.version': undefined,
          'tls.cipher': undefined,
          'process.executable.name': 'sshd',
          'server.port': 22,
        }),
      ]),
    ).flows;

    expect(flow).toMatchObject({
      flowId: '-6917529027641081857',
      source: 'overlay',
      role: 'server',
      peer: 'anchorpeer1',
      protocol: 'ssh',
      keyExchange: 'classical',
      standing: null,
      lagging: 'server',
      tlsVersion: null,
      cipher: null,
      application: 'sshd',
      unit: 'sshd.service',
      serverPort: 22,
    });
    expect(flow.evidence).toMatchObject({
      'ssh.kex': 'curve25519-sha256',
      'ssh.client_kex': ['mlkem768x25519-sha256', 'curve25519-sha256'],
      'ssh.server_software': 'SSH-2.0-OpenSSH_8.9',
    });
  });

  it('skips what is not a whole observed flow, and keeps the rest', () => {
    const body = exportLogs(NODE, [
      observedFlow(),
      // A daemon log line, or a circuit: no flow id.
      { body: { stringValue: 'anchor started' }, attributes: [] },
      observedFlow({ [`${P}id`]: undefined }),
      observedFlow({ [`${P}source`]: 'elsewhere' }),
      observedFlow({ 'server.address': undefined }),
      observedFlow({ 'server.port': 70_000 }),
      observedFlow({ 'network.transport': '' }),
      observedFlow({ [`${P}key_exchange`]: undefined }),
      'not a record',
    ] as Record<string, unknown>[]);

    expect(observedFlows(body)).toMatchObject({ skipped: 8 });
    expect(observedFlows(body).flows).toHaveLength(1);
  });

  it('skips a flow or probe whose id is no whole number, and keeps the rest', () => {
    const body = exportLogs(NODE, [
      observedFlow(),
      observedFlow(),
      observedProbe(),
      observedProbe(),
    ]) as {
      resourceLogs: {
        scopeLogs: {
          logRecords: { attributes: { key: string; value: unknown }[] }[];
        }[];
      }[];
    };
    const records = body.resourceLogs[0].scopeLogs[0].logRecords;
    // OTLP's JSON lets a sender write the id as a double: 7.5, which BigInt
    // cannot take, or 2^53 + 2, which need not be the id its sender wrote.
    const id = (i: number, key: string, value: unknown) => {
      const kv = records[i].attributes.find((a) => a.key === key);
      if (kv) kv.value = value;
    };
    id(1, `${P}id`, { doubleValue: 7.5 });
    id(3, 'anchor.observed_probe.id', { doubleValue: 2 ** 53 + 2 });

    const read = observedFlows(body);
    expect(read).toMatchObject({ skipped: 2 });
    expect(read.flows).toHaveLength(1);
    expect(read.probes).toHaveLength(1);
  });

  it('skips every record of a resource that names no node', () => {
    const body = exportLogs(NODE, [
      observedFlow(),
      observedProbe(),
      refusedRecord(),
    ]) as {
      resourceLogs: { resource: { attributes: unknown[] } }[];
    };
    body.resourceLogs[0].resource.attributes = [];

    expect(observedFlows(body)).toEqual({
      flows: [],
      probes: [],
      refusals: [],
      dataOps: [],
      skipped: 3,
    });
  });

  it('reads a record that carries two kinds’ ids as the first kind it is whole as', () => {
    // One record whose attributes are whole as each kind named in `kinds`.
    const merged = (...kinds: Record<string, unknown>[]) => ({
      ...kinds[0],
      attributes: kinds.flatMap((k) => k.attributes as unknown[]),
    });
    const kinds = (records: Record<string, unknown>[]) => {
      const read = observedFlows(exportLogs(NODE, records));
      return [read.flows.length, read.probes.length, read.refusals.length];
    };
    // Whole as more than one: a flow before a probe, a probe before a refusal.
    expect(
      kinds([merged(observedFlow(), observedProbe(), refusedRecord())]),
    ).toEqual([1, 0, 0]);
    expect(kinds([merged(observedProbe(), refusedRecord())])).toEqual([
      0, 1, 0,
    ]);
    // Whole as the later kind alone: it falls through to that one.
    expect(
      kinds([
        observedFlow({ 'anchor.refused.stage': 'knock' }),
        observedProbe({ 'anchor.refused.stage': 'knock' }),
      ]),
    ).toEqual([1, 1, 0]);
    expect(
      kinds([
        merged(observedFlow({ [`${P}id`]: 'x' }), observedProbe()),
        merged(
          observedProbe({ 'anchor.observed_probe.id': 'x' }),
          refusedRecord(),
        ),
      ]),
    ).toEqual([0, 1, 1]);
  });

  it('takes a verdict or a role it does not know as unknown', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          [`${P}key_exchange`]: 'quantum',
          [`${P}role`]: 'bystander',
        }),
      ]),
    ).flows;

    expect(flow).toMatchObject({ keyExchange: 'unknown', role: 'unknown' });
  });

  it('dates a record by its interval, or by the record when the interval is absent', () => {
    const end = Date.UTC(2026, 10, 1);
    const record = observedFlow(
      {
        [`${P}start_time_unix_nano`]: undefined,
        [`${P}end_time_unix_nano`]: undefined,
      },
      { end },
    );
    const [flow] = observedFlows(exportLogs(NODE, [record])).flows;
    expect(flow.start).toEqual(new Date(end));
    expect(flow.end).toEqual(new Date(end));

    // A start after its end is the end.
    const [odd] = observedFlows(
      exportLogs(NODE, [
        observedFlow(
          { [`${P}start_time_unix_nano`]: nanos(end + 5_000) },
          {
            end,
          },
        ),
      ]),
    ).flows;
    expect(odd.start).toEqual(new Date(end));
  });

  it('bounds what one record can make a row hold', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          'server.address': 'x'.repeat(5_000),
          [`${P}tls.supported_groups`]: Array.from({ length: 500 }, (_, i) =>
            String(i),
          ),
          [`${P}ssh.client_kex`]: Array.from({ length: 500 }, (_, i) =>
            String(i),
          ),
          [`${P}to_server.bytes`]: -5,
        }),
      ]),
    ).flows;

    // A DNS name is at most 253 bytes; a row's shape columns are kept short.
    expect(flow.server).toHaveLength(255);
    // A list a client offered keeps its first 64, as the collector cuts it.
    expect(flow.evidence['tls.supported_groups']).toEqual(
      Array.from({ length: 64 }, (_, i) => String(i)),
    );
    expect(flow.evidence['ssh.client_kex']).toHaveLength(64);
    expect(flow.bytesToServer).toBe(0);
  });

  it('reads how many entries a client offered of each list the collector cut, for the flow store alone', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          'guardian.offered.tls.client.supported_ciphers': 4_000,
          [`guardian.offered.${P}tls.supported_groups`]: 8_163,
          [`guardian.offered.${P}tls.key_share_groups`]: 0,
          [`guardian.offered.${P}tls.signature_schemes`]: -1,
          [`guardian.offered.${P}tls.alpn`]: '3000',
          [`guardian.offered.${P}ssh.client_kex`]: 2n ** 60n,
          // Not a list the collector cuts: not read.
          [`guardian.offered.${P}relays`]: 9,
        }),
      ]),
    ).flows;

    expect(flow.record.offered).toEqual({
      'tls.client.supported_ciphers.offered': 4_000,
      'tls.supported_groups.offered': 8_163,
      'tls.key_share_groups.offered': 0,
    });
    // The inventory folds what it always did: no count among its evidence.
    expect(
      Object.keys(flow.evidence).filter((k) => k.endsWith('.offered')),
    ).toEqual([]);

    const [whole] = observedFlows(exportLogs(NODE, [observedFlow()])).flows;
    expect(whole.record.offered).toEqual({});
  });

  it('keeps the first 64 cipher suites a client offered, for the flow store alone', () => {
    const [flow] = observedFlows(
      exportLogs(NODE, [
        observedFlow({
          'tls.client.supported_ciphers': Array.from(
            { length: 500 },
            (_, i) => `0x${i.toString(16)}${'x'.repeat(300)}`,
          ),
        }),
      ]),
    ).flows;

    expect(flow.record.offeredCiphers).toHaveLength(64);
    expect(flow.record.offeredCiphers![0]).toBe(`0x0${'x'.repeat(125)}`);
    expect(Object.keys(flow.evidence)).not.toContain(
      'tls.client.supported_ciphers',
    );

    const [none] = observedFlows(
      exportLogs(NODE, [
        observedFlow({ 'tls.client.supported_ciphers': undefined }),
      ]),
    ).flows;
    expect(none.record.offeredCiphers).toBeNull();
  });

  it('keeps nothing a client could pick that the database would refuse', () => {
    // A TLS server name is copied from the client's ClientHello, unchecked.
    const sni = (name: string) =>
      observedFlows(
        exportLogs(NODE, [
          observedFlow({
            'server.address': name,
            'tls.client.server_name': name,
          }),
        ]),
      ).flows[0];
    const bytes = (v: string) => Buffer.byteLength(v, 'utf8');

    // text refuses NUL, and jsonb its escape.
    const nul = sni('a\u0000b\u0007.example\u007f');
    expect(nul.server).toBe('ab.example');
    expect(nul.evidence['tls.client.server_name']).toBe('ab.example');

    // A cut that would leave half of a surrogate pair, which jsonb refuses.
    const pair = sni(`${'a'.repeat(254)}\u{1F600}`);
    expect(pair.server).toBe('a'.repeat(254));
    const lone = sni('a\ud83db');
    expect(lone.server).toBe('ab');

    // Cut in bytes, between characters: a thousand CJK characters would
    // otherwise take the shape index past btree's 2704 bytes.
    const cjk = sni('漢'.repeat(1_000));
    expect(bytes(cjk.server)).toBeLessThanOrEqual(255);
    expect(cjk.server).toBe('漢'.repeat(85));
    expect(bytes(cjk.evidence['tls.client.server_name'] as string)).toBe(1023);

    // What is left of a name that was all control characters is no name.
    expect(sni('\u0000\u0001')).toBeUndefined();
  });

  describe('probe summaries', () => {
    const Q = 'anchor.observed_probe.';

    it('reads one of anchor’s probe summaries whole, apart from the flows', () => {
      const end = Date.now() - 60_000;
      const batch = observedFlows(
        exportLogs(NODE, [
          observedFlow(),
          observedProbe({}, { start: end - 60_000, end }),
        ]),
      );
      expect(batch.flows).toHaveLength(1);
      expect(batch.skipped).toBe(0);
      expect(batch.probes).toEqual([
        {
          nodeId: NODE.id,
          probeId: '7',
          endReason: 'idle',
          start: new Date(end - 60_000),
          end: new Date(end),
          direction: 'inbound',
          overflow: false,
          source: 'interfaces',
          prober: '198.51.100.7',
          peer: null,
          interfaceIndex: 2,
          transport: 'tcp',
          ipProtocol: 6,
          targetAddresses: 1,
          targetAddressesEstimated: false,
          targetPorts: 900,
          targetPortsEstimated: false,
          addressSample: ['192.0.2.10'],
          portSample: [22, 23, 25, 80, 443],
          probes: 1_000,
          refused: 990,
          unanswered: 10,
          pid: null,
          process: null,
          userId: null,
          userName: null,
          unit: null,
        },
      ]);
    });

    it('reads an overflow summary, which names no prober, transport, ports or interface', () => {
      const [probe] = observedFlows(
        exportLogs(NODE, [
          observedProbe({
            [`${Q}overflow`]: true,
            [`${Q}source`]: 'overlay',
            [`${Q}prober`]: undefined,
            [`${Q}interface`]: undefined,
            [`${Q}ip_protocol`]: undefined,
            'network.transport': undefined,
            [`${Q}targets.ports`]: undefined,
            [`${Q}targets.ports_estimated`]: undefined,
            [`${Q}targets.port_sample`]: undefined,
            [`${Q}targets.addresses`]: 70_000,
            [`${Q}targets.addresses_estimated`]: true,
          }),
        ]),
      ).probes;
      expect(probe).toMatchObject({
        overflow: true,
        source: 'overlay',
        prober: null,
        interfaceIndex: null,
        transport: null,
        ipProtocol: null,
        targetPorts: null,
        portSample: [],
        targetAddresses: 70_000,
        targetAddressesEstimated: true,
      });
    });

    it('keeps at most anchor’s samples, only addresses and ports, whatever a sender wrote', () => {
      const [probe] = observedFlows(
        exportLogs(NODE, [
          observedProbe({
            [`${Q}targets.address_sample`]: [
              'fe80::1%eth0',
              'not-an-address',
              ...Array.from({ length: 40 }, (_, i) => `10.0.0.${i}`),
            ],
            [`${Q}targets.port_sample`]: [
              -1,
              70_000,
              ...Array.from({ length: 40 }, (_, i) => i),
            ],
          }),
        ]),
      ).probes;
      // The first 16 and 32 entries, less what is not one.
      expect(probe.addressSample).toEqual([
        'fe80::1',
        ...Array.from({ length: 14 }, (_, i) => `10.0.0.${i}`),
      ]);
      expect(probe.portSample).toEqual(Array.from({ length: 30 }, (_, i) => i));
    });

    it('reads an overlay summary’s peer, and bounds each number a sender wrote', () => {
      const end = Date.UTC(2026, 10, 1);
      const [overlay, undated, backwards] = observedFlows(
        exportLogs(NODE, [
          observedProbe({
            [`${Q}source`]: 'overlay',
            'anchor.peer': 'zvukrxk67n',
            [`${Q}end_reason`]: undefined,
            [`${Q}interface`]: -1,
            [`${Q}ip_protocol`]: 256,
            [`${Q}targets.ports`]: -1,
            [`${Q}targets.addresses`]: 2n ** 60n,
            [`${Q}flows`]: -5,
            [`${Q}refused`]: undefined,
            'process.pid': 2 ** 32,
          }),
          observedProbe(
            {
              [`${Q}end_time_unix_nano`]: undefined,
              [`${Q}start_time_unix_nano`]: undefined,
              [`${Q}interface`]: 2 ** 32,
            },
            { end },
          ),
          observedProbe(
            { [`${Q}start_time_unix_nano`]: nanos(end + 60_000) },
            { end },
          ),
        ]),
      ).probes;
      expect(overlay).toMatchObject({
        source: 'overlay',
        peer: 'zvukrxk67n',
        endReason: 'unknown',
        interfaceIndex: null,
        ipProtocol: null,
        targetPorts: null,
        targetAddresses: 0,
        probes: 0,
        refused: 0,
        pid: null,
      });
      expect(undated).toMatchObject({
        start: new Date(end),
        end: new Date(end),
        interfaceIndex: null,
      });
      expect(backwards).toMatchObject({
        start: new Date(end),
        end: new Date(end),
      });
    });

    it('skips what is not a whole probe summary', () => {
      const body = exportLogs(NODE, [
        observedProbe(),
        observedProbe({ [`${Q}id`]: 'seven' }),
        observedProbe({ [`${Q}direction`]: 'sideways' }),
        observedProbe({ [`${Q}source`]: undefined }),
        observedProbe(
          {
            [`${Q}end_time_unix_nano`]: undefined,
            [`${Q}start_time_unix_nano`]: undefined,
          },
          {},
        ),
      ]) as {
        resourceLogs: {
          scopeLogs: { logRecords: { timeUnixNano?: string }[] }[];
        }[];
      };
      delete body.resourceLogs[0].scopeLogs[0].logRecords[4].timeUnixNano;
      expect(observedFlows(body)).toMatchObject({ skipped: 4 });
      expect(observedFlows(body).probes).toHaveLength(1);
    });
  });

  describe('refusals', () => {
    const R = 'anchor.refused.';

    it('reads a minute of what the anchor turned away, apart from the flows', () => {
      const end = Date.now() - 60_000;
      const batch = observedFlows(
        exportLogs(NODE, [
          refusedRecord({}, { start: end - 60_000, end }),
          refusedRecord({
            [`${R}stage`]: 'gate',
            [`${R}overflow`]: true,
            [`${R}reason`]: undefined,
            [`${R}source.address`]: undefined,
            [`${R}count`]: 900,
          }),
        ]),
      );
      expect(batch.flows).toEqual([]);
      expect(batch.skipped).toBe(0);
      expect(batch.refusals).toEqual([
        {
          nodeId: NODE.id,
          stage: 'knock',
          reason: 'signature',
          sourceAddress: '203.0.113.5',
          peer: null,
          destination: null,
          ruleId: null,
          grantId: null,
          probeDetail: null,
          payloadSample: null,
          overflow: false,
          count: 40,
          start: new Date(end - 60_000),
          end: new Date(end),
        },
        expect.objectContaining({
          stage: 'gate',
          reason: null,
          sourceAddress: null,
          overflow: true,
          count: 900,
        }),
      ]);
    });

    it('parses rule_id and grant_id on host_defense refusals and observed flows', () => {
      const parsed = observedFlows(
        exportLogs(NODE, [
          observedFlow({
            [`${P}rule_id`]: 'allow-ssh',
            [`${P}grant_id`]: 'jit-7',
            [`${P}jit_elevated`]: true,
          }),
          refusedRecord({
            [`${R}stage`]: 'host_defense',
            [`${R}reason`]: 'host-canary',
            [`${R}rule_id`]: 'canary-1',
            [`${R}grant_id`]: 'jit-7',
            [`${R}probe_detail`]: 'SSH-2.0-OpenSSH_8.9 banner trickle',
            [`${R}payload_sample`]: 'SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6',
          }),
        ]),
      );
      expect(parsed.flows[0].record.ruleId).toBe('allow-ssh');
      expect(parsed.flows[0].record.grantId).toBe('jit-7');
      expect(parsed.flows[0].record.jitElevated).toBe(true);
      expect(parsed.refusals[0].stage).toBe('host_defense');
      expect(parsed.refusals[0].reason).toBe('host-canary');
      expect(parsed.refusals[0].ruleId).toBe('canary-1');
      expect(parsed.refusals[0].grantId).toBe('jit-7');
      expect(parsed.refusals[0].probeDetail).toBe(
        'SSH-2.0-OpenSSH_8.9 banner trickle',
      );
      expect(parsed.refusals[0].payloadSample).toBe(
        'SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6',
      );
    });

    it('bounds and strips control chars from refusal probe_detail (128 B) and payload_sample (512 B)', () => {
      const [r] = observedFlows(
        exportLogs(NODE, [
          refusedRecord({
            [`${R}stage`]: 'host_defense',
            [`${R}reason`]: 'host-canary',
            [`${R}probe_detail`]: `p\u0000\n${'a'.repeat(300)}`,
            [`${R}payload_sample`]: `s\u0007\r${'b'.repeat(900)}`,
          }),
        ]),
      ).refusals;
      expect(r.probeDetail).toBe(`p${'a'.repeat(127)}`);
      expect(Buffer.byteLength(r.probeDetail!)).toBe(128);
      expect(r.payloadSample).toBe(`s${'b'.repeat(511)}`);
      expect(Buffer.byteLength(r.payloadSample!)).toBe(512);
    });

    it('truncates, strips control chars, and coerces non-boolean jit_elevated on attribution fields', () => {
      const parsed = observedFlows(
        exportLogs(NODE, [
          observedFlow({
            [`${P}rule_id`]: `r\u0000${'a'.repeat(300)}`,
            [`${P}grant_id`]: `g\n${'b'.repeat(300)}`,
            [`${P}jit_elevated`]: 'true',
          }),
          refusedRecord({
            [`${R}stage`]: 'policy',
            [`${R}reason`]: 'deny',
            [`${R}rule_id`]: `p\u0007${'c'.repeat(300)}`,
            [`${R}grant_id`]: `j\t${'d'.repeat(300)}`,
          }),
        ]),
      );
      expect(parsed.flows[0].record.ruleId).not.toContain('\u0000');
      expect(
        Buffer.byteLength(parsed.flows[0].record.ruleId!),
      ).toBeLessThanOrEqual(128);
      expect(parsed.flows[0].record.grantId).not.toContain('\n');
      expect(
        Buffer.byteLength(parsed.flows[0].record.grantId!),
      ).toBeLessThanOrEqual(128);
      expect(parsed.flows[0].record.jitElevated).toBe(false);
      expect(parsed.refusals[0].ruleId).not.toContain('\u0007');
      expect(Buffer.byteLength(parsed.refusals[0].ruleId!)).toBeLessThanOrEqual(
        128,
      );
      expect(parsed.refusals[0].grantId).not.toContain('\t');
      expect(
        Buffer.byteLength(parsed.refusals[0].grantId!),
      ).toBeLessThanOrEqual(128);
    });

    it('keeps a source only as an address, and bounds what a sender wrote', () => {
      const [r] = observedFlows(
        exportLogs(NODE, [
          refusedRecord({
            [`${R}source.address`]: 'fe80::1%eth0',
            [`${R}destination`]: `subnets ${'x'.repeat(5_000)}`,
            'anchor.peer': 'p\u0000eer',
          }),
        ]),
      ).refusals;
      expect(r.sourceAddress).toBe('fe80::1');
      expect(Buffer.byteLength(r.destination!)).toBe(128);
      expect(r.peer).toBe('peer');
    });

    it('skips what is not a whole refusal record', () => {
      const body = exportLogs(NODE, [
        refusedRecord(),
        refusedRecord({ [`${R}stage`]: '' }),
        refusedRecord({ [`${R}count`]: undefined }),
        refusedRecord({ [`${R}count`]: -1 }),
        // Past what a count can hold exactly.
        refusedRecord({ [`${R}count`]: 2n ** 60n }),
      ]);
      expect(observedFlows(body)).toMatchObject({ skipped: 4 });
      expect(observedFlows(body).refusals).toHaveLength(1);
    });

    it('dates a minute by the record when its interval is absent, and never starts it after it ends', () => {
      const end = Date.UTC(2026, 10, 1);
      const [undated, backwards] = observedFlows(
        exportLogs(NODE, [
          refusedRecord(
            {
              [`${R}end_time_unix_nano`]: undefined,
              [`${R}start_time_unix_nano`]: undefined,
            },
            { end },
          ),
          refusedRecord(
            { [`${R}start_time_unix_nano`]: nanos(end + 60_000) },
            { end },
          ),
        ]),
      ).refusals;
      expect(undated).toMatchObject({
        start: new Date(end),
        end: new Date(end),
      });
      expect(backwards).toMatchObject({
        start: new Date(end),
        end: new Date(end),
      });
    });
  });

  it('cleans by code point and cuts by UTF-8 bytes', () => {
    expect(clean('héllo', 3)).toBe('hé');
    expect(clean('\u{1F600}x', 4)).toBe('\u{1F600}');
    expect(clean('\u{1F600}x', 3)).toBe('');
    expect(clean('a\tb\nc', 10)).toBe('abc');
  });

  describe('data operation records', () => {
    const D = 'anchor.data.';

    it('reads every anchor.data.* attribute including float latency', () => {
      const time = Date.UTC(2026, 11, 1, 12, 0, 0);
      const batch = observedFlows(
        exportLogs(NODE, [
          dataOpRecord(
            {
              [`${D}op`]: 'GET',
              [`${D}outcome`]: 'refused',
              [`${D}bytes`]: 0,
              [`${D}latency_ms`]: 3.25,
              [`${D}shard_index`]: 2,
              [`${D}grant_id`]: 'grant-42',
            },
            { time },
          ),
        ]),
      );
      expect(batch.skipped).toBe(0);
      expect(batch.dataOps).toHaveLength(1);
      expect(batch.dataOps[0]).toMatchObject({
        nodeId: NODE.id,
        op: 'GET',
        outcome: 'refused',
        bytes: 0,
        latencyMs: 3.25,
        callerAnchorId: 'anchor1caller',
        callerRealmPath: 'office',
        bucket: 'backups',
        objectId: 'db/2026-12-23.snap',
        manifestVersion: 'v1',
        shardIndex: 2,
        ruleId: 'rule-1',
        grantId: 'grant-42',
        pqcSuite: 'ML-KEM-1024+AES-256-GCM',
        observedAt: new Date(time),
      });
      expect(batch.dataOps[0].dedupeKey).toMatch(/^[0-9a-f]{64}$/);
    });

    it('skips incomplete data_op records and clamps negative bytes/latency', () => {
      const time = Date.UTC(2026, 11, 1, 12, 0, 0);
      const batch = observedFlows(
        exportLogs(NODE, [
          dataOpRecord(
            {
              [`${D}bytes`]: -5,
              [`${D}latency_ms`]: -1,
              [`${D}shard_index`]: -1,
            },
            { time },
          ),
          dataOpRecord({ [`${D}op`]: '' }, { time }),
          dataOpRecord({ [`${D}outcome`]: undefined }, { time }),
        ]),
      );
      expect(batch.skipped).toBe(2);
      expect(batch.dataOps).toHaveLength(1);
      expect(batch.dataOps[0]).toMatchObject({
        bytes: 0,
        latencyMs: null,
        shardIndex: null,
      });
    });

    it('parses DELETE_BUCKET and HEAD_BUCKET operations cleanly', () => {
      const time = Date.UTC(2026, 11, 29, 12, 0, 0);
      const batch = observedFlows(
        exportLogs(NODE, [
          dataOpRecord(
            {
              [`${D}op`]: 'DELETE_BUCKET',
              [`${D}outcome`]: 'ok',
              [`${D}object_id`]: '',
            },
            { time },
          ),
          dataOpRecord(
            {
              [`${D}op`]: 'HEAD_BUCKET',
              [`${D}outcome`]: 'ok',
              [`${D}object_id`]: '',
            },
            { time: time + 1000 },
          ),
        ]),
      );
      expect(batch.skipped).toBe(0);
      expect(batch.dataOps.map((r) => r.op)).toEqual([
        'DELETE_BUCKET',
        'HEAD_BUCKET',
      ]);
      expect(batch.dataOps[0].dedupeKey).not.toBe(batch.dataOps[1].dedupeKey);
    });
  });

  it('refuses a body that is not an ExportLogsServiceRequest at all', () => {
    for (const body of [null, [], 'x', {}, { resourceLogs: {} }]) {
      expect(() => observedFlows(body)).toThrow(BadRequestException);
    }
    expect(observedFlows({ resourceLogs: [] })).toEqual({
      flows: [],
      probes: [],
      refusals: [],
      dataOps: [],
      skipped: 0,
    });
  });
});
