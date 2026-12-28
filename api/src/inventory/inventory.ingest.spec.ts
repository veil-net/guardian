import { exportLogs, observedFlow } from '../testing/otlp';
import { fold, RunningFlows, shapeKey } from './inventory.ingest';
import { observedFlows, type ObservedFlow } from './otlp.logs';

const NODE = '6f1c2a5e-0000-4000-8000-000000000001';
const OTHER = '6f1c2a5e-0000-4000-8000-000000000002';
const P = 'anchor.observed_flow.';
const NOW = Date.UTC(2026, 10, 2, 12);

const flows = (
  node: string,
  ...records: Record<string, unknown>[]
): ObservedFlow[] => observedFlows(exportLogs({ id: node }, records)).flows;

describe('RunningFlows', () => {
  it('counts a flow at its first record, however many intervals it runs', () => {
    const running = new RunningFlows();
    const record = (endReason: string) => ({
      nodeId: NODE,
      flowId: '7',
      endReason,
    });

    expect(running.first(record('active'), NOW)).toBe(true);
    expect(running.first(record('active'), NOW + 60_000)).toBe(false);
    expect(running.first(record('closed'), NOW + 90_000)).toBe(false);
    expect(running.size).toBe(0);
    // Ended: the same id again is a flow again.
    expect(running.first(record('closed'), NOW + 95_000)).toBe(true);
  });

  it('keeps one node’s flow ids apart from another’s', () => {
    const running = new RunningFlows();
    expect(
      running.first({ nodeId: NODE, flowId: '1', endReason: 'active' }, NOW),
    ).toBe(true);
    expect(
      running.first({ nodeId: OTHER, flowId: '1', endReason: 'active' }, NOW),
    ).toBe(true);
  });

  it('forgets a flow that stopped reporting without an end', () => {
    const running = new RunningFlows();
    running.first({ nodeId: NODE, flowId: '1', endReason: 'active' }, NOW);
    running.first({ nodeId: NODE, flowId: '2', endReason: 'active' }, NOW);
    running.first(
      { nodeId: NODE, flowId: '2', endReason: 'active' },
      NOW + RunningFlows.STALE_MS,
    );

    expect(running.sweep(NOW + RunningFlows.STALE_MS + 1)).toBe(1);
    expect(running.size).toBe(1);
  });
});

describe('fold', () => {
  it('folds a flow’s intervals into one row: one flow, every byte', () => {
    const at = (end: number) => ({ start: end - 60_000, end });
    const [row, ...rest] = fold(
      flows(
        NODE,
        observedFlow({ [`${P}end_reason`]: 'active' }, at(NOW - 120_000)),
        observedFlow({ [`${P}end_reason`]: 'active' }, at(NOW - 60_000)),
        observedFlow({ [`${P}end_reason`]: 'closed' }, at(NOW - 30_000)),
      ),
      new RunningFlows(),
      NOW,
    );

    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      nodeId: NODE,
      server: 'api.example.com',
      flows: 1,
      bytesToServer: 3 * 1_400,
      bytesToClient: 3 * 9_800,
      packetsToServer: 3 * 12,
      packetsToClient: 3 * 15,
      firstSeen: new Date(NOW - 180_000),
      lastSeen: new Date(NOW - 30_000),
    });
  });

  it('counts a flow running across two batches once', () => {
    const running = new RunningFlows();
    const first = fold(
      flows(NODE, observedFlow({ [`${P}end_reason`]: 'active' })),
      running,
      NOW,
    );
    const second = fold(flows(NODE, observedFlow()), running, NOW);

    expect(first[0].flows).toBe(1);
    expect(second[0].flows).toBe(0);
    expect(second[0].bytesToServer).toBe(1_400);
  });

  it('makes a row per handshake shape, and per node', () => {
    const rows = fold(
      [
        ...flows(
          NODE,
          observedFlow({ [`${P}id`]: 1 }),
          observedFlow({
            [`${P}id`]: 2,
            [`${P}key_exchange`]: 'classical',
            [`${P}group`]: 'x25519',
            [`${P}lagging`]: 'client',
          }),
          observedFlow({ [`${P}id`]: 3, 'tls.protocol.version': 'TLS 1.2' }),
          observedFlow({ [`${P}id`]: 4, 'process.executable.name': 'wget' }),
          observedFlow({ [`${P}id`]: 5, [`${P}role`]: 'server' }),
        ),
        ...flows(OTHER, observedFlow({ [`${P}id`]: 1 })),
      ],
      new RunningFlows(),
      NOW,
    );

    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.flows === 1)).toBe(true);
    // In the unique constraint's order, so two writers lock alike.
    const keys = rows.map(shapeKey);
    expect(keys).toEqual([...keys].sort());
  });

  it('keeps the latest record’s facts, ORs the offer, and widens the sightings', () => {
    const [row] = fold(
      flows(
        NODE,
        observedFlow(
          {
            [`${P}id`]: 2,
            [`${P}client_offered_pq`]: false,
            [`${P}tls.alpn`]: ['h2'],
            'anchor.peer': 'anchorpeer2',
          },
          { start: NOW - 50_000, end: NOW - 10_000 },
        ),
        observedFlow(
          { [`${P}id`]: 1, [`${P}tls.alpn`]: ['http/1.1'] },
          { start: NOW - 90_000, end: NOW - 40_000 },
        ),
      ),
      new RunningFlows(),
      NOW,
    );

    expect(row).toMatchObject({
      flows: 2,
      clientOfferedPq: true,
      peer: 'anchorpeer2',
      firstSeen: new Date(NOW - 90_000),
      lastSeen: new Date(NOW - 10_000),
    });
    expect(row.evidence['tls.alpn']).toEqual(['h2']);
  });

  it('holds a clock running fast to now', () => {
    const [row] = fold(
      flows(
        NODE,
        observedFlow({}, { start: NOW + 3_600_000, end: NOW + 7_200_000 }),
      ),
      new RunningFlows(),
      NOW,
    );

    expect(row.firstSeen).toEqual(new Date(NOW));
    expect(row.lastSeen).toEqual(new Date(NOW));
  });

  it('tie-breaks same-end records by start asc, then active before non-active endReason', () => {
    const running = new RunningFlows();
    const [row] = fold(
      flows(
        NODE,
        // Non-active closing record arrives first in the batch with the same end timestamp.
        observedFlow(
          {
            [`${P}id`]: 9,
            [`${P}end_reason`]: 'closed',
            'anchor.peer': 'anchorfinal',
          },
          { start: NOW - 50_000, end: NOW - 10_000 },
        ),
        // Interim active record arrives second in the batch with the exact same start and end.
        observedFlow(
          {
            [`${P}id`]: 9,
            [`${P}end_reason`]: 'active',
            'anchor.peer': 'anchorinterim',
          },
          { start: NOW - 50_000, end: NOW - 10_000 },
        ),
      ),
      running,
      NOW,
    );

    // Active is processed before closed, so the final row keeps the closed record's facts
    // and the flow is removed from RunningFlows rather than leaked as still active.
    expect(row.flows).toBe(1);
    expect(row.peer).toBe('anchorfinal');
    expect(running.size).toBe(0);
  });
});
