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
  ApiSavedQuery,
  ApiSuggestedAction,
  FindingCategory,
  FindingSeverity,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { DAY, getNow } from "@/lib/guardian/format"

export class FindingRefusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const MIN = 60_000
const HOUR = 60 * MIN
const SEVERITIES: FindingSeverity[] = ["critical", "high", "medium", "low", "info"]
const STATUSES: FindingStatus[] = ["open", "acknowledged", "not-a-threat", "resolved"]
const AGENT = "agent-r.okafor"

type Stored = ApiFindingDetail

/** A fixed id per seed, so links into the fixtures keep working. */
const findingId = (n: number) => `7a1c2a5e-0000-4000-8000-${String(n).padStart(12, "0")}`

/** Records as the store would have copied them when the agent cited them. */
function records(
  seed: number,
  count: number,
  at: number,
  node: string,
  make: (i: number) => Partial<ApiFlowRecord>
): ApiFindingDetail["evidence"] & object {
  return Array.from({ length: count }, (_, i) => {
    const end = at - i * 7_000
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
        {
          tool: "search_flow_records",
          arguments: { from: iso(4), to: iso(0), nodes: ["n-ws-ops-02"], process: "python3", limit: 50 },
          label: "python3 on ws-ops-02, the last 4 hours",
        },
      ],
      evidence: (at) =>
        records(1, 36, at, "n-ws-ops-02", (i) => ({
          process: "python3",
          pid: 48211,
          userName: "svc-backup",
          clientAddress: "10.20.0.6",
          serverIp: `10.20.0.${((i * 7) % 60) + 2}`,
          server: `10.20.0.${((i * 7) % 60) + 2}`,
          serverPort: PORTS[i % PORTS.length],
          endReason: i % 3 === 2 ? "answered" : i % 3 === 1 ? "unanswered" : "refused",
          bytesToServer: i % 3 === 2 ? 74 : 0,
          bytesToClient: i % 3 === 2 ? 312 : 0,
        })),
      timeline: (at) => [
        {
          at: at(0.1),
          actor: "agent",
          actorName: AGENT,
          action: "added",
          details: { records: 12, note: "Scan now covers 31 hosts." },
        },
        {
          at: at(2.5),
          actor: "agent",
          actorName: AGENT,
          action: "updated",
          details: { severity: { from: "high", to: "critical" }, note: "svc-backup has never scanned before." },
        },
        {
          at: at(3.5),
          actor: "agent",
          actorName: AGENT,
          action: "reported",
          details: { severity: "high", records: 24 },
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
          at: at(6.4),
          actor: "person",
          actorName: "r.okafor",
          action: "status",
          details: { from: "open", to: "acknowledged" },
        },
        { at: at(7), actor: "agent", actorName: AGENT, action: "reported", details: { severity: "high", records: 6 } },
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
    key: `seed-${s.n}`,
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
    previousId: null,
    firstSeen: at(s.opened),
    lastSeen: at(s.last),
    createdAt: at(s.opened),
    updatedAt: at(s.last),
    acknowledgedAt: s.acknowledgedAfter !== undefined ? at(s.opened - s.acknowledgedAfter) : null,
    evidenceCount: evidence.length,
    evidence,
    timeline: s.timeline?.(at) ?? [
      { at: at(s.opened), actor: "agent", actorName: AGENT, action: "reported", details: { severity: s.severity } },
    ],
  }
}

const listOf = (v: string | null) => (v ? v.split(",").filter(Boolean) : [])
/** A finding as the list answers it: without its evidence and timeline. */
const view = (s: Stored): ApiFinding => {
  const f: Partial<Stored> = { ...s }
  delete f.evidence
  delete f.timeline
  return f as ApiFinding
}

/**
 * The fleet's findings, as the API's `FindingsService` answers a person:
 * shared per realm, each caller reading the realms it may, and only a person
 * deciding. The role policy is the fixture backend's `ALLOWED`.
 */
export function createFixtureFindings(nodes: () => ApiNode[]) {
  const now = getNow()
  let findings: Stored[] = seeds(now).map((s) => seed(s, now))

  const one = (readable: (realmId: string) => boolean, realmId: string, id: string) => {
    const f = findings.find((x) => x.id === id && x.realmId === realmId)
    if (!f || !readable(realmId)) throw new FindingRefusal(404, "Finding not found")
    return f
  }

  const summary = (readable: (realmId: string) => boolean, query: URLSearchParams): ApiFindingSummary => {
    const days = Math.min(90, Math.max(1, Number(query.get("days") ?? 30) || 30))
    const t = getNow()
    const from = query.get("from") ?? new Date(Math.floor(t / DAY) * DAY - (days - 1) * DAY).toISOString()
    const start = new Date(from).getTime()
    const realm = query.get("realm")
    const mine = findings.filter((f) => readable(f.realmId) && (!realm || f.realmId === realm))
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
    for (const f of mine) {
      const created = new Date(f.createdAt).getTime()
      if (f.status === "open" || f.status === "acknowledged") {
        out.open[f.severity] += 1
        out.openByCategory[f.category] = (out.openByCategory[f.category] ?? 0) + 1
      }
      const day = Math.floor((created - start) / DAY)
      if (day >= 0 && day < days) out.perDay[day][f.severity] += 1
      if (created >= t - 7 * DAY) out.newLastWeek += 1
      if (f.status === "not-a-threat" && f.statusBy === "agent" && new Date(f.updatedAt).getTime() >= t - 7 * DAY)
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

  const coverage = (realmId: string): ApiFlowCoverage => {
    const own = nodes().filter((n) => n.realmId === realmId && !n.revokedAt)
    const rows = own.map((n) => ({
      nodeId: n.id,
      name: n.name,
      role: n.role ?? "node",
      flows: n.flows,
      state: (n.flows ? "observing" : "off") as "observing" | "off",
      lastRecordAt: n.flows ? new Date(getNow() - 2 * MIN).toISOString() : null,
      recordsLastHour: n.flows ? 600 + n.name.length * 37 : 0,
    }))
    return {
      summary: {
        nodes: rows.length,
        observing: rows.filter((r) => r.state === "observing").length,
        silent: 0,
        off: rows.filter((r) => r.state === "off").length,
      },
      nodes: rows,
    }
  }

  return (
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    caller: { readable: (realmId: string) => boolean; person: string }
  ): unknown => {
    const { readable } = caller
    // GET /findings, /findings/summary
    if (parts[0] === "findings" && method === "GET") {
      if (parts[1] === "summary") return summary(readable, query)
      if (parts.length > 1) return undefined
      const realm = query.get("realm")
      const status = listOf(query.get("status"))
      const severity = listOf(query.get("severity"))
      const category = listOf(query.get("category"))
      if ([...status].some((s) => !STATUSES.includes(s as FindingStatus)))
        throw new FindingRefusal(400, "each value in status must be one of the following values")
      const rows = findings
        .filter((f) => readable(f.realmId))
        .filter((f) => !realm || f.realmId === realm)
        .filter((f) => !status.length || status.includes(f.status))
        .filter((f) => !severity.length || severity.includes(f.severity))
        .filter((f) => !category.length || category.includes(f.category))
        .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt) || y.id.localeCompare(x.id))
      const limit = Math.min(200, Number(query.get("limit") ?? 50) || 50)
      const cursor = query.get("cursor")
      const start = cursor ? rows.findIndex((f) => f.id === Buffer.from(cursor, "base64url").toString("utf8")) + 1 : 0
      const page = rows.slice(start, start + limit)
      const more = start + limit < rows.length
      return {
        findings: page.map(view),
        next: more ? Buffer.from(page[page.length - 1].id, "utf8").toString("base64url") : null,
      }
    }

    // /realms/:realmId/(findings|flow-records)/…
    const [, realmId, what, id, sub, index, done] = parts
    if (what === "flow-records") {
      if (!readable(realmId)) throw new FindingRefusal(404, "Realm not found")
      if (method === "GET" && id === "coverage") return coverage(realmId)
      if (method === "POST" && id === "search") {
        const q = (body ?? {}) as { nodes?: string[]; process?: string; limit?: number }
        const cited = findings
          .filter((f) => f.realmId === realmId)
          .flatMap((f) => f.evidence ?? [])
          .map((e) => e.record)
          .filter(
            (r) => (!q.nodes?.length || q.nodes.includes(String(r.nodeId))) && (!q.process || r.process === q.process)
          )
        const page: ApiFlowPage = {
          records: cited.slice(0, q.limit ?? 50),
          next: null,
          untrusted: ["process", "userName", "server"],
        }
        return page
      }
      if (method === "POST" && (id === "summarize" || id === "compare")) {
        const groups: ApiFlowSummary["groups"] = [
          {
            key: { process: "python3", user: "svc-backup" },
            flows: 1912,
            records: 1912,
            bytesToServer: 48_000,
            bytesToClient: 212_000,
            servers: 31,
            firstSeen: new Date(getNow() - 4 * HOUR).toISOString(),
            lastSeen: new Date(getNow() - 6 * MIN).toISOString(),
          },
        ]
        return { groups, truncated: false, untrusted: ["process", "user"] } satisfies ApiFlowSummary
      }
      return undefined
    }
    if (what !== "findings" || !id) return undefined
    const f = one(readable, realmId, id)
    if (method === "GET" && !sub) return f
    if (method === "POST" && sub === "status") {
      const { status, note } = (body ?? {}) as { status?: FindingStatus; note?: string }
      if (!status || !STATUSES.includes(status))
        throw new FindingRefusal(
          400,
          "status must be one of the following values: open, acknowledged, not-a-threat, resolved"
        )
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
          timeline: [event, ...f.timeline],
        }
        findings = findings.map((x) => (x.id === f.id ? next : x))
      }
      return { id: f.id, status }
    }
    if (method === "POST" && sub === "actions" && done === "done") {
      const i = Number(index)
      const step = f.actions[i]
      if (!step) throw new FindingRefusal(400, `This finding suggests no step ${i}.`)
      if (step.done) return { id: f.id, actions: f.actions }
      const at = new Date(getNow()).toISOString()
      const actions = f.actions.map((a, n) => (n === i ? { ...a, done: { by: caller.person, at } } : a))
      const event: ApiFindingEvent = {
        at,
        actor: "person",
        actorName: caller.person,
        action: "action-done",
        details: { index: i, kind: step.kind },
      }
      findings = findings.map((x) =>
        x.id === f.id ? { ...x, actions, updatedAt: at, timeline: [event, ...x.timeline] } : x
      )
      return { id: f.id, actions }
    }
    return undefined
  }
}
