"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { dataKeys, invalidateRealmS3Buckets } from "@/hooks/use-data"
import { nodeKeys } from "@/hooks/use-nodes"
import type {
  ApiDataS3BucketItem,
  ApiDataS3CredentialsView,
  ApiDataS3ObjectHead,
  ApiDataS3ObjectList,
  ApiDataS3Session,
} from "@/lib/guardian/data"
import { ApiError, jsonBody, read, retryUnlessAnswered } from "@/lib/query"

const enc = encodeURIComponent
const realmBase = (realmId: string) => `/api/guardian/realms/${enc(realmId)}/data`

export const S3_MULTIPART_THRESHOLD_BYTES = 32 * 1024 * 1024
export const S3_MULTIPART_PART_BYTES = 32 * 1024 * 1024

export interface S3UploadProgress {
  loaded: number
  total: number
  part: number
  totalParts: number
}

export interface S3ListObjectsOptions {
  maxKeys?: number
  continuationToken?: string
}

export const dataS3Keys = {
  buckets: (realmId: string, sessionId: string) => ["data-s3", realmId, sessionId, "buckets"] as const,
  objects: (realmId: string, sessionId: string, bucket: string, prefix: string, opts?: S3ListObjectsOptions) =>
    opts && (opts.maxKeys !== undefined || opts.continuationToken)
      ? (["data-s3", realmId, sessionId, "objects", bucket, prefix, { maxKeys: opts.maxKeys, continuationToken: opts.continuationToken }] as const)
      : (["data-s3", realmId, sessionId, "objects", bucket, prefix] as const),
  head: (realmId: string, sessionId: string, bucket: string, key: string) =>
    ["data-s3", realmId, sessionId, "head", bucket, key] as const,
}

export function dataS3DownloadHref(realmId: string, sessionId: string, bucket: string, key: string): string {
  const qs = new URLSearchParams({ key })
  return `${realmBase(realmId)}/s3/sessions/${enc(sessionId)}/buckets/${enc(bucket)}/object?${qs.toString()}`
}

/** Fire-and-forget session close using `keepalive: true` so unmount / navigation still releases the bridge. */
export function closeS3SessionKeepalive(realmId: string, sessionId: string): void {
  void fetch(`${realmBase(realmId)}/s3/sessions/${enc(sessionId)}`, {
    method: "DELETE",
    keepalive: true,
  }).catch(() => undefined)
}

export function useSaveNodeS3Credentials(realmId: string, nodeId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: { accessKeyId: string; secretAccessKey: string }) =>
      read<ApiDataS3CredentialsView>(
        await fetch(`${realmBase(realmId)}/nodes/${enc(nodeId)}/s3-credentials`, {
          method: "PUT",
          ...jsonBody(input),
        })
      ),
    // Request variables carry secretAccessKey; never retain in mutation cache.
    gcTime: 0,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: dataKeys.root })
      void qc.invalidateQueries({ queryKey: nodeKeys.nodes(realmId) })
    },
  })
}

export function useClearNodeS3Credentials(realmId: string, nodeId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () =>
      read<ApiDataS3CredentialsView>(
        await fetch(`${realmBase(realmId)}/nodes/${enc(nodeId)}/s3-credentials`, {
          method: "DELETE",
          headers: { Accept: "application/json" },
        })
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: dataKeys.root })
      void qc.invalidateQueries({ queryKey: nodeKeys.nodes(realmId) })
    },
  })
}

export function useOpenS3Session(realmId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      nodeId: string
      accessKeyId?: string
      secretAccessKey?: string
      save?: boolean
      taints?: string[]
    }) =>
      read<ApiDataS3Session>(
        await fetch(`${realmBase(realmId)}/s3/sessions`, {
          method: "POST",
          ...jsonBody(input),
        })
      ),
    onSuccess: (_data, vars) => {
      if (vars.save) {
        void qc.invalidateQueries({ queryKey: dataKeys.root })
        void qc.invalidateQueries({ queryKey: nodeKeys.nodes(realmId) })
      }
    },
  })
}

export function useCloseS3Session(realmId: string) {
  return useMutation({
    mutationFn: async (sessionId: string) =>
      read<{ sessionId: string; closed: true }>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(sessionId)}`, {
          method: "DELETE",
          headers: { Accept: "application/json" },
        })
      ),
  })
}

export function useS3Buckets(realmId: string, sessionId: string | null) {
  return useQuery({
    queryKey: dataS3Keys.buckets(realmId, sessionId ?? ""),
    queryFn: async () =>
      read<ApiDataS3BucketItem[]>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets`, {
          headers: { Accept: "application/json" },
        })
      ),
    enabled: Boolean(realmId && sessionId),
    retry: retryUnlessAnswered,
  })
}

export function useCreateS3Bucket(realmId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: { sessionId: string; name: string }) =>
      read<{ name: string; created: boolean }>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(input.sessionId)}/buckets`, {
          method: "POST",
          ...jsonBody({ name: input.name }),
        })
      ),
    onSuccess: () => {
      void invalidateRealmS3Buckets(qc, realmId)
    },
  })
}

export function useDeleteS3Bucket(realmId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: { sessionId: string; name: string }) =>
      read<{ name: string; deleted: true }>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(input.sessionId)}/buckets/${enc(input.name)}`, {
          method: "DELETE",
          headers: { Accept: "application/json" },
        })
      ),
    onSuccess: () => {
      void invalidateRealmS3Buckets(qc, realmId)
    },
  })
}

export async function fetchS3ObjectsPage(
  realmId: string,
  sessionId: string | null,
  bucket: string,
  prefix: string,
  opts?: S3ListObjectsOptions,
  fetchImpl: typeof fetch = fetch
): Promise<ApiDataS3ObjectList> {
  const qs = new URLSearchParams()
  if (prefix) qs.set("prefix", prefix)
  qs.set("delimiter", "/")
  if (opts?.maxKeys !== undefined) qs.set("maxKeys", String(opts.maxKeys))
  if (opts?.continuationToken) qs.set("continuationToken", opts.continuationToken)
  return read<ApiDataS3ObjectList>(
    await fetchImpl(
      `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/objects?${qs.toString()}`,
      { headers: { Accept: "application/json" } }
    )
  )
}

export function useS3Objects(
  realmId: string,
  sessionId: string | null,
  bucket: string,
  prefix: string,
  opts?: S3ListObjectsOptions
) {
  return useQuery({
    queryKey: dataS3Keys.objects(realmId, sessionId ?? "", bucket, prefix, opts),
    queryFn: () => fetchS3ObjectsPage(realmId, sessionId, bucket, prefix, opts),
    enabled: Boolean(realmId && sessionId && bucket),
    retry: retryUnlessAnswered,
  })
}

export function useS3ObjectHead(
  realmId: string,
  sessionId: string | null,
  bucket: string,
  key: string | null
) {
  return useQuery({
    queryKey: dataS3Keys.head(realmId, sessionId ?? "", bucket, key ?? ""),
    queryFn: async () => {
      const qs = new URLSearchParams({ key: key ?? "" })
      return read<ApiDataS3ObjectHead>(
        await fetch(
          `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/object/head?${qs.toString()}`,
          { headers: { Accept: "application/json" } }
        )
      )
    },
    enabled: Boolean(realmId && sessionId && bucket && key),
    retry: retryUnlessAnswered,
  })
}

export interface UploadS3ObjectInput {
  key: string
  file: File
  signal?: AbortSignal
  onProgress?: (progress: S3UploadProgress) => void
  partSizeBytes?: number
  multipartThresholdBytes?: number
  userMeta?: Record<string, string>
}

const S3_META_KEY_RE = /^[a-z0-9._-]+$/i
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

function buildS3MetaHeaders(userMeta?: Record<string, string>): Record<string, string> {
  if (!userMeta) return {}
  const headers: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(userMeta)) {
    const key = rawKey.trim()
    if (!key || !S3_META_KEY_RE.test(key)) {
      throw new ApiError(400, `Invalid metadata key "${rawKey}". Use letters, digits, dots, underscores, or hyphens.`)
    }
    if (CONTROL_CHAR_RE.test(key) || CONTROL_CHAR_RE.test(rawValue)) {
      throw new ApiError(400, `Metadata "${key}" must not contain control characters.`)
    }
    headers[`x-amz-meta-${key.toLowerCase()}`] = rawValue
  }
  return headers
}

/**
 * Uploads an object over the S3 bridge: single streaming `PUT` for files up to
 * `multipartThresholdBytes` (32 MiB), or sequential chunked multipart upload
 * (`POST .../uploads` → `PUT .../parts/:n` → `POST .../complete`) with
 * best-effort `DELETE` abort on failure.
 */
export async function uploadS3Object(
  realmId: string,
  sessionId: string | null,
  bucket: string,
  input: UploadS3ObjectInput,
  fetchImpl: typeof fetch = fetch
): Promise<{ bucket: string; key: string; etag: string | null }> {
  const metaHeaders = buildS3MetaHeaders(input.userMeta)
  const sid = enc(sessionId ?? "")
  const bkt = enc(bucket)
  const qs = new URLSearchParams({ key: input.key })
  const contentType = input.file.type || "application/octet-stream"
  const threshold = input.multipartThresholdBytes ?? S3_MULTIPART_THRESHOLD_BYTES
  const partSize = Math.max(1, input.partSizeBytes ?? S3_MULTIPART_PART_BYTES)

  if (input.file.size <= threshold) {
    input.onProgress?.({ loaded: 0, total: input.file.size, part: 1, totalParts: 1 })
    const out = await read<{ bucket: string; key: string; etag: string | null }>(
      await fetchImpl(`${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/object?${qs.toString()}`, {
        method: "PUT",
        headers: {
          Accept: "application/json",
          "content-type": contentType,
          ...metaHeaders,
        },
        body: input.file,
        signal: input.signal,
      })
    )
    input.onProgress?.({ loaded: input.file.size, total: input.file.size, part: 1, totalParts: 1 })
    return out
  }

  const totalParts = Math.ceil(input.file.size / partSize)
  const initBody = jsonBody({ contentType })
  const init = await read<{ bucket: string; key: string; uploadId: string }>(
    await fetchImpl(`${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads?${qs.toString()}`, {
      method: "POST",
      ...initBody,
      headers: {
        ...initBody.headers,
        ...metaHeaders,
      },
      signal: input.signal,
    })
  )
  const uploadIdEnc = enc(init.uploadId)
  const completedParts: { partNumber: number; etag: string }[] = []
  let uploaded = 0
  input.onProgress?.({ loaded: 0, total: input.file.size, part: 1, totalParts })

  try {
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      const start = (partNumber - 1) * partSize
      const end = Math.min(start + partSize, input.file.size)
      const chunk = input.file.slice(start, end)
      const partRes = await read<{ partNumber: number; etag: string }>(
        await fetchImpl(
          `${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads/${uploadIdEnc}/parts/${partNumber}?${qs.toString()}`,
          {
            method: "PUT",
            headers: {
              Accept: "application/json",
              "content-type": "application/octet-stream",
            },
            body: chunk,
            signal: input.signal,
          }
        )
      )
      completedParts.push({ partNumber: partRes.partNumber, etag: partRes.etag })
      uploaded = end
      input.onProgress?.({ loaded: uploaded, total: input.file.size, part: partNumber, totalParts })
    }

    return await read<{ bucket: string; key: string; etag: string | null }>(
      await fetchImpl(
        `${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads/${uploadIdEnc}/complete?${qs.toString()}`,
        {
          method: "POST",
          ...jsonBody({ parts: completedParts }),
          signal: input.signal,
        }
      )
    )
  } catch (err) {
    if (!input.signal?.aborted) {
      await fetchImpl(
        `${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads/${uploadIdEnc}?${qs.toString()}`,
        { method: "DELETE", headers: { Accept: "application/json" } }
      ).catch(() => undefined)
    }
    if (err instanceof ApiError && err.status === 404 && /session/i.test(err.message)) {
      throw new ApiError(404, "S3 session expired during upload. Reconnect and retry the upload.")
    }
    throw err
  }
}

export function usePutS3Object(realmId: string, sessionId: string | null, bucket: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: UploadS3ObjectInput) => uploadS3Object(realmId, sessionId, bucket, input),
    onSuccess: () => {
      if (sessionId) {
        void qc.invalidateQueries({ queryKey: ["data-s3", realmId, sessionId, "objects", bucket] })
        void qc.invalidateQueries({ queryKey: ["data-s3", realmId, sessionId, "head", bucket] })
      }
    },
  })
}

export function useDeleteS3Object(realmId: string, sessionId: string | null, bucket: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (key: string) => {
      const qs = new URLSearchParams({ key })
      return read<{ bucket: string; key: string; deleted: true }>(
        await fetch(
          `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/object?${qs.toString()}`,
          { method: "DELETE", headers: { Accept: "application/json" } }
        )
      )
    },
    onSuccess: () => {
      if (sessionId) {
        void qc.invalidateQueries({ queryKey: ["data-s3", realmId, sessionId, "objects", bucket] })
        void qc.invalidateQueries({ queryKey: ["data-s3", realmId, sessionId, "head", bucket] })
      }
    },
  })
}
