"use client"

import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query"

import type {
  ApiFinding,
  ApiFindingDetail,
  ApiFindingPage,
  ApiFindingSummary,
  ApiFlowCoverage,
  ApiFlowPage,
  ApiFlowSummary,
  ApiSavedQuery,
  FindingCategory,
  FindingSeverity,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * Findings: what a person's AI agent concluded from the flow records, shared
 * per realm, and what people decide about them.
 *
 *     ["findings", "list", filters]                    the caller's realms', newest change first, 200 a page
 *     ["findings", "summary", { realm, from, days }]   the same in figures: the Agent page's tiles and charts
 *     ["realms", realmId, "findings", id]              one whole: its evidence and timeline
 *     ["realms", realmId, "flow-records", "coverage"]  which of the realm's nodes are observed
 *     ["realms", realmId, "flow-records", query]       a finding's saved query, run again
 */
interface FindingFilters {
  realm?: string
  status?: FindingStatus[]
  severity?: FindingSeverity[]
  category?: FindingCategory[]
}

const POLL = 60_000

const findingKeys = {
  all: ["findings"] as const,
  lists: ["findings", "list"] as const,
  list: (filters: FindingFilters) => ["findings", "list", filters] as const,
  summaries: ["findings", "summary"] as const,
  summary: (s: { realm?: string; from: string; days: number }) => ["findings", "summary", s] as const,
  finding: (realmId: string, id: string) => ["realms", realmId, "findings", id] as const,
  coverage: (realmId: string) => ["realms", realmId, "flow-records", "coverage"] as const,
  rerun: (realmId: string, query: ApiSavedQuery) => ["realms", realmId, "flow-records", query] as const,
}

const listParams = (f: FindingFilters) =>
  new URLSearchParams({
    ...(f.realm ? { realm: f.realm } : {}),
    ...(f.status?.length ? { status: f.status.join(",") } : {}),
    ...(f.severity?.length ? { severity: f.severity.join(",") } : {}),
    ...(f.category?.length ? { category: f.category.join(",") } : {}),
    limit: "200",
  })

const findingsQuery = (filters: FindingFilters, poll: boolean) =>
  infiniteQueryOptions({
    queryKey: findingKeys.list(filters),
    queryFn: async ({ pageParam }) => {
      const q = listParams(filters)
      if (pageParam) q.set("cursor", pageParam)
      return read<ApiFindingPage>(await fetch(`/api/guardian/findings?${q}`))
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: (data) => data.pages.flatMap((p) => p.findings),
    retry: retryUnlessAnswered,
    refetchInterval: poll ? POLL : false,
  })

/** `GET /findings`: the filters go to the API, 200 a page; `fetchNextPage` reads the next. */
function useFindings(filters: FindingFilters, enabled: boolean, poll = false) {
  return useInfiniteQuery({ ...findingsQuery(filters, poll), enabled })
}

/** The reader's midnight `days - 1` days ago: where the chart's first day starts. */
function windowStart(days: number, now = new Date()) {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  midnight.setDate(midnight.getDate() - (days - 1))
  return midnight.toISOString()
}

/** `GET /findings/summary`: open findings by severity and category, each day's, time to acknowledge. */
function useFindingSummary(
  { realm, days, from }: { realm?: string; days: number; from: string },
  enabled: boolean,
  poll = false
) {
  return useQuery(
    queryOptions({
      queryKey: findingKeys.summary({ realm, from, days }),
      queryFn: async () =>
        read<ApiFindingSummary>(
          await fetch(
            `/api/guardian/findings/summary?${new URLSearchParams({ ...(realm ? { realm } : {}), from, days: String(days) })}`
          )
        ),
      retry: retryUnlessAnswered,
      enabled,
      refetchInterval: poll ? POLL : false,
    })
  )
}

/** `GET /realms/:realmId/findings/:id`: the sheet's. */
function useFinding(realmId: string, id: string, enabled: boolean) {
  return useQuery(
    queryOptions({
      queryKey: findingKeys.finding(realmId, id),
      queryFn: async () =>
        read<ApiFindingDetail>(
          await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/findings/${encodeURIComponent(id)}`)
        ),
      retry: retryUnlessAnswered,
      enabled,
    })
  )
}

/** `GET /realms/:realmId/flow-records/coverage` for each realm: which nodes the agent can see. */
function useFlowCoverage(realmIds: string[], enabled: boolean) {
  return useQueries({
    queries: realmIds.map((realmId) =>
      queryOptions({
        queryKey: findingKeys.coverage(realmId),
        queryFn: async () =>
          read<ApiFlowCoverage>(
            await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/flow-records/coverage`)
          ),
        retry: retryUnlessAnswered,
        enabled,
      })
    ),
    combine: (reads) => ({
      observing: reads.reduce((n, r) => n + (r.data?.summary.observing ?? 0), 0),
      nodes: reads.reduce((n, r) => n + (r.data?.summary.nodes ?? 0), 0),
      unobserved: reads.flatMap((r) => r.data?.nodes.filter((n) => n.state !== "observing") ?? []),
      pending: reads.some((r) => r.isPending),
      error: reads.find((r) => r.error)?.error ?? null,
    }),
  })
}

const QUERY_ROUTE: Record<ApiSavedQuery["tool"], string> = {
  search_flow_records: "search",
  summarize_flow_records: "summarize",
  compare_flow_windows: "compare",
}

/**
 * A finding's saved query run again, as the agent ran it, once asked: a read
 * the operator starts, not kept past the sheet.
 */
function useRerunQuery(realmId: string, query: ApiSavedQuery, enabled: boolean) {
  return useQuery(
    queryOptions({
      queryKey: findingKeys.rerun(realmId, query),
      queryFn: async () =>
        read<ApiFlowPage | ApiFlowSummary>(
          await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/flow-records/${QUERY_ROUTE[query.tool]}`, {
            method: "POST",
            ...jsonBody(query.arguments),
          })
        ),
      enabled,
      staleTime: Infinity,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
    })
  )
}

/** Writes what a decision changed into the finding's own entry and every list that holds it. */
function putFinding(client: QueryClient, realmId: string, id: string, change: Partial<ApiFinding>) {
  client.setQueryData<ApiFindingDetail>(findingKeys.finding(realmId, id), (f) => (f ? { ...f, ...change } : f))
  client.setQueriesData<InfiniteData<ApiFindingPage>>({ queryKey: findingKeys.lists }, (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            findings: p.findings.map((f) => (f.id === id ? { ...f, ...change } : f)),
          })),
        }
      : data
  )
}

/** `POST /realms/:realmId/findings/:id/status`: a person acknowledges, marks not a threat, resolves or opens it again. */
function useSetFindingStatus() {
  return useMutation({
    mutationFn: async ({
      realmId,
      id,
      ...body
    }: {
      realmId: string
      id: string
      status: FindingStatus
      note?: string
    }) =>
      read<Pick<ApiFinding, "id" | "status">>(
        await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/findings/${encodeURIComponent(id)}/status`, {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    onSuccess: ({ status }, { realmId, id }, _result, { client }) =>
      putFinding(client, realmId, id, { status, statusBy: "person" }),
    // Its timeline, when it was acknowledged, and the figures: the API's to say.
    onSettled: (_data, _error, { realmId, id }, _result, { client }) => {
      void client.invalidateQueries({ queryKey: findingKeys.finding(realmId, id), exact: true })
      void client.invalidateQueries({ queryKey: findingKeys.summaries })
      void client.invalidateQueries({ queryKey: findingKeys.lists })
    },
  })
}

/** `POST /realms/:realmId/findings/:id/actions/:index/done`: a person ticks a suggested step done. */
function useFindingActionDone() {
  return useMutation({
    mutationFn: async ({ realmId, id, index }: { realmId: string; id: string; index: number }) =>
      read<Pick<ApiFinding, "id" | "actions">>(
        await fetch(
          `/api/guardian/realms/${encodeURIComponent(realmId)}/findings/${encodeURIComponent(id)}/actions/${index}/done`,
          {
            method: "POST",
          }
        )
      ),
    onSuccess: ({ actions }, { realmId, id }, _result, { client }) => putFinding(client, realmId, id, { actions }),
    onSettled: (_data, _error, { realmId, id }, _result, { client }) =>
      void client.invalidateQueries({ queryKey: findingKeys.finding(realmId, id), exact: true }),
  })
}

/** The Findings tab's refresh: the list on screen and its figures. */
function useRefreshFindings(filters: FindingFilters, summary: { realm?: string; from: string; days: number }) {
  return useRefresh([findingKeys.list(filters), findingKeys.summary(summary)])
}

export {
  findingKeys,
  useFinding,
  useFindingActionDone,
  useFindings,
  useFindingSummary,
  useFlowCoverage,
  useRefreshFindings,
  useRerunQuery,
  useSetFindingStatus,
  windowStart,
  type FindingFilters,
}
