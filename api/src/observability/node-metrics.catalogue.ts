/**
 * Every metric anchor exports, as the node panel charts it from Prometheus.
 *
 * **The only PromQL the history route runs is written here.** Each entry is a
 * function of a node's selector and a rate window, both built on this side —
 * nothing a request carries reaches a query but the node's id, escaped. That is
 * what lets the panel draw a node's whole history without this API proxying an
 * expression language.
 *
 * One measure per chart, or a pair sharing a unit (sent and received), never
 * two scales on one axis. How each kind is drawn:
 *
 * - a counter as its per-second rate, summed over its labels;
 * - a gauge as its value;
 * - a running total anchor reports as a gauge (`anchor_forward_failures`, the
 *   IPv4-in-IPv6 wrapper's packet counts) as its rate of change, `deriv`;
 * - a histogram as its mean, `_sum / _count`: anchord sets no buckets, so the
 *   SDK's millisecond defaults apply to values in seconds and no percentile is
 *   worth reading;
 * - a labelled metric as its total, with a breakdown by its label beside it.
 *
 * The names are anchor's (`metrics.go`), checked against the pinned commit in
 * each maintenance pass (see the skill's siblings.md).
 */

export type Unit =
  | 'count'
  | 'per_second'
  | 'bytes'
  | 'bytes_per_second'
  | 'seconds'
  /**
   * anchor's reachability class, numbered as the proto's `Reachability` is: 1
   * unknown, 2 public, 3 cone NAT, 4 symmetric NAT. The `anchor_reachability`
   * gauge counts from 0 (the daemon's own enum), so it is moved up one where it
   * is read, and every answer here uses the one numbering an in-band reading
   * carries.
   */
  | 'reachability';

export const GROUPS = [
  'Connectivity',
  'Traffic',
  'Relay',
  'Drops & errors',
  'Handshakes & admission',
  'NAT traversal & recovery',
  'Routing & host',
  'Resources',
  'Latency',
  'Orders',
  'LAN discovery',
  'Observer',
  'Policy',
  'Data',
  'Host defense',
] as const;

export type Group = (typeof GROUPS)[number];

type Expr = (selector: string, window: string) => string;

export interface SeriesSpec {
  key: string;
  label: string;
  expr: Expr;
}

export interface ChartSpec {
  id: string;
  group: Group;
  title: string;
  unit: Unit;
  /** One series, or two that share the unit. */
  series: SeriesSpec[];
  /** A labelled metric: the same measure, by this label. */
  by?: { label: string; expr: (selector: string, window: string) => string };
}

const gauge =
  (name: string): Expr =>
  (s) =>
    `sum(${name}${s})`;
const rate =
  (name: string): Expr =>
  (s, w) =>
    `sum(rate(${name}${s}[${w}]))`;
const deriv =
  (name: string): Expr =>
  (s, w) =>
    `sum(deriv(${name}${s}[${w}]))`;
const mean =
  (histogram: string): Expr =>
  (s, w) =>
    `sum(rate(${histogram}_sum${s}[${w}])) / sum(rate(${histogram}_count${s}[${w}]))`;

const one = (
  id: string,
  group: Group,
  title: string,
  unit: Unit,
  expr: Expr,
): ChartSpec => ({
  id,
  group,
  title,
  unit,
  series: [{ key: id, label: title, expr }],
});

const pair = (
  id: string,
  group: Group,
  title: string,
  unit: Unit,
  a: [string, Expr],
  b: [string, Expr],
): ChartSpec => ({
  id,
  group,
  title,
  unit,
  series: [
    { key: `${id}-a`, label: a[0], expr: a[1] },
    { key: `${id}-b`, label: b[0], expr: b[1] },
  ],
});

/** A labelled counter: its total rate, and its rate by `label`. */
const byRate = (
  id: string,
  group: Group,
  title: string,
  name: string,
  label: string,
): ChartSpec => ({
  ...one(id, group, title, 'per_second', rate(name)),
  by: {
    label,
    expr: (s, w) => `sum by (${label}) (rate(${name}${s}[${w}]))`,
  },
});

/** A labelled gauge: its total, and its value by `label`. */
const byGauge = (
  id: string,
  group: Group,
  title: string,
  name: string,
  label: string,
): ChartSpec => ({
  ...one(id, group, title, 'count', gauge(name)),
  by: { label, expr: (s) => `sum by (${label}) (${name}${s})` },
});

export const CATALOGUE: ChartSpec[] = [
  // --- connectivity ---------------------------------------------------------
  one(
    'connections',
    'Connectivity',
    'Connections',
    'count',
    gauge('anchor_connections'),
  ),
  one(
    'peers',
    'Connectivity',
    'Peers known',
    'count',
    gauge('anchor_peers_known'),
  ),
  one(
    'peers-isolated',
    'Connectivity',
    'Peers isolated',
    'count',
    gauge('anchor_peers_isolated'),
  ),
  one(
    'neighbours',
    'Connectivity',
    'Neighbours',
    'count',
    gauge('anchor_neighbors'),
  ),
  one(
    'segment',
    'Connectivity',
    'Segment members',
    'count',
    gauge('anchor_segment_members'),
  ),
  one(
    'mtu',
    'Connectivity',
    'Overlay MTU',
    'bytes',
    gauge('anchor_overlay_mtu_bytes'),
  ),
  one(
    'reachability',
    'Connectivity',
    'Reachability',
    'reachability',
    // The gauge counts from 0; the unit counts from 1. See `Unit`.
    (s) => `max(anchor_reachability${s}) + 1`,
  ),

  // --- traffic --------------------------------------------------------------
  pair(
    'messages',
    'Traffic',
    'Messages',
    'per_second',
    ['sent', rate('anchor_messages_sent_total')],
    ['received', rate('anchor_messages_received_total')],
  ),
  one(
    'messages-failed',
    'Traffic',
    'Messages failed',
    'per_second',
    rate('anchor_messages_failed_total'),
  ),
  pair(
    'frames',
    'Traffic',
    'Frames',
    'per_second',
    ['sent', rate('anchor_frames_sent_total')],
    ['received', rate('anchor_frames_received_total')],
  ),
  one(
    'frames-flooded',
    'Traffic',
    'Frames flooded',
    'per_second',
    rate('anchor_frames_flooded_total'),
  ),
  one(
    'frames-batched',
    'Traffic',
    'Frames batched',
    'per_second',
    rate('anchor_frames_batched_total'),
  ),
  one(
    'frames-degraded',
    'Traffic',
    'Frames degraded to streams',
    'per_second',
    rate('anchor_frames_degraded_total'),
  ),
  one(
    'stations',
    'Traffic',
    'Switch stations',
    'count',
    gauge('anchor_switch_stations'),
  ),

  // --- relay ----------------------------------------------------------------
  one(
    'relay-circuits',
    'Relay',
    'Relay circuits',
    'count',
    gauge('anchor_relay_circuits'),
  ),
  one(
    'relay-bytes',
    'Relay',
    'Relayed',
    'bytes_per_second',
    rate('anchor_relay_bytes_total'),
  ),
  one(
    'frames-relayed',
    'Relay',
    'Frames relayed',
    'per_second',
    rate('anchor_frames_relayed_total'),
  ),
  byRate(
    'relay-refused',
    'Relay',
    'Relay refused',
    'anchor_relay_refused_total',
    'reason',
  ),
  one(
    'circuits-torn',
    'Relay',
    'Circuits torn down',
    'per_second',
    rate('anchor_circuits_torn_total'),
  ),
  one(
    'circuits-refused',
    'Relay',
    'Circuits refused',
    'per_second',
    rate('anchor_circuits_refused_total'),
  ),
  pair(
    'circuit-signals',
    'Relay',
    'Circuit signals',
    'per_second',
    ['forwarded', rate('anchor_circuit_signals_forwarded_total')],
    ['dropped', rate('anchor_circuit_signals_dropped_total')],
  ),
  one(
    'circuit-signals-failed',
    'Relay',
    'Circuit signals failed',
    'per_second',
    rate('anchor_circuit_signals_failed_total'),
  ),
  one(
    'stale-certs',
    'Relay',
    'Stale circuit certificates',
    'per_second',
    rate('anchor_stale_circuit_certs_total'),
  ),
  one(
    'circuit-records-lost',
    'Relay',
    'Circuit records lost',
    'per_second',
    rate('anchor_circuit_records_lost_total'),
  ),

  // --- drops & errors -------------------------------------------------------
  byRate(
    'frames-dropped',
    'Drops & errors',
    'Frames dropped',
    'anchor_frames_dropped_total',
    'reason',
  ),
  byRate(
    'frames-marked',
    'Drops & errors',
    'Frames ECN-marked',
    'anchor_frames_marked_total',
    'peer',
  ),
  one(
    'blackholed',
    'Drops & errors',
    'Packets blackholed',
    'per_second',
    rate('anchor_packets_blackholed_total'),
  ),
  one(
    'frames-refused',
    'Drops & errors',
    'Frames refused',
    'per_second',
    rate('anchor_frames_refused_total'),
  ),
  one(
    'datagram-errors',
    'Drops & errors',
    'Datagram errors',
    'per_second',
    rate('anchor_datagram_errors_total'),
  ),
  one(
    'datagram-receivers',
    'Drops & errors',
    'Datagram receivers ended',
    'per_second',
    rate('anchor_datagram_receivers_ended_total'),
  ),
  one(
    'uplink-lost',
    'Drops & errors',
    'Uplink frames lost',
    'per_second',
    rate('anchor_uplink_frames_lost_total'),
  ),
  one(
    'sessions-forgotten',
    'Drops & errors',
    'Sessions forgotten',
    'per_second',
    rate('anchor_sessions_forgotten_total'),
  ),
  one(
    'session-reports-failed',
    'Drops & errors',
    'Unknown-session reports failed',
    'per_second',
    rate('anchor_session_unknown_reports_failed_total'),
  ),
  one(
    'events-dropped',
    'Drops & errors',
    'Events dropped',
    'per_second',
    rate('anchor_events_dropped_total'),
  ),
  one(
    'metric-records-dropped',
    'Drops & errors',
    'Metric records dropped',
    'per_second',
    rate('anchor_metric_records_dropped_total'),
  ),

  // --- handshakes & admission -----------------------------------------------
  pair(
    'handshakes',
    'Handshakes & admission',
    'Handshakes',
    'per_second',
    ['completed', rate('anchor_handshakes_total')],
    ['failed', rate('anchor_handshake_failures_total')],
  ),
  one(
    'not-admitted',
    'Handshakes & admission',
    'Handshakes not admitted',
    'per_second',
    rate('anchor_handshakes_not_admitted_total'),
  ),
  one(
    'knocks-admitted',
    'Handshakes & admission',
    'Knocks admitted',
    'per_second',
    rate('anchor_knocks_admitted_total'),
  ),
  byRate(
    'knocks-refused',
    'Handshakes & admission',
    'Knocks refused',
    'anchor_knocks_refused_total',
    'reason',
  ),
  one(
    'knock-chunks',
    'Handshakes & admission',
    'Knock chunks',
    'per_second',
    rate('anchor_knock_chunks_total'),
  ),
  byRate(
    'knock-chunks-refused',
    'Handshakes & admission',
    'Knock chunks refused',
    'anchor_knock_chunks_refused_total',
    'reason',
  ),
  byRate(
    'gate-dropped',
    'Handshakes & admission',
    'Dropped at admission',
    'anchor_gate_dropped_total',
    'reason',
  ),
  one(
    'introductions-failed',
    'Handshakes & admission',
    'Inbound introductions failed',
    'per_second',
    rate('anchor_inbound_introductions_failed_total'),
  ),
  one(
    'dial-backs',
    'Handshakes & admission',
    'Dial-backs',
    'per_second',
    rate('anchor_dial_backs_total'),
  ),
  one(
    'dials-deferred',
    'Handshakes & admission',
    'Dials deferred',
    'per_second',
    rate('anchor_dials_deferred_total'),
  ),
  one(
    'duplicate-races',
    'Handshakes & admission',
    'Duplicate connection races',
    'per_second',
    rate('anchor_duplicate_races_total'),
  ),
  one(
    'bootstrap-refused',
    'Handshakes & admission',
    'Bootstrap addresses refused',
    'per_second',
    rate('anchor_bootstrap_refused_total'),
  ),

  // --- NAT traversal & recovery ---------------------------------------------
  pair(
    'punches',
    'NAT traversal & recovery',
    'Hole punches',
    'per_second',
    ['attempted', rate('anchor_punch_attempts_total')],
    ['succeeded', rate('anchor_punch_successes_total')],
  ),
  pair(
    'punches-held',
    'NAT traversal & recovery',
    'Punches held back',
    'per_second',
    ['suppressed', rate('anchor_punch_suppressed_total')],
    ['deferred', rate('anchor_punch_deferred_total')],
  ),
  pair(
    'paths',
    'NAT traversal & recovery',
    'Paths recovered',
    'per_second',
    ['rebuilt', rate('anchor_paths_rebuilt_total')],
    ['unrecovered', rate('anchor_paths_unrecovered_total')],
  ),
  one(
    'paths-silenced',
    'NAT traversal & recovery',
    'Paths silenced',
    'per_second',
    rate('anchor_paths_silenced_total'),
  ),
  one(
    'reach-changed',
    'NAT traversal & recovery',
    'Reachability changes',
    'per_second',
    rate('anchor_reach_changed_total'),
  ),
  one(
    'peers-moved',
    'NAT traversal & recovery',
    'Peers moved',
    'per_second',
    rate('anchor_peers_moved_total'),
  ),

  // --- routing & host -------------------------------------------------------
  pair(
    'routes',
    'Routing & host',
    'Routes',
    'count',
    ['served', gauge('anchor_routes_served')],
    ['accepted', gauge('anchor_routes_accepted')],
  ),
  // Of the routes accepted, those in the stack's table now: all of them but
  // members' images past thirty-two, which are installed while something uses
  // them (anchor's internal/netstack demand.go).
  pair(
    'routes-installed',
    'Routing & host',
    'Routes installed',
    'count',
    ['accepted', gauge('anchor_routes_accepted')],
    ['installed', gauge('anchor_routes_installed')],
  ),
  one(
    'route-groups',
    'Routing & host',
    'Route groups',
    'count',
    gauge('anchor_route_groups'),
  ),
  one(
    'host-routes',
    'Routing & host',
    'Host routes',
    'count',
    gauge('anchor_host_routes'),
  ),
  one(
    'searches-truncated',
    'Routing & host',
    'Route searches truncated',
    'per_second',
    rate('anchor_searches_truncated_total'),
  ),
  one(
    'forwarded-flows',
    'Routing & host',
    'Forwarded flows',
    'count',
    gauge('anchor_forwarded_flows'),
  ),
  one(
    'forward-failures',
    'Routing & host',
    'Forward failures',
    'per_second',
    deriv('anchor_forward_failures'),
  ),
  one(
    'router-host',
    'Routing & host',
    'Router host',
    'count',
    gauge('anchor_router_host'),
  ),
  byRate(
    'router-host-failures',
    'Routing & host',
    'Router host failures',
    'anchor_router_host_failures_total',
    'stage',
  ),
  one(
    'host-ports',
    'Routing & host',
    'Host ports',
    'count',
    gauge('anchor_host_ports'),
  ),
  one(
    'ipv4-clients',
    'Routing & host',
    'IPv4 clients',
    'count',
    gauge('anchor_ipv4_clients'),
  ),
  one(
    'ipv4-flows',
    'Routing & host',
    'IPv4 flows',
    'count',
    gauge('anchor_ipv4_flows'),
  ),
  pair(
    'ipv4-packets',
    'Routing & host',
    'IPv4 packets',
    'per_second',
    ['wrapped', deriv('anchor_ipv4_wrapped')],
    ['unwrapped', deriv('anchor_ipv4_unwrapped')],
  ),
  one(
    'ipv4-refused',
    'Routing & host',
    'IPv4 packets refused',
    'per_second',
    deriv('anchor_ipv4_refused'),
  ),

  // --- resources --------------------------------------------------------------
  byGauge(
    'resources-held',
    'Resources',
    'Resources held',
    'anchor_resource_held',
    'kind',
  ),
  byRate(
    'resources-refused',
    'Resources',
    'Resources refused',
    'anchor_resource_refused_total',
    'kind',
  ),

  // --- latency --------------------------------------------------------------
  one(
    'rtt',
    'Latency',
    'Round trip, mean',
    'seconds',
    mean('anchor_rtt_seconds'),
  ),
  one(
    'path-cost',
    'Latency',
    'Path cost, mean',
    'seconds',
    mean('anchor_path_cost_seconds'),
  ),

  // --- orders ---------------------------------------------------------------
  byRate(
    'orders',
    'Orders',
    'Orders executed',
    'anchor_orders_carried_out_total',
    'kind',
  ),
  byRate(
    'orders-refused',
    'Orders',
    'Orders refused',
    'anchor_orders_refused_total',
    'reason',
  ),

  // --- LAN discovery --------------------------------------------------------
  byRate(
    'lan-peers',
    'LAN discovery',
    'LAN peers found',
    'anchor_lan_peers_found_total',
    'iface',
  ),
  one(
    'lan-answered',
    'LAN discovery',
    'LAN probes answered',
    'per_second',
    rate('anchor_lan_probes_answered_total'),
  ),
  byRate(
    'lan-refused',
    'LAN discovery',
    'LAN probes refused',
    'anchor_lan_probes_refused_total',
    'reason',
  ),
  one(
    'lan-groups',
    'LAN discovery',
    'LAN groups joined',
    'per_second',
    rate('anchor_lan_groups_joined_total'),
  ),

  // --- the observer: present on a machine brought up with --observe ----------
  // (cmd/anchord/internal/observer/observer.go, reported through the anchor's
  // own metrics). anchor's flow table, and its anchor_flows* names, are gone.
  byRate(
    'observed-flows',
    'Observer',
    'Flows observed',
    'anchor_observed_flows_total',
    'key_exchange',
  ),
  byGauge(
    'observed-flows-held',
    'Observer',
    'Flows held',
    'anchor_observed_flows',
    'source',
  ),
  one(
    'capture-dropped',
    'Observer',
    'Capture copies dropped',
    'per_second',
    rate('anchor_observe_capture_dropped_total'),
  ),

  // --- policy ---------------------------------------------------------------
  one(
    'policy-published',
    'Policy',
    'Policy entries published',
    'per_second',
    rate('anchor_policy_published_total'),
  ),
  byRate(
    'policy-learned',
    'Policy',
    'Policy entries learned',
    'anchor_policy_learned_total',
    'how',
  ),
  byRate(
    'policy-refused',
    'Policy',
    'Policy entries refused',
    'anchor_policy_refused_total',
    'reason',
  ),
  one(
    'policy-held',
    'Policy',
    'Policy entries held',
    'count',
    gauge('anchor_policy_held'),
  ),

  // --- data node (anchor/data/1) --------------------------------------------
  one(
    'data-ops',
    'Data',
    'Data operations',
    'per_second',
    rate('anchor_data_ops_total'),
  ),
  pair(
    'data-throughput',
    'Data',
    'Data throughput',
    'bytes_per_second',
    ['read', rate('anchor_data_read_bytes_total')],
    ['written', rate('anchor_data_written_bytes_total')],
  ),
  one(
    'data-refused',
    'Data',
    'Data operations refused',
    'per_second',
    rate('anchor_data_refused_total'),
  ),
  one(
    'data-repairs',
    'Data',
    'Shard repairs',
    'per_second',
    rate('anchor_data_repairs_total'),
  ),
  one(
    'data-bitrot',
    'Data',
    'Bitrot detections',
    'per_second',
    rate('anchor_data_bitrot_total'),
  ),
  one(
    'data-canary-hits',
    'Data',
    'Canary hits',
    'per_second',
    rate('anchor_data_canary_hits_total'),
  ),
  one(
    'data-buckets',
    'Data',
    'Data buckets',
    'count',
    gauge('anchor_data_buckets'),
  ),
  one(
    'data-objects',
    'Data',
    'Data objects',
    'count',
    gauge('anchor_data_objects'),
  ),
  one(
    'data-shards',
    'Data',
    'Data shards',
    'count',
    gauge('anchor_data_shards'),
  ),
  one(
    'data-max-bytes',
    'Data',
    'Data quota',
    'bytes',
    gauge('anchor_data_max_bytes'),
  ),
  one(
    'data-stored-bytes',
    'Data',
    'Data stored',
    'bytes',
    gauge('anchor_data_stored_bytes'),
  ),
  one(
    'data-available-bytes',
    'Data',
    'Data available',
    'bytes',
    gauge('anchor_data_available_bytes'),
  ),
  one(
    'data-disk-free-bytes',
    'Data',
    'Data disk free',
    'bytes',
    gauge('anchor_data_disk_free_bytes'),
  ),
  one(
    'data-disk-total-bytes',
    'Data',
    'Data disk total',
    'bytes',
    gauge('anchor_data_disk_total_bytes'),
  ),
  one(
    'data-active-streams',
    'Data',
    'Active data streams',
    'count',
    gauge('anchor_data_active_streams'),
  ),

  // --- host defense (cmd/anchord/internal/hostdefense) ----------------------
  one(
    'host-defense-hits',
    'Host defense',
    'Host defense hits',
    'per_second',
    rate('anchor_host_defense_hits_total'),
  ),
  one(
    'host-defense-rate-limited',
    'Host defense',
    'Host defense rate-limited',
    'per_second',
    rate('anchor_host_defense_rate_limited_total'),
  ),
  one(
    'host-defense-bytes-sent',
    'Host defense',
    'Host defense sent',
    'bytes_per_second',
    rate('anchor_host_defense_sent_bytes_total'),
  ),
  one(
    'host-defense-active-connections',
    'Host defense',
    'Host defense connections',
    'count',
    gauge('anchor_host_defense_active_connections'),
  ),
  one(
    'host-defense-bindings',
    'Host defense',
    'Host defense bindings',
    'count',
    gauge('anchor_host_defense_bindings'),
  ),
];

/** The history ranges the panel offers, in seconds. */
export const RANGES = {
  '1h': 3600,
  '6h': 21_600,
  '24h': 86_400,
  '7d': 604_800,
} as const;
export type Range = keyof typeof RANGES;

/**
 * About 120 points across the range, never finer than Prometheus scrapes
 * (every 30 s), and a rate window no shorter than a step — so a seven-day
 * view samples every point's interval rather than five minutes of it.
 */
export function stepFor(range: Range): { step: number; window: string } {
  const step = Math.max(30, Math.round(RANGES[range] / 120));

  return { step, window: `${Math.max(300, step)}s` };
}
