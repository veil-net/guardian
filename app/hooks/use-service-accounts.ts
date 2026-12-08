"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import { useRefresh } from "@/hooks/use-refresh"
import type {
  ApiCreatedServiceAccount,
  ApiRotatedServiceAccount,
  ApiServiceAccount,
  ApiServiceAccountsList,
  CreateServiceAccountBody,
  UpdateServiceAccountBody,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

export const serviceAccountKeys = {
  all: ["service-accounts"] as const,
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

export function useCreateServiceAccount() {
  return useMutation({
    mutationFn: async (body: CreateServiceAccountBody) =>
      read<ApiCreatedServiceAccount>(await fetch("/api/guardian/service-accounts", { method: "POST", ...jsonBody(body) })),
    // Secret is shown once and never cached beyond the active dialog.
    gcTime: 0,
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}

export function useUpdateServiceAccount() {
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & UpdateServiceAccountBody) =>
      read<ApiServiceAccount>(await fetch(`/api/guardian/service-accounts/${enc(id)}`, { method: "PATCH", ...jsonBody(body) })),
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}

export function useRotateServiceAccountSecret() {
  return useMutation({
    mutationFn: async (id: string) =>
      read<ApiRotatedServiceAccount>(await fetch(`/api/guardian/service-accounts/${enc(id)}/rotate`, { method: "POST" })),
    gcTime: 0,
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}

export function useDeleteServiceAccount() {
  return useMutation({
    mutationFn: async (id: string) => {
      await read(await fetch(`/api/guardian/service-accounts/${enc(id)}`, { method: "DELETE" }))
    },
    onSuccess: (_res, _vars, _ctx, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all })
    },
  })
}
