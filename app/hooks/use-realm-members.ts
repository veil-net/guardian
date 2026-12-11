"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import { accountKeys } from "@/hooks/use-accounts"
import { realmKeys } from "@/hooks/use-realms"
import type {
  ApiProvisionedScopedAccount,
  ApiRealmMember,
  ProvisionScopedAccountBody,
} from "@/lib/guardian/api-types"
import { byId, jsonBody, read, retryUnlessAnswered, type ById } from "@/lib/query"

/**
 * Sub-realm scoped manager allocations, under their realm's key.
 *
 *     ["realms", realmId, "members"]   allocated members of that sub-realm, by id
 */
const realmMemberKeys = {
  forRealm: (realmId: string) => [...realmKeys.realm(realmId), "members"] as const,
}

const enc = encodeURIComponent

const realmMembersQuery = (realmId: string) =>
  queryOptions({
    queryKey: realmMemberKeys.forRealm(realmId),
    queryFn: async (): Promise<ById<ApiRealmMember>> =>
      byId(await read<ApiRealmMember[]>(await fetch(`/api/guardian/realms/${enc(realmId)}/members`))),
    retry: retryUnlessAnswered,
  })

function useRealmMembers(realmId: string, enabled: boolean) {
  return useQuery({ ...realmMembersQuery(realmId), enabled })
}

function useAddRealmMember(realmId: string) {
  return useMutation({
    mutationFn: async (body: { subject: string; access?: "viewer" | "operator" }) =>
      read<ApiRealmMember>(await fetch(`/api/guardian/realms/${enc(realmId)}/members`, { method: "POST", ...jsonBody(body) })),
    onSuccess: (member, _vars, _result, { client }) => {
      client.setQueryData<ById<ApiRealmMember>>(realmMemberKeys.forRealm(realmId), (map) =>
        map ? { ...map, [member.id]: member } : map
      )
    },
    onSettled: (_res, _err, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: accountKeys.accounts, exact: true }),
        client.invalidateQueries({ queryKey: accountKeys.events, exact: true }),
      ]),
  })
}

function useProvisionScopedAccount(realmId: string) {
  return useMutation({
    mutationFn: async (body: ProvisionScopedAccountBody) =>
      read<ApiProvisionedScopedAccount>(
        await fetch(`/api/guardian/realms/${enc(realmId)}/members/provision`, { method: "POST", ...jsonBody(body) })
      ),
    gcTime: 0,
    onSuccess: ({ member }, _vars, _result, { client }) => {
      client.setQueryData<ById<ApiRealmMember>>(realmMemberKeys.forRealm(realmId), (map) =>
        map ? { ...map, [member.id]: member } : map
      )
    },
    onSettled: (_res, _err, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: accountKeys.accounts, exact: true }),
        client.invalidateQueries({ queryKey: accountKeys.owners, exact: true }),
        client.invalidateQueries({ queryKey: accountKeys.events, exact: true }),
      ]),
  })
}

function useUpdateRealmMember(realmId: string) {
  return useMutation({
    mutationFn: async ({ subject, access }: { subject: string; access: "viewer" | "operator" }) =>
      read<ApiRealmMember>(
        await fetch(`/api/guardian/realms/${enc(realmId)}/members/${enc(subject)}`, {
          method: "PATCH",
          ...jsonBody({ access }),
        })
      ),
    onSuccess: (member, _vars, _result, { client }) => {
      client.setQueryData<ById<ApiRealmMember>>(realmMemberKeys.forRealm(realmId), (map) =>
        map ? { ...map, [member.id]: member } : map
      )
    },
  })
}

function useRemoveRealmMember(realmId: string) {
  return useMutation({
    mutationFn: async (subject: string) => {
      await read(await fetch(`/api/guardian/realms/${enc(realmId)}/members/${enc(subject)}`, { method: "DELETE" }))
    },
    onSuccess: (_res, subject, _result, { client }) => {
      client.setQueryData<ById<ApiRealmMember>>(realmMemberKeys.forRealm(realmId), (map) =>
        map ? Object.fromEntries(Object.entries(map).filter(([, m]) => m.subject !== subject)) : map
      )
    },
    onSettled: (_res, _err, _vars, _result, { client }) =>
      client.invalidateQueries({ queryKey: accountKeys.accounts, exact: true }),
  })
}

export {
  realmMemberKeys,
  realmMembersQuery,
  useAddRealmMember,
  useProvisionScopedAccount,
  useRealmMembers,
  useRemoveRealmMember,
  useUpdateRealmMember,
}
