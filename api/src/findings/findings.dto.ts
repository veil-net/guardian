import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { trim } from '../common/dto';
import { CURSOR_RE } from '../common/paging';
import { RECORD_ID } from '../flow-records/flow-query.dto';
import type {
  FindingCategory,
  FindingConfidence,
  FindingSeverity,
  FindingStatus,
  SavedQuery,
  SuggestedAction,
} from '../database/schema';

export const SEVERITIES = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
] as const satisfies readonly FindingSeverity[];

export const CATEGORIES = [
  'scanning',
  'lateral-movement',
  'command-and-control',
  'exfiltration',
  'credential-access',
  'unusual-cryptography',
  'policy',
  'other',
] as const satisfies readonly FindingCategory[];

export const CONFIDENCES = [
  'low',
  'medium',
  'high',
] as const satisfies readonly FindingConfidence[];

export const STATUSES = [
  'open',
  'acknowledged',
  'not-a-threat',
  'resolved',
] as const satisfies readonly FindingStatus[];

export const ACTION_KINDS = [
  'block_node',
  'unblock_node',
  'revoke_node',
  'inspect_host',
  'rotate_credentials',
  'contact_owner',
  'other',
] as const satisfies readonly SuggestedAction['kind'][];

/** The steps that act on a node, so name the node they act on. */
export const NODE_ACTION_KINDS: ReadonlySet<SuggestedAction['kind']> = new Set([
  'block_node',
  'unblock_node',
  'revoke_node',
]);

export const QUERY_TOOLS = [
  'search_flow_records',
  'summarize_flow_records',
  'compare_flow_windows',
] as const satisfies readonly SavedQuery['tool'][];

/** Record ids one call may cite. */
export const MAX_RECORDS_PER_CALL = 200;
/** Records one finding may hold, over every report and update: the design's "up to 200 record ids". */
export const MAX_EVIDENCE = 200;
export const MAX_TITLE = 200;
export const MAX_SUMMARY = 4000;
export const MAX_NOTE = 2000;
export const MAX_NODES = 50;
/** Suggested steps one call may bring. */
export const MAX_ACTIONS = 10;
/** Suggested steps one finding may hold, over every report. */
export const MAX_FINDING_ACTIONS = 20;
/** Saved queries one call may bring. */
export const MAX_QUERIES = 20;
/** Saved queries one finding may hold, over every report and update. */
export const MAX_FINDING_QUERIES = 50;
/** A saved query's arguments, as JSON. */
export const MAX_QUERY_JSON = 4000;

/** A record id as a search answers it (a decimal string), or as a number. */
const recordIds = () =>
  Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? (value as unknown[]).map((v) =>
          typeof v === 'string' && RECORD_ID.test(v) ? Number(v) : v,
        )
      : value,
  );

const RecordIds = () => (target: object, key: string) => {
  IsOptional()(target, key);
  recordIds()(target, key);
  IsArray()(target, key);
  ArrayMaxSize(MAX_RECORDS_PER_CALL, {
    message: `${key} may cite at most ${MAX_RECORDS_PER_CALL} records a call`,
  })(target, key);
  IsInt({ each: true })(target, key);
  Min(1, { each: true })(target, key);
  Max(Number.MAX_SAFE_INTEGER, { each: true })(target, key);
};

/** What a finding suggests a person do. */
export class SuggestedActionDto {
  @IsIn(ACTION_KINDS)
  kind!: SuggestedAction['kind'];

  /**
   * The node it is about: one of this report's `nodes`, or a node the finding
   * this report adds to already has (open, acknowledged or not a threat; a
   * resolved one's key opens a new finding, which has only this report's).
   * Required for a block, unblock or revoke.
   */
  @IsOptional()
  @IsUUID('4')
  node?: string;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

/**
 * A query the console can run again, as the agent ran it: its `arguments` are
 * held to what its tool's route takes (`flow-query.dto.ts`), without `realmId`,
 * since the finding names its realm, and name the window it ran over (`from`
 * and `to`, and a comparison's baseline), so a rerun shows what the agent saw.
 */
export class SavedQueryDto {
  @IsIn(QUERY_TOOLS)
  tool!: SavedQuery['tool'];

  @IsObject()
  arguments!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @trim()
  @MaxLength(MAX_TITLE)
  label?: string;
}

/** What a report and an update may both bring: evidence. */
class EvidenceDto {
  /** Flow record ids, as a query returned them, each the realm's. */
  @RecordIds()
  records?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_QUERIES)
  @ValidateNested({ each: true })
  @Type(() => SavedQueryDto)
  queries?: SavedQueryDto[];
}

/**
 * `POST /realms/:realmId/findings`: an agent's conclusion, with the evidence
 * it rests on. At least one record or saved query.
 */
export class ReportFindingDto extends EvidenceDto {
  /**
   * The agent's own label for "the same thing": a report with the key of an
   * open or acknowledged finding adds to it.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[\x21-\x7e]{1,200}$/, {
    message: 'key must be 1 to 200 printable ASCII characters, no spaces',
  })
  key?: string;

  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_TITLE)
  title!: string;

  /** Plain text. */
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_SUMMARY)
  summary!: string;

  @IsIn(SEVERITIES)
  severity!: FindingSeverity;

  @IsIn(CATEGORIES)
  category!: FindingCategory;

  @IsIn(CONFIDENCES)
  confidence!: FindingConfidence;

  /** The nodes it is about, each the realm's. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NODES)
  @IsUUID('4', { each: true })
  nodes?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ACTIONS)
  @ValidateNested({ each: true })
  @Type(() => SuggestedActionDto)
  actions?: SuggestedActionDto[];

  /** The span it was seen over; from its records when absent. In order, and not in the future. */
  @IsOptional()
  @IsISO8601({ strict: true })
  firstSeen?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  lastSeen?: string;
}

/**
 * `POST /realms/:realmId/findings/:id/updates`: the agent adds evidence or a
 * note, changes severity, or closes a finding it now judges benign.
 */
export class UpdateFindingDto extends EvidenceDto {
  @IsOptional()
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_NOTE)
  note?: string;

  @IsOptional()
  @IsIn(SEVERITIES)
  severity?: FindingSeverity;

  /** Closes it as not a threat: refused once a person has set its status. */
  @IsOptional()
  @IsBoolean()
  close?: boolean;
}

/** `POST /realms/:realmId/findings/:id/status`: a person's decision. */
export class FindingStatusDto {
  @IsIn(STATUSES)
  status!: FindingStatus;

  @IsOptional()
  @IsString()
  @trim()
  @MinLength(1)
  @MaxLength(MAX_NOTE)
  note?: string;
}

const list = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',') : value,
  );

/** `GET /findings`: the caller's realms' findings, most recently changed first. */
export class FindingListQueryDto {
  @IsOptional()
  @IsUUID('4')
  realm?: string;

  /** Comma-separated. */
  @IsOptional()
  @list()
  @IsIn(STATUSES, { each: true })
  status?: FindingStatus[];

  @IsOptional()
  @list()
  @IsIn(SEVERITIES, { each: true })
  severity?: FindingSeverity[];

  @IsOptional()
  @list()
  @IsIn(CATEGORIES, { each: true })
  category?: FindingCategory[];

  /** Those about this node. */
  @IsOptional()
  @IsUUID('4')
  node?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** The `next` a page gave, unchanged (`common/paging.ts`). */
  @IsOptional()
  @IsString()
  @Matches(CURSOR_RE)
  cursor?: string;
}

/** At most this many days a summary's chart covers. */
export const MAX_SUMMARY_DAYS = 90;

/** `GET /findings/summary`: the caller's realms' findings in figures, or one realm's. */
export class FindingSummaryQueryDto {
  @IsOptional()
  @IsUUID('4')
  realm?: string;

  /**
   * When the chart's first day starts, the reader's midnight: when absent, the
   * midnight `days - 1` days before today, in `tz` (UTC without it).
   */
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  /**
   * The reader's time zone, by its IANA name (`Europe/London`): each day of the
   * chart runs midnight to midnight there, a daylight-saving change included,
   * worked out by the API (the name is never given to the database). Without
   * it, days are 24 hours each from `from`.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/, {
    message: 'tz must be an IANA time zone name, such as Europe/London',
  })
  @IsTimeZone({
    message: 'tz must be an IANA time zone name, such as Europe/London',
  })
  tz?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(MAX_SUMMARY_DAYS)
  days?: number;
}
