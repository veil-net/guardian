import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  Validate,
} from 'class-validator';
import { isIPv4, isIPv6 } from 'node:net';

import { TAINT } from '../conflux-node/conflux-node.dto';
import { ANCHOR_ID } from '../conflux-node/conflux-node.manifest';
import type { ControlEventRow } from '../database/schema';
import type { ControlPower } from '../realm/realm.chain';

/**
 * A string anchor bounds in bytes of UTF-8: a block or quarantine reason (256),
 * a subnet entry (255, `MaxSubnetEntry`), or a kill-flows grant ID (64, `MaxPolicyIDLen`).
 */
@ValidatorConstraint({ name: 'utf8Bytes' })
export class Utf8Bytes implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const [max] = args.constraints as [number];
    return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max;
  }

  defaultMessage(args: ValidationArguments): string {
    const [max] = args.constraints as [number];
    return `${args.property} must be at most ${max} bytes of UTF-8`;
  }
}

export function parseIpv4(addr: string): number[] | null {
  if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(addr)) return null;
  const parts = addr.split('.').map(Number);
  return parts.every((o) => o >= 0 && o <= 255) ? parts : null;
}

export function parseIpv6Groups(addr: string): number[] | null {
  if (!addr || addr.includes('%') || addr.includes(':::')) return null;
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string, allowV4: boolean): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (!allowV4 || i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parseSide(halves[0], halves.length === 1);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1], true);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isValidCidr(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  if (parts.length !== 2) return false;
  const [addr, mask] = parts;
  if (!/^(0|[1-9][0-9]*)$/.test(mask)) return false;
  const bits = Number(mask);
  if (isIPv4(addr) && parseIpv4(addr)) return bits >= 0 && bits <= 32;
  if (!isIPv6(addr)) return false;
  const groups = parseIpv6Groups(addr);
  if (!groups) return false;
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isV4Mapped) return false;
  return bits >= 0 && bits <= 128;
}

/**
 * An IPv4 or IPv6 CIDR prefix (`addr/bits`) without leading zeroes on the mask,
 * zone IDs, malformed IPv6, or IPv4-mapped IPv6 (`::ffff:0:0/96`, refused by anchor).
 */
@ValidatorConstraint({ name: 'validCidr' })
export class ValidCidr implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidCidr(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} entries must be valid IPv4 or IPv6 CIDR prefixes`;
  }
}

export class BlockNodeDto {
  /**
   * Why, for whoever lists the block: it travels with it to every member. Required,
   * because a block nobody can explain is one nobody dares lift.
   */
  @IsString()
  @MinLength(1)
  @Matches(/\S/, { message: 'reason must not be blank' })
  @Validate(Utf8Bytes, [256])
  reason!: string;

  /** When it ends on its own. Absent or null: until it is unblocked. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  notAfter?: string | null;
}

/** A block in force, as the realm's admin node holds it. */
export interface BlockView {
  anchorId: string;
  /** The node it is, when this guardian commissioned it. */
  nodeId: string | null;
  nodeName: string | null;
  /** The member that signed it: this realm's admin node, or an operator's CLI anchor. */
  issuer: string;
  since: string;
  /** Null: until it is unblocked. */
  until: string | null;
  reason: string;
}

/** What blocking a node did. */
export interface BlockedView {
  nodeId: string;
  anchorId: string;
  reason: string;
  until: string | null;
  /** How many members it reached as it spread; the rest are handed it when next heard from. */
  reached: number;
}

/**
 * Soft-quarantining a node: overlay data traffic is cut off in both directions
 * except allowlisted remediation peers, CIDR prefixes, and compartments, while
 * `anchor/policy/1` and `anchor/order/1` stay alive. Held to anchor's bounds:
 * reason ≤ 256 UTF-8 bytes, each allowlist ≤ 64 entries (`MaxQuarantineAllows`).
 */
export class QuarantineNodeDto {
  @IsString()
  @MinLength(1)
  @Matches(/\S/, { message: 'reason must not be blank' })
  @Validate(Utf8Bytes, [256])
  reason!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(ANCHOR_ID, {
    each: true,
    message: 'allowPeers entries must be valid anchor IDs',
  })
  allowPeers?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ArrayUnique()
  @IsString({ each: true })
  @Validate(ValidCidr, { each: true })
  allowPrefixes?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  @Matches(TAINT, { each: true })
  allowTaints?: string[];

  /** When it lifts on its own. Absent or null: until it is unquarantined. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  notAfter?: string | null;
}

/** A soft quarantine in force, as the realm's admin node holds it. */
export interface QuarantineView {
  anchorId: string;
  nodeId: string | null;
  nodeName: string | null;
  issuer: string;
  since: string;
  until: string | null;
  reason: string;
  allowPeers: string[];
  allowPrefixes: string[];
  /** Empty for callers lacking `node-control:write` (compartments are sealed). */
  allowTaints: string[];
  /** Always present so redacted callers still know how many compartments are exempted. */
  allowTaintCount: number;
}

/** What soft-quarantining a node did. */
export interface QuarantinedView {
  nodeId: string;
  anchorId: string;
  reason: string;
  until: string | null;
  allowPeers: string[];
  /** Echoed as requested; `anchor` normalizes stored prefixes to masked form. */
  allowPrefixes: string[];
  allowTaintCount: number;
  reached: number;
}

/** Filters for a one-time `OrderKillFlows` incident-response order. */
export class KillFlowsDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsString()
  @Matches(ANCHOR_ID, { message: 'peer must be a valid anchor ID' })
  peer?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(255)
  proto?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(65535)
  dstPort?: number;

  @IsOptional()
  @IsString()
  @Matches(/^[\x21-\x7e]*$/, {
    message: 'grantId must contain only printable ASCII characters',
  })
  @Validate(Utf8Bytes, [64])
  grantId?: string;
}

/** What killing flows on a node did. */
export interface KillFlowsView {
  nodeId: string;
  anchorId: string;
  flowsKilled: number;
  rstsSent: number;
}

/** Options for a one-time `OrderRekey` incident-response order. */
export class RekeyNodeDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsString()
  @Matches(ANCHOR_ID, { message: 'peer must be a valid anchor ID' })
  peer?: string | null;
}

/** What rekeying a node did. */
export interface RekeyView {
  nodeId: string;
  anchorId: string;
  sessionsRotated: number;
  certRotated: boolean;
}

/** Options for a one-time `OrderSnapshot` incident-response order. */
export class CollectSnapshotDto {
  @IsOptional()
  @IsBoolean()
  includeCbom?: boolean;

  /** Valid wire range 0..65535; anchor caps returned entries at `MaxSnapshotEntries` (1024). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(65535)
  maxEntries?: number;
}

/** One flow entry inside an ephemeral forensic snapshot. */
export interface SnapshotFlowEntryView {
  source: string;
  role: string;
  ipProtocol: number;
  service: string;
  port: number;
  protocol: string;
  application: string;
  keyExchange: string;
  group: string;
  standing: string;
  tlsVersion: string;
  cipherSuite: string;
  process: string;
  unit: string;
  user: string;
  flows: number;
  firstSeen: string | null;
  lastSeen: string | null;
}

/** An ephemeral forensic snapshot returned directly by the node. */
export interface SnapshotView {
  nodeId: string;
  anchorId: string;
  observerRunning: boolean;
  truncated: boolean;
  activeFlows: number;
  activeSessions: number;
  entries: SnapshotFlowEntryView[];
  cbom: string | null;
}

/**
 * Moving a node to other compartments. The whole set, held to commissioning's
 * rules: at most 32, each a label conflux will carry. Empty is the realm's
 * default compartment, which every untainted node shares.
 */
export class MoveTaintsDto {
  @IsArray()
  @ArrayMaxSize(32)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  @Matches(TAINT, { each: true })
  taints!: string[];
}

/**
 * What a node serves to its realm, whole: interface names, private networks the
 * machine is on, or `*` for every one, each optionally bound to some of the
 * node's compartments as `ENTRY@a+b`. Empty serves nothing. anchor holds each
 * entry to the machine's host and refuses the list, in its own words, if one
 * does not resolve there.
 */
export class SetSubnetsDto {
  @IsArray()
  @ArrayMaxSize(64)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @Validate(Utf8Bytes, [255], { each: true })
  subnets!: string[];
}

/** Where a node sits, for an admin. */
export interface CompartmentsView {
  nodeId: string;
  /** What it was commissioned into and renews with. Empty: the realm's default compartment. */
  commissioned: string[];
  /** Where an admin last moved it, which is where it is. Null: never moved. */
  moved: { taints: string[]; gen: string; at: string; by: string } | null;
}

/** One active node's compartments, in the realm's read of them all. */
export interface RealmCompartmentsView extends CompartmentsView {
  name: string;
}

/** What a node serves to its realm, as the node itself says. */
export interface SubnetsView {
  nodeId: string;
  /** The list as it was named. */
  entries: string[];
  /**
   * Whose list it is: the one the machine was configured with, one this
   * console set, or one an operator's anchor set with the CLI.
   */
  source: 'machine' | 'console' | 'cli';
  /** The member whose order wrote it, and when. Null for the machine's own. */
  by: string | null;
  at: string | null;
  /** Entries that match nothing on the machine now, not offered until they do. */
  withheld: string[];
  /** The networks offered now. */
  offered: string[];
}

const CONTROL_POWERS: ControlPower[] = [
  'block',
  'taint',
  'subnets',
  'policy',
  'data',
  'defense',
];

/**
 * A control credential for an operator, in CLI mode: the powers it is to carry,
 * and for how long. Guardian mints the anchor it is for, as it does every
 * machine's: conflux installs a manifest, identity and all, and nothing else.
 */
export class IssueControlCredentialDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(CONTROL_POWERS, { each: true })
  powers!: ControlPower[];

  /** Hours, 1 to 24. One unless asked: long enough for the job, no longer. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  hours?: number;
}

/**
 * What an operator acts from: a fixed-term conflux manifest, answered once and
 * kept nowhere. `sudo conflux enrol --manifest FILE`, then `conflux up`, and the
 * orders pass through to anchorctl.
 */
export interface ControlCredentialView {
  realmId: string;
  /** The anchor guardian minted for it, as `conflux status` will print it. */
  anchorId: string;
  powers: ControlPower[];
  /** The compartment it is issued in, which nobody else's contains: it exchanges no data. */
  taint: string;
  notAfter: string;
  /** The control manifest, base64 of the JSON: identity seed and chain included. */
  manifest: string;
}

/** One recorded action, as the console's control activity shows it. */
export interface ControlEventView {
  id: string;
  at: string;
  actor: string;
  nodeId: string | null;
  action: ControlEventRow['action'];
  outcome: ControlEventRow['outcome'];
  details: Record<string, unknown>;
  message: string | null;
  sourceAddr: string | null;
}

export function toControlEventView(row: ControlEventRow): ControlEventView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actorUsername ?? row.actorSubject,
    nodeId: row.nodeId,
    action: row.action,
    outcome: row.outcome,
    details: row.details,
    message: row.message,
    sourceAddr: row.sourceAddr,
  };
}

/** An action in the record across realms: which realm it was taken in, as well. */
export interface RealmControlEventView extends ControlEventView {
  realmId: string;
}

export function toRealmControlEventView(
  row: ControlEventRow,
): RealmControlEventView {
  return { realmId: row.realmId, ...toControlEventView(row) };
}
