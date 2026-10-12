import { Transform } from 'class-transformer';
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

import { ANCHOR_ID, TAINT } from '../conflux-node/conflux-node.dto';
import type { ControlEventRow } from '../database/schema';
import type { ControlPower } from '../realm/realm.chain';

/** anchor carries a block's reason as at most 256 bytes of UTF-8. */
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
  @Length(1, 256, { each: true })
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

const CONTROL_POWERS: ControlPower[] = ['block', 'taint', 'subnets'];

/**
 * A control credential for an operator's own anchor, in CLI mode: the AnchorID
 * `anchorctl keygen` printed — the key never leaves their machine — the powers
 * it is to carry, and for how long.
 */
export class IssueControlCredentialDto {
  @IsString()
  @Matches(ANCHOR_ID, { message: 'anchorId must be an AnchorID' })
  anchorId!: string;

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
 * What an operator needs to start their anchor in the realm and act from it:
 * `anchorctl start -identity <theirs> -root <genesis> -cred <chain, decoded>
 * -taints <taint> -peers <bootstrap>`.
 */
export interface ControlCredentialView {
  realmId: string;
  anchorId: string;
  powers: ControlPower[];
  /** The compartment it is issued in, which nobody else's contains: it exchanges no data. */
  taint: string;
  notAfter: string;
  /** The credential chain, base64; `anchorctl start -cred` takes the raw bytes. */
  chain: string;
  /** The genesis root, hex: `anchorctl start -root`. */
  genesis: string;
  /** Where to find the realm: `anchorctl start -peers`. */
  bootstrap: string[];
}

export class ListControlEventsDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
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
