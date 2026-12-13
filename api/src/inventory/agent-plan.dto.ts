import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { trim } from '../common/dto';
import {
  InventoryQueryDto,
  WINDOWS,
  type InventoryWindow,
} from './inventory.dto';

/** At most as many steps as a plan could name; a computed plan names far fewer. */
export const MAX_PLAN_STEPS = 500;
const MAX_SOURCES = 10;
const MAX_TEXT = 4000;

/** What an agent adds to one computed step, which it names by its key. */
export class AgentPlanStepDto {
  /** The computed step's key, as `get_realm_migration_plan` answers it. */
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  key!: string;

  /** Where the agent puts it, from 1. */
  @IsInt()
  @Min(1)
  @Max(MAX_PLAN_STEPS)
  order!: number;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @IsOptional()
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(200)
  owner?: string;

  /** A day: `YYYY-MM-DD`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'targetDate must be YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  targetDate?: string;

  /** Plain text: the setting, the version, whether the vendor supports ML-KEM yet. */
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TEXT)
  guidance!: string;

  /** Where the guidance comes from. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SOURCES)
  @IsUrl(
    { protocols: ['https'], require_protocol: true },
    { each: true, message: 'each source must be an https address' },
  )
  sources?: string[];

  /** Steps the agent would make together share a group's name. */
  @IsOptional()
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(200)
  group?: string;

  /** Why the step cannot be made yet. */
  @IsOptional()
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(1000)
  blocked?: string;
}

/** `PUT /realms/:realmId/inventory/plan/agent`: the agent's analysis of the realm's plan. */
export class PublishAgentPlanDto {
  /**
   * The inventory moment it was based on: the newest record the agent read
   * (`coverage.lastRecordAt`), or when it read. One later than now is kept as
   * now, so it never hides a change made after it.
   */
  @IsISO8601({ strict: true })
  basedOn!: string;

  /** The window it read the plan over; `7d` when absent. */
  @IsOptional()
  @IsIn(Object.keys(WINDOWS))
  window?: InventoryWindow;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TEXT)
  summary!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PLAN_STEPS)
  @ValidateNested({ each: true })
  @Type(() => AgentPlanStepDto)
  steps!: AgentPlanStepDto[];
}

/** `PUT …/inventory/report/narrative`: four sections beside a readiness report's figures. */
export class PublishNarrativeDto {
  /** As a plan's: the inventory moment, never later than now. */
  @IsISO8601({ strict: true })
  basedOn!: string;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TEXT)
  summary!: string;

  /** What changed since the last report. */
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TEXT)
  changes!: string;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TEXT)
  risks!: string;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TEXT)
  recommendations!: string;
}

/**
 * A readiness report's query: the inventory's, and `narrative=none` for the
 * computed report alone, without the AI agent's sections.
 */
export class ReportQueryDto extends InventoryQueryDto {
  @IsOptional()
  @IsIn(['none'])
  narrative?: 'none';
}
