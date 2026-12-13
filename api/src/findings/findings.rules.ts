import type {
  FindingSeverity,
  FindingStatus,
  SavedQuery,
  SuggestedAction,
} from '../database/schema';
import { MAX_SPAN_MS } from '../flow-records/flow-query.dto';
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
      : now;
  return { first, last };
}

/** How far ahead of the API's clock a reported time may be, as a check-in's (`agent-runs.service.ts`). */
const SKEW_MS = 5 * 60_000;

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
 * clause after "Saved query 1 (search_flow_records)": it names
 * its window (`from` and `to`, in order, at most 7 days), and a comparison's
 * baseline as well, ending by the window's start. As the flow store checks a
 * query's window (`flow-query.service.ts`, `span`), here until that check is
 * exported.
 */
export function savedQueryProblem(
  tool: SavedQuery['tool'],
  args: Record<string, unknown>,
): string | null {
  const span = (
    from: unknown,
    to: unknown,
    what: string,
  ): { problem: string } | { start: number; end: number } => {
    if (typeof from !== 'string' || typeof to !== 'string') {
      return {
        problem: `needs ${what === 'the window' ? 'from and to' : 'baselineFrom and baselineTo'}, so a rerun shows the ${what === 'the window' ? 'window' : 'baseline'} it ran over`,
      };
    }
    const start = Date.parse(from);
    const end = Date.parse(to);
    if (!(start < end))
      return { problem: `is refused: in ${what}, from must be before to` };
    if (end - start > MAX_SPAN_MS) {
      return { problem: `is refused: ${what} spans at most 7 days` };
    }
    return { start, end };
  };
  const window = span(args.from, args.to, 'the window');
  if ('problem' in window) return window.problem;
  if (tool === 'compare_flow_windows') {
    const baseline = span(args.baselineFrom, args.baselineTo, 'the baseline');
    if ('problem' in baseline) return baseline.problem;
    if (baseline.end > window.start) {
      return "is refused: the baseline must end by the window's start (from)";
    }
  }
  return null;
}

/** A day's date (`2026-12-13`) where a zone is, at an instant. */
function localDate(
  at: number,
  tz: string,
): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  return { y: part('year'), m: part('month') - 1, d: part('day') };
}

/** How far ahead of UTC a zone's clocks are at an instant, in milliseconds. */
function offsetMs(at: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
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

/** The instant a zone's day starts: its midnight (or its first moment, where a change skips midnight). */
function zonedMidnight(y: number, m: number, d: number, tz: string): Date {
  const wall = Date.UTC(y, m, d);
  const guess = wall - offsetMs(wall, tz);
  return new Date(wall - offsetMs(guess, tz));
}

/**
 * A summary's days in the reader's zone: the date its first day is there, the
 * midnight `days` days on (where the window ends), and the midnight seven days
 * before that (where "this week" starts), each a day of that zone's clock.
 */
export function zonedDays(
  from: Date,
  days: number,
  tz: string,
): { firstDay: string; until: Date; weekStart: Date } {
  const { y, m, d } = localDate(from.getTime(), tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    firstDay: `${y}-${pad(m + 1)}-${pad(d)}`,
    until: zonedMidnight(y, m, d + days, tz),
    weekStart: zonedMidnight(y, m, d + days - 7, tz),
  };
}

/** The reader's midnight `back` days before today, in their zone. */
export function zonedStart(now: number, back: number, tz: string): Date {
  const { y, m, d } = localDate(now, tz);
  return zonedMidnight(y, m, d - back, tz);
}
