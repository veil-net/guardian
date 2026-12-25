import { BadRequestException } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { desc, gte, lt, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/**
 * Reading a record a page at a time, over any period.
 *
 * Every log -- account, control and certificate events, renewals -- is read
 * newest first by `(at, id)`: `at` alone ties, so the row's id breaks the tie,
 * and a page carries on from the last row the previous one ended at rather
 * than from an offset, which a row written meanwhile would shift. The `at`
 * columns hold milliseconds (`timestamp(3)`), what a JavaScript `Date` holds,
 * so the cursor a page hands out names its last row exactly.
 */

/** A page holds at most this many rows. */
export const MAX_PAGE = 1000;
export const DEFAULT_PAGE = 100;

/** Valid base64url cursor token (`next` from a previous page). */
export const CURSOR_RE = /^[A-Za-z0-9_-]{1,200}$/;

/** `?from&to&limit&cursor`, as every paged record takes them. */
export class RangeQueryDto {
  /** From this instant, inclusive. ISO 8601. */
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  /** Up to this instant, exclusive. ISO 8601. */
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  limit?: number;

  /** The `next` a previous page gave, unchanged. */
  @IsOptional()
  @IsString()
  @Matches(CURSOR_RE)
  cursor?: string;
}

/**
 * `?from&to&limit&cursor`, and `node` for one node's alone: a realm's
 * renewals and its control record, each of which a node's sheet reads.
 */
export class NodeRangeQueryDto extends RangeQueryDto {
  @IsOptional()
  @IsUUID()
  node?: string;
}

/** Where a page carries on from: the last row of the one before. */
export interface Cursor {
  at: Date;
  id: string;
}

/** A period, either end open: from inclusive, to exclusive. */
export interface Period {
  from?: Date;
  to?: Date;
}

/** What a paged read was asked for, checked. */
export interface Range extends Period {
  limit: number;
  cursor?: Cursor;
}

/** One page: its rows, newest first, and the cursor for the next, if any. */
export interface Page<T> {
  items: T[];
  next: string | null;
}

/**
 * A UUID of any version, in its hyphenated form: every string it matches is
 * one Postgres' `uuid` takes, though Postgres takes other forms too.
 */
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeCursor({ at, id }: Cursor): string {
  return Buffer.from(`${at.toISOString()}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(value: string): Cursor {
  const refused = new BadRequestException('The cursor is invalid.');
  const text = Buffer.from(value, 'base64url').toString('utf8');
  if (Buffer.from(text, 'utf8').toString('base64url') !== value) throw refused;
  const [iso, id, extra] = text.split('|');
  if (extra !== undefined || !iso || !id || !UUID.test(id)) throw refused;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || at.toISOString() !== iso) throw refused;
  return { at, id };
}

/**
 * A period, checked: one that runs backwards, or is empty, is refused rather
 * than read as nothing. Every period a route takes is checked here.
 */
export function checkPeriod<P extends Period>(period: P): P {
  if (
    period.from &&
    period.to &&
    period.from.getTime() >= period.to.getTime()
  ) {
    throw new BadRequestException(
      'The start of the period must be before its end.',
    );
  }
  return period;
}

/** A period's ISO 8601 ends, as dates, checked. */
export function toPeriod(from?: string, to?: string): Period {
  return checkPeriod({
    from: from ? new Date(from) : undefined,
    to: to ? new Date(to) : undefined,
  });
}

/** The query, checked. */
export function toRange(query: RangeQueryDto): Range {
  return {
    ...toPeriod(query.from, query.to),
    limit: query.limit ?? DEFAULT_PAGE,
    cursor: query.cursor ? decodeCursor(query.cursor) : undefined,
  };
}

/** The conditions a period puts on a record's `at`. */
export function period(at: AnyPgColumn, { from, to }: Period): SQL[] {
  const where: SQL[] = [];
  if (from) where.push(gte(at, from));
  if (to) where.push(lt(at, to));
  return where;
}

/** The conditions a range puts on a record's `(at, id)`: its period, and its cursor. */
export function rangeWhere(
  at: AnyPgColumn,
  id: AnyPgColumn,
  range: Pick<Range, 'from' | 'to' | 'cursor'>,
): SQL[] {
  const where = period(at, range);
  if (range.cursor) {
    where.push(
      sql`(${at}, ${id}) < (${range.cursor.at.toISOString()}::timestamptz, ${range.cursor.id}::uuid)`,
    );
  }
  return where;
}

/** Newest first, the id breaking ties: the order every paged read uses. */
export function newestFirst(at: AnyPgColumn, id: AnyPgColumn): SQL[] {
  return [desc(at), desc(id)];
}

/**
 * A page from rows read with one more than its limit: the extra row says
 * whether there is a next page, and is not returned.
 */
export function toPage<R extends { at: Date; id: string }, T>(
  rows: R[],
  limit: number,
  view: (row: R) => T,
): Page<T> {
  const more = rows.length > limit;
  const kept = more ? rows.slice(0, limit) : rows;
  const last = kept[kept.length - 1];
  return {
    items: kept.map(view),
    next: more && last ? encodeCursor({ at: last.at, id: last.id }) : null,
  };
}
