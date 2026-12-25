import * as React from "react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import type {
  ApiInventoryMachine,
  ApiInventoryService,
  InventoryBlocker,
  InventoryPolicy,
  InventoryRisk,
  InventorySource,
  InventoryWindow,
  RiskCode,
} from "@/lib/guardian/api-types"
import { RISK_LABEL, WHO_LABEL } from "@/lib/guardian/exports"
import { riskBadge, type Tone } from "@/lib/guardian/tone"
import { ALL_REALMS } from "@/stores/scope"

export { RISK_LABEL, WHO_LABEL }

/** A machine's observer state, as Discover and the readiness report say it. */
export const MACHINE_STATE: Record<ApiInventoryMachine["state"], { label: string; tone: Tone }> = {
  observing: { label: "Observing", tone: "ok" },
  "not-observing": { label: "Not observing", tone: "muted" },
  // As Discover's coverage says it: asked and silent is Medium, never the red of a risk.
  silent: { label: "Not reporting", tone: "default" },
}

/**
 * The PQC inventory's words, in one place so every screen says them alike: a
 * risk is always its badge, the technical verdict sits beside it in mono, and
 * the side that must change is the blocker.
 */

/** The shape of a node that decides which conflux command starts it. */
export interface ConfluxShape {
  genesis?: boolean
  gateway?: boolean
  observer?: boolean
  dataNode?: boolean
}

/** The conflux subcommand that starts a node of this shape. */
export function confluxVerb(shape?: ConfluxShape): string {
  if (shape?.observer) return "conflux observe"
  if (shape?.genesis) return "conflux seed"
  if (shape?.dataNode && !shape?.gateway) return "conflux datanode"
  return "conflux up"
}

/**
 * What turns a node's observer on so its records reach this guardian:
 * `--observe` alone keeps a node commissioned with Observe traffic unticked
 * from sending them (its export block says flows off), and `--export`, naming
 * the collector its export block already names, turns flows on and keeps the
 * block's headers and TLS settings. On a node that already sends flows it
 * changes nothing, so it is the one command for every node. Observer-only
 * nodes run `conflux observe` (which takes `--export` without `--observe`),
 * and dedicated data nodes run `conflux datanode` so `conflux up` does not
 * switch `ModeDataNode` to `ModeTUN`.
 */
export const observeCommand = (otlpEndpoint: string, shape?: ConfluxShape) => {
  const verb = confluxVerb(shape)
  const obs = shape?.observer ? "" : " --observe"
  return otlpEndpoint ? `sudo ${verb}${obs} --export ${otlpEndpoint}` : `sudo ${verb}${obs}`
}

/** Worst first: the order every filter reads in. */
export const RISKS: InventoryRisk[] = ["critical", "high", "medium", "safe", "unassessed", "none"]

/**
 * What rates a pair critical -- exposed now, no quantum computer needed -- as
 * the API rates it (`inventory.risk.ts`): the one sentence every page that
 * says why says.
 */
export const CRITICAL_WHY =
  "A NULL cipher suite, TLS 1.1 or earlier, TLS 1.2 or earlier with RSA key transport or a key exchange without forward secrecy or authentication, or an SHA-1 SSH key exchange."

/** In a filter, where "risk" is already said. */
export const RISK_SHORT: Record<InventoryRisk, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  safe: "Quantum-safe",
  unassessed: "Not assessed",
  none: "No cryptography",
}

/** The pairs a quantum-safe share is out of: those that use cryptography. */
export const cryptographicPairs = (s: { pairs: number; none: number }) => s.pairs - s.none

export const SOURCE_LABEL: Record<Exclude<InventorySource, "all">, string> = { interfaces: "host network", overlay: "overlay" }

/** Where a pair was observed, in a sentence: "observed on the host network". */
export const SOURCE_WORDS: Record<Exclude<InventorySource, "all">, string> = {
  interfaces: "the host network",
  overlay: "the overlay",
}

export const POLICY_LABEL: Record<InventoryPolicy, string> = { nist: "NIST / OMB", cnsa: "CNSA 2.0" }

export const WINDOWS: InventoryWindow[] = ["24h", "7d", "30d", "90d"]

/** A window as its choice reads: "24 h", "7 days". */
export const WINDOW_LABEL: Record<InventoryWindow, string> = { "24h": "24 h", "7d": "7 days", "30d": "30 days", "90d": "90 days" }

/** A window in running text: "over 7 days". */
export const WINDOW_WORDS: Record<InventoryWindow, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days" }

/**
 * A risk tier as its badge: the tier's soft tint and mark, the words in the
 * page's own colour. `short` drops "risk" where a column or filter already says it.
 */
export function RiskBadge({ risk, short = false, className }: { risk: InventoryRisk; short?: boolean; className?: string }) {
  return (
    <Badge variant="outline" className={cn(riskBadge[risk], className)}>
      {short ? RISK_SHORT[risk] : RISK_LABEL[risk]}
    </Badge>
  )
}

/**
 * The ten protocols anchor's observer identifies, in the order every list
 * reads them: the first eight from their handshakes or headers, ESP and ICMP
 * from the IP protocol alone. Traffic it identifies as none of them is named
 * by its transport.
 */
export const PROTOCOLS = [
  { key: "tls", label: "TLS" },
  { key: "dtls", label: "DTLS" },
  { key: "quic", label: "QUIC" },
  { key: "ssh", label: "SSH" },
  { key: "ikev2", label: "IKEv2" },
  { key: "openvpn", label: "OpenVPN" },
  { key: "wireguard", label: "WireGuard" },
  { key: "dns", label: "DNS" },
  { key: "esp", label: "ESP" },
  { key: "icmp", label: "ICMP" },
] as const

const PROTOCOL: Record<string, string> = Object.fromEntries(PROTOCOLS.map((p) => [p.key, p.label]))

/** IP protocols by their IANA names, for traffic anchor names only by number (`ip-2`). */
const IP_PROTOCOL: Record<number, string> = {
  2: "IGMP",
  4: "IP-in-IP",
  41: "IPv6 encapsulation",
  47: "GRE",
  51: "AH",
  89: "OSPF",
  103: "PIM",
  112: "VRRP",
  115: "L2TP",
  132: "SCTP",
}

/** A transport as anchor names it (`tcp`, `udp`, `icmp`, `icmpv6`, `ip-N`), in its standard name. */
export function transportLabel(transport: string) {
  if (transport === "icmpv6") return "ICMPv6"
  const n = /^ip-(\d+)$/.exec(transport)
  if (n) return IP_PROTOCOL[Number(n[1])] ?? `IP protocol ${n[1]}`
  return transport.toUpperCase()
}

/** "1.3" from "TLS 1.3", "DTLS 1.2" or a bare "1.3": anchor writes crypto/tls's names. */
export const tlsVersionNumber = (v: string | null) => (v ? v.replace(/^d?tls\s*v?/i, "") : null)

/** The protocol's name: "TLS", "SSH", or the transport's for traffic anchor did not identify. */
export const protocolFamily = (s: Pick<ApiInventoryService, "protocol" | "transport">) =>
  s.protocol ? (PROTOCOL[s.protocol] ?? s.protocol.toUpperCase()) : transportLabel(s.transport)

/** "TLS 1.3", "SSL 3.0", "QUIC", "SSH", "UDP". */
export function protocolLabel(s: Pick<ApiInventoryService, "protocol" | "transport" | "tlsVersion">) {
  const family = protocolFamily(s)
  const version = tlsVersionNumber(s.tlsVersion)
  if (s.protocol === "tls" && version && /^(3(\.0)?|ssl.*)$/i.test(version.trim())) {
    return "SSL 3.0"
  }
  return (s.protocol === "tls" || s.protocol === "dtls") && version ? `${family} ${version}` : family
}

/**
 * The protocol a pair is counted under in a filter or a summary: one of the
 * ten anchor identifies, or, for traffic it did not, its transport ("Other
 * TCP", "IGMP"). `key` is what an address names it by.
 */
export function protocolGroup(s: Pick<ApiInventoryService, "protocol" | "transport">) {
  if (s.protocol) return { key: s.protocol, label: protocolFamily(s) }
  if (s.transport === "icmp" || s.transport === "icmpv6") return { key: "icmp", label: "ICMP" }
  if (s.transport === "tcp" || s.transport === "udp") return { key: s.transport, label: `Other ${s.transport.toUpperCase()}` }
  return { key: s.transport, label: transportLabel(s.transport) }
}

/** The class a key exchange is drawn with: post-quantum, hybrid or classical; none for what was not agreed. */
export const kexClass = (s: Pick<ApiInventoryService, "keyExchange">) =>
  s.keyExchange === "pqc" || s.keyExchange === "hybrid" || s.keyExchange === "classical" ? s.keyExchange : null

/** A key exchange's verdict in a filter: "classical", "none". */
export const KEX_WORDS: Record<string, string> = {
  pqc: "post-quantum",
  hybrid: "hybrid",
  classical: "classical",
  none: "none",
  resumed: "resumed session",
  unknown: "not observed",
}

const GROUP: Record<string, string> = { rsa: "RSA key transport", dhe: "finite-field DHE" }

/**
 * The key exchange as it is shown, in mono: the group, or what anchor said of
 * one it could not name. One the observer cannot read at all, under an
 * application protocol's own encryption, is "not readable".
 */
export const keyExchangeLabel = (s: Pick<ApiInventoryService, "group" | "keyExchange"> & { riskCode?: RiskCode }) =>
  s.group ? (GROUP[s.group] ?? s.group) : s.riskCode === "unreadable" ? "not readable" : (KEX_WORDS[s.keyExchange] ?? s.keyExchange)

/**
 * The application protocols anchor's observer names (`network.protocol.name`),
 * as their makers write them, as the API names them (`app-protocols.ts`). A
 * name not listed is shown as anchor wrote it.
 */
const APP_PROTOCOL: Record<string, string> = {
  cassandra: "Cassandra",
  dhcp: "DHCP",
  dhcpv6: "DHCPv6",
  ftp: "FTP",
  http: "HTTP",
  http2: "HTTP/2",
  imap: "IMAP",
  memcached: "memcached",
  modbus: "Modbus/TCP",
  mongodb: "MongoDB",
  mssql: "SQL Server",
  mysql: "MySQL",
  ntp: "NTP",
  opcua: "OPC UA",
  oracle: "Oracle",
  pop3: "POP3",
  postgres: "PostgreSQL",
  rdp: "RDP",
  redis: "Redis",
  sip: "SIP",
  smtp: "SMTP",
  snmp: "SNMP",
  snmpv3: "SNMPv3",
  ssdp: "SSDP",
  stun: "STUN",
  syslog: "syslog",
  telnet: "Telnet",
  tftp: "TFTP",
}

/** The application protocols anchor names, as a filter lists them: by their names, in order. */
export const APP_PROTOCOLS = Object.entries(APP_PROTOCOL)
  .map(([key, label]) => ({ key, label }))
  .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }))

/** Whether the protocol filter always lists a choice: one of the ten, or an application protocol with a name here. */
export const isListedProtocol = (key: string) => PROTOCOLS.some((p) => p.key === key) || Object.hasOwn(APP_PROTOCOL, key)

/** "PostgreSQL" for a pair anchor saw speak `postgres`; null where it named none. */
export const appProtocolLabel = (s: Pick<ApiInventoryService, "appProtocol">) =>
  s.appProtocol ? (APP_PROTOCOL[s.appProtocol] ?? s.appProtocol) : null

/** `name:port`, as a service is written everywhere. */
export const serviceName = (s: Pick<ApiInventoryService, "server" | "port">) => `${s.server}:${s.port}`

/**
 * A service's name where a column may be narrower than it: whole, going on to
 * the next line after a dot or before a colon where it can (its caller lets a
 * part longer than the column break anywhere), rather than cut short.
 */
export function ServiceName({ s }: { s: Pick<ApiInventoryService, "server" | "port"> }) {
  return serviceName(s)
    .split(/(?<=\.)|(?=:)/)
    .map((part, i) => (
      <React.Fragment key={i}>
        {i > 0 && <wbr />}
        {part}
      </React.Fragment>
    ))
}

/** Every Discover page reads one realm, or every realm summed: the scope's choice of them all. */
export { ALL_REALMS }

/** What every Discover page reads: a realm (or all of them), a window, where pairs were seen, and the policy. */
export interface DiscoverScope {
  realm: string
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
}

/** Who must change, as a filter: the four blockers, and the client-blocked pairs whose server is ready. */
export type WhoFilter = InventoryBlocker | "ready"

/** What the inventory page opens on, and what a link to part of it names. */
export interface InventoryParams extends DiscoverScope {
  tab: "connections" | "algorithms" | "observers"
  risk: InventoryRisk[]
  blocker: WhoFilter[]
  /** Protocol groups, by `protocolGroup(…).key`, and application protocols, by anchor's name for them. */
  protocol: string[]
  /** Key exchange verdicts: classical, none, resumed… */
  kex: string[]
  /** One key exchange group, as the Algorithms tab names it. */
  group: string | null
  /** A search to open on. */
  q: string
  coverage: "all" | "observing" | "not-observing" | "silent"
}

const pick = <T extends string>(v: string | null, of: readonly T[], fallback: T): T => (of.includes(v as T) ? (v as T) : fallback)
const list = <T extends string>(v: string | null, of?: readonly T[]): T[] =>
  (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x): x is T => x !== "" && (!of || of.includes(x as T)))

/**
 * The scope as an address holds it, each choice falling back to its default:
 * `realm` to `fallbackRealm` when it names no realm here.
 */
export function scopeFrom(sp: URLSearchParams, realmIds: string[], fallbackRealm: string): DiscoverScope {
  const realm = sp.get("realm")
  return {
    realm: realm && (realm === ALL_REALMS || realmIds.includes(realm)) ? realm : fallbackRealm,
    window: pick(sp.get("window"), WINDOWS, "7d"),
    source: pick(sp.get("source"), ["all", "interfaces", "overlay"] as const, "all"),
    policy: pick(sp.get("policy"), ["nist", "cnsa"] as const, "nist"),
  }
}

/** The inventory page's choices as the address holds them. */
export function inventoryParamsFrom(sp: URLSearchParams, realmIds: string[], fallbackRealm: string): InventoryParams {
  return {
    ...scopeFrom(sp, realmIds, fallbackRealm),
    tab: pick(sp.get("tab"), ["connections", "algorithms", "observers"] as const, "connections"),
    risk: list(sp.get("risk"), RISKS),
    blocker: list(sp.get("blocker"), ["server", "client", "replace", "unclear", "ready"] as const),
    protocol: list(sp.get("protocol")),
    kex: list(sp.get("kex")),
    group: sp.get("group") || null,
    q: sp.get("q") ?? "",
    coverage: pick(sp.get("coverage"), ["all", "observing", "not-observing", "silent"] as const, "all"),
  }
}

/** The scope's part of an address, leaving out what is its default; the realm, when named, always. */
function scopeQuery(p: Partial<DiscoverScope>) {
  const q = new URLSearchParams()
  if (p.realm) q.set("realm", p.realm)
  if (p.window && p.window !== "7d") q.set("window", p.window)
  if (p.source && p.source !== "all") q.set("source", p.source)
  if (p.policy && p.policy !== "nist") q.set("policy", p.policy)
  return q
}

const withQuery = (path: string, q: URLSearchParams) => {
  const s = q.toString()
  return s ? `${path}?${s}` : path
}

/** A Discover page over the scope `p` names. */
export const discoverHref = (path: string, p: Partial<DiscoverScope>) => withQuery(path, scopeQuery(p))

/** The link to the inventory as `p` names it, leaving out what is its default. */
export function inventoryHref(p: Partial<InventoryParams>) {
  const q = new URLSearchParams()
  if (p.tab && p.tab !== "connections") q.set("tab", p.tab)
  for (const [k, v] of scopeQuery(p)) q.set(k, v)
  if (p.risk?.length) q.set("risk", p.risk.join(","))
  if (p.blocker?.length) q.set("blocker", p.blocker.join(","))
  if (p.protocol?.length) q.set("protocol", p.protocol.join(","))
  if (p.kex?.length) q.set("kex", p.kex.join(","))
  if (p.group) q.set("group", p.group)
  if (p.q) q.set("q", p.q)
  if (p.coverage && p.coverage !== "all") q.set("coverage", p.coverage)
  return withQuery("/discover/inventory", q)
}

