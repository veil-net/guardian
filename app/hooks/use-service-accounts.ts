"use client"

import { queryOptions, useInfiniteQuery, useMutation, useQuery, type QueryClient } from "@tanstack/react-query"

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

/**
 * MCP / automation service accounts and their lifecycle record.
 *
 *     ["service-accounts"]           list metadata + every service account
 *     ["service-accounts", "events"] lifecycle record, newest first
 */
const serviceAccountKeys = {
  all: ["service-accounts"] as const,
  events: ["service-accounts", "events"] as const,
}

const enc = encodeURIComponent

/** A service account the API answered, into the list where it is loaded: replaced by id, or new at its head. */
function putServiceAccount(client: QueryClient, account: ApiServiceAccount) {
  client.setQueryData<ApiServiceAccountsList>(serviceAccountKeys.all, (list) =>
    list
      ? {
          ...list,
          serviceAccounts: list.serviceAccounts.some((s) => s.id === account.id)
            ? list.serviceAccounts.map((s) => (s.id === account.id ? account : s))
            : [account, ...list.serviceAccounts],
        }
      : list
  )
}

const serviceAccountsQuery = () =>
  queryOptions({
    queryKey: serviceAccountKeys.all,
    queryFn: async (): Promise<ApiServiceAccountsList> =>
      read<ApiServiceAccountsList>(await fetch("/api/guardian/service-accounts")),
    retry: retryUnlessAnswered,
  })

function useServiceAccounts(enabled: boolean) {
  return useQuery({ ...serviceAccountsQuery(), enabled })
}

function useRefreshServiceAccounts() {
  return useRefresh([serviceAccountKeys.all])
}

/** Service account lifecycle record, newest first, a page at a time. */
function useServiceAccountEvents(enabled: boolean) {
  return useInfiniteQuery({
    ...recordQuery<ApiServiceAccountEvent>(serviceAccountKeys.events, "/api/guardian/service-accounts/events"),
    enabled,
  })
}

const serviceAccountEventsCsvHref = (range: RecordRange = {}) =>
  `/api/guardian/service-accounts/events.csv?${new URLSearchParams({ ...range })}`

function useCreateServiceAccount() {
  return useMutation({
    mutationFn: async (body: CreateServiceAccountBody) =>
      read<ApiCreatedServiceAccount>(await fetch("/api/guardian/service-accounts", { method: "POST", ...jsonBody(body) })),
    // Secret is shown once and never cached beyond the active dialog.
    gcTime: 0,
    onSuccess: ({ serviceAccount }, _vars, _result, { client }) => putServiceAccount(client, serviceAccount),
    onSettled: (_res, _err, _vars, _result, { client }) =>
      client.invalidateQueries({ queryKey: serviceAccountKeys.events, exact: true }),
  })
}

/**
 * A person's own agent's keys, `use-agent.ts`'s `agentKeys` (that file reads this one, so it is not imported): its
 * account and links under `["agent", "account"]`, its tasks, and every person's agent (`["agents"]`). An agent is a
 * service account, so a change made to one here is the agent's too; its runs and a link's preview are not.
 */
const AGENT_ACCOUNT = ["agent", "account"] as const
const AGENT_TASKS = ["agent", "tasks"] as const
const AGENTS = ["agents"] as const

const invalidateAgents = (client: QueryClient) =>
  Promise.all([
    client.invalidateQueries({ queryKey: AGENT_ACCOUNT }),
    client.invalidateQueries({ queryKey: AGENT_TASKS, exact: true }),
    client.invalidateQueries({ queryKey: AGENTS, exact: true }),
  ])

function useUpdateServiceAccount() {
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & UpdateServiceAccountBody) =>
      read<ApiServiceAccount>(await fetch(`/api/guardian/service-accounts/${enc(id)}`, { method: "PATCH", ...jsonBody(body) })),
    onSuccess: (updated, _vars, _result, { client }) => putServiceAccount(client, updated),
    onSettled: (_res, _err, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: serviceAccountKeys.events, exact: true }),
        // The account may be an agent (`use-agent.ts`): what it says an admin took off, and its tasks, change with it.
        invalidateAgents(client),
      ]),
  })
}

function useRotateServiceAccountSecret() {
  return useMutation({
    mutationFn: async (id: string) =>
      read<ApiRotatedServiceAccount>(await fetch(`/api/guardian/service-accounts/${enc(id)}/rotate`, { method: "POST" })),
    gcTime: 0,
    onSettled: (_res, _err, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: serviceAccountKeys.all, exact: true }),
        client.invalidateQueries({ queryKey: serviceAccountKeys.events, exact: true }),
        invalidateAgents(client),
      ]),
  })
}

function useDeleteServiceAccount() {
  return useMutation({
    mutationFn: async (id: string) => {
      await read(await fetch(`/api/guardian/service-accounts/${enc(id)}`, { method: "DELETE" }))
    },
    onSuccess: (_res, id, _result, { client }) => {
      const revokedAt = new Date().toISOString()
      client.setQueryData<ApiServiceAccountsList>(serviceAccountKeys.all, (list) =>
        list
          ? {
              ...list,
              serviceAccounts: list.serviceAccounts.map((s) =>
                s.id === id ? { ...s, enabled: false, revoked: true, revokedAt: s.revokedAt ?? revokedAt } : s
              ),
            }
          : list
      )
    },
    onSettled: (_res, _err, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: serviceAccountKeys.all, exact: true }),
        client.invalidateQueries({ queryKey: serviceAccountKeys.events, exact: true }),
        // A revoked agent's owner sees it gone, and every task off.
        invalidateAgents(client),
      ]),
  })
}

export {
  putServiceAccount,
  serviceAccountEventsCsvHref,
  serviceAccountKeys,
  serviceAccountsQuery,
  useCreateServiceAccount,
  useDeleteServiceAccount,
  useRefreshServiceAccounts,
  useRotateServiceAccountSecret,
  useServiceAccountEvents,
  useServiceAccounts,
  useUpdateServiceAccount,
}
