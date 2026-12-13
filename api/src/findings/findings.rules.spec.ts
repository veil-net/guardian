import type { SavedQuery, SuggestedAction } from '../database/schema';
import {
  mergeActions,
  mergeQueries,
  placeReport,
  raised,
  savedQueryProblem,
  seenSpan,
  spanProblem,
  zonedDays,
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

  it('keeps two other steps with different reasons, and one with the same reason once', () => {
    const merged = mergeActions(
      [
        {
          kind: 'other',
          nodeId: null,
          reason: 'Check the cron job',
          done: null,
        },
      ],
      [
        { kind: 'other', reason: 'Check the cron job' },
        { kind: 'other', reason: 'Ask finance about the upload' },
        { kind: 'inspect_host', node: 'n1', reason: 'look' },
        { kind: 'inspect_host', node: 'n1', reason: 'look closer' },
      ],
    );
    expect(merged.map((a) => [a.kind, a.reason])).toEqual([
      ['other', 'Check the cron job'],
      ['other', 'Ask finance about the upload'],
      ['inspect_host', 'look'],
    ]);
  });

  it('holds a saved query to a window it can run again: from and to, in order, at most 7 days', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 13, h)).toISOString();
    expect(
      savedQueryProblem('search_flow_records', { from: at(10), to: at(11) }),
    ).toBeNull();
    expect(savedQueryProblem('search_flow_records', {})).toMatch(
      /needs from and to/,
    );
    expect(
      savedQueryProblem('summarize_flow_records', { from: at(10) }),
    ).toMatch(/needs from and to/);
    expect(
      savedQueryProblem('search_flow_records', { from: at(11), to: at(10) }),
    ).toMatch(/from must be before to/);
    expect(
      savedQueryProblem('search_flow_records', {
        from: new Date(Date.UTC(2026, 11, 5)).toISOString(),
        to: at(12),
      }),
    ).toMatch(/spans at most 7 days/);
    const compare = {
      from: at(10),
      to: at(11),
      baselineFrom: at(1),
      baselineTo: at(9),
      groupBy: ['process'],
    };
    expect(savedQueryProblem('compare_flow_windows', compare)).toBeNull();
    expect(
      savedQueryProblem('compare_flow_windows', {
        ...compare,
        baselineTo: '2026-12-13T10:30:00.000Z',
      }),
    ).toMatch(/baseline must end by the window/);
    expect(
      savedQueryProblem('compare_flow_windows', {
        ...compare,
        baselineFrom: new Date(Date.UTC(2026, 11, 1)).toISOString(),
      }),
    ).toMatch(/baseline spans at most 7 days/);
  });

  it('finds the reader’s midnights in their zone, across a daylight-saving change', () => {
    // New York moves to daylight time on 8 Mar 2026.
    const days = zonedDays(
      new Date('2026-03-01T05:00:00.000Z'),
      30,
      'America/New_York',
    );
    expect(days.firstDay).toBe('2026-03-01');
    expect(days.until.toISOString()).toBe('2026-03-31T04:00:00.000Z');
    expect(days.weekStart.toISOString()).toBe('2026-03-24T04:00:00.000Z');
    // Tokyo keeps one offset: nine hours ahead.
    const tokyo = zonedDays(
      new Date('2026-11-13T15:00:00.000Z'),
      7,
      'Asia/Tokyo',
    );
    expect(tokyo.firstDay).toBe('2026-11-14');
    expect(tokyo.until.toISOString()).toBe('2026-11-20T15:00:00.000Z');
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

  it('knows a saved query again when the store hands its arguments back in its own key order', () => {
    // jsonb keeps object keys shortest first, so `{from, to, groupBy}` comes
    // back as `{to, from, groupBy}`: still the same query.
    const stored: SavedQuery = {
      tool: 'summarize_flow_records',
      arguments: {
        to: '2026-12-13T12:00:00.000Z',
        from: '2026-12-13T11:00:00.000Z',
        groupBy: ['process'],
        nested: { b: 1, a: [{ y: 2, x: 1 }] },
      },
      label: null,
    };
    expect(
      mergeQueries(
        [stored],
        [
          {
            tool: 'summarize_flow_records',
            arguments: {
              from: '2026-12-13T11:00:00.000Z',
              to: '2026-12-13T12:00:00.000Z',
              groupBy: ['process'],
              nested: { a: [{ x: 1, y: 2 }], b: 1 },
            },
          },
        ],
      ),
    ).toEqual([stored]);
    // A list's order is the query's own: a different order is another query.
    expect(
      mergeQueries(
        [stored],
        [
          {
            tool: 'summarize_flow_records',
            arguments: { ...stored.arguments, groupBy: ['unit', 'process'] },
          },
        ],
      ),
    ).toHaveLength(2);
  });

  it('refuses a span that ends before it starts, or ends in the future', () => {
    const now = new Date('2026-12-13T12:00:00.000Z');
    const at = (iso: string) => new Date(iso);
    expect(
      spanProblem(
        { first: at('2026-12-13T10:00:00Z'), last: at('2026-12-13T11:00:00Z') },
        now,
      ),
    ).toBeNull();
    expect(
      spanProblem(
        { first: at('2026-12-13T12:00:00Z'), last: at('2026-12-13T10:05:00Z') },
        now,
      ),
    ).toMatch(/first seen .* after it was last seen/);
    // A clock a few minutes ahead is allowed for, as a check-in's is.
    expect(
      spanProblem(
        { first: at('2026-12-13T11:00:00Z'), last: at('2026-12-13T12:04:00Z') },
        now,
      ),
    ).toBeNull();
    expect(
      spanProblem(
        { first: at('2026-12-13T11:00:00Z'), last: at('2099-01-01T00:00:00Z') },
        now,
      ),
    ).toMatch(/in the future/);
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
