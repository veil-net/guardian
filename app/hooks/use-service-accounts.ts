"use client"

import { queryOptions, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"

import { useRefresh } from "@/hooks/use-refresh"
import type {
  ApiCreatedServiceAccount,
  ApiRotatedServiceAccount,
  ApiServiceAccount,
  ApiServiceAccountEvent,
  ApiServiceAccountsList,
  CreateServiceAccountBody,
  UpdateServiceAccountBody,
} from "@/lib/guardian/api-types"
import { jsonBody, read, recordQuery, retryUnlessAnswered, type RecordRange } from "@/lib/query"

export const serviceAccountKeys = {
  all: ["service-accounts"] as const,
  events: ["service-accounts", "events"] as const,
}

const enc = encodeURIComponent

export const serviceAccountsQuery = () =>
  queryOptions({
    queryKey: serviceAccountKeys.all,
    queryFn: async (): Promise<ApiServiceAccountsList> =>
      read<ApiServiceAccountsList>(await fetch("/api/guardian/service-accounts")),
    retry: retryUnlessAnswered,
  })

export function useServiceAccounts(enabled: boolean) {
  return useQuery({ ...serviceAccountsQuery(), enabled })
}

export function useRefreshServiceAccounts() {
  return useRefresh([serviceAccountKeys.all])
}

/** Service account lifecycle record, newest first, a page at a time. */
export function useServiceAccountEvents(enabled: boolean) {
  return useInfiniteQuery({
    ...recordQuery<ApiServiceAccountEvent>(serviceAccountKeys.events, "/api/guardian/service-accounts/events"),
    enabled,
  })
}

export const serviceAccountEventsCsvHref = (range: RecordRange = {}) =>
  `/api/guardian/service-accounts/events.csv?${new URLSearchParams({ ...range })}`

export function useCreateServiceAccount() {
  return useMutation({
    mutationFn: async (body: CreateServiceAccountBody) =>
      read<ApiCreatedServiceAccount>(await fetch("/api/guardian/service-accounts", { method: "POST", ...jsonBody(body) })),
    // Secret is shown once and never cached beyond the active dialog.
    gcTime: 0,
    onSettled: (_res, _err, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}

export function useUpdateServiceAccount() {
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & UpdateServiceAccountBody) =>
      read<ApiServiceAccount>(await fetch(`/api/guardian/service-accounts/${enc(id)}`, { method: "PATCH", ...jsonBody(body) })),
    onSettled: (_res, _err, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}

export function useRotateServiceAccountSecret() {
  return useMutation({
    mutationFn: async (id: string) =>
      read<ApiRotatedServiceAccount>(await fetch(`/api/guardian/service-accounts/${enc(id)}/rotate`, { method: "POST" })),
    gcTime: 0,
    onSettled: (_res, _err, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}

export function useDeleteServiceAccount() {
  return useMutation({
    mutationFn: async (id: string) => {
      await read(await fetch(`/api/guardian/service-accounts/${enc(id)}`, { method: "DELETE" }))
    },
    onSettled: (_res, _err, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}
