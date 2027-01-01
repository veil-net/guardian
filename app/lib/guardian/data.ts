/**
 * Client-side types, validation helpers, CLI command snippets, and fetch
 * wrappers for the Anchor v2 Data plane (`/data/*` and `/realms/:id/data/*`).
 */
import type { ApiPolicyStatus } from "@/lib/guardian/api-types"
import type { IdpPolicyProvenance } from "@/lib/guardian/idp"
import { rsProfileForEligibleCount } from "@/lib/guardian/residency"

export const MAX_DATA_BUCKET_LEN = 63
export const MAX_DATA_KEY_BYTES = 1024
export const MAX_DATA_FREEZE_TTL_MS = 7 * 86_400_000
export const S3_META_KEY_RE = /^[a-z0-9._-]+$/i
export const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
export const MAX_USER_META_HEADERS = 32
export const MAX_USER_META_KEY_BYTES = 128
export const MAX_USER_META_VALUE_BYTES = 1024

const NON_LATIN1_RE = /[^\x00-\xff]/
const utf8Encoder = new TextEncoder()

/**
 * Validates and normalizes a single S3 user metadata (`x-amz-meta-*`) entry
 * before calling `fetch` or persisting in the fixture store.
 */
export function validateS3MetaEntry(
  rawKey: string,
  rawValue: string
): { ok: true; key: string; value: string } | { ok: false; error: string } {
  const lower = rawKey.trim().toLowerCase()
  const key = lower.startsWith("x-amz-meta-") ? lower.slice("x-amz-meta-".length) : lower
  if (!key || !S3_META_KEY_RE.test(key)) {
    return {
      ok: false,
      error: `Invalid metadata key "${rawKey}". Use letters, digits, dots, underscores, or hyphens.`,
    }
  }
  if (CONTROL_CHAR_RE.test(key) || CONTROL_CHAR_RE.test(rawValue)) {
    return {
      ok: false,
      error: `Metadata "${key}" must not contain control characters.`,
    }
  }
  if (NON_LATIN1_RE.test(rawValue)) {
    return {
      ok: false,
      error: `Metadata "${key}" value must contain only Latin-1 (ByteString) characters.`,
    }
  }
  if (utf8Encoder.encode(key).length > MAX_USER_META_KEY_BYTES) {
    return {
      ok: false,
      error: `Metadata key "${key}" exceeds ${MAX_USER_META_KEY_BYTES} bytes.`,
    }
  }
  if (utf8Encoder.encode(rawValue).length > MAX_USER_META_VALUE_BYTES) {
    return {
      ok: false,
      error: `Metadata "${key}" value exceeds ${MAX_USER_META_VALUE_BYTES} bytes.`,
    }
  }
  return { ok: true, key, value: rawValue }
}

/**
 * Validates an entire `x-amz-meta-*` record enforcing header count, key/value
 * byte limits, control-char and Latin-1 ByteString checks, and case-insensitive
 * duplicate detection.
 */
export function validateS3UserMeta(
  userMeta?: Record<string, string>
): { ok: true; entries: Record<string, string> } | { ok: false; error: string } {
  if (!userMeta) return { ok: true, entries: {} }
  const entries: Record<string, string> = {}
  const seen = new Set<string>()
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(userMeta)) {
    const res = validateS3MetaEntry(rawKey, rawValue)
    if (!res.ok) return res
    if (seen.has(res.key)) {
      return { ok: false, error: `Duplicate metadata key "${res.key}".` }
    }
    seen.add(res.key)
    count += 1
    if (count > MAX_USER_META_HEADERS) {
      return {
        ok: false,
        error: `At most ${MAX_USER_META_HEADERS} user metadata headers are allowed.`,
      }
    }
    entries[res.key] = res.value
  }
  return { ok: true, entries }
}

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
  "HEAD",
  "DELETE",
  "LIST",
  "CREATE_BUCKET",
  "DELETE_BUCKET",
  "HEAD_BUCKET",
  "ACL_CHANGE",
  "KEY_ROTATE",
  "SHARD_REPAIR",
  "SHARD_GC",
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
  sourceIdpRuleId: string | null
  idpProvenance: IdpPolicyProvenance[]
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
  dataMaxSize?: string | null
  address?: string | null
  overlayIpv6?: string | null
  hasSavedS3Credentials?: boolean
  dataS3AccessKeyId?: string | null
  status: string
  online: boolean | null
  lastSeen: string | null
  compartments: string[]
  compartmentsRedacted: boolean
  storedBytes: number | null
  availableBytes: number | null
  maxBytes: number | null
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  objects: number | null
  shards: number | null
  buckets: number | null
  activeStreams: number | null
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
    maxBytes: number | null
    availableBytes: number | null
    diskFreeBytes: number | null
    diskTotalBytes: number | null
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

export interface ApiDataS3CredentialsView {
  nodeId: string
  dataS3AccessKeyId: string | null
  hasSavedS3Credentials: boolean
}

export interface ApiDataS3Session {
  sessionId: string
  realmId: string
  nodeId: string
  anchorId: string
  targetAddr: string
  accessKeyId: string
  expiresAt: string
  saved: boolean
}

export interface ApiDataS3BucketItem {
  name: string
  creationDate: string | null
  registered: boolean
  bucketId: string | null
}

export interface ApiDataS3ObjectItem {
  key: string
  lastModified: string | null
  etag: string | null
  size: number
  storageClass: string | null
}

export interface ApiDataS3ObjectList {
  name: string
  prefix: string
  delimiter: string | null
  keyCount: number
  maxKeys: number
  isTruncated: boolean
  nextContinuationToken: string | null
  contents: ApiDataS3ObjectItem[]
  commonPrefixes: string[]
}

export interface ApiDataS3ObjectHead {
  bucket: string
  key: string
  contentType: string
  contentLength: number
  etag: string | null
  lastModified: string | null
  userMeta: Record<string, string>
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
  { label: "7 days", minutes: 10075 },
] as const

export function validateBucketName(name: string): string | null {
  if (!name || name.length < 1 || name.length > MAX_DATA_BUCKET_LEN) {
    return `Bucket name length must be between 1 and ${MAX_DATA_BUCKET_LEN}.`
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name)) {
    return "Bucket name must use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit."
  }
  if (name.includes("..")) {
    return 'Bucket name must not contain "..".'
  }
  return null
}

export function validateKeyPrefix(prefix: string): string | null {
  if (!prefix) return null
  if (new TextEncoder().encode(prefix).length > MAX_DATA_KEY_BYTES) {
    return `Key prefix must be at most ${MAX_DATA_KEY_BYTES} bytes of UTF-8.`
  }
  if (prefix.startsWith("/")) {
    return 'Key prefix must not start with "/".'
  }
  if (/[\x00-\x1f\x7f]/.test(prefix)) {
    return "Key prefix must not contain control characters."
  }
  if (prefix.split("/").includes("..")) {
    return 'Key prefix must not contain ".." path segments.'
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

/**
 * Auto Reed-Solomon erasure profile derived from `rsProfileForEligibleCount`
 * (matching `anchor/internal/erasure/erasure.go:ProfileForNodes` for counts >= 2).
 * The `count <= 1` (`RS(1, 0)`) entry is a Guardian display fallback only;
 * anchor's `ProfileForNodes` returns `ErrTooFewNodes` for fewer than 2 nodes.
 */
export function erasureProfileForNodes(count: number): { k: number; m: number; label: string; detail: string } {
  const rs = rsProfileForEligibleCount(count <= 1 ? 1 : count)!
  const detail =
    rs.data === 1 && rs.parity === 0
      ? "Local single-node storage; no parity redundancy until a second storage node joins."
      : rs.data === 1 && rs.parity === 1
        ? "Mirror redundancy; tolerates 1 node loss."
        : rs.data === 2 && rs.parity === 1
          ? "Striped with 1 parity shard; tolerates 1 node loss."
          : rs.data === 2 && rs.parity === 2
            ? "Tolerates up to 2 simultaneous node losses."
            : "High-efficiency striping; tolerates up to 2 simultaneous node losses."
  return { k: rs.data, m: rs.parity, label: rs.label, detail }
}

export interface ResolvedS3Endpoint {
  configured: boolean
  mode: "overlay" | "host" | "unconfigured"
  port: number
  overlayUrl: string | null
  overlayIpv4Url: string | null
  directUrl: string | null
  loopbackUrl: string
}

/** Resolves an S3 endpoint hint (`overlay:<port>` or `<ip>:<port>`) against the node's derived overlay IPv6 and optional overlay IPv4. */
export function resolveS3Endpoint(
  s3Hint: string | null | undefined,
  overlayIpv6: string | null | undefined,
  overlayIpv4?: string | null
): ResolvedS3Endpoint {
  const raw = s3Hint?.trim() ?? ""
  const v4 = overlayIpv4?.trim() || null
  if (!raw) {
    const port = 9000
    return {
      configured: false,
      mode: "unconfigured",
      port,
      overlayUrl: overlayIpv6 ? `http://[${overlayIpv6}]:${port}` : null,
      overlayIpv4Url: v4 ? `http://${v4}:${port}` : null,
      directUrl: null,
      loopbackUrl: `http://127.0.0.1:${port}`,
    }
  }
  if (/^overlay:([1-9]\d{0,4})$/i.test(raw)) {
    const port = Number(raw.slice("overlay:".length))
    return {
      configured: true,
      mode: "overlay",
      port,
      overlayUrl: overlayIpv6 ? `http://[${overlayIpv6}]:${port}` : null,
      overlayIpv4Url: v4 ? `http://${v4}:${port}` : null,
      directUrl: null,
      loopbackUrl: `http://127.0.0.1:${port}`,
    }
  }
  const colon = raw.lastIndexOf(":")
  const port = colon > 0 ? Number(raw.slice(colon + 1)) || 9000 : 9000
  return {
    configured: true,
    mode: "host",
    port,
    overlayUrl: overlayIpv6 ? `http://[${overlayIpv6}]:${port}` : null,
    overlayIpv4Url: v4 ? `http://${v4}:${port}` : null,
    directUrl: `http://${raw}`,
    loopbackUrl: `http://127.0.0.1:${port}`,
  }
}

export const S3_DEFAULT_REGION = "veilnet"
export const S3_CREDENTIALS_PATH = "/var/lib/conflux-s3/s3.ini"

/** Host-local Conflux CLI commands (verified against `anchor/cmd/anchorctl/data.go` and `conflux/internal/cli/s3.go`). */
export const cliCreateBucket = (bucket: string) =>
  `sudo conflux data -create-bucket ${bucket}`

export const cliDeleteBucket = (bucket: string) =>
  `sudo conflux data -delete-bucket ${bucket}`

export const cliRotateBucketKey = (bucket: string) =>
  `sudo conflux data -rotate-key -bucket ${bucket} -reencrypt`

export const cliListBucket = (bucket: string) =>
  `sudo conflux data -list -bucket ${bucket}`

export const cliSeedLures = (bucket: string, profile: "corp" | "cloud" | "db" = "corp") =>
  `sudo conflux data -seed-lures -bucket ${bucket} -profile ${profile}`

export const cliScrubDataNode = () => "sudo conflux data -scrub"

export const cliWatchDataNode = () => "sudo conflux data -watch"

export const cliS3Export = () => `sudo conflux s3 export ${S3_CREDENTIALS_PATH}`

export const cliS3Rotate = () => `sudo conflux s3 rotate --out ${S3_CREDENTIALS_PATH}`

/** POSIX shell-safe quoting: leaves strictly safe tokens bare, otherwise wraps in single quotes. */
export function shQuote(value: string): string {
  if (/^[A-Za-z0-9._:/-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function cliStartS3GatewayLines(opts: {
  zone?: string | null
  s3Listen?: string | null
  maxSize?: string | null
  genesis?: boolean
  gateway?: boolean
  exit?: boolean
  observe?: boolean
}): string[] {
  const listen = opts.s3Listen?.trim() || "overlay:9000"
  const flags = [
    opts.zone?.trim() ? `--data-zone ${shQuote(opts.zone.trim())}` : null,
    opts.maxSize?.trim() ? `--data-max-size ${shQuote(opts.maxSize.trim())}` : null,
    `--s3-listen ${shQuote(listen)}`,
    opts.observe ? "--observe" : null,
  ]
    .filter(Boolean)
    .join(" ")
  const cmd = opts.genesis
    ? `seed --data ${flags}`
    : opts.gateway && opts.exit
      ? `up --serve-exit --gateway --data ${flags}`
      : opts.gateway
        ? `up --gateway --subnet SUBNET --data ${flags}`
        : `datanode ${flags}`
  return [
    "sudo install -d -o conflux -g conflux -m 0700 /var/lib/conflux-s3",
    `sudo conflux ${cmd}`,
    cliS3Export(),
  ]
}

export function s3AwsCliLines(
  endpointUrl: string,
  bucket: string,
  region = S3_DEFAULT_REGION,
  altEndpointUrl?: string | null
): string[] {
  const target = bucket || "<bucket>"
  return [
    "# Export persistent SigV4 credentials on the storage node: sudo conflux s3 export /var/lib/conflux-s3/s3.ini",
    ...(altEndpointUrl ? [`# Dual-stack alternate endpoint: ${altEndpointUrl}`] : []),
    "export AWS_ACCESS_KEY_ID=<from-s3.ini>",
    "export AWS_SECRET_ACCESS_KEY=<from-s3.ini>",
    `export AWS_DEFAULT_REGION=${region}`,
    "",
    "# ~/.aws/config (optional persistent profile; native aws-chunked streaming supported)",
    "[profile veilnet-s3]",
    `region = ${region}`,
    `endpoint_url = ${endpointUrl}`,
    "s3 =",
    "  addressing_style = path",
    "",
    "# Smoke test (unlimited object size, bounded by node quota & free disk space)",
    `aws --endpoint-url ${endpointUrl} s3 ls`,
    `aws --endpoint-url ${endpointUrl} s3 cp ./archive.tar.zst s3://${target}/archive.tar.zst`,
  ]
}

export function s3RcloneLines(endpointUrl: string, bucket: string, region = S3_DEFAULT_REGION): string[] {
  const target = bucket || "<bucket>"
  return [
    "# ~/.config/rclone/rclone.conf",
    "[veilnet-s3]",
    "type = s3",
    "provider = Other",
    "env_auth = false",
    "access_key_id = <from-s3.ini>",
    "secret_access_key = <from-s3.ini>",
    `region = ${region}`,
    `endpoint = ${endpointUrl}`,
    "force_path_style = true",
    "",
    `rclone ls veilnet-s3:${target}`,
    "",
    "# restic",
    `export RESTIC_REPOSITORY="s3:${endpointUrl}/${target}"`,
    `restic init`,
  ]
}

export function s3SdkLines(endpointUrl: string, bucket: string, region = S3_DEFAULT_REGION): string[] {
  const target = bucket || "<bucket>"
  return [
    "// TypeScript (@aws-sdk/client-s3 — streaming aws-chunked SigV4 supported natively)",
    'import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3"',
    "const s3 = new S3Client({",
    `  region: "${region}",`,
    `  endpoint: "${endpointUrl}",`,
    "  forcePathStyle: true,",
    "  credentials: {",
    '    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,',
    '    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,',
    "  },",
    "})",
    `await s3.send(new PutObjectCommand({ Bucket: "${target}", Key: "hello.txt", Body: "ok" }))`,
    "",
    "# Python (boto3)",
    "import boto3",
    "from botocore.config import Config",
    's3 = boto3.client("s3",',
    `    endpoint_url="${endpointUrl}",`,
    `    region_name="${region}",`,
    '    config=Config(s3={"addressing_style": "path"}))',
    `s3.list_objects_v2(Bucket="${target}")`,
  ]
}

export function s3ConfluxDataLines(bucket: string): string[] {
  const target = bucket || "<bucket>"
  return [
    "# Direct PQC RAID commands on a storage node (no HTTP S3 listener required)",
    cliCreateBucket(target),
    `sudo conflux data -put -bucket ${target} -key reports/sample.txt -file ./sample.txt`,
    cliListBucket(target),
    `sudo conflux data -get -bucket ${target} -key reports/sample.txt -out ./sample.txt`,
    cliRotateBucketKey(target),
  ]
}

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

export function dataAuditCsvHref(realmId: string | "all", filters: DataAuditFilters): string {
  const { limit: _l, cursor: _c, ...rest } = filters
  void _l
  void _c
  const base =
    realmId === "all"
      ? "/api/guardian/data/audit.csv"
      : `/api/guardian/realms/${encodeURIComponent(realmId)}/data/audit.csv`
  return `${base}${dataAuditQuery(rest)}`
}

/**
 * Walks realm ancestry from `realmId` up to the root realm (`depth === 0`),
 * returning the ordered array of non-empty `anchorRealmId` values matching
 * `anchor`'s `callerRealmPath` semantics.
 */
export function realmAnchorPath(
  realms: readonly { id: string; parent: string | null; anchorRealmId?: string }[],
  realmId: string | null | undefined
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  let curId = realmId ?? null
  while (curId && !seen.has(curId)) {
    seen.add(curId)
    const r = realms.find((x) => x.id === curId)
    if (!r) break
    if (r.anchorRealmId) out.push(r.anchorRealmId)
    curId = r.parent
  }
  return out
}

/** Returns a copy sorted by descending priority, breaking ties with `deny` before `allow`. */
export function sortDataAclRules(rules: readonly ApiDataAclRule[]): ApiDataAclRule[] {
  return [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority
    if (a.action !== b.action) return a.action === "deny" ? -1 : 1
    return 0
  })
}

/**
 * Returns `true` when a `PolicyDataACL` effectively allows `admin` (bucket
 * create / key wrap / ACL admin) for Guardian's ephemeral S3 bridge connecting
 * under a fresh realm credential carrying `realmPath` (descending priority,
 * `deny` beats `allow` on ties, matching `anchor/cmd/anchord/internal/datanode/auth.go`).
 *
 * Rules matching only a specific node `id` or an unknown `taint` are ignored
 * because the ephemeral bridge uses a fresh AnchorID and caller taints are not
 * assumed.
 */
export function policyGrantsBridgeAdmin(
  spec: Pick<ApiDataAclSpec, "defaultDeny" | "rules">,
  realmPath: readonly string[]
): boolean {
  const pathSet = new Set(realmPath.filter(Boolean))
  const ordered = sortDataAclRules(spec.rules)
  for (const r of ordered) {
    if (r.keyPrefix) continue
    if (!r.ops.includes("admin")) continue
    const matchesBridge =
      r.peerKind === "any" ||
      (r.peerKind === "realm" && Boolean(r.realmId) && pathSet.has(r.realmId!))
    if (!matchesBridge) continue
    return r.action === "allow"
  }
  return !spec.defaultDeny
}

/** Concise one-line human-readable summary of a single `PolicyDataACL` rule. */
export function summarizeDataAclRule(
  rule: ApiDataAclRule,
  realmNameByAnchor?: Map<string, string>,
  nodeNameByAnchor?: Map<string, string>
): string {
  const verb = rule.action === "allow" ? "Allow" : "Deny"
  let subject: string
  switch (rule.peerKind) {
    case "realm": {
      const id = rule.realmId ?? ""
      subject = `realm ${realmNameByAnchor?.get(id) ?? (id ? `${id.slice(0, 12)}…` : "unknown")}`
      break
    }
    case "id": {
      const id = rule.peerId ?? ""
      subject = `node ${nodeNameByAnchor?.get(id) ?? (id ? `${id.slice(0, 12)}…` : "unknown")}`
      break
    }
    case "taint":
      subject = rule.taint ? `taint ${rule.taint}` : "Compartment (redacted)"
      break
    case "any":
      subject = "any node"
      break
  }
  const scope = rule.keyPrefix ? ` (${rule.keyPrefix})` : ""
  const ops = rule.ops.length > 0 ? rule.ops.join(", ") : "none"
  return `${verb} ${subject}${scope}: ${ops}`
}
