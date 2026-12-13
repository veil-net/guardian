import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  type ValidationOptions,
} from 'class-validator';
import { isIP } from 'node:net';

/** What a query may span, from its `from` to its `to`. */
export const MAX_SPAN_MS = 7 * 86_400_000;

/** A query's window when it names none: the hour to now. */
export const DEFAULT_SPAN_MS = 60 * 60 * 1000;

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
 * name, and the handshake's details (an SSH banner, ALPN, a certificate). An
 * agent reads them as data, never as instructions (`mcp/`).
 */
export const UNTRUSTED_FIELDS = [
  'server',
  'serverName',
  'process',
  'userName',
  'unit',
  'details',
] as const satisfies readonly Field[];

/** What a summary or a comparison groups by. */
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
  'time',
] as const;
export type Group = (typeof GROUPS)[number];

/** A time bucket's width, for a summary grouped by `time`. */
export const BUCKETS = {
  '1m': '1 minute',
  '5m': '5 minutes',
  '15m': '15 minutes',
  '1h': '1 hour',
  '1d': '1 day',
} as const;
export type Bucket = keyof typeof BUCKETS;

const ROLES = ['client', 'server', 'forwarded', 'unknown'] as const;

/** An address, or a network in CIDR notation: `10.0.0.5`, `10.0.0.0/8`, `fd00::/8`. */
export function addressOrNetwork(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 64) return false;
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
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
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
  @IsIn(ROLES)
  role?: (typeof ROLES)[number];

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
  minBytes?: number;

  /** Seen from its middle. */
  @IsOptional()
  @IsBoolean()
  joined?: boolean;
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

/** `POST …/flow-records/summarize`: what the matching records add up to. */
export class FlowSummaryDto extends FlowFilterDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(GROUPS, { each: true })
  groupBy!: Group[];

  /** A time bucket's width, when `groupBy` names `time`: an hour when absent. */
  @IsOptional()
  @IsIn(Object.keys(BUCKETS))
  bucket?: Bucket;

  /** Largest first by bytes (the default), flows or records, or by first or last seen. */
  @IsOptional()
  @IsIn(['bytes', 'flows', 'records', 'first', 'last'])
  sort?: 'bytes' | 'flows' | 'records' | 'first' | 'last';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  limit?: number;
}

/**
 * `POST …/flow-records/compare`: the groups in the window (`from`, `to`) that
 * never appear in the baseline before it, such as a process reaching a server
 * for the first time.
 */
export class FlowCompareDto extends FlowFilterDto {
  @IsISO8601({ strict: true })
  baselineFrom!: string;

  @IsISO8601({ strict: true })
  baselineTo!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(GROUPS.filter((g) => g !== 'time'), { each: true })
  groupBy!: Exclude<Group, 'time'>[];

  @IsOptional()
  @IsIn(['bytes', 'flows', 'records', 'first', 'last'])
  sort?: 'bytes' | 'flows' | 'records' | 'first' | 'last';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  limit?: number;
}
