import type { MetricUnit } from "./api-types"
import { p2 } from "./format"

/**
 * How the node panel names and formats anchor's metrics.
 *
 * Computed by hand rather than through `Intl`, like the rest of `format.ts`, so
 * a server render and the browser agree to the character.
 */

/** anchor's reachability classes, as `anchor_reachability` reports them. */
export const REACH_LABEL: Record<number, string> = { 1: "unknown", 2: "public", 3: "cone NAT", 4: "symmetric NAT" }

/** A count with at most three significant figures: 7, 0.25, 12.4, 3.1k, 4.2M. */
export function compact(n: number) {
  const a = Math.abs(n)
  if (a >= 1e9) return `${trim(n / 1e9)}G`
  if (a >= 1e6) return `${trim(n / 1e6)}M`
  if (a >= 1e4) return `${trim(n / 1e3)}k`
  if (a >= 100 || Number.isInteger(n)) return String(Math.round(n))
  return trim(n)
}

const trim = (n: number) => {
  const a = Math.abs(n)
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : 2
  return String(Number(n.toFixed(digits)))
}

/** Bytes in binary units: 512 B, 1.5 KiB, 20 MiB. */
export function bytes(n: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"]
  let v = n
  let i = 0
  while (Math.abs(v) >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${i === 0 ? Math.round(v) : trim(v)} ${units[i]}`
}

/** A value in its unit, as a reader expects to see it. */
export function formatMetric(unit: MetricUnit, v: number) {
  switch (unit) {
    case "per_second":
      return `${compact(v)}/s`
    case "bytes":
      return bytes(v)
    case "bytes_per_second":
      return `${bytes(v)}/s`
    case "seconds":
      return v < 1 ? `${trim(v * 1000)} ms` : `${trim(v)} s`
    case "reachability":
      return REACH_LABEL[Math.round(v)] ?? "—"
    default:
      return compact(v)
  }
}

/** Words a metric name spells otherwise than the console does: acronyms, and the house spelling. */
const WORDS: Record<string, string> = {
  mtu: "MTU",
  rtt: "RTT",
  lan: "LAN",
  ipv4: "IPv4",
  ipv6: "IPv6",
  neighbors: "neighbours",
}

/** `anchor_frames_dropped_total` → `Frames dropped`; `anchor_overlay_mtu_bytes` → `Overlay MTU bytes`. */
export function humanize(name: string) {
  const words = name
    .replace(/^anchor_/, "")
    .replace(/_total$/, "")
    .split("_")
    .map((w) => WORDS[w] ?? w)
  const s = words.join(" ")
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** The unit a sample's name says it is in. */
export function unitOfName(name: string): MetricUnit {
  const base = name.replace(/_total$/, "")
  if (base.endsWith("_bytes")) return "bytes"
  if (base.endsWith("_seconds")) return "seconds"
  if (name === "anchor_reachability") return "reachability"
  return "count"
}

/** The panel's groups, in the order it shows them; the history route uses the same names. */
export const METRIC_GROUPS = [
  "Connectivity",
  "Traffic",
  "Relay",
  "Drops & errors",
  "Handshakes & admission",
  "NAT traversal & recovery",
  "Routing & host",
  "Resources",
  "Latency",
  "Orders & knowledge",
  "LAN discovery",
  "Flow table",
  "Other",
] as const

/**
 * Which group a metric belongs to, by its name. Rules rather than a list, so a
 * name a later anchor adds still lands somewhere sensible — and in `Other` if
 * nowhere else, so nothing a node reports is left off the panel.
 */
export function groupOfMetric(name: string): (typeof METRIC_GROUPS)[number] {
  const n = name.replace(/^anchor_/, "")
  const rules: [RegExp, (typeof METRIC_GROUPS)[number]][] = [
    [/^(flows|flow_)/, "Flow table"],
    [/^lan_/, "LAN discovery"],
    [/^(rtt|path_cost)/, "Latency"],
    [/^resource_/, "Resources"],
    [/^(orders|knowledge)/, "Orders & knowledge"],
    [/^(relay|circuit|circuits|frames_relayed|stale_circuit)/, "Relay"],
    [/^(handshake|knock|gate|dial|duplicate|bootstrap|inbound_introductions)/, "Handshakes & admission"],
    [/^(punch|paths|reach_changed|peers_moved)/, "NAT traversal & recovery"],
    [/^(route|host|forward|translat|searches|router)/, "Routing & host"],
    [/(dropped|blackholed|refused|errors|lost|forgotten|receivers_ended|reports_failed)/, "Drops & errors"],
    [/^(messages|frames|switch)/, "Traffic"],
    [/^(connections|peers|neighbors|segment|reachability|overlay_mtu)/, "Connectivity"],
  ]
  return rules.find(([re]) => re.test(n))?.[1] ?? "Other"
}

/** A chart's time axis, in UTC: `14:05` within a day, `8 Oct` beyond. */
export function timeLabel(unixSeconds: number, spanSeconds: number) {
  const d = new Date(unixSeconds * 1000)
  if (spanSeconds <= 86_400) return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]
  return `${d.getUTCDate()} ${month}`
}
