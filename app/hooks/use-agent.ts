"use client"

import { infiniteQueryOptions, queryOptions, useInfiniteQuery, useMutation, useQuery, type QueryClient } from "@tanstack/react-query"

import type {
  AgentTask,
  ApiAgentAccount,
  ApiAgentAccountChange,
  ApiAgentLink,
  ApiAgentRunPage,
  ApiAgentTask,
  ApiAuthorizeRequest,
  ApiLinkPreview,
  ApiLinkRefusal,
  ApiRotatedServiceAccount,
} from "@/lib/guardian/api-types"
import type { AccountRealmScope } from "@/lib/guardian/types"
import { jsonBody, read, readOnce, retryUnlessAnswered } from "@/lib/query"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * A person's AI agent: their own account, what it does, its runs, and the AI
 * clients linked to it by OAuth. Each person's agent is their own; the
 * findings it writes are the realm's (`use-findings.ts`).
 *
 *     ["agent", "account"]                     the person's agent: its account, tasks, switch, return addresses
 *     ["agent", "account", "links"]            the AI clients linked to it
 *     ["agent", "tasks"]                       each task's schedule and check-in state
 *     ["agent", "runs", { task }]              a task's runs, newest first, 200 a page
 *     ["agent", "oauth", "preview", request]   what the approval page shows, read once
 */
const agentKeys = {
  all: ["agent"] as const,
  account: ["agent", "account"] as const,
  links: ["agent", "account", "links"] as const,
  tasks: ["agent", "tasks"] as const,
  runs: (task: AgentTask) => ["agent", "runs", { task }] as const,
  linkPreview: (request: ApiAuthorizeRequest) => ["agent", "oauth", "preview", request] as const,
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

const runsQuery = (task: AgentTask) =>
  infiniteQueryOptions({
    queryKey: agentKeys.runs(task),
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ task, limit: "200", ...(pageParam ? { cursor: pageParam } : {}) })
      return read<ApiAgentRunPage>(await fetch(`/api/guardian/agent/runs?${q}`))
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: (data) => data.pages.flatMap((p) => p.runs),
    retry: retryUnlessAnswered,
  })

/** `GET /agent/runs?task=`: one task's check-ins, newest first; `fetchNextPage` reads older ones. */
function useAgentRuns(task: AgentTask, enabled: boolean) {
  return useInfiniteQuery({ ...runsQuery(task), enabled })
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

/** The account the API answered, kept without a secret: the cache never holds one. */
function putAccount(client: QueryClient, change: ApiAgentAccountChange) {
  const { account, tasks, blockNodes, redirectUris } = change
  client.setQueryData<ApiAgentAccount>(agentKeys.account, { account, tasks, blockNodes, redirectUris })
}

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
      read<ApiAgentAccountChange>(await fetch(`/api/guardian/agent/tasks/${encodeURIComponent(task)}/on`, { method: "POST", ...jsonBody(body) })),
    gcTime: 0,
    onSuccess: (change, _vars, _result, { client }) => putAccount(client, change),
    onSettled: (_data, _error, _vars, _result, { client }) => void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true }),
  })
}

/** `POST /agent/tasks/:task/off`: takes away what only that task needed. */
function useTurnOffTask() {
  return useMutation({
    mutationFn: async (task: AgentTask) =>
      read<ApiAgentAccount>(await fetch(`/api/guardian/agent/tasks/${encodeURIComponent(task)}/off`, { method: "POST" })),
    onSuccess: (account, _task, _result, { client }) => putAccount(client, account),
    onSettled: (_data, _error, _vars, _result, { client }) => void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true }),
  })
}

/** `PUT /agent/tasks/:task`: how often a run is expected, which overdue is judged against. */
function useSetAgentCadence() {
  return useMutation({
    mutationFn: async ({ task, cadenceMinutes }: { task: AgentTask; cadenceMinutes: number }) =>
      read<{ task: AgentTask; cadenceMinutes: number }>(
        await fetch(`/api/guardian/agent/tasks/${encodeURIComponent(task)}`, { method: "PUT", ...jsonBody({ cadenceMinutes }) })
      ),
    onSuccess: ({ task, cadenceMinutes }, _vars, _result, { client }) =>
      client.setQueryData<ApiAgentTask[]>(agentKeys.tasks, (tasks) => tasks?.map((t) => (t.task === task ? { ...t, cadenceMinutes } : t))),
    // When it turns overdue moves with the cadence: the API's to say.
    onSettled: (_data, _error, _vars, _result, { client }) => void client.invalidateQueries({ queryKey: agentKeys.tasks, exact: true }),
  })
}

/** `PUT /agent/account/block`: "Let the agent block nodes itself". */
function useSetBlockNodes() {
  return useMutation({
    mutationFn: async (blockNodes: boolean) =>
      read<ApiAgentAccount>(await fetch("/api/guardian/agent/account/block", { method: "PUT", ...jsonBody({ blockNodes }) })),
    onSuccess: (account, _vars, _result, { client }) => putAccount(client, account),
  })
}

/** `PUT /agent/account/redirects`: where AI clients may send the person back after a link is approved. */
function useSetAgentRedirects() {
  return useMutation({
    mutationFn: async (redirectUris: string[]) =>
      read<string[]>(await fetch("/api/guardian/agent/account/redirects", { method: "PUT", ...jsonBody({ redirectUris }) })),
    onSuccess: (redirectUris, _vars, _result, { client }) =>
      client.setQueryData<ApiAgentAccount>(agentKeys.account, (a) => (a ? { ...a, redirectUris } : a)),
  })
}

/** `POST /agent/account/rotate`: a new secret, shown once; the old one stops working. */
function useRotateAgentSecret() {
  return useMutation({
    mutationFn: async () => read<ApiRotatedServiceAccount>(await fetch("/api/guardian/agent/account/rotate", { method: "POST" })),
    gcTime: 0,
  })
}

/** `DELETE /agent/account/links/:id`: the client's tokens stop working. */
function useUnlinkClient() {
  return useMutation({
    mutationFn: async (id: string) => read<void>(await fetch(`/api/guardian/agent/account/links/${encodeURIComponent(id)}`, { method: "DELETE" })),
    onSuccess: (_void, id, _result, { client }) =>
      client.setQueryData<ApiAgentLink[]>(agentKeys.links, (links) => links?.filter((l) => l.id !== id)),
  })
}

/** The Runs tab's refresh: both tasks' runs and their state. */
function useRefreshRuns() {
  return useRefresh([agentKeys.runs("hunt"), agentKeys.runs("quantum-safety"), agentKeys.tasks])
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
  agentKeys,
  useAgentAccount,
  useAgentLinks,
  useAgentRuns,
  useAgentTasks,
  useAnswerLink,
  useLinkPreview,
  useRefreshRuns,
  useRotateAgentSecret,
  useSetAgentCadence,
  useSetAgentRedirects,
  useSetBlockNodes,
  useTurnOffTask,
  useTurnOnTask,
  useUnlinkClient,
  type TurnOn,
}
