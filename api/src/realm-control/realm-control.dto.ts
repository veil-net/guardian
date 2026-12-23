import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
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

import { TAINT } from '../conflux-node/conflux-node.dto';
import type { ControlEventRow } from '../database/schema';
import type { ControlPower } from '../realm/realm.chain';

/**
 * A string anchor bounds in bytes of UTF-8: a block's reason (256) and a
 * subnet entry (255, `MaxSubnetEntry`).
 */
@ValidatorConstraint({ name: 'utf8Bytes' })
class Utf8Bytes implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const [max] = args.constraints as [number];
    return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max;
  }

  defaultMessage(args: ValidationArguments): string {
    const [max] = args.constraints as [number];
    return `${args.property} must be at most ${max} bytes of UTF-8`;
  }
}

export class BlockNodeDto {
  /**
   * Why, for whoever lists the block: it travels with it to every member. Required,
   * because a block nobody can explain is one nobody dares lift.
   */
  @IsString()
  @MinLength(1)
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
