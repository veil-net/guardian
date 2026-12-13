import type {
  FindingSeverity,
  FindingStatus,
  SavedQuery,
  SuggestedAction,
} from '../database/schema';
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

/** Suggested actions, each kind and node once; what a person ticked stays ticked. */
export function mergeActions(
  had: SuggestedAction[],
  more: SuggestedActionDto[] = [],
): SuggestedAction[] {
  const out = [...had];
  for (const a of more) {
    const nodeId = a.node ?? null;
    if (out.some((o) => o.kind === a.kind && o.nodeId === nodeId)) continue;
    out.push({ kind: a.kind, nodeId, reason: a.reason, done: null });
  }
  return out;
}

/** Saved queries, each tool and arguments once. */
export function mergeQueries(
  had: SavedQuery[],
  more: SavedQueryDto[] = [],
): SavedQuery[] {
  const same = (a: SavedQuery | SavedQueryDto, b: SavedQuery | SavedQueryDto) =>
    a.tool === b.tool &&
    JSON.stringify(a.arguments) === JSON.stringify(b.arguments);
  const out = [...had];
  for (const q of more) {
    if (out.some((o) => same(o, q))) continue;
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
