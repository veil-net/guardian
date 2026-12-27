import { Injectable } from '@nestjs/common';

import { PrometheusClient, type Sample } from './prometheus.client';
import { escapeLabel as escape, nodesMatcher } from './promql';

/**
 * What one machine is reporting, as an operator reads it.
 *
 * Every field is nullable, and that is not laziness: a node that has never
 * reported has no value for any of them, and rendering a zero would say
 * "connected to nobody" where the truth is "we have not heard from it". The two
 * look identical on a dashboard and mean opposite things.
 */
export interface NodeTelemetry {
  /** Whether anything has been received from this node at all. */
  reporting: boolean;

  /**
   * When the most recent sample was taken, from the node's own clock as the
   * collector recorded it. Null when nothing has arrived.
   */
  lastSeen: string | null;

  connections: number | null;
  peersKnown: number | null;
  neighbours: number | null;

  /**
   * anchor's reachability classification, numbered as the proto's
   * `Reachability` is (1 unknown … 4 symmetric NAT), which is what an in-band
   * reading carries. The `anchor_reachability` gauge counts from 0 — the
   * daemon's own enum — so a Prometheus reading is moved up one to match, and
   * the merge (`telemetry.merge.ts`) never mixes the two numberings.
   */
  reachability: number | null;

  overlayMtuBytes: number | null;
  routesServed: number | null;
  relayCircuits: number | null;
}

/**
 * The gauges guardian reads, and no others.
 *
 * anchor exports every metric `metrics.go` names, and the node panel charts
 * each one (`node-metrics.catalogue.ts`); no count of them is asserted here,
 * since the number moves with anchor. Almost all of them are counters that
 * answer "how often" and belong on a graph. These seven answer "what is this
 * machine doing now", which is the question a fleet listing and a node page
 * ask.
 *
 * Everything else is in Prometheus and reachable with PromQL. Guardian does not
 * proxy it, and adding a passthrough query endpoint would put an unauthenticated
 * expression language behind an authenticated route.
 */
const GAUGES = {
  connections: 'anchor_connections',
  peersKnown: 'anchor_peers_known',
  neighbours: 'anchor_neighbors',
  reachability: 'anchor_reachability',
  overlayMtuBytes: 'anchor_overlay_mtu_bytes',
  routesServed: 'anchor_routes_served',
  relayCircuits: 'anchor_relay_circuits',
} as const;

/** Each gauge's field, by the gauge's name. */
const FIELDS = new Map(
  (Object.entries(GAUGES) as [keyof typeof GAUGES, string][]).map(
    ([field, name]) => [name, field],
  ),
);

/** Every gauge at once, as a `__name__` alternation. The names are fixed. */
const NAMES = Object.values(GAUGES).join('|');

/** The label the export block stamps on every series. See `exportBlock`. */
const NODE_LABEL = 'guardian_node';

@Injectable()
export class TelemetryService {
  constructor(private readonly prometheus: PrometheusClient) {}

  configured(): boolean {
    return this.prometheus.configured();
  }

  /**
   * Every node in one realm, in one round of queries rather than one per node.
   *
   * A fleet page asks about every machine at once, so the query names them all
   * and the results are grouped here. Querying per node would be N round trips
   * to answer one screen, and the N is the size of the fleet. The nodes are
   * the realm's as the database has them, never its `guardian_realm` label,
   * which the node wrote itself (`nodesMatcher`).
   */
  async forNodes(
    nodeIds: readonly string[],
  ): Promise<Map<string, NodeTelemetry>> {
    const matcher = nodesMatcher(nodeIds);

    return matcher ? this.collect(matcher) : new Map();
  }

  /** One node, for its own page. */
  async forNode(nodeId: string): Promise<NodeTelemetry> {
    const all = await this.collect(`${NODE_LABEL}="${escape(nodeId)}"`);

    return all.get(nodeId) ?? empty();
  }

  /** Two queries, whatever the fleet: when each node was seen, and its gauges. */
  private async collect(matcher: string): Promise<Map<string, NodeTelemetry>> {
    // `timestamp()` rather than the value's own timestamp, which for an instant
    // query is the evaluation time and would read as "seen just now" for a
    // machine that stopped reporting an hour ago.
    const [seen, gauges] = await Promise.all([
      this.prometheus.instant(`timestamp(${GAUGES.connections}{${matcher}})`),
      this.prometheus.instant(`{__name__=~"${NAMES}",${matcher}}`),
    ]);

    const out = new Map<string, NodeTelemetry>();
    const maxSeenByNode = new Map<string, number>();
    const seenBySeries = new Map<string, number>();
    const fieldTs = new Map<string, number>();

    const at = (sample: Sample) => sample.labels[NODE_LABEL];

    for (const sample of seen) {
      const node = at(sample);
      if (!node) continue;

      const sk = `${node}\0${seriesKey(sample.labels)}`;
      const prevSeriesTs = seenBySeries.get(sk);
      if (prevSeriesTs === undefined || sample.value > prevSeriesTs) {
        seenBySeries.set(sk, sample.value);
      }

      const prevNodeTs = maxSeenByNode.get(node);
      if (prevNodeTs === undefined || sample.value > prevNodeTs) {
        maxSeenByNode.set(node, sample.value);
        out.set(node, {
          ...empty(),
          reporting: true,
          lastSeen: new Date(sample.value * 1000).toISOString(),
        });
      }
    }

    for (const sample of gauges) {
      const node = at(sample);
      const field = FIELDS.get(sample.labels.__name__);
      if (!node || !field) continue;

      const sampleTs =
        seenBySeries.get(`${node}\0${seriesKey(sample.labels)}`) ?? -Infinity;
      const fk = `${node}\0${field}`;
      const prevTs = fieldTs.get(fk);
      if (prevTs !== undefined && sampleTs <= prevTs) continue;
      fieldTs.set(fk, sampleTs);

      const entry = out.get(node) ?? { ...empty(), reporting: true };
      // The gauge counts from 0, the field from 1: see `reachability`.
      entry[field] = field === 'reachability' ? sample.value + 1 : sample.value;
      out.set(node, entry);
    }

    return out;
  }
}

function seriesKey(labels: Record<string, string>): string {
  return Object.keys(labels)
    .filter((k) => k !== '__name__')
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join('\0');
}

const empty = (): NodeTelemetry => ({
  reporting: false,
  lastSeen: null,
  connections: null,
  peersKnown: null,
  neighbours: null,
  reachability: null,
  overlayMtuBytes: null,
  routesServed: null,
  relayCircuits: null,
});
