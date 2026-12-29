/**
 * In-memory fixture store for the on-demand VeilNet S3 Explorer preview
 * (`/realms/:id/data/nodes/:nodeId/s3-credentials` and `/realms/:id/data/s3/*`).
 */
import type { ApiNode } from "@/lib/guardian/api-types"
import type {
  ApiDataBucket,
  ApiDataS3BucketItem,
  ApiDataS3ObjectHead,
  ApiDataS3ObjectList,
  ApiDataS3Session,
} from "@/lib/guardian/data"
import { FIXTURE_NOW } from "@/lib/guardian/format"

const HOUR = 3_600_000

interface StoredObject {
  bucket: string
  key: string
  size: number
  contentType: string
  etag: string
  lastModified: string
  userMeta: Record<string, string>
}

export function createFixtureS3(deps: {
  nodes: () => ApiNode[]
  updateNode: (nodeId: string, patch: Partial<ApiNode>) => void
  buckets: (realmId: string) => ApiDataBucket[]
  refusal: (status: number, message: string) => Error
}) {
  const iso = (ms: number) => new Date(ms).toISOString()

  const sessions = new Map<string, ApiDataS3Session>()
  const physicalBuckets = new Map<string, Map<string, string>>([
    [
      "ws-ops-01",
      new Map([
        ["classified-intel", iso(FIXTURE_NOW - 180 * HOUR)],
        ["ops-backups", iso(FIXTURE_NOW - 240 * HOUR)],
        ["field-staging", iso(FIXTURE_NOW - 18 * HOUR)],
      ]),
    ],
    [
      "ws-ops-02",
      new Map([
        ["classified-intel", iso(FIXTURE_NOW - 180 * HOUR)],
        ["ops-backups", iso(FIXTURE_NOW - 240 * HOUR)],
      ]),
    ],
  ])

  const objects: StoredObject[] = [
    {
      bucket: "classified-intel",
      key: "reports/2026-q4-posture.pdf",
      size: 148 * 1024 * 1024,
      contentType: "application/pdf",
      etag: "9f2a4c71d80e3b15c67a290f4b18e3d2",
      lastModified: iso(FIXTURE_NOW - 3 * HOUR),
      userMeta: { classification: "official-sensitive", source: "collector-eu", stripes: "10" },
    },
    {
      bucket: "classified-intel",
      key: "reports/2026-q3-summary.pdf",
      size: 84 * 1024 * 1024,
      contentType: "application/pdf",
      etag: "3b7c1e90f4a28d51c7e09a4b2d81f6c5",
      lastModified: iso(FIXTURE_NOW - 28 * HOUR),
      userMeta: { classification: "official", stripes: "6" },
    },
    {
      bucket: "classified-intel",
      key: "telemetry/capture-01.parquet",
      size: 412 * 1024 * 1024,
      contentType: "application/vnd.apache.parquet",
      etag: "7c4e1a8f2b9d036451e7a2c8b0f93d14",
      lastModified: iso(FIXTURE_NOW - 1 * HOUR),
      userMeta: { format: "parquet", "pqc-suite": "ML-KEM-1024/ML-DSA-87", stripes: "26" },
    },
    {
      bucket: "classified-intel",
      key: "canary/keys-export-2026.tar",
      size: 4096,
      contentType: "application/x-tar",
      etag: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      lastModified: iso(FIXTURE_NOW - 72 * HOUR),
      userMeta: { lure: "corp" },
    },
    {
      bucket: "classified-intel",
      key: "index.json",
      size: 1842,
      contentType: "application/json",
      etag: "e4d3c2b1a09876543210fedcba987654",
      lastModified: iso(FIXTURE_NOW - 2 * HOUR),
      userMeta: { schema: "v2" },
    },
    {
      bucket: "ops-backups",
      key: "postgres/nightly-2026-09-23.sql.zst",
      size: 286 * 1024 * 1024,
      contentType: "application/zstd",
      etag: "5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d",
      lastModified: iso(FIXTURE_NOW - 6 * HOUR),
      userMeta: { retention: "worm-hold", stripes: "18" },
    },
  ]

  function ensurePhysical(nodeName: string): Map<string, string> {
    let m = physicalBuckets.get(nodeName)
    if (!m) {
      m = new Map()
      physicalBuckets.set(nodeName, m)
    }
    return m
  }

  function makeSession(realmId: string, node: ApiNode, usingSaved: boolean, taints: string[]): ApiDataS3Session {
    const id = `s3s-${node.id}`
    const target =
      node.dataS3Endpoint && !node.dataS3Endpoint.toLowerCase().startsWith("overlay:")
        ? `http://${node.dataS3Endpoint}`
        : `http://[${node.overlayIpv6 ?? "fd32:6285:a778::1"}]:9000`
    const s: ApiDataS3Session = {
      sessionId: id,
      nodeId: node.id,
      nodeName: node.name,
      ephemeralAnchorId: `anchor1s3bridge${node.name.replace(/[^a-z0-9]/g, "")}7x4q9m2p`,
      targetEndpoint: target,
      taints,
      usingSavedCredentials: usingSaved,
      expiresAt: iso(FIXTURE_NOW + 15 * 60_000),
    }
    sessions.set(id, s)
    return s
  }

  function sessionOf(realmId: string, sessionId: string): { session: ApiDataS3Session; node: ApiNode } {
    const s = sessions.get(sessionId)
    if (!s) throw deps.refusal(404, "S3 session not found or expired.")
    const node = deps.nodes().find((n) => n.id === s.nodeId && n.realmId === realmId)
    if (!node) throw deps.refusal(404, "Storage node not found.")
    return { session: s, node }
  }

  return {
    saveCredentials(realmId: string, nodeId: string, body: Record<string, unknown>) {
      const node = deps.nodes().find((n) => n.id === nodeId && n.realmId === realmId && n.dataNode)
      if (!node) throw deps.refusal(404, "Storage node not found.")
      const ak = String(body.accessKeyId ?? "").trim()
      const sk = String(body.secretAccessKey ?? "").trim()
      if (!ak || !sk) throw deps.refusal(400, "Both accessKeyId and secretAccessKey are required.")
      deps.updateNode(node.id, { hasSavedS3Credentials: true, dataS3AccessKeyId: ak })
      return { saved: true, accessKeyId: ak }
    },
    clearCredentials(realmId: string, nodeId: string) {
      const node = deps.nodes().find((n) => n.id === nodeId && n.realmId === realmId && n.dataNode)
      if (!node) throw deps.refusal(404, "Storage node not found.")
      deps.updateNode(node.id, { hasSavedS3Credentials: false, dataS3AccessKeyId: null })
      return { cleared: true }
    },
    openSession(realmId: string, body: Record<string, unknown>): ApiDataS3Session {
      const nodeId = String(body.nodeId ?? "")
      const node = deps.nodes().find((n) => n.id === nodeId && n.realmId === realmId && n.dataNode)
      if (!node) throw deps.refusal(404, "Storage node not found in this realm.")
      const ak = typeof body.accessKeyId === "string" ? body.accessKeyId.trim() : ""
      const sk = typeof body.secretAccessKey === "string" ? body.secretAccessKey.trim() : ""
      const usingSaved = Boolean(node.hasSavedS3Credentials && (!ak || !sk))
      if (!usingSaved && (!ak || !sk)) {
        throw deps.refusal(400, "Enter S3 Access Key ID and Secret Access Key, or save credentials on this node first.")
      }
      if (body.save === true && ak && sk) {
        deps.updateNode(node.id, { hasSavedS3Credentials: true, dataS3AccessKeyId: ak })
      }
      const taints = Array.isArray(body.taints) ? body.taints.map(String).filter(Boolean) : []
      return makeSession(realmId, node, usingSaved, taints)
    },
    closeSession(sessionId: string) {
      sessions.delete(sessionId)
      return { closed: true }
    },
    listBuckets(realmId: string, sessionId: string): ApiDataS3BucketItem[] {
      const { node } = sessionOf(realmId, sessionId)
      const phys = ensurePhysical(node.name)
      const reg = deps.buckets(realmId)
      return [...phys.entries()]
        .map(([name, creationDate]) => {
          const match = reg.find((b) => b.name === name)
          return {
            name,
            creationDate,
            registered: Boolean(match),
            bucketId: match?.id ?? null,
          }
        })
        .sort((a, b) => a.name.localeCompare(b.name))
    },
    createBucket(realmId: string, sessionId: string, name: string) {
      const { node } = sessionOf(realmId, sessionId)
      ensurePhysical(node.name).set(name, iso(FIXTURE_NOW))
      return { name, created: true }
    },
    deleteBucket(realmId: string, sessionId: string, name: string) {
      const { node } = sessionOf(realmId, sessionId)
      if (objects.some((o) => o.bucket === name)) {
        throw deps.refusal(409, `Bucket ${name} is not empty. Delete its objects first.`)
      }
      ensurePhysical(node.name).delete(name)
      return { name, deleted: true }
    },
    listObjects(realmId: string, sessionId: string, bucket: string, prefix = "", delimiter = "/"): ApiDataS3ObjectList {
      sessionOf(realmId, sessionId)
      const prefixSet = new Set<string>()
      const items: ApiDataS3ObjectList["objects"] = []
      for (const o of objects) {
        if (o.bucket !== bucket || !o.key.startsWith(prefix)) continue
        const rest = o.key.slice(prefix.length)
        const idx = delimiter ? rest.indexOf(delimiter) : -1
        if (idx >= 0) {
          prefixSet.add(prefix + rest.slice(0, idx + 1))
        } else {
          items.push({ key: o.key, size: o.size, etag: o.etag, lastModified: o.lastModified })
        }
      }
      return {
        bucket,
        prefix,
        delimiter,
        prefixes: [...prefixSet].sort(),
        objects: items.sort((a, b) => a.key.localeCompare(b.key)),
        isTruncated: false,
        nextContinuationToken: null,
      }
    },
    headObject(realmId: string, sessionId: string, bucket: string, key: string): ApiDataS3ObjectHead {
      sessionOf(realmId, sessionId)
      const o = objects.find((x) => x.bucket === bucket && x.key === key)
      if (!o) throw deps.refusal(404, "Object not found.")
      return {
        bucket: o.bucket,
        key: o.key,
        size: o.size,
        contentType: o.contentType,
        etag: o.etag,
        lastModified: o.lastModified,
        userMeta: { ...o.userMeta },
      }
    },
    putObject(realmId: string, sessionId: string, bucket: string, key: string, size: number, contentType: string) {
      sessionOf(realmId, sessionId)
      const existing = objects.findIndex((x) => x.bucket === bucket && x.key === key)
      const made: StoredObject = {
        bucket,
        key,
        size,
        contentType: contentType || "application/octet-stream",
        etag: `${FIXTURE_NOW.toString(16)}abcd1234ef`,
        lastModified: iso(FIXTURE_NOW),
        userMeta: {},
      }
      if (existing >= 0) objects[existing] = made
      else objects.push(made)
      return made
    },
    deleteObject(realmId: string, sessionId: string, bucket: string, key: string) {
      sessionOf(realmId, sessionId)
      const idx = objects.findIndex((x) => x.bucket === bucket && x.key === key)
      if (idx >= 0) objects.splice(idx, 1)
      return { bucket, key, deleted: true }
    },
  }
}
