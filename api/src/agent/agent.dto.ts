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
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

import { SLUG_ID, trim, trimLower } from '../common/dto';
import type { AgentTask } from '../database/schema';

export const TASKS = [
  'hunt',
  'quantum-safety',
] as const satisfies readonly AgentTask[];

/** A schedule's bounds: every 5 minutes, to every 30 days. */
export const MIN_CADENCE = 5;
export const MAX_CADENCE = 30 * 24 * 60;

/** `POST /agent/check-ins`: one run of a task, at its end. */
export class CheckInDto {
  @IsIn(TASKS)
  task!: AgentTask;

  /** The span of records the run covered. */
  @IsISO8601({ strict: true })
  from!: string;

  @IsISO8601({ strict: true })
  to!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  realms!: string[];

  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  recordsExamined!: number;

  @IsInt()
  @Min(0)
  @Max(10_000)
  findingsWritten!: number;

  /** In the agent's words, plain text. */
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(2000)
  summary!: string;
}

/** `GET /agent/runs`: a task's runs, newest first. */
export class RunsQueryDto {
  @IsIn(TASKS)
  task!: AgentTask;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,200}$/)
  cursor?: string;
}

/** `GET /agent/runs/last`. */
export class LastRunQueryDto {
  @IsIn(TASKS)
  task!: AgentTask;
}

/** `PUT /agent/tasks/:task`: how often a run is expected. */
export class CadenceDto {
  @IsInt()
  @Min(MIN_CADENCE)
  @Max(MAX_CADENCE)
  cadenceMinutes!: number;
}

/** `POST /agent/tasks/:task/on`: the account's name, realms and switch, the first time. */
export class TurnOnDto {
  /** The account's name when it is made: `ai-agent` when absent. */
  @IsOptional()
  @IsString()
  @trimLower()
  @Matches(SLUG_ID, {
    message:
      'name must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit',
  })
  name?: string;

  /** Every realm, or the ones named. */
  @IsOptional()
  @IsIn(['all', 'specific'])
  realmScope?: 'all' | 'specific';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  realmIds?: string[];

  /** "Let the agent block nodes itself". */
  @IsOptional()
  @IsBoolean()
  blockNodes?: boolean;
}

/** `PUT /agent/account/block`. */
export class BlockNodesDto {
  @IsBoolean()
  blockNodes!: boolean;
}
