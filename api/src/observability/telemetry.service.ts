import { Injectable } from '@nestjs/common';

import { PrometheusClient, type Sample } from './prometheus.client';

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
   * anchor's reachability classification, as a number. Carried through rather
   * than named here, because anchor documents the values and a second mapping
   * in this file is one that drifts from it.
   */
  reachability: number | null;

  overlayMtuBytes: number | null;
  routesServed: number | null;
  relayCircuits: number | null;
}

/**
 * The gauges guardian reads, and no others.
 *
 * anchor exports sixty-six metrics — its own documentation says fifty-one and
 * its operations guide says fifty-six, which is why no number is asserted
 * anywhere in this repository. Almost all of them are counters that answer
 * "how often" and belong on a graph. These seven answer "what is this machine
 * doing now", which is the question a fleet listing and a node page ask.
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

/** The label the export block stamps on every series. See `exportConfig`. */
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
   * A fleet page asks about every machine at once, so the query is scoped by
   * realm and the results are grouped here. Querying per node would be N round
   * trips to answer one screen, and the N is the size of the fleet.
   */
  async forRealm(realmId: string): Promise<Map<string, NodeTelemetry>> {
    return this.collect(`{guardian_realm="${escape(realmId)}"}`);
  }

  /** One node, for its own page. */
  async forNode(nodeId: string): Promise<NodeTelemetry> {
    const all = await this.collect(`{${NODE_LABEL}="${escape(nodeId)}"}`);

    return all.get(nodeId) ?? empty();
  }

  private async collect(selector: string): Promise<Map<string, NodeTelemetry>> {
    const names = Object.values(GAUGES);

    // `timestamp()` rather than the value's own timestamp, which for an instant
    // query is the evaluation time and would read as "seen just now" for a
    // machine that stopped reporting an hour ago.
    const queries = [
      `timestamp(${GAUGES.connections}${selector})`,
      ...names.map((name) => `${name}${selector}`),
    ];

    const [seen, ...gauges] = await Promise.all(
      queries.map((q) => this.prometheus.instant(q)),
    );

    const out = new Map<string, NodeTelemetry>();

    const at = (sample: Sample) => sample.labels[NODE_LABEL];

    for (const sample of seen) {
      const node = at(sample);
      if (!node) continue;

      out.set(node, {
        ...empty(),
        reporting: true,
        lastSeen: new Date(sample.value * 1000).toISOString(),
      });
    }

    names.forEach((name, index) => {
      const field = (Object.keys(GAUGES) as (keyof typeof GAUGES)[])[index];

      for (const sample of gauges[index]) {
        const node = at(sample);
        if (!node) continue;

        const entry = out.get(node) ?? { ...empty(), reporting: true };
        entry[field] = sample.value;
        out.set(node, entry);
      }
    });

    return out;
  }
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

/**
 * Escapes a label value for a PromQL matcher.
 *
 * The values interpolated here are a UUID and anchor's own realm identifier, so
 * neither can contain a quote today — which is exactly the reasoning that stops
 * being true the first time somebody passes one of these a name. Escaped
 * anyway, because a matcher built by string concatenation is an injection site
 * whatever is currently on the other end of it.
 */
function escape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
