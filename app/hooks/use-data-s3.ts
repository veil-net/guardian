"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { dataKeys } from "@/hooks/use-data"
import { nodeKeys } from "@/hooks/use-nodes"
import type {
  ApiDataS3BucketItem,
  ApiDataS3CredentialsView,
  ApiDataS3ObjectHead,
  ApiDataS3ObjectList,
  ApiDataS3Session,
} from "@/lib/guardian/data"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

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

export const dataS3Keys = {
  buckets: (realmId: string, sessionId: string) => ["data-s3", realmId, sessionId, "buckets"] as const,
  objects: (realmId: string, sessionId: string, bucket: string, prefix: string) =>
    ["data-s3", realmId, sessionId, "objects", bucket, prefix] as const,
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
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: dataS3Keys.buckets(realmId, vars.sessionId) })
    },
  })
}

export function useS3Objects(
  realmId: string,
  sessionId: string | null,
  bucket: string,
  prefix: string
) {
  return useQuery({
    queryKey: dataS3Keys.objects(realmId, sessionId ?? "", bucket, prefix),
    queryFn: async () => {
      const qs = new URLSearchParams()
      if (prefix) qs.set("prefix", prefix)
      qs.set("delimiter", "/")
      return read<ApiDataS3ObjectList>(
        await fetch(
          `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/objects?${qs.toString()}`,
          { headers: { Accept: "application/json" } }
        )
      )
    },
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

export function usePutS3Object(realmId: string, sessionId: string | null, bucket: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      key: string
      file: File
      onProgress?: (progress: S3UploadProgress) => void
      partSizeBytes?: number
      multipartThresholdBytes?: number
    }) => {
      const sid = enc(sessionId ?? "")
      const bkt = enc(bucket)
      const qs = new URLSearchParams({ key: input.key })
      const contentType = input.file.type || "application/octet-stream"
      const threshold = input.multipartThresholdBytes ?? S3_MULTIPART_THRESHOLD_BYTES
      const partSize = Math.max(1, input.partSizeBytes ?? S3_MULTIPART_PART_BYTES)

      if (input.file.size <= threshold) {
        input.onProgress?.({ loaded: 0, total: input.file.size, part: 1, totalParts: 1 })
        const out = await read<{ bucket: string; key: string; etag: string | null }>(
          await fetch(`${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/object?${qs.toString()}`, {
            method: "PUT",
            headers: {
              Accept: "application/json",
              "content-type": contentType,
            },
            body: input.file,
          })
        )
        input.onProgress?.({ loaded: input.file.size, total: input.file.size, part: 1, totalParts: 1 })
        return out
      }

      const totalParts = Math.ceil(input.file.size / partSize)
      const init = await read<{ bucket: string; key: string; uploadId: string }>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads?${qs.toString()}`, {
          method: "POST",
          ...jsonBody({ contentType }),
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
            await fetch(
              `${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads/${uploadIdEnc}/parts/${partNumber}?${qs.toString()}`,
              {
                method: "PUT",
                headers: {
                  Accept: "application/json",
                  "content-type": "application/octet-stream",
                },
                body: chunk,
              }
            )
          )
          completedParts.push({ partNumber: partRes.partNumber, etag: partRes.etag })
          uploaded = end
          input.onProgress?.({ loaded: uploaded, total: input.file.size, part: partNumber, totalParts })
        }

        return await read<{ bucket: string; key: string; etag: string | null }>(
          await fetch(
            `${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads/${uploadIdEnc}/complete?${qs.toString()}`,
            {
              method: "POST",
              ...jsonBody({ parts: completedParts }),
            }
          )
        )
      } catch (err) {
        await fetch(
          `${realmBase(realmId)}/s3/sessions/${sid}/buckets/${bkt}/uploads/${uploadIdEnc}?${qs.toString()}`,
          { method: "DELETE", headers: { Accept: "application/json" } }
        ).catch(() => undefined)
        throw err
      }
    },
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
