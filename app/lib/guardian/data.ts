/**
 * Client-side types, validation helpers, CLI command snippets, and fetch
 * wrappers for the Anchor v2 Data plane (`/data/*` and `/realms/:id/data/*`).
 */
import type { ApiPolicyStatus } from "@/lib/guardian/api-types"

export const MAX_DATA_BUCKET_LEN = 63
export const MAX_DATA_KEY_BYTES = 1024
export const MAX_DATA_FREEZE_TTL_MS = 7 * 86_400_000

export const DATA_OPS = ["get", "put", "delete", "list", "admin"] as const
export type ApiDataOpKind = (typeof DATA_OPS)[number]

export const DATA_OP_MASK: Record<ApiDataOpKind, number> = {
  get: 1 << 0,
  put: 1 << 1,
  delete: 1 << 2,
  list: 1 << 3,
  admin: 1 << 4,
}

export const DATA_OP_LABELS: Record<ApiDataOpKind, string> = {
  get: "Read (get)",
  put: "Write (put)",
  delete: "Delete",
  list: "List",
  admin: "Admin / key wrap",
}

export const DATA_AUDIT_OPS = [
  "GET",
  "PUT",
  "DELETE",
  "LIST",
  "CREATE_BUCKET",
  "ACL_CHANGE",
  "KEY_ROTATE",
  "SHARD_REPAIR",
  "BITROT_DETECTED",
  "CANARY_HIT",
  "AUTH_REFUSED",
] as const

export const DATA_AUDIT_OUTCOMES = [
  "ok",
  "refused",
  "degraded",
  "corrupt",
] as const

export type ApiDataAclRuleAction = "allow" | "deny"
export type ApiDataAclPeerKind = "any" | "id" | "realm" | "taint"

export interface ApiDataAclRule {
  id: string
  action: ApiDataAclRuleAction
  peerKind: ApiDataAclPeerKind
  peerId?: string
  realmId?: string
  taint?: string
  keyPrefix?: string
  ops: ApiDataOpKind[]
  priority: number
}

export interface ApiDataAclSpec {
  id: string
  bucket: string
  defaultDeny: boolean
  rules: ApiDataAclRule[]
  residencyTaints: string[]
  residencyRealms: string[]
  canaryBucket: boolean
  canaryPrefixes: string[]
  requireJitDekWrap: boolean
  opsPerSec: number
  maxConcurrentStreams: number
}

export interface ApiDataAcl {
  id: string
  realmId: string
  bucket: string
  name: string
  status: ApiPolicyStatus
  spec: ApiDataAclSpec
  taintsRedacted: boolean
  notAfter: string | null
  reached: number
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ApiDataFreeze {
  id: string
  realmId: string
  bucket: string
  suspect: string
  reason: string
  decoyBucket: string
  status: ApiPolicyStatus
  notAfter: string | null
  reached: number
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ApiDataBucket {
  id: string
  realmId: string
  name: string
  description: string | null
  lastKeyEpoch: number
  resilienceNote: string | null
  ops24h: number
  refused24h: number
  hasAcl: boolean
  aclDefaultDeny: boolean | null
  canaryEnabled: boolean
  wormLocked: boolean
  activeFreezes: number
  createdAt: string
  updatedAt: string
}

export interface ApiDataClusterNode {
  id: string
  realmId: string
  name: string
  anchorId: string
  role: string
  dataNode: boolean
  dataZone: string | null
  dataS3Endpoint: string | null
  status: string
}

export interface ApiDataClusterHealth {
  prometheus: "ok" | "down" | "none"
  dataNodes: number
  zones: { zone: string; count: number }[]
  nodes: ApiDataClusterNode[]
  metrics: {
    opsTotal: number | null
    readBytesTotal: number | null
    writtenBytesTotal: number | null
    refusedTotal: number | null
    repairsTotal: number | null
    bitrotTotal: number | null
    canaryHitsTotal: number | null
    buckets: number | null
    objects: number | null
    shards: number | null
    storedBytes: number | null
    activeStreams: number | null
  }
  activeFreezes: number
  wormBuckets: number
  buckets: number
  events24h: {
    ops: number
    refused: number
    canaryHits: number
    bitrot: number
    repairs: number
  }
}

export interface ApiDataOp {
  id: string
  realmId: string
  nodeId: string | null
  op: string
  outcome: string
  callerAnchorId: string | null
  callerRealmPath: string | null
  bucket: string | null
  objectId: string | null
  manifestVersion: string | null
  shardIndex: number | null
  bytes: number
  latencyMs: number | null
  ruleId: string | null
  grantId: string | null
  pqcSuite: string | null
  observedAt: string
}

export interface ApiDataAuditPage {
  items: ApiDataOp[]
  nextCursor: string | null
}

export interface ApiDataSimulationResult {
  allowed: boolean
  reason: string
  ruleId: string
  grantId: string
  redirectBucket: string
  canaryHit: boolean
  requireJitDekWrap: boolean
  opsPerSec: number
  maxConcurrentStreams: number
  taintsRedacted: boolean
}

export interface CreateDataBucketInput {
  name: string
  description?: string
  resilienceNote?: string
}

export interface UpdateDataBucketInput {
  description?: string
  resilienceNote?: string
}

export interface CreateDataAclInput {
  name?: string
  spec: ApiDataAclSpec
  notAfter?: string | null
}

export interface UpdateDataAclInput {
  name?: string
  spec?: ApiDataAclSpec
  notAfter?: string | null
}

export interface CreateDataFreezeInput {
  id?: string
  bucket?: string
  suspect?: string
  reason?: string
  decoyBucket?: string
  notAfter?: string | null
}

export interface SimulateDataAclInput {
  callerAnchorId: string
  callerRealmPath?: string[]
  callerTaints?: string[]
  callerQuarantined?: boolean
  callerJitGrantIds?: string[]
  bucket: string
  key?: string
  op: ApiDataOpKind
  draftSpec?: ApiDataAclSpec
}

export interface DataAuditFilters {
  bucket?: string
  op?: string
  outcome?: string
  nodeId?: string
  callerAnchorId?: string
  from?: string
  to?: string
  limit?: number
  cursor?: string
}

export const DATA_FREEZE_TTL_PRESETS = [
  { label: "30 min", minutes: 30 },
  { label: "2 hours", minutes: 120 },
  { label: "24 hours", minutes: 1440 },
  { label: "7 days", minutes: 10080 },
] as const

export function validateBucketName(name: string): string | null {
  if (!name || name.length < 1 || name.length > MAX_DATA_BUCKET_LEN) {
    return `Bucket name must be 1 to ${MAX_DATA_BUCKET_LEN} characters.`
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name)) {
    return "Use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit."
  }
  if (name.includes("..")) {
    return 'Bucket name must not contain "..".'
  }
  return null
}

export function validateKeyPrefix(prefix: string): string | null {
  if (!prefix) return null
  if (new TextEncoder().encode(prefix).length > MAX_DATA_KEY_BYTES) {
    return `Key prefix must be at most ${MAX_DATA_KEY_BYTES} bytes.`
  }
  if (prefix.startsWith("/")) {
    return 'Key prefix must not start with "/".'
  }
  if (/[\x00-\x1f\x7f]/.test(prefix)) {
    return "Key prefix must not contain control characters."
  }
  if (prefix.split("/").includes("..")) {
    return 'Key prefix must not contain ".." segments.'
  }
  return null
}

export function isIndefiniteFreeze(freeze: Pick<ApiDataFreeze, "notAfter">): boolean {
  return freeze.notAfter === null
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ["KB", "MB", "GB", "TB", "PB"]
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

/** Host-local CLI commands per Decision 2A (never executed remotely by Guardian). */
export const cliCreateBucket = (bucket: string) =>
  `sudo conflux data create-bucket -bucket ${bucket}`

export const cliRotateBucketKey = (bucket: string) =>
  `sudo conflux data rotate-key -bucket ${bucket} -reencrypt`

export const cliScrubDataNode = () => "sudo conflux datanode scrub"

export function dataAuditQuery(filters: DataAuditFilters): string {
  const qs = new URLSearchParams()
  if (filters.bucket) qs.set("bucket", filters.bucket)
  if (filters.op) qs.set("op", filters.op)
  if (filters.outcome) qs.set("outcome", filters.outcome)
  if (filters.nodeId) qs.set("nodeId", filters.nodeId)
  if (filters.callerAnchorId) qs.set("callerAnchorId", filters.callerAnchorId)
  if (filters.from) qs.set("from", filters.from)
  if (filters.to) qs.set("to", filters.to)
  if (filters.limit) qs.set("limit", String(filters.limit))
  if (filters.cursor) qs.set("cursor", filters.cursor)
  const s = qs.toString()
  return s ? `?${s}` : ""
}
