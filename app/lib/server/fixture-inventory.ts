/**
 * The PQC inventory as the fixture backend answers it: the observed pairs in
 * `lib/guardian/fixtures.ts`, taken over a window, a source and a policy the way
 * the API takes its rows, in the API's shapes. Risk is the fixture's own, as
 * written beside each pair; the console never works one out.
 */
import type {
  ApiDeadline,
  ApiInventory,
  ApiInventoryChange,
  ApiInventoryMachine,
  ApiInventoryPlan,
  ApiInventoryService,
  ApiInventoryServiceDetail,
  ApiNode,
  ApiPlanStep,
  InventoryBlocker,
  InventoryPolicy,
  InventoryRisk,
  InventorySource,
  InventoryWindow,
  PlanChangeKind,
  RiskCode,
} from "@/lib/guardian/api-types"
import { csvLine, inventoryExportName, RISK_LABEL, WHO_LABEL, WORST } from "@/lib/guardian/exports"
import { OBSERVED, type ObservedPair } from "@/lib/guardian/fixtures"
import { DAY, getNow, h32, ms } from "@/lib/guardian/format"

const MINUTES: Record<InventoryWindow, number> = { "24h": 1440, "7d": 7 * 1440, "30d": 30 * 1440, "90d": 90 * 1440 }
const AT_RISK = new Set<InventoryRisk>(["critical", "high", "medium"])

export interface InventoryQuery {
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
}

/** The query as the API reads it: its defaults for anything missing or unknown. */
export function inventoryQuery(q: URLSearchParams): InventoryQuery {
  const pick = <T extends string>(v: string | null, of: readonly T[], fallback: T): T => (of.includes(v as T) ? (v as T) : fallback)
  return {
    window: pick(q.get("window"), ["24h", "7d", "30d", "90d"], "7d"),
    source: pick(q.get("source"), ["interfaces", "overlay", "all"], "interfaces"),
    policy: pick(q.get("policy"), ["nist", "cnsa"], "nist"),
  }
}

const iso = (t: number) => new Date(t).toISOString()

/** The application protocol anchor named, which the API reads off a row's evidence (`app-protocols.ts`). */
const appProtocolOf = (p: ObservedPair): string | null => {
  const name = p.evidence["network.protocol.name"]
  return typeof name === "string" && name !== "" ? name : null
}
const pairId = (p: ObservedPair) => h32(`${p.source}|${p.server}|${p.port}|${p.transport}|${p.protocol}|${p.application}`, 16)

/** Under CNSA 2.0 a NIST group below ML-KEM-1024 no longer passes. */
function judged(risk: InventoryRisk, reason: string, group: string | null, policy: InventoryPolicy) {
  if (policy === "cnsa" && risk === "safe" && !group?.includes("1024")) {
    return { risk: "medium" as const, reason: "Post-quantum, below CNSA 2.0" }
  }
  return { risk, reason }
}

/**
 * A pair's evidence line under the policy, as the API's `why` words it
 * (`api/src/inventory/inventory.why.ts`): under CNSA 2.0 a NIST group below
 * ML-KEM-1024 falls short, and ML-KEM-1024 meets it.
 */
function whyUnder(pair: Pick<ObservedPair, "risk" | "group" | "why">, policy: InventoryPolicy) {
  if (policy !== "cnsa" || pair.risk !== "safe") return pair.why
  if (pair.group?.includes("1024")) return pair.why.replace(/\.$/, ", which meets CNSA 2.0.")
  const ml = pair.group && /ml-?kem-?(512|768)/i.exec(pair.group)
  return `${pair.group ?? "The group"} uses ${ml ? `ML-KEM-${ml[1]}` : "ML-KEM"} (FIPS 203), a NIST standard, but CNSA 2.0 requires ML-KEM-1024.`
}

/**
 * The API's code for a pair's verdict (`api/src/inventory/inventory.risk.ts`),
 * read off the tier and the words the fixture writes beside each pair.
 */
function codeOf(risk: InventoryRisk, reason: string, p: Pick<ObservedPair, "keyExchange">): RiskCode {
  switch (risk) {
    case "none":
      return "none"
    case "unassessed":
      if (p.keyExchange === "resumed") return "resumed"
      return reason === "Encryption the observer cannot read" ? "unreadable" : "not-observed"
    case "safe":
      return p.keyExchange === "pqc" ? "pqc" : "hybrid"
    case "medium":
      return reason.includes("CNSA") ? "below-cnsa" : "not-nist"
    case "high":
      return "classical"
  }
  if (reason.startsWith("RSA")) return "rsa-key-transport"
  if (reason.startsWith("NULL")) return "null-cipher"
  if (reason === "No forward secrecy") return "no-forward-secrecy"
  if (reason.startsWith("Unauthenticated")) return "anonymous"
  if (reason.startsWith("SHA-1")) return "ssh-sha1"
  return "legacy-tls"
}

interface Seen {
  pair: ObservedPair
  id: string
  risk: InventoryRisk
  reason: string
  /** The machines that saw it in the window, with their node. */
  by: { node: ApiNode; flows: number; lastSeen: number }[]
  lastSeen: number
}

/** The pairs of a realm seen in the window, on machines that are still active there. */
function seenIn(nodes: ApiNode[], realmId: string, q: InventoryQuery): Seen[] {
  const now = getNow()
  const active = new Map(nodes.filter((n) => n.realmId === realmId && n.status === "active").map((n) => [n.name, n]))
  return OBSERVED.filter((p) => p.realm === realmId && (q.source === "all" || p.source === q.source)).flatMap((pair) => {
    const by = pair.seenBy.flatMap((s) => {
      const node = active.get(s.name)
      return node && s.ago <= MINUTES[q.window] ? [{ node, flows: s.flows, lastSeen: now - s.ago * 60_000 }] : []
    })
    if (!by.length) return []
    const { risk, reason } = judged(pair.risk, pair.riskReason, pair.group, q.policy)
    return [{ pair, id: pairId(pair), risk, reason, by, lastSeen: Math.max(...by.map((b) => b.lastSeen)) }]
  })
}

function row(s: Seen, all: Seen[]): ApiInventoryService {
  const p = s.pair
  return {
    id: s.id,
    server: p.server,
    port: p.port,
    transport: p.transport,
    protocol: p.protocol,
    tlsVersion: p.tlsVersion,
    application: p.application,
    appProtocol: appProtocolOf(p),
    source: p.source,
    risk: s.risk,
    riskCode: codeOf(s.risk, s.reason, p),
    riskReason: s.reason,
    keyExchange: p.keyExchange,
    group: p.group,
    blocker: s.risk === "critical" || s.risk === "high" ? (p.blocker ?? "unclear") : null,
    serverReady:
      p.blocker === "client" &&
      all.some((o) => o !== s && o.pair.server === p.server && o.pair.port === p.port && o.risk === "safe"),
    machines: s.by.length,
    flows: s.by.reduce((n, b) => n + b.flows, 0),
    firstSeen: p.firstSeen,
    lastSeen: iso(s.lastSeen),
  }
}

const change = (s: Seen, at: string): ApiInventoryChange => ({
  id: s.id,
  server: s.pair.server,
  port: s.pair.port,
  application: s.pair.application,
  at,
})

/** `GET /realms/:id/inventory`. */
export function fixtureInventory(nodes: ApiNode[], realmId: string, q: InventoryQuery): ApiInventory {
  const now = getNow()
  const from = now - MINUTES[q.window] * 60_000
  const here = nodes.filter((n) => n.realmId === realmId && n.status === "active")
  const seen = seenIn(nodes, realmId, q)
  const rows = seen
    .map((s) => row(s, seen))
    .sort((a, b) => WORST.indexOf(a.risk) - WORST.indexOf(b.risk) || ms(b.lastSeen) - ms(a.lastSeen))
  const count = (risk: InventoryRisk) => rows.filter((r) => r.risk === risk).length
  const reporting = new Set(seen.flatMap((s) => s.by.map((b) => b.node.id)))

  // A change counts when it happened in the window; one that went quiet, when it did.
  const wasRisk = (s: Seen) => s.pair.was && judged(s.pair.was.risk, "", s.pair.group, q.policy).risk
  const changed = seen.filter((s) => s.pair.was && ms(s.pair.was.until) >= from)

  // Per day, oldest first: the pairs seen that day, and how many were quantum-safe then.
  const days = Math.ceil(MINUTES[q.window] / 1440)
  const today = Math.floor(now / DAY) * DAY
  const trend = Array.from({ length: days + 1 }, (_, i) => {
    const start = today - (days - i) * DAY
    // Pairs with no cryptography are outside the share, as in the summary.
    const on = seen.filter((s) => s.risk !== "none" && ms(s.pair.firstSeen) < start + DAY && s.lastSeen >= start)
    const safe = on.filter((s) => (s.pair.was && start + DAY <= ms(s.pair.was.until) ? wasRisk(s) : s.risk) === "safe")
    return { day: iso(start).slice(0, 10), pairs: on.length, safe: safe.length }
  })

  return {
    window: q.window,
    source: q.source,
    policy: q.policy,
    coverage: {
      machines: here.length,
      observing: here.filter((n) => n.flows).length,
      reporting: reporting.size,
      lastRecordAt: seen.length ? iso(Math.max(...seen.map((s) => s.lastSeen))) : null,
    },
    summary: {
      pairs: rows.length,
      safe: count("safe"),
      critical: count("critical"),
      high: count("high"),
      medium: count("medium"),
      unassessed: count("unassessed"),
      none: count("none"),
      blockedByServer: rows.filter((r) => r.blocker === "server").length,
      blockedByClient: rows.filter((r) => r.blocker === "client").length,
      blockedByProtocol: rows.filter((r) => r.blocker === "replace").length,
      blockedUnclear: rows.filter((r) => r.blocker === "unclear").length,
      serverReady: rows.filter((r) => r.blocker === "client" && r.serverReady).length,
    },
    services: rows,
    total: rows.length,
    changes: {
      becameSafe: changed.filter((s) => s.risk === "safe" && wasRisk(s) !== "safe").map((s) => change(s, s.pair.was!.until)),
      regressed: changed.filter((s) => AT_RISK.has(s.risk) && wasRisk(s) === "safe").map((s) => change(s, s.pair.was!.until)),
      noLongerObserved: seen.filter((s) => s.lastSeen < now - DAY).map((s) => change(s, iso(s.lastSeen))),
    },
    trend: trend.filter((t) => t.pairs > 0),
  }
}

/** "1.3" from "TLS 1.3", "DTLS 1.2" or a bare "1.3". */
const versionNumber = (v: string) => v.replace(/^d?tls\s*v?/i, "")

function kindOf(who: InventoryBlocker, pairs: ApiInventoryService[]): PlanChangeKind {
  if (who === "client") return "client"
  if (who === "replace") return "replace"
  if (who === "unclear") return "unclear"
  const oldTls = pairs.some((s) => (s.protocol === "tls" || s.protocol === "dtls") && s.tlsVersion !== null && versionNumber(s.tlsVersion) !== "1.3")
  if (oldTls || pairs.some((s) => s.group === "rsa")) return "upgrade"
  return "hybrid"
}

/**
 * The plan over a realm's pairs, worst first, as the API works it out
 * (`api/src/inventory/inventory.plan.ts`): every pair at critical or high
 * risk, one change per server and per application, exposed now first and
 * then by flows.
 */
function planOf(services: ApiInventoryService[]) {
  const risky = services.filter((s) => s.risk === "critical" || s.risk === "high")
  const groups = new Map<string, { who: InventoryBlocker; subject: string; pairs: ApiInventoryService[] }>()
  for (const s of risky) {
    const who = s.blocker ?? "unclear"
    const subject = who === "client" ? (s.application ?? "an unidentified application") : `${s.server}:${s.port}`
    const key = `${who}|${subject}`
    const g = groups.get(key) ?? { who, subject, pairs: [] }
    g.pairs.push(s)
    groups.set(key, g)
  }
  const steps = [...groups.entries()].map(([key, g]): ApiPlanStep => {
    const worst = g.pairs.some((s) => s.risk === "critical") ? "critical" : "high"
    return {
      key,
      kind: kindOf(g.who, g.pairs),
      who: g.who,
      subject: g.subject,
      worst,
      phase: worst === "critical" ? "now" : "later",
      flows: g.pairs.reduce((n, s) => n + s.flows, 0),
      machines: Math.max(...g.pairs.map((s) => s.machines)),
      quickWin: g.who === "client" && g.pairs.some((s) => s.serverReady),
      pairs: g.pairs.map((s) => ({
        id: s.id,
        server: s.server,
        port: s.port,
        transport: s.transport,
        protocol: s.protocol,
        tlsVersion: s.tlsVersion,
        application: s.application,
        appProtocol: s.appProtocol,
        keyExchange: s.keyExchange,
        group: s.group,
        serverReady: s.serverReady,
      })),
    }
  })
  steps.sort((a, b) => WORST.indexOf(a.worst) - WORST.indexOf(b.worst) || b.flows - a.flows || a.subject.localeCompare(b.subject))
  return { steps, atRisk: risky.length, flows: risky.reduce((n, s) => n + s.flows, 0) }
}

/**
 * The fixture deployment's profile's dates, us-dod's, as the API answers them
 * (`api/src/config/deadlines.ts`): the CNSA 2.0 one under that policy alone.
 */
const DEADLINES: ApiDeadline[] = [
  { key: "tls-1.3", label: "TLS 1.3 required", at: "2030-01-02", text: "2 Jan 2030", source: "OMB M-26-15", applies: ["tls"] },
  { key: "key-establishment", label: "Post-quantum key establishment", at: "2030-12-31", text: "31 Dec 2030", source: "EO 14412", applies: ["key-exchange"] },
  { key: "signatures", label: "Post-quantum signatures", at: "2031-12-31", text: "31 Dec 2031", source: "EO 14412", applies: ["signatures"] },
  { key: "cnsa", label: "CNSA 2.0 alone in servers and cloud services", at: "2033-12-31", text: "2033", source: "CNSA 2.0", applies: ["cnsa"], policy: "cnsa" },
  { key: "complete", label: "Migration complete", at: "2035-12-31", text: "2035", source: "OMB M-26-15", applies: ["all"] },
]

/** The deadlines under a policy, as the plan answers them. */
export const fixtureDeadlines = (policy: InventoryPolicy) => DEADLINES.filter((d) => !d.policy || d.policy === policy)

/** `GET /realms/:id/inventory/plan`: the plan over the realm's pairs, what the other policy moves, and the deadlines. */
export function fixtureInventoryPlan(nodes: ApiNode[], realmId: string, q: InventoryQuery): ApiInventoryPlan {
  const other: InventoryPolicy = q.policy === "nist" ? "cnsa" : "nist"
  const asked = fixtureInventory(nodes, realmId, q).services
  const otherwise = fixtureInventory(nodes, realmId, { ...q, policy: other }).services
  const [nist, cnsa] = q.policy === "nist" ? [asked, otherwise] : [otherwise, asked]
  // Quantum-safe under NIST and not under CNSA 2.0, by what NIST read of the key exchange.
  const safeUnderCnsa = new Set(cnsa.filter((s) => s.risk === "safe").map((s) => s.id))
  const moved = nist.filter((s) => s.risk === "safe" && !safeUnderCnsa.has(s.id))
  const groups = new Map<string, { group: string | null; keyExchange: string; pairs: number }>()
  for (const s of moved) {
    const key = s.group !== null ? `group:${s.group}` : `kex:${s.keyExchange}`
    const g = groups.get(key) ?? { group: s.group, keyExchange: s.keyExchange, pairs: 0 }
    g.pairs += 1
    groups.set(key, g)
  }
  return {
    window: q.window,
    source: q.source,
    policy: q.policy,
    ...planOf(asked),
    other: { policy: other, pairs: moved.length, groups: [...groups.values()].sort((a, b) => b.pairs - a.pairs) },
    deadlines: fixtureDeadlines(q.policy),
  }
}

/** `GET /realms/:id/inventory/services/:serviceId`, or null for one not in scope. */
export function fixtureInventoryService(
  nodes: ApiNode[],
  realmId: string,
  id: string,
  q: InventoryQuery
): ApiInventoryServiceDetail | null {
  const seen = seenIn(nodes, realmId, { ...q, source: "all" })
  const s = seen.find((x) => x.id === id)
  if (!s) return null
  return {
    ...row(s, seen),
    why: whyUnder(s.pair, q.policy),
    evidence: s.pair.evidence,
    acceptsClassical: s.pair.acceptsClassical,
    bytesToServer: Math.round(s.pair.bytes[0]),
    bytesToClient: Math.round(s.pair.bytes[1]),
    machines: s.by
      .sort((a, b) => b.flows - a.flows)
      .map((b) => ({
        nodeId: b.node.id,
        name: b.node.name,
        realmId: b.node.realmId,
        flows: b.flows,
        lastSeen: iso(b.lastSeen),
        peer: s.pair.peer ?? null,
      })),
  }
}

/** `GET /realms/:id/inventory/machines`. */
export function fixtureInventoryMachines(
  nodes: ApiNode[],
  realmId: string,
  window: InventoryWindow,
  policy: InventoryPolicy = "nist"
): ApiInventoryMachine[] {
  const seen = seenIn(nodes, realmId, { window, source: "all", policy })
  return nodes
    .filter((n) => n.realmId === realmId && n.status === "active")
    .map((n) => {
      const mine = seen.flatMap((s) => s.by.filter((b) => b.node.id === n.id).map((b) => ({ s, b })))
      const assessed = mine.filter((m) => m.s.risk !== "none")
      const records = mine.reduce((sum, m) => sum + m.b.flows, 0)
      return {
        nodeId: n.id,
        name: n.name,
        realmId: n.realmId,
        flows: n.flows,
        state: records ? "observing" : n.flows ? "silent" : "not-observing",
        lastRecordAt: mine.length ? iso(Math.max(...mine.map((m) => m.b.lastSeen))) : null,
        records,
        // Rounded down, as the API does: 100 only when every cryptographic pair is safe.
        safePct: assessed.length ? Math.floor((100 * assessed.filter((m) => m.s.risk === "safe").length) / assessed.length) : null,
      }
    })
}

/** A file to save, as the API answers one: its type, its name and its text. */
export interface Attachment {
  type: string
  filename: string
  text: string
}

const CSV_HEADER = ["Nodes", "Service", "Port", "Protocol", "TLS version", "Application", "Key exchange", "Group", "Risk", "Reason", "Remediation", "First seen", "Last seen", "Application protocol"]

/** `GET /realms/:id/inventory/csv`: a line per service pair, in the spirit of OMB M-23-02's columns. */
export function fixtureInventoryCsv(nodes: ApiNode[], realm: { id: string; name: string }, q: InventoryQuery): Attachment {
  const seen = seenIn(nodes, realm.id, q)
  const lines = seen.map((s) => {
    const r = row(s, seen)
    return csvLine([
      s.by.map((b) => b.node.name).sort().join("; "),
      r.server,
      r.port,
      r.protocol,
      r.tlsVersion,
      r.application,
      r.keyExchange,
      r.group,
      RISK_LABEL[r.risk],
      r.riskReason,
      r.blocker ? WHO_LABEL[r.blocker] : null,
      r.firstSeen,
      r.lastSeen,
      r.appProtocol,
    ])
  })
  return {
    type: "text/csv; charset=utf-8",
    filename: `${inventoryExportName(realm.name)}-inventory.csv`,
    text: [csvLine(CSV_HEADER), ...lines].join(""),
  }
}

/** Where an algorithm stands, for its CycloneDX entry. */
function algorithm(group: string) {
  const g = group.toLowerCase()
  const pq = g.includes("mlkem") || g.includes("sntrup")
  return {
    primitive: pq ? "kem" : g === "rsa" ? "pke" : "key-agree",
    nistQuantumSecurityLevel: g.includes("1024") ? 5 : g.includes("mlkem") ? 3 : 0,
  }
}

/** CycloneDX 1.6's protocol types, as the API's CBOM gives them (`inventory.cbom.ts`); the rest are `other`. */
const CBOM_TYPES: Record<string, string> = { tls: "tls", ssh: "ssh", ikev2: "ike", esp: "ipsec" }
/** The protocols whose makers write their names otherwise than upper-cased, as the API's CBOM names them. */
const CBOM_NAMES: Record<string, string> = { ikev2: "IKEv2", openvpn: "OpenVPN", wireguard: "WireGuard" }

/** `GET /realms/:id/inventory/cbom`: CycloneDX 1.6, a cryptographic asset per protocol and algorithm seen. */
export function fixtureInventoryCbom(nodes: ApiNode[], realm: { id: string; name: string }, q: InventoryQuery): Attachment {
  const seen = seenIn(nodes, realm.id, q)
  const assets = new Map<string, object>()
  const services = seen.map((s) => {
    const r = row(s, seen)
    const uses: string[] = []
    if (r.protocol) {
      const ref = `crypto/protocol/${r.protocol}${r.tlsVersion ? `@${r.tlsVersion}` : ""}`
      uses.push(ref)
      assets.set(ref, {
        type: "cryptographic-asset",
        "bom-ref": ref,
        name: `${CBOM_NAMES[r.protocol] ?? r.protocol.toUpperCase()}${r.tlsVersion ? ` ${r.tlsVersion}` : ""}`,
        cryptoProperties: {
          assetType: "protocol",
          protocolProperties: { type: CBOM_TYPES[r.protocol] ?? "other", ...(r.tlsVersion ? { version: r.tlsVersion } : {}) },
        },
      })
    }
    if (r.group) {
      const ref = `crypto/algorithm/${r.group}`
      uses.push(ref)
      assets.set(ref, {
        type: "cryptographic-asset",
        "bom-ref": ref,
        name: r.group,
        cryptoProperties: { assetType: "algorithm", algorithmProperties: { ...algorithm(r.group), cryptoFunctions: ["keygen"] } },
      })
    }
    return {
      ref: `service/${r.id}`,
      uses,
      component: {
        type: "application",
        "bom-ref": `service/${r.id}`,
        name: `${r.server}:${r.port}`,
        properties: [
          { name: "guardian:application", value: r.application ?? "" },
          { name: "guardian:source", value: r.source },
          { name: "guardian:risk", value: r.risk },
          { name: "guardian:risk_reason", value: r.riskReason },
          { name: "guardian:blocker", value: r.blocker ?? "" },
          { name: "guardian:nodes", value: s.by.map((b) => b.node.name).join(", ") },
        ],
      },
    }
  })
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${[8, 4, 4, 4, 12].map((n, i) => h32(`${realm.id}${q.window}${i}`, n).replace(/[^0-9a-f]/g, "0")).join("-")}`,
    version: 1,
    metadata: {
      timestamp: iso(getNow()),
      tools: { components: [{ type: "application", name: "guardian", version: "fixtures" }] },
      component: { type: "application", "bom-ref": `realm/${realm.id}`, name: realm.name },
      properties: [
        { name: "guardian:window", value: q.window },
        { name: "guardian:source", value: q.source },
        { name: "guardian:policy", value: q.policy },
      ],
    },
    components: [...assets.values(), ...services.map((s) => s.component)],
    dependencies: services.map((s) => ({ ref: s.ref, dependsOn: s.uses })),
  }
  return {
    type: "application/vnd.cyclonedx+json",
    filename: `${inventoryExportName(realm.name)}-cbom.json`,
    text: JSON.stringify(bom, null, 2),
  }
}

/**
 * `GET /inventory/cbom`: every realm's CBOM in one, as the API merges them —
 * each realm a platform component, its services' refs qualified by the realm
 * so two realms' never collide, and a crypto asset seen in both listed once.
 */
export function fixtureAllRealmsCbom(nodes: ApiNode[], realms: { id: string; name: string }[], q: InventoryQuery): Attachment {
  type Component = { "bom-ref": string; [key: string]: unknown }
  type Dependency = { ref: string; dependsOn: string[] }
  const assets = new Map<string, Component>()
  const components: Component[] = []
  const dependencies: Dependency[] = []
  for (const realm of realms) {
    const bom = JSON.parse(fixtureInventoryCbom(nodes, realm, q).text) as {
      components: Component[]
      dependencies: Dependency[]
    }
    const platform = `realm/${realm.id}`
    const qualify = (ref: string) => (ref.startsWith("service/") ? `${platform}/${ref}` : ref)
    components.push({ type: "platform", "bom-ref": platform, name: realm.name })
    for (const c of bom.components) {
      if (c.type === "cryptographic-asset") assets.set(c["bom-ref"], c)
      else components.push({ ...c, "bom-ref": qualify(c["bom-ref"]) })
    }
    const services = bom.dependencies.map((d) => ({ ref: qualify(d.ref), dependsOn: d.dependsOn }))
    dependencies.push({ ref: platform, dependsOn: services.map((d) => d.ref) }, ...services)
  }
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${[8, 4, 4, 4, 12].map((n, i) => h32(`all${q.window}${i}`, n).replace(/[^0-9a-f]/g, "0")).join("-")}`,
    version: 1,
    metadata: {
      timestamp: iso(getNow()),
      tools: { components: [{ type: "application", name: "guardian", version: "fixtures" }] },
      component: { type: "application", "bom-ref": "guardian", name: "every realm" },
      properties: [
        { name: "guardian:window", value: q.window },
        { name: "guardian:source", value: q.source },
        { name: "guardian:policy", value: q.policy },
      ],
    },
    components: [...assets.values(), ...components],
    dependencies,
  }
  return {
    type: "application/vnd.cyclonedx+json",
    filename: `${inventoryExportName("all realms")}-cbom.json`,
    text: JSON.stringify(bom, null, 2),
  }
}
