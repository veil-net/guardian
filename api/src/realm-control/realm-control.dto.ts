import { Transform } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateIf,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  Validate,
} from 'class-validator';

import type { ControlEventRow } from '../database/schema';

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
