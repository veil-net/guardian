"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import type {
  ApiJitGrant,
  ApiJitGrantStatus,
  ApiRequestJitBody,
  ApiRevokeJitResult,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

const enc = encodeURIComponent
const base = (realmId: string) => `/api/guardian/realms/${enc(realmId)}/jit-grants`

export const jitKeys = {
  all: (realmId: string) => [...realmKeys.realm(realmId), "jit-grants"] as const,
  list: (realmId: string, status?: ApiJitGrantStatus) =>
    [...jitKeys.all(realmId), { status: status ?? "all" }] as const,
}

export function useRealmJitGrants(
  realmId: string,
  options?: { status?: ApiJitGrantStatus; enabled?: boolean }
) {
  const qs = new URLSearchParams()
  if (options?.status) qs.set("status", options.status)
  const suffix = qs.toString() ? `?${qs.toString()}` : ""

  return useQuery({
    queryKey: jitKeys.list(realmId, options?.status),
    queryFn: async () => read<ApiJitGrant[]>(await fetch(`${base(realmId)}${suffix}`)),
    enabled: Boolean(realmId) && (options?.enabled ?? true),
    retry: retryUnlessAnswered,
  })
}

export function useRequestJitGrant(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: ApiRequestJitBody) =>
      read<ApiJitGrant>(await fetch(`${base(realmId)}/requests`, { method: "POST", ...jsonBody(body) })),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: jitKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useCreateJitGrant(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: ApiRequestJitBody) =>
      read<ApiJitGrant>(await fetch(base(realmId), { method: "POST", ...jsonBody(body) })),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: jitKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useApproveJitGrant(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) =>
      read<ApiJitGrant>(await fetch(`${base(realmId)}/${enc(id)}/approve`, { method: "POST" })),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: jitKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useDenyJitGrant(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason?: string }) =>
      read<ApiJitGrant>(
        await fetch(`${base(realmId)}/${enc(id)}/deny`, {
          method: "POST",
          ...jsonBody(reason ? { reason } : {}),
        })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: jitKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useExtendJitGrant(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, notAfter }: { id: string; notAfter: string }) =>
      read<ApiJitGrant>(
        await fetch(`${base(realmId)}/${enc(id)}/extend`, {
          method: "POST",
          ...jsonBody({ notAfter }),
        })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: jitKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useRevokeJitGrant(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason?: string }) =>
      read<ApiRevokeJitResult>(
        await fetch(`${base(realmId)}/${enc(id)}/revoke`, {
          method: "POST",
          ...jsonBody(reason ? { reason } : {}),
        })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: jitKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}
