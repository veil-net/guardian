"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import type {
  ApiReplaceBootstrapAdminResult,
  ApiStackChecklistRecord,
  StackChecklistKey,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

export const checklistKeys = {
  all: ["guardian", "checklist"] as const,
}

export const stackChecklistQuery = () =>
  queryOptions({
    queryKey: checklistKeys.all,
    queryFn: async (): Promise<Record<StackChecklistKey, ApiStackChecklistRecord>> => {
      const res = await read<{ items: ApiStackChecklistRecord[] }>(
        await fetch("/api/guardian/guardian/checklist")
      )
      return Object.fromEntries(res.items.map((item) => [item.key, item])) as Record<
        StackChecklistKey,
        ApiStackChecklistRecord
      >
    },
    retry: retryUnlessAnswered,
  })

export function useStackChecklist(enabled: boolean) {
  return useQuery({ ...stackChecklistQuery(), enabled })
}

export interface ReplaceBootstrapAdminBody {
  bootstrapUsername?: string
  bootstrapPassword: string
  username: string
  password: string
  firstName?: string
  lastName?: string
  email?: string
}

export function useReplaceBootstrapAdmin() {
  return useMutation({
    mutationFn: async (body: ReplaceBootstrapAdminBody) =>
      read<ApiReplaceBootstrapAdminResult>(
        await fetch("/api/guardian/guardian/checklist/bootstrap-admin/replace", {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    gcTime: 0,
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: checklistKeys.all })
    },
  })
}

export function useAttestChecklist() {
  return useMutation({
    mutationFn: async ({ key, note }: { key: StackChecklistKey; note?: string }) =>
      read<ApiStackChecklistRecord>(
        await fetch(`/api/guardian/guardian/checklist/${encodeURIComponent(key)}/attest`, {
          method: "POST",
          ...jsonBody({ note }),
        })
      ),
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: checklistKeys.all })
    },
  })
}

export function useClearChecklist() {
  return useMutation({
    mutationFn: async (key: StackChecklistKey) =>
      read<void>(
        await fetch(`/api/guardian/guardian/checklist/${encodeURIComponent(key)}`, {
          method: "DELETE",
        })
      ),
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: checklistKeys.all })
    },
  })
}
