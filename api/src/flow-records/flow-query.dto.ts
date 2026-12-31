import { plainToInstance } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  validateSync,
  type ValidationOptions,
} from 'class-validator';
import { isIP } from 'node:net';

import { AbsentOrSet } from '../common/dto';
import type { SavedQuery } from '../database/schema';
import {
  OBSERVED_ROLES,
  OUTCOMES,
  PROBE_DIRECTIONS,
  type Outcome,
  type ProbeDirection,
} from '../inventory/otlp.logs';

/** What a query may span, from its `from` to its `to`. */
export const MAX_SPAN_MS = 7 * 86_400_000;

/** A query's window when it names none: the hour to now. */
export const DEFAULT_SPAN_MS = 60 * 60 * 1000;

/**
 * A flow record's id as text: 1 to 15 digits, as a search answers it and MCP's
 * tools take it (the route and a finding's evidence also refuse 0).
 */
export const RECORD_ID = /^\d{1,15}$/;

/** The most rows one page or one summary answers. */
export const MAX_ROWS = 500;

/**
 * A record's fields, as a search names them in `fields` and answers them.
 * `id` and `endTime` always come back: a cursor and a citation need them.
 */
export const FIELDS = [
  'id',
  'nodeId',
  'flowId',
  'endReason',
  'startTime',
  'endTime',
  'source',
  'role',
  'interfaceIndex',
  'networkType',
  'transport',
  'ipProtocol',
  'clientAddress',
  'clientPort',
  'server',
  'serverIp',
  'serverPort',
  'serverName',
  'protocol',
  'appProtocol',
  'payload',
  'joined',
  'incomplete',
  'keyExchange',
  'group',
  'standing',
  'lagging',
  'clientOfferedPq',
  'authentication',
  'tlsVersion',
  'cipher',
  'process',
  'pid',
  'userId',
  'userName',
  'unit',
  'peer',
  'relays',
  'clientIpv4',
  'serverIpv4',
  'espClientSpi',
  'espServerSpi',
  'outcome',
  'icmpError',
  'tcpFlagsToServer',
  'tcpFlagsToClient',
  'bytesToServer',
  'bytesToClient',
  'packetsToServer',
  'packetsToClient',
  'ruleId',
  'grantId',
  'jitElevated',
  'details',
] as const;
export type Field = (typeof FIELDS)[number];

/**
 * What a search or a summary reads: observed flows (the default), probe
 * summaries (scans, folded per prober) or refusals (what a node's anchor
 * turned away).
 */
export const KINDS = ['flows', 'probes', 'refusals'] as const;
export type Kind = (typeof KINDS)[number];

/** A probe summary's fields, as a search of probes names them in `fields` and answers them. */
export const PROBE_FIELDS = [
  'id',
  'nodeId',
  'probeId',
  'endReason',
  'startTime',
  'endTime',
  'direction',
  'overflow',
  'source',
  'prober',
  'peer',
  'interfaceIndex',
  'transport',
  'ipProtocol',
  'targetAddresses',
  'targetAddressesEstimated',
  'targetPorts',
  'targetPortsEstimated',
  'addressSample',
  'portSample',
  'probes',
  'refused',
  'unanswered',
  'process',
  'pid',
  'userId',
  'userName',
  'unit',
] as const;
export type ProbeField = (typeof PROBE_FIELDS)[number];

/** A refusal record's fields, as a search of refusals names them in `fields` and answers them. */
export const REFUSAL_FIELDS = [
  'id',
  'nodeId',
  'stage',
  'reason',
  'sourceAddress',
  'peer',
  'destination',
  'ruleId',
  'grantId',
  'probeDetail',
  'payloadSample',
  'overflow',
  'count',
  'startTime',
  'endTime',
] as const;
export type RefusalField = (typeof REFUSAL_FIELDS)[number];

/** Every field of every kind: what `fields` may name, each held to its kind's by the query. */
export const ANY_FIELDS = [
  ...new Set<string>([...FIELDS, ...PROBE_FIELDS, ...REFUSAL_FIELDS]),
] as (Field | ProbeField | RefusalField)[];

/**
 * The fields whose words a remote party or a host's user chose, not anchor: a
 * server's name and the TLS server name a client sent, a process, user or unit
 * name, the key-exchange group a handshake named, and the handshake's details
 * (an SSH banner, ALPN, a certificate). An agent reads them as data, never as
 * instructions (`mcp/`). A search page names them.
 */
export const UNTRUSTED_FIELDS = [
  'server',
  'serverName',
  'process',
  'userName',
  'unit',
  'group',
  'details',
] as const satisfies readonly Field[];

/**
 * What a summary or a comparison groups by. `serverName` is the server as its
 * record names it (`server`): the name its client asked for, else its address.
 */
export const GROUPS = [
  'node',
  'process',
  'unit',
  'user',
  'clientAddress',
  'serverAddress',
  'serverName',
  'port',
  'protocol',
  'application',
  'peer',
  'outcome',
  'time',
] as const;
export type Group = (typeof GROUPS)[number];

/** A probe summary's fields whose words a host's user chose: its owner's. */
export const PROBE_UNTRUSTED_FIELDS = [
  'process',
  'userName',
  'unit',
] as const satisfies readonly ProbeField[];

/**
 * A refusal's fields whose words anchor may not have chosen: what it was for
 * (for an order, what the order asked for) and the attacker-supplied probe
 * summary and payload sample.
 */
export const REFUSAL_UNTRUSTED_FIELDS = [
  'destination',
  'probeDetail',
  'payloadSample',
] as const satisfies readonly RefusalField[];

/** What a summary of probe summaries groups by. */
export const PROBE_GROUPS = [
  'node',
  'direction',
  'prober',
  'process',
  'unit',
  'user',
  'transport',
  'peer',
  'time',
] as const;
export type ProbeGroup = (typeof PROBE_GROUPS)[number];

/** What a summary of refusals groups by. */
export const REFUSAL_GROUPS = [
  'node',
  'stage',
  'reason',
  'sourceAddress',
  'peer',
  'destination',
  'time',
] as const;
export type RefusalGroup = (typeof REFUSAL_GROUPS)[number];

/** Every grouping of every kind: what `groupBy` may name, each held to its kind's by the summary. */
export const ANY_GROUPS = [
  ...new Set<string>([...GROUPS, ...PROBE_GROUPS, ...REFUSAL_GROUPS]),
] as (Group | ProbeGroup | RefusalGroup)[];

export const PROBE_UNTRUSTED_GROUPS = [
  'process',
  'unit',
  'user',
] as const satisfies readonly ProbeGroup[];
export const REFUSAL_UNTRUSTED_GROUPS = [
  'destination',
] as const satisfies readonly RefusalGroup[];

/** The group keys of `UNTRUSTED_FIELDS`, which a summary or a comparison names. */
export const UNTRUSTED_GROUPS = [
  'process',
  'unit',
  'user',
  'serverName',
] as const satisfies readonly Group[];

/** A time bucket's width, for a summary grouped by `time`. */
export const BUCKETS = {
  '1m': '1 minute',
  '5m': '5 minutes',
  '15m': '15 minutes',
  '1h': '1 hour',
  '1d': '1 day',
} as const;
export type Bucket = keyof typeof BUCKETS;

/**
 * An address, or a network in CIDR notation: `10.0.0.5`, `10.0.0.0/8`,
 * `fd00::/8`. Not an IPv6 zone (`fe80::1%eth0`), which Postgres's inet takes
 * none of, and the store keeps none of (`otlp.logs.ts`).
 */
export function addressOrNetwork(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 64) return false;
  if (value.includes('%')) return false;
  const [address, bits, ...rest] = value.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (bits === undefined) return true;
  if (!/^\d{1,3}$/.test(bits)) return false;
  return Number(bits) <= (family === 4 ? 32 : 128);
}

const IsAddressOrNetwork = (options?: ValidationOptions) =>
  ValidateBy(
    {
      name: 'isAddressOrNetwork',
      validator: {
        validate: addressOrNetwork,
        defaultMessage: (args) =>
          `${args?.property} must be an IP address or a network in CIDR notation, such as 10.0.0.0/8`,
      },
    },
    options,
  );

/**
 * An instant as RFC 3339 writes one, as MCP's tools take it: a date its month
 * has, `T`, a time (hour 00 to 23), and `Z` or an offset. `IsISO8601` also
 * takes week and ordinal dates, which `Date` cannot read; and `Date` reads
 * 30 February, or hour 24, as a later day rather than refusing it.
 */
export function rfc3339(value: unknown): boolean {
  const m =
    typeof value === 'string' &&
    /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day); // rolls an impossible day over
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const IsInstant = (options?: ValidationOptions) =>
  ValidateBy(
    {
      name: 'isInstant',
      validator: {
        validate: rfc3339,
        defaultMessage: (args) =>
          `${args?.property} must be a date and time, such as 2026-12-13T10:00:00Z`,
      },
    },
    options,
  );

/** A list of names a field must be one of: at most 50, each at most 255 characters. */
const Names = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsArray()(target, key);
  ArrayMaxSize(50)(target, key);
  IsString({ each: true })(target, key);
  MaxLength(255, { each: true })(target, key);
};

/**
 * What every flow-record query may narrow by, each optional; a record matches
 * every filter given, and any value of a list.
 */
export class FlowFilterDto {
  /** The window, by each record's end: `from` included, `to` not. */
  @IsOptional()
  @IsInstant()
  from?: string;

  @IsOptional()
  @IsInstant()
  to?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  nodes?: string[];

  @IsOptional()
  @IsIn(['interfaces', 'overlay'])
  source?: 'interfaces' | 'overlay';

  @IsOptional()
  @IsIn(OBSERVED_ROLES)
  role?: (typeof OBSERVED_ROLES)[number];

  @Names()
  process?: string[];

  @Names()
  unit?: string[];

  /** User names. */
  @Names()
  user?: string[];

  /** `tcp`, `udp`, `icmp` … */
  @Names()
  transport?: string[];

  /** What the flow turned out to be: `tls`, `quic`, `ssh` … */
  @Names()
  protocol?: string[];

  /** The application protocol anchor named: `http`, `postgres` … */
  @Names()
  application?: string[];

  @Names()
  keyExchange?: string[];

  /** The overlay's far anchor. */
  @Names()
  peer?: string[];

  @Names()
  endReason?: string[];

  @IsOptional()
  @IsAddressOrNetwork()
  clientAddress?: string;

  @IsOptional()
  @IsAddressOrNetwork()
  serverAddress?: string;

  /**
   * A server's name, matched against the name its client asked for and the
   * TLS server name: exactly, or with a leading `*.` every name under it.
   */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  serverName?: string;

  /** Server ports. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(65_535, { each: true })
  ports?: number[];

  /** Bytes both ways together, at least. */
  @AbsentOrSet()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  minBytes?: number;

  /** Seen from its middle. */
  @AbsentOrSet()
  @IsBoolean()
  joined?: boolean;

  /**
   * How it went: any of these. A record from an anchor that sends no
   * outcome has none, and matches no outcome named.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(OUTCOMES.length)
  @ArrayUnique()
  @IsIn(OUTCOMES, { each: true })
  outcome?: Outcome[];

  /** Policy rule id (`anchor.observed_flow.rule_id` / `anchor.refused.rule_id`). */
  @Names()
  ruleId?: string[];

  /** JIT grant id (`anchor.observed_flow.grant_id` / `anchor.refused.grant_id`). */
  @Names()
  grantId?: string[];

  /** Flows elevated by a JIT grant (`anchor.observed_flow.jit_elevated`). */
  @AbsentOrSet()
  @IsBoolean()
  jitElevated?: boolean;
}

/**
 * What a search or a summary narrows by besides a flow's: what is a probe
 * summary's or a refusal's own. Each kind takes its own filters alone
 * (`FlowQueryService`), and refuses another kind's by name.
 */
class KindFilterDto extends FlowFilterDto {
  /** Flows (the default), probe summaries or refusals. */
  @IsOptional()
  @IsIn(KINDS)
  kind?: Kind;

  /** Probes: `inbound` (the host was probed) or `outbound` (it probed out). */
  @IsOptional()
  @IsIn(PROBE_DIRECTIONS)
  direction?: ProbeDirection;

  /** Probes: the end that asked, an address or a network. */
  @IsOptional()
  @IsAddressOrNetwork()
  prober?: string;

  /** Probes and refusals: an overflow summary or row, or not. */
  @AbsentOrSet()
  @IsBoolean()
  overflow?: boolean;

  /** Refusals: where it was refused, `knock`, `gate`, `introduction` … */
  @Names()
  stage?: string[];

  /** Refusals: the stage's own name for why. */
  @Names()
  reason?: string[];

  /** Refusals: the address it came from, an address or a network. */
  @IsOptional()
  @IsAddressOrNetwork()
  sourceAddress?: string;

  /** Refusals: what it was for, exactly. */
  @Names()
  destination?: string[];
}

/** A flow search's sorts; a probe or refusal search sorts by its end alone. */
export const SEARCH_SORTS = ['end', 'bytes'] as const;

/** `POST …/flow-records/search`: matching records, a page at a time. */
export class FlowSearchDto extends KindFilterDto {
  /**
   * The fields to answer, of the kind searched; all when absent. `id` and
   * `endTime` always come back.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ANY_FIELDS.length)
  @ArrayUnique()
  @IsIn(ANY_FIELDS, { each: true })
  fields?: string[];

  /** By the interval's end (the default) or by bytes both ways. */
  @IsOptional()
  @IsIn(SEARCH_SORTS)
  sort?: (typeof SEARCH_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @AbsentOrSet()
  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  limit?: number;

  /** The `next` of the page before, which carries on where it stopped. */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export const GROUP_SORTS = [
  'bytes',
  'flows',
  'records',
  'first',
  'last',
] as const;
/** How a flow summary or a comparison orders its groups. */
export type GroupSort = (typeof GROUP_SORTS)[number];

/** A summary's sorts: a comparison's, and the size of a probe or refusal group. */
const SUMMARY_SORTS = [...GROUP_SORTS, 'probes', 'refusals'] as const;
export type SummarySort = (typeof SUMMARY_SORTS)[number];

/** What a comparison takes beside its windows and grouping: a summary has its own (`FlowSummaryDto`), with a kind. */
class GroupedQueryDto extends FlowFilterDto {
  /**
   * Largest first by bytes (the default), flows or records, or by last seen;
   * oldest first by first seen.
   */
  @IsOptional()
  @IsIn(GROUP_SORTS)
  sort?: GroupSort;

  @AbsentOrSet()
  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  limit?: number;
}

/** `POST …/flow-records/summarize`: what the matching records add up to. */
export class FlowSummaryDto extends KindFilterDto {
  /** Up to three of the kind's groupings. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(ANY_GROUPS, { each: true })
  groupBy!: string[];

  /** A time bucket's width, when `groupBy` names `time`: an hour when absent. */
  @AbsentOrSet()
  @IsIn(Object.keys(BUCKETS))
  bucket?: Bucket;

  /**
   * Largest first by its size (the default: bytes of flows, probes of probe
   * summaries, refusals of refusals), flows or records, or by last seen;
   * oldest first by first seen.
   */
  @IsOptional()
  @IsIn(SUMMARY_SORTS)
  sort?: SummarySort;

  @AbsentOrSet()
  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  limit?: number;
}

/**
 * What a comparison groups by: neither a time bucket, which no baseline
 * shares, nor an outcome, which an anchor that starts sending them would make
 * new in every group.
 */
export const COMPARE_GROUPS = GROUPS.filter(
  (g) => g !== 'time' && g !== 'outcome',
);
export type CompareGroup = Exclude<Group, 'time' | 'outcome'>;

/**
 * `POST …/flow-records/compare`: the groups in the window (`from`, `to`) that
 * never appear in the baseline, which ends by the window's start, such as a
 * process reaching a server for the first time.
 */
export class FlowCompareDto extends GroupedQueryDto {
  @IsInstant()
  baselineFrom!: string;

  @IsInstant()
  baselineTo!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(COMPARE_GROUPS, { each: true })
  groupBy!: CompareGroup[];
}

/**
 * Each query an agent can save with a finding, by its MCP tool, and what the
 * route it reruns on takes: what a saved query's `arguments` are held to.
 */
export const FLOW_QUERY_DTOS = {
  search_flow_records: FlowSearchDto,
  summarize_flow_records: FlowSummaryDto,
  compare_flow_windows: FlowCompareDto,
} as const satisfies Record<SavedQuery['tool'], new () => object>;
export type FlowQueryTool = keyof typeof FLOW_QUERY_DTOS;

/**
 * What the route for `tool` would refuse in `args`, as the API's validation
 * (`requestPipe`) says it, each property named: empty when it would take them.
 * Without `realmId`: the route names its realm in its path, as a finding does.
 * What a query names that its kind does not take is the service's to refuse
 * (`kindProblems`), after this: a caller holding a query to the route checks
 * both, as a finding's saved queries are.
 */
export function flowQueryProblems(tool: FlowQueryTool, args: object): string[] {
  const dto: new () => object = FLOW_QUERY_DTOS[tool];
  const query = plainToInstance(dto, args);
  return validateSync(query, {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).flatMap((e) =>
    Object.values(e.constraints ?? { invalid: `${e.property} is invalid` }),
  );
}
