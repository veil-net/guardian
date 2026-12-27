"use client"

import { queryOptions, useInfiniteQuery, useMutation, useQuery, type QueryClient } from "@tanstack/react-query"

import type {
  AgentTask,
  ApiAgentAccount,
  ApiAgentAccountChange,
  ApiAgentLink,
  ApiAgentSummary,
  ApiAgentRun,
  ApiAgentTask,
  ApiAuthorizeRequest,
  ApiLinkPreview,
  ApiLinkRefusal,
  ApiRotatedServiceAccount,
  UpdateServiceAccountBody,
} from "@/lib/guardian/api-types"
import type { AccountRealmScope } from "@/lib/guardian/types"
import { jsonBody, read, readOnce, recordQuery, retryUnlessAnswered } from "@/lib/query"
import { useRefresh } from "@/hooks/use-refresh"
import { putServiceAccount, serviceAccountKeys } from "@/hooks/use-service-accounts"

/**
 * A person's AI agent: their own account, what it does, its runs, and the AI
 * clients linked to it by OAuth. Each person's agent is their own; the
 * findings it writes are the realm's (`use-findings.ts`). Its account is an
 * ordinary service account too, so a write to it keeps Service accounts'
 * list and record (`use-service-accounts.ts`) current.
 *
 *     ["agent", "account"]                     the person's agent: its account, tasks, switch, return addresses
 *     ["agent", "account", "links"]            the AI clients linked to it
 *     ["agent", "tasks"]                       each task's schedule and check-in state
 *     ["agent", "runs", { task }]              a task's runs, newest first, 200 a page
 *     ["agent", "oauth", "preview", request]   what the approval page shows, read once
 *     ["agents"]                               every person's agent, for one who reads every service account
 */
const agentKeys = {
  account: ["agent", "account"] as const,
  links: ["agent", "account", "links"] as const,
  tasks: ["agent", "tasks"] as const,
  runs: (task: AgentTask) => ["agent", "runs", { task }] as const,
  linkPreview: (request: ApiAuthorizeRequest) => ["agent", "oauth", "preview", request] as const,
  everyone: ["agents"] as const,
}

const POLL = 60_000

/** `GET /agent/account`: the person's own agent, or none yet. */
function useAgentAccount(enabled: boolean) {
  return useQuery(
    queryOptions({
      queryKey: agentKeys.account,
      queryFn: async () => read<ApiAgentAccount>(await fetch("/api/guardian/agent/account")),
      retry: retryUnlessAnswered,
      enabled,
    })
  )
}

/** `GET /agents`: every person's agent, whose it is and its account; for one who reads every service account. */
function useAgents(enabled: boolean) {
  return useQuery(
    queryOptions({
      queryKey: agentKeys.everyone,
      queryFn: async () => read<ApiAgentSummary[]>(await fetch("/api/guardian/agents")),
      retry: retryUnlessAnswered,
      enabled,
    })
  )
}

/** `GET /agent/tasks`: each task's cadence and whether it checked in on time; polled where the page says. */
function useAgentTasks(enabled: boolean, poll = false) {
  return useQuery(
    queryOptions({
      queryKey: agentKeys.tasks,
      queryFn: async () => read<ApiAgentTask[]>(await fetch("/api/guardian/agent/tasks")),
      retry: retryUnlessAnswered,
      enabled,
      refetchInterval: poll ? POLL : false,
    })
  )
}

/** `GET /agent/runs?task=`: one task's check-ins, a log like any other, newest first; `fetchNextPage` reads older ones. */
function useAgentRuns(task: AgentTask) {
  return useInfiniteQuery(
    recordQuery<ApiAgentRun, ApiAgentRun, { task: string }>(agentKeys.runs(task), "/api/guardian/agent/runs", { task })
  )
}

/** `GET /agent/account/links`: the AI clients linked to the person's agent. */
function useAgentLinks(enabled: boolean) {
  return useQuery(
    queryOptions({
      queryKey: agentKeys.links,
      queryFn: async () => read<ApiAgentLink[]>(await fetch("/api/guardian/agent/account/links")),
      retry: retryUnlessAnswered,
      enabled,
    })
  )
}

/**
 * The account the API answered, kept without a secret: the cache never holds
 * one. Its service account goes into Service accounts' list where that is
 * loaded, made or replaced by id.
 */
function putAccount(client: QueryClient, change: ApiAgentAccountChange) {
  const { account, tasks, blockNodes, redirectUris, pausedByTasks, expiryByAdmin, withheld, mayHold } = change
  client.setQueryData<ApiAgentAccount>(agentKeys.account, {
    account,
    tasks,
    blockNodes,
    redirectUris,
    pausedByTasks,
    expiryByAdmin,
    withheld,
    mayHold,
  })
  if (account) putServiceAccount(client, account)
}

/** Each write to the agent's account is in Service accounts' record: the API's to say. */
const invalidateEvents = (client: QueryClient) =>
  void client.invalidateQueries({ queryKey: serviceAccountKeys.events, exact: true })

/** What turning a task on asks the first time: the account's name, its realms, whether it may block nodes. */
interface TurnOn {
  task: AgentTask
  name?: string
  realmScope?: AccountRealmScope
  realmIds?: string[]
  blockNodes?: boolean
}

/**
 * `POST /agent/tasks/:task/on`: makes the person's account the first time,
 * with its secret in the answer, once; afterwards widens it. The mutation
 * cache lets the answer go with the dialog that shows it.
 */
function useTurnOnTask() {
  return useMutation({
    mutationFn: async ({ task, ...body }: TurnOn) =>
      read<ApiAgentAccountChange>(
        await fetch(`/api/guardian/agent/tasks/${encodeURIComponent(task)}/on`, { method: "POST", ...jsonBody(body) })
      ),
    gcTime: 0,
    onSuccess: (change, _vars, _result, { client }) => putAccount(client, change),
    onSettled: (_data, _error, _vars, _result, { client }) => {
      void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true })
      invalidateEvents(client)
    },
  })
}

/** `POST /agent/tasks/:task/off`: takes away what only that task needed. */
function useTurnOffTask() {
  return useMutation({
    mutationFn: async (task: AgentTask) =>
      read<ApiAgentAccount>(
        await fetch(`/api/guardian/agent/tasks/${encodeURIComponent(task)}/off`, { method: "POST" })
      ),
    onSuccess: (account, _task, _result, { client }) => putAccount(client, account),
    onSettled: (_data, _error, _vars, _result, { client }) => {
      void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true })
      invalidateEvents(client)
    },
  })
}

/** `PUT /agent/tasks/:task`: how often a run is expected, which overdue is judged against. */
function useSetAgentCadence() {
  return useMutation({
    mutationFn: async ({ task, cadenceMinutes }: { task: AgentTask; cadenceMinutes: number }) =>
      read<{ task: AgentTask; cadenceMinutes: number }>(
        await fetch(`/api/guardian/agent/tasks/${encodeURIComponent(task)}`, {
          method: "PUT",
          ...jsonBody({ cadenceMinutes }),
        })
      ),
    onSuccess: ({ task, cadenceMinutes }, _vars, _result, { client }) =>
      client.setQueryData<ApiAgentTask[]>(agentKeys.tasks, (tasks) =>
        tasks?.map((t) => (t.task === task ? { ...t, cadenceMinutes } : t))
      ),
    // When it turns overdue moves with the cadence, and the change is in Service accounts' record: the API's to say.
    onSettled: (_data, _error, _vars, _result, { client }) => {
      void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true })
      invalidateEvents(client)
    },
  })
}

/** `PUT /agent/account/block`: whether the agent may block a node when its owner asks it to. */
function useSetBlockNodes() {
  return useMutation({
    mutationFn: async (blockNodes: boolean) =>
      read<ApiAgentAccount>(
        await fetch("/api/guardian/agent/account/block", { method: "PUT", ...jsonBody({ blockNodes }) })
      ),
    onSuccess: (account, _vars, _result, { client }) => putAccount(client, account),
    onSettled: (_data, _error, _vars, _result, { client }) => invalidateEvents(client),
  })
}

/** `PUT /agent/account/redirects`: where AI clients may send the person back after a link is approved. */
function useSetAgentRedirects() {
  return useMutation({
    mutationFn: async (redirectUris: string[]) =>
      read<string[]>(
        await fetch("/api/guardian/agent/account/redirects", { method: "PUT", ...jsonBody({ redirectUris }) })
      ),
    onSuccess: (redirectUris, _vars, _result, { client }) =>
      client.setQueryData<ApiAgentAccount>(agentKeys.account, (a) => (a ? { ...a, redirectUris } : a)),
    onSettled: (_data, _error, _vars, _result, { client }) => invalidateEvents(client),
  })
}

/**
 * `PATCH /agent/account`: its owner changes their agent's account as an admin
 * would on Service accounts (privileges, realms, enabled, expiry,
 * description), never beyond what they hold.
 */
function useChangeAgentAccount() {
  return useMutation({
    mutationFn: async (body: UpdateServiceAccountBody) =>
      read<ApiAgentAccount>(await fetch("/api/guardian/agent/account", { method: "PATCH", ...jsonBody(body) })),
    onSuccess: (account, _vars, _result, { client }) => putAccount(client, account),
    onSettled: (_data, _error, _vars, _result, { client }) => {
      void client.invalidateQueries({ queryKey: agentKeys.everyone, exact: true })
      // A privilege taken off can stop a task: their states are the API's to say.
      void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true })
      invalidateEvents(client)
    },
  })
}

/** `DELETE /agent/account`: its owner revokes it; every task shows off, and the next turned on makes a new one. */
function useRevokeAgentAccount() {
  return useMutation({
    mutationFn: async () => read<ApiAgentAccount>(await fetch("/api/guardian/agent/account", { method: "DELETE" })),
    onSuccess: (account, _vars, _result, { client }) => putAccount(client, account),
    onSettled: (_data, _error, _vars, _result, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all, exact: true })
      void client.invalidateQueries({ queryKey: agentKeys.everyone, exact: true })
      void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true })
      // The clients linked to it are cut off with it.
      void client.invalidateQueries({ queryKey: agentKeys.links, exact: true })
      invalidateEvents(client)
    },
  })
}

/** `POST /agent/account/rotate`: a new secret, shown once; the old one stops working. */
function useRotateAgentSecret() {
  return useMutation({
    mutationFn: async () =>
      read<ApiRotatedServiceAccount>(await fetch("/api/guardian/agent/account/rotate", { method: "POST" })),
    gcTime: 0,
    // When it was rotated, on Service accounts, and the record of it: the API's to say.
    onSettled: (_data, _error, _vars, _result, { client }) => {
      void client.invalidateQueries({ queryKey: serviceAccountKeys.all, exact: true })
      invalidateEvents(client)
    },
  })
}

/**
 * `DELETE /agent/account/links/:id`: the client's next refresh is refused; an
 * access token it already holds works until it expires.
 */
function useUnlinkClient() {
  return useMutation({
    mutationFn: async (id: string) =>
      read<void>(await fetch(`/api/guardian/agent/account/links/${encodeURIComponent(id)}`, { method: "DELETE" })),
    onSuccess: (_void, id, _result, { client }) =>
      client.setQueryData<ApiAgentLink[]>(agentKeys.links, (links) => links?.filter((l) => l.id !== id)),
    onSettled: (_data, _error, _vars, _result, { client }) => invalidateEvents(client),
  })
}

/** The Runs tab's refresh: the active product's runs (or both when omitted) and task state. */
function useRefreshRuns(task?: AgentTask) {
  const runKeys = task ? [agentKeys.runs(task)] : [agentKeys.runs("hunt"), agentKeys.runs("quantum-safety")]
  return useRefresh([...runKeys, agentKeys.tasks])
}

/**
 * The approval page's question, read once: the API checks the client and its
 * return address before anything is sent back, and a second read would only
 * ask again.
 */
const linkPreviewQuery = (request: ApiAuthorizeRequest) =>
  queryOptions({
    queryKey: agentKeys.linkPreview(request),
    queryFn: async () =>
      read<ApiLinkPreview | ApiLinkRefusal>(
        await fetch("/api/guardian/agent/oauth/preview", {
          method: "POST",
          ...jsonBody(request),
        })
      ),
    ...readOnce,
  })

function useLinkPreview(request: ApiAuthorizeRequest) {
  return useQuery(linkPreviewQuery(request))
}

/** The owner's answer: where the browser goes next, the client's return address with a code or `access_denied`. */
function useAnswerLink() {
  return useMutation({
    mutationFn: async (body: ApiAuthorizeRequest & { approve: boolean }) =>
      read<{ redirectTo: string }>(
        await fetch("/api/guardian/agent/oauth/approve", {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    gcTime: 0,
  })
}

export {
  useAgentAccount,
  useAgents,
  useAgentLinks,
  useAgentRuns,
  useAgentTasks,
  useAnswerLink,
  useChangeAgentAccount,
  useLinkPreview,
  useRefreshRuns,
  useRevokeAgentAccount,
  useRotateAgentSecret,
  useSetAgentCadence,
  useSetAgentRedirects,
  useSetBlockNodes,
  useTurnOffTask,
  useTurnOnTask,
  useUnlinkClient,
  type TurnOn,
}
