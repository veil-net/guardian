/**
 * In-memory PR 4 backend for Data plane cluster health, buckets, ACLs,
 * WORM/suspect freezes, access simulation, and data operation audit records
 * in the fixture console.
 */
import type { ApiControlAction, ApiNode } from "@/lib/guardian/api-types"
import { ANCHOR_ID } from "@/lib/guardian/control"
import { TAINT } from "@/lib/guardian/taints"
import {
  DATA_OP_MASK,
  MAX_DATA_FREEZE_TTL_MS,
  validateBucketName,
  validateKeyPrefix,
  type ApiDataAcl,
  type ApiDataAclRule,
  type ApiDataAclSpec,
  type ApiDataAuditPage,
  type ApiDataBucket,
  type ApiDataClusterHealth,
  type ApiDataFreeze,
  type ApiDataOp,
  type ApiDataOpKind,
  type ApiDataSimulationResult,
} from "@/lib/guardian/data"
import { DAY, FIXTURE_NOW } from "@/lib/guardian/format"
import type { IdpPolicyMappingView, IdpPolicyProvenance } from "@/lib/guardian/idp"
import { planFixtureMappingRules } from "@/lib/server/fixture-idp"
import { fixturePage } from "@/lib/server/fixture-paging"
import { isRecord } from "@/lib/server/fixture-refusal"

const DATA_OPS = ["get", "put", "delete", "list", "admin"] as const
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

interface StoredBucket {
  id: string
  realmId: string
  name: string
  description: string | null
  lastKeyEpoch: number
  resilienceNote: string | null
  createdAt: string
  updatedAt: string
}

interface StoredAcl {
  id: string
  realmId: string
  bucket: string
  name: string
  status: "active" | "expired" | "deleted"
  spec: ApiDataAclSpec
  sourceIdpRuleId: string | null
  notAfter: string | null
  reached: number
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

interface StoredFreeze {
  id: string
  realmId: string
  bucket: string
  suspect: string
  reason: string
  decoyBucket: string
  status: "active" | "deleted" | "expired"
  notAfter: string | null
  reached: number
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

function redactAcl(
  row: StoredAcl,
  includeTaints: boolean,
  includeIdpProvenance = false,
  resolveProvenance?: (
    realmId: string,
    targetKind: "network-rules" | "data-acl",
    targetKey: string,
    sourceIdpRuleId: string | null,
    spec: unknown
  ) => IdpPolicyProvenance[]
): ApiDataAcl {
  const hasTaints =
    row.spec.residencyTaints.length > 0 ||
    row.spec.rules.some((r) => r.peerKind === "taint")
  const redact = hasTaints && !includeTaints
  const spec: ApiDataAclSpec = redact
    ? {
        ...row.spec,
        residencyTaints: [],
        rules: row.spec.rules.map((r) =>
          r.peerKind === "taint" ? { ...r, taint: undefined } : r
        ),
      }
    : row.spec
  const idpProvenance =
    includeIdpProvenance && resolveProvenance
      ? resolveProvenance(row.realmId, "data-acl", row.bucket, row.sourceIdpRuleId, row.spec)
      : []
  return {
    id: row.id,
    realmId: row.realmId,
    bucket: row.bucket,
    name: row.name,
    status: row.status,
    spec,
    taintsRedacted: redact,
    sourceIdpRuleId: includeIdpProvenance ? row.sourceIdpRuleId : null,
    idpProvenance,
    notAfter: row.notAfter,
    reached: row.reached,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function evaluateDataAccess(input: {
  callerAnchorId: string
  callerRealmPath: string[]
  callerTaints: string[]
  callerQuarantined: boolean
  callerJitGrantIds: string[]
  bucket: string
  key: string
  op: ApiDataOpKind
  acls: ApiDataAclSpec[]
  freezes: StoredFreeze[]
  now: number
}): Omit<ApiDataSimulationResult, "taintsRedacted"> {
  const opBit = DATA_OP_MASK[input.op]
  const taintSet = new Set(input.callerTaints)

  let acl: ApiDataAclSpec | undefined
  let realmDefault: ApiDataAclSpec | undefined
  for (const entry of input.acls) {
    if (entry.bucket && entry.bucket === input.bucket) {
      acl = entry
      break
    }
    if (!entry.bucket) realmDefault = entry
  }
  const activeAcl = acl ?? realmDefault

  let canaryHit = false
  let opsPerSec = 0
  let maxConcurrentStreams = 0
  let requireJitDekWrap = false
  if (activeAcl) {
    opsPerSec = activeAcl.opsPerSec
    maxConcurrentStreams = activeAcl.maxConcurrentStreams
    requireJitDekWrap = activeAcl.requireJitDekWrap
    if (activeAcl.canaryBucket) {
      canaryHit = true
    } else if (input.key) {
      for (const cp of activeAcl.canaryPrefixes) {
        if (
          input.key.startsWith(cp) ||
          (input.op === "list" && cp.startsWith(input.key))
        ) {
          canaryHit = true
          break
        }
      }
    }
  }

  const base = {
    ruleId: "",
    grantId: "",
    redirectBucket: "",
    canaryHit,
    requireJitDekWrap,
    opsPerSec,
    maxConcurrentStreams,
  }

  if (input.callerQuarantined) {
    return { ...base, allowed: false, reason: "quarantined" }
  }

  const writeMask = DATA_OP_MASK.put | DATA_OP_MASK.delete | DATA_OP_MASK.admin
  const readMask = DATA_OP_MASK.get | DATA_OP_MASK.list
  for (const f of input.freezes) {
    if (f.status !== "active") continue
    if (f.notAfter && Date.parse(f.notAfter) <= input.now) continue
    const bucketMatches = !f.bucket || f.bucket === input.bucket
    const suspectMatches = !f.suspect || f.suspect === input.callerAnchorId
    if (!bucketMatches || !suspectMatches) continue
    if ((opBit & writeMask) !== 0) {
      return { ...base, allowed: false, reason: "data_freeze", ruleId: f.id }
    }
    if (
      f.decoyBucket &&
      f.suspect &&
      f.suspect === input.callerAnchorId &&
      (opBit & readMask) !== 0
    ) {
      return {
        ...base,
        allowed: true,
        reason: "decoy_redirect",
        ruleId: f.id,
        redirectBucket: f.decoyBucket,
      }
    }
  }

  if (!activeAcl) {
    return { ...base, allowed: true, reason: "no_acl" }
  }

  let bestPrio = -1
  let bestAction: "allow" | "deny" | null = null
  let bestRuleId = ""
  for (const r of activeAcl.rules) {
    const rMask = r.ops.reduce((m, o) => m | DATA_OP_MASK[o], 0)
    if ((rMask & opBit) === 0) continue
    if (r.keyPrefix && !input.key.startsWith(r.keyPrefix)) continue
    let matches = false
    switch (r.peerKind) {
      case "any":
        matches = true
        break
      case "id":
        matches = r.peerId === input.callerAnchorId
        break
      case "realm":
        matches = Boolean(r.realmId) && input.callerRealmPath.includes(r.realmId!)
        break
      case "taint":
        matches = Boolean(r.taint) && taintSet.has(r.taint!)
        break
    }
    if (!matches) continue
    if (
      bestAction === null ||
      r.priority > bestPrio ||
      (r.priority === bestPrio && r.action === "deny" && bestAction !== "deny")
    ) {
      bestPrio = r.priority
      bestAction = r.action
      bestRuleId = r.id
    }
  }

  const jitGrantId = input.callerJitGrantIds[0] ?? ""
  if (bestAction !== null) {
    if (bestAction === "allow") {
      return {
        ...base,
        allowed: true,
        reason: "acl_allowed",
        ruleId: bestRuleId,
        grantId: jitGrantId,
      }
    }
    return { ...base, allowed: false, reason: "acl_denied", ruleId: bestRuleId }
  }
  if (!activeAcl.defaultDeny) {
    return {
      ...base,
      allowed: true,
      reason: "default_allow",
      grantId: jitGrantId,
    }
  }
  if (jitGrantId) {
    return { ...base, allowed: true, reason: "jit_grant", grantId: jitGrantId }
  }
  return { ...base, allowed: false, reason: "default_deny", ruleId: activeAcl.id }
}

const MAX_DATA_ACL_RULES = 256
const MAX_DATA_RESIDENCY_TAINTS = 32
const MAX_DATA_RESIDENCY_REALMS = 32
const MAX_DATA_CANARY_PREFIXES = 64
const MAX_DATA_ACL_SPEC_BYTES = 96 * 1024
const REALM_ID_RE = /^realm[a-z2-7]{51}[aq]$/

function normalizeAclSpec(
  raw: unknown,
  refusal: (status: number, message: string) => Error,
  isValidAnchor: (v: string) => boolean,
  isValidRealm: (v: string) => boolean
): ApiDataAclSpec {
  if (!isRecord(raw)) throw refusal(400, "ACL spec must be an object.")
  if (new TextEncoder().encode(JSON.stringify(raw)).length > MAX_DATA_ACL_SPEC_BYTES) {
    throw refusal(400, `ACL spec exceeds ${MAX_DATA_ACL_SPEC_BYTES} bytes.`)
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  if (new TextEncoder().encode(id).length > 64) throw refusal(400, "ACL id must be at most 64 bytes.")
  const bucket = typeof raw.bucket === "string" ? raw.bucket.trim() : ""
  if (bucket) {
    const err = validateBucketName(bucket)
    if (err) throw refusal(400, err)
  }
  const rulesRaw = raw.rules === undefined ? [] : raw.rules
  if (!Array.isArray(rulesRaw)) throw refusal(400, "rules must be an array.")
  if (rulesRaw.length > MAX_DATA_ACL_RULES) {
    throw refusal(400, `rules count exceeds ${MAX_DATA_ACL_RULES}.`)
  }
  const rules: ApiDataAclRule[] = rulesRaw.map((item, i) => {
    if (!isRecord(item)) throw refusal(400, `rule ${i} must be an object.`)
    const action = item.action
    if (action !== "allow" && action !== "deny") {
      throw refusal(400, `rule ${i}: action must be allow or deny.`)
    }
    const peerKind = item.peerKind
    if (
      peerKind !== "any" &&
      peerKind !== "id" &&
      peerKind !== "realm" &&
      peerKind !== "taint"
    ) {
      throw refusal(400, `rule ${i}: invalid peerKind.`)
    }
    const peerId = typeof item.peerId === "string" ? item.peerId.trim() : ""
    const realmId = typeof item.realmId === "string" ? item.realmId.trim() : ""
    const taint = typeof item.taint === "string" ? item.taint.trim() : ""
    if (peerKind === "id" && (!isValidAnchor(peerId) || realmId || taint)) {
      throw refusal(400, `rule ${i}: peerKind "id" requires a valid peerId and no realmId/taint.`)
    }
    if (peerKind === "realm" && (!isValidRealm(realmId) || peerId || taint)) {
      throw refusal(400, `rule ${i}: peerKind "realm" requires a valid realmId and no peerId/taint.`)
    }
    if (peerKind === "taint" && (!TAINT.test(taint) || taint.length > 64 || peerId || realmId)) {
      throw refusal(400, `rule ${i}: peerKind "taint" requires a valid taint and no peerId/realmId.`)
    }
    if (peerKind === "any" && (peerId || realmId || taint)) {
      throw refusal(400, `rule ${i}: peerKind "any" must not set peerId, realmId, or taint.`)
    }
    const keyPrefix = typeof item.keyPrefix === "string" ? item.keyPrefix : ""
    const prefixErr = validateKeyPrefix(keyPrefix)
    if (prefixErr) throw refusal(400, prefixErr)
    if (!Array.isArray(item.ops) || item.ops.length === 0) {
      throw refusal(400, `rule ${i}: select at least one operation.`)
    }
    const ops: ApiDataOpKind[] = []
    for (const o of item.ops) {
      if (typeof o !== "string" || !(DATA_OPS as readonly string[]).includes(o)) {
        throw refusal(400, `rule ${i}: unknown operation "${String(o)}".`)
      }
      if (!ops.includes(o as ApiDataOpKind)) ops.push(o as ApiDataOpKind)
    }
    const prio = item.priority === undefined ? 0 : Number(item.priority)
    if (!Number.isInteger(prio) || prio < 0 || prio > 65_535) {
      throw refusal(400, `rule ${i}: priority must be an integer 0..65535.`)
    }
    const out: ApiDataAclRule = {
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `rule-${i + 1}`,
      action,
      peerKind,
      ops,
      priority: prio,
    }
    if (peerKind === "id") out.peerId = peerId
    if (peerKind === "realm") out.realmId = realmId
    if (peerKind === "taint") out.taint = taint
    if (keyPrefix) out.keyPrefix = keyPrefix
    return out
  })
  const strList = (v: unknown, max: number, label: string) => {
    if (v === undefined) return []
    if (!Array.isArray(v)) throw refusal(400, `${label} must be an array.`)
    if (v.length > max) throw refusal(400, `${label} count exceeds ${max}.`)
    return v.map((x) => (typeof x === "string" ? x.trim() : ""))
  }
  const residencyTaints = strList(raw.residencyTaints, MAX_DATA_RESIDENCY_TAINTS, "residencyTaints")
  for (const t of residencyTaints) {
    if (!t || !TAINT.test(t) || t.length > 64) {
      throw refusal(400, "residencyTaints entries must be valid compartment taints.")
    }
  }
  const residencyRealms = strList(raw.residencyRealms, MAX_DATA_RESIDENCY_REALMS, "residencyRealms")
  for (const r of residencyRealms) {
    if (!isValidRealm(r)) {
      throw refusal(400, "residencyRealms entries must be valid RealmIDs.")
    }
  }
  const canaryPrefixes = strList(raw.canaryPrefixes, MAX_DATA_CANARY_PREFIXES, "canaryPrefixes")
  for (const cp of canaryPrefixes) {
    if (!cp) throw refusal(400, "canaryPrefixes entries must not be empty.")
    const err = validateKeyPrefix(cp)
    if (err) throw refusal(400, err)
  }
  const opsPerSec = Number(raw.opsPerSec ?? 0)
  const maxConcurrentStreams = Number(raw.maxConcurrentStreams ?? 0)
  if (!Number.isInteger(opsPerSec) || opsPerSec < 0 || opsPerSec > 1_000_000) {
    throw refusal(400, "opsPerSec must be 0..1000000.")
  }
  if (
    !Number.isInteger(maxConcurrentStreams) ||
    maxConcurrentStreams < 0 ||
    maxConcurrentStreams > 4096
  ) {
    throw refusal(400, "maxConcurrentStreams must be 0..4096.")
  }
  return {
    id,
    bucket,
    defaultDeny: typeof raw.defaultDeny === "boolean" ? raw.defaultDeny : true,
    rules,
    residencyTaints,
    residencyRealms,
    canaryBucket: raw.canaryBucket === true,
    canaryPrefixes,
    requireJitDekWrap: raw.requireJitDekWrap === true,
    opsPerSec,
    maxConcurrentStreams,
  }
}

export function createFixtureData(deps: {
  refusal: (status: number, message: string) => Error
  nodes: () => ApiNode[]
  realmAnchorId: (realmId: string) => string
  realmAnchorIds: () => string[]
  compartmentsOf?: (nodeId: string) => { commissioned: string[]; moved: { taints: string[] } | null }
  resolveProvenance?: (
    realmId: string,
    targetKind: "network-rules" | "data-acl",
    targetKey: string,
    sourceIdpRuleId: string | null,
    spec: unknown
  ) => IdpPolicyProvenance[]
  recordEvent: (
    realmId: string,
    nodeId: string | null,
    action: ApiControlAction,
    details: Record<string, unknown>
  ) => void
}) {
  const iso = (ms: number) => new Date(ms).toISOString()
  const seedAt = FIXTURE_NOW
  let seq = 100
  const nextId = (prefix: string) =>
    `5f1c0a2e-0000-4000-8000-0000000${prefix}${String(++seq).padStart(3, "0")}`

  const nodeByName = (name: string) => deps.nodes().find((n) => n.name === name)
  const isValidFixtureAnchor = (v: string) => ANCHOR_ID.test(v) || deps.nodes().some((n) => n.anchorId === v)
  const isValidFixtureRealm = (v: string) =>
    REALM_ID_RE.test(v) || deps.realmAnchorIds().includes(v)
  const ws01 = nodeByName("ws-ops-01")
  const ws02 = nodeByName("ws-ops-02")
  const ws03 = nodeByName("ws-ops-03")
  const gw2 = nodeByName("gateway-2")
  const rug01 = nodeByName("rugged-01")
  const bench1 = nodeByName("bench-1")

  const buckets: StoredBucket[] = [
    {
      id: "5f1c0a2e-0000-4000-8000-0000000d0001",
      realmId: "office",
      name: "classified-intel",
      description: "Primary analyst object store with canary prefix and JIT key wrap.",
      lastKeyEpoch: 4,
      resilienceNote: "RS(2,1) across site-a and site-b",
      createdAt: iso(seedAt - 45 * DAY),
      updatedAt: iso(seedAt - 2 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000d0002",
      realmId: "office",
      name: "ops-backups",
      description: "Immutable quarterly compliance archives.",
      lastKeyEpoch: 2,
      resilienceNote: "Indefinite WORM hold enabled",
      createdAt: iso(seedAt - 90 * DAY),
      updatedAt: iso(seedAt - 5 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000d0003",
      realmId: "office",
      name: "field-telemetry",
      description: "Unrestricted staging bucket awaiting ACL policy.",
      lastKeyEpoch: 1,
      resilienceNote: null,
      createdAt: iso(seedAt - 14 * DAY),
      updatedAt: iso(seedAt - 14 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000d0004",
      realmId: "office",
      name: "decoy-trap",
      description: "Honeypot decoy bucket for suspect caller read redirects.",
      lastKeyEpoch: 1,
      resilienceNote: "Isolated synthetic fixtures only",
      createdAt: iso(seedAt - 30 * DAY),
      updatedAt: iso(seedAt - 30 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000d0005",
      realmId: "field",
      name: "field-logs",
      description: "Disconnected vehicle uplink log uploads.",
      lastKeyEpoch: 2,
      resilienceNote: "Single-zone local cache",
      createdAt: iso(seedAt - 20 * DAY),
      updatedAt: iso(seedAt - 1 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000d0006",
      realmId: "lab",
      name: "lab-scratch",
      description: "Test bench bucket for integration experiments.",
      lastKeyEpoch: 1,
      resilienceNote: null,
      createdAt: iso(seedAt - 10 * DAY),
      updatedAt: iso(seedAt - 10 * DAY),
    },
  ]

  const acls: StoredAcl[] = [
    {
      id: "5f1c0a2e-0000-4000-8000-0000000da001",
      realmId: "office",
      bucket: "classified-intel",
      name: "classified-intel ACL",
      status: "active",
      spec: {
        id: "acl-classified-intel",
        bucket: "classified-intel",
        defaultDeny: true,
        rules: [
          {
            id: "allow-office-read",
            action: "allow",
            peerKind: "realm",
            realmId: deps.realmAnchorId("office"),
            ops: ["get", "list"],
            priority: 200,
          },
          {
            id: "allow-ops-taint-write",
            action: "allow",
            peerKind: "taint",
            taint: "office",
            keyPrefix: "reports/",
            ops: ["put", "admin"],
            priority: 250,
          },
          {
            id: "deny-delete-all",
            action: "deny",
            peerKind: "any",
            ops: ["delete"],
            priority: 900,
          },
        ],
        residencyTaints: ["office"],
        residencyRealms: [deps.realmAnchorId("office")],
        canaryBucket: false,
        canaryPrefixes: ["canary/"],
        requireJitDekWrap: true,
        opsPerSec: 500,
        maxConcurrentStreams: 64,
      },
      sourceIdpRuleId: null,
      notAfter: null,
      reached: 2,
      publishedAt: iso(seedAt - 2 * DAY),
      createdAt: iso(seedAt - 30 * DAY),
      updatedAt: iso(seedAt - 2 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000da002",
      realmId: "office",
      bucket: "ops-backups",
      name: "ops-backups ACL",
      status: "active",
      spec: {
        id: "acl-ops-backups",
        bucket: "ops-backups",
        defaultDeny: false,
        rules: [
          {
            id: "allow-office-rw",
            action: "allow",
            peerKind: "realm",
            realmId: deps.realmAnchorId("office"),
            ops: ["get", "put", "list"],
            priority: 100,
          },
        ],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
      sourceIdpRuleId: null,
      notAfter: null,
      reached: 2,
      publishedAt: iso(seedAt - 5 * DAY),
      createdAt: iso(seedAt - 60 * DAY),
      updatedAt: iso(seedAt - 5 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000da003",
      realmId: "field",
      bucket: "field-logs",
      name: "field-logs ACL",
      status: "active",
      spec: {
        id: "acl-field-logs",
        bucket: "field-logs",
        defaultDeny: true,
        rules: [
          {
            id: "allow-field-realm",
            action: "allow",
            peerKind: "realm",
            realmId: deps.realmAnchorId("field"),
            ops: ["get", "put", "list"],
            priority: 100,
          },
        ],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 120,
        maxConcurrentStreams: 16,
      },
      sourceIdpRuleId: null,
      notAfter: null,
      reached: 1,
      publishedAt: iso(seedAt - 1 * DAY),
      createdAt: iso(seedAt - 20 * DAY),
      updatedAt: iso(seedAt - 1 * DAY),
    },
  ]

  const freezes: StoredFreeze[] = [
    {
      id: "5f1c0a2e-0000-4000-8000-0000000df001",
      realmId: "office",
      bucket: "ops-backups",
      suspect: "",
      reason: "Quarterly compliance hold",
      decoyBucket: "",
      status: "active",
      notAfter: null,
      reached: 2,
      publishedAt: iso(seedAt - 5 * DAY),
      createdAt: iso(seedAt - 5 * DAY),
      updatedAt: iso(seedAt - 5 * DAY),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000df002",
      realmId: "office",
      bucket: "classified-intel",
      suspect: ws03?.anchorId ?? `anchor1${"s".repeat(52)}`,
      reason: "Anomalous read spike detected on ws-ops-03",
      decoyBucket: "decoy-trap",
      status: "active",
      notAfter: iso(seedAt + 1 * DAY),
      reached: 2,
      publishedAt: iso(seedAt - 4 * 3_600_000),
      createdAt: iso(seedAt - 4 * 3_600_000),
      updatedAt: iso(seedAt - 4 * 3_600_000),
    },
  ]

  const ops: ApiDataOp[] = [
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de001",
      realmId: "office",
      nodeId: ws01?.id ?? null,
      op: "CANARY_HIT",
      outcome: "refused",
      callerAnchorId: ws03?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "classified-intel",
      objectId: "canary/keys-export-2026.tar",
      manifestVersion: "v4",
      shardIndex: 0,
      bytes: 4096,
      latencyMs: 3.4,
      ruleId: "acl-classified-intel",
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 18 * 60_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de002",
      realmId: "office",
      nodeId: ws01?.id ?? null,
      op: "GET",
      outcome: "degraded",
      callerAnchorId: ws03?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "classified-intel",
      objectId: "reports/q3-brief.pdf",
      manifestVersion: "v12",
      shardIndex: 1,
      bytes: 184320,
      latencyMs: 6.1,
      ruleId: "5f1c0a2e-0000-4000-8000-0000000df002",
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 42 * 60_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de003",
      realmId: "office",
      nodeId: ws01?.id ?? null,
      op: "PUT",
      outcome: "ok",
      callerAnchorId: ws01?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "classified-intel",
      objectId: "reports/2026-09-summary.json",
      manifestVersion: "v3",
      shardIndex: 0,
      bytes: 524288,
      latencyMs: 11.2,
      ruleId: "allow-ops-taint-write",
      grantId: "jit-412",
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 2 * 3_600_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de004",
      realmId: "office",
      nodeId: ws02?.id ?? null,
      op: "DELETE",
      outcome: "refused",
      callerAnchorId: gw2?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "ops-backups",
      objectId: "fy26/q2-snapshot.zst",
      manifestVersion: "v1",
      shardIndex: null,
      bytes: 0,
      latencyMs: 0.9,
      ruleId: "5f1c0a2e-0000-4000-8000-0000000df001",
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 3 * 3_600_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de005",
      realmId: "office",
      nodeId: ws02?.id ?? null,
      op: "SHARD_REPAIR",
      outcome: "ok",
      callerAnchorId: ws02?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "ops-backups",
      objectId: "fy26/q3-snapshot.zst",
      manifestVersion: "v2",
      shardIndex: 2,
      bytes: 16_777_216,
      latencyMs: 48.5,
      ruleId: null,
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 5 * 3_600_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de006",
      realmId: "office",
      nodeId: gw2?.id ?? null,
      op: "LIST",
      outcome: "ok",
      callerAnchorId: gw2?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "field-telemetry",
      objectId: "2026-09/",
      manifestVersion: null,
      shardIndex: null,
      bytes: 8192,
      latencyMs: 2.3,
      ruleId: null,
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 6 * 3_600_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de007",
      realmId: "office",
      nodeId: ws01?.id ?? null,
      op: "KEY_ROTATE",
      outcome: "ok",
      callerAnchorId: ws01?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("office"),
      bucket: "classified-intel",
      objectId: null,
      manifestVersion: "epoch-4",
      shardIndex: null,
      bytes: 0,
      latencyMs: 142.0,
      ruleId: null,
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 12 * 3_600_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de008",
      realmId: "field",
      nodeId: rug01?.id ?? null,
      op: "BITROT_DETECTED",
      outcome: "corrupt",
      callerAnchorId: rug01?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("field"),
      bucket: "field-logs",
      objectId: "uplink/2026-09-22.log.enc",
      manifestVersion: "v1",
      shardIndex: 0,
      bytes: 65536,
      latencyMs: 7.8,
      ruleId: null,
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 7 * 3_600_000),
    },
    {
      id: "5f1c0a2e-0000-4000-8000-0000000de009",
      realmId: "lab",
      nodeId: bench1?.id ?? null,
      op: "PUT",
      outcome: "ok",
      callerAnchorId: bench1?.anchorId ?? null,
      callerRealmPath: deps.realmAnchorId("lab"),
      bucket: "lab-scratch",
      objectId: "fixtures/smoke.bin",
      manifestVersion: "v1",
      shardIndex: 0,
      bytes: 131072,
      latencyMs: 4.9,
      ruleId: null,
      grantId: null,
      pqcSuite: "ML-KEM-1024/ML-DSA-87",
      observedAt: iso(seedAt - 4 * 3_600_000),
    },
  ]

  function sweepExpired(realmId: string) {
    const now = FIXTURE_NOW
    for (const f of freezes) {
      if (f.realmId === realmId && f.status === "active" && f.notAfter && Date.parse(f.notAfter) <= now) {
        f.status = "expired"
      }
    }
    for (const a of acls) {
      if (a.realmId === realmId && a.status === "active" && a.notAfter && Date.parse(a.notAfter) <= now) {
        a.status = "expired"
      }
    }
  }

  const NODE_METRICS: Record<
    string,
    {
      online: boolean
      lastSeenOffsetMs: number
      storedBytes: number
      availableBytes: number
      maxBytes: number
      diskFreeBytes: number
      diskTotalBytes: number
      objects: number
      shards: number
      buckets: number
      activeStreams: number
    }
  > = {
    "ws-ops-01": {
      online: true,
      lastSeenOffsetMs: 12_000,
      storedBytes: 318_420_000,
      availableBytes: 536_552_492_000,
      maxBytes: 536_870_912_000,
      diskFreeBytes: 680_000_000_000,
      diskTotalBytes: 1_000_000_000_000,
      objects: 3120,
      shards: 9360,
      buckets: 4,
      activeStreams: 6,
    },
    "ws-ops-02": {
      online: true,
      lastSeenOffsetMs: 28_000,
      storedBytes: 284_730_000,
      availableBytes: 214_463_634_800,
      maxBytes: 214_748_364_800,
      diskFreeBytes: 520_000_000_000,
      diskTotalBytes: 750_000_000_000,
      objects: 2810,
      shards: 8430,
      buckets: 4,
      activeStreams: 5,
    },
    "rugged-01": {
      online: false,
      lastSeenOffsetMs: 4 * 3_600_000,
      storedBytes: 39_000_000,
      availableBytes: 107_335_182_400,
      maxBytes: 107_374_182_400,
      diskFreeBytes: 220_000_000_000,
      diskTotalBytes: 250_000_000_000,
      objects: 490,
      shards: 1470,
      buckets: 1,
      activeStreams: 0,
    },
  }

  function clusterHealth(
    realmIds: string[] | null,
    operatedRealmIds: ReadonlySet<string> | "all" = "all"
  ): ApiDataClusterHealth {
    const inScope = (r: string) => realmIds === null || realmIds.includes(r)
    const canSeeTaints = (r: string) => operatedRealmIds === "all" || operatedRealmIds.has(r)
    const dataNodesList = deps
      .nodes()
      .filter((n) => n.status === "active" && n.dataNode && inScope(n.realmId))
      .map((n) => {
        const m = NODE_METRICS[n.name] ?? {
          online: true,
          lastSeenOffsetMs: 30_000,
          storedBytes: 0,
          availableBytes: 107_374_182_400,
          maxBytes: 107_374_182_400,
          diskFreeBytes: 200_000_000_000,
          diskTotalBytes: 250_000_000_000,
          objects: 0,
          shards: 0,
          buckets: 0,
          activeStreams: 0,
        }
        const canSee = canSeeTaints(n.realmId)
        const rawComp = canSee && deps.compartmentsOf ? deps.compartmentsOf(n.id) : null
        const resolvedTaints = rawComp
          ? rawComp.moved
            ? rawComp.moved.taints
            : rawComp.commissioned
          : []
        const redacted = !canSee
        return {
          id: n.id,
          realmId: n.realmId,
          name: n.name,
          anchorId: n.anchorId,
          role: n.role,
          dataNode: true,
          dataZone: n.dataZone ?? null,
          dataS3Endpoint: n.dataS3Endpoint ?? null,
          dataMaxSize: n.dataMaxSize ?? null,
          address: n.address ?? null,
          overlayIpv6: n.overlayIpv6 ?? null,
          hasSavedS3Credentials: n.hasSavedS3Credentials ?? false,
          dataS3AccessKeyId: n.dataS3AccessKeyId ?? null,
          status: n.status,
          online: m.online,
          lastSeen: iso(FIXTURE_NOW - m.lastSeenOffsetMs),
          compartments: redacted ? [] : [...resolvedTaints],
          compartmentsRedacted: redacted,
          storedBytes: m.storedBytes,
          availableBytes: m.availableBytes,
          maxBytes: m.maxBytes,
          diskFreeBytes: m.diskFreeBytes,
          diskTotalBytes: m.diskTotalBytes,
          objects: m.objects,
          shards: m.shards,
          buckets: m.buckets,
          activeStreams: m.activeStreams,
        }
      })
    const zoneCounts = new Map<string, number>()
    for (const n of dataNodesList) {
      const z = n.dataZone || "unassigned"
      zoneCounts.set(z, (zoneCounts.get(z) ?? 0) + 1)
    }
    const scopedBuckets = buckets.filter((b) => inScope(b.realmId))
    const scopedFreezes = freezes.filter((f) => f.status === "active" && inScope(f.realmId))
    const wormSet = new Set(
      scopedFreezes.filter((f) => Boolean(f.bucket) && !f.suspect).map((f) => `${f.realmId}:${f.bucket}`)
    )
    const cutoff = FIXTURE_NOW - DAY
    const recentOps = ops.filter((o) => inScope(o.realmId) && Date.parse(o.observedAt) >= cutoff)
    return {
      prometheus: "ok",
      dataNodes: dataNodesList.length,
      zones: [...zoneCounts.entries()]
        .map(([zone, count]) => ({ zone, count }))
        .sort((a, b) => a.zone.localeCompare(b.zone)),
      nodes: dataNodesList,
      metrics: {
        opsTotal: 4280 + recentOps.length,
        readBytesTotal: 1_820_400_000,
        writtenBytesTotal: 642_150_000,
        refusedTotal: 14,
        repairsTotal: 3,
        bitrotTotal: recentOps.filter((o) => o.op === "BITROT_DETECTED").length,
        canaryHitsTotal: recentOps.filter((o) => o.op === "CANARY_HIT").length,
        buckets: scopedBuckets.length,
        objects: 1284 * scopedBuckets.length,
        shards: 3852 * scopedBuckets.length,
        storedBytes: 642_150_000,
        maxBytes: 644_245_094_400,
        availableBytes: 536_258_512_000,
        diskFreeBytes: 1_420_000_000_000,
        diskTotalBytes: 2_000_000_000_000,
        activeStreams: dataNodesList.length * 4,
      },
      activeFreezes: scopedFreezes.length,
      wormBuckets: wormSet.size,
      buckets: scopedBuckets.length,
      events24h: {
        ops: recentOps.length,
        refused: recentOps.filter((o) => o.outcome === "refused").length,
        canaryHits: recentOps.filter((o) => o.op === "CANARY_HIT").length,
        bitrot: recentOps.filter((o) => o.op === "BITROT_DETECTED").length,
        repairs: recentOps.filter((o) => o.op === "SHARD_REPAIR").length,
      },
    }
  }

  function bucketViews(realmId: string): ApiDataBucket[] {
    sweepExpired(realmId)
    const cutoff = FIXTURE_NOW - DAY
    return buckets
      .filter((b) => b.realmId === realmId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((b) => {
        const acl =
          acls.find((a) => a.realmId === realmId && a.bucket === b.name && a.status === "active") ??
          acls.find((a) => a.realmId === realmId && a.bucket === "" && a.status === "active")
        const bFreezes = freezes.filter(
          (f) => f.realmId === realmId && (!f.bucket || f.bucket === b.name) && f.status === "active"
        )
        const bOps = ops.filter(
          (o) => o.realmId === realmId && o.bucket === b.name && Date.parse(o.observedAt) >= cutoff
        )
        return {
          ...b,
          ops24h: bOps.length,
          refused24h: bOps.filter((o) => o.outcome === "refused").length,
          hasAcl: Boolean(acl),
          aclDefaultDeny: acl ? acl.spec.defaultDeny : null,
          canaryEnabled: Boolean(
            acl && (acl.spec.canaryBucket || acl.spec.canaryPrefixes.length > 0)
          ),
          wormLocked: bFreezes.some((f) => !f.suspect),
          activeFreezes: bFreezes.length,
        }
      })
  }

  function queryAudit(
    realmIds: string[] | null,
    query: URLSearchParams,
    ownedNodeIds: Set<string> | null
  ): ApiDataAuditPage {
    const bucket = query.get("bucket")?.trim() || ""
    const op = query.get("op")?.trim().toUpperCase() || ""
    const outcome = query.get("outcome")?.trim().toLowerCase() || ""
    const nodeId = query.get("nodeId")?.trim() || ""
    const callerAnchorId = query.get("callerAnchorId")?.trim() || ""

    if (ownedNodeIds !== null && (ownedNodeIds.size === 0 || (nodeId && !ownedNodeIds.has(nodeId)))) {
      return { items: [], nextCursor: null }
    }

    const rows = ops.filter((o) => {
      if (realmIds !== null && !realmIds.includes(o.realmId)) return false
      if (ownedNodeIds !== null && (o.nodeId === null || !ownedNodeIds.has(o.nodeId))) {
        return false
      }
      if (bucket && o.bucket !== bucket) return false
      if (op && o.op.toUpperCase() !== op) return false
      if (outcome && o.outcome.toLowerCase() !== outcome) return false
      if (nodeId && o.nodeId !== nodeId) return false
      if (callerAnchorId && o.callerAnchorId !== callerAnchorId) return false
      return true
    })
    const page = fixturePage(rows, query, {
      atKey: "observedAt",
      toInclusive: true,
      defaultLimit: 50,
      maxLimit: 200,
      strictCursor: true,
      onInvalidCursor: (message) => deps.refusal(400, message),
    })
    return { items: page.items, nextCursor: page.next }
  }

  function applyIdpCompiledAcl(mapping: IdpPolicyMappingView, matchedAnchorIds: string[]) {
    if (mapping.targetKind !== "data-acl") return
    const rulePrefix = `idp-${mapping.id.slice(0, 8).toLowerCase()}-`
    const tmpl = mapping.specTemplate
    const compiledRules: ApiDataAclRule[] = matchedAnchorIds.map((anchorId, i) => ({
      id: `${rulePrefix}${i + 1}`,
      action: tmpl.action === "deny" ? "deny" : "allow",
      peerKind: "id",
      peerId: anchorId,
      ...(typeof tmpl.keyPrefix === "string" && tmpl.keyPrefix ? { keyPrefix: tmpl.keyPrefix } : {}),
      ops: Array.isArray(tmpl.ops) ? (tmpl.ops as ApiDataOpKind[]) : ["get", "list"],
      priority: typeof tmpl.priority === "number" ? tmpl.priority : 100,
    }))
    const now = iso(FIXTURE_NOW)
    const existing = acls.find(
      (a) => a.realmId === mapping.realmId && a.bucket === mapping.targetKey && a.status === "active"
    )
    if (existing) {
      const plan = planFixtureMappingRules({
        mode: "merge",
        origRules: existing.spec.rules,
        compiledRules,
        rulePrefix,
        defaultDeny: existing.spec.defaultDeny !== false,
        sourceIdpRuleId: existing.sourceIdpRuleId,
        mappingId: mapping.id,
        policyLabel: "data ACL",
        refusal: deps.refusal,
      })
      if (plan.action === "noop") {
        if (existing.sourceIdpRuleId === mapping.id) {
          existing.sourceIdpRuleId = null
          existing.updatedAt = now
        }
        return
      }
      if (plan.action === "delete") {
        existing.status = "deleted"
        existing.updatedAt = now
        return
      }
      existing.spec = { ...existing.spec, rules: plan.rules }
      if (compiledRules.length === 0 && existing.sourceIdpRuleId === mapping.id) {
        existing.sourceIdpRuleId = null
      }
      existing.updatedAt = now
      return
    }
    if (compiledRules.length === 0) return
    acls.push({
      id: nextId("da"),
      realmId: mapping.realmId,
      bucket: mapping.targetKey,
      name: `${mapping.targetKey || "default"} ACL`,
      status: "active",
      spec: {
        id: `acl-${mapping.targetKey || "default"}`,
        bucket: mapping.targetKey,
        defaultDeny: tmpl.defaultDeny !== false,
        rules: compiledRules,
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: tmpl.requireJitDekWrap === true,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
      sourceIdpRuleId: mapping.id,
      notAfter: null,
      reached: deps.nodes().filter((n) => n.realmId === mapping.realmId && n.dataNode && n.status === "active").length,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    })
  }

  function removeIdpMappingAcl(mapping: IdpPolicyMappingView) {
    if (mapping.targetKind !== "data-acl") return
    const rulePrefix = `idp-${mapping.id.slice(0, 8).toLowerCase()}-`
    const existing = acls.find(
      (a) => a.realmId === mapping.realmId && a.bucket === mapping.targetKey && a.status === "active"
    )
    if (!existing) return
    const plan = planFixtureMappingRules({
      mode: "remove",
      origRules: existing.spec.rules,
      rulePrefix,
      defaultDeny: existing.spec.defaultDeny !== false,
      sourceIdpRuleId: existing.sourceIdpRuleId,
      mappingId: mapping.id,
      policyLabel: "data ACL",
      refusal: deps.refusal,
    })
    const now = iso(FIXTURE_NOW)
    if (plan.action === "noop") {
      if (existing.sourceIdpRuleId === mapping.id) {
        existing.sourceIdpRuleId = null
        existing.updatedAt = now
      }
      return
    }
    if (plan.action === "delete") {
      existing.status = "deleted"
      existing.updatedAt = now
      return
    }
    existing.spec = { ...existing.spec, rules: plan.rules }
    if (existing.sourceIdpRuleId === mapping.id) existing.sourceIdpRuleId = null
    existing.updatedAt = now
  }

  return {
    clusterHealth,
    bucketViews,
    queryAudit,
    applyIdpCompiledAcl,
    removeIdpMappingAcl,
    handleRealmData(ctx: {
      realmId: string
      method: string
      sub: string | undefined
      itemId: string | undefined
      query: URLSearchParams
      body: Record<string, unknown>
      canWrite: boolean
      canDecoy: boolean
      canReadIdp?: boolean
      canReadCompartments?: boolean
      ownedNodeIds: Set<string> | null
    }): unknown {
      const { realmId, method, sub, itemId, query, body, canWrite, canDecoy, canReadIdp = false, canReadCompartments = false } = ctx

      if (sub === "cluster" && method === "GET") {
        return clusterHealth([realmId], canReadCompartments ? new Set([realmId]) : new Set())
      }
      if (sub === "audit" && method === "GET") {
        return queryAudit([realmId], query, ctx.ownedNodeIds)
      }

      // --- buckets ---------------------------------------------------------
      if (sub === "buckets") {
        if (method === "GET" && !itemId) return bucketViews(realmId)
        if (method === "POST" && !itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const name = typeof body.name === "string" ? body.name.trim() : ""
          const err = validateBucketName(name)
          if (err) throw deps.refusal(400, err)
          if (buckets.some((b) => b.realmId === realmId && b.name === name)) {
            throw deps.refusal(409, `Bucket ${name} is already registered in this realm.`)
          }
          const now = iso(FIXTURE_NOW)
          const made: StoredBucket = {
            id: nextId("db"),
            realmId,
            name,
            description: typeof body.description === "string" ? body.description.trim() || null : null,
            lastKeyEpoch: 1,
            resilienceNote:
              typeof body.resilienceNote === "string" ? body.resilienceNote.trim() || null : null,
            createdAt: now,
            updatedAt: now,
          }
          buckets.push(made)
          deps.recordEvent(realmId, null, "data-bucket-registered", { bucket: name })
          return bucketViews(realmId).find((b) => b.id === made.id)!
        }
        if (method === "PUT" && itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const row = buckets.find((b) => b.realmId === realmId && b.id === itemId)
          if (!row) throw deps.refusal(404, "Bucket not found.")
          if (body.description !== undefined) {
            row.description = typeof body.description === "string" ? body.description.trim() || null : null
          }
          if (body.resilienceNote !== undefined) {
            row.resilienceNote =
              typeof body.resilienceNote === "string" ? body.resilienceNote.trim() || null : null
          }
          row.updatedAt = iso(FIXTURE_NOW)
          deps.recordEvent(realmId, null, "data-bucket-updated", { bucket: row.name })
          return bucketViews(realmId).find((b) => b.id === row.id)!
        }
        if (method === "DELETE" && itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const idx = buckets.findIndex((b) => b.realmId === realmId && b.id === itemId)
          if (idx === -1) throw deps.refusal(404, "Bucket not found.")
          const target = buckets[idx]
          buckets.splice(idx, 1)
          deps.recordEvent(realmId, null, "data-bucket-deleted", { bucket: target.name })
          return { id: itemId, deleted: true as const }
        }
      }

      // --- ACLs ------------------------------------------------------------
      if (sub === "acls") {
        sweepExpired(realmId)
        if (method === "GET" && !itemId) {
          return acls
            .filter((a) => a.realmId === realmId && a.status === "active")
            .map((a) => redactAcl(a, canWrite, canReadIdp, deps.resolveProvenance))
        }
        if (method === "POST" && itemId === "simulate") {
          const callerAnchorId = typeof body.callerAnchorId === "string" ? body.callerAnchorId.trim() : ""
          if (!isValidFixtureAnchor(callerAnchorId)) {
            throw deps.refusal(400, "callerAnchorId must be a valid AnchorID.")
          }
          const bucket = typeof body.bucket === "string" ? body.bucket.trim() : ""
          const bErr = validateBucketName(bucket)
          if (bErr) throw deps.refusal(400, bErr)
          const op = String(body.op ?? "").toLowerCase() as ApiDataOpKind
          if (!(DATA_OPS as readonly string[]).includes(op)) {
            throw deps.refusal(400, "op must be one of get, put, delete, list, admin.")
          }
          const key = typeof body.key === "string" ? body.key : ""
          const kErr = validateKeyPrefix(key)
          if (kErr) throw deps.refusal(400, kErr)

          sweepExpired(realmId)
          const liveSpecs = acls
            .filter((a) => a.realmId === realmId && a.status === "active")
            .map((a) => a.spec)
          const effectiveAcls = [...liveSpecs]
          if (body.draftSpec !== undefined) {
            const draft = normalizeAclSpec(body.draftSpec, deps.refusal, isValidFixtureAnchor, isValidFixtureRealm)
            const replaced = effectiveAcls.findIndex((s) => s.bucket === draft.bucket)
            if (replaced >= 0) effectiveAcls[replaced] = draft
            else effectiveAcls.push(draft)
          }
          const effectiveAcl =
            effectiveAcls.find((s) => s.bucket === bucket) ??
            effectiveAcls.find((s) => s.bucket === "")
          const hasTaints = Boolean(
            effectiveAcl &&
              (effectiveAcl.residencyTaints.length > 0 ||
                effectiveAcl.rules.some((r) => r.peerKind === "taint"))
          )
          const callerTaints = Array.isArray(body.callerTaints)
            ? body.callerTaints.map(String).filter(Boolean)
            : []
          if (!canWrite && (hasTaints || callerTaints.length > 0)) {
            throw deps.refusal(
              403,
              "Simulating taint-bearing data ACLs requires data-nodes:write operator access."
            )
          }
          const sim = evaluateDataAccess({
            callerAnchorId,
            callerRealmPath: Array.isArray(body.callerRealmPath)
              ? body.callerRealmPath.map(String)
              : [],
            callerTaints,
            callerQuarantined: body.callerQuarantined === true,
            callerJitGrantIds: Array.isArray(body.callerJitGrantIds)
              ? body.callerJitGrantIds.map(String).filter(Boolean)
              : [],
            bucket,
            key,
            op,
            acls: effectiveAcls,
            freezes: freezes.filter((f) => f.realmId === realmId),
            now: FIXTURE_NOW,
          })
          return { ...sim, taintsRedacted: false }
        }
        const parseAclNotAfter = (raw: unknown): string | null => {
          if (raw === null || raw === undefined || raw === "") return null
          if (typeof raw !== "string" || !RFC3339.test(raw)) {
            throw deps.refusal(400, "notAfter must be an RFC3339 timestamp.")
          }
          if (Date.parse(raw) <= FIXTURE_NOW) {
            throw deps.refusal(400, "notAfter must be in the future.")
          }
          return raw
        }
        if (method === "GET" && itemId) {
          const row = acls.find((a) => a.realmId === realmId && a.id === itemId && a.status === "active")
          if (!row) throw deps.refusal(404, "ACL not found.")
          return redactAcl(row, canWrite, canReadIdp, deps.resolveProvenance)
        }
        if (method === "POST" && !itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const spec = normalizeAclSpec(body.spec, deps.refusal, isValidFixtureAnchor, isValidFixtureRealm)
          if (acls.some((a) => a.realmId === realmId && a.bucket === spec.bucket && a.status === "active")) {
            throw deps.refusal(409, `An ACL already exists for bucket ${spec.bucket || "(default)"}.`)
          }
          const notAfter = parseAclNotAfter(body.notAfter)
          const now = iso(FIXTURE_NOW)
          const made: StoredAcl = {
            id: nextId("da"),
            realmId,
            bucket: spec.bucket,
            name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : `${spec.bucket || "default"} ACL`,
            status: "active",
            spec,
            sourceIdpRuleId: null,
            notAfter,
            reached: deps.nodes().filter((n) => n.realmId === realmId && n.dataNode && n.status === "active").length,
            publishedAt: now,
            createdAt: now,
            updatedAt: now,
          }
          acls.push(made)
          deps.recordEvent(realmId, null, "data-acl-published", {
            bucket: spec.bucket,
            rules: spec.rules.length,
          })
          return redactAcl(made, true, canReadIdp, deps.resolveProvenance)
        }
        if (method === "PUT" && itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const row = acls.find((a) => a.realmId === realmId && a.id === itemId && a.status === "active")
          if (!row) throw deps.refusal(404, "ACL not found.")
          if (body.spec !== undefined) {
            const nextSpec = normalizeAclSpec(body.spec, deps.refusal, isValidFixtureAnchor, isValidFixtureRealm)
            if (nextSpec.bucket !== row.bucket) {
              throw deps.refusal(
                400,
                "Cannot change the target bucket of an existing data ACL; delete and create a new one."
              )
            }
            if (
              row.sourceIdpRuleId &&
              !nextSpec.rules.some(
                (r) =>
                  typeof r.id === "string" &&
                  r.id.startsWith(`idp-${row.sourceIdpRuleId!.slice(0, 8).toLowerCase()}-`),
              )
            ) {
              row.sourceIdpRuleId = null
            }
            row.spec = nextSpec
          }
          if (typeof body.name === "string" && body.name.trim()) row.name = body.name.trim()
          if (body.notAfter !== undefined) {
            row.notAfter = parseAclNotAfter(body.notAfter)
          }
          row.updatedAt = iso(FIXTURE_NOW)
          deps.recordEvent(realmId, null, "data-acl-published", {
            bucket: row.bucket,
            rules: row.spec.rules.length,
          })
          return redactAcl(row, true, canReadIdp, deps.resolveProvenance)
        }
        if (method === "DELETE" && itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const row = acls.find((a) => a.realmId === realmId && a.id === itemId && a.status === "active")
          if (!row) throw deps.refusal(404, "ACL not found.")
          row.status = "deleted"
          row.updatedAt = iso(FIXTURE_NOW)
          deps.recordEvent(realmId, null, "data-acl-deleted", { bucket: row.bucket })
          return { id: itemId, status: "deleted" as const, reached: row.reached }
        }
      }

      // --- freezes ---------------------------------------------------------
      if (sub === "freezes") {
        sweepExpired(realmId)
        if (method === "GET" && !itemId) {
          return freezes.filter((f) => f.realmId === realmId && f.status === "active") as ApiDataFreeze[]
        }
        if (method === "POST" && !itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const bucket = typeof body.bucket === "string" ? body.bucket.trim() : ""
          if (bucket) {
            const err = validateBucketName(bucket)
            if (err) throw deps.refusal(400, err)
          }
          const suspect = typeof body.suspect === "string" ? body.suspect.trim() : ""
          if (suspect && !isValidFixtureAnchor(suspect)) {
            throw deps.refusal(400, "suspect must be a valid AnchorID.")
          }
          if (!bucket && !suspect) {
            throw deps.refusal(400, "Specify a bucket, a suspect AnchorID, or both.")
          }
          const decoyBucket = typeof body.decoyBucket === "string" ? body.decoyBucket.trim() : ""
          if (decoyBucket) {
            if (!canDecoy) {
              throw deps.refusal(403, "Decoy bucket redirection requires admin access (node-control:write).")
            }
            if (!bucket) {
              throw deps.refusal(400, "decoyBucket requires a target bucket.")
            }
            if (!suspect) {
              throw deps.refusal(400, "decoyBucket requires a suspect AnchorID.")
            }
            const err = validateBucketName(decoyBucket)
            if (err) throw deps.refusal(400, err)
            if (decoyBucket === bucket) {
              throw deps.refusal(400, "decoyBucket must differ from the frozen bucket.")
            }
          }
          if (
            freezes.some(
              (f) =>
                f.realmId === realmId &&
                f.status === "active" &&
                f.bucket === bucket &&
                f.suspect === suspect
            )
          ) {
            throw deps.refusal(409, "An active data freeze already exists for this target.")
          }
          const reason = typeof body.reason === "string" ? body.reason.trim() : ""
          if (new TextEncoder().encode(reason).length > 256) {
            throw deps.refusal(400, "Reason must be at most 256 UTF-8 bytes.")
          }

          const rawNotAfter = body.notAfter
          let notAfter: string | null = null
          if (rawNotAfter === null || rawNotAfter === undefined || rawNotAfter === "") {
            // Decision 4A: indefinite hold only for whole-bucket WORM locks.
            if (suspect || decoyBucket) {
              throw deps.refusal(400, "Suspect and decoy freezes require a bounded expiry (max 7 days).")
            }
            notAfter = null
          } else {
            if (typeof rawNotAfter !== "string" || !RFC3339.test(rawNotAfter)) {
              throw deps.refusal(400, "notAfter must be an RFC3339 timestamp.")
            }
            const expMs = Date.parse(rawNotAfter)
            const nowMs = FIXTURE_NOW
            if (expMs <= nowMs) throw deps.refusal(400, "notAfter must be in the future.")
            if ((suspect || decoyBucket) && expMs - nowMs > MAX_DATA_FREEZE_TTL_MS) {
              throw deps.refusal(400, "Suspect and decoy freezes must expire within 7 days.")
            }
            notAfter = rawNotAfter
          }
          const now = iso(FIXTURE_NOW)
          const made: StoredFreeze = {
            id: nextId("df"),
            realmId,
            bucket,
            suspect,
            reason,
            decoyBucket,
            status: "active",
            notAfter,
            reached: deps.nodes().filter((n) => n.realmId === realmId && n.dataNode && n.status === "active").length,
            publishedAt: now,
            createdAt: now,
            updatedAt: now,
          }
          freezes.unshift(made)
          deps.recordEvent(realmId, null, "data-freeze-published", {
            bucket,
            suspect: suspect || undefined,
            decoyBucket: decoyBucket || undefined,
            indefinite: notAfter === null,
          })
          return made
        }
        if (method === "DELETE" && itemId) {
          if (!canWrite) throw deps.refusal(403, "Operator access required.")
          const row = freezes.find((f) => f.realmId === realmId && f.id === itemId && f.status === "active")
          if (!row) throw deps.refusal(404, "Data freeze not found.")
          if (row.decoyBucket && !canDecoy) {
            throw deps.refusal(403, "Lifting a decoy-redirect freeze requires admin access (node-control:write).")
          }
          row.status = "deleted"
          row.updatedAt = iso(FIXTURE_NOW)
          deps.recordEvent(realmId, null, "data-freeze-deleted", {
            bucket: row.bucket,
            suspect: row.suspect || undefined,
          })
          return { id: itemId, status: "deleted" as const, reached: row.reached }
        }
      }

      throw deps.refusal(404, `No fixture for ${method} /realms/${realmId}/data/${sub ?? ""}.`)
    },
  }
}
