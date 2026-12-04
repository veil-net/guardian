import { Injectable } from '@nestjs/common';

import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { PrometheusClient, type Sample } from './prometheus.client';
import { nodeSelector, nodesMatcher } from './promql';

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

  /** A realm's largest flows: see `realmFlows`. */
  realm(members: Member[], window: FlowWindow, top: number) {
    return realmFlows(this.prometheus, members, window, top);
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

    const [outBytes, inBytes, outPackets, inPackets, circuits] =
      await Promise.all([
        totals('anchor_flow_out_bytes_total', FLOW_KEY),
        totals('anchor_flow_in_bytes_total', FLOW_KEY),
        totals('anchor_flow_out_packets_total', FLOW_KEY),
        totals('anchor_flow_in_packets_total', FLOW_KEY),
        totals(
          'anchor_circuit_bytes_total',
          'anchor_circuit_from, anchor_circuit_next',
        ),
      ]);

    // Named after Prometheus answers, and only the AnchorIDs it answered with:
    // a node's peers and hops, not the fleet.
    const anchorIds = new Set<string>();
    for (const sample of [
      ...outBytes,
      ...inBytes,
      ...outPackets,
      ...inPackets,
    ]) {
      if (sample.labels.anchor_peer) anchorIds.add(sample.labels.anchor_peer);
    }
    for (const { labels } of circuits) {
      if (labels.anchor_circuit_from) anchorIds.add(labels.anchor_circuit_from);
      if (labels.anchor_circuit_next) anchorIds.add(labels.anchor_circuit_next);
    }
    const names = anchorIds.size
      ? await this.nodes.namesByAnchorId([...anchorIds])
      : new Map<string, string>();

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

/** One flow across a realm, from whichever member saw it, its bytes both ways. */
export interface RealmFlowRow {
  /** The member that reported it. */
  node: string;
  nodeName: string | null;
  peer: string;
  peerName: string | null;
  transport: string;
  source: string;
  destination: string;
  port: string | null;
  bytes: number;
  /**
   * The AnchorID of the node at the end that opened it: the member where it
   * was the flow's client, its peer where it served it (the peer may carry it
   * for a host behind it); null where no report says (a flow a member routed,
   * or a role not read).
   */
  client: string | null;
}

/** The most flows a realm's answer carries. */
export const MAX_REALM_FLOWS = 500;

/** A realm member, as the realm's flows name them. */
export interface Member {
  id: string;
  anchorId: string;
  name: string;
}

/**
 * A realm's largest flows, across its members: `topk` in PromQL over every
 * member's series, by bytes both ways, so the answer is bounded however large
 * the realm. Found by its members' `guardian_node`, never by a realm label
 * (`nodesMatcher`). A flow between two members is reported by both, and
 * counted once (`joinRealmFlows`). How many flows lie past the largest is not
 * known, and not said: `topk` answers its top alone.
 */
export async function realmFlows(
  prometheus: PrometheusClient,
  members: Member[],
  window: FlowWindow,
  top: number,
): Promise<{ flows: RealmFlowRow[] }> {
  const matcher = nodesMatcher(members.map((m) => m.id));
  if (!matcher) return { flows: [] };
  // Twice the rows asked for: a flow between two members comes twice, and
  // is kept once. Ranked whole, whatever its role, then read by role: a flow
  // counted before the collector kept the role and after is two series, which
  // `joinRealmFlows` sums, never two halves ranked apart.
  const bytes = `last_over_time({__name__=~"anchor_flow_(out|in)_bytes_total", ${matcher}}[${WINDOWS[window]}])`;
  const samples = await prometheus.instant(
    `sum by (guardian_node, ${FLOW_KEY}, anchor_flow_role) (${bytes}) ` +
      `and on (guardian_node, ${FLOW_KEY}) ` +
      `topk(${Math.min(top, MAX_REALM_FLOWS) * 2}, sum by (guardian_node, ${FLOW_KEY}) (${bytes}))`,
  );
  return {
    flows: joinRealmFlows(samples, members).slice(
      0,
      Math.min(top, MAX_REALM_FLOWS),
    ),
  };
}

/**
 * Samples keyed by member and flow into rows, largest first. Two members see
 * the same flow -- one sending, one receiving, each naming the other as its
 * peer -- and it is kept once, under the member with the lower AnchorID, its
 * opener from whichever report says. A member's series of one flow under two
 * roles (one counted before the collector kept the role) are one report, their
 * bytes summed.
 */
export function joinRealmFlows(
  samples: Sample[],
  members: Member[],
): RealmFlowRow[] {
  const byNode = new Map(members.map((m) => [m.id, m]));
  const byAnchor = new Map(members.map((m) => [m.anchorId, m]));

  // Each member's report of each flow.
  const reports = new Map<string, { key: string; row: RealmFlowRow }>();
  for (const s of samples) {
    const l = s.labels;
    const member = byNode.get(l.guardian_node ?? '');
    if (!member) continue;
    const peer = l.anchor_peer ?? '';
    const flowKey = [
      l.network_transport,
      l.source_address,
      l.destination_address,
      l.destination_port,
      l.anchor_flow_source_ipv4,
      l.anchor_flow_destination_ipv4,
    ]
      .map((v) => v ?? '')
      .join('\u0000');
    const ends = byAnchor.has(peer)
      ? [member.anchorId, peer].sort().join('\u0000')
      : `${member.anchorId}\u0000${peer}`;
    const key = `${ends}\u0000${flowKey}`;
    const role = l.anchor_flow_role;
    const client =
      role === 'client' ? member.anchorId : role === 'server' ? peer : null;
    const report = `${member.id}\u0000${key}`;
    const held = reports.get(report);
    if (held) {
      held.row.bytes += s.value;
      held.row.client ??= client;
      continue;
    }
    reports.set(report, {
      key,
      row: {
        node: member.id,
        nodeName: member.name,
        peer,
        peerName: byAnchor.get(peer)?.name ?? null,
        transport: l.network_transport ?? '',
        source: l.source_address ?? '',
        destination: l.destination_address ?? '',
        port: l.destination_port ?? null,
        bytes: s.value,
        client,
      },
    });
  }

  const kept = new Map<string, RealmFlowRow>();
  for (const { key, row } of reports.values()) {
    const held = kept.get(key);
    if (!held) kept.set(key, row);
    else if (
      byAnchor.has(row.peer) &&
      byNode.get(row.node)!.anchorId < row.peer
    )
      kept.set(key, {
        ...row,
        bytes: Math.max(row.bytes, held.bytes),
        client: row.client ?? held.client,
      });
    else {
      held.bytes = Math.max(held.bytes, row.bytes);
      held.client ??= row.client;
    }
  }
  return [...kept.values()].sort((a, b) => b.bytes - a.bytes);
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
