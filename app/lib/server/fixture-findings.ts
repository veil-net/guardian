import { isIP } from "node:net"
import type {
  ApiFinding,
  ApiFindingDetail,
  ApiFindingEvent,
  ApiFindingSummary,
  ApiFlowCoverage,
  ApiFlowPage,
  ApiFlowRecord,
  ApiFlowSummary,
  ApiNode,
  ApiRecordKind,
  ApiSavedQuery,
  ApiSuggestedAction,
  FindingCategory,
  FindingConfidence,
  FindingSeverity,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { FIXTURE_AGENT_NAME, SESSION } from "@/lib/guardian/fixtures"
import { DAY, getNow } from "@/lib/guardian/format"
import { fixturePage } from "@/lib/server/fixture-paging"
import { FixtureRefusal } from "@/lib/server/fixture-refusal"

const MIN = 60_000
const HOUR = 60 * MIN
const SEVERITIES: FindingSeverity[] = ["critical", "high", "medium", "low", "info"]
const STATUSES: FindingStatus[] = ["open", "acknowledged", "not-a-threat", "resolved"]
const CONFIDENCES: FindingConfidence[] = ["low", "medium", "high"]
/** A person's note, at most (`MAX_NOTE`). */
const MAX_NOTE = 2000
/** What one report or update may bring, at most (`MAX_RECORDS_PER_CALL`, `MAX_QUERIES`, `MAX_NODES`, `MAX_ACTIONS`). */
const MAX_RECORDS_PER_CALL = 200
const MAX_QUERIES = 20
const MAX_NODES = 50
const MAX_ACTIONS = 10
/** A report's fields (`ReportFindingDto`). */
const REPORT_FIELDS = [
  "records",
  "queries",
  "key",
  "title",
  "summary",
  "severity",
  "category",
  "confidence",
  "nodes",
  "actions",
  "firstSeen",
  "lastSeen",
]
const CATEGORIES: FindingCategory[] = [
  "scanning",
  "lateral-movement",
  "command-and-control",
  "exfiltration",
  "credential-access",
  "unusual-cryptography",
  "policy",
  "other",
]
const AGENT = FIXTURE_AGENT_NAME
/** Who decided the seeded findings a person decided: the fixture console's own person. */
const PERSON = SESSION.username
/** A list's page, at most and when unasked (`FindingListQueryDto`). */
const MAX_LIST = 200
const DEFAULT_LIST = 50
/** A summary's days, at most and when unasked (`FindingSummaryQueryDto`). */
const MAX_SUMMARY_DAYS = 90
const SUMMARY_DAYS = 30
/** The fields an attacker can choose, which the API marks on a search page (`UNTRUSTED_FIELDS`). */
const UNTRUSTED = ["server", "serverName", "process", "userName", "unit", "group", "details"]
/** The group keys among them, which a summary or a comparison names (`UNTRUSTED_GROUPS`). */
const UNTRUSTED_GROUPS = ["process", "unit", "user", "serverName"]
/** A flow search's filters that name things: each a list (`FlowFilterDto`'s `@Names()`), with the record field it matches. */
const NAMES: Record<string, string> = {
  process: "process",
  unit: "unit",
  user: "userName",
  transport: "transport",
  protocol: "protocol",
  application: "appProtocol",
  keyExchange: "keyExchange",
  peer: "peer",
  endReason: "endReason",
  ruleId: "ruleId",
  grantId: "grantId",
}
/** What a summary groups by (`GROUPS`), and the record field each reads. */
const GROUPS: Record<string, string> = {
  node: "nodeId",
  process: "process",
  unit: "unit",
  user: "userName",
  clientAddress: "clientAddress",
  serverAddress: "serverIp",
  serverName: "server",
  port: "serverPort",
  protocol: "protocol",
  application: "appProtocol",
  peer: "peer",
  outcome: "outcome",
  time: "time",
}
/** What a comparison groups by (`COMPARE_GROUPS`): no time bucket, and no outcome. */
const COMPARE_GROUPS = Object.keys(GROUPS).filter((g) => g !== "time" && g !== "outcome")
/** How a flow went (`OUTCOMES`). */
const OUTCOMES = ["answered", "refused", "unanswered", "unknown"]

/** What a search or a summary reads (`KINDS`). */
const KINDS = ["flows", "probes", "refusals"] as const

/**
 * Each kind's filters, groupings (with the field each reads), sorts and
 * untrusted words, as the API holds a query to them (`flow-kinds.ts`).
 */
export const KIND_SPECS = {
  flows: {
    // In the API's order (`FLOW_FILTERS`, `FIELDS`), which its refusals list them in.
    filters: [
      "source",
      "role",
      "process",
      "unit",
      "user",
      "transport",
      "protocol",
      "application",
      "keyExchange",
      "peer",
      "endReason",
      "clientAddress",
      "serverAddress",
      "serverName",
      "ports",
      "minBytes",
      "joined",
      "outcome",
      "ruleId",
      "grantId",
      "jitElevated",
    ],
    fields: [
      "id",
      "nodeId",
      "flowId",
      "endReason",
      "startTime",
      "endTime",
      "source",
      "role",
      "interfaceIndex",
      "networkType",
      "transport",
      "ipProtocol",
      "clientAddress",
      "clientPort",
      "server",
      "serverIp",
      "serverPort",
      "serverName",
      "protocol",
      "appProtocol",
      "payload",
      "joined",
      "incomplete",
      "keyExchange",
      "group",
      "standing",
      "lagging",
      "clientOfferedPq",
      "authentication",
      "tlsVersion",
      "cipher",
      "process",
      "pid",
      "userId",
      "userName",
      "unit",
      "peer",
      "relays",
      "clientIpv4",
      "serverIpv4",
      "espClientSpi",
      "espServerSpi",
      "outcome",
      "icmpError",
      "tcpFlagsToServer",
      "tcpFlagsToClient",
      "bytesToServer",
      "bytesToClient",
      "packetsToServer",
      "packetsToClient",
      "ruleId",
      "grantId",
      "jitElevated",
      "details",
    ],
    names: NAMES,
    groups: GROUPS,
    sorts: { search: ["end", "bytes"], summary: ["bytes", "flows", "records", "first", "last"] },
    size: "bytes",
    untrustedFields: UNTRUSTED,
    untrustedGroups: UNTRUSTED_GROUPS,
  },
  probes: {
    filters: ["source", "process", "unit", "user", "transport", "peer", "endReason", "direction", "prober", "overflow"],
    fields: [
      "id",
      "nodeId",
      "probeId",
      "endReason",
      "startTime",
      "endTime",
      "direction",
      "overflow",
      "source",
      "prober",
      "peer",
      "interfaceIndex",
      "transport",
      "ipProtocol",
      "targetAddresses",
      "targetAddressesEstimated",
      "targetPorts",
      "targetPortsEstimated",
      "addressSample",
      "portSample",
      "probes",
      "refused",
      "unanswered",
      "process",
      "pid",
      "userId",
      "userName",
      "unit",
    ],
    names: { process: "process", unit: "unit", user: "userName", transport: "transport", peer: "peer", endReason: "endReason" },
    groups: {
      node: "nodeId",
      direction: "direction",
      prober: "prober",
      process: "process",
      unit: "unit",
      user: "userName",
      transport: "transport",
      peer: "peer",
      time: "time",
    } as Record<string, string>,
    sorts: { search: ["end"], summary: ["records", "first", "last", "probes"] },
    size: "probes",
    untrustedFields: ["process", "userName", "unit"],
    untrustedGroups: ["process", "unit", "user"],
  },
  refusals: {
    filters: ["peer", "stage", "reason", "sourceAddress", "destination", "ruleId", "grantId", "overflow"],
    fields: ["id", "nodeId", "stage", "reason", "sourceAddress", "peer", "destination", "ruleId", "grantId", "probeDetail", "payloadSample", "overflow", "count", "startTime", "endTime"],
    names: { peer: "peer", stage: "stage", reason: "reason", destination: "destination", ruleId: "ruleId", grantId: "grantId" },
    groups: {
      node: "nodeId",
      stage: "stage",
      reason: "reason",
      sourceAddress: "sourceAddress",
      peer: "peer",
      destination: "destination",
      time: "time",
    } as Record<string, string>,
    sorts: { search: ["end"], summary: ["records", "first", "last", "refusals"] },
    size: "refusals",
    untrustedFields: ["destination", "probeDetail", "payloadSample"],
    untrustedGroups: ["destination"],
  },
}
/** Every kind's filters, fields and groupings together: one its kind lacks is refused by name. */
const ALL_FILTERS = [...new Set(Object.values(KIND_SPECS).flatMap((k) => k.filters))]
const ALL_FIELDS = [...new Set(Object.values(KIND_SPECS).flatMap((k) => k.fields))]
const ALL_GROUPS = [...new Set(Object.values(KIND_SPECS).flatMap((k) => Object.keys(k.groups)))]
/** Exact DTO field whitelists for flow-record POST endpoints (`FlowSearchDto`, `FlowSummaryDto`, `FlowCompareDto`). */
const SEARCH_FIELDS = ["from", "to", "nodes", "kind", ...ALL_FILTERS, "fields", "sort", "order", "limit", "cursor"] as const
const SUMMARY_FIELDS = ["from", "to", "nodes", "kind", ...ALL_FILTERS, "groupBy", "bucket", "sort", "limit"] as const
const COMPARE_FIELDS = ["from", "to", "nodes", ...KIND_SPECS.flows.filters, "baselineFrom", "baselineTo", "groupBy", "sort", "limit"] as const

/** A time bucket's width (`BUCKETS`). */
const BUCKETS: Record<string, number> = { "1m": MIN, "5m": 5 * MIN, "15m": 15 * MIN, "1h": HOUR, "1d": 24 * HOUR }
/** An end as its bucket starts, as `date_bin` since 2000-01-01 (a day boundary, as the epoch is) bins it. */
const binned = (iso: string, bucket: unknown) => {
  const width = BUCKETS[typeof bucket === "string" ? bucket : "1h"]
  return new Date(Math.floor(Date.parse(iso) / width) * width).toISOString()
}

/** An IPv4 address as its 32 bits, or null. The fixture's fleet holds IPv4 alone. */
const ipv4 = (v: string): number | null => {
  const parts = v.split(".")
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null
  return parts.reduce((n, p) => n * 256 + Number(p), 0)
}
/** Whether an address is the one named, or in the network named (`<<=`). */
const within = (value: unknown, want: string) => {
  if (typeof value !== "string") return false
  const [net, bits] = want.split("/")
  if (bits === undefined) return value === net
  const [a, b] = [ipv4(value), ipv4(net)]
  if (a === null || b === null) return false
  const size = 2 ** (32 - Number(bits))
  return Math.floor(a / size) === Math.floor(b / size)
}
/** An address or a network as the API takes one (`addressOrNetwork`): IPv4 or IPv6, no zone, a prefix in range. */
const addressOrNetwork = (v: unknown) => {
  if (typeof v !== "string" || v.length > 64 || v.includes("%")) return false
  const [address, bits, ...rest] = v.split("/")
  const family = isIP(address)
  if (family === 0 || rest.length) return false
  return bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128))
}

/** A probe summary's or refusal's id (`probe:7`) as the number its order ties on. */
const seq = (id: string) => Number(id.slice(id.indexOf(":") + 1))

/**
 * The office's probe summaries, as anchor sends them (`anchor.observed_probe`):
 * ws-ops-02's python3 scan of the subnet, one record each half hour of the
 * four it went on, and something outside knocking on gateway-1's ports.
 */
function probeSummaries(realmId: string): ApiFlowRecord[] {
  if (realmId !== "office") return []
  const now = getNow()
  const at = (minutes: number) => new Date(now - minutes * MIN).toISOString()
  const scan = Array.from({ length: 8 }, (_, i) => {
    const end = 5 + i * 30
    return {
      id: `probe:${9101 + i}`,
      nodeId: "n-ws-ops-02",
      probeId: "77",
      endReason: i === 0 ? "active" : "idle",
      startTime: at(end + 1),
      endTime: at(end),
      direction: "outbound",
      overflow: false,
      source: "interfaces",
      prober: "10.20.0.6",
      peer: null,
      interfaceIndex: 2,
      transport: "tcp",
      ipProtocol: 6,
      targetAddresses: 31,
      // Past its 16-address sample anchor estimates the count.
      targetAddressesEstimated: true,
      targetPorts: 10,
      targetPortsEstimated: false,
      addressSample: Array.from({ length: 16 }, (_, k) => `10.20.0.${k * 3 + 2}`),
      portSample: [5432, 3306, 22, 445, 8443, 443, 80, 139, 3389, 6379],
      probes: 230 + i * 7,
      refused: 150 + i * 3,
      unanswered: 80 + i * 4,
      process: "python3",
      pid: 48211,
      userId: "1003",
      userName: "svc-backup",
      unit: null,
    }
  })
  const knock = {
    id: "probe:9201",
    nodeId: "n-gateway-1",
    probeId: "12",
    endReason: "idle",
    startTime: at(72),
    endTime: at(70),
    direction: "inbound",
    overflow: false,
    source: "interfaces",
    prober: "203.0.113.80",
    peer: null,
    interfaceIndex: 1,
    transport: "tcp",
    ipProtocol: 6,
    targetAddresses: 1,
    targetAddressesEstimated: false,
    targetPorts: 1024,
    targetPortsEstimated: true,
    addressSample: ["192.168.20.1"],
    portSample: Array.from({ length: 32 }, (_, k) => k + 1),
    probes: 1024,
    refused: 0,
    unanswered: 1024,
    process: null,
    pid: null,
    userId: null,
    userName: null,
    unit: null,
  }
  // Past the 8,192 summaries anchor holds for a source (its interfaces, or its overlay) it folds the rest into one overflow summary a direction:
  // it names no prober, interface, transport, peer or ports, and still samples the addresses.
  const overflow = {
    ...knock,
    id: "probe:9202",
    probeId: "13",
    startTime: at(101),
    endTime: at(100),
    overflow: true,
    prober: null,
    interfaceIndex: null,
    transport: null,
    ipProtocol: null,
    targetAddresses: 4000,
    targetAddressesEstimated: true,
    targetPorts: null,
    targetPortsEstimated: false,
    addressSample: Array.from({ length: 16 }, (_, k) => `10.20.0.${k + 11}`),
    portSample: [],
    probes: 9000,
    refused: 0,
    unanswered: 9000,
  }
  return [...scan, knock, overflow]
}

/** The office's refusals (`anchor.refused`): a replayed knock at gateway-1, and a blocked node trying to come back. */
function refusals(realmId: string): ApiFlowRecord[] {
  if (realmId !== "office") return []
  const now = getNow()
  const at = (minutes: number) => new Date(now - minutes * MIN).toISOString()
  const row = (id: number, nodeId: string, minutes: number, rest: Partial<ApiFlowRecord>): ApiFlowRecord => ({
    id: `refusal:${id}`,
    nodeId,
    startTime: at(minutes + 1),
    endTime: at(minutes),
    reason: null,
    sourceAddress: null,
    peer: null,
    destination: null,
    overflow: false,
    count: 1,
    stage: "knock",
    ruleId: null,
    grantId: null,
    probeDetail: null,
    payloadSample: null,
    ...rest,
  })
  return [
    row(9301, "n-gateway-1", 40, { stage: "knock", reason: "replayed", sourceAddress: "198.51.100.7", count: 14 }),
    row(9302, "n-gateway-1", 39, { stage: "knock", reason: "replayed", sourceAddress: "198.51.100.7", count: 9 }),
    // A stage's overflow row, past 4,096 keys a minute: it names only its stage.
    row(9304, "n-gateway-1", 90, { stage: "gate", overflow: true, count: 5100 }),
    row(9303, "n-gateway-2", 25, {
      stage: "introduction",
      reason: "blocked",
      sourceAddress: "10.20.0.6",
      peer: "n-ws-ops-02",
      count: 3,
    }),
  ]
}

/** A finding as the store holds it: its whole timeline, of which the API answers the latest {@link MAX_TIMELINE}. */
type Stored = Omit<ApiFindingDetail, "timelineTotal">
/** How many of a finding's latest timeline entries one read answers (`MAX_TIMELINE`). */
const MAX_TIMELINE = 500

/** A fixed id per seed, so links into the fixtures keep working. */
const findingId = (n: number) => `7a1c2a5e-0000-4000-8000-${String(n).padStart(12, "0")}`

/** Records as the store would have copied them when the agent cited them. */
function records(
  seed: number,
  count: number,
  at: number,
  node: string,
  make: (i: number) => Partial<ApiFlowRecord>,
  /** The first record's number among the seed's, for a second batch cited later. */
  offset = 0
): ApiFindingDetail["evidence"] & object {
  return Array.from({ length: count }, (_, k) => {
    const i = offset + k
    const end = at - k * 7_000
    const id = seed * 1000 + i
    return {
      recordId: id,
      addedAt: new Date(at).toISOString(),
      record: {
        id: String(id),
        nodeId: node,
        startTime: new Date(end - 1_500).toISOString(),
        endTime: new Date(end).toISOString(),
        role: "client",
        transport: "tcp",
        ...make(i),
      } as ApiFlowRecord,
    }
  })
}

interface Seed {
  n: number
  realmId: string
  node: string
  title: string
  summary: string
  severity: FindingSeverity
  category: FindingCategory
  confidence: ApiFinding["confidence"]
  status: FindingStatus
  statusBy?: "agent" | "person"
  /** The seed of the same key it follows, closed before this one opened (`previousId`). */
  follows?: number
  /** Hours before now it was first reported, and last seen. */
  opened: number
  last: number
  acknowledgedAfter?: number
  actions?: Omit<ApiSuggestedAction, "done">[]
  queries?: ApiSavedQuery[]
  evidence?: (at: number) => ApiFindingDetail["evidence"]
  timeline?: (at: (h: number) => string) => ApiFindingEvent[]
}

const PORTS = [5432, 3306, 22, 445, 8443, 443, 80, 139, 3389, 6379]

/**
 * One connection of the scan as the flow records cited it, with an outcome:
 * a third answered, a third refused, a third unanswered. The refused and
 * unanswered carry no payload, which an anchor that sends outcomes folds into
 * a probe summary instead (`probeSummaries`): they stand for what such an
 * anchor would make a flow (a refused or unanswered request), kept at 0 bytes
 * so the screens drawn from these records stay as they are.
 */
const probe = (i: number): Partial<ApiFlowRecord> => ({
  process: "python3",
  pid: 48211,
  userName: "svc-backup",
  clientAddress: "10.20.0.6",
  serverIp: `10.20.0.${((i * 7) % 60) + 2}`,
  server: `10.20.0.${((i * 7) % 60) + 2}`,
  serverPort: PORTS[i % PORTS.length],
  endReason: i % 3 === 1 ? "idle" : "closed",
  outcome: i % 3 === 2 ? "answered" : i % 3 === 0 ? "refused" : "unanswered",
  bytesToServer: i % 3 === 2 ? 74 : 0,
  bytesToClient: i % 3 === 2 ? 312 : 0,
})

function seeds(now: number): Seed[] {
  const iso = (h: number) => new Date(now - h * HOUR).toISOString()
  return [
    {
      n: 1,
      realmId: "office",
      node: "n-ws-ops-02",
      title: "Port scan of the office subnet from ws-ops-02",
      summary:
        "python3, run by svc-backup, opened 1,912 connections to 31 hosts in four minutes. Most were refused or unanswered. " +
        "svc-backup has only ever reached the backup host before, so this looks like a foothold mapping the subnet, not maintenance.",
      severity: "critical",
      category: "scanning",
      confidence: "high",
      status: "open",
      opened: 3.5,
      last: 0.1,
      actions: [
        { kind: "block_node", nodeId: "n-ws-ops-02", reason: "Cuts it off the overlay while the host is inspected." },
        { kind: "inspect_host", nodeId: "n-ws-ops-02", reason: "Check svc-backup's cron entries and recent logins." },
        {
          kind: "rotate_credentials",
          nodeId: "n-ws-ops-02",
          reason: "svc-backup's SSH key and any secret on ws-ops-02.",
        },
      ],
      queries: [
        // One the API would save (`savedQueries`): its window given, at most 7 days, no realmId. It names
        // no node, since the API takes node ids as UUIDs and the fixture fleet's are `n-<name>`.
        {
          tool: "search_flow_records",
          arguments: { from: iso(4), to: iso(0), process: ["python3"], user: ["svc-backup"], limit: 50 },
          label: "python3 run by svc-backup, the last 4 hours",
        },
        {
          tool: "summarize_flow_records",
          arguments: { from: iso(4), to: iso(0), process: ["python3"], groupBy: ["serverName"] },
          label: "The hosts python3 reached, the last 4 hours",
        },
        // Probe summaries and refusals are cited by a saved query, with its kind.
        {
          tool: "summarize_flow_records",
          arguments: { kind: "probes", from: iso(4), to: iso(0), direction: "outbound", groupBy: ["prober", "process"] },
          label: "Who scanned out, the last 4 hours",
        },
        {
          tool: "search_flow_records",
          arguments: { kind: "refusals", from: iso(4), to: iso(0), stage: ["introduction"] },
          label: "ws-ops-02 turned away at the gateways",
        },
        // A search saved with `fields` answers those alone: the rerun shows only what it holds.
        {
          tool: "search_flow_records",
          arguments: { kind: "probes", from: iso(4), to: iso(0), direction: "inbound", fields: ["prober", "overflow", "probes"] },
          label: "What probed in, the last 4 hours",
        },
        {
          tool: "summarize_flow_records",
          arguments: { kind: "refusals", from: iso(4), to: iso(0), groupBy: ["stage"] },
          label: "Refusals by stage, the last 4 hours",
        },
      ],
      // The 24 records it was reported with, then twelve added at its last sighting 3.4 hours later: oldest
      // first, as the API answers evidence.
      evidence: (at) => [
        ...records(1, 24, at - 3.4 * HOUR, "n-ws-ops-02", probe),
        ...records(1, 12, at, "n-ws-ops-02", probe, 24),
      ],
      timeline: (at) => [
        {
          at: at(3.5),
          actor: "agent",
          actorName: AGENT,
          action: "reported",
          details: { severity: "high", records: 24, queries: 1 },
        },
        {
          at: at(2.5),
          actor: "agent",
          actorName: AGENT,
          action: "updated",
          details: {
            severity: { from: "high", to: "critical" },
            note: "svc-backup has never scanned before.",
            queries: 1,
          },
        },
        {
          at: at(0.1),
          actor: "agent",
          actorName: AGENT,
          action: "added",
          details: {
            severity: "critical",
            title: "Port scan of the office subnet from ws-ops-02",
            records: 12,
            queries: 0,
          },
        },
      ],
    },
    {
      n: 2,
      realmId: "office",
      node: "n-gateway-1",
      title: "New SSH sessions from gateway-1 to office workstations",
      summary:
        "sshd on gateway-1 opened sessions to ws-ops-01 and ws-ops-03 for the first time this month, as root, with an OpenSSH_9.6 client. " +
        "No change ticket names them.",
      severity: "high",
      category: "lateral-movement",
      confidence: "medium",
      status: "acknowledged",
      statusBy: "person",
      opened: 7,
      last: 3,
      acknowledgedAfter: 0.6,
      actions: [
        { kind: "contact_owner", nodeId: "n-gateway-1", reason: "Ask whether the sessions were planned work." },
      ],
      evidence: (at) =>
        records(2, 6, at, "n-gateway-1", (i) => ({
          process: "ssh",
          userName: "root",
          clientAddress: "10.20.0.1",
          serverIp: i % 2 ? "10.20.0.7" : "10.20.0.5",
          server: i % 2 ? "10.20.0.7" : "10.20.0.5",
          serverPort: 22,
          appProtocol: "ssh",
          bytesToServer: 18_400 + i * 900,
          bytesToClient: 52_100 + i * 1_700,
        })),
      timeline: (at) => [
        {
          at: at(7),
          actor: "agent",
          actorName: AGENT,
          action: "reported",
          details: { severity: "high", records: 6, queries: 0 },
        },
        {
          at: at(6.4),
          actor: "person",
          actorName: PERSON,
          action: "status",
          details: { from: "open", to: "acknowledged" },
        },
      ],
    },
    {
      n: 3,
      realmId: "field",
      node: "n-rugged-01",
      title: "Large upload to a host never seen before from rugged-01",
      summary:
        "curl sent 2.4 GB to 203.0.113.40:443 with no server name, from a laptop that uploads a few megabytes a day.",
      severity: "medium",
      category: "exfiltration",
      confidence: "medium",
      status: "open",
      opened: 27,
      last: 26,
      actions: [
        { kind: "contact_owner", nodeId: "n-rugged-01", reason: "Ask who ran the upload, and what it carried." },
        { kind: "block_node", nodeId: "n-rugged-01", reason: "Only if the owner cannot account for it." },
      ],
      evidence: (at) =>
        records(3, 3, at, "n-rugged-01", () => ({
          process: "curl",
          userName: "operator",
          clientAddress: "10.30.0.10",
          serverIp: "203.0.113.40",
          server: "203.0.113.40",
          serverPort: 443,
          protocol: "tls",
          bytesToServer: 812_000_000,
          bytesToClient: 41_000,
        })),
    },
    {
      n: 4,
      realmId: "lab",
      node: "n-bench-2",
      title: "Nightly backup to bench-1 over TLS 1.2 without forward secrecy",
      summary: "rsync over stunnel each night at 02:00. It matches the backup job, so the agent closed it as benign.",
      severity: "low",
      category: "unusual-cryptography",
      confidence: "high",
      status: "not-a-threat",
      opened: 52,
      last: 4,
    },
    {
      n: 5,
      realmId: "office",
      node: "n-ws-ops-01",
      title: "Beacon every 60 s from ws-ops-01 to 198.51.100.23",
      summary:
        "A process named updater reached the same address every minute for a day. The vendor confirmed it as its licence check.",
      severity: "medium",
      category: "command-and-control",
      confidence: "low",
      status: "resolved",
      statusBy: "person",
      opened: 9 * 24 + 3,
      last: 8 * 24,
      acknowledgedAfter: 1.1,
    },
    // A second open finding on ws-ops-02: the node is named once among those needing attention.
    {
      n: 12,
      realmId: "office",
      node: "n-ws-ops-02",
      title: "ws-ops-02 copied 340 MB to an address it has never reached",
      summary:
        "An scp run by svc-backup sent 340 MB to 203.0.113.77 over SSH, an hour after the scan began. It may be the backup's new target, or the scan's next step.",
      severity: "medium",
      category: "exfiltration",
      confidence: "low",
      status: "open",
      opened: 2.2,
      last: 2.1,
      evidence: (at) =>
        records(12, 2, at, "n-ws-ops-02", () => ({
          process: "scp",
          userName: "svc-backup",
          clientAddress: "10.20.0.6",
          serverIp: "203.0.113.77",
          server: "203.0.113.77",
          serverPort: 22,
          protocol: "ssh",
          endReason: "closed",
          bytesToServer: 170_000_000,
          bytesToClient: 52_000,
        })),
    },
    // On ws-ops-03, which already needs care for its credential, and the same thing as seed 6 again: it follows it.
    {
      n: 13,
      realmId: "office",
      node: "n-ws-ops-03",
      follows: 6,
      title: "Failed logins to the domain controller from ws-ops-03 again",
      summary:
        "Kerberos pre-authentication failed 46 times in ten minutes for four accounts. The same as twelve days ago, which its owner closed as a stale saved password.",
      severity: "low",
      category: "credential-access",
      confidence: "medium",
      status: "open",
      opened: 5,
      last: 4.6,
      evidence: (at) =>
        records(13, 3, at, "n-ws-ops-03", () => ({
          process: "lsass",
          clientAddress: "10.20.0.7",
          serverIp: "10.20.0.2",
          server: "10.20.0.2",
          serverPort: 88,
          transport: "udp",
          endReason: "idle",
          bytesToServer: 1_400,
          bytesToClient: 900,
        })),
    },
    // On rugged-05, blocked when it was reported lost: the block it suggests is already in force.
    {
      n: 14,
      realmId: "field",
      node: "n-rugged-05",
      title: "rugged-05 tried to reach the field gateway after it was reported lost",
      summary:
        "Its overlay address sent handshakes to uplink-1 every few minutes this morning. The block in force refused each one.",
      severity: "low",
      category: "policy",
      confidence: "high",
      status: "open",
      opened: 6,
      last: 1,
      actions: [{ kind: "block_node", nodeId: "n-rugged-05", reason: "Keeps it shut out of field." }],
      evidence: (at) =>
        records(14, 3, at, "n-rugged-05", () => ({
          process: null,
          clientAddress: "10.30.0.14",
          serverIp: "10.30.0.1",
          server: "10.30.0.1",
          serverPort: 4700,
          transport: "udp",
          endReason: "idle",
          bytesToServer: 148,
          bytesToClient: 0,
        })),
    },
    // Older, settled: the chart's history.
    ...(
      [
        [
          6,
          "office",
          "n-ws-ops-03",
          "high",
          "credential-access",
          12 * 24 + 5,
          "Repeated failed logins to the domain controller from ws-ops-03",
        ],
        [
          7,
          "field",
          "n-uplink-1",
          "medium",
          "policy",
          15 * 24 + 2,
          "uplink-1 relayed traffic for a node outside the field realm",
        ],
        [
          8,
          "office",
          "n-gateway-2",
          "low",
          "unusual-cryptography",
          18 * 24 + 7,
          "SSH with ecdh-sha2-nistp256 only from gateway-2",
        ],
        [9, "lab", "n-bench-1", "medium", "scanning", 21 * 24 + 1, "Service discovery sweep from bench-1"],
        [
          10,
          "office",
          "n-ws-ops-01",
          "info",
          "other",
          24 * 24 + 4,
          "New browser build on ws-ops-01 reached its update server",
        ],
        [11, "field", "n-rugged-02", "high", "exfiltration", 26 * 24 + 6, "Archive upload from rugged-02 after hours"],
      ] as const
    ).map(
      ([n, realmId, node, severity, category, opened, title]): Seed => ({
        n,
        realmId,
        node,
        title,
        summary: "Checked with the node's owner and closed.",
        severity,
        category,
        confidence: "medium",
        status: n % 2 ? "not-a-threat" : "resolved",
        statusBy: "person",
        opened,
        last: opened - 2,
        acknowledgedAfter: 0.4 + (n % 3) * 0.3,
      })
    ),
  ]
}

function seed(s: Seed, now: number): Stored {
  const at = (h: number) => new Date(now - h * HOUR).toISOString()
  const evidence = s.evidence?.(now - s.last * HOUR) ?? []
  return {
    id: findingId(s.n),
    realmId: s.realmId,
    key: `seed-${s.follows ?? s.n}`,
    title: s.title,
    summary: s.summary,
    severity: s.severity,
    category: s.category,
    confidence: s.confidence,
    status: s.status,
    statusBy: s.statusBy ?? "agent",
    nodeIds: [s.node],
    actions: (s.actions ?? []).map((a) => ({ ...a, done: null })),
    queries: s.queries ?? [],
    reportedBy: AGENT,
    previousId: s.follows ? findingId(s.follows) : null,
    firstSeen: at(s.opened),
    lastSeen: at(s.last),
    createdAt: at(s.opened),
    updatedAt: at(s.last),
    acknowledgedAt: s.acknowledgedAfter !== undefined ? at(s.opened - s.acknowledgedAfter) : null,
    evidenceCount: evidence.length,
    evidence,
    timeline: s.timeline?.(at) ?? defaultTimeline(s, at, evidence.length),
  }
}

/**
 * A seed's timeline oldest first, as the API answers it: reported, then each
 * status it was given and by whom -- acknowledged, then settled.
 */
function defaultTimeline(s: Seed, at: (h: number) => string, cited: number): ApiFindingEvent[] {
  const events: ApiFindingEvent[] = [
    {
      at: at(s.opened),
      actor: "agent",
      actorName: AGENT,
      action: "reported",
      details: {
        severity: s.severity,
        records: cited,
        queries: s.queries?.length ?? 0,
        // One that follows a closed finding of the same key names it, as the API logs it.
        ...(s.follows ? { previousId: findingId(s.follows) } : {}),
      },
    },
  ]
  let from: FindingStatus = "open"
  if (s.acknowledgedAfter !== undefined) {
    events.push({
      at: at(s.opened - s.acknowledgedAfter),
      actor: "person",
      actorName: PERSON,
      action: "status",
      details: { from, to: "acknowledged" },
    })
    from = "acknowledged"
  }
  if (s.status !== from) {
    const agent = (s.statusBy ?? "agent") === "agent"
    events.push({
      at: at(s.last),
      actor: agent ? "agent" : "person",
      actorName: agent ? AGENT : PERSON,
      action: "status",
      details: { from, to: s.status },
    })
  }
  return events
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** A finding's id in a path (`ParseUUIDPipe({ version: '4' })`). */
function findingIdOf(id: string): string {
  if (!UUID_V4.test(id)) throw new FixtureRefusal(400, "Validation failed (uuid v 4 is expected)")
  return id
}

/** A step's index in a path (`ParseIntPipe`). */
function indexOf(index: string): number {
  if (!/^-?\d+$/.test(index)) throw new FixtureRefusal(400, "Validation failed (numeric string is expected)")
  return Number(index)
}

/** A flow record's id in a path, as the API's `RecordIdPipe` reads it: the number a query answered. */
function recordIdOf(id: string): string {
  if (!/^\d{1,15}$/.test(id) || Number(id) < 1)
    throw new FixtureRefusal(400, "A flow record id is a whole number of 1 to 15 digits, as a query answered it.")
  return String(Number(id))
}

/** A string field of a body, as `@IsString() @MinLength(1) @MaxLength(max)` refuses one. */
function textOf(body: Record<string, unknown>, name: string, max: number, optional = false) {
  const v = body[name]
  // `@IsOptional()` lets null through as it does undefined.
  if ((v === undefined || v === null) && optional) return
  if (typeof v !== "string") throw new FixtureRefusal(400, `${name} must be a string`)
  if (v.trim().length < 1) throw new FixtureRefusal(400, `${name} must be longer than or equal to 1 characters`)
  if (v.trim().length > max) throw new FixtureRefusal(400, `${name} must be shorter than or equal to ${max} characters`)
}

/** A body field one of `allowed` (`@IsIn`), or with `optional` absent (`@IsOptional()`). */
function oneOf(body: Record<string, unknown>, name: string, allowed: readonly string[], optional = false) {
  if ((body[name] === undefined || body[name] === null) && optional) return
  if (!allowed.includes(body[name] as string))
    throw new FixtureRefusal(400, `${name} must be one of the following values: ${allowed.join(", ")}`)
}

/** True for prototype keys stripped by NestJS `ValidationPipe` (`stripProtoKeys` + `class-transformer`). */
export function isIgnoredByValidationPipe(key: string): boolean {
  if (key === "__proto__" || key === "prototype" || key === "constructor") return true
  const desc = Object.getOwnPropertyDescriptor(Object.prototype, key)
  return Boolean(desc && !desc.set)
}

/** A body holds only the DTO's own fields (`requestPipe()`'s `forbidNonWhitelisted`). */
export function onlyKnown(body: unknown, known: readonly string[]): Record<string, unknown> {
  if (body === undefined || body === null || typeof body !== "object") return {}
  const rec = body as Record<string, unknown>
  const stray = Object.keys(rec).find((k) => !known.includes(k) && !isIgnoredByValidationPipe(k))
  if (stray !== undefined) throw new FixtureRefusal(400, `property ${stray} should not exist`)
  return rec
}

/**
 * Mirrors NestJS `ValidationPipe`'s `isCtorNotEqual` check on DTOs with no required fields
 * (`UpdateServiceAccountDto`, `FlowSearchDto`, `UpdateFindingDto`), running after field validation.
 */
export function expectObject(body: unknown): void {
  if (body !== undefined && body !== null && (Array.isArray(body) || typeof body !== "object")) {
    throw new FixtureRefusal(400, "Validation failed (object is expected)")
  }
}

/** An optional body list of at most `max` (`@IsOptional() @IsArray() @ArrayMaxSize`), each item `each`'s. */
function listIn(
  body: Record<string, unknown>,
  name: string,
  max: number,
  each: { ok: (v: unknown) => boolean; message: string } | null = null
) {
  const v = body[name]
  if (v === undefined || v === null) return
  if (!Array.isArray(v)) throw new FixtureRefusal(400, `${name} must be an array`)
  if (v.length > max) throw new FixtureRefusal(400, `${name} must contain no more than ${max} elements`)
  if (each && !v.every(each.ok)) throw new FixtureRefusal(400, each.message)
}

/** What a report and an update may both bring (`EvidenceDto`): record ids as a query answered them, and saved queries. */
function evidenceOf(body: Record<string, unknown>) {
  listIn(body, "records", MAX_RECORDS_PER_CALL, {
    ok: (v) =>
      (typeof v === "string" && /^\d{1,15}$/.test(v) && Number(v) >= 1) ||
      (typeof v === "number" && Number.isSafeInteger(v) && v >= 1),
    message: "each value in records must be an integer number",
  })
  listIn(body, "queries", MAX_QUERIES, {
    ok: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
    message: "each value in nested property queries must be either object or array",
  })
}

/**
 * The ISO 8601 pattern validator's `isISO8601` tests (validator/lib/isISO8601.js), which takes more than RFC 3339:
 * a date alone, a space for the `T`, a lower-case `z`, a week or ordinal date.
 */
const ISO8601 =
  /^([+-]?\d{4}(?!\d{2}\b))((-?)((0[1-9]|1[0-2])(\3([12]\d|0[1-9]|3[01]))?|W([0-4]\d|5[0-3])(-?[1-7])?|(00[1-9]|0[1-9]\d|[12]\d{2}|3([0-5]\d|6[1-6])))([T\s]((([01]\d|2[0-3])((:?)[0-5]\d)?|24:?00)([.,]\d+(?!:))?)?(\17[0-5]\d([.,]\d+)?)?([zZ]|([+-])([01]\d|2[0-3]):?([0-5]\d)?)?)?)?$/

/** What `strict` adds to the pattern, as validator checks it: the day exists (no 30 February, no day 366 of 2026). */
function dayExists(v: string): boolean {
  const ordinal = v.match(/^(\d{4})-?(\d{3})([ T]{1}\.*|$)/)
  if (ordinal) {
    const year = Number(ordinal[1])
    return Number(ordinal[2]) <= ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365)
  }
  const [, year, month, day] = v.match(/(\d{4})-?(\d{0,2})-?(\d*)/)!.map(Number)
  if (!month || !day) return true
  const d = new Date(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`)
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day
}

/** An optional ISO 8601 time, as `@IsOptional() @IsISO8601({ strict: true })` takes it. */
function timeOf(body: Record<string, unknown>, name: string) {
  const v = body[name]
  if (v === undefined || v === null) return
  if (typeof v !== "string" || !ISO8601.test(v) || !dayExists(v))
    throw new FixtureRefusal(400, `${name} must be a valid ISO 8601 date string`)
}

/** A comma-separated list in a query, each value one of `allowed`, or the API's 400 (`@IsIn(..., { each: true })`). */
function listOf<T extends string>(query: URLSearchParams, name: string, allowed: readonly T[]): T[] {
  const v = query.get(name)
  const values = v === null ? [] : v.split(",")
  if (values.some((x) => !allowed.includes(x as T)))
    throw new FixtureRefusal(400, `each value in ${name} must be one of the following values: ${allowed.join(", ")}`)
  return values as T[]
}

/** Integer field validator emitting class-validator's exact `@IsInt`/`@Min`/`@Max` messages. */
export function intBounds(val: unknown, name: string, min: number, max: number) {
  if (typeof val !== "number" || !Number.isInteger(val)) throw new FixtureRefusal(400, `${name} must be an integer number`)
  if (val < min) throw new FixtureRefusal(400, `${name} must not be less than ${min}`)
  if (val > max) throw new FixtureRefusal(400, `${name} must not be greater than ${max}`)
}

/** A whole number in a query, within its bounds, or the API's 400; `fallback` when absent. */
function intOf(query: URLSearchParams, name: string, min: number, max: number, fallback: number): number {
  const v = query.get(name)
  if (v === null) return fallback
  const n = Number(v)
  intBounds(n, name, min, max)
  return n
}

/** A finding as the list answers it: without its evidence and timeline. */
const view = (s: Stored): ApiFinding => {
  const f: Partial<Stored> = { ...s }
  delete f.evidence
  delete f.timeline
  return f as ApiFinding
}

/** A time zone the API takes (`IsTimeZone`): an IANA name `Intl` knows. */
function validZone(tz: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** A zone's wall clock at an instant, as its parts (`findings.rules.ts`). */
function wallOf(at: number, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return {
    y: part("year"),
    m: part("month") - 1,
    d: part("day"),
    h: part("hour"),
    min: part("minute"),
    s: part("second"),
  }
}

/**
 * The instant a zone's day starts, as the API's `zonedMidnight` finds it: its
 * midnight, or where a change of offset skips midnight (Santiago's, Havana's
 * spring), the first instant of the day, the later of the two candidates.
 */
export function zonedMidnight(y: number, m: number, d: number, tz: string): number {
  const offset = (at: number) => {
    const w = wallOf(at, tz)
    return Date.UTC(w.y, w.m, w.d, w.h, w.min, w.s) - (at - (((at % 1000) + 1000) % 1000))
  }
  const wall = Date.UTC(y, m, d)
  const guess = wall - offset(wall)
  const at = wall - offset(guess)
  return offset(at) === offset(guess) ? at : Math.max(at, guess)
}

/** The reader's midnight `back` days before today, in their zone (`zonedStart`). */
function zonedStart(now: number, back: number, tz: string): number {
  const { y, m, d } = wallOf(now, tz)
  return zonedMidnight(y, m, d - back, tz)
}

/** The midnight `n` days after the zone's day that holds `from`. */
function zonedDay(from: number, n: number, tz: string): number {
  const { y, m, d } = wallOf(from, tz)
  return zonedMidnight(y, m, d + n, tz)
}

/** What a person sends where only the agent may write, and the API's answer to it (`agentOnly`). */
const AGENT_ONLY =
  "Findings are reported and updated by the agent's service account; a person acknowledges, marks not a threat or resolves them."

/**
 * The fleet's findings, as the API's `FindingsService` answers a person:
 * shared per realm, each caller reading the realms it may, and only a person
 * deciding. The role policy is the fixture backend's `ALLOWED`; a node is
 * silent when the rest of the fixtures say it is (`silent`).
 */
export function createFixtureFindings(
  nodes: () => ApiNode[],
  silent: (node: ApiNode) => boolean,
  /** Whether a realm is still active: an archived realm's findings are read by naming it. */
  active: (realmId: string) => boolean = () => true
) {
  const now = getNow()
  let findings: Stored[] = seeds(now).map((s) => seed(s, now))
  /**
   * The nodes the caller of the request in hand owns, for a user (the API's `nodeOwnerOf`): they read only the
   * findings about their own nodes and the records those nodes made. Null for anyone else. Set as each request starts.
   */
  let owns: ((nodeId: string) => boolean) | null = null
  /** A finding the caller reads: any, or for a user one about their own nodes alone (the API's `aboutOwnedOnly`). */
  const about = (f: Stored) => !owns || (f.nodeIds.length > 0 && f.nodeIds.every(owns))
  const ownRecord = (r: ApiFlowRecord) => !owns || owns(String(r.nodeId))
  /** A user's count of a finding's evidence is of what their own nodes recorded, as they read it (the API's `evidenceOfOwned`). */
  const counted = (f: Stored): number => (owns && f.evidence ? f.evidence.filter((e) => ownRecord(e.record)).length : f.evidenceCount)

  const one = (readable: (realmId: string) => boolean, realmId: string, id: string) => {
    if (!readable(realmId)) throw new FixtureRefusal(404, "Realm not found.")
    const f = findings.find((x) => x.id === id && x.realmId === realmId && about(x))
    if (!f) throw new FixtureRefusal(404, `No finding ${id} in this realm.`)
    return f
  }

  const summary = (readable: (realmId: string) => boolean, query: URLSearchParams): ApiFindingSummary => {
    const days = intOf(query, "days", 1, MAX_SUMMARY_DAYS, SUMMARY_DAYS)
    const t = getNow()
    const asked = query.get("from")
    if (asked !== null && (Number.isNaN(Date.parse(asked)) || !/^\d{4}-\d{2}-\d{2}/.test(asked)))
      throw new FixtureRefusal(400, "from must be a valid ISO 8601 date string")
    const tz = query.get("tz")
    if (tz !== null && !validZone(tz))
      throw new FixtureRefusal(400, "tz must be an IANA time zone name, such as Europe/London")
    const start =
      asked !== null
        ? Date.parse(asked)
        : tz
          ? zonedStart(t, days - 1, tz)
          : Math.floor(t / DAY) * DAY - (days - 1) * DAY
    // Each day midnight to midnight in the reader's zone, or 24 hours each from `from`; "this week" is the chart's last seven days.
    // A first day asked `from` starts there, not at that day's midnight: the API counts nothing made before it.
    const bounds = Array.from({ length: days + 1 }, (_, i) =>
      i === 0 && asked !== null ? start : tz ? zonedDay(start, i, tz) : start + i * DAY
    )
    const until = bounds[days]
    const weekStart = tz ? zonedDay(start, days - 7, tz) : until - 7 * DAY
    const realm = query.get("realm")
    const mine = findings.filter((f) => readable(f.realmId) && about(f) && (!realm || f.realmId === realm))
    const counts = () => Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<FindingSeverity, number>
    const out: ApiFindingSummary = {
      from: new Date(start).toISOString(),
      days,
      open: counts(),
      openByCategory: {},
      perDay: Array.from({ length: days }, counts),
      newLastWeek: 0,
      closedByAgentLastWeek: 0,
      acknowledgeMedianMinutes: null,
    }
    const waits: number[] = []
    const within = (at: string, from: number) => new Date(at).getTime() >= from && new Date(at).getTime() < until
    for (const f of mine) {
      const created = new Date(f.createdAt).getTime()
      // An archived realm's open findings count when it is named alone.
      if ((f.status === "open" || f.status === "acknowledged") && (realm || active(f.realmId))) {
        out.open[f.severity] += 1
        out.openByCategory[f.category] = (out.openByCategory[f.category] ?? 0) + 1
      }
      const day = bounds.findIndex((b, i) => i < days && created >= b && created < bounds[i + 1])
      if (day >= 0) out.perDay[day][f.severity] += 1
      if (within(f.createdAt, weekStart)) out.newLastWeek += 1
      // A close counts by its own entry on the timeline, and only while the agent's close still stands.
      if (
        f.status === "not-a-threat" &&
        f.statusBy === "agent" &&
        f.timeline.some(
          (e) =>
            e.action === "status" && e.actor === "agent" && e.details.to === "not-a-threat" && within(e.at, weekStart)
        )
      )
        out.closedByAgentLastWeek += 1
      if (f.acknowledgedAt && new Date(f.acknowledgedAt).getTime() >= t - 30 * DAY)
        waits.push((new Date(f.acknowledgedAt).getTime() - created) / MIN)
    }
    waits.sort((x, y) => x - y)
    if (waits.length) {
      const mid = waits.length / 2
      out.acknowledgeMedianMinutes = waits.length % 2 ? waits[Math.floor(mid)] : (waits[mid - 1] + waits[mid]) / 2
    }
    return out
  }

  /** When a node's newest record of a store ended, or null when it has none. */
  const newest = (rows: ApiFlowRecord[], nodeId: string) =>
    rows.filter((r) => r.nodeId === nodeId).map((r) => r.endTime).sort().at(-1) ?? null

  /** Each node's observer: off when not asked to, silent when asked and quiet, observing otherwise; by name. */
  const coverage = (realmId: string): ApiFlowCoverage => {
    const own = nodes()
      .filter((n) => n.realmId === realmId && n.status === "active" && (!owns || owns(n.id)))
      .sort((x, y) => x.name.localeCompare(y.name))
    const rows = own.map((n) => {
      // Asked to export flow records only where it exports at all.
      const on = n.flows && n.exports
      const state: ApiFlowCoverage["nodes"][number]["state"] = !on ? "off" : silent(n) ? "silent" : "observing"
      return {
        nodeId: n.id,
        name: n.name,
        role: n.role ?? "node",
        flows: on,
        state,
        lastRecordAt: state === "observing" ? new Date(getNow() - 2 * MIN).toISOString() : null,
        recordsLastHour: state === "observing" ? 600 + n.name.length * 37 : 0,
        // What its capture lost in the hour, from the metrics it exports: some on a busy gateway, none elsewhere.
        captureLostLastHour: state !== "observing" ? null : n.gateway ? 140 + n.name.length : 0,
        // An observing node's anchor says how each flow went, and so sends probe summaries and refusals; a gateway turns some away.
        outcomes: state === "observing" ? true : null,
        lastProbeAt: newest(probeSummaries(realmId), n.id),
        lastRefusalAt: newest(refusals(realmId), n.id),
      }
    })
    return {
      summary: {
        nodes: rows.length,
        observing: rows.filter((r) => r.state === "observing").length,
        silent: rows.filter((r) => r.state === "silent").length,
        off: rows.filter((r) => r.state === "off").length,
      },
      nodes: rows,
      prometheus: "ok",
    }
  }

  /** The records the realm's findings cite: the fixture store, which holds nothing else. */
  const cited = (realmId: string) =>
    findings
      .filter((f) => f.realmId === realmId)
      .flatMap((f) => (f.evidence ?? []).map((e) => e.record))
      .filter(ownRecord)

  /** A flow query's name filters, each a list as the API takes it, or its 400. */
  const matches = (q: Record<string, unknown>) => {
    for (const name of Object.keys(NAMES)) {
      const v = q[name]
      if (v !== undefined && v !== null && (!Array.isArray(v) || v.some((x) => typeof x !== "string")))
        throw new FixtureRefusal(400, `${name} must be an array`)
    }
    if (q.nodes !== undefined && q.nodes !== null && !Array.isArray(q.nodes)) throw new FixtureRefusal(400, "nodes must be an array")
    const nodeIds = (q.nodes as string[] | null | undefined) ?? []
    const outcomes = (q.outcome as string[] | null | undefined) ?? []
    const ports = (q.ports as number[] | null | undefined) ?? []
    const serverName = typeof q.serverName === "string" ? q.serverName.toLowerCase() : null
    const matchesServerName = (r: ApiFlowRecord) => {
      if (!serverName) return true
      const candidates = [r.server, r.serverName].filter((s): s is string => typeof s === "string").map((s) => s.toLowerCase())
      if (serverName.startsWith("*.")) {
        const suffix = serverName.slice(1)
        return candidates.some((c) => c.endsWith(suffix))
      }
      return candidates.some((c) => c === serverName)
    }
    return (r: ApiFlowRecord) =>
      (!nodeIds.length || nodeIds.includes(String(r.nodeId))) &&
      (!outcomes.length || outcomes.includes(String(r.outcome))) &&
      (q.source === undefined || q.source === null || r.source === q.source) &&
      (q.role === undefined || q.role === null || r.role === q.role) &&
      (q.joined === undefined || Boolean(r.joined) === q.joined) &&
      (q.jitElevated === undefined || Boolean(r.jitElevated) === q.jitElevated) &&
      (!ports.length || ports.includes(Number(r.serverPort))) &&
      (q.clientAddress === undefined || q.clientAddress === null || within(r.clientAddress, q.clientAddress as string)) &&
      (q.serverAddress === undefined || q.serverAddress === null || within(r.serverIp, q.serverAddress as string)) &&
      matchesServerName(r) &&
      (q.minBytes === undefined || Number(r.bytesToServer ?? 0) + Number(r.bytesToClient ?? 0) >= (q.minBytes as number)) &&
      Object.entries(NAMES).every(([name, field]) => {
        const want = q[name] as string[] | null | undefined
        return !want?.length || (r[field] !== null && r[field] !== undefined && want.includes(String(r[field])))
      })
  }

  /**
   * What the API's DTO refuses in any kind's filters and fields, before the
   * kind is held to its own (`ofKind`): a list that is not one, a value no
   * record has, an address that is none, a null where a value is compared.
   */
  const filtersOf = (q: Record<string, unknown>) => {
    matches(q)
    for (const name of ["stage", "reason", "destination"]) {
      const v = q[name]
      if (v !== undefined && v !== null && (!Array.isArray(v) || v.some((x) => typeof x !== "string")))
        throw new FixtureRefusal(400, `${name} must be an array`)
    }
    if (q.outcome !== undefined && q.outcome !== null) {
      if (!Array.isArray(q.outcome)) throw new FixtureRefusal(400, "outcome must be an array")
      if (q.outcome.length < 1) throw new FixtureRefusal(400, "outcome must contain at least 1 elements")
      if (q.outcome.length > OUTCOMES.length)
        throw new FixtureRefusal(400, `outcome must contain no more than ${OUTCOMES.length} elements`)
      if (new Set(q.outcome).size !== q.outcome.length) throw new FixtureRefusal(400, "All outcome's elements must be unique")
      if (q.outcome.some((o) => !OUTCOMES.includes(o)))
        throw new FixtureRefusal(400, `each value in outcome must be one of the following values: ${OUTCOMES.join(", ")}`)
    }
    if (q.fields !== undefined && q.fields !== null) {
      if (!Array.isArray(q.fields)) throw new FixtureRefusal(400, "fields must be an array")
      if (q.fields.length < 1) throw new FixtureRefusal(400, "fields must contain at least 1 elements")
      if (q.fields.length > ALL_FIELDS.length)
        throw new FixtureRefusal(400, `fields must contain no more than ${ALL_FIELDS.length} elements`)
      if (new Set(q.fields).size !== q.fields.length) throw new FixtureRefusal(400, "All fields's elements must be unique")
      if (q.fields.some((f) => !ALL_FIELDS.includes(f)))
        throw new FixtureRefusal(400, `each value in fields must be one of the following values: ${ALL_FIELDS.join(", ")}`)
    }
    oneOf(q, "direction", ["inbound", "outbound"], true)
    oneOf(q, "source", ["interfaces", "overlay"], true)
    oneOf(q, "role", ["client", "server", "forwarded", "unknown"], true)
    if (q.minBytes !== undefined) intBounds(q.minBytes, "minBytes", 0, Number.MAX_SAFE_INTEGER)
    if (q.serverName !== undefined && q.serverName !== null) {
      if (typeof q.serverName !== "string") throw new FixtureRefusal(400, "serverName must be a string")
      if (q.serverName.length > 255) throw new FixtureRefusal(400, "serverName must be shorter than or equal to 255 characters")
    }
    if (q.ports !== undefined && q.ports !== null) {
      if (!Array.isArray(q.ports)) throw new FixtureRefusal(400, "ports must be an array")
      if (q.ports.length > 50) throw new FixtureRefusal(400, "ports must contain no more than 50 elements")
      if (q.ports.some((p) => typeof p !== "number" || !Number.isInteger(p)))
        throw new FixtureRefusal(400, "each value in ports must be an integer number")
      if (q.ports.some((p) => (p as number) < 0)) throw new FixtureRefusal(400, "each value in ports must not be less than 0")
      if (q.ports.some((p) => (p as number) > 65_535)) throw new FixtureRefusal(400, "each value in ports must not be greater than 65535")
    }
    for (const name of ["overflow", "joined", "jitElevated"])
      if (q[name] !== undefined && typeof q[name] !== "boolean") throw new FixtureRefusal(400, `${name} must be a boolean value`)
    for (const name of ["prober", "sourceAddress", "clientAddress", "serverAddress"])
      if (q[name] !== undefined && q[name] !== null && !addressOrNetwork(q[name]))
        throw new FixtureRefusal(400, `${name} must be an IP address or a network in CIDR notation, such as 10.0.0.0/8`)
  }

  const limitOf = (q: Record<string, unknown>) => {
    if (q.limit !== undefined) intBounds(q.limit, "limit", 1, 500)
  }

  /** What a summary or a comparison groups by, or the API's 400 for its body. */
  const groupsOf = (q: Record<string, unknown>, compare: boolean): string[] => {
    const groupBy = q.groupBy
    if (!Array.isArray(groupBy) || groupBy.length === 0) throw new FixtureRefusal(400, "groupBy must be an array")
    // A summary takes any kind's grouping here, and its kind's alone in `ofKind`; a comparison, flows' but time and outcome.
    const allowed = compare ? COMPARE_GROUPS : ALL_GROUPS
    if (groupBy.some((g) => !allowed.includes(g)))
      throw new FixtureRefusal(400, `each value in groupBy must be one of the following values: ${allowed.join(", ")}`)
    if (compare)
      for (const name of ["baselineFrom", "baselineTo"])
        if (typeof q[name] !== "string" || Number.isNaN(Date.parse(q[name] as string)))
          throw new FixtureRefusal(400, `${name} must be a date and time, such as 2026-12-13T10:00:00Z`)
    return groupBy as string[]
  }

  /** A search's or a summary's kind (`KINDS`), flows when it names none, or the API's 400. */
  const kindOf = (q: Record<string, unknown>): ApiRecordKind => {
    oneOf(q, "kind", KINDS, true)
    return (q.kind as ApiRecordKind | undefined) ?? "flows"
  }

  /**
   * What a query names that its kind does not take, as the API refuses it
   * (`kindProblems`): another kind's filter, grouping or sort.
   */
  const ofKind = (kind: ApiRecordKind, q: Record<string, unknown>, as: "search" | "summary") => {
    const own = KIND_SPECS[kind]
    const problems: string[] = []
    const filters = ALL_FILTERS.filter((f) => q[f] !== undefined && q[f] !== null && !own.filters.includes(f))
    if (filters.length)
      problems.push(`takes no ${filters.map((f) => `\`${f}\``).join(", ")} filter (its filters: from, to, nodes, ${own.filters.join(", ")})`)
    const fields = ((q.fields as string[] | undefined) ?? []).filter((f) => !own.fields.includes(f))
    if (fields.length)
      problems.push(`has no ${fields.map((f) => `\`${f}\``).join(", ")} field (its fields: ${own.fields.join(", ")})`)
    const groups = ((q.groupBy as string[] | undefined) ?? []).filter((g) => !Object.keys(own.groups).includes(g))
    if (groups.length)
      problems.push(`groups by no ${groups.map((g) => `\`${g}\``).join(", ")} (its groupings: ${Object.keys(own.groups).join(", ")})`)
    const sorts = own.sorts[as]
    if (q.sort !== undefined && q.sort !== null && !sorts.includes(q.sort as string))
      problems.push(`sorts by no ${String(q.sort)} (its sorts: ${sorts.join(", ")})`)
    if (problems.length) throw new FixtureRefusal(400, `A ${as} of ${kind} ${problems.join("; ")}.`)
  }

  /** The realm's probe summaries or refusals its kind's filters match, newest first. */
  const kindRows = (realmId: string, kind: "probes" | "refusals", q: Record<string, unknown>) => {
    const own = KIND_SPECS[kind]
    const nodeIds = (q.nodes as string[] | undefined) ?? []
    // The hour to `to`, or to now (`span`).
    const to = typeof q.to === "string" ? Date.parse(q.to) : getNow()
    const from = typeof q.from === "string" ? Date.parse(q.from) : to - HOUR
    return (kind === "probes" ? probeSummaries(realmId) : refusals(realmId))
      .filter(ownRecord)
      .filter((r) => Date.parse(r.endTime) >= from && Date.parse(r.endTime) < to)
      .filter((r) => !nodeIds.length || nodeIds.includes(String(r.nodeId)))
      .filter((r) =>
        Object.entries(own.names).every(([name, field]) => {
          const want = q[name] as string[] | undefined
          return !want?.length || (r[field] !== null && r[field] !== undefined && want.includes(String(r[field])))
        })
      )
      .filter((r) =>
        // An address names itself; a network, every address in it (as `<<=` does).
        (["source", "direction", "overflow", "prober", "sourceAddress"] as const).every((f) => {
          const want = q[f]
          // A null is no filter, as the API reads one (`@IsOptional`, then a test that it is set).
          if (want === undefined || want === null || !own.filters.includes(f)) return true
          if (f === "prober" || f === "sourceAddress") return within(r[f], String(want))
          return r[f] === want
        })
      )
      .sort((a, b) => Date.parse(b.endTime) - Date.parse(a.endTime) || seq(b.id) - seq(a.id))
  }

  /** A summary of probe summaries or refusals, each group's totals as the API adds them up. */
  const summarizeKind = (realmId: string, kind: "probes" | "refusals", q: Record<string, unknown>): ApiFlowSummary => {
    const own = KIND_SPECS[kind]
    const groupBy = q.groupBy as string[]
    const keyOf = (r: ApiFlowRecord) =>
      Object.fromEntries(
        groupBy.map((g) => [g, g === "time" ? binned(r.endTime, q.bucket) : ((r[own.groups[g]] as string | number) ?? null)])
      )
    const byKey = new Map<string, ApiFlowRecord[]>()
    for (const r of kindRows(realmId, kind, q)) {
      const k = JSON.stringify(keyOf(r))
      byKey.set(k, [...(byKey.get(k) ?? []), r])
    }
    const sum = (rows: ApiFlowRecord[], f: string) => rows.reduce((n, r) => n + (Number(r[f]) || 0), 0)
    // `max` skips nulls, and is null when every one is (an overflow summary's ports).
    const most = (rows: ApiFlowRecord[], f: string) => {
      const values = rows.map((r) => r[f]).filter((v): v is number => typeof v === "number")
      return values.length ? Math.max(...values) : null
    }
    const seen = (rows: ApiFlowRecord[]) => ({
      firstSeen: rows.map((r) => String(r.startTime)).sort()[0],
      lastSeen: rows.map((r) => r.endTime).sort().at(-1) ?? "",
    })
    const sort = (q.sort as string | undefined) ?? own.size
    const by = (g: { records: number; firstSeen: string; lastSeen: string } & Record<string, unknown>) =>
      sort === "first" ? -Date.parse(g.firstSeen) : sort === "last" ? Date.parse(g.lastSeen) : Number(g[sort])
    // Ties go by the group's key, each part ascending and null last, as the API's ORDER BY does
    // (here by code unit; there by each column's own order, an address's by its bits, text's by the collation).
    const keyOrder = (a: { key: Record<string, unknown> }, b: { key: Record<string, unknown> }) => {
      for (const g of groupBy) {
        const x = a.key[g]
        const y = b.key[g]
        if (x === y) continue
        if (x === null) return 1
        if (y === null) return -1
        return (x as string | number) < (y as string | number) ? -1 : 1
      }
      return 0
    }
    const limit = typeof q.limit === "number" ? q.limit : 100
    const rows = [...byKey.values()]
    if (kind === "probes") {
      const groups = rows
        .map((g) => ({
          key: keyOf(g[0]),
          records: g.length,
          probes: sum(g, "probes"),
          refused: sum(g, "refused"),
          unanswered: sum(g, "unanswered"),
          targetAddresses: most(g, "targetAddresses") ?? 0,
          targetPorts: most(g, "targetPorts"),
          ...seen(g),
        }))
        .sort((a, b) => by(b) - by(a) || keyOrder(a, b))
      return { kind, groups: groups.slice(0, limit), truncated: groups.length > limit, untrusted: own.untrustedGroups }
    }
    const groups = rows
      .map((g) => ({ key: keyOf(g[0]), records: g.length, refusals: sum(g, "count"), ...seen(g) }))
      .sort((a, b) => by(b) - by(a) || keyOrder(a, b))
    return { kind, groups: groups.slice(0, limit), truncated: groups.length > limit, untrusted: own.untrustedGroups }
  }

  /** A summary or a comparison, grouped by what it was asked to group by, from the cited records. */
  const summarize = (realmId: string, q: Record<string, unknown>, compare: boolean): ApiFlowSummary => {
    const kind = compare ? "flows" : kindOf(q)
    if (kind !== "flows") return summarizeKind(realmId, kind, q)
    const groupBy = groupsOf(q, compare)
    const keyOf = (r: ApiFlowRecord) =>
      Object.fromEntries(
        groupBy.map((g) => [g, g === "time" ? binned(r.endTime, q.bucket) : ((r[GROUPS[g]] as string | number) ?? null)])
      )
    const byKey = new Map<string, ApiFlowRecord[]>()
    for (const r of cited(realmId).filter(matches(q))) {
      const k = JSON.stringify(keyOf(r))
      byKey.set(k, [...(byKey.get(k) ?? []), r])
    }
    const bytes = (rows: ApiFlowRecord[], field: string) => rows.reduce((n, r) => n + (Number(r[field]) || 0), 0)
    return {
      kind: "flows",
      groups: [...byKey.values()]
        .map((rows) => {
          const ends = rows.map((r) => r.endTime).sort()
          return {
            key: keyOf(rows[0]),
            flows: rows.length,
            records: rows.length,
            bytesToServer: bytes(rows, "bytesToServer"),
            bytesToClient: bytes(rows, "bytesToClient"),
            servers: new Set(rows.map((r) => r.server ?? r.serverIp)).size,
            firstSeen: ends[0],
            lastSeen: ends[ends.length - 1],
          }
        })
        .sort((a, b) => b.bytesToServer + b.bytesToClient - (a.bytesToServer + a.bytesToClient)),
      truncated: false,
      untrusted: UNTRUSTED_GROUPS,
    }
  }

  /**
   * What the API's pipes refuse on a realm's findings or flow records, before
   * its controller checks the caller's access or looks anything up: a path's
   * ids, then the body. The fixture backend calls it before its own access
   * gate, and the routes below again, so each answers in the API's order.
   */
  const check = (method: string, parts: string[], body: unknown) => {
    const [realms, , what, id, sub, index, done] = parts
    if (realms !== "realms") return
    if (what === "flow-records") {
      if (method === "GET" && id && id !== "coverage" && !sub) recordIdOf(id)
      if (method === "POST" && id === "search" && !sub) {
        const q = onlyKnown(body, SEARCH_FIELDS)
        const kind = kindOf(q)
        filtersOf(q)
        oneOf(q, "sort", ["end", "bytes"], true)
        oneOf(q, "order", ["asc", "desc"], true)
        limitOf(q)
        if (q.cursor !== undefined && q.cursor !== null) {
          if (typeof q.cursor !== "string") throw new FixtureRefusal(400, "cursor must be a string")
          if (q.cursor.length > 512) throw new FixtureRefusal(400, "cursor must be shorter than or equal to 512 characters")
        }
        ofKind(kind, q, "search")
        expectObject(body)
      }
      if (method === "POST" && id === "summarize" && !sub) {
        const q = onlyKnown(body, SUMMARY_FIELDS)
        const kind = kindOf(q)
        filtersOf(q)
        groupsOf(q, false)
        oneOf(q, "sort", ["bytes", "flows", "records", "first", "last", "probes", "refusals"], true)
        // `@AbsentOrSet() @IsIn(BUCKETS)`: absent is an hour, and null is refused.
        if (q.bucket !== undefined && !Object.keys(BUCKETS).includes(q.bucket as string))
          throw new FixtureRefusal(400, `bucket must be one of the following values: ${Object.keys(BUCKETS).join(", ")}`)
        limitOf(q)
        ofKind(kind, q, "summary")
      }
      if (method === "POST" && id === "compare" && !sub) {
        const q = onlyKnown(body, COMPARE_FIELDS)
        filtersOf(q)
        groupsOf(q, true)
        oneOf(q, "sort", ["bytes", "flows", "records", "first", "last"], true)
        limitOf(q)
      }
      return
    }
    if (what !== "findings") return
    if (method === "POST" && !id) {
      const q = onlyKnown(body, REPORT_FIELDS)
      if (q.key !== undefined && q.key !== null && (typeof q.key !== "string" || !/^[\x21-\x7e]{1,200}$/.test(q.key)))
        throw new FixtureRefusal(400, "key must be 1 to 200 printable ASCII characters, no spaces")
      textOf(q, "title", 200)
      textOf(q, "summary", 4000)
      oneOf(q, "severity", SEVERITIES)
      oneOf(q, "category", CATEGORIES)
      oneOf(q, "confidence", CONFIDENCES)
      listIn(q, "nodes", MAX_NODES, {
        ok: (v) => typeof v === "string" && UUID_V4.test(v),
        message: "each value in nodes must be a UUID",
      })
      listIn(q, "actions", MAX_ACTIONS, {
        ok: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
        message: "each value in nested property actions must be either object or array",
      })
      timeOf(q, "firstSeen")
      timeOf(q, "lastSeen")
      evidenceOf(q)
      return
    }
    if (!id) return
    findingIdOf(id)
    if (method === "POST" && sub === "status" && !index) {
      const q = onlyKnown(body, ["status", "note"])
      oneOf(q, "status", STATUSES)
      textOf(q, "note", MAX_NOTE, true)
    }
    if (method === "POST" && sub === "updates" && !index) {
      const q = onlyKnown(body, ["records", "queries", "note", "severity", "close"])
      evidenceOf(q)
      textOf(q, "note", MAX_NOTE, true)
      oneOf(q, "severity", SEVERITIES, true)
      if (q.close !== undefined && q.close !== null && typeof q.close !== "boolean")
        throw new FixtureRefusal(400, "close must be a boolean value")
      expectObject(body)
    }
    if (method === "POST" && sub === "actions" && done === "done" && parts.length === 7) indexOf(index)
  }

  const route = (
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    caller: { readable: (realmId: string) => boolean; person: string; owns?: (nodeId: string) => boolean }
  ): unknown => {
    check(method, parts, body)
    const { readable } = caller
    owns = caller.owns ?? null
    // GET /findings, /findings/summary
    if (parts[0] === "findings" && method === "GET") {
      if (parts[1] === "summary" && parts.length === 2) return summary(readable, query)
      if (parts.length > 1) return undefined
      const realm = query.get("realm")
      const node = query.get("node")
      const status = listOf(query, "status", STATUSES)
      const severity = listOf(query, "severity", SEVERITIES)
      const category = listOf(query, "category", CATEGORIES)
      const limit = intOf(query, "limit", 1, MAX_LIST, DEFAULT_LIST)
      const cursor = query.get("cursor")
      // One the API made: its form (`FindingListQueryDto`), a row's id and the time it was changed, as `decodeCursor`.
      if (cursor !== null) {
        const [at, id, extra] = Buffer.from(cursor, "base64url").toString("utf8").split("|")
        const time = Date.parse(at ?? "")
        if (
          !/^[A-Za-z0-9_-]{1,200}$/.test(cursor) ||
          extra !== undefined ||
          !UUID_V4.test(id ?? "") ||
          Number.isNaN(time) ||
          new Date(time).toISOString() !== at
        )
          throw new FixtureRefusal(400, "The cursor is invalid.")
      }
      const rows = findings
        .filter((f) => readable(f.realmId) && about(f))
        // An archived realm's findings are read by naming it, not among the rest.
        .filter((f) => (realm ? f.realmId === realm : active(f.realmId)))
        .filter((f) => !node || f.nodeIds.includes(node))
        .filter((f) => !status.length || status.includes(f.status))
        .filter((f) => !severity.length || severity.includes(f.severity))
        .filter((f) => !category.length || category.includes(f.category))
      // Most recently changed first, a page like every log's (`common/paging.ts`).
      const page = fixturePage(
        rows.map((f) => ({ at: f.updatedAt, id: f.id, f })),
        new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })
      )
      return { items: page.items.map((r) => ({ ...view(r.f), evidenceCount: counted(r.f) })), next: page.next }
    }

    // /realms/:realmId/(findings|flow-records)/…
    const [, realmId, what, id, sub, index, done] = parts
    if (what === "flow-records") {
      if (!readable(realmId)) throw new FixtureRefusal(404, "Realm not found.")
      if (method === "GET" && id === "coverage" && !sub) return coverage(realmId)
      if (method === "GET" && id && !sub) {
        const record = cited(realmId).find((r) => r.id === recordIdOf(id))
        if (!record)
          throw new FixtureRefusal(404, `No flow record ${id} in this realm: it may have passed the store's retention.`)
        const owner = nodes().find((n) => n.id === record.nodeId)
        return { ...record, nodeName: owner?.name ?? null }
      }
      if (method === "POST" && id === "search" && !sub) {
        const q = (body ?? {}) as Record<string, unknown>
        const kind = kindOf(q)
        if (kind !== "flows") {
          const own = KIND_SPECS[kind]
          const way = q.order === "asc" ? -1 : 1
          const rows = kindRows(realmId, kind, q)
          // The fields asked for alone, beside the id and end every record answers.
          const asked = q.fields as string[] | undefined
          const shown = (r: ApiFlowRecord): ApiFlowRecord =>
            asked
              ? (Object.fromEntries(
                  Object.entries(r).filter(([f]) => f === "id" || f === "endTime" || asked.includes(f))
                ) as ApiFlowRecord)
              : r
          const page: ApiFlowPage = {
            kind,
            records: (way === 1 ? rows : rows.reverse()).slice(0, typeof q.limit === "number" ? q.limit : 100).map(shown),
            next: null,
            untrusted: own.untrustedFields,
          }
          return page
        }
        // Sorted as the API sorts a search, by the interval's end unless asked by bytes, newest or most first unless
        // asked otherwise, ties by id: never in the order the findings cited them.
        const key = (r: ApiFlowRecord) =>
          q.sort === "bytes" ? Number(r.bytesToServer ?? 0) + Number(r.bytesToClient ?? 0) : Date.parse(r.endTime)
        const way = q.order === "asc" ? 1 : -1
        const page: ApiFlowPage = {
          kind: "flows",
          records: cited(realmId)
            .filter(matches(q))
            .sort((a, b) => way * (key(a) - key(b) || Number(a.id) - Number(b.id)))
            .slice(0, typeof q.limit === "number" ? q.limit : 50),
          next: null,
          untrusted: UNTRUSTED,
        }
        return page
      }
      if (method === "POST" && (id === "summarize" || id === "compare") && !sub)
        return summarize(realmId, (body ?? {}) as Record<string, unknown>, id === "compare")
      return undefined
    }
    if (what !== "findings") return undefined
    // Reporting and updating are the agent's account's, never a person's.
    if (method === "POST" && (!id || (sub === "updates" && !index))) {
      if (!readable(realmId)) throw new FixtureRefusal(404, "Realm not found.")
      throw new FixtureRefusal(403, AGENT_ONLY)
    }
    if (!id) return undefined
    const f = one(readable, realmId, id)
    if (method === "GET" && !sub) {
      const detail: ApiFindingDetail = {
        ...f,
        // A user's: the evidence their own nodes recorded, as the API's `get` filters it.
        ...(f.evidence ? { evidence: f.evidence.filter((e) => ownRecord(e.record)) } : {}),
        evidenceCount: counted(f),
        timeline: f.timeline.slice(-MAX_TIMELINE),
        timelineTotal: f.timeline.length,
      }
      return detail
    }
    if (method === "POST" && sub === "status" && !index) {
      const { status, note } = (body ?? {}) as { status: FindingStatus; note?: string }
      if (!(f.status === status && f.statusBy === "person")) {
        const at = new Date(getNow()).toISOString()
        const event: ApiFindingEvent = {
          at,
          actor: "person",
          actorName: caller.person,
          action: "status",
          details: { from: f.status, to: status, ...(note ? { note } : {}) },
        }
        const next: Stored = {
          ...f,
          status,
          statusBy: "person",
          acknowledgedAt: status === "acknowledged" ? (f.acknowledgedAt ?? at) : f.acknowledgedAt,
          updatedAt: at,
          timeline: [...f.timeline, event],
        }
        findings = findings.map((x) => (x.id === f.id ? next : x))
      }
      return { id: f.id, status }
    }
    if (method === "POST" && sub === "actions" && done === "done" && parts.length === 7) {
      const i = indexOf(index)
      const step = f.actions[i]
      if (!step)
        throw new FixtureRefusal(400, `This finding suggests ${f.actions.length} step(s); there is no step ${i}.`)
      if (step.done) return { id: f.id, actions: f.actions }
      const at = new Date(getNow()).toISOString()
      const actions = f.actions.map((a, n) => (n === i ? { ...a, done: { by: caller.person, at } } : a))
      const event: ApiFindingEvent = {
        at,
        actor: "person",
        actorName: caller.person,
        action: "action-done",
        details: { index: i, kind: step.kind, nodeId: step.nodeId },
      }
      findings = findings.map((x) =>
        x.id === f.id ? { ...x, actions, updatedAt: at, timeline: [...x.timeline, event] } : x
      )
      return { id: f.id, actions }
    }
    return undefined
  }
  return Object.assign(route, { check })
}
