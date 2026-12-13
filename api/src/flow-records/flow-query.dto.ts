import { plainToInstance } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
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

import type { SavedQuery } from '../database/schema';
import { OBSERVED_ROLES, OUTCOMES, type Outcome } from '../inventory/otlp.logs';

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
  'details',
] as const;
export type Field = (typeof FIELDS)[number];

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
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  minBytes?: number;

  /** Seen from its middle. */
  @IsOptional()
  @IsBoolean()
  joined?: boolean;

  /**
   * How it went: any of these. A record from an anchor that sends no
   * outcome has none, and matches no outcome named.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(OUTCOMES, { each: true })
  outcome?: Outcome[];
}

/** `POST …/flow-records/search`: matching records, a page at a time. */
export class FlowSearchDto extends FlowFilterDto {
  /** The fields to answer; all when absent. `id` and `endTime` always come back. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(FIELDS, { each: true })
  fields?: Field[];

  /** By the interval's end (the default) or by bytes both ways. */
  @IsOptional()
  @IsIn(['end', 'bytes'])
  sort?: 'end' | 'bytes';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional()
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

const GROUP_SORTS = ['bytes', 'flows', 'records', 'first', 'last'] as const;

/** What a summary and a comparison both take beside their grouping. */
class GroupedQueryDto extends FlowFilterDto {
  /**
   * Largest first by bytes (the default), flows or records, or by last seen;
   * oldest first by first seen.
   */
  @IsOptional()
  @IsIn(GROUP_SORTS)
  sort?: (typeof GROUP_SORTS)[number];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  limit?: number;
}

/** `POST …/flow-records/summarize`: what the matching records add up to. */
export class FlowSummaryDto extends GroupedQueryDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(GROUPS, { each: true })
  groupBy!: Group[];

  /** A time bucket's width, when `groupBy` names `time`: an hour when absent. */
  @IsOptional()
  @IsIn(Object.keys(BUCKETS))
  bucket?: Bucket;
}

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
  @IsIn(GROUPS.filter((g) => g !== 'time'), { each: true })
  groupBy!: Exclude<Group, 'time'>[];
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
