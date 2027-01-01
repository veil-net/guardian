"use client"

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"

import { settleRecord } from "@/hooks/use-control"
import {
  dataAuditQuery,
  type ApiDataAcl,
  type ApiDataAuditPage,
  type ApiDataBucket,
  type ApiDataClusterHealth,
  type ApiDataFreeze,
  type ApiDataSimulationResult,
  type CreateDataAclInput,
  type CreateDataBucketInput,
  type CreateDataFreezeInput,
  type DataAuditFilters,
  type SimulateDataAclInput,
  type UpdateDataAclInput,
  type UpdateDataBucketInput,
} from "@/lib/guardian/data"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

const enc = encodeURIComponent
const realmBase = (realmId: string) => `/api/guardian/realms/${enc(realmId)}/data`

export const dataKeys = {
  root: ["data"] as const,
  cluster: (realmId: string | "all") => ["data", "cluster", realmId] as const,
  buckets: (realmId: string) => ["data", "buckets", realmId] as const,
  acls: (realmId: string) => ["data", "acls", realmId] as const,
  freezes: (realmId: string) => ["data", "freezes", realmId] as const,
  auditAll: ["data", "audit"] as const,
  audit: (realmId: string | "all", filters: DataAuditFilters) =>
    ["data", "audit", realmId, filters] as const,
}

export function useDataCluster(realmId: string | "all", enabled = true) {
  return useQuery({
    queryKey: dataKeys.cluster(realmId),
    queryFn: async () =>
      read<ApiDataClusterHealth>(
        await fetch(realmId === "all" ? "/api/guardian/data/cluster" : `${realmBase(realmId)}/cluster`)
      ),
    enabled: Boolean(realmId) && enabled,
    retry: retryUnlessAnswered,
  })
}

export function useDataBuckets(realmId: string, enabled = true) {
  return useQuery({
    queryKey: dataKeys.buckets(realmId),
    queryFn: async () => read<ApiDataBucket[]>(await fetch(`${realmBase(realmId)}/buckets`)),
    enabled: Boolean(realmId) && enabled,
    retry: retryUnlessAnswered,
  })
}

export function useRealmsDataBuckets(realmIds: string[], enabled = true) {
  const results = useQueries({
    queries: realmIds.map((realmId) => ({
      queryKey: dataKeys.buckets(realmId),
      queryFn: async () => read<ApiDataBucket[]>(await fetch(`${realmBase(realmId)}/buckets`)),
      enabled: Boolean(realmId) && enabled,
      retry: retryUnlessAnswered,
    })),
  })
  const byRealm = new Map(realmIds.map((id, i) => [id, results[i]]))
  return {
    buckets: results.flatMap((q) => q.data ?? []),
    isPending: results.some((q) => q.isPending),
    error: results.find((q) => q.error)?.error ?? null,
    byRealm,
  }
}

export function useDataAcls(realmId: string, enabled = true) {
  return useQuery({
    queryKey: dataKeys.acls(realmId),
    queryFn: async () => read<ApiDataAcl[]>(await fetch(`${realmBase(realmId)}/acls`)),
    enabled: Boolean(realmId) && enabled,
    retry: retryUnlessAnswered,
  })
}

export function useDataFreezes(realmId: string, enabled = true) {
  return useQuery({
    queryKey: dataKeys.freezes(realmId),
    queryFn: async () => read<ApiDataFreeze[]>(await fetch(`${realmBase(realmId)}/freezes`)),
    enabled: Boolean(realmId) && enabled,
    retry: retryUnlessAnswered,
  })
}

export function useRealmsDataFreezes(realmIds: string[], enabled = true) {
  const results = useQueries({
    queries: realmIds.map((realmId) => ({
      queryKey: dataKeys.freezes(realmId),
      queryFn: async () => read<ApiDataFreeze[]>(await fetch(`${realmBase(realmId)}/freezes`)),
      enabled: Boolean(realmId) && enabled,
      retry: retryUnlessAnswered,
    })),
  })
  return {
    freezes: results.flatMap((q) => q.data ?? []),
    isPending: results.some((q) => q.isPending),
    error: results.find((q) => q.error)?.error ?? null,
    refetchAll: () => Promise.all(results.map((q) => q.refetch())),
  }
}

export function useDataAudit(
  realmId: string | "all",
  filters: DataAuditFilters,
  enabled = true
) {
  return useQuery({
    queryKey: dataKeys.audit(realmId, filters),
    queryFn: async () =>
      read<ApiDataAuditPage>(
        await fetch(
          realmId === "all"
            ? `/api/guardian/data/audit${dataAuditQuery(filters)}`
            : `${realmBase(realmId)}/audit${dataAuditQuery(filters)}`
        )
      ),
    enabled: Boolean(realmId) && enabled,
    retry: retryUnlessAnswered,
  })
}

export function invalidateRealmS3Buckets(client: ReturnType<typeof useQueryClient>, realmId: string) {
  return client.invalidateQueries({
    queryKey: ["data-s3", realmId],
    predicate: (q) => q.queryKey[3] === "buckets",
  })
}

function invalidateRealmData(client: ReturnType<typeof useQueryClient>, realmId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: dataKeys.cluster("all") }),
    client.invalidateQueries({ queryKey: dataKeys.cluster(realmId) }),
    client.invalidateQueries({ queryKey: dataKeys.buckets(realmId) }),
    client.invalidateQueries({ queryKey: dataKeys.acls(realmId) }),
    client.invalidateQueries({ queryKey: dataKeys.freezes(realmId) }),
    settleRecord(client, realmId),
  ])
}

export function useCreateDataBucket(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: CreateDataBucketInput) =>
      read<ApiDataBucket>(
        await fetch(`${realmBase(realmId)}/buckets`, { method: "POST", ...jsonBody(body) })
      ),
    onSettled: () =>
      Promise.all([invalidateRealmData(client, realmId), invalidateRealmS3Buckets(client, realmId)]),
  })
}

export function useUpdateDataBucket(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ bucketId, body }: { bucketId: string; body: UpdateDataBucketInput }) =>
      read<ApiDataBucket>(
        await fetch(`${realmBase(realmId)}/buckets/${enc(bucketId)}`, {
          method: "PUT",
          ...jsonBody(body),
        })
      ),
    onSettled: () => invalidateRealmData(client, realmId),
  })
}

export function useDeleteDataBucket(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (bucketId: string) =>
      read<{ id: string; deleted: true }>(
        await fetch(`${realmBase(realmId)}/buckets/${enc(bucketId)}`, { method: "DELETE" })
      ),
    onSettled: () =>
      Promise.all([invalidateRealmData(client, realmId), invalidateRealmS3Buckets(client, realmId)]),
  })
}

export function useCreateDataAcl(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: CreateDataAclInput) =>
      read<ApiDataAcl>(
        await fetch(`${realmBase(realmId)}/acls`, { method: "POST", ...jsonBody(body) })
      ),
    onSettled: () => invalidateRealmData(client, realmId),
  })
}

export function useUpdateDataAcl(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ aclId, body }: { aclId: string; body: UpdateDataAclInput }) =>
      read<ApiDataAcl>(
        await fetch(`${realmBase(realmId)}/acls/${enc(aclId)}`, {
          method: "PUT",
          ...jsonBody(body),
        })
      ),
    onSettled: () => invalidateRealmData(client, realmId),
  })
}

export function useDeleteDataAcl(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (aclId: string) =>
      read<{ id: string; status: "deleted"; reached: number }>(
        await fetch(`${realmBase(realmId)}/acls/${enc(aclId)}`, { method: "DELETE" })
      ),
    onSettled: () => invalidateRealmData(client, realmId),
  })
}

export function useSimulateDataAcl(realmId: string) {
  return useMutation({
    mutationFn: async (body: SimulateDataAclInput) =>
      read<ApiDataSimulationResult>(
        await fetch(`${realmBase(realmId)}/acls/simulate`, { method: "POST", ...jsonBody(body) })
      ),
  })
}

export function useCreateDataFreeze(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: CreateDataFreezeInput) =>
      read<ApiDataFreeze>(
        await fetch(`${realmBase(realmId)}/freezes`, { method: "POST", ...jsonBody(body) })
      ),
    onSettled: () => invalidateRealmData(client, realmId),
  })
}

export function useInvalidateDataAudit() {
  const client = useQueryClient()
  return (realmId: string | "all", filters: DataAuditFilters) =>
    client.invalidateQueries({ queryKey: dataKeys.audit(realmId, filters), exact: true })
}

export function useDeleteDataFreeze(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (freezeId: string) =>
      read<{ id: string; status: "deleted"; reached: number }>(
        await fetch(`${realmBase(realmId)}/freezes/${enc(freezeId)}`, { method: "DELETE" })
      ),
    onSettled: () => invalidateRealmData(client, realmId),
  })
}
