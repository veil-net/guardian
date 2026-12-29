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
        })
      ),
  })
}

export function useS3Buckets(realmId: string, sessionId: string | null) {
  return useQuery({
    queryKey: dataS3Keys.buckets(realmId, sessionId ?? ""),
    queryFn: async () =>
      read<ApiDataS3BucketItem[]>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets`)
      ),
    enabled: Boolean(realmId && sessionId),
    retry: retryUnlessAnswered,
  })
}

export function useCreateS3Bucket(realmId: string, sessionId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (name: string) =>
      read<{ name: string; created: boolean }>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets`, {
          method: "POST",
          ...jsonBody({ name }),
        })
      ),
    onSuccess: () => {
      if (sessionId) {
        void qc.invalidateQueries({ queryKey: dataS3Keys.buckets(realmId, sessionId) })
      }
    },
  })
}

export function useCreateS3BucketInSession(realmId: string) {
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

export function useDeleteS3Bucket(realmId: string, sessionId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (bucket: string) =>
      read<{ name: string; deleted: boolean }>(
        await fetch(`${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}`, {
          method: "DELETE",
        })
      ),
    onSuccess: () => {
      if (sessionId) {
        void qc.invalidateQueries({ queryKey: dataS3Keys.buckets(realmId, sessionId) })
      }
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
          `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/objects?${qs.toString()}`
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
          `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/object/head?${qs.toString()}`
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
    mutationFn: async (input: { key: string; file: File }) => {
      const qs = new URLSearchParams({ key: input.key })
      return read<{ bucket: string; key: string; etag: string | null }>(
        await fetch(
          `${realmBase(realmId)}/s3/sessions/${enc(sessionId ?? "")}/buckets/${enc(bucket)}/object?${qs.toString()}`,
          {
            method: "PUT",
            headers: { "content-type": input.file.type || "application/octet-stream" },
            body: input.file,
          }
        )
      )
    },
    onSuccess: () => {
      if (sessionId) {
        void qc.invalidateQueries({ queryKey: ["data-s3", realmId, sessionId, "objects", bucket] })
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
          { method: "DELETE" }
        )
      )
    },
    onSuccess: () => {
      if (sessionId) {
        void qc.invalidateQueries({ queryKey: ["data-s3", realmId, sessionId, "objects", bucket] })
      }
    },
  })
}
