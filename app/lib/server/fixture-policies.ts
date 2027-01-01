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
  ApiRuleSpec,
  ApiPolicyStatus,
  ApiSimulationResult,
} from "@/lib/guardian/api-types"
import { isValidCidr, MAX_WIRE_TIME_MS } from "@/lib/guardian/control"
import { FIXTURE_NOW } from "@/lib/guardian/format"
import type { IdpPolicyMappingView, IdpPolicyProvenance } from "@/lib/guardian/idp"
import {
  ACTIVE_DEFENSE_KINDS,
  MAX_ACTIVE_DEFENSE_TTL_MS,
  detectShadowed,
  ipInCidr,
  sortRules,
} from "@/lib/guardian/policies"
import { planFixtureMappingRules } from "@/lib/server/fixture-idp"
import { isRecord } from "@/lib/server/fixture-refusal"

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/

function isStrictRfc3339(value: unknown): value is string {
  if (typeof value !== "string") return false
  const m = RFC3339_RE.exec(value)
  if (!m) return false
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

const FIXTURE_REALM_ID = `realm${"r".repeat(51)}a`

function validateFixtureSpec(kind: ApiPolicyKind, spec: Record<string, unknown>, targetNodeId: string | null): string | null {
  if (kind === "tarpit") {
    const rawWindow = spec.windowSize ?? 0
    if (typeof rawWindow !== "number" || !Number.isInteger(rawWindow) || rawWindow < 0 || rawWindow > 64) {
      return "tarpit windowSize must be 0..64"
    }
    if (spec.banner !== undefined && typeof spec.banner !== "string") {
      return "tarpit banner must be a string"
    }
    const banner = typeof spec.banner === "string" ? spec.banner : ""
    if (new TextEncoder().encode(banner).length > 256) {
      return "tarpit banner must be at most 256 bytes of UTF-8"
    }
    const rawTrickle = spec.trickleIntervalMs ?? 0
    if (typeof rawTrickle !== "number" || !Number.isInteger(rawTrickle)) {
      return "trickleIntervalMs must be an integer"
    }
    if (banner.length > 0) {
      if (rawTrickle < 100 || rawTrickle > 60_000) {
        return "trickleIntervalMs must be 100..60000 when banner is non-empty"
      }
    } else if (rawTrickle !== 0) {
      return "trickleIntervalMs must be 0 when banner is empty"
    }
  }
  if (kind === "mirage") {
    if (!Array.isArray(spec.prefixes) || spec.prefixes.length === 0) {
      return "mirage prefixes must be a non-empty array"
    }
  }
  if (kind === "freeze-egress") {
    if (typeof spec.reason !== "string" || !spec.reason.trim()) {
      return "reason must not be blank"
    }
  }
  if (kind === "redirect") {
    const hpId = typeof spec.honeypotNodeId === "string" ? spec.honeypotNodeId : ""
    if (!hpId || (targetNodeId && hpId.toLowerCase() === targetNodeId.toLowerCase())) {
      return "honeypotNodeId must differ from targetNodeId"
    }
    const proto = Number(spec.proto ?? 0)
    if (proto !== 0 && proto !== 6 && proto !== 17) {
      return "redirect proto must be 0, 6, or 17"
    }
  }
  if (kind === "crypto-gate") {
    const minTls = spec.minTlsVersion ?? 0
    if (typeof minTls !== "number" || (minTls !== 0 && minTls !== 0x0303 && minTls !== 0x0304)) {
      return "minTlsVersion must be 0, 0x0303 (TLS 1.2), or 0x0304 (TLS 1.3)"
    }
    if (spec.denyPlaintext !== undefined && typeof spec.denyPlaintext !== "boolean") {
      return "denyPlaintext must be a boolean"
    }
    if (spec.requirePqc !== undefined && typeof spec.requirePqc !== "boolean") {
      return "requirePqc must be a boolean"
    }
    if (spec.exemptDns !== undefined && typeof spec.exemptDns !== "boolean") {
      return "exemptDns must be a boolean"
    }
    if (spec.unknownAction !== undefined && spec.unknownAction !== "allow" && spec.unknownAction !== "deny") {
      return "unknownAction must be allow or deny"
    }
    const hasCheck =
      spec.denyPlaintext === true ||
      spec.requirePqc === true ||
      minTls > 0 ||
      spec.unknownAction === "deny"
    if (!hasCheck) {
      return "crypto-gate requires at least one check enabled"
    }
  }
  if (kind === "dns") {
    if (spec.records !== undefined && !Array.isArray(spec.records)) {
      return "dns records must be an array"
    }
    if (spec.splitZones !== undefined && !Array.isArray(spec.splitZones)) {
      return "dns splitZones must be an array"
    }
    if (spec.sinkholes !== undefined && !Array.isArray(spec.sinkholes)) {
      return "dns sinkholes must be an array"
    }
    const records = Array.isArray(spec.records) ? spec.records : []
    const splitZones = Array.isArray(spec.splitZones) ? spec.splitZones : []
    const sinkholes = Array.isArray(spec.sinkholes) ? spec.sinkholes : []
    if (records.length === 0 && splitZones.length === 0 && sinkholes.length === 0) {
      return "dns policy must contain at least one record, split zone, or sinkhole"
    }
    const seenDomains = new Set<string>()
    for (const s of sinkholes) {
      if (!isRecord(s) || typeof s.domain !== "string" || !s.domain.trim()) {
        return "dns sinkhole domain must be a non-empty string"
      }
      const norm = s.domain.trim().toLowerCase()
      if (seenDomains.has(norm)) {
        return `duplicate dns sinkhole domain: ${norm}`
      }
      seenDomains.add(norm)
    }
  }
  return null
}

function redactSpecTaints(kind: string, spec: Record<string, unknown>): { spec: Record<string, unknown>; redacted: boolean } {
  if (kind === "rules" && Array.isArray(spec.rules)) {
    let redacted = false
    const rules = spec.rules.map((r: unknown) => {
      if (!isRecord(r)) return r
      const hadTaint = typeof r.taint === "string" && r.taint.length > 0
      if (r.peerKind !== "taint" && !hadTaint) return r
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

function toPolicyView(
  row: ApiPolicy,
  includeTaints: boolean,
  includeIdpProvenance = false,
  resolveProvenance?: (
    realmId: string,
    targetKind: "network-rules" | "data-acl",
    targetKey: string,
    sourceIdpRuleId: string | null,
    spec: unknown,
  ) => IdpPolicyProvenance[],
): ApiPolicy {
  const idpProvenance =
    includeIdpProvenance && row.kind === "rules" && resolveProvenance
      ? resolveProvenance(row.realmId, "network-rules", row.targetKey, row.sourceIdpRuleId, row.spec)
      : []
  const sourceIdpRuleId = includeIdpProvenance ? (row.sourceIdpRuleId ?? null) : null
  if (includeTaints) {
    return {
      ...row,
      spec: structuredClone(row.spec),
      taintsRedacted: false,
      sourceIdpRuleId,
      idpProvenance,
    }
  }
  const { spec, redacted } = redactSpecTaints(row.kind, row.spec)
  return {
    ...row,
    spec,
    taintsRedacted: redacted,
    sourceIdpRuleId,
    idpProvenance,
  }
}

export interface FixturePoliciesDeps {
  refusal: (status: number, message: string) => Error
  nodes: () => ApiNode[]
  resolveProvenance?: (
    realmId: string,
    targetKind: "network-rules" | "data-acl",
    targetKey: string,
    sourceIdpRuleId: string | null,
    spec: unknown,
  ) => IdpPolicyProvenance[]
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
  const nowIso = () => new Date(now).toISOString()
  const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString()

  const findNode = (realmId: string, nodeId: string) =>
    deps.nodes().find((n) => n.realmId === realmId && n.id === nodeId && n.status === "active") ?? null

  const requireStrictRfc3339 = (value: unknown, label: string): string => {
    if (!isStrictRfc3339(value)) {
      throw deps.refusal(400, `${label} must be a non-empty RFC 3339 timestamp.`)
    }
    return value
  }

  const parseOptionalRfc3339 = (value: unknown, label: string): string | null =>
    value === null ? null : requireStrictRfc3339(value, label)

  const assertFutureWithin7d = (notAfter: string, kindLabel: string) => {
    const end = Date.parse(notAfter)
    if (!Number.isFinite(end) || end <= now) {
      throw deps.refusal(400, `${kindLabel} notAfter must be a future timestamp.`)
    }
    if (end - now > MAX_ACTIVE_DEFENSE_TTL_MS) {
      throw deps.refusal(400, `${kindLabel} notAfter cannot exceed 7 days.`)
    }
  }

  const assertOptionalFuture = (notAfter: string | null, kindLabel: string) => {
    if (!notAfter) return
    const end = Date.parse(notAfter)
    if (!Number.isFinite(end) || end <= now) {
      throw deps.refusal(400, `${kindLabel} notAfter must be a future timestamp.`)
    }
    if (end > MAX_WIRE_TIME_MS) {
      throw deps.refusal(400, `${kindLabel} notAfter exceeds the maximum supported timestamp.`)
    }
  }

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
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-240),
      updatedBy: "r.okafor",
      updatedAt: iso(-120),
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
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-300),
      updatedBy: "r.okafor",
      updatedAt: iso(-300),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000011",
      realmId: "office",
      kind: "tarpit",
      name: "SSH slow-trickle tarpit",
      targetKey: findNode("office", "n-gateway-1")?.anchorId ?? "",
      targetNodeId: "n-gateway-1",
      spec: {
        id: "tp-gw1-ssh",
        dstPrefix: "10.20.0.1/32",
        portMin: 2222,
        portMax: 2222,
        mode: "ssh-slow",
        banner: "SSH-2.0-OpenSSH_8.9",
        trickleIntervalMs: 2500,
        windowSize: 16,
        jitterPct: 25,
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-80),
      reached: 6,
      taintsRedacted: false,
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-80),
      updatedBy: "r.okafor",
      updatedAt: iso(-80),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000012",
      realmId: "office",
      kind: "canary",
      name: "SMB decoy canary",
      targetKey: findNode("office", "n-gateway-1")?.anchorId ?? "",
      targetNodeId: "n-gateway-1",
      spec: {
        rules: [
          {
            id: "can-gw1-smb",
            dstPrefix: "10.20.0.250/32",
            proto: 6,
            portMin: 445,
            portMax: 445,
            action: "banner",
            autoQuarantine: true,
            autoQuarantineTtlSec: 3600,
          },
        ],
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-360),
      reached: 6,
      taintsRedacted: false,
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-360),
      updatedBy: "r.okafor",
      updatedAt: iso(-360),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000013",
      realmId: "field",
      kind: "mirage",
      name: "Fake subnet mirage",
      targetKey: findNode("field", "n-uplink-1")?.anchorId ?? "",
      targetNodeId: "n-uplink-1",
      spec: {
        id: "mir-up1",
        prefixes: ["10.30.0.240/28"],
        personaMix: "mixed",
        ports: [22, 80, 443, 3306, 5432],
        densityPct: 60,
      },
      status: "active",
      notAfter: null,
      publishedAt: iso(-600),
      reached: 4,
      taintsRedacted: false,
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-600),
      updatedBy: "r.okafor",
      updatedAt: iso(-600),
      deletedAt: null,
    },
    {
      id: "9a000000-0000-4000-8000-000000000014",
      realmId: "field",
      kind: "canary",
      name: "Field SSH canary",
      targetKey: findNode("field", "n-rugged-02")?.anchorId ?? "",
      targetNodeId: "n-rugged-02",
      spec: {
        rules: [
          {
            id: "can-rg2-ssh",
            dstPrefix: "10.30.0.11/32",
            proto: 6,
            portMin: 22022,
            portMax: 22022,
            action: "banner",
            autoQuarantine: false,
          },
        ],
      },
      status: "active",
      notAfter: iso(12),
      publishedAt: iso(-60),
      reached: 4,
      taintsRedacted: false,
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-60),
      updatedBy: "r.okafor",
      updatedAt: iso(-60),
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
        minTlsVersion: 0x0304,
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
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-200),
      updatedBy: "r.okafor",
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
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-200),
      updatedBy: "r.okafor",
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
            matchRealms: [FIXTURE_REALM_ID],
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
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-200),
      updatedBy: "r.okafor",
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
      sourceIdpRuleId: null,
      idpProvenance: [],
      createdBy: "r.okafor",
      createdAt: iso(-200),
      updatedBy: "r.okafor",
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
      externalTicketId: "CHG-4019",
      reason: "Incident triage SSH window",
      targetNodeId: "n-ws-ops-03",
      targetAnchorId: findNode("office", "n-ws-ops-03")?.anchorId ?? "",
      clientNodeId: "n-gateway-1",
      clientAnchorId: findNode("office", "n-gateway-1")?.anchorId ?? "",
      dstCidr: null,
      proto: "tcp",
      portStart: 22,
      portEnd: 22,
      notBefore: iso(-2),
      notAfter: iso(60),
      reached: null,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: iso(-2),
      updatedAt: iso(-2),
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
      approvedAt: iso(-15),
      externalTicketId: "INC-2204",
      reason: "Live packet capture inspection",
      targetNodeId: "n-ws-ops-02",
      targetAnchorId: findNode("office", "n-ws-ops-02")?.anchorId ?? "",
      clientNodeId: "n-ws-ops-04",
      clientAnchorId: findNode("office", "n-ws-ops-04")?.anchorId ?? "",
      dstCidr: "10.20.0.0/24",
      proto: "tcp",
      portStart: 443,
      portEnd: 443,
      notBefore: iso(-15),
      notAfter: iso(45),
      reached: 6,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: iso(-20),
      updatedAt: iso(-15),
    },
    {
      id: "9b000000-0000-4000-8000-000000000004",
      realmId: "office",
      grantId: "jit-office-expired-1",
      scopeKind: "network",
      status: "expired",
      requesterSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003",
      requesterUsername: "d.chen",
      approverSubject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001",
      approverUsername: "r.okafor",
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

  const resolveFixtureTargets = (
    realmId: string,
    kind: ApiPolicyKind,
    targetNodeId: string | null,
    spec: Record<string, unknown>,
  ): ApiNode | null => {
    if (ACTIVE_DEFENSE_KINDS.has(kind) && !targetNodeId) {
      throw deps.refusal(400, `Active defense policy ${kind} requires targetNodeId.`)
    }
    const targetNode = targetNodeId ? findNode(realmId, targetNodeId) : null
    if (targetNodeId && !targetNode) {
      throw deps.refusal(404, "Active target node not found in realm.")
    }
    if ((kind === "canary" || ACTIVE_DEFENSE_KINDS.has(kind)) && targetNode && !targetNode.defense) {
      throw deps.refusal(400, `Target node "${targetNode.name}" does not have the defence capability enabled.`)
    }
    if (kind === "redirect") {
      const hpId = typeof spec.honeypotNodeId === "string" ? spec.honeypotNodeId : ""
      if (!hpId || (targetNodeId && hpId.toLowerCase() === targetNodeId.toLowerCase())) {
        throw deps.refusal(400, "honeypotNodeId must differ from targetNodeId.")
      }
      const hpNode = findNode(realmId, hpId)
      if (!hpNode) {
        throw deps.refusal(404, "Active honeypot node not found in realm.")
      }
      if (!hpNode.defense) {
        throw deps.refusal(400, `Honeypot node "${hpNode.name}" does not have the defence capability enabled.`)
      }
    }
    return targetNode
  }

  return {
    listActiveDefense(realmIds: string[] | null): ApiPolicy[] {
      sweepExpired()
      const allowed = realmIds ? new Set(realmIds) : null
      return policies
        .filter(
          (p) =>
            p.status === "active" &&
            (p.kind === "canary" || ACTIVE_DEFENSE_KINDS.has(p.kind)) &&
            (!allowed || allowed.has(p.realmId)),
        )
        .map((p) => ({ ...p }))
    },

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
      canReadIdp?: boolean
    }): unknown {
      sweepExpired()
      const { realmId, method, sub, action, query, body, actor, canWrite, canRedirect, canReadIdp = false } = args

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
          .map((p) => toPolicyView(p, canWrite, canReadIdp, deps.resolveProvenance))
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
        const targetNodeId = typeof body.targetNodeId === "string" && body.targetNodeId ? body.targetNodeId : null
        const targetNode = targetNodeId ? findNode(realmId, targetNodeId) : null
        if (targetNodeId && !targetNode) {
          throw deps.refusal(404, "Target node not found in realm.")
        }
        const rulePolicy =
          (targetNode &&
            policies.find(
              (p) =>
                p.realmId === realmId &&
                p.kind === "rules" &&
                p.status === "active" &&
                p.targetKey === targetNode.anchorId,
            )) ||
          policies.find(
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
        const typedRules = rawRules
          .filter((r): r is ApiRuleSpec => isRecord(r) && typeof r.id === "string")
          .filter((r) => r.enabled !== false)
        const activeRules = sortRules(typedRules)
        const { list: shadowedRules } = detectShadowed(typedRules, { includeTaints: canWrite })

        const trace: ApiSimulationResult["trace"] = []
        let matched: ApiRuleSpec | null = null
        for (const r of activeRules) {
          const peerMatch =
            r.peerKind === "any" ||
            (r.peerKind === sourceKind &&
              ((r.peerKind === "id" && (r.peerId ?? "") === sourceValue) ||
                (r.peerKind === "realm" && (r.realmId ?? "") === sourceValue) ||
                (r.peerKind === "taint" && (r.taint ?? "") === sourceValue)))
          const dstMatch =
            r.dstKind === "any" ||
            r.dstKind === "self" ||
            (r.dstKind === "prefix" && !!r.dstPrefix && isValidCidr(r.dstPrefix) && ipInCidr(dstIp, r.dstPrefix))
          const protoMatch = r.proto === 0 || r.proto === proto
          const portMatch = (r.portMin === 0 && r.portMax === 0) || (port >= r.portMin && port <= r.portMax)
          const hit = peerMatch && dstMatch && protoMatch && portMatch
          trace.push({
            ruleId: r.id,
            name: r.name ?? null,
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
            matchedRuleName: matched.name ?? null,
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
        const spec = isRecord(body.spec) ? structuredClone(body.spec) : {}
        const specErr = validateFixtureSpec(kind, spec, targetNodeId)
        if (specErr) throw deps.refusal(400, specErr)
        const targetNode = resolveFixtureTargets(realmId, kind, targetNodeId, spec)
        const notAfter =
          body.notAfter !== undefined
            ? parseOptionalRfc3339(body.notAfter, `Active defense policy ${kind} notAfter`)
            : null
        assertOptionalFuture(notAfter, `Active defense policy ${kind}`)
        const targetKey = targetNode?.anchorId ?? ""
        const existingIdx = policies.findIndex(
          (p) =>
            p.realmId === realmId &&
            p.kind === kind &&
            p.targetKey === targetKey &&
            (p.status === "active" || p.status === "paused"),
        )
        const ts = nowIso()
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
            updatedBy: actor.username,
            updatedAt: ts,
          }
          policies[existingIdx] = next
          deps.recordEvent(realmId, targetNodeId, "policy-published", {
            policyId: next.id,
            kind,
            targetKey,
            reached: 6,
          })
          return toPolicyView(next, canWrite, canReadIdp, deps.resolveProvenance)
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
          sourceIdpRuleId: null,
          idpProvenance: [],
          createdBy: actor.username,
          createdAt: ts,
          updatedBy: actor.username,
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
        return toPolicyView(created, canWrite, canReadIdp, deps.resolveProvenance)
      }

      if (!sub) throw deps.refusal(404, "Not found")
      let parsedPutNotAfter: string | null = null
      if (method === "PUT" && !action) {
        if (
          body.name !== undefined &&
          body.name !== null &&
          (typeof body.name !== "string" || body.name.length < 1 || body.name.length > 128 || !/\S/.test(body.name))
        ) {
          throw deps.refusal(400, "name must not be blank")
        }
        if (body.spec !== undefined && body.spec !== null && !isRecord(body.spec)) {
          throw deps.refusal(400, "spec must be an object")
        }
        if (body.notAfter !== undefined) {
          parsedPutNotAfter = parseOptionalRfc3339(body.notAfter, "Policy notAfter")
        }
        if (
          body.status !== undefined &&
          body.status !== null &&
          body.status !== "active" &&
          body.status !== "paused"
        ) {
          throw deps.refusal(400, "status must be one of the following values: active, paused")
        }
      }
      const row = policies.find((p) => p.realmId === realmId && p.id === sub)
      if (!row || row.status === "deleted") throw deps.refusal(404, "Policy not found.")

      if (method === "GET" && !action) return toPolicyView(row, canWrite, canReadIdp, deps.resolveProvenance)

      if (method === "PUT" && !action) {
        if (row.kind === "redirect" && !canRedirect) {
          throw deps.refusal(403, "Honeypot redirect policies require node-control:write permission.")
        }
        if (row.status === "expired") {
          throw deps.refusal(409, "Expired policies cannot be modified; publish a new policy instead.")
        }
        const prev = row.status
        const nextStatus = body.status === "active" || body.status === "paused" ? body.status : row.status
        const nextNotAfter = body.notAfter !== undefined ? parsedPutNotAfter : row.notAfter
        if (body.notAfter !== undefined) {
          assertOptionalFuture(nextNotAfter, `Active defense policy ${row.kind}`)
        }
        const nextSpec = isRecord(body.spec) ? structuredClone(body.spec) : row.spec
        if (isRecord(body.spec)) {
          const specErr = validateFixtureSpec(row.kind, nextSpec, row.targetNodeId)
          if (specErr) throw deps.refusal(400, specErr)
        }
        if (nextStatus === "active") {
          resolveFixtureTargets(realmId, row.kind, row.targetNodeId, nextSpec)
          if (body.notAfter === undefined) {
            assertOptionalFuture(nextNotAfter, `Active defense policy ${row.kind}`)
          }
        }
        if (typeof body.name === "string") row.name = body.name.trim()
        if (
          row.kind === "rules" &&
          isRecord(body.spec) &&
          row.sourceIdpRuleId &&
          (!Array.isArray(nextSpec.rules) ||
            !nextSpec.rules.some(
              (r) =>
                isRecord(r) &&
                typeof r.id === "string" &&
                r.id.startsWith(`idp-${row.sourceIdpRuleId!.slice(0, 8).toLowerCase()}-`),
            ))
        ) {
          row.sourceIdpRuleId = null
        }
        row.spec = nextSpec
        row.notAfter = nextNotAfter
        row.status = nextStatus
        row.updatedBy = actor.username
        row.updatedAt = nowIso()
        const ev: ApiControlAction =
          row.status === "paused" && prev !== "paused"
            ? "policy-paused"
            : row.status === "active" && prev === "paused"
              ? "policy-resumed"
              : "policy-updated"
        deps.recordEvent(realmId, row.targetNodeId, ev, { policyId: row.id, kind: row.kind })
        return toPolicyView(row, canWrite, canReadIdp, deps.resolveProvenance)
      }

      if (method === "DELETE" && !action) {
        if (row.kind === "redirect" && !canRedirect) {
          throw deps.refusal(403, "Honeypot redirect policies require node-control:write permission.")
        }
        const ts = nowIso()
        row.status = "deleted"
        row.deletedAt = ts
        row.updatedAt = ts
        row.updatedBy = actor.username
        deps.recordEvent(realmId, row.targetNodeId, "policy-deleted", { policyId: row.id, kind: row.kind })
        return { id: row.id, status: "deleted", reached: 6 }
      }

      if (method === "POST" && action === "extend") {
        if (row.kind === "redirect" && !canRedirect) {
          throw deps.refusal(403, "Honeypot redirect policies require node-control:write permission.")
        }
        if (row.status === "expired") {
          throw deps.refusal(409, "Expired policies cannot be modified; publish a new policy instead.")
        }
        const rawEnd = requireStrictRfc3339(body.notAfter, `Active defense policy ${row.kind} notAfter`)
        assertOptionalFuture(rawEnd, `Active defense policy ${row.kind}`)
        resolveFixtureTargets(realmId, row.kind, row.targetNodeId, row.spec)
        row.notAfter = rawEnd
        row.status = "active"
        row.updatedAt = nowIso()
        row.updatedBy = actor.username
        deps.recordEvent(realmId, row.targetNodeId, "policy-updated", { policyId: row.id, notAfter: rawEnd })
        return toPolicyView(row, canWrite, canReadIdp, deps.resolveProvenance)
      }

      if (method === "POST" && action === "promote-to-block") {
        if (!canRedirect || !canWrite) {
          throw deps.refusal(403, "Promoting to a block requires node-control:write and policies:write permissions.")
        }
        if (row.status === "expired") {
          throw deps.refusal(409, "Expired policies cannot be promoted to a block.")
        }
        if (!ACTIVE_DEFENSE_KINDS.has(row.kind) || !row.targetNodeId) {
          throw deps.refusal(400, "Only node-targeted active-defense policies can be promoted to a block.")
        }
        const reason = String(body.reason ?? "").trim()
        if (!reason) throw deps.refusal(400, "Reason is required.")
        const blocked = deps.blockNode(realmId, row.targetNodeId, reason)
        const ts = nowIso()
        row.status = "deleted"
        row.deletedAt = ts
        row.updatedAt = ts
        row.updatedBy = actor.username
        deps.recordEvent(realmId, row.targetNodeId, "policy-deleted", { policyId: row.id, promoted: true })
        return { blocked, policy: toPolicyView(row, canWrite, canReadIdp, deps.resolveProvenance) }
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
      canOperate: boolean
    }): unknown {
      sweepExpired()
      const { realmId, method, sub, action, query, body, actor, isUserOnly, isAuditorOnly, canOperate } = args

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
        if (!reason) throw deps.refusal(400, "A reason is required.")
        if (targetNodeId === clientNodeId) {
          throw deps.refusal(400, "targetNodeId and clientNodeId must be different nodes.")
        }
        const target = findNode(realmId, targetNodeId)
        const client = findNode(realmId, clientNodeId)
        if (!target || !client) throw deps.refusal(404, "Active target/client node not found in realm.")
        if (
          (isUserOnly || !canOperate) &&
          target.owner.subject !== actor.subject &&
          client.owner.subject !== actor.subject
        ) {
          throw deps.refusal(403, "You may only request temporary access involving a node you own.")
        }
        const notAfter = requireStrictRfc3339(body.notAfter, "JIT grant notAfter")
        assertFutureWithin7d(notAfter, "JIT grant")
        const ts = nowIso()
        const notBefore =
          body.notBefore !== undefined && body.notBefore !== null
            ? requireStrictRfc3339(body.notBefore, "JIT grant notBefore")
            : ts
        const id = nextUuid("9b000000")
        const created: ApiJitGrant = {
          id,
          realmId,
          grantId: `jit-req-${seq}`,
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
          notBefore,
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

      if (!sub) throw deps.refusal(404, "Not found")
      const row = grants.find((g) => g.realmId === realmId && g.id === sub)
      if (!row) throw deps.refusal(404, "JIT grant not found.")

      if (method === "POST" && action === "approve") {
        if (row.status !== "pending") throw deps.refusal(409, "Only pending JIT grants can be approved.")
        if (row.requesterSubject === actor.subject) {
          throw deps.refusal(403, "A requester cannot approve their own JIT access request.")
        }
        const ts = nowIso()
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
        const ts = nowIso()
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
        if (row.requesterSubject === actor.subject) {
          throw deps.refusal(403, "A requester cannot extend their own JIT access grant.")
        }
        const nextEnd = requireStrictRfc3339(body.notAfter, "JIT grant notAfter")
        assertFutureWithin7d(nextEnd, "JIT grant")
        if (Date.parse(nextEnd) <= Date.parse(row.notAfter)) {
          throw deps.refusal(409, "Extended notAfter must be later than the current expiry.")
        }
        row.notAfter = nextEnd
        row.updatedAt = nowIso()
        deps.recordEvent(realmId, row.targetNodeId, "jit-extended", { id: row.id, notAfter: nextEnd })
        return { ...row }
      }

      if (method === "POST" && action === "revoke") {
        if (row.status !== "active") throw deps.refusal(409, "Only active JIT grants can be revoked.")
        const ts = nowIso()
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
    applyIdpCompiledRules(mapping: IdpPolicyMappingView, matchedAnchorIds: string[]) {
      if (mapping.targetKind !== "network-rules") return
      const rulePrefix = `idp-${mapping.id.slice(0, 8).toLowerCase()}-`
      const tmpl = mapping.specTemplate
      const proto = typeof tmpl.proto === "number" ? tmpl.proto : 6
      const rawMin = tmpl.portMin !== undefined ? tmpl.portMin : tmpl.portStart
      const rawMax = tmpl.portMax !== undefined ? tmpl.portMax : tmpl.portEnd
      const portMin = typeof rawMin === "number" ? rawMin : 0
      const portMax = typeof rawMax === "number" ? rawMax : portMin
      const dstPrefix = typeof tmpl.dstPrefix === "string" ? tmpl.dstPrefix.trim() : ""
      const compiledRules = matchedAnchorIds.map((anchorId, i) => ({
        id: `${rulePrefix}${i + 1}`,
        enabled: true,
        action: tmpl.action === "deny" ? "deny" : "allow",
        peerKind: "id",
        peerId: anchorId,
        dstKind: dstPrefix ? "prefix" : "any",
        ...(dstPrefix ? { dstPrefix } : {}),
        proto,
        portMin,
        portMax,
        priority: typeof tmpl.priority === "number" ? tmpl.priority : 100,
      }))
      const ts = nowIso()
      const existing = policies.find(
        (p) =>
          p.realmId === mapping.realmId &&
          p.kind === "rules" &&
          p.targetKey === mapping.targetKey &&
          (p.status === "active" || p.status === "paused"),
      )
      if (existing) {
        if (existing.status === "paused") {
          throw deps.refusal(
            409,
            "Target network rules policy is paused; resume it before compiling.",
          )
        }
        const curRules = Array.isArray(existing.spec.rules) ? (existing.spec.rules as Array<{ id?: unknown }>) : []
        const plan = planFixtureMappingRules({
          mode: "merge",
          origRules: curRules,
          compiledRules,
          rulePrefix,
          defaultDeny: existing.spec.defaultDeny !== false,
          sourceIdpRuleId: existing.sourceIdpRuleId,
          mappingId: mapping.id,
          policyLabel: "network rules policy",
          refusal: deps.refusal,
        })
        if (plan.action === "noop") {
          if (existing.sourceIdpRuleId === mapping.id) {
            existing.sourceIdpRuleId = null
            existing.updatedAt = ts
          }
          return
        }
        if (plan.action === "delete") {
          existing.status = "deleted"
          existing.deletedAt = ts
          existing.updatedAt = ts
          return
        }
        existing.spec = { ...existing.spec, rules: plan.rules }
        if (compiledRules.length === 0 && existing.sourceIdpRuleId === mapping.id) {
          existing.sourceIdpRuleId = null
        }
        existing.updatedAt = ts
        return
      }
      if (compiledRules.length === 0) return
      policies.push({
        id: nextUuid("9a000000"),
        realmId: mapping.realmId,
        kind: "rules",
        name: `IdP mapped network rules`,
        targetKey: mapping.targetKey,
        targetNodeId: null,
        spec: {
          defaultDeny: tmpl.defaultDeny !== false,
          outboundOnly: false,
          rules: compiledRules,
        },
        status: "active",
        notAfter: null,
        publishedAt: ts,
        reached: 6,
        taintsRedacted: false,
        sourceIdpRuleId: mapping.id,
        idpProvenance: [],
        createdBy: "idp-compiler",
        createdAt: ts,
        updatedBy: "idp-compiler",
        updatedAt: ts,
        deletedAt: null,
      })
    },
    removeIdpMappingRules(mapping: IdpPolicyMappingView) {
      if (mapping.targetKind !== "network-rules") return
      const rulePrefix = `idp-${mapping.id.slice(0, 8).toLowerCase()}-`
      const existing = policies.find(
        (p) =>
          p.realmId === mapping.realmId &&
          p.kind === "rules" &&
          p.targetKey === mapping.targetKey &&
          (p.status === "active" || p.status === "paused"),
      )
      if (!existing) return
      if (existing.status === "paused") {
        throw deps.refusal(
          409,
          "Target network rules policy is paused; resume it before deleting this mapping.",
        )
      }
      const curRules = Array.isArray(existing.spec.rules) ? (existing.spec.rules as Array<{ id?: unknown }>) : []
      const plan = planFixtureMappingRules({
        mode: "remove",
        origRules: curRules,
        rulePrefix,
        defaultDeny: existing.spec.defaultDeny !== false,
        sourceIdpRuleId: existing.sourceIdpRuleId,
        mappingId: mapping.id,
        policyLabel: "network rules policy",
        refusal: deps.refusal,
      })
      const ts = nowIso()
      if (plan.action === "noop") {
        if (existing.sourceIdpRuleId === mapping.id) {
          existing.sourceIdpRuleId = null
          existing.updatedAt = ts
        }
        return
      }
      if (plan.action === "delete") {
        existing.status = "deleted"
        existing.deletedAt = ts
        existing.updatedAt = ts
        return
      }
      existing.spec = { ...existing.spec, rules: plan.rules }
      if (existing.sourceIdpRuleId === mapping.id) existing.sourceIdpRuleId = null
      existing.updatedAt = ts
    },
  }
}
