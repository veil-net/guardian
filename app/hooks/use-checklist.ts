"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import { accountKeys } from "@/hooks/use-accounts"
import { guardianKeys } from "@/hooks/use-guardian"
import type {
  ApiReplaceBootstrapAdminResult,
  ApiStackChecklistRecord,
  StackChecklistKey,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

/**
 * Post-install operational checklist records, under the guardian root key.
 *
 *     ["guardian", "checklist"]   completed checklist records, by key
 */
const checklistKeys = {
  all: [...guardianKeys.guardian, "checklist"] as const,
}

type ChecklistMap = Partial<Record<StackChecklistKey, ApiStackChecklistRecord>>

const stackChecklistQuery = () =>
  queryOptions({
    queryKey: checklistKeys.all,
    queryFn: async (): Promise<ChecklistMap> => {
      const res = await read<{ items: ApiStackChecklistRecord[] }>(
        await fetch("/api/guardian/guardian/checklist")
      )
      return Object.fromEntries(res.items.map((item) => [item.key, item])) as ChecklistMap
    },
    retry: retryUnlessAnswered,
  })

function useStackChecklist(enabled: boolean) {
  return useQuery({ ...stackChecklistQuery(), enabled })
}

interface ReplaceBootstrapAdminBody {
  bootstrapUsername?: string
  bootstrapPassword: string
  username: string
  password: string
  firstName?: string
  lastName?: string
  email?: string
}

function useReplaceBootstrapAdmin() {
  return useMutation({
    mutationFn: async (body: ReplaceBootstrapAdminBody) =>
      read<ApiReplaceBootstrapAdminResult>(
        await fetch("/api/guardian/guardian/checklist/bootstrap-admin/replace", {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    gcTime: 0,
    onSuccess: (record, _vars, _result, { client }) => {
      client.setQueryData<ChecklistMap>(checklistKeys.all, (map) => (map ? { ...map, [record.key]: record } : map))
    },
    onSettled: (_res, _err, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: accountKeys.accounts, exact: true }),
        client.invalidateQueries({ queryKey: accountKeys.owners, exact: true }),
        client.invalidateQueries({ queryKey: accountKeys.events, exact: true }),
      ]),
  })
}

function useAttestChecklist() {
  return useMutation({
    mutationFn: async ({ key, note }: { key: StackChecklistKey; note?: string }) =>
      read<ApiStackChecklistRecord>(
        await fetch(`/api/guardian/guardian/checklist/${encodeURIComponent(key)}/attest`, {
          method: "POST",
          ...jsonBody({ note }),
        })
      ),
    onSuccess: (record, _vars, _result, { client }) => {
      client.setQueryData<ChecklistMap>(checklistKeys.all, (map) => (map ? { ...map, [record.key]: record } : map))
    },
  })
}

function useClearChecklist() {
  return useMutation({
    mutationFn: async (key: StackChecklistKey) =>
      read<void>(
        await fetch(`/api/guardian/guardian/checklist/${encodeURIComponent(key)}`, {
          method: "DELETE",
        })
      ),
    onSuccess: (_res, key, _result, { client }) => {
      client.setQueryData<ChecklistMap>(checklistKeys.all, (map) => {
        if (!map) return map
        const rest = { ...map }
        delete rest[key]
        return rest
      })
    },
  })
}

export {
  checklistKeys,
  stackChecklistQuery,
  useAttestChecklist,
  useClearChecklist,
  useReplaceBootstrapAdmin,
  useStackChecklist,
  type ReplaceBootstrapAdminBody,
}
