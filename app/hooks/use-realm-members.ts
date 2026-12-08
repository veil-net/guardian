"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import { accountKeys } from "@/hooks/use-accounts"
import type {
  ApiProvisionedScopedAccount,
  ApiRealmMember,
  ProvisionScopedAccountBody,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

export const realmMemberKeys = {
  forRealm: (realmId: string) => ["realms", realmId, "members"] as const,
}

const enc = encodeURIComponent

export const realmMembersQuery = (realmId: string) =>
  queryOptions({
    queryKey: realmMemberKeys.forRealm(realmId),
    queryFn: async (): Promise<ApiRealmMember[]> =>
      read<ApiRealmMember[]>(await fetch(`/api/guardian/realms/${enc(realmId)}/members`)),
    retry: retryUnlessAnswered,
  })

export function useRealmMembers(realmId: string, enabled: boolean) {
  return useQuery({ ...realmMembersQuery(realmId), enabled })
}

export function useAddRealmMember(realmId: string) {
  return useMutation({
    mutationFn: async (body: { subject: string; access?: "viewer" | "operator" }) =>
      read<ApiRealmMember>(await fetch(`/api/guardian/realms/${enc(realmId)}/members`, { method: "POST", ...jsonBody(body) })),
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: realmMemberKeys.forRealm(realmId) })
      void client.invalidateQueries({ queryKey: accountKeys.accounts })
    },
  })
}

export function useProvisionScopedAccount(realmId: string) {
  return useMutation({
    mutationFn: async (body: ProvisionScopedAccountBody) =>
      read<ApiProvisionedScopedAccount>(
        await fetch(`/api/guardian/realms/${enc(realmId)}/members/provision`, { method: "POST", ...jsonBody(body) })
      ),
    gcTime: 0,
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: realmMemberKeys.forRealm(realmId) })
      void client.invalidateQueries({ queryKey: accountKeys.accounts })
    },
  })
}

export function useUpdateRealmMember(realmId: string) {
  return useMutation({
    mutationFn: async ({ subject, access }: { subject: string; access: "viewer" | "operator" }) =>
      read<ApiRealmMember>(
        await fetch(`/api/guardian/realms/${enc(realmId)}/members/${enc(subject)}`, {
          method: "PATCH",
          ...jsonBody({ access }),
        })
      ),
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: realmMemberKeys.forRealm(realmId) })
      void client.invalidateQueries({ queryKey: accountKeys.accounts })
    },
  })
}

export function useRemoveRealmMember(realmId: string) {
  return useMutation({
    mutationFn: async (subject: string) => {
      await read(await fetch(`/api/guardian/realms/${enc(realmId)}/members/${enc(subject)}`, { method: "DELETE" }))
    },
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: realmMemberKeys.forRealm(realmId) })
      void client.invalidateQueries({ queryKey: accountKeys.accounts })
    },
  })
}
