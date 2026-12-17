"use client"

import * as React from "react"
import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  type InfiniteData,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query"

import type {
  ApiFinding,
  ApiFindingDetail,
  ApiFindingSummary,
  ApiFlowCoverage,
  ApiFlowPage,
  ApiFlowSummary,
  ApiPage,
  ApiSavedQuery,
  FindingCategory,
  FindingSeverity,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { getNow } from "@/lib/guardian/format"
import { jsonBody, read, readOnce, recordQuery, retryUnlessAnswered } from "@/lib/query"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * Findings: what a person's AI agent concluded from the flow records, shared
 * per realm, and what people decide about them.
 *
 *     ["findings", "list", filters]                    the caller's realms', newest change first, 200 a page
 *     ["findings", "latest", { limit }]                the few that changed last, whatever their status
 *     ["findings", "summary", { realm, days, tz, day }] the same in figures: the Agent page's tiles and charts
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

/** Open and acknowledged: what still wants a person, and the Agent page's default list. */
const ACTIVE: FindingStatus[] = ["open", "acknowledged"]

/** The open findings, as the Agent page reads them by default: one entry in the cache for the page and the overview. */
const OPEN_FINDINGS: FindingFilters = { status: ACTIVE }

const findingKeys = {
  lists: ["findings", "list"] as const,
  list: (filters: FindingFilters) => ["findings", "list", filters] as const,
  latests: ["findings", "latest"] as const,
  latest: (limit: number) => ["findings", "latest", { limit }] as const,
  summaries: ["findings", "summary"] as const,
  summary: (s: SummaryKey) => ["findings", "summary", s] as const,
  finding: (realmId: string, id: string) => ["realms", realmId, "findings", id] as const,
  coverage: (realmId: string) => ["realms", realmId, "flow-records", "coverage"] as const,
  rerun: (realmId: string, query: ApiSavedQuery) => ["realms", realmId, "flow-records", query] as const,
}

/** The filters as the API takes them, each list comma-separated; none sent that is not set. */
const listParams = (f: FindingFilters): { realm?: string; status?: string; severity?: string; category?: string } => ({
  ...(f.realm ? { realm: f.realm } : {}),
  ...(f.status?.length ? { status: f.status.join(",") } : {}),
  ...(f.severity?.length ? { severity: f.severity.join(",") } : {}),
  ...(f.category?.length ? { category: f.category.join(",") } : {}),
})

/**
 * `GET /findings`: the filters go to the API, 200 a page, as every log's page
 * (`recordQuery`); `fetchNextPage` reads the next. Polled only while its first
 * page alone is loaded: a poll would read every page loaded again. A reader
 * that needs every finding (`toEnd`) reads each next page itself and is polled
 * however many pages it holds: a poll reads them all again, as many as the
 * filters match. It reads on only while nothing else is being read, since a
 * next page asked for cancels a read in flight: a poll or a retry refreshes
 * the pages held first, then reads on from them. A next page that fails is
 * not asked for again at once: the reader's retry, or its next poll, reads on.
 */
function useFindings(filters: FindingFilters, enabled: boolean, poll = false, toEnd = false) {
  const list = useInfiniteQuery({
    ...recordQuery<ApiFinding, ApiFinding, ReturnType<typeof listParams>>(
      findingKeys.list(filters),
      "/api/guardian/findings",
      listParams(filters)
    ),
    enabled,
    refetchInterval: (q) => (poll && (toEnd || (q.state.data?.pages.length ?? 0) <= 1) ? POLL : false),
  })
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = list
  React.useEffect(() => {
    if (toEnd && enabled && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage()
  }, [toEnd, enabled, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage])
  return list
}

/** `GET /findings?limit=`: the few findings that changed last, whatever their status: the overview's. */
function useLatestFindings(limit: number, enabled: boolean, poll = false) {
  return useQuery(
    queryOptions({
      queryKey: findingKeys.latest(limit),
      queryFn: async () =>
        (
          await read<ApiPage<ApiFinding>>(
            await fetch(`/api/guardian/findings?${new URLSearchParams({ limit: String(limit) })}`)
          )
        ).items,
      retry: retryUnlessAnswered,
      enabled,
      refetchInterval: poll ? POLL : false,
    })
  )
}

/** A zone's name as the API takes it (`tz`'s pattern on the summary's query). */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/

/**
 * The reader's time zone, as the browser has it: a summary's days are theirs.
 * UTC where the browser names none the API could take, such as ICU's
 * `Etc/Unknown` on a host with no zone set.
 */
function readerZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return tz && tz !== "Etc/Unknown" && ZONE_NAME.test(tz) ? tz : "UTC"
  } catch {
    return "UTC"
  }
}

/** The date in `tz` at the instant `at` (`2026-12-13`), today's by default. */
function readerDay(tz: string, at = getNow()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    at
  )
}

/**
 * One clock for every summary's day: a minute's tick, shared, so every reader
 * of a summary moves to the next day's entry at the same moment, the poller
 * included, whether or not anything else draws the page again.
 */
const minutes = new Set<() => void>()
let minuteTimer: ReturnType<typeof setInterval> | undefined
function onMinute(change: () => void) {
  minutes.add(change)
  minuteTimer ??= setInterval(() => minutes.forEach((c) => c()), 60_000)
  return () => {
    minutes.delete(change)
    if (minutes.size === 0) {
      clearInterval(minuteTimer)
      minuteTimer = undefined
    }
  }
}

/** Today's date where the reader is: it moves on at their midnight, within the minute. */
function useReaderDay(tz: string) {
  const day = () => readerDay(tz)
  return React.useSyncExternalStore(onMinute, day, day)
}

/** A summary's entry: whose realm, how many days, and where and which day the reader is. */
interface SummaryKey {
  realm?: string
  days: number
  tz: string
  day: string
}

/** The same summary as `key` on another day: what is shown while the new day's is read. */
const sameSummary = (key: SummaryKey, other: SummaryKey | undefined) =>
  !!other && other.realm === key.realm && other.days === key.days && other.tz === key.tz

/**
 * `GET /findings/summary`: open findings by severity and category, each day's,
 * time to acknowledge. Its days are the reader's: the browser's zone goes as
 * `tz`, and the API starts the window at that zone's midnight `days - 1` days
 * ago, answering where it started as `from`. The key moves on at the reader's
 * midnight (`useReaderDay`), so a page left open does too, and the day before's
 * figures stay up while the new day's are read.
 */
function useFindingSummary({ realm, days }: { realm?: string; days: number }, enabled: boolean, poll = false) {
  const tz = readerZone()
  const key: SummaryKey = { realm, days, tz, day: useReaderDay(tz) }
  const summary = useQuery(
    queryOptions({
      queryKey: findingKeys.summary(key),
      placeholderData: (previous: ApiFindingSummary | undefined, previousQuery?: Query<ApiFindingSummary>) =>
        sameSummary(key, previousQuery?.queryKey[2] as SummaryKey | undefined) ? previous : undefined,
      queryFn: async () =>
        read<ApiFindingSummary>(
          await fetch(
            `/api/guardian/findings/summary?${new URLSearchParams({ ...(realm ? { realm } : {}), days: String(days), tz })}`
          )
        ),
      retry: retryUnlessAnswered,
      enabled,
      refetchInterval: poll ? POLL : false,
    })
  )
  return { key, read: summary }
}

/** The days the Agent page's chart and tiles read: the last 30, the reader's midnight to midnight. */
const SUMMARY_DAYS = 30

/** The Agent page's summary, which the nav's badge reads too (every realm's, so the two share an entry while the page shows every realm). */
function useAgentSummary(realm: string, enabled: boolean, poll = false) {
  return useFindingSummary({ realm: realm || undefined, days: SUMMARY_DAYS }, enabled, poll)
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

const coverageQuery = (realmId: string, poll = false) =>
  queryOptions({
    queryKey: findingKeys.coverage(realmId),
    queryFn: async () =>
      read<ApiFlowCoverage>(await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/flow-records/coverage`)),
    retry: retryUnlessAnswered,
    refetchInterval: poll ? POLL : false,
  })

/** These realms' coverage keys: what a page that shows it reads again on Refresh. */
const coverageKeys = (realmIds: string[]) => realmIds.map(findingKeys.coverage)

/** Every realm's coverage as one: how many nodes are observed of how many, and which are not. */
function combineCoverage(reads: UseQueryResult<ApiFlowCoverage>[]) {
  return {
    observing: reads.reduce((n, r) => n + (r.data?.summary.observing ?? 0), 0),
    nodes: reads.reduce((n, r) => n + (r.data?.summary.nodes ?? 0), 0),
    unobserved: reads.flatMap((r) => r.data?.nodes.filter((n) => n.state !== "observing") ?? []),
    pending: reads.some((r) => r.isPending),
    error: reads.find((r) => r.error)?.error ?? null,
  }
}

/** `GET /realms/:realmId/flow-records/coverage` for each realm: which nodes the agent can see. */
function useFlowCoverage(realmIds: string[]) {
  return useQueries({ queries: realmIds.map((id) => coverageQuery(id)), combine: combineCoverage })
}

function combineCoverageByNode(reads: UseQueryResult<ApiFlowCoverage>[]) {
  return new Map(reads.flatMap((r) => r.data?.nodes ?? []).map((c) => [c.nodeId, c] as const))
}

/**
 * Each realm's coverage, by node: what its flow records say of it, the one
 * word on an observer that runs no anchor and so sends no in-band telemetry.
 */
function useCoverageByNode(realmIds: string[], poll = false) {
  return useQueries({
    queries: realmIds.map((id) => coverageQuery(id, poll)),
    combine: combineCoverageByNode,
  })
}

const QUERY_ROUTE: Record<ApiSavedQuery["tool"], string> = {
  search_flow_records: "search",
  summarize_flow_records: "summarize",
  compare_flow_windows: "compare",
}

/**
 * A finding's saved query run again against the finding's realm, as the
 * agent ran it, once asked: a read the operator starts, not kept past the
 * sheet. From its first page: a cursor it carried would start mid-result.
 */
function useRerunQuery(realmId: string, query: ApiSavedQuery) {
  // A saved query names no realm (the route's path does: the finding's), nor a cursor.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- they are what is left out
  const { cursor, realmId: named, ...args } = query.arguments
  return useQuery(
    queryOptions({
      queryKey: findingKeys.rerun(realmId, query),
      queryFn: async () =>
        read<ApiFlowPage | ApiFlowSummary>(
          await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/flow-records/${QUERY_ROUTE[query.tool]}`, {
            method: "POST",
            ...jsonBody(args),
          })
        ),
      ...readOnce,
    })
  )
}

/** Writes what a decision changed into the finding's own entry and every list that holds it. */
function putFinding(client: QueryClient, realmId: string, id: string, change: Partial<ApiFinding>) {
  const put = (f: ApiFinding) => (f.id === id ? { ...f, ...change } : f)
  client.setQueryData<ApiFindingDetail>(findingKeys.finding(realmId, id), (f) => (f ? { ...f, ...change } : f))
  client.setQueriesData<InfiniteData<ApiPage<ApiFinding>>>({ queryKey: findingKeys.lists }, (data) =>
    data ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map(put) })) } : data
  )
  client.setQueriesData<ApiFinding[]>({ queryKey: findingKeys.latests }, (list) => list?.map(put))
}

/** A decision moves the finding in every list (they are ordered by when each last changed): the API's to say. */
function invalidateLists(client: QueryClient) {
  void client.invalidateQueries({ queryKey: findingKeys.lists })
  void client.invalidateQueries({ queryKey: findingKeys.latests })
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
      invalidateLists(client)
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
    onSettled: (_data, _error, { realmId, id }, _result, { client }) => {
      void client.invalidateQueries({ queryKey: findingKeys.finding(realmId, id), exact: true })
      invalidateLists(client)
    },
  })
}

/** The Findings tab's refresh: the list on screen and its figures. */
function useRefreshFindings(filters: FindingFilters, summary: SummaryKey) {
  return useRefresh([findingKeys.list(filters), findingKeys.summary(summary)])
}

export {
  ACTIVE,
  OPEN_FINDINGS,
  SUMMARY_DAYS,
  coverageKeys,
  useAgentSummary,
  useCoverageByNode,
  useFinding,
  useFindingActionDone,
  useFindings,
  useFindingSummary,
  useFlowCoverage,
  useLatestFindings,
  useRefreshFindings,
  useRerunQuery,
  useSetFindingStatus,
  readerDay,
  readerZone,
  type FindingFilters,
}
