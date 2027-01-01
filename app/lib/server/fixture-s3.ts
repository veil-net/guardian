/**
 * In-memory fixture store for the on-demand VeilNet S3 Explorer preview
 * (`/realms/:id/data/nodes/:nodeId/s3-credentials` and `/realms/:id/data/s3/*`).
 */
import { randomBytes } from "node:crypto"
import type { ApiNode } from "@/lib/guardian/api-types"
import {
  validateBucketName,
  validateKeyPrefix,
  validateS3UserMeta,
  type ApiDataBucket,
  type ApiDataS3BucketItem,
  type ApiDataS3CredentialsView,
  type ApiDataS3ObjectHead,
  type ApiDataS3ObjectItem,
  type ApiDataS3ObjectList,
  type ApiDataS3Session,
} from "@/lib/guardian/data"
import { FIXTURE_NOW } from "@/lib/guardian/format"

const UPLOAD_ID_RE = /^[\x21-\x2e\x30-\x7e]{1,256}$/
const MAX_MULTIPART_PARTS = 10_000

function normalizeUserMeta(
  refusal: (status: number, message: string) => Error,
  raw?: Record<string, string>
): Record<string, string> {
  const res = validateS3UserMeta(raw)
  if (!res.ok) throw refusal(400, res.error)
  return res.entries
}

function assertValidObjectTarget(
  refusal: (status: number, message: string) => Error,
  bucket: string,
  key: string,
  uploadId?: string
): void {
  const bErr = validateBucketName(bucket)
  if (bErr) throw refusal(400, bErr)
  if (!key) throw refusal(400, "Key or prefix is required.")
  const kErr = validateKeyPrefix(key)
  if (kErr) throw refusal(400, kErr)
  if (uploadId !== undefined && (!UPLOAD_ID_RE.test(uploadId) || uploadId === "." || uploadId === "..")) {
    throw refusal(400, "Invalid multipart uploadId.")
  }
}

const HOUR = 3_600_000

interface StoredObject {
  realmId: string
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
  const multipartUploads = new Map<
    string,
    {
      realmId: string
      sessionId: string
      bucket: string
      key: string
      contentType: string
      userMeta: Record<string, string>
      parts: Map<number, { size: number; etag: string }>
    }
  >()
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
      realmId: "office",
      bucket: "classified-intel",
      key: "reports/2026-q4-posture.pdf",
      size: 148 * 1024 * 1024,
      contentType: "application/pdf",
      etag: "9f2a4c71d80e3b15c67a290f4b18e3d2",
      lastModified: iso(FIXTURE_NOW - 3 * HOUR),
      userMeta: { classification: "official-sensitive", source: "collector-eu", stripes: "10" },
    },
    {
      realmId: "office",
      bucket: "classified-intel",
      key: "reports/2026-q3-summary.pdf",
      size: 84 * 1024 * 1024,
      contentType: "application/pdf",
      etag: "3b7c1e90f4a28d51c7e09a4b2d81f6c5",
      lastModified: iso(FIXTURE_NOW - 28 * HOUR),
      userMeta: { classification: "official", stripes: "6" },
    },
    {
      realmId: "office",
      bucket: "classified-intel",
      key: "telemetry/capture-01.parquet",
      size: 412 * 1024 * 1024,
      contentType: "application/vnd.apache.parquet",
      etag: "7c4e1a8f2b9d036451e7a2c8b0f93d14",
      lastModified: iso(FIXTURE_NOW - 1 * HOUR),
      userMeta: { format: "parquet", "pqc-suite": "ML-KEM-1024/ML-DSA-87", stripes: "26" },
    },
    {
      realmId: "office",
      bucket: "classified-intel",
      key: "canary/keys-export-2026.tar",
      size: 4096,
      contentType: "application/x-tar",
      etag: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      lastModified: iso(FIXTURE_NOW - 72 * HOUR),
      userMeta: { lure: "corp" },
    },
    {
      realmId: "office",
      bucket: "classified-intel",
      key: "index.json",
      size: 1842,
      contentType: "application/json",
      etag: "e4d3c2b1a09876543210fedcba987654",
      lastModified: iso(FIXTURE_NOW - 2 * HOUR),
      userMeta: { schema: "v2" },
    },
    {
      realmId: "office",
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

  function makeSession(realmId: string, node: ApiNode, accessKeyId: string, saved: boolean): ApiDataS3Session {
    const id = `s3s-${randomBytes(8).toString("hex")}`
    const targetAddr =
      node.dataS3Endpoint && !node.dataS3Endpoint.toLowerCase().startsWith("overlay:")
        ? node.dataS3Endpoint
        : `[${node.overlayIpv6 ?? "fd32:6285:a778::1"}]:9000`
    const s: ApiDataS3Session = {
      sessionId: id,
      realmId,
      nodeId: node.id,
      anchorId: `anchor1s3bridge${node.name.replace(/[^a-z0-9]/g, "")}7x4q9m2p`,
      targetAddr,
      accessKeyId,
      expiresAt: iso(FIXTURE_NOW + 15 * 60_000),
      saved,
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
    saveCredentials(realmId: string, nodeId: string, body: Record<string, unknown>): ApiDataS3CredentialsView {
      const node = deps.nodes().find((n) => n.id === nodeId && n.realmId === realmId && n.dataNode)
      if (!node) throw deps.refusal(404, "Storage node not found.")
      if (node.status !== "active") {
        throw deps.refusal(409, "Node is revoked; S3 credentials cannot be saved.")
      }
      if (typeof body.accessKeyId !== "string" || typeof body.secretAccessKey !== "string") {
        throw deps.refusal(400, "Both accessKeyId and secretAccessKey must be strings.")
      }
      const ak = body.accessKeyId.trim()
      const sk = body.secretAccessKey.trim()
      if (!ak || !sk) throw deps.refusal(400, "Both accessKeyId and secretAccessKey are required.")
      deps.updateNode(node.id, { hasSavedS3Credentials: true, dataS3AccessKeyId: ak })
      return { nodeId: node.id, dataS3AccessKeyId: ak, hasSavedS3Credentials: true }
    },
    clearCredentials(realmId: string, nodeId: string): ApiDataS3CredentialsView {
      const node = deps.nodes().find((n) => n.id === nodeId && n.realmId === realmId && n.dataNode)
      if (!node) throw deps.refusal(404, "Storage node not found.")
      deps.updateNode(node.id, { hasSavedS3Credentials: false, dataS3AccessKeyId: null })
      return { nodeId: node.id, dataS3AccessKeyId: null, hasSavedS3Credentials: false }
    },
    openSession(realmId: string, body: Record<string, unknown>): ApiDataS3Session {
      const nodeId = String(body.nodeId ?? "")
      const hasAk = body.accessKeyId !== undefined
      const hasSk = body.secretAccessKey !== undefined
      const hasEphemeral = hasAk || hasSk
      const ak = typeof body.accessKeyId === "string" ? body.accessKeyId.trim() : ""
      const sk = typeof body.secretAccessKey === "string" ? body.secretAccessKey.trim() : ""
      if (hasEphemeral && (!ak || !sk)) {
        throw deps.refusal(400, "Both accessKeyId and secretAccessKey must be provided together.")
      }
      if (body.save === true && !hasEphemeral) {
        throw deps.refusal(400, "save: true requires explicit accessKeyId and secretAccessKey.")
      }
      const node = deps.nodes().find((n) => n.id === nodeId && n.realmId === realmId && n.dataNode)
      if (!node) throw deps.refusal(404, "Storage node not found in this realm.")
      if (node.status !== "active") {
        throw deps.refusal(409, "Node is revoked; cannot open S3 session.")
      }
      const usingSaved = Boolean(node.hasSavedS3Credentials && !hasEphemeral)
      if (!usingSaved && !hasEphemeral) {
        throw deps.refusal(400, "Enter S3 Access Key ID and Secret Access Key, or save credentials on this node first.")
      }
      const saved = body.save === true && hasEphemeral
      if (saved) {
        deps.updateNode(node.id, { hasSavedS3Credentials: true, dataS3AccessKeyId: ak })
      }
      const accessKeyId = ak || node.dataS3AccessKeyId || "VN00SAVED"
      return makeSession(realmId, node, accessKeyId, saved)
    },
    closeSession(realmId: string, sessionId: string): { sessionId: string; closed: true } {
      sessionOf(realmId, sessionId)
      sessions.delete(sessionId)
      for (const [upId, up] of multipartUploads.entries()) {
        if (up.sessionId === sessionId) multipartUploads.delete(upId)
      }
      return { sessionId, closed: true }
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
      const bErr = validateBucketName(name)
      if (bErr) throw deps.refusal(400, bErr)
      const { node } = sessionOf(realmId, sessionId)
      ensurePhysical(node.name).set(name, iso(FIXTURE_NOW))
      return { name, created: true }
    },
    deleteBucket(realmId: string, sessionId: string, name: string) {
      const bErr = validateBucketName(name)
      if (bErr) throw deps.refusal(400, bErr)
      const { node } = sessionOf(realmId, sessionId)
      const phys = ensurePhysical(node.name)
      if (!phys.has(name)) {
        throw deps.refusal(404, `NoSuchBucket: bucket ${name} does not exist on this node.`)
      }
      if (objects.some((o) => o.realmId === realmId && o.bucket === name)) {
        throw deps.refusal(409, `Bucket ${name} is not empty. Delete its objects first.`)
      }
      phys.delete(name)
      return { name, deleted: true }
    },
    listObjects(
      realmId: string,
      sessionId: string,
      bucket: string,
      prefix = "",
      delimiter = "/",
      opts?: { maxKeys?: number | string | null; continuationToken?: string | null }
    ): ApiDataS3ObjectList {
      const bErr = validateBucketName(bucket)
      if (bErr) throw deps.refusal(400, bErr)
      sessionOf(realmId, sessionId)
      let maxKeys = 1000
      if (opts?.maxKeys !== undefined && opts.maxKeys !== null && opts.maxKeys !== "") {
        const parsed = Number(opts.maxKeys)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
          throw deps.refusal(400, "maxKeys must be an integer between 1 and 1000.")
        }
        maxKeys = parsed
      }
      let offset = 0
      if (opts?.continuationToken !== undefined && opts.continuationToken !== null && opts.continuationToken !== "") {
        if (!/^\d+$/.test(String(opts.continuationToken))) {
          throw deps.refusal(400, "Invalid continuationToken.")
        }
        offset = Number.parseInt(String(opts.continuationToken), 10)
      }
      const prefixSet = new Set<string>()
      const items: ApiDataS3ObjectItem[] = []
      for (const o of objects) {
        if (o.realmId !== realmId || o.bucket !== bucket || !o.key.startsWith(prefix)) continue
        const rest = o.key.slice(prefix.length)
        const idx = delimiter ? rest.indexOf(delimiter) : -1
        if (idx >= 0) {
          prefixSet.add(prefix + rest.slice(0, idx + 1))
        } else {
          items.push({
            key: o.key,
            lastModified: o.lastModified,
            etag: o.etag,
            size: o.size,
            storageClass: "STANDARD",
          })
        }
      }
      const allPrefixes = [...prefixSet].sort()
      const allContents = items.sort((a, b) => a.key.localeCompare(b.key))
      const combined: Array<{ kind: "prefix"; value: string } | { kind: "object"; value: ApiDataS3ObjectItem }> = [
        ...allPrefixes.map((value) => ({ kind: "prefix" as const, value })),
        ...allContents.map((value) => ({ kind: "object" as const, value })),
      ]
      const page = combined.slice(offset, offset + maxKeys)
      const commonPrefixes = page.filter((e): e is { kind: "prefix"; value: string } => e.kind === "prefix").map((e) => e.value)
      const contents = page.filter((e): e is { kind: "object"; value: ApiDataS3ObjectItem } => e.kind === "object").map((e) => e.value)
      const isTruncated = offset + maxKeys < combined.length
      return {
        name: bucket,
        prefix,
        delimiter: delimiter || null,
        keyCount: contents.length + commonPrefixes.length,
        maxKeys,
        isTruncated,
        nextContinuationToken: isTruncated ? String(offset + maxKeys) : null,
        contents,
        commonPrefixes,
      }
    },
    headObject(realmId: string, sessionId: string, bucket: string, key: string): ApiDataS3ObjectHead {
      assertValidObjectTarget(deps.refusal, bucket, key)
      sessionOf(realmId, sessionId)
      const o = objects.find((x) => x.realmId === realmId && x.bucket === bucket && x.key === key)
      if (!o) throw deps.refusal(404, "Object not found.")
      return {
        bucket: o.bucket,
        key: o.key,
        contentType: o.contentType,
        contentLength: o.size,
        etag: o.etag,
        lastModified: o.lastModified,
        userMeta: { ...o.userMeta },
      }
    },
    putObject(
      realmId: string,
      sessionId: string,
      bucket: string,
      key: string,
      size: number,
      contentType: string,
      userMeta?: Record<string, string>
    ): { bucket: string; key: string; etag: string | null } {
      assertValidObjectTarget(deps.refusal, bucket, key)
      sessionOf(realmId, sessionId)
      const normalizedMeta = normalizeUserMeta(deps.refusal, userMeta)
      const existing = objects.findIndex((x) => x.realmId === realmId && x.bucket === bucket && x.key === key)
      const made: StoredObject = {
        realmId,
        bucket,
        key,
        size,
        contentType: contentType || "application/octet-stream",
        etag: `${FIXTURE_NOW.toString(16)}abcd1234ef`,
        lastModified: iso(FIXTURE_NOW),
        userMeta: normalizedMeta,
      }
      if (existing >= 0) objects[existing] = made
      else objects.push(made)
      return { bucket: made.bucket, key: made.key, etag: made.etag }
    },
    deleteObject(realmId: string, sessionId: string, bucket: string, key: string) {
      assertValidObjectTarget(deps.refusal, bucket, key)
      sessionOf(realmId, sessionId)
      const idx = objects.findIndex((x) => x.realmId === realmId && x.bucket === bucket && x.key === key)
      if (idx >= 0) objects.splice(idx, 1)
      return { bucket, key, deleted: true }
    },
    createMultipartUpload(
      realmId: string,
      sessionId: string,
      bucket: string,
      key: string,
      contentType: string,
      userMeta?: Record<string, string>
    ): { bucket: string; key: string; uploadId: string } {
      assertValidObjectTarget(deps.refusal, bucket, key)
      sessionOf(realmId, sessionId)
      const normalizedMeta = normalizeUserMeta(deps.refusal, userMeta)
      const trimmedCt = (contentType || "application/octet-stream").trim()
      if (Buffer.byteLength(trimmedCt, "utf8") > 256 || /[\x00-\x1f\x7f]/.test(trimmedCt)) {
        throw deps.refusal(400, "Invalid Content-Type header.")
      }
      const uploadId = `mp-${randomBytes(8).toString("hex")}`
      multipartUploads.set(uploadId, {
        realmId,
        sessionId,
        bucket,
        key,
        contentType: trimmedCt || "application/octet-stream",
        userMeta: normalizedMeta,
        parts: new Map(),
      })
      return { bucket, key, uploadId }
    },
    uploadPart(
      realmId: string,
      sessionId: string,
      bucket: string,
      key: string,
      uploadId: string,
      partNumberRaw: string,
      size: number
    ): { partNumber: number; etag: string } {
      assertValidObjectTarget(deps.refusal, bucket, key, uploadId)
      sessionOf(realmId, sessionId)
      if (!/^\d+$/.test(partNumberRaw)) {
        throw deps.refusal(400, "partNumber must be an integer 1..10000.")
      }
      const partNumber = Number.parseInt(partNumberRaw, 10)
      if (partNumber < 1 || partNumber > MAX_MULTIPART_PARTS) {
        throw deps.refusal(400, "partNumber must be an integer 1..10000.")
      }
      const upload = multipartUploads.get(uploadId)
      if (
        !upload ||
        upload.realmId !== realmId ||
        upload.sessionId !== sessionId ||
        upload.bucket !== bucket ||
        upload.key !== key
      ) {
        throw deps.refusal(404, "NoSuchUpload: multipart upload not found.")
      }
      const etag = `"part-${partNumber}-${size}-${randomBytes(4).toString("hex")}"`
      upload.parts.set(partNumber, { size, etag })
      return { partNumber, etag }
    },
    completeMultipartUpload(
      realmId: string,
      sessionId: string,
      bucket: string,
      key: string,
      uploadId: string,
      parts: { partNumber: number; etag: string }[]
    ): { bucket: string; key: string; etag: string | null } {
      assertValidObjectTarget(deps.refusal, bucket, key, uploadId)
      sessionOf(realmId, sessionId)
      const upload = multipartUploads.get(uploadId)
      if (
        !upload ||
        upload.realmId !== realmId ||
        upload.sessionId !== sessionId ||
        upload.bucket !== bucket ||
        upload.key !== key
      ) {
        throw deps.refusal(404, "NoSuchUpload: multipart upload not found.")
      }
      if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_MULTIPART_PARTS) {
        throw deps.refusal(400, "multipart completion must list 1..10000 parts.")
      }
      let prev = 0
      let totalSize = 0
      for (const p of parts) {
        if (!Number.isInteger(p.partNumber) || p.partNumber <= prev || p.partNumber > MAX_MULTIPART_PARTS) {
          throw deps.refusal(400, "parts must be listed in strictly ascending partNumber order.")
        }
        prev = p.partNumber
        const raw = typeof p.etag === "string" ? p.etag.trim() : ""
        if (!raw || raw.startsWith("W/")) {
          throw deps.refusal(400, `part ${p.partNumber} missing or weak ETag.`)
        }
        const stored = upload.parts.get(p.partNumber)
        if (!stored || stored.etag !== raw) {
          throw deps.refusal(400, `part ${p.partNumber} not found or ETag mismatch.`)
        }
        totalSize += stored.size
      }
      multipartUploads.delete(uploadId)
      const existing = objects.findIndex((x) => x.realmId === realmId && x.bucket === bucket && x.key === key)
      const made: StoredObject = {
        realmId,
        bucket,
        key,
        size: totalSize,
        contentType: upload.contentType,
        etag: `"${FIXTURE_NOW.toString(16)}mp-${parts.length}"`,
        lastModified: iso(FIXTURE_NOW),
        userMeta: { ...upload.userMeta },
      }
      if (existing >= 0) objects[existing] = made
      else objects.push(made)
      return { bucket: made.bucket, key: made.key, etag: made.etag }
    },
    abortMultipartUpload(
      realmId: string,
      sessionId: string,
      bucket: string,
      key: string,
      uploadId: string
    ): { bucket: string; key: string; uploadId: string; aborted: true } {
      assertValidObjectTarget(deps.refusal, bucket, key, uploadId)
      sessionOf(realmId, sessionId)
      const upload = multipartUploads.get(uploadId)
      if (
        !upload ||
        upload.realmId !== realmId ||
        upload.sessionId !== sessionId ||
        upload.bucket !== bucket ||
        upload.key !== key
      ) {
        throw deps.refusal(404, "NoSuchUpload: multipart upload not found.")
      }
      multipartUploads.delete(uploadId)
      return { bucket, key, uploadId, aborted: true }
    },
  }
}
