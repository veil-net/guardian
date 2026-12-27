import type { ObservedFlow } from './otlp.logs';

/**
 * Observed flows folded into inventory rows: pure, so a batch's arithmetic is
 * tested without a database, and the service writes what comes out in one
 * statement.
 */

/** How long a row is kept after it was last seen. */
export const RETENTION_MS = 90 * 86_400_000;

/** The columns that tell two rows apart, in the unique constraint's order. */
export interface RowShape {
  nodeId: string;
  source: 'interfaces' | 'overlay';
  role: string;
  server: string;
  serverPort: number;
  transport: string;
  protocol: string | null;
  application: string | null;
  keyExchange: string;
  group: string | null;
  lagging: string | null;
  tlsVersion: string | null;
  cipher: string | null;
}

/** One row's worth of a batch: added to what the row holds, or a new row. */
export interface RowDelta extends RowShape {
  flows: number;
  bytesToServer: number;
  bytesToClient: number;
  packetsToServer: number;
  packetsToClient: number;
  clientOfferedPq: boolean;
  standing: string | null;
  authentication: string | null;
  peer: string | null;
  unit: string | null;
  evidence: Record<string, string | number | boolean | string[]>;
  firstSeen: Date;
  lastSeen: Date;
}

/** The unique constraint's columns, as one string to group and sort by. */
export function shapeKey(s: RowShape): string {
  return JSON.stringify([
    s.nodeId,
    s.source,
    s.role,
    s.server,
    s.serverPort,
    s.transport,
    s.protocol,
    s.application,
    s.keyExchange,
    s.group,
    s.lagging,
    s.tlsVersion,
    s.cipher,
  ]);
}

/** A record, as `RunningFlows` reads it. */
type FlowRecord = Pick<ObservedFlow, 'nodeId' | 'flowId' | 'endReason'>;

/**
 * Which flows are under way, so a flow is counted once, from its first record,
 * however many intervals it is reported for — as anchor's own inventory counts
 * them (`internal/observe/inventory.go`).
 *
 * A flow goes on the list at an `active` record and off it at the record that
 * ends it. In memory, because it is a few bytes per open flow and nothing
 * durable: an API restart forgets it, and a flow running across one is counted
 * twice. One that stops reporting without an end (the machine went away) is
 * swept after `STALE_MS`.
 */
export class RunningFlows {
  /** `node flow` → when its last record arrived, ms. */
  private readonly seen = new Map<string, number>();

  /** The longest a running flow goes without a record before it is forgotten. */
  static readonly STALE_MS = 60 * 60 * 1000;

  /** Whether this record begins a flow not already counted, and notes it. */
  first(flow: FlowRecord, now: number): boolean {
    const key = `${flow.nodeId} ${flow.flowId}`;
    const running = this.seen.has(key);
    if (flow.endReason === 'active') this.seen.set(key, now);
    else this.seen.delete(key);
    return !running;
  }

  /**
   * One batch's notes: `first` as above, keeping what each flow it touches was
   * before, so a batch whose rows were not written is taken back (`undo`) and
   * counted when the collector sends it again. The undoing restores what was
   * there before the batch, which is exact only while no other batch's notes
   * lie between: batches are folded and written one at a time
   * (`InventoryService`), each one's undo before the next one's notes.
   */
  batch(): Pick<RunningFlows, 'first'> & { undo(): void } {
    const before = new Map<string, number | undefined>();
    return {
      first: (flow, now) => {
        const key = `${flow.nodeId} ${flow.flowId}`;
        if (!before.has(key)) before.set(key, this.seen.get(key));
        return this.first(flow, now);
      },
      undo: () => {
        for (const [key, at] of before) {
          if (at === undefined) this.seen.delete(key);
          else this.seen.set(key, at);
        }
      },
    };
  }

  /** Forgets flows that have said nothing since `STALE_MS` before `now`. */
  sweep(now: number): number {
    let forgotten = 0;
    for (const [key, at] of this.seen) {
      if (now - at > RunningFlows.STALE_MS) {
        this.seen.delete(key);
        forgotten += 1;
      }
    }
    return forgotten;
  }

  get size(): number {
    return this.seen.size;
  }
}

/**
 * A batch's flows as one delta per row, in a stable order: by the unique
 * constraint's columns, so two batches written at once take their row locks in
 * the same order and cannot deadlock.
 *
 * Records are taken in the order they ended, so "the latest record's" facts —
 * evidence, standing, authentication, peer, unit — are the latest's, and a
 * flow's first record is the one counted. Times are clamped to `now`: a
 * machine's clock running fast would otherwise make a row that is never
 * pruned and always the latest.
 */
export function fold(
  flows: ObservedFlow[],
  running: Pick<RunningFlows, 'first'>,
  now: number,
): RowDelta[] {
  const rows = new Map<string, RowDelta>();
  const ordered = [...flows].sort(
    (a, b) =>
      a.end.getTime() - b.end.getTime() ||
      a.start.getTime() - b.start.getTime() ||
      (a.endReason === 'active' ? 0 : 1) - (b.endReason === 'active' ? 0 : 1),
  );

  for (const f of ordered) {
    const lastSeen = new Date(Math.min(f.end.getTime(), now));
    const firstSeen = new Date(Math.min(f.start.getTime(), lastSeen.getTime()));
    const shape: RowShape = {
      nodeId: f.nodeId,
      source: f.source,
      role: f.role,
      server: f.server,
      serverPort: f.serverPort,
      transport: f.transport,
      protocol: f.protocol,
      application: f.application,
      keyExchange: f.keyExchange,
      group: f.group,
      lagging: f.lagging,
      tlsVersion: f.tlsVersion,
      cipher: f.cipher,
    };
    const key = shapeKey(shape);
    const counted = running.first(f, now) ? 1 : 0;
    const row = rows.get(key);

    if (!row) {
      rows.set(key, {
        ...shape,
        flows: counted,
        bytesToServer: f.bytesToServer,
        bytesToClient: f.bytesToClient,
        packetsToServer: f.packetsToServer,
        packetsToClient: f.packetsToClient,
        clientOfferedPq: f.clientOfferedPq,
        standing: f.standing,
        authentication: f.authentication,
        peer: f.peer,
        unit: f.unit,
        evidence: f.evidence,
        firstSeen,
        lastSeen,
      });
      continue;
    }

    row.flows += counted;
    row.bytesToServer += f.bytesToServer;
    row.bytesToClient += f.bytesToClient;
    row.packetsToServer += f.packetsToServer;
    row.packetsToClient += f.packetsToClient;
    row.clientOfferedPq ||= f.clientOfferedPq;
    row.standing = f.standing ?? row.standing;
    row.authentication = f.authentication ?? row.authentication;
    row.peer = f.peer ?? row.peer;
    row.unit = f.unit ?? row.unit;
    row.evidence = f.evidence;
    if (firstSeen < row.firstSeen) row.firstSeen = firstSeen;
    if (lastSeen > row.lastSeen) row.lastSeen = lastSeen;
  }

  return [...rows.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, row]) => row);
}
