import type {
  ApiInBandSample,
  ApiMetricChart,
  ApiNode,
  ApiNodeFlows,
  ApiNodeHistory,
  ApiNodeInBand,
  ApiRealmHour,
  ApiRealmSeries,
  MetricUnit,
} from "@/lib/guardian/api-types"
import { GUARDIAN_REALM_ID, telemetryFor, uptimeFor } from "@/lib/guardian/fixtures"
import { getNow, seeded } from "@/lib/guardian/format"
import { REACHABILITY, type ConfluxNode, type Reachability } from "@/lib/guardian/types"

/**
 * The node panel's telemetry, for fixtures: seeded by node name and anchored at
 * the fixture clock, so every screenshot of it is the same picture.
 */

/** anchor's number for each reachability class: `REACHABILITY` the other way round. */
export const REACH_CODE = Object.fromEntries(
  Object.entries(REACHABILITY).map(([code, reach]) => [reach, Number(code)])
) as Record<Reachability, number>

const counter = (name: string, value: number, labels: Record<string, string> = {}): ApiInBandSample => ({
  name,
  labels,
  kind: "counter",
  value,
  observations: null,
})
const gauge = (name: string, value: number, labels: Record<string, string> = {}): ApiInBandSample => ({
  name,
  labels,
  kind: "gauge",
  value,
  observations: null,
})

/** The admin node's last answer from a node, or why there is none. */
export function fixtureInBand(n: ConfluxNode): ApiNodeInBand {
  const t = telemetryFor(n)
  const askedAt = new Date(getNow() - 12_000).toISOString()
  if (t.silent) {
    return {
      inBand: { state: "running", reason: null },
      askedAt,
      failure: t.why === "revoked" ? null : (t.detail ?? "no route from the admin node"),
      answer: null,
    }
  }

  const k = n.name
  const up = uptimeFor(n)
  const scale = up / 86_400
  const relay = t.relay
  const samples: ApiInBandSample[] = [
    gauge("anchor_connections", t.conn),
    gauge("anchor_peers_known", t.peers),
    gauge("anchor_neighbors", t.neigh),
    gauge("anchor_segment_members", t.peers - 2),
    gauge("anchor_overlay_mtu_bytes", t.mtu ?? 1380),
    gauge("anchor_relay_circuits", relay),
    gauge("anchor_routes_served", t.routes),
    gauge("anchor_observed_flows", seeded(`${k}fl`, 4, 40), { source: "overlay" }),
    gauge("anchor_resource_held", t.conn, { kind: "conns" }),
    gauge("anchor_resource_held", seeded(`${k}st`, 20, 90), { kind: "streams" }),
    gauge("anchor_resource_held", relay, { kind: "circuits" }),
    counter("anchor_messages_sent_total", Math.round(seeded(`${k}ms`, 400, 900) * scale * 100)),
    counter("anchor_messages_received_total", Math.round(seeded(`${k}mr`, 400, 900) * scale * 100)),
    counter("anchor_frames_sent_total", Math.round(seeded(`${k}fs`, 3000, 9000) * scale * 100)),
    counter("anchor_frames_received_total", Math.round(seeded(`${k}fr`, 3000, 9000) * scale * 100)),
    counter("anchor_frames_flooded_total", Math.round(seeded(`${k}ff`, 10, 90) * scale)),
    counter("anchor_relay_bytes_total", relay ? Math.round(seeded(`${k}rb`, 2, 40) * scale * 2 ** 20) : 0),
    counter("anchor_frames_dropped_total", seeded(`${k}d1`, 2, 60), { reason: "queue_full" }),
    counter("anchor_frames_dropped_total", seeded(`${k}d2`, 0, 20), { reason: "no_route" }),
    counter("anchor_handshakes_total", seeded(`${k}hs`, 20, 120)),
    counter("anchor_handshake_failures_total", seeded(`${k}hf`, 0, 6)),
    counter("anchor_knocks_admitted_total", seeded(`${k}ka`, 20, 120)),
    counter("anchor_punch_attempts_total", seeded(`${k}pa`, 10, 40)),
    counter("anchor_punch_successes_total", seeded(`${k}ps`, 4, 10)),
    counter("anchor_orders_carried_out_total", Math.round(up / 30), { kind: "telemetry" }),
    {
      name: "anchor_rtt_seconds",
      labels: {},
      kind: "observations",
      value: null,
      observations: { count: seeded(`${k}rc`, 300, 900), sum: seeded(`${k}rs`, 6, 30), min: 0.004, max: 0.21 },
    },
  ]

  return {
    inBand: { state: "running", reason: null },
    askedAt,
    failure: null,
    answer: {
      at: askedAt,
      uptimeSeconds: up,
      peersKnown: t.peers,
      connections: t.conn,
      reachability: REACH_CODE[t.reach],
      mtu: t.mtu,
      truncated: false,
      samples,
      routes: t.routes ? [{ prefix: "192.168.20.0/24", via: [], state: "served", reason: "" }] : [],
    },
  }
}

const RANGE_S = { "1h": 3600, "6h": 21_600, "24h": 86_400, "7d": 604_800 } as const

/** A seeded, gently moving series around `base`, 120 points across the range. */
function series(seed: string, base: number, start: number, end: number): [number, number][] {
  const step = Math.max(30, Math.round((end - start) / 120))
  const out: [number, number][] = []
  for (let t = start, i = 0; t <= end; t += step, i++) {
    const wobble = (seeded(`${seed}${i}`, 0, 100) - 50) / 400
    out.push([t, Math.max(0, base * (1 + wobble + 0.05 * Math.sin(i / 9)))])
  }
  return out
}

/** A node's history, as the API's catalogue would chart it, for a representative subset. */
export function fixtureHistory(n: ConfluxNode, range: string, store: "ok" | "down" | "none"): ApiNodeHistory {
  if (store !== "ok") return { prometheus: store }
  const t = telemetryFor(n)
  const end = Math.floor(getNow() / 1000)
  const start = end - (RANGE_S[range as keyof typeof RANGE_S] ?? 3600)
  if (t.silent) return { prometheus: "ok", range, start, end, step: 30, charts: [] }

  const k = n.name
  const one = (id: string, group: string, title: string, unit: MetricUnit, base: number): ApiMetricChart => ({
    id,
    group,
    title,
    unit,
    series: [{ key: id, label: title, points: series(`${k}${id}`, base, start, end) }],
    breakdown: null,
  })
  const pair = (id: string, group: string, title: string, unit: MetricUnit, a: string, b: string, base: number): ApiMetricChart => ({
    id,
    group,
    title,
    unit,
    series: [
      { key: `${id}-a`, label: a, points: series(`${k}${id}a`, base, start, end) },
      { key: `${id}-b`, label: b, points: series(`${k}${id}b`, base * 0.9, start, end) },
    ],
    breakdown: null,
  })
  const empty = (id: string, group: string, title: string, unit: MetricUnit): ApiMetricChart => ({
    id,
    group,
    title,
    unit,
    series: [{ key: id, label: title, points: [] }],
    breakdown: null,
  })

  return {
    prometheus: "ok",
    range,
    start,
    end,
    step: Math.max(30, Math.round((end - start) / 120)),
    charts: [
      one("connections", "Connectivity", "Connections", "count", t.conn),
      one("peers", "Connectivity", "Peers known", "count", t.peers),
      one("neighbours", "Connectivity", "Neighbours", "count", t.neigh),
      empty("peers-isolated", "Connectivity", "Peers isolated", "count"),
      pair("messages", "Traffic", "Messages", "per_second", "sent", "received", seeded(`${k}m`, 4, 30)),
      pair("frames", "Traffic", "Frames", "per_second", "sent", "received", seeded(`${k}f`, 40, 300)),
      one("relay-circuits", "Relay", "Relay circuits", "count", t.relay),
      one("relay-bytes", "Relay", "Relayed", "bytes_per_second", t.relay * 2048),
      {
        ...one("frames-dropped", "Drops & errors", "Frames dropped", "per_second", seeded(`${k}dr`, 1, 9) / 10),
        breakdown: [
          { label: "queue_full", mean: 0.42 },
          { label: "no_route", mean: 0.11 },
        ],
      },
      empty("blackholed", "Drops & errors", "Packets blackholed", "per_second"),
      pair("handshakes", "Handshakes & admission", "Handshakes", "per_second", "completed", "failed", 0.02),
      one("rtt", "Latency", "Round trip, mean", "seconds", seeded(`${k}rt`, 8, 60) / 1000),
      ...(n.dataNode
        ? [
            one("data-stored-bytes", "Data", "Data stored bytes", "bytes", seeded(`${k}ds`, 120, 480) * 1024 * 1024),
            one("data-available-bytes", "Data", "Data available bytes", "bytes", seeded(`${k}da`, 400, 900) * 1024 * 1024 * 1024),
            one("data-max-bytes", "Data", "Data quota bytes", "bytes", 500 * 1024 * 1024 * 1024),
            one("data-disk-free-bytes", "Data", "Data disk free bytes", "bytes", 720 * 1024 * 1024 * 1024),
            one("data-disk-total-bytes", "Data", "Data disk total bytes", "bytes", 1024 * 1024 * 1024 * 1024),
            one("data-objects", "Data", "Data objects", "count", seeded(`${k}do`, 600, 1800)),
            one("data-shards", "Data", "Data shards", "count", seeded(`${k}dsh`, 1800, 5400)),
            one("data-ops", "Data", "Data operations", "per_second", seeded(`${k}dop`, 2, 18)),
            pair("data-bytes", "Data", "Data throughput", "bytes_per_second", "read", "written", seeded(`${k}dbw`, 64, 512) * 1024),
            one("data-active-streams", "Data", "Data active streams", "count", seeded(`${k}dst`, 1, 10)),
            empty("data-refused", "Data", "Data refused ops", "per_second"),
            empty("data-repairs", "Data", "Data shard repairs", "per_second"),
            empty("data-bitrot", "Data", "Data bitrot detected", "per_second"),
            empty("data-canary", "Data", "Data canary hits", "per_second"),
          ]
        : []),
    ],
  }
}

/** A node's flows: to the other machines in its realm, if it exports them. */
export function fixtureFlows(n: ConfluxNode, window: string, nodes: ApiNode[], store: "ok" | "down" | "none"): ApiNodeFlows {
  if (!n.flows) return { prometheus: store, exportsFlows: false, window }
  if (store !== "ok") return { prometheus: store, exportsFlows: true, window }

  const peers = nodes.filter((p) => p.realmId === n.realm && p.id !== n.id && p.status === "active").slice(0, 6)
  const v6 = (name: string) => `fd7a:115c:a1e0::${(seeded(name, 1, 4000)).toString(16)}`
  const flows = peers.flatMap((p, i) => {
    const out = seeded(`${n.name}${p.name}o`, 40, 9000) * 1024
    const inn = seeded(`${n.name}${p.name}i`, 40, 9000) * 1024
    const flow = (transport: string, port: string | null, scale: number) => ({
      peer: p.anchorId,
      peerName: p.name,
      transport,
      source: v6(n.name),
      destination: v6(p.name),
      port,
      // anchor gives no IPv4 image for its own end: the source stays its overlay IPv6.
      sourceIpv4: null,
      destinationIpv4: p.address,
      outBytes: Math.round(out * scale),
      inBytes: Math.round(inn * scale),
      outPackets: Math.round((out * scale) / 900),
      inPackets: Math.round((inn * scale) / 900),
    })
    return i % 2 ? [flow("tcp", "443", 1), flow("icmpv6", "32768", 0.002)] : [flow("udp", "53", 0.05), flow("tcp", "22", 0.4)]
  })
  flows.sort((a, b) => b.outBytes + b.inBytes - (a.outBytes + a.inBytes))

  const genesis = n.realm === GUARDIAN_REALM_ID
  return {
    prometheus: "ok",
    exportsFlows: true,
    window,
    flows,
    total: flows.length,
    circuits:
      genesis && peers.length >= 2
        ? [
            {
              from: peers[0].anchorId,
              fromName: peers[0].name,
              next: peers[1].anchorId,
              nextName: peers[1].name,
              bytes: seeded(`${n.name}c`, 2, 90) * 2 ** 20,
            },
          ]
        : [],
  }
}

/**
 * Each of a realm's nodes' connections over the range: the line its own
 * history's connections chart draws (`fixtureHistory`), for every node that
 * reports and exports, as the store holds no series for any other.
 */
export function fixtureSeries(nodes: ConfluxNode[], range: string, store: "ok" | "down" | "none"): ApiRealmSeries {
  if (store !== "ok") return { prometheus: store, range }
  const end = Math.floor(getNow() / 1000)
  const start = end - (RANGE_S[range as keyof typeof RANGE_S] ?? 3600)
  return {
    prometheus: "ok",
    range,
    nodes: Object.fromEntries(
      nodes.flatMap((n) => {
        const t = telemetryFor(n)
        return t.silent || !n.exports ? [] : [[n.id, series(`${n.name}connections`, t.conn, start, end)]]
      })
    ),
  }
}

/** A realm's last hour, summed across its nodes. */
export function fixtureHour(nodes: ConfluxNode[], store: "ok" | "down" | "none"): ApiRealmHour {
  if (store !== "ok") return { prometheus: store }
  const end = Math.floor(getNow() / 1000)
  const start = end - 3600
  const live = nodes.map(telemetryFor).flatMap((t) => (t.silent ? [] : [t]))
  const conn = live.reduce((a, t) => a + t.conn, 0)
  const relay = live.reduce((a, t) => a + t.relay, 0)
  const round = (s: [number, number][]) => s.map(([t, v]) => [t, Math.round(v)] as [number, number])
  return {
    prometheus: "ok",
    start,
    end,
    connections: round(series("hourc", conn, start, end)),
    relay: round(series("hourr", relay, start, end)),
  }
}
