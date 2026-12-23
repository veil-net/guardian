/**
 * In-memory PR 3 backend for replicated policies, active defense, rule
 * simulation, and offline JIT grants in the fixture console.
 */
import type {
  ApiControlAction,
  ApiJitGrant,
  ApiJitGrantStatus,
  ApiNode,
  ApiPolicy,
  ApiPolicyKind,
  ApiPolicyStatus,
  ApiShadowedRule,
  ApiSimulationResult,
} from "@/lib/guardian/api-types"
import { isValidCidr } from "@/lib/guardian/control"
import { FIXTURE_NOW } from "@/lib/guardian/format"

const baseNow = (notAfter: string) =>
  Date.parse(notAfter) < Date.now() - 86_400_000 ? FIXTURE_NOW : Date.now()

const ACTIVE_DEFENSE_KINDS = new Set<ApiPolicyKind>([
  "tarpit",
  "mirage",
  "freeze-egress",
  "redirect",
])

const MAX_ACTIVE_DEFENSE_TTL_MS = 7 * 86_400_000

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

function ipToIpv4Int(ip: string): number | null {
  const parts = ip.split(".")
  if (parts.length !== 4) return null
  const nums = parts.map(Number)
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return (((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0)
}

function ipInCidr(ip: string, cidr: string): boolean {
  const [net, bitsStr] = cidr.split("/")
  const bits = Number(bitsStr)
  const ipInt = ipToIpv4Int(ip)
  const netInt = ipToIpv4Int(net ?? "")
  if (ipInt === null || netInt === null || !Number.isInteger(bits)) return false
  if (bits <= 0) return true
  if (bits >= 32) return ipInt === netInt
  const mask = (0xffffffff << (32 - bits)) >>> 0
  return (ipInt & mask) === (netInt & mask)
}

function redactSpecTaints(kind: string, spec: Record<string, unknown>): { spec: Record<string, unknown>; redacted: boolean } {
  if (kind === "rules" && Array.isArray(spec.rules)) {
    let redacted = false
    const rules = spec.rules.map((r: unknown) => {
      if (!isRecord(r) || r.peerKind !== "taint") return r
      redacted = true
      const next: Record<string, unknown> = { ...r }
      delete next.taint
      next.taintRedacted = true
      return next
    })
    return { spec: { ...spec, rules }, redacted }
  }
  if (kind === "residency" && Array.isArray(spec.rules)) {
    let redacted = false
    const rules = spec.rules.map((r: unknown) => {
      if (!isRecord(r)) return r
      const next: Record<string, unknown> = { ...r }
      for (const [field, countField] of [
        ["matchTaints", "matchTaintCount"],
        ["requireRelayTaints", "requireRelayTaintCount"],
        ["denyRelayTaints", "denyRelayTaintCount"],
        ["requireExitTaints", "requireExitTaintCount"],
        ["denyExitTaints", "denyExitTaintCount"],
      ] as const) {
        const list = Array.isArray(next[field]) ? next[field] : []
        if (list.length > 0) redacted = true
        next[field] = []
        next[countField] = list.length
      }
      return next
    })
    return { spec: { ...spec, rules }, redacted }
  }
  if (kind === "crypto-gate" && Array.isArray(spec.matchTaints) && spec.matchTaints.length > 0) {
    return {
      spec: { ...spec, matchTaints: [], matchTaintCount: spec.matchTaints.length },
      redacted: true,
    }
  }
  return { spec, redacted: false }
}

function toPolicyView(row: ApiPolicy, includeTaints: boolean): ApiPolicy {
  if (includeTaints) return { ...row, spec: structuredClone(row.spec), taintsRedacted: false }
  const { spec, redacted } = redactSpecTaints(row.kind, row.spec)
  return { ...row, spec, taintsRedacted: redacted }
}

export interface FixturePoliciesDeps {
  refusal: (status: number, message: string) => Error
  nodes: () => ApiNode[]
  recordEvent: (
    realmId: string,
    nodeId: string | null,
    action: ApiControlAction,
    details: Record<string, unknown>,
  ) => void
  blockNode: (realmId: string, nodeId: string, reason: string) => {
    nodeId: string
    anchorId: string
    reason: string
    until: string | null
    reached: number
  }
}

export function createFixturePolicies(deps: FixturePoliciesDeps) {
  const now = FIXTURE_NOW
  const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString()

  const findNode = (realmId: string, nodeId: string) =>
    deps.nodes().find((n) => n.realmId === realmId && n.id === nodeId && n.status === "active") ?? null

  const policies: ApiPolicy[] = [
    {
      id: "9a000000-0000-4000-8000-000000000001",
      realmId: "office",
      kind: "rules",
      name: "Office network rules",
      targetKey: "",
      targetNodeId: null,
      spec: {
        defaultDeny: true,
        outboundOnly: false,
        rules: [
          {
            id: "allow-ops-web",
            name: "Allow ops HTTPS",
            enabled: true,
            action: "allow",
            peerKind: "any",
            dstKind: "prefix",
            dstPrefix: "10.20.0.0/24",
            proto: 6,
            portMin: 443,
            portMax: 443,
            priority: 100,
          },
          {
            id: "allow-db-compartment",
            name: "Allow finance DB",
            enabled: true,
            action: "allow",
            peerKind: "taint",
            taint: "finance-core",
            dstKind: "prefix",
            dstPrefix: "10.20.0.12/32",
            proto: 6,
            portMin: 5432,
            portMax: 5432,
            priority: 90,
          },
          {
            id: "shadowed-https",
            name: "Legacy HTTPS allow",
            enabled: true,
            action: "allow",
            peerKind: "any",
            dstKind: "prefix",
            dstPrefix: "10.20.0.0/24",
            proto: 6,
            portMin: 443,
            portMax: 443,
            priority: 50,
          },
          {
            id: "deny-telnet",
            name: "Block legacy telnet",
            enabled: true,
            action: "deny",
            peerKind: "any",
            dstKind: "any",
            proto: 6,
            portMin: 23,
            portMax: 23,
            priority: 200,
          },
        ],
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-120),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-240),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-120),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000002",
      realmId: "office",
      kind: "tarpit",
      name: "Slowdown on ws-ops-03",
      targetKey: findNode("office", "n-ws-ops-03")?.anchorId ?? "",
      targetNodeId: "n-ws-ops-03",
      spec: {
        id: "tp-ops-03",
        dstPrefix: "10.20.0.0/24",
        portMin: 22,
        portMax: 22,
        windowSize: 16,
        trickleIntervalMs: 1200,
        banner: "SSH-2.0-OpenSSH_9.6",
      },
      status: "active",
      notAfter: iso(45),
      publishedAt: iso(-15),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-15),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-15),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000003",
      realmId: "office",
      kind: "canary",
      name: "Internal decoy traps",
      targetKey: "",
      targetNodeId: null,
      spec: {
        rules: [
          {
            id: "trap-db",
            dstPrefix: "10.20.0.250/32",
            proto: 6,
            portMin: 5432,
            portMax: 5432,
            action: "banner",
            banner: "PostgreSQL 16",
            autoQuarantine: true,
            autoQuarantineTtlSec: 1800,
          },
        ],
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-300),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-300),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-300),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000004",
      realmId: "office",
      kind: "crypto-gate",
      name: "Office encryption policy",
      targetKey: "",
      targetNodeId: null,
      spec: {
        id: "cg-office",
        mode: "audit",
        denyPlaintext: true,
        minTlsVersion: 13,
        requirePqc: true,
        unknownAction: "allow",
        exemptDns: true,
        allowPorts: [53],
        matchTaints: ["finance-core"],
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-200),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-200),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-200),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000005",
      realmId: "office",
      kind: "rate-limit",
      name: "Office traffic limits",
      targetKey: "",
      targetNodeId: null,
      spec: {
        packetsPerSec: 50000,
        packetsBurst: 10000,
        newFlowsPerSec: 2000,
        newFlowsBurst: 500,
        synsPerSec: 1500,
        synsBurst: 300,
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-200),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-200),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-200),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000006",
      realmId: "office",
      kind: "residency",
      name: "Office routing policy",
      targetKey: "",
      targetNodeId: null,
      spec: {
        rules: [
          {
            id: "res-au",
            matchTaints: ["finance-core"],
            matchRealms: ["office"],
            requireRelayTaints: ["au-sovereign"],
            denyExitTaints: ["untrusted-exit"],
          },
        ],
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-200),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-200),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-200),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000007",
      realmId: "office",
      kind: "dns",
      name: "Office private DNS",
      targetKey: "",
      targetNodeId: null,
      spec: {
        id: "dns-office",
        records: [
          {
            name: "gw.office.internal",
            targetAnchorId: findNode("office", "n-gateway-1")?.anchorId ?? "",
            ttl: 60,
          },
        ],
        splitZones: [{ zone: "corp.local", upstreams: ["10.20.0.53:53"] }],
        sinkholes: [{ id: "sink-1", domain: "malware.example", action: "nxdomain" }],
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-200),
      reached: 6,
      taintsRedacted: false,
      createdByUsername: "r.okafor",
      createdAt: iso(-200),
      updatedByUsername: "r.okafor",
      updatedAt: iso(-200),
      deletedAt: null,
    },
  ]

  const grants: ApiJitGrant[] = [
    {
      id: "9b000000-0000-4000-8000-000000000001",
      realmId: "office",
      grantId: "jit-office-pending-admin",
      scopeKind: "network",
      status: "pending",
      requesterSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001",
      requesterUsername: "r.okafor",
      approverSubject: null,
      approverUsername: null,
      approvedAt: null,
      externalTicketId: "CHG-4012",
      reason: "Emergency DB patch verification",
      targetNodeId: "n-ws-ops-02",
      targetAnchorId: findNode("office", "n-ws-ops-02")?.anchorId ?? "",
      clientNodeId: "n-gateway-1",
      clientAnchorId: findNode("office", "n-gateway-1")?.anchorId ?? "",
      dstCidr: "10.20.0.6/32",
      proto: "tcp",
      portStart: 5432,
      portEnd: 5432,
      notBefore: iso(-5),
      notAfter: iso(55),
      reached: null,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: iso(-5),
      updatedAt: iso(-5),
    },
    {
      id: "9b000000-0000-4000-8000-000000000002",
      realmId: "office",
      grantId: "jit-office-pending-mgr",
      scopeKind: "network",
      status: "pending",
      requesterSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002",
      requesterUsername: "m.hale",
      approverSubject: null,
      approverUsername: null,
      approvedAt: null,
      externalTicketId: "INC-2291",
      reason: "Inspect gateway-2 packet drops",
      targetNodeId: "n-gateway-2",
      targetAnchorId: findNode("office", "n-gateway-2")?.anchorId ?? "",
      clientNodeId: "n-ws-ops-01",
      clientAnchorId: findNode("office", "n-ws-ops-01")?.anchorId ?? "",
      dstCidr: null,
      proto: "tcp",
      portStart: 22,
      portEnd: 22,
      notBefore: iso(-10),
      notAfter: iso(50),
      reached: null,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: iso(-10),
      updatedAt: iso(-10),
    },
    {
      id: "9b000000-0000-4000-8000-000000000003",
      realmId: "office",
      grantId: "jit-office-active-1",
      scopeKind: "network",
      status: "active",
      requesterSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002",
      requesterUsername: "m.hale",
      approverSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001",
      approverUsername: "r.okafor",
      approvedAt: iso(-20),
      externalTicketId: "CHG-3988",
      reason: "Deploy TLS cert update",
      targetNodeId: "n-ws-ops-01",
      targetAnchorId: findNode("office", "n-ws-ops-01")?.anchorId ?? "",
      clientNodeId: "n-gateway-2",
      clientAnchorId: findNode("office", "n-gateway-2")?.anchorId ?? "",
      dstCidr: "10.20.0.5/32",
      proto: "tcp",
      portStart: 443,
      portEnd: 443,
      notBefore: iso(-20),
      notAfter: iso(40),
      reached: 6,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: iso(-25),
      updatedAt: iso(-20),
    },
    {
      id: "9b000000-0000-4000-8000-000000000004",
      realmId: "office",
      grantId: "jit-office-expired-1",
      scopeKind: "network",
      status: "expired",
      requesterSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001",
      requesterUsername: "r.okafor",
      approverSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002",
      approverUsername: "m.hale",
      approvedAt: iso(-180),
      externalTicketId: null,
      reason: "Routine health audit",
      targetNodeId: "n-ws-ops-04",
      targetAnchorId: findNode("office", "n-ws-ops-04")?.anchorId ?? "",
      clientNodeId: "n-gateway-1",
      clientAnchorId: findNode("office", "n-gateway-1")?.anchorId ?? "",
      dstCidr: null,
      proto: "tcp",
      portStart: 22,
      portEnd: 22,
      notBefore: iso(-180),
      notAfter: iso(-120),
      reached: 6,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: iso(-190),
      updatedAt: iso(-120),
    },
  ]

  let seq = 100
  const nextUuid = (prefix: string) =>
    `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`

  const sweepExpired = () => {
    const t = FIXTURE_NOW
    for (const p of policies) {
      if (p.status === "active" && p.notAfter && Date.parse(p.notAfter) <= t) {
        p.status = "expired"
        p.updatedAt = new Date(t).toISOString()
      }
    }
    for (const g of grants) {
      if (g.status === "active" && Date.parse(g.notAfter) <= t) {
        g.status = "expired"
        g.updatedAt = new Date(t).toISOString()
      }
    }
  }

  return {
    handlePolicies(args: {
      realmId: string
      method: string
      sub: string | undefined
      action: string | undefined
      query: URLSearchParams
      body: Record<string, unknown>
      actor: { subject: string; username: string }
      canWrite: boolean
      canRedirect: boolean
    }): unknown {
      sweepExpired()
      const { realmId, method, sub, action, query, body, actor, canWrite, canRedirect } = args

      // GET /realms/:id/policies
      if (method === "GET" && !sub) {
        const kind = query.get("kind") as ApiPolicyKind | null
        const status = query.get("status") as ApiPolicyStatus | null
        return policies
          .filter(
            (p) =>
              p.realmId === realmId &&
              (!kind || p.kind === kind) &&
              (status ? p.status === status : p.status === "active" || p.status === "paused"),
          )
          .map((p) => toPolicyView(p, canWrite))
      }

      // POST /realms/:id/policies/rules/simulate
      if (method === "POST" && sub === "rules" && action === "simulate") {
        const sourceKind = String(body.sourceKind ?? "any")
        if (!canWrite && sourceKind === "taint") {
          throw deps.refusal(403, "Simulating compartment sources requires policies:write permission.")
        }
        const sourceValue = typeof body.sourceValue === "string" ? body.sourceValue : ""
        const dstIp = String(body.dstIp ?? "")
        const proto = Number(body.proto ?? 0)
        const port = Number(body.port ?? 0)
        const rulePolicy = policies.find(
          (p) => p.realmId === realmId && p.kind === "rules" && p.status === "active" && p.targetKey === "",
        )
        if (!rulePolicy) {
          return {
            verdict: "allow",
            matchedRuleId: null,
            matchedRuleName: null,
            reason: "No active rule set found; default allow.",
            trace: [],
            shadowedRules: [],
          } satisfies ApiSimulationResult
        }
        const defaultDeny = Boolean(rulePolicy.spec.defaultDeny)
        const outboundOnly = Boolean(rulePolicy.spec.outboundOnly)
        const rawRules = Array.isArray(rulePolicy.spec.rules) ? rulePolicy.spec.rules : []
        const activeRules = rawRules
          .filter((r): r is Record<string, unknown> => isRecord(r) && r.enabled !== false)
          .map((r) => ({
            id: String(r.id ?? ""),
            name: typeof r.name === "string" ? r.name : null,
            action: r.action === "deny" ? ("deny" as const) : ("allow" as const),
            peerKind: String(r.peerKind ?? "any"),
            peerId: typeof r.peerId === "string" ? r.peerId : "",
            realmId: typeof r.realmId === "string" ? r.realmId : "",
            taint: typeof r.taint === "string" ? r.taint : "",
            dstKind: String(r.dstKind ?? "any"),
            dstPrefix: typeof r.dstPrefix === "string" ? r.dstPrefix : "",
            proto: Number(r.proto ?? 0),
            portMin: Number(r.portMin ?? 0),
            portMax: Number(r.portMax ?? 0),
            priority: Number(r.priority ?? 0),
          }))
          .sort((a, b) => {
            if (b.priority !== a.priority) return b.priority - a.priority
            if (a.action === b.action) return 0
            return a.action === "deny" ? -1 : 1
          })

        const shadowedRules: ApiShadowedRule[] = []
        for (let j = 1; j < activeRules.length; j++) {
          const lo = activeRules[j]
          for (let i = 0; i < j; i++) {
            const hi = activeRules[i]
            const samePeer =
              hi.peerKind === "any" ||
              (hi.peerKind === lo.peerKind &&
                ((hi.peerKind === "id" && hi.peerId === lo.peerId) ||
                  (hi.peerKind === "realm" && hi.realmId === lo.realmId) ||
                  (hi.peerKind === "taint" && hi.taint === lo.taint)))
            const sameDst =
              hi.dstKind === "any" ||
              (hi.dstKind === lo.dstKind && (hi.dstKind !== "prefix" || hi.dstPrefix === lo.dstPrefix))
            const sameProto = hi.proto === 0 || hi.proto === lo.proto
            const samePorts =
              (hi.portMin === 0 && hi.portMax === 0) ||
              (lo.portMin >= hi.portMin && lo.portMax <= hi.portMax)
            if (samePeer && sameDst && sameProto && samePorts) {
              shadowedRules.push({
                ruleId: lo.id,
                shadowedByRuleId: hi.id,
                reason: `Matched first by higher/tie-break priority rule ${hi.id}`,
              })
              break
            }
          }
        }

        const trace: ApiSimulationResult["trace"] = []
        let matched: (typeof activeRules)[number] | null = null
        for (const r of activeRules) {
          const peerMatch =
            r.peerKind === "any" ||
            (r.peerKind === sourceKind &&
              ((r.peerKind === "id" && r.peerId === sourceValue) ||
                (r.peerKind === "realm" && r.realmId === sourceValue) ||
                (r.peerKind === "taint" && r.taint === sourceValue)))
          const dstMatch =
            r.dstKind === "any" ||
            r.dstKind === "self" ||
            (r.dstKind === "prefix" && isValidCidr(r.dstPrefix) && ipInCidr(dstIp, r.dstPrefix))
          const protoMatch = r.proto === 0 || r.proto === proto
          const portMatch = (r.portMin === 0 && r.portMax === 0) || (port >= r.portMin && port <= r.portMax)
          const hit = peerMatch && dstMatch && protoMatch && portMatch
          trace.push({
            ruleId: r.id,
            name: r.name,
            priority: r.priority,
            action: r.action,
            matched: hit,
            reason:
              !canWrite && r.peerKind === "taint"
                ? hit
                  ? `Matched compartment rule (${r.action})`
                  : "Compartment rule did not match"
                : hit
                  ? `Matched (${r.action})`
                  : "Did not match",
          })
          if (hit && !matched) matched = r
        }

        if (matched) {
          return {
            verdict: matched.action,
            matchedRuleId: matched.id,
            matchedRuleName: matched.name,
            reason:
              !canWrite && matched.peerKind === "taint"
                ? `Matched compartment rule ${matched.id}`
                : `Matched rule ${matched.id} (priority ${matched.priority})`,
            trace,
            shadowedRules,
          } satisfies ApiSimulationResult
        }
        return {
          verdict: outboundOnly || defaultDeny ? "deny" : "allow",
          matchedRuleId: null,
          matchedRuleName: null,
          reason: outboundOnly
            ? "No rule matched; outbound-only mode denied inbound flow."
            : defaultDeny
              ? "No rule matched; default-deny posture rejected flow."
              : "No rule matched; default-allow posture permitted flow.",
          trace,
          shadowedRules,
        } satisfies ApiSimulationResult
      }

      // POST /realms/:id/policies
      if (method === "POST" && !sub) {
        const kind = body.kind as ApiPolicyKind
        if (kind === "redirect" && !canRedirect) {
          throw deps.refusal(403, "Honeypot redirect policies require node-control:write permission.")
        }
        const name = String(body.name ?? "").trim()
        if (!name) throw deps.refusal(400, "Policy name is required.")
        const targetNodeId = typeof body.targetNodeId === "string" && body.targetNodeId ? body.targetNodeId : null
        const targetNode = targetNodeId ? findNode(realmId, targetNodeId) : null
        if (ACTIVE_DEFENSE_KINDS.has(kind) && !targetNode) {
          throw deps.refusal(400, `Active defense policy ${kind} requires an active targetNodeId.`)
        }
        const spec = isRecord(body.spec) ? structuredClone(body.spec) : {}
        if (kind === "redirect") {
          const hpId = String(spec.honeypotNodeId ?? "")
          if (!hpId || hpId === targetNodeId || !findNode(realmId, hpId)) {
            throw deps.refusal(400, "redirect requires a different active honeypotNodeId in this realm.")
          }
        }
        const notAfter = typeof body.notAfter === "string" && body.notAfter ? body.notAfter : null
        if (ACTIVE_DEFENSE_KINDS.has(kind)) {
          const refNow = notAfter ? baseNow(notAfter) : FIXTURE_NOW
          if (!notAfter || Date.parse(notAfter) <= refNow) {
            throw deps.refusal(400, `Active defense policy ${kind} requires a future notAfter within 7 days.`)
          }
          if (Date.parse(notAfter) - refNow > MAX_ACTIVE_DEFENSE_TTL_MS) {
            throw deps.refusal(400, "Active defense TTL must not exceed 7 days.")
          }
        }
        const targetKey = targetNode?.anchorId ?? ""
        const existingIdx = policies.findIndex(
          (p) =>
            p.realmId === realmId &&
            p.kind === kind &&
            p.targetKey === targetKey &&
            (p.status === "active" || p.status === "paused"),
        )
        const ts = new Date().toISOString()
        if (existingIdx >= 0) {
          const next: ApiPolicy = {
            ...policies[existingIdx],
            name,
            targetNodeId,
            spec,
            status: "active",
            notAfter,
            publishedAt: ts,
            reached: 6,
            updatedByUsername: actor.username,
            updatedAt: ts,
          }
          policies[existingIdx] = next
          deps.recordEvent(realmId, targetNodeId, "policy-published", {
            policyId: next.id,
            kind,
            targetKey,
            reached: 6,
          })
          return toPolicyView(next, canWrite)
        }
        const created: ApiPolicy = {
          id: nextUuid("9a000000"),
          realmId,
          kind,
          name,
          targetKey,
          targetNodeId,
          spec,
          status: "active",
          notAfter,
          publishedAt: ts,
          reached: 6,
          taintsRedacted: false,
          createdByUsername: actor.username,
          createdAt: ts,
          updatedByUsername: actor.username,
          updatedAt: ts,
          deletedAt: null,
        }
        policies.push(created)
        deps.recordEvent(realmId, targetNodeId, "policy-published", {
          policyId: created.id,
          kind,
          targetKey,
          reached: 6,
        })
        return toPolicyView(created, canWrite)
      }

      if (!sub) throw deps.refusal(404, "Not found")
      const row = policies.find((p) => p.realmId === realmId && p.id === sub)
      if (!row || row.status === "deleted") throw deps.refusal(404, "Policy not found.")

      if (method === "GET" && !action) return toPolicyView(row, canWrite)

      if (method === "PUT" && !action) {
        if (row.kind === "redirect" && !canRedirect) {
          throw deps.refusal(403, "Honeypot redirect policies require node-control:write permission.")
        }
        const prev = row.status
        if (typeof body.name === "string" && body.name.trim()) row.name = body.name.trim()
        if (isRecord(body.spec)) row.spec = structuredClone(body.spec)
        if (body.notAfter !== undefined) {
          row.notAfter = typeof body.notAfter === "string" && body.notAfter ? body.notAfter : null
        }
        if (body.status === "active" || body.status === "paused") row.status = body.status
        row.updatedByUsername = actor.username
        row.updatedAt = new Date().toISOString()
        const ev: ApiControlAction =
          row.status === "paused" && prev !== "paused"
            ? "policy-paused"
            : row.status === "active" && prev === "paused"
              ? "policy-resumed"
              : "policy-updated"
        deps.recordEvent(realmId, row.targetNodeId, ev, { policyId: row.id, kind: row.kind })
        return toPolicyView(row, canWrite)
      }

      if (method === "DELETE" && !action) {
        if (row.kind === "redirect" && !canRedirect) {
          throw deps.refusal(403, "Honeypot redirect policies require node-control:write permission.")
        }
        const ts = new Date().toISOString()
        row.status = "deleted"
        row.deletedAt = ts
        row.updatedAt = ts
        row.updatedByUsername = actor.username
        deps.recordEvent(realmId, row.targetNodeId, "policy-deleted", { policyId: row.id, kind: row.kind })
        return { id: row.id, status: "deleted", reached: 6 }
      }

      if (method === "POST" && action === "extend") {
        const nextEnd = String(body.notAfter ?? "")
        if (!nextEnd || Date.parse(nextEnd) <= baseNow(nextEnd)) {
          throw deps.refusal(400, "notAfter must be in the future.")
        }
        row.notAfter = nextEnd
        row.status = "active"
        row.updatedAt = new Date().toISOString()
        row.updatedByUsername = actor.username
        deps.recordEvent(realmId, row.targetNodeId, "policy-updated", { policyId: row.id, notAfter: nextEnd })
        return toPolicyView(row, canWrite)
      }

      if (method === "POST" && action === "promote-to-block") {
        if (!canRedirect) {
          throw deps.refusal(403, "Promoting to a block requires node-control:write permission.")
        }
        if (!ACTIVE_DEFENSE_KINDS.has(row.kind) || !row.targetNodeId) {
          throw deps.refusal(400, "Only node-targeted active-defense policies can be promoted to a block.")
        }
        const reason = String(body.reason ?? "").trim()
        if (!reason) throw deps.refusal(400, "Reason is required.")
        const blocked = deps.blockNode(realmId, row.targetNodeId, reason)
        const ts = new Date().toISOString()
        row.status = "deleted"
        row.deletedAt = ts
        row.updatedAt = ts
        row.updatedByUsername = actor.username
        deps.recordEvent(realmId, row.targetNodeId, "policy-deleted", { policyId: row.id, promoted: true })
        return { blocked, policy: toPolicyView(row, canWrite) }
      }

      throw deps.refusal(404, "Not found")
    },

    handleJit(args: {
      realmId: string
      method: string
      sub: string | undefined
      action: string | undefined
      query: URLSearchParams
      body: Record<string, unknown>
      actor: { subject: string; username: string }
      isUserOnly: boolean
      isAuditorOnly: boolean
    }): unknown {
      sweepExpired()
      const { realmId, method, sub, action, query, body, actor, isUserOnly, isAuditorOnly } = args

      // GET /realms/:id/jit-grants
      if (method === "GET" && !sub) {
        const status = query.get("status") as ApiJitGrantStatus | null
        const ownedIds = isUserOnly
          ? new Set(
              deps
                .nodes()
                .filter((n) => n.realmId === realmId && n.owner.subject === actor.subject)
                .map((n) => n.id),
            )
          : null
        return grants
          .filter((g) => {
            if (g.realmId !== realmId) return false
            if (status && g.status !== status) return false
            if (ownedIds) {
              return (
                g.requesterSubject === actor.subject ||
                (g.targetNodeId !== null && ownedIds.has(g.targetNodeId)) ||
                (g.clientNodeId !== null && ownedIds.has(g.clientNodeId))
              )
            }
            return true
          })
          .map((g) => ({ ...g }))
      }

      // POST /realms/:id/jit-grants/requests
      if (method === "POST" && sub === "requests" && !action) {
        if (isAuditorOnly) {
          throw deps.refusal(403, "Auditors have read-only access and cannot request temporary access.")
        }
        const targetNodeId = String(body.targetNodeId ?? "")
        const clientNodeId = String(body.clientNodeId ?? "")
        const reason = String(body.reason ?? "").trim()
        const notAfter = String(body.notAfter ?? "")
        if (!reason) throw deps.refusal(400, "A reason is required.")
        if (targetNodeId === clientNodeId) {
          throw deps.refusal(400, "targetNodeId and clientNodeId must be different nodes.")
        }
        const target = findNode(realmId, targetNodeId)
        const client = findNode(realmId, clientNodeId)
        if (!target || !client) throw deps.refusal(404, "Active target/client node not found in realm.")
        if (
          isUserOnly &&
          target.owner.subject !== actor.subject &&
          client.owner.subject !== actor.subject
        ) {
          throw deps.refusal(403, "You may only request temporary access involving a node you own.")
        }
        if (!notAfter || Date.parse(notAfter) <= baseNow(notAfter)) {
          throw deps.refusal(400, "notAfter must be in the future.")
        }
        const ts = new Date().toISOString()
        const created: ApiJitGrant = {
          id: nextUuid("9b000000"),
          realmId,
          grantId: `jit-${Date.now()}`,
          scopeKind: "network",
          status: "pending",
          requesterSubject: actor.subject,
          requesterUsername: actor.username,
          approverSubject: null,
          approverUsername: null,
          approvedAt: null,
          externalTicketId:
            typeof body.externalTicketId === "string" && body.externalTicketId.trim()
              ? body.externalTicketId.trim()
              : null,
          reason,
          targetNodeId: target.id,
          targetAnchorId: target.anchorId,
          clientNodeId: client.id,
          clientAnchorId: client.anchorId,
          dstCidr: typeof body.dstCidr === "string" && body.dstCidr.trim() ? body.dstCidr.trim() : null,
          proto: typeof body.proto === "string" && body.proto.trim() ? body.proto.trim() : "tcp",
          portStart: typeof body.portStart === "number" ? body.portStart : null,
          portEnd: typeof body.portEnd === "number" ? body.portEnd : null,
          notBefore: typeof body.notBefore === "string" && body.notBefore ? body.notBefore : ts,
          notAfter,
          reached: null,
          revokedBySubject: null,
          revokedByUsername: null,
          revokedAt: null,
          revokeReason: null,
          createdAt: ts,
          updatedAt: ts,
        }
        grants.unshift(created)
        deps.recordEvent(realmId, target.id, "jit-requested", { id: created.id, grantId: created.grantId })
        return { ...created }
      }

      // POST /realms/:id/jit-grants (direct grant by operator)
      if (method === "POST" && !sub) {
        const targetNodeId = String(body.targetNodeId ?? "")
        const clientNodeId = String(body.clientNodeId ?? "")
        const reason = String(body.reason ?? "").trim()
        const notAfter = String(body.notAfter ?? "")
        if (!reason) throw deps.refusal(400, "A reason is required.")
        if (targetNodeId === clientNodeId) {
          throw deps.refusal(400, "targetNodeId and clientNodeId must be different nodes.")
        }
        const target = findNode(realmId, targetNodeId)
        const client = findNode(realmId, clientNodeId)
        if (!target || !client) throw deps.refusal(404, "Active target/client node not found in realm.")
        const ts = new Date().toISOString()
        const created: ApiJitGrant = {
          id: nextUuid("9b000000"),
          realmId,
          grantId: `jit-${Date.now()}`,
          scopeKind: "network",
          status: "active",
          requesterSubject: actor.subject,
          requesterUsername: actor.username,
          approverSubject: actor.subject,
          approverUsername: actor.username,
          approvedAt: ts,
          externalTicketId:
            typeof body.externalTicketId === "string" && body.externalTicketId.trim()
              ? body.externalTicketId.trim()
              : null,
          reason,
          targetNodeId: target.id,
          targetAnchorId: target.anchorId,
          clientNodeId: client.id,
          clientAnchorId: client.anchorId,
          dstCidr: typeof body.dstCidr === "string" && body.dstCidr.trim() ? body.dstCidr.trim() : null,
          proto: typeof body.proto === "string" && body.proto.trim() ? body.proto.trim() : "tcp",
          portStart: typeof body.portStart === "number" ? body.portStart : null,
          portEnd: typeof body.portEnd === "number" ? body.portEnd : null,
          notBefore: ts,
          notAfter,
          reached: 6,
          revokedBySubject: null,
          revokedByUsername: null,
          revokedAt: null,
          revokeReason: null,
          createdAt: ts,
          updatedAt: ts,
        }
        grants.unshift(created)
        deps.recordEvent(realmId, target.id, "jit-granted", { id: created.id, grantId: created.grantId })
        return { ...created }
      }

      if (!sub) throw deps.refusal(404, "Not found")
      const row = grants.find((g) => g.realmId === realmId && g.id === sub)
      if (!row) throw deps.refusal(404, "JIT grant not found.")

      if (method === "POST" && action === "approve") {
        if (row.status !== "pending") throw deps.refusal(409, "Only pending JIT grants can be approved.")
        if (row.requesterSubject === actor.subject) {
          throw deps.refusal(403, "A requester cannot approve their own JIT access request.")
        }
        const ts = new Date().toISOString()
        row.status = "active"
        row.approverSubject = actor.subject
        row.approverUsername = actor.username
        row.approvedAt = ts
        row.reached = 6
        row.updatedAt = ts
        deps.recordEvent(realmId, row.targetNodeId, "jit-approved", { id: row.id, grantId: row.grantId })
        return { ...row }
      }

      if (method === "POST" && action === "deny") {
        if (row.status !== "pending") throw deps.refusal(409, "Only pending JIT grants can be denied.")
        const ts = new Date().toISOString()
        row.status = "denied"
        row.approverSubject = actor.subject
        row.approverUsername = actor.username
        row.approvedAt = ts
        row.revokeReason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : null
        row.updatedAt = ts
        deps.recordEvent(realmId, row.targetNodeId, "jit-denied", { id: row.id, grantId: row.grantId })
        return { ...row }
      }

      if (method === "POST" && action === "extend") {
        if (row.status !== "active") throw deps.refusal(409, "Only active JIT grants can be extended.")
        const nextEnd = String(body.notAfter ?? "")
        if (!nextEnd || Date.parse(nextEnd) <= Date.parse(row.notAfter)) {
          throw deps.refusal(409, "Extended notAfter must be later than the current expiry.")
        }
        row.notAfter = nextEnd
        row.updatedAt = new Date().toISOString()
        deps.recordEvent(realmId, row.targetNodeId, "jit-extended", { id: row.id, notAfter: nextEnd })
        return { ...row }
      }

      if (method === "POST" && action === "revoke") {
        if (row.status !== "active") throw deps.refusal(409, "Only active JIT grants can be revoked.")
        const ts = new Date().toISOString()
        row.status = "revoked"
        row.revokedBySubject = actor.subject
        row.revokedByUsername = actor.username
        row.revokedAt = ts
        row.revokeReason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : null
        row.updatedAt = ts
        deps.recordEvent(realmId, row.targetNodeId, "jit-revoked", { id: row.id, grantId: row.grantId, flowsKilled: 2 })
        return { ...row, flowsKilled: 2, killFlowsError: null }
      }

      throw deps.refusal(404, "Not found")
    },
  }
}
