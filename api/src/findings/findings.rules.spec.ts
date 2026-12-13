import type { SavedQuery, SuggestedAction } from '../database/schema';
import {
  mergeActions,
  mergeQueries,
  placeReport,
  raised,
  seenSpan,
} from './findings.rules';

describe('where a report lands', () => {
  it('opens a new finding when its key names none, or it has no key', () => {
    expect(placeReport(null, 'low')).toEqual({ kind: 'new' });
  });

  it('adds to an open or acknowledged finding with its key', () => {
    for (const status of ['open', 'acknowledged'] as const) {
      expect(
        placeReport({ id: 'f1', status, severity: 'high' }, 'low'),
      ).toEqual({ kind: 'add', id: 'f1' });
    }
  });

  it('after Not a threat, is seen again without reopening, unless it is more severe', () => {
    const closed = {
      id: 'f1',
      status: 'not-a-threat' as const,
      severity: 'medium' as const,
    };
    expect(placeReport(closed, 'medium')).toEqual({
      kind: 'seen-again',
      id: 'f1',
    });
    expect(placeReport(closed, 'low')).toEqual({
      kind: 'seen-again',
      id: 'f1',
    });
    expect(placeReport(closed, 'high')).toEqual({ kind: 'reopen', id: 'f1' });
  });

  it('after Resolved, opens a new finding that follows the old one', () => {
    expect(
      placeReport({ id: 'f1', status: 'resolved', severity: 'info' }, 'info'),
    ).toEqual({ kind: 'new', previousId: 'f1' });
  });
});

describe('what a report adds', () => {
  it('raises severity, and never lowers it', () => {
    expect(raised('low', 'high')).toBe('high');
    expect(raised('critical', 'info')).toBe('critical');
  });

  it('adds suggested actions once each, keeping what a person ticked', () => {
    const done = { by: 'alice', at: '2026-12-13T12:00:00.000Z' };
    const had: SuggestedAction[] = [
      { kind: 'block_node', nodeId: 'n1', reason: 'scan', done: null },
      { kind: 'inspect_host', nodeId: 'n1', reason: 'look', done },
    ];
    const merged = mergeActions(had, [
      { kind: 'inspect_host', node: 'n1', reason: 'look again' },
      { kind: 'contact_owner', node: 'n2', reason: 'ask' },
    ]);
    expect(merged).toEqual([
      had[0],
      had[1],
      { kind: 'contact_owner', nodeId: 'n2', reason: 'ask', done: null },
    ]);
  });

  it('adds saved queries once each', () => {
    const q: SavedQuery = {
      tool: 'summarize_flow_records',
      arguments: { groupBy: ['process'] },
      label: null,
    };
    expect(
      mergeQueries(
        [q],
        [
          {
            tool: 'summarize_flow_records',
            arguments: { groupBy: ['process'] },
            label: 'again',
          },
          { tool: 'search_flow_records', arguments: {}, label: 'all' },
        ],
      ),
    ).toEqual([
      q,
      { tool: 'search_flow_records', arguments: {}, label: 'all' },
    ]);
  });

  it('spans what the agent said, else its records, else now', () => {
    const now = new Date('2026-12-13T12:00:00.000Z');
    expect(seenSpan([], {}, now)).toEqual({ first: now, last: now });
    expect(
      seenSpan(
        [
          {
            startTime: '2026-12-13T10:00:00.000Z',
            endTime: '2026-12-13T10:05:00.000Z',
          },
          { startTime: null, endTime: '2026-12-13T11:00:00.000Z' },
        ],
        {},
        now,
      ),
    ).toEqual({
      first: new Date('2026-12-13T10:00:00.000Z'),
      last: new Date('2026-12-13T11:00:00.000Z'),
    });
    expect(
      seenSpan(
        [{ startTime: null, endTime: '2026-12-13T11:00:00.000Z' }],
        { firstSeen: '2026-12-12T00:00:00.000Z' },
        now,
      ),
    ).toEqual({
      first: new Date('2026-12-12T00:00:00.000Z'),
      last: new Date('2026-12-13T11:00:00.000Z'),
    });
  });
});
