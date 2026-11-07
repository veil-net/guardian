import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import type {
  ApiInventoryService,
  InventoryBlocker,
  InventoryPolicy,
  InventoryRisk,
  InventorySource,
  InventoryWindow,
} from "@/lib/guardian/api-types"
import { riskBadge, riskDot } from "@/lib/guardian/tone"

/**
 * The PQC inventory's words, in one place so every screen says them alike: a
 * risk is always its badge, the technical verdict sits beside it in mono, and
 * the side that must change is the blocker.
 */

/** Worst first: the order the API lists pairs in, and every filter reads in. */
/**
 * What turns a machine's observer on so its records reach this guardian:
 * `--observe` alone keeps a machine commissioned with Observe traffic unticked
 * from sending them (its export block says flows off), and `--export`, naming
 * the collector its export block already names, turns flows on and keeps the
 * block's headers and TLS settings. On a machine that already sends flows it
 * changes nothing, so it is the one command for every machine.
 */
export const observeCommand = (otlpEndpoint: string) =>
  otlpEndpoint ? `sudo conflux up --observe --export ${otlpEndpoint}` : "sudo conflux up --observe"

export const RISKS: InventoryRisk[] = ["critical", "high", "medium", "safe", "unassessed"]

export const RISK_LABEL: Record<InventoryRisk, string> = {
  critical: "Critical risk",
  high: "High risk",
  medium: "Medium risk",
  safe: "Quantum-safe",
  unassessed: "Not assessed",
}

/** In a filter, where "risk" is already said. */
export const RISK_SHORT: Record<InventoryRisk, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  safe: "Quantum-safe",
  unassessed: "Not assessed",
}

export const BLOCKER_LABEL: Record<InventoryBlocker, string> = { server: "Server", client: "Client", unclear: "Unclear" }

export const SOURCE_LABEL: Record<Exclude<InventorySource, "all">, string> = { interfaces: "host network", overlay: "overlay" }

export const POLICY_LABEL: Record<InventoryPolicy, string> = { nist: "NIST / OMB", cnsa: "CNSA 2.0" }

export const WINDOWS: InventoryWindow[] = ["24h", "7d", "30d", "90d"]

/** A window in running text: "over 7 days". */
export const WINDOW_WORDS: Record<InventoryWindow, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days" }

export function RiskBadge({ risk, className }: { risk: InventoryRisk; className?: string }) {
  return (
    <Badge variant="outline" className={cn("gap-1.5", riskBadge[risk], className)}>
      <span aria-hidden className={cn("size-1.5 shrink-0", riskDot[risk])} />
      {RISK_LABEL[risk]}
    </Badge>
  )
}

const PROTOCOL: Record<string, string> = {
  tls: "TLS",
  dtls: "DTLS",
  quic: "QUIC",
  ssh: "SSH 2",
  ikev2: "IKEv2",
  openvpn: "OpenVPN",
  wireguard: "WireGuard",
  dns: "DNS",
  http: "HTTP",
  esp: "ESP",
}

/** The protocol family a filter groups by: "TLS", "SSH 2", or the transport for one anchor could not name. */
export const protocolFamily = (s: Pick<ApiInventoryService, "protocol" | "transport">) =>
  s.protocol ? (PROTOCOL[s.protocol] ?? s.protocol.toUpperCase()) : s.transport.toUpperCase()

/** "TLS 1.3", "QUIC", "SSH 2". */
export function protocolLabel(s: Pick<ApiInventoryService, "protocol" | "transport" | "tlsVersion">) {
  const family = protocolFamily(s)
  return (s.protocol === "tls" || s.protocol === "dtls") && s.tlsVersion ? `${family} ${s.tlsVersion}` : family
}

const GROUP: Record<string, string> = { rsa: "RSA key transport", dhe: "finite-field DHE" }

const VERDICT: Record<string, string> = {
  none: "in the clear",
  resumed: "resumed",
  unknown: "not seen",
  classical: "classical",
  hybrid: "hybrid",
  pqc: "post-quantum",
}

/** The key exchange as it is shown, in mono: the group, or what anchor said of one it could not name. */
export const keyExchangeLabel = (s: Pick<ApiInventoryService, "group" | "keyExchange">) =>
  s.group ? (GROUP[s.group] ?? s.group) : (VERDICT[s.keyExchange] ?? s.keyExchange)

/** `name:port`, as a service is written everywhere. */
export const serviceName = (s: Pick<ApiInventoryService, "server" | "port">) => `${s.server}:${s.port}`

/** What the inventory page opens on, and what a link to part of it names. */
export interface InventoryParams {
  tab: "overview" | "services" | "machines"
  realm: string
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
  risk: InventoryRisk | "all"
  blocker: InventoryBlocker | "any"
  coverage: "all" | "observing" | "not-observing" | "silent"
}

/** The link to the inventory as `p` names it, leaving out what is its default. */
export function inventoryHref(p: Partial<InventoryParams>) {
  const q = new URLSearchParams()
  if (p.tab && p.tab !== "overview") q.set("tab", p.tab)
  if (p.realm) q.set("realm", p.realm)
  if (p.window && p.window !== "7d") q.set("window", p.window)
  if (p.source && p.source !== "all") q.set("source", p.source)
  if (p.policy && p.policy !== "nist") q.set("policy", p.policy)
  if (p.risk && p.risk !== "all") q.set("risk", p.risk)
  if (p.blocker && p.blocker !== "any") q.set("blocker", p.blocker)
  if (p.coverage && p.coverage !== "all") q.set("coverage", p.coverage)
  const s = q.toString()
  return s ? `/discover/inventory?${s}` : "/discover/inventory"
}

/** A link's classes in running text or a panel header, as the console draws one. */
export const linkText =
  "inline-flex items-center gap-1 font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
