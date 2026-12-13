import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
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

import { SLUG_ID, trim, trimLower } from '../common/dto';
import { RangeQueryDto } from '../common/paging';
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

/** `GET /agent/runs`: a task's runs, newest first, a page at a time over any period, as every log. */
export class RunsQueryDto extends RangeQueryDto {
  @IsIn(TASKS)
  task!: AgentTask;

  /** Whose agent: the caller's own when absent; another person's needs service-accounts:read. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  owner?: string;
}

/** `GET /agent/runs/last`: where the next run starts, of every realm the agent covers that the caller sees, or of one. */
export class LastRunQueryDto {
  @IsIn(TASKS)
  task!: AgentTask;

  /** A run of this realm alone: from where its latest checked-in span ended. Lower-cased, as realm ids are kept. */
  @IsOptional()
  @trimLower()
  @IsUUID()
  realm?: string;

  /** Whose agent: the caller's own when absent; another person's needs service-accounts:read. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  owner?: string;
}

/** `GET /agent/tasks`. */
export class TasksQueryDto {
  /** Whose agent: the caller's own when absent; another person's needs service-accounts:read. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  owner?: string;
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
  /** The account's name when it is made: `agent-<your username>` when absent. */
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

  /** With `realmScope: 'specific'` only. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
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

/** At most this many places an AI client may send its owner back to. */
export const MAX_REDIRECTS = 20;

/** `PUT /agent/account/redirects`: where AI clients may return after a link is approved. */
export class RedirectsDto {
  @IsArray()
  @ArrayMaxSize(MAX_REDIRECTS)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  redirectUris!: string[];
}

/**
 * `POST /agent/oauth/preview` and `/approve`: an AI client's authorization
 * request (RFC 6749 4.1.1, PKCE RFC 7636, RFC 8707's `resource`), as the
 * console's approval page read it from its address, names unchanged.
 */
export class AuthorizeDto {
  @IsString()
  @MaxLength(64)
  response_type!: string;

  @IsString()
  @MaxLength(255)
  client_id!: string;

  @IsString()
  @MaxLength(2000)
  redirect_uri!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  code_challenge?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  code_challenge_method?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resource?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  scope?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  state?: string;
}

/** `POST /agent/oauth/approve`: the owner's answer. */
export class ApproveDto extends AuthorizeDto {
  @IsBoolean()
  approve!: boolean;
}

/** `POST /agent/oauth/redeem`: the agent's own account redeeming a code (RFC 6749 4.1.3). */
export class RedeemDto {
  @IsString()
  @MaxLength(256)
  code!: string;

  @IsString()
  @MaxLength(256)
  code_verifier!: string;

  @IsString()
  @MaxLength(2000)
  redirect_uri!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resource?: string;
}

/** `POST /agent/oauth/refresh` (RFC 6749 6). */
export class RefreshDto {
  @IsString()
  @MaxLength(256)
  refresh_token!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resource?: string;
}
