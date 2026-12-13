import type {
  FindingSeverity,
  FindingStatus,
  SavedQuery,
  SuggestedAction,
} from '../database/schema';
import { BadRequestException } from '@nestjs/common';
import { compareSpans, span } from '../flow-records/flow-query.service';
import type { SavedQueryDto, SuggestedActionDto } from './findings.dto';

/**
 * How a finding's report is placed and what it adds, apart from the store, so
 * each rule the design gives is a line a spec can hold.
 */

const RANK: Record<FindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

/** The more severe of two. */
export function raised(
  had: FindingSeverity,
  now: FindingSeverity,
): FindingSeverity {
  return RANK[now] > RANK[had] ? now : had;
}

/** The latest finding with a report's key, as far as placing it needs. */
export interface Keyed {
  id: string;
  status: FindingStatus;
  severity: FindingSeverity;
}

export type Placement =
  /** A finding of its own; `previousId` when its key was resolved before. */
  | { kind: 'new'; previousId?: string }
  /** Added to an open or acknowledged finding. */
  | { kind: 'add'; id: string }
  /** On the timeline of one a person (or the agent) closed as not a threat. */
  | { kind: 'seen-again'; id: string }
  /** As `seen-again`, but more severe than it was: open again. */
  | { kind: 'reopen'; id: string };

/**
 * Where a report lands, given the latest finding of the realm with its key
 * (null when it has none, or names none).
 *
 * Open and acknowledged findings take new reports. After Not a threat, a
 * report is "seen again" without reopening, unless its severity is higher.
 * After Resolved, the same key opens a new finding linked to the old one.
 */
export function placeReport(
  latest: Keyed | null,
  severity: FindingSeverity,
): Placement {
  if (!latest) return { kind: 'new' };
  switch (latest.status) {
    case 'open':
    case 'acknowledged':
      return { kind: 'add', id: latest.id };
    case 'not-a-threat':
      return RANK[severity] > RANK[latest.severity]
        ? { kind: 'reopen', id: latest.id }
        : { kind: 'seen-again', id: latest.id };
    case 'resolved':
      return { kind: 'new', previousId: latest.id };
  }
}

/**
 * Suggested actions, each kind and node once, and an `other` step once for
 * each reason (it names no kind of its own, so its reason is what it is); what
 * a person ticked stays ticked.
 */
export function mergeActions(
  had: SuggestedAction[],
  more: SuggestedActionDto[] = [],
): SuggestedAction[] {
  const same = (
    o: SuggestedAction,
    a: { kind: SuggestedAction['kind']; nodeId: string | null; reason: string },
  ) =>
    o.kind === a.kind &&
    o.nodeId === a.nodeId &&
    (a.kind !== 'other' || o.reason === a.reason);
  const out = [...had];
  for (const a of more) {
    const step = { kind: a.kind, nodeId: a.node ?? null, reason: a.reason };
    if (out.some((o) => same(o, step))) continue;
    out.push({ ...step, done: null });
  }
  return out;
}

/**
 * A value as JSON with every object's keys in order, so two arguments that
 * differ only in key order compare equal: jsonb hands an object back with its
 * keys in an order of its own, not the one it was given in.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Saved queries, each tool and arguments once, whatever order the arguments' keys come in. */
export function mergeQueries(
  had: SavedQuery[],
  more: SavedQueryDto[] = [],
): SavedQuery[] {
  const key = (q: SavedQuery | SavedQueryDto) =>
    `${q.tool} ${canonical(q.arguments)}`;
  const seen = new Set(had.map(key));
  const out = [...had];
  for (const q of more) {
    if (seen.has(key(q))) continue;
    seen.add(key(q));
    out.push({ tool: q.tool, arguments: q.arguments, label: q.label ?? null });
  }
  return out;
}

/**
 * The span a report saw its finding over: what the agent said, else from its
 * records' starts and ends, else the moment it reported.
 */
export function seenSpan(
  records: { startTime?: unknown; endTime?: unknown }[],
  said: { firstSeen?: string; lastSeen?: string },
  now: Date,
): { first: Date; last: Date } {
  const times = records
    .flatMap((r) => [r.startTime, r.endTime])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => Date.parse(t))
    .filter((t) => Number.isFinite(t));
  const first = said.firstSeen
    ? new Date(said.firstSeen)
    : times.length
      ? new Date(Math.min(...times))
      : now;
  const last = said.lastSeen
    ? new Date(said.lastSeen)
    : times.length
      ? new Date(Math.max(...times))
      : // Nothing says when it was last seen: no earlier than it was first
        // seen, so a first seen alone, from a clock a little ahead, is held to
        // the future check as a last seen would be, not refused as out of order.
        new Date(Math.max(now.getTime(), first.getTime()));
  return { first, last };
}

/**
 * How far ahead of the API's clock a reported time may be. A check-in allows
 * the same (`agent-runs.service.ts` reads it from here).
 */
export const SKEW_MS = 5 * 60_000;

/** Why a report's span cannot be kept, or null: it must start before it ends, and not end in the future. */
export function spanProblem(
  span: { first: Date; last: Date },
  now: Date,
): string | null {
  if (span.first.getTime() > span.last.getTime()) {
    return `A finding cannot be first seen (${span.first.toISOString()}) after it was last seen (${span.last.toISOString()}): give firstSeen and lastSeen in order, or leave them to the records cited.`;
  }
  if (span.last.getTime() > now.getTime() + SKEW_MS) {
    return `A finding cannot be last seen in the future (${span.last.toISOString()}).`;
  }
  return null;
}

/**
 * Why a saved query could not show again what the agent saw, or null, as a
 * clause after "Saved query 1 (search_flow_records)": it names its window
 * (`from` and `to`), and a comparison its baseline as well, so a rerun shows
 * the time the agent ran it over; and each is one the flow store would run,
 * checked by the store's own `span` and `compareSpans`.
 */
export function savedQueryProblem(
  tool: SavedQuery['tool'],
  args: Record<string, unknown>,
): string | null {
  const named = (...keys: string[]) =>
    keys.every((k) => typeof args[k] === 'string');
  if (!named('from', 'to')) {
    return 'needs from and to, so a rerun shows the window it ran over';
  }
  const compare = tool === 'compare_flow_windows';
  if (compare && !named('baselineFrom', 'baselineTo')) {
    return 'needs baselineFrom and baselineTo, so a rerun shows the baseline it ran over';
  }
  const at = args as Record<
    'from' | 'to' | 'baselineFrom' | 'baselineTo',
    string
  >;
  try {
    if (compare) compareSpans(at);
    else span(at.from, at.to, 'the window');
  } catch (error) {
    if (error instanceof BadRequestException) {
      const why = error.message.replace(/\.$/, '');
      return `is refused: ${why[0].toLowerCase()}${why.slice(1)}`;
    }
    throw error;
  }
  return null;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * A zone's date, or date and time to the second, made once a zone: a summary
 * reads a few hundred, and making one is what costs.
 */
function formatIn(tz: string, what: 'date' | 'time'): Intl.DateTimeFormat {
  const key = `${what} ${tz}`;
  let format = formats.get(key);
  if (!format) {
    // Held to a few dozen zones, however many spellings of names come.
    if (formats.size >= 64) formats.clear();
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      ...(what === 'time'
        ? {
            hourCycle: 'h23',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }
        : {}),
    });
    formats.set(key, format);
  }
  return format;
}

/** A day's date (`2026-12-13`) where a zone is, at an instant. */
function localDate(
  at: number,
  tz: string,
): { y: number; m: number; d: number } {
  const parts = formatIn(tz, 'date').formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  return { y: part('year'), m: part('month') - 1, d: part('day') };
}

/** How far ahead of UTC a zone's clocks are at an instant, in milliseconds. */
function offsetMs(at: number, tz: string): number {
  const parts = formatIn(tz, 'time').formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - (at - (((at % 1000) + 1000) % 1000));
}

/**
 * The instant a zone's day starts: its midnight, or its first moment where a
 * change skips midnight. Midnight less the offset an instant near it has is
 * that midnight when the offset holds there; when it does not, the guess and
 * the candidate straddle the change, and the day starts at the later of the
 * two (the change itself, behind UTC; the candidate, ahead of it).
 */
function zonedMidnight(y: number, m: number, d: number, tz: string): Date {
  const wall = Date.UTC(y, m, d);
  const guess = wall - offsetMs(wall, tz);
  const at = wall - offsetMs(guess, tz);
  return new Date(
    offsetMs(at, tz) === offsetMs(guess, tz) ? at : Math.max(at, guess),
  );
}

const DAY_MS = 86_400_000;

/**
 * A summary's days: when each starts, where the last ends (`until`), and where
 * the last seven start ("this week"). In the reader's zone (`tz`), each is a
 * day of that zone's clock, midnight to midnight, the first the one `from`
 * falls on; without one, 24 hours each from `from`. Worked out here, so the
 * zone's name never reaches the database, whose tzdata may not hold every
 * name this one does.
 */
export function summaryDays(
  from: Date,
  days: number,
  tz?: string,
): { starts: Date[]; until: Date; weekStart: Date } {
  const date = tz ? localDate(from.getTime(), tz) : null;
  const start = (i: number): Date =>
    tz && date
      ? zonedMidnight(date.y, date.m, date.d + i, tz)
      : new Date(from.getTime() + i * DAY_MS);
  return {
    starts: Array.from({ length: days }, (_, i) => start(i)),
    until: start(days),
    weekStart: start(days - 7),
  };
}

/** The reader's midnight `back` days before today, in their zone. */
export function zonedStart(now: number, back: number, tz: string): Date {
  const { y, m, d } = localDate(now, tz);
  return zonedMidnight(y, m, d - back, tz);
}
