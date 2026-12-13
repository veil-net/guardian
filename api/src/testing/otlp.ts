/**
 * anchor's `anchor.observed_flow` records as OTLP/HTTP JSON, the way the
 * collector's `otlp_http/inventory` exporter hands them to the API: built from
 * the attributes `cmd/anchord/internal/export/observed.go` writes, with the
 * same names and types, so the specs and the e2e case read what anchor sends.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */

const P = 'anchor.observed_flow.';

export type Attribute = string | number | bigint | boolean | string[];

/** One `KeyValue`, as OTLP's JSON writes it: an int64 as a decimal string. */
export function keyValue(key: string, value: Attribute) {
  if (typeof value === 'string') return { key, value: { stringValue: value } };
  if (typeof value === 'boolean') return { key, value: { boolValue: value } };
  if (typeof value === 'number' || typeof value === 'bigint') {
    return { key, value: { intValue: value.toString() } };
  }
  return {
    key,
    value: {
      arrayValue: { values: value.map((v) => ({ stringValue: v })) },
    },
  };
}

/** Milliseconds as OTLP's nanoseconds. */
export const nanos = (ms: number): bigint =>
  BigInt(Math.round(ms)) * 1_000_000n;

/**
 * A hybrid TLS 1.3 flow from `curl` to `api.example.com:443` on the host's
 * interfaces, closed a minute ago, as anchor exports it. `over` replaces
 * attributes, and removes one given as `undefined`.
 */
export function observedFlow(
  over: Record<string, Attribute | undefined> = {},
  at: { start?: number; end?: number } = {},
): Record<string, unknown> {
  const end = at.end ?? Date.now() - 60_000;
  const start = at.start ?? end - 30_000;
  const attributes: Record<string, Attribute | undefined> = {
    [`${P}id`]: 1,
    [`${P}end_reason`]: 'closed',
    [`${P}start_time_unix_nano`]: nanos(start),
    [`${P}end_time_unix_nano`]: nanos(end),
    [`${P}ip_protocol`]: 6,
    [`${P}source`]: 'interfaces',
    [`${P}role`]: 'client',
    [`${P}interface`]: 2,
    [`${P}joined`]: false,
    'network.type': 'ipv4',
    'network.transport': 'tcp',
    'client.address': '192.0.2.10',
    'client.port': 50_123,
    'server.address': 'api.example.com',
    'server.port': 443,
    [`${P}server.ip`]: '203.0.113.5',
    [`${P}to_server.packets`]: 12,
    [`${P}to_server.bytes`]: 1_400,
    [`${P}to_client.packets`]: 15,
    [`${P}to_client.bytes`]: 9_800,
    [`${P}key_exchange`]: 'hybrid',
    [`${P}client_offered_pq`]: true,
    [`${P}incomplete`]: false,
    [`${P}outcome`]: 'answered',
    [`${P}tcp.flags_to_server`]: ['SYN', 'ACK', 'FIN', 'PSH'],
    [`${P}tcp.flags_to_client`]: ['SYN', 'ACK', 'FIN', 'PSH'],
    [`${P}protocol`]: 'tls',
    [`${P}group`]: 'X25519MLKEM768',
    [`${P}standing`]: 'nist',
    [`${P}authentication`]: 'unobservable',
    'tls.protocol.name': 'tls',
    'tls.client.supported_ciphers': [
      'TLS_AES_128_GCM_SHA256',
      'TLS_AES_256_GCM_SHA384',
      'TLS_CHACHA20_POLY1305_SHA256',
    ],
    [`${P}tls.supported_groups`]: ['X25519MLKEM768', 'x25519', 'secp256r1'],
    [`${P}tls.key_share_groups`]: ['X25519MLKEM768', 'x25519'],
    [`${P}tls.signature_schemes`]: ['ECDSAWithP256AndSHA256', 'PSSWithSHA256'],
    [`${P}tls.alpn`]: ['h2', 'http/1.1'],
    [`${P}tls.ech`]: false,
    'tls.resumed': false,
    'tls.client.server_name': 'api.example.com',
    'tls.protocol.version': 'TLS 1.3',
    'tls.cipher': 'TLS_AES_128_GCM_SHA256',
    'tls.curve': 'X25519MLKEM768',
    'user.id': '1000',
    'process.pid': 4242,
    'user.name': 'alice',
    'process.executable.name': 'curl',
    ...over,
  };

  return {
    timeUnixNano: nanos(end).toString(),
    observedTimeUnixNano: nanos(Date.now()).toString(),
    severityNumber: 9,
    severityText: 'INFO',
    eventName: 'anchor.observed_flow',
    body: { stringValue: 'tcp 192.0.2.10:50123 → 203.0.113.5:443: hybrid' },
    attributes: Object.entries(attributes)
      .filter((e): e is [string, Attribute] => e[1] !== undefined)
      .map(([key, value]) => keyValue(key, value)),
  };
}

/** An `ExportLogsServiceRequest` from one node, as its export block names it. */
export function exportLogs(
  node: { id: string; name?: string; realm?: string },
  records: Record<string, unknown>[],
): Record<string, unknown> {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            keyValue('service.name', 'anchord'),
            keyValue('guardian_node', node.id),
            keyValue('guardian_node_name', node.name ?? 'node'),
            keyValue('guardian_realm', node.realm ?? 'realm'),
            keyValue('guardian_realm_name', 'office'),
            keyValue('guardian_role', 'member'),
          ],
        },
        scopeLogs: [
          {
            scope: { name: 'github.com/veil-net/anchor/cmd/anchord' },
            logRecords: records,
          },
        ],
      },
    ],
  };
}
