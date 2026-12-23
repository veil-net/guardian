"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import type {
  ApiCreatePolicyBody,
  ApiPolicy,
  ApiPolicyKind,
  ApiPolicyStatus,
  ApiPromoteToBlockResult,
  ApiSimulateRulesBody,
  ApiSimulationResult,
  ApiUpdatePolicyBody,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

const enc = encodeURIComponent
const base = (realmId: string) => `/api/guardian/realms/${enc(realmId)}/policies`

export const policyKeys = {
  all: (realmId: string) => [...realmKeys.realm(realmId), "policies"] as const,
  list: (realmId: string, kind?: ApiPolicyKind, status?: ApiPolicyStatus) =>
    [...policyKeys.all(realmId), { kind: kind ?? "all", status: status ?? "live" }] as const,
}

export function useRealmPolicies(
  realmId: string,
  options?: { kind?: ApiPolicyKind; status?: ApiPolicyStatus; enabled?: boolean }
) {
  const qs = new URLSearchParams()
  if (options?.kind) qs.set("kind", options.kind)
  if (options?.status) qs.set("status", options.status)
  const suffix = qs.toString() ? `?${qs.toString()}` : ""

  return useQuery({
    queryKey: policyKeys.list(realmId, options?.kind, options?.status),
    queryFn: async () => read<ApiPolicy[]>(await fetch(`${base(realmId)}${suffix}`)),
    enabled: Boolean(realmId) && (options?.enabled ?? true),
    retry: retryUnlessAnswered,
  })
}

export function useCreatePolicy(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: ApiCreatePolicyBody) =>
      read<ApiPolicy>(await fetch(base(realmId), { method: "POST", ...jsonBody(body) })),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: policyKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useUpdatePolicy(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ policyId, body }: { policyId: string; body: ApiUpdatePolicyBody }) =>
      read<ApiPolicy>(
        await fetch(`${base(realmId)}/${enc(policyId)}`, { method: "PUT", ...jsonBody(body) })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: policyKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useDeletePolicy(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (policyId: string) =>
      read<{ id: string; status: ApiPolicyStatus; reached: number }>(
        await fetch(`${base(realmId)}/${enc(policyId)}`, { method: "DELETE" })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: policyKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useExtendPolicy(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ policyId, notAfter }: { policyId: string; notAfter: string }) =>
      read<ApiPolicy>(
        await fetch(`${base(realmId)}/${enc(policyId)}/extend`, {
          method: "POST",
          ...jsonBody({ notAfter }),
        })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: policyKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function usePromotePolicyToBlock(realmId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ policyId, reason }: { policyId: string; reason: string }) =>
      read<ApiPromoteToBlockResult>(
        await fetch(`${base(realmId)}/${enc(policyId)}/promote-to-block`, {
          method: "POST",
          ...jsonBody({ reason }),
        })
      ),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: policyKeys.all(realmId) }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "blocks"] }),
        client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
      ]),
  })
}

export function useSimulateRules(realmId: string) {
  return useMutation({
    mutationFn: async (body: ApiSimulateRulesBody) =>
      read<ApiSimulationResult>(
        await fetch(`${base(realmId)}/rules/simulate`, { method: "POST", ...jsonBody(body) })
      ),
  })
}
