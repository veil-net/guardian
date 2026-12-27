import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * anchor's `anchor.observed_flow`, `anchor.observed_probe`, `anchor.refused`,
 * and `anchor.data_op` records, out of an OTLP/HTTP JSON `ExportLogsServiceRequest`, as the
 * collector's `otlp_http/inventory` exporter sends them (collector/config.yaml).
 * A record's kind is told by its own key (a flow's id, a probe summary's id,
 * a refusal's stage, a data op's op), and one that carries several is the first
 * of those it is whole as.
 *
 * **What each value means is anchor's** (`otelbridge/records.go`,
 * `docs/observe.md`, and `internal/inspect/facts.go` for the verdict); this reads
 * it and decides nothing. OTLP's JSON is protobuf's mapping with OTLP's own
 * rules: field names in lowerCamelCase, a 64-bit integer as a decimal string
 * (a number is accepted too), and each value an `AnyValue` with one of
 * `stringValue`, `intValue`, `boolValue`, `doubleValue` or `arrayValue` set —
 * `kvlistValue` and `bytesValue` carry nothing read here.
 *
 * A record missing what makes it one — the node it came from; a flow's id
 * (a whole number), server and verdict; a probe summary's id, direction and
 * source; a refusal's stage and count; a data op's op, outcome and timestamp —
 * is counted and skipped rather than failing the batch:
 * the rest of a batch is worth keeping, and a 400 would only make the
 * collector drop all of it.
 */

/** One `AnyValue`, decoded. A 64-bit integer stays exact as a bigint. */
export type Value = string | bigint | number | boolean | Value[];

/**
 * One flow interval, as the flow store keeps it and the inventory folds it:
 * what the inventory reads, and the rest of the record in `record`.
 */
export interface ObservedFlow {
  /** The `guardian_node` resource attribute: the node's id, as its export block names it. */
  nodeId: string;
  /** anchor's flow id, the same on every record of the flow, as a decimal string. */
  flowId: string;
  /** Why the record was made: `active` while the flow goes on, else how it ended. */
  endReason: string;
  start: Date;
  end: Date;
  source: 'interfaces' | 'overlay';
  role: ObservedRole;
  server: string;
  serverPort: number;
  transport: string;
  protocol: string | null;
  application: string | null;
  keyExchange: string;
  group: string | null;
  standing: string | null;
  lagging: string | null;
  clientOfferedPq: boolean;
  authentication: string | null;
  tlsVersion: string | null;
  cipher: string | null;
  peer: string | null;
  unit: string | null;
  bytesToServer: number;
  bytesToClient: number;
  packetsToServer: number;
  packetsToClient: number;
  /** The handshake's facts, for the detail sheet and the store: see `EVIDENCE`. */
  evidence: Record<string, string | number | boolean | string[]>;
  /** The rest of the record, which the flow store keeps and the inventory does not fold. */
  record: RecordDetail;
}

/**
 * What a record says beyond what the inventory folds: its ends, its owner and,
 * on the overlay, its path. Kept whole by the flow store (`flow-records/`).
 * Each is null where the record did not carry it.
 */
export interface RecordDetail {
  /** `ipv4` or `ipv6`. */
  networkType: string | null;
  /** The IP protocol number. */
  ipProtocol: number | null;
  clientAddress: string | null;
  clientPort: number | null;
  /** The interface's index; 0 on the overlay. */
  interfaceIndex: number | null;
  /** The server's address, where `server` may be the name its client asked for. */
  serverIp: string | null;
  /** The TLS server name the client sent: chosen by the client, unchecked. */
  serverName: string | null;
  /** The application protocol, where one was named (`network.protocol.name`). */
  appProtocol: string | null;
  /** What an unrecognised flow's bytes look like. */
  payload: string | null;
  /** Seen from its middle. */
  joined: boolean;
  /** A handshake cut short by a copy. */
  incomplete: boolean;
  pid: number | null;
  userId: string | null;
  userName: string | null;
  /** On the overlay, the relays its traffic took, in order; `[]` for a direct path. */
  relays: string[] | null;
  /** On the overlay, the IPv4 addresses an IPv4 flow's ends stand for. */
  clientIpv4: string | null;
  serverIpv4: string | null;
  espClientSpi: number | null;
  espServerSpi: number | null;
  /**
   * The cipher suites a TLS client offered, in its order, at most
   * `MAX_OFFERED`: a client's fingerprint, for the flow store's `details`.
   * The inventory never reads it.
   */
  offeredCiphers: string[] | null;
  /**
   * How many entries the client offered of each list the collector cut (its
   * entries, or its one entry cut short), by the list's name in the store
   * and `.offered`: `tls.alpn.offered`. Only where the collector counted one:
   * a list kept whole has none. The inventory never reads it.
   */
  offered: Record<string, number>;
  /**
   * How the flow went (`answered`, `refused`, `unanswered`, `unknown`; any
   * other word read as `unknown`), null from an anchor that sends none; the
   * ICMP error that refused it; the TCP flags each end sent, only TCP's own,
   * once each and in anchor's order, null where the record carried none.
   */
  outcome: Outcome | null;
  icmpError: string | null;
  tcpFlagsToServer: string[] | null;
  tcpFlagsToClient: string[] | null;
  /** Policy and JIT attribution (`anchor.observed_flow.{rule_id,grant_id,jit_elevated}`). */
  ruleId: string | null;
  grantId: string | null;
  jitElevated: boolean;
}

/** How a flow went, as anchor's docs/observe.md, "Records", names it. */
export const OUTCOMES = [
  'answered',
  'refused',
  'unanswered',
  'unknown',
] as const;
export type Outcome = (typeof OUTCOMES)[number];
const OUTCOME_SET = new Set<string>(OUTCOMES);

/** TCP's flags, in the order anchor writes them (`observe.FlagNames`). */
export const TCP_FLAGS = ['SYN', 'ACK', 'FIN', 'RST', 'PSH', 'URG'] as const;

/** A list of flags as anchor writes it, whatever the sender put in it; null where the record carried no list. */
function tcpFlags(v: Value | undefined): string[] | null {
  if (!Array.isArray(v)) return null;
  const sent = new Set(v.filter((f): f is string => typeof f === 'string'));
  return TCP_FLAGS.filter((f) => sent.has(f));
}

/** What one request held. */
export interface Batch {
  flows: ObservedFlow[];
  /** Probe summaries (`anchor.observed_probe`), kept by the flow store alone. */
  probes: ObservedProbe[];
  /** What the node's anchor turned away (`anchor.refused`), kept by the flow store alone. */
  refusals: Refusal[];
  /** Observed PQC RAID data-node operations (`anchor.data_op`), kept in `data_op_records`. */
  dataOps: DataOp[];
  /**
   * Log records that were none of these, or were missing what makes one: a
   * circuit, a daemon's log line.
   */
  skipped: number;
}

/** One `anchor.data_op` audit record emitted by a PQC RAID data node. */
export interface DataOp {
  nodeId: string;
  op: string;
  outcome: string;
  bytes: number;
  latencyMs: number | null;
  callerAnchorId: string | null;
  callerRealmPath: string | null;
  bucket: string | null;
  objectId: string | null;
  manifestVersion: string | null;
  shardIndex: number | null;
  ruleId: string | null;
  grantId: string | null;
  pqcSuite: string | null;
  observedAt: Date;
  dedupeKey: string;
}

/**
 * One probe summary (`anchor.observed_probe`): one prober's probes one way,
 * over one protocol, on one interface, folded for an interval (anchor's
 * docs/observe.md, "Probes"). An overflow summary names no prober, transport,
 * port count or interface. Each is null where the record did not carry it.
 */
export interface ObservedProbe {
  nodeId: string;
  /** anchor's summary id, the same on every record of it, as a decimal string. */
  probeId: string;
  /** Why the record was made: `active`, `idle` or `stopped`. */
  endReason: string;
  start: Date;
  end: Date;
  /** `inbound` (something probed the host) or `outbound` (the host probed out). */
  direction: ProbeDirection;
  overflow: boolean;
  source: 'interfaces' | 'overlay';
  /** The end that asked: the far end inbound, the host's address outbound. */
  prober: string | null;
  /** On the overlay, the anchor on the far side. */
  peer: string | null;
  interfaceIndex: number | null;
  transport: string | null;
  ipProtocol: number | null;
  /** How many distinct addresses and ports the probes reached, and whether each count is estimated. */
  targetAddresses: number;
  targetAddressesEstimated: boolean;
  targetPorts: number | null;
  targetPortsEstimated: boolean;
  /** The first addresses and ports reached, at most `MAX_ADDRESS_SAMPLE` and `MAX_PORT_SAMPLE`. */
  addressSample: string[];
  portSample: number[];
  /** The probes folded in the interval, and of them those refused and unanswered. */
  probes: number;
  refused: number;
  unanswered: number;
  /** Outbound, the owner of the host's end, where found. */
  pid: number | null;
  process: string | null;
  userId: string | null;
  userName: string | null;
  unit: string | null;
}

/**
 * How many of one kind of thing a node's anchor turned away over a minute
 * (`anchor.refused`): by stage, reason, source, peer and destination, each
 * null where the place that refused it did not know it (anchor's
 * docs/observe.md, "Refusals"). A stage's overflow row names only its stage.
 */
export interface Refusal {
  nodeId: string;
  /** Where it was refused: `knock`, `gate`, `handshake`, `introduction` … */
  stage: string;
  /** That stage's own name for why. */
  reason: string | null;
  /** The address it came from: the underlay's, the sending member's overlay address at the translator, or the packet's own at the switch. */
  sourceAddress: string | null;
  /** The anchor it came from or was for. */
  peer: string | null;
  /** What it was for: an overlay address and port, an IPv4 address, what an order asked for. */
  destination: string | null;
  /** Policy and JIT attribution (`anchor.refused.{rule_id,grant_id}`). */
  ruleId: string | null;
  grantId: string | null;
  /** First-seen bounded forensic summary (`anchor.refused.probe_detail`, <= 128 B). */
  probeDetail: string | null;
  /** First-seen bounded sanitized attacker payload (`anchor.refused.payload_sample`, <= 512 B). */
  payloadSample: string | null;
  overflow: boolean;
  count: number;
  start: Date;
  end: Date;
}

export const PROBE_DIRECTIONS = ['inbound', 'outbound'] as const;
export type ProbeDirection = (typeof PROBE_DIRECTIONS)[number];

/** What anchor samples of a summary's targets (internal/observe, its probe table). */
export const MAX_ADDRESS_SAMPLE = 16;
export const MAX_PORT_SAMPLE = 32;

const P = 'anchor.observed_flow.';

/** The host's part in a flow, as a record is stored with it. */
export const OBSERVED_ROLES = [
  'client',
  'server',
  'forwarded',
  'unknown',
] as const;
export type ObservedRole = (typeof OBSERVED_ROLES)[number];

const ROLES = new Set<string>(OBSERVED_ROLES);
const KEY_EXCHANGES = new Set([
  'pqc',
  'hybrid',
  'classical',
  'none',
  'resumed',
  'unknown',
]);

/**
 * The most a string may hold, in UTF-8 bytes, and the most entries of a list.
 *
 * Some of these strings are chosen by whoever talks to an observed host, not
 * by the host: anchor copies a TLS client's server name from its ClientHello,
 * unchecked and up to about 16 KB, into `server.address` and
 * `tls.client.server_name`. So every string is cleaned (`clean`) and cut in
 * bytes, and the columns of a row's shape far shorter than the rest: together
 * they form one unique-index entry, which btree refuses past 2704 bytes, and
 * one refused row would otherwise fail the statement for the whole batch. A
 * DNS name is at most 253 bytes, and a process name far less.
 */
const MAX_TEXT = 1024;
const MAX_NAME = 255;
const MAX_SHAPE = 128;
/** Bounded refusal forensic fields (`anchor.refused.{probe_detail,payload_sample}`). */
export const MAX_PROBE_DETAIL = 128;
export const MAX_PAYLOAD_SAMPLE = 512;
/** The most relays an overlay record's path is kept with. */
const MAX_LIST = 128;
/**
 * The most entries kept of a list a client offered, the first of a longer
 * one: its cipher suites, groups, key shares, signature schemes, ALPN
 * protocols and SSH key exchanges. A browser offers about twenty suites, and a
 * ClientHello can carry thousands of groups, which the collector cuts to the
 * same number (collector/config.yaml, `transform/records`; otlp.budget.spec.ts
 * holds the two together).
 */
export const MAX_OFFERED = 64;

/**
 * The lists the collector cuts, by the attribute anchor writes. For each it
 * cuts, it writes the list's length first, under `OFFERED_COUNT` and the
 * list's key (collector/config.yaml, `transform/records`).
 */
export const OFFERED_LISTS = [
  'tls.client.supported_ciphers',
  `${P}tls.supported_groups`,
  `${P}tls.key_share_groups`,
  `${P}tls.signature_schemes`,
  `${P}tls.alpn`,
  `${P}ssh.client_kex`,
] as const;
/** Guardian's own prefix for a cut list's length: anchor writes nothing under it. */
export const OFFERED_COUNT = 'guardian.offered.';

/**
 * The handshake facts kept as evidence, by the name the detail sheet shows:
 * the attribute's own, less anchor's `anchor.observed_flow.` prefix.
 */
export const EVIDENCE = [
  'network.protocol.name',
  `${P}payload`,
  `${P}incomplete`,
  `${P}joined`,
  'tls.protocol.name',
  'tls.protocol.version',
  'tls.cipher',
  'tls.curve',
  'tls.client.server_name',
  'tls.resumed',
  `${P}tls.supported_groups`,
  `${P}tls.key_share_groups`,
  `${P}tls.signature_schemes`,
  `${P}tls.alpn`,
  `${P}tls.ech`,
  `${P}tls.certificate.public_key`,
  `${P}tls.certificate.key_bits`,
  `${P}tls.certificate.signature`,
  `${P}quic.version`,
  `${P}ssh.kex`,
  `${P}ssh.host_key`,
  `${P}ssh.cipher`,
  `${P}ssh.client_software`,
  `${P}ssh.server_software`,
  `${P}ssh.client_kex`,
] as const;

/**
 * Every observed flow, probe summary and refusal in a request. Throws 400 only
 * for a body that is not an `ExportLogsServiceRequest` at all.
 */
export function observedFlows(body: unknown): Batch {
  if (!isObject(body) || !Array.isArray(body.resourceLogs)) {
    throw new BadRequestException(
      'Expected an OTLP ExportLogsServiceRequest: {"resourceLogs": [...]}',
    );
  }

  const flows: ObservedFlow[] = [];
  const probes: ObservedProbe[] = [];
  const refusals: Refusal[] = [];
  const dataOps: DataOp[] = [];
  let skipped = 0;

  for (const resourceLogs of body.resourceLogs) {
    if (!isObject(resourceLogs)) continue;
    const resource = attributes(
      isObject(resourceLogs.resource) ? resourceLogs.resource.attributes : [],
    );
    const scopes = Array.isArray(resourceLogs.scopeLogs)
      ? resourceLogs.scopeLogs
      : [];

    for (const scope of scopes) {
      if (!isObject(scope) || !Array.isArray(scope.logRecords)) continue;

      for (const record of scope.logRecords) {
        if (!isObject(record)) {
          skipped += 1;
          continue;
        }
        // What a record is, by the id its kind carries.
        const a = attributes(record.attributes);
        const flow = a.has(`${P}id`) ? observedFlow(resource, record, a) : null;
        const probe = a.has(`${Q}id`)
          ? observedProbe(resource, record, a)
          : null;
        const refusal = a.has(`${R}stage`)
          ? refused(resource, record, a)
          : null;
        const op = a.has(`${D}op`) ? dataOp(resource, record, a) : null;
        if (flow) flows.push(flow);
        else if (probe) probes.push(probe);
        else if (refusal) refusals.push(refusal);
        else if (op) dataOps.push(op);
        else skipped += 1;
      }
    }
  }

  return { flows, probes, refusals, dataOps, skipped };
}

const D = 'anchor.data.';

/** One `anchor.data_op` record, or null when missing nodeId, op, outcome, or timestamp. */
function dataOp(
  resource: Map<string, Value>,
  record: Record<string, unknown>,
  a: Map<string, Value>,
): DataOp | null {
  const text = (key: string, bytes = MAX_TEXT) => bounded(a.get(key), bytes);
  const nodeId = bounded(resource.get('guardian_node'), MAX_SHAPE);
  const op = text(`${D}op`, MAX_SHAPE);
  const outcomeVal = text(`${D}outcome`, MAX_SHAPE);
  const observedAt = nanos(record.timeUnixNano);
  if (!nodeId || !op || !outcomeVal || !observedAt) return null;

  const rawBytes = integer(a.get(`${D}bytes`));
  const bytes = rawBytes !== null && rawBytes >= 0 ? rawBytes : 0;

  const rawLatency = a.get(`${D}latency_ms`);
  let latencyMs: number | null = null;
  if (
    typeof rawLatency === 'number' &&
    Number.isFinite(rawLatency) &&
    rawLatency >= 0
  ) {
    latencyMs = rawLatency;
  } else if (typeof rawLatency === 'bigint' && rawLatency >= 0n) {
    const asNum = integer(rawLatency);
    if (asNum !== null) latencyMs = asNum;
  }

  const rawShard = integer(a.get(`${D}shard_index`));
  const shardIndex =
    rawShard !== null && rawShard >= 0 && rawShard <= 2_147_483_647
      ? rawShard
      : null;

  const callerAnchorId = text(`${D}caller_anchor_id`, MAX_SHAPE);
  const callerRealmPath = text(`${D}caller_realm_path`, MAX_TEXT);
  const bucket = text(`${D}bucket`, MAX_SHAPE);
  const objectId = text(`${D}object_id`, MAX_TEXT);
  const manifestVersion = text(`${D}manifest_version`, MAX_SHAPE);
  const ruleId = text(`${D}rule_id`, MAX_SHAPE);
  const grantId = text(`${D}grant_id`, MAX_SHAPE);
  const pqcSuite = text(`${D}pqc_suite`, MAX_SHAPE);

  const timeKey =
    typeof record.timeUnixNano === 'string' ||
    typeof record.timeUnixNano === 'number' ||
    typeof record.timeUnixNano === 'bigint'
      ? String(record.timeUnixNano)
      : String(observedAt.getTime());

  const dedupeKey = createHash('sha256')
    .update(
      JSON.stringify([
        nodeId,
        timeKey,
        op,
        outcomeVal,
        callerAnchorId ?? '',
        bucket ?? '',
        objectId ?? '',
        manifestVersion ?? '',
        shardIndex ?? -1,
        bytes,
        ruleId ?? '',
        grantId ?? '',
      ]),
    )
    .digest('hex');

  return {
    nodeId,
    op,
    outcome: outcomeVal,
    bytes,
    latencyMs,
    callerAnchorId,
    callerRealmPath,
    bucket,
    objectId,
    manifestVersion,
    shardIndex,
    ruleId,
    grantId,
    pqcSuite,
    observedAt,
    dedupeKey,
  };
}

const R = 'anchor.refused.';

/** One minute's refusals of one key, or null when it is not a whole record. */
function refused(
  resource: Map<string, Value>,
  record: Record<string, unknown>,
  a: Map<string, Value>,
): Refusal | null {
  const text = (key: string) => bounded(a.get(key), MAX_SHAPE);
  const nodeId = bounded(resource.get('guardian_node'), MAX_SHAPE);
  const stage = text(`${R}stage`);
  const n = integer(a.get(`${R}count`));
  if (!nodeId || !stage || n === null || n < 0) return null;
  const end =
    nanos(a.get(`${R}end_time_unix_nano`)) ?? nanos(record.timeUnixNano);
  if (!end) return null;
  const start = nanos(a.get(`${R}start_time_unix_nano`)) ?? end;
  return {
    nodeId,
    stage,
    reason: text(`${R}reason`),
    sourceAddress: address(text(`${R}source.address`)),
    peer: text('anchor.peer'),
    destination: text(`${R}destination`),
    ruleId: text(`${R}rule_id`),
    grantId: text(`${R}grant_id`),
    probeDetail: bounded(a.get(`${R}probe_detail`), MAX_PROBE_DETAIL),
    payloadSample: bounded(a.get(`${R}payload_sample`), MAX_PAYLOAD_SAMPLE),
    overflow: a.get(`${R}overflow`) === true,
    count: n,
    start: start <= end ? start : end,
    end,
  };
}

const Q = 'anchor.observed_probe.';
const DIRECTIONS = new Set<string>(PROBE_DIRECTIONS);

/** One probe summary, or null when it is not a whole one. */
function observedProbe(
  resource: Map<string, Value>,
  record: Record<string, unknown>,
  a: Map<string, Value>,
): ObservedProbe | null {
  const text = (key: string, bytes = MAX_SHAPE) => bounded(a.get(key), bytes);
  const int = (key: string) => integer(a.get(key));
  const ranged = (key: string, max: number) => {
    const n = int(key);
    return n !== null && n >= 0 && n <= max ? n : null;
  };

  const nodeId = bounded(resource.get('guardian_node'), MAX_SHAPE);
  const probeId = recordId(a.get(`${Q}id`));
  const direction = text(`${Q}direction`);
  const source = text(`${Q}source`);
  if (
    !nodeId ||
    probeId === null ||
    direction === null ||
    !DIRECTIONS.has(direction) ||
    (source !== 'interfaces' && source !== 'overlay')
  ) {
    return null;
  }
  const end =
    nanos(a.get(`${Q}end_time_unix_nano`)) ?? nanos(record.timeUnixNano);
  if (!end) return null;
  const start = nanos(a.get(`${Q}start_time_unix_nano`)) ?? end;
  const addresses = a.get(`${Q}targets.address_sample`);
  const ports = a.get(`${Q}targets.port_sample`);

  return {
    nodeId,
    probeId,
    endReason: text(`${Q}end_reason`) ?? 'unknown',
    start: start <= end ? start : end,
    end,
    direction: direction as ProbeDirection,
    overflow: a.get(`${Q}overflow`) === true,
    source,
    prober: address(text(`${Q}prober`)),
    peer: text('anchor.peer'),
    interfaceIndex: ranged(`${Q}interface`, 2 ** 32 - 1),
    transport: text('network.transport'),
    ipProtocol: ranged(`${Q}ip_protocol`, 255),
    targetAddresses: count(int(`${Q}targets.addresses`)),
    targetAddressesEstimated: a.get(`${Q}targets.addresses_estimated`) === true,
    targetPorts: ranged(`${Q}targets.ports`, Number.MAX_SAFE_INTEGER),
    targetPortsEstimated: a.get(`${Q}targets.ports_estimated`) === true,
    addressSample: Array.isArray(addresses)
      ? addresses.slice(0, MAX_ADDRESS_SAMPLE).flatMap((v) => {
          const ip =
            typeof v === 'string' ? address(clean(v, MAX_SHAPE)) : null;
          return ip ? [ip] : [];
        })
      : [],
    portSample: Array.isArray(ports)
      ? ports.slice(0, MAX_PORT_SAMPLE).flatMap((v) => {
          const n = integer(v);
          return n !== null && n >= 0 && n <= 65_535 ? [n] : [];
        })
      : [],
    probes: count(int(`${Q}flows`)),
    refused: count(int(`${Q}refused`)),
    unanswered: count(int(`${Q}unanswered`)),
    pid: ranged('process.pid', 2 ** 32 - 1),
    process: text('process.executable.name', MAX_NAME),
    userId: text('user.id'),
    userName: text('user.name', MAX_NAME),
    unit: text(`${Q}unit`, MAX_TEXT),
  };
}

/** One record, or null when it is not a whole observed flow. */
function observedFlow(
  resource: Map<string, Value>,
  record: Record<string, unknown>,
  a: Map<string, Value>,
): ObservedFlow | null {
  // In a row's shape, so short (MAX_SHAPE); the rest, MAX_TEXT.
  const text = (key: string, bytes = MAX_SHAPE) => bounded(a.get(key), bytes);
  const int = (key: string) => integer(a.get(key));

  const nodeId = bounded(resource.get('guardian_node'), MAX_SHAPE);
  const flowId = recordId(a.get(`${P}id`));
  const source = text(`${P}source`);
  const server = text('server.address', MAX_NAME);
  const serverPort = int('server.port');
  const transport = text('network.transport');
  const keyExchange = text(`${P}key_exchange`);

  if (
    !nodeId ||
    flowId === null ||
    (source !== 'interfaces' && source !== 'overlay') ||
    !server ||
    serverPort === null ||
    serverPort < 0 ||
    serverPort > 65_535 ||
    !transport ||
    !keyExchange
  ) {
    return null;
  }

  const recordTime = nanos(record.timeUnixNano);
  const end = nanos(a.get(`${P}end_time_unix_nano`)) ?? recordTime;
  if (!end) return null;
  const start = nanos(a.get(`${P}start_time_unix_nano`)) ?? end;
  const role = text(`${P}role`) ?? 'unknown';

  return {
    nodeId,
    flowId,
    endReason: text(`${P}end_reason`, MAX_TEXT) ?? 'unknown',
    start: start <= end ? start : end,
    end,
    source,
    role: (ROLES.has(role) ? role : 'unknown') as ObservedRole,
    server,
    serverPort,
    transport,
    protocol: text(`${P}protocol`),
    application: text('process.executable.name', MAX_NAME),
    keyExchange: KEY_EXCHANGES.has(keyExchange) ? keyExchange : 'unknown',
    group: text(`${P}group`),
    standing: text(`${P}standing`, MAX_TEXT),
    lagging: text(`${P}lagging`),
    clientOfferedPq: a.get(`${P}client_offered_pq`) === true,
    authentication: text(`${P}authentication`, MAX_TEXT),
    tlsVersion: text('tls.protocol.version'),
    cipher: text('tls.cipher'),
    peer: text('anchor.peer', MAX_TEXT),
    unit: text(`${P}unit`, MAX_TEXT),
    bytesToServer: count(int(`${P}to_server.bytes`)),
    bytesToClient: count(int(`${P}to_client.bytes`)),
    packetsToServer: count(int(`${P}to_server.packets`)),
    packetsToClient: count(int(`${P}to_client.packets`)),
    evidence: evidence(a),
    record: recordDetail(a, text, int),
  };
}

function recordDetail(
  a: Map<string, Value>,
  text: (key: string, bytes?: number) => string | null,
  int: (key: string) => number | null,
): RecordDetail {
  const ranged = (key: string, max: number) => {
    const n = int(key);
    return n !== null && n >= 0 && n <= max ? n : null;
  };
  const relays = a.get(`${P}relays`);
  const offered = a.get('tls.client.supported_ciphers');
  return {
    networkType: text('network.type'),
    ipProtocol: ranged(`${P}ip_protocol`, 255),
    clientAddress: address(text('client.address')),
    clientPort: ranged('client.port', 65_535),
    interfaceIndex: ranged(`${P}interface`, 2 ** 32 - 1),
    serverIp: address(text(`${P}server.ip`)),
    serverName: text('tls.client.server_name', MAX_NAME),
    appProtocol: text('network.protocol.name'),
    payload: text(`${P}payload`),
    joined: a.get(`${P}joined`) === true,
    incomplete: a.get(`${P}incomplete`) === true,
    pid: ranged('process.pid', 2 ** 32 - 1),
    userId: text('user.id'),
    userName: text('user.name', MAX_NAME),
    relays: Array.isArray(relays)
      ? relays
          .filter((v): v is string => typeof v === 'string')
          .slice(0, MAX_LIST)
          .map((v) => clean(v, MAX_SHAPE))
      : null,
    clientIpv4: address(text(`${P}client.ipv4`)),
    serverIpv4: address(text(`${P}server.ipv4`)),
    espClientSpi: ranged(`${P}esp.client_spi`, 2 ** 32 - 1),
    espServerSpi: ranged(`${P}esp.server_spi`, 2 ** 32 - 1),
    offeredCiphers: Array.isArray(offered)
      ? offered
          .filter((v): v is string => typeof v === 'string')
          .slice(0, MAX_OFFERED)
          .map((v) => clean(v, MAX_SHAPE))
      : null,
    offered: offeredCounts(a),
    outcome: outcome(text(`${P}outcome`)),
    icmpError: text(`${P}icmp_error`),
    tcpFlagsToServer: tcpFlags(a.get(`${P}tcp.flags_to_server`)),
    tcpFlagsToClient: tcpFlags(a.get(`${P}tcp.flags_to_client`)),
    ruleId: text(`${P}rule_id`),
    grantId: text(`${P}grant_id`),
    jitElevated: a.get(`${P}jit_elevated`) === true,
  };
}

const outcome = (v: string | null): Outcome | null =>
  v === null ? null : OUTCOME_SET.has(v) ? (v as Outcome) : 'unknown';

/**
 * Each count the collector wrote of a list it cut, as a non-negative integer,
 * by the name the store keeps the list under (`EVIDENCE`'s, less anchor's
 * prefix) and `.offered`. Anything else under guardian's prefix is not read.
 */
function offeredCounts(a: Map<string, Value>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of OFFERED_LISTS) {
    const n = integer(a.get(`${OFFERED_COUNT}${key}`));
    if (n === null || n < 0) continue;
    const name = key.startsWith(P) ? key.slice(P.length) : key;
    out[`${name}.offered`] = n;
  }
  return out;
}

function evidence(
  a: Map<string, Value>,
): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const key of EVIDENCE) {
    const value = a.get(key);
    const name = key.startsWith(P) ? key.slice(P.length) : key;
    if (typeof value === 'string' || typeof value === 'boolean') {
      out[name] = typeof value === 'string' ? clean(value, MAX_TEXT) : value;
    } else if (typeof value === 'bigint' || typeof value === 'number') {
      const n = integer(value);
      if (n !== null) out[name] = n;
    } else if (Array.isArray(value)) {
      out[name] = value
        .filter((v): v is string => typeof v === 'string')
        .slice(0, MAX_OFFERED)
        .map((v) => clean(v, MAX_TEXT));
    }
  }
  return out;
}

/** A `KeyValue` list as a map; a key seen twice keeps its last value. */
export function attributes(list: unknown): Map<string, Value> {
  const out = new Map<string, Value>();
  if (!Array.isArray(list)) return out;
  for (const kv of list) {
    if (!isObject(kv) || typeof kv.key !== 'string') continue;
    const value = anyValue(kv.value);
    if (value !== undefined) out.set(kv.key, value);
  }
  return out;
}

/** One `AnyValue`, or undefined for one that carries nothing read here. */
export function anyValue(v: unknown): Value | undefined {
  if (!isObject(v)) return undefined;
  if (typeof v.stringValue === 'string') return v.stringValue;
  if (typeof v.boolValue === 'boolean') return v.boolValue;
  if ('intValue' in v) return int64(v.intValue);
  if (typeof v.doubleValue === 'number') return v.doubleValue;
  if (isObject(v.arrayValue)) {
    const values = Array.isArray(v.arrayValue.values)
      ? v.arrayValue.values
      : [];
    return values.map(anyValue).filter((x): x is Value => x !== undefined);
  }
  // An empty array is `{"arrayValue": {}}` in protobuf's JSON, which the
  // branch above takes; an AnyValue with nothing set is no value.
  return undefined;
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/**
 * An int64 as OTLP's JSON writes it: a decimal string, or a number. anchor
 * writes its uint64 flow id as one, so a large id is negative; past int64's
 * range is no int64 at all, as the collector would have said first.
 */
function int64(v: unknown): bigint | undefined {
  const n =
    typeof v === 'string' && /^-?\d{1,20}$/.test(v)
      ? BigInt(v)
      : typeof v === 'number' && Number.isSafeInteger(v)
        ? BigInt(v)
        : undefined;
  return n !== undefined && n >= INT64_MIN && n <= INT64_MAX ? n : undefined;
}

/**
 * A record's id as its decimal string: an int64, or a double that is a safe
 * integer. A fraction is no id, nor a double at or past 2^53, which need not
 * be the number its sender wrote.
 */
function recordId(v: Value | undefined): string | null {
  if (typeof v === 'bigint') return String(v);
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  return null;
}

/** A value as a safe integer, or null. */
function integer(v: Value | undefined): number | null {
  if (typeof v === 'bigint') {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) &&
      v <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(v)
      : null;
  }
  if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
  return null;
}

/**
 * An IP address as Postgres's inet takes one: without an IPv6 zone (Go's
 * `netip.Addr` writes `fe80::1%eth0`), and null for anything that is not one.
 */
function address(v: string | null): string | null {
  const bare = v?.split('%')[0] ?? '';
  return isIP(bare) ? bare : null;
}

/** A counter: never negative, absent as zero. */
const count = (n: number | null): number => (n !== null && n > 0 ? n : 0);

/** A string, cleaned and cut to `bytes`, or null where nothing is left. */
function bounded(v: Value | undefined, bytes: number): string | null {
  const s = typeof v === 'string' ? clean(v, bytes) : '';
  return s.length > 0 ? s : null;
}

/**
 * A string as Postgres will store it, whatever the sender put in it: no
 * control characters (text refuses NUL, and jsonb its escape), no half of a
 * surrogate pair (jsonb refuses one), and at most `bytes` of UTF-8, cut
 * between characters rather than inside one.
 */
export function clean(v: string, bytes: number): string {
  let out = '';
  let used = 0;
  // By code point: a well-formed pair comes as one, a lone half as itself.
  for (const ch of v) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (used + n > bytes) break;
    out += ch;
    used += n;
  }
  return out;
}

/** Nanoseconds since the epoch, as a `fixed64` string or an int attribute. */
function nanos(v: unknown): Date | null {
  const n =
    typeof v === 'bigint'
      ? v
      : typeof v === 'string' && /^\d{1,20}$/.test(v)
        ? BigInt(v)
        : typeof v === 'number' && Number.isSafeInteger(v)
          ? BigInt(v)
          : null;
  if (n === null || n <= 0n) return null;
  return new Date(Number(n / 1_000_000n));
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
