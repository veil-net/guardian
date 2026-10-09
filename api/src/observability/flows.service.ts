import { Injectable } from '@nestjs/common';

import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { PrometheusClient, type Sample } from './prometheus.client';
import { nodeSelector } from './promql';

/** One flow this node carried with a peer, as its flow records summed up. */
export interface FlowRow {
  /** The peer's full AnchorID, and its node name when it is one of ours. */
  peer: string;
  peerName: string | null;
  transport: string;
  source: string;
  destination: string;
  /** The destination port, or the ICMPv6 type and code; absent for some IP. */
  port: string | null;
  /** The IPv4 image of either end, for a host reached through a router. */
  sourceIpv4: string | null;
  destinationIpv4: string | null;
  outBytes: number;
  inBytes: number;
  outPackets: number;
  inPackets: number;
}

/** Traffic this node relayed between two hops: never addresses, only bytes. */
export interface CircuitRow {
  from: string;
  fromName: string | null;
  next: string;
  nextName: string | null;
  bytes: number;
}

export const WINDOWS = { '15m': '15m', '1h': '1h', '24h': '24h' } as const;
export type FlowWindow = keyof typeof WINDOWS;

/**
 * The most flows a response carries, largest first; the rest are counted, not
 * listed. The panel filters, sorts and pages these in the browser.
 */
export const MAX_FLOWS = 500;

/**
 * A node's flows, from the counters the collector makes of its flow records.
 *
 * **Totals since the collector first saw each flow, for the flows seen in the
 * window.** The collector turns each record's delta into a running total per
 * flow key (`collector/config.yaml`), so a short flow is a series that appears
 * at its final value — `increase()` would read that as zero and drop it. The
 * window chooses which flows are listed; the bytes are each flow's total as
 * tracked.
 *
 * Keyed by both ends, the transport, the destination port and the peer — never
 * the source port, which would be a series per connection.
 */
@Injectable()
export class FlowsService {
  constructor(
    private readonly prometheus: PrometheusClient,
    private readonly nodes: ConfluxNodeService,
  ) {}

  configured(): boolean {
    return this.prometheus.configured();
  }

  async flows(
    nodeId: string,
    window: FlowWindow,
  ): Promise<{ flows: FlowRow[]; circuits: CircuitRow[]; total: number }> {
    const selector = nodeSelector(nodeId);
    const totals = (metric: string, by: string) =>
      this.prometheus.instant(
        `sum by (${by}) (last_over_time(${metric}${selector}[${WINDOWS[window]}]))`,
      );

    const [outBytes, inBytes, outPackets, inPackets, circuits, names] =
      await Promise.all([
        totals('anchor_flow_out_bytes_total', FLOW_KEY),
        totals('anchor_flow_in_bytes_total', FLOW_KEY),
        totals('anchor_flow_out_packets_total', FLOW_KEY),
        totals('anchor_flow_in_packets_total', FLOW_KEY),
        totals(
          'anchor_circuit_bytes_total',
          'anchor_circuit_from, anchor_circuit_next',
        ),
        this.nodes.namesByAnchorId(),
      ]);

    const flows = joinFlows(
      { outBytes, inBytes, outPackets, inPackets },
      names,
    );

    return {
      flows: flows.slice(0, MAX_FLOWS),
      total: flows.length,
      circuits: circuits
        .map((s) => ({
          from: s.labels.anchor_circuit_from ?? '',
          fromName: names.get(s.labels.anchor_circuit_from ?? '') ?? null,
          next: s.labels.anchor_circuit_next ?? '',
          nextName: names.get(s.labels.anchor_circuit_next ?? '') ?? null,
          bytes: s.value,
        }))
        .sort((a, b) => b.bytes - a.bytes),
    };
  }
}

/** The labels a flow's counters are keyed by: see `collector/config.yaml`. */
const KEYS = [
  'anchor_peer',
  'network_transport',
  'source_address',
  'destination_address',
  'destination_port',
  'anchor_flow_source_ipv4',
  'anchor_flow_destination_ipv4',
] as const;
const FLOW_KEY = KEYS.join(', ');

/**
 * The four counters of each flow joined into one row, largest first by bytes
 * both ways.
 */
export function joinFlows(
  by: Record<'outBytes' | 'inBytes' | 'outPackets' | 'inPackets', Sample[]>,
  names: Map<string, string>,
): FlowRow[] {
  const rows = new Map<string, FlowRow>();
  const keyOf = (labels: Record<string, string>) =>
    KEYS.map((k) => labels[k] ?? '').join('\u0000');

  for (const field of [
    'outBytes',
    'inBytes',
    'outPackets',
    'inPackets',
  ] as const) {
    for (const sample of by[field]) {
      const key = keyOf(sample.labels);
      let row = rows.get(key);
      if (!row) {
        const l = sample.labels;
        row = {
          peer: l.anchor_peer ?? '',
          peerName: names.get(l.anchor_peer ?? '') ?? null,
          transport: l.network_transport ?? '',
          source: l.source_address ?? '',
          destination: l.destination_address ?? '',
          port: l.destination_port ?? null,
          sourceIpv4: l.anchor_flow_source_ipv4 ?? null,
          destinationIpv4: l.anchor_flow_destination_ipv4 ?? null,
          outBytes: 0,
          inBytes: 0,
          outPackets: 0,
          inPackets: 0,
        };
        rows.set(key, row);
      }
      row[field] = sample.value;
    }
  }

  return [...rows.values()].sort(
    (a, b) => b.outBytes + b.inBytes - (a.outBytes + a.inBytes),
  );
}
