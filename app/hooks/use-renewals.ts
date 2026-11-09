"use client"

import { queryOptions, useInfiniteQuery, useQueries, type UseQueryResult } from "@tanstack/react-query"

import type { ApiPage, ApiRealmRenewal } from "@/lib/guardian/api-types"
import { renewalFromApi } from "@/lib/guardian/map"
import { getNow, p2 } from "@/lib/guardian/format"
import type { RenewalRecord } from "@/lib/guardian/types"
import { pageItems, read, retryUnlessAnswered, type RecordRange } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * Every time a machine came back for a fresh credential, a realm at a time.
 *
 *     ["realms", realmId, "renewals"]                                 the last day at a glance, and each node's count
 *     ["realms", realmId, "renewals", "history", {from, to, node}]    the whole record over a period, or one node's
 *
 * One request per realm, not per node: a page load used to send one for every
 * node, all to one throttled route from one address, and an auditor with a
 * modest fleet could be throttled by their own console.
 */
const renewalKeys = {
  renewals: (realmId: string) => [...realmKeys.realm(realmId), "renewals"] as const,
  history: (realmId: string, filter: RenewalFilter) =>
    [...realmKeys.realm(realmId), "renewals", "history", filter] as const,
}

/** A period of the record, and one node's alone when `node` names it. */
type RenewalFilter = RecordRange & { node?: string }

const enc = encodeURIComponent
const HOUR = 3_600_000

/**
 * The furthest the API counts a node's renewals: a count of this many means
 * at least this many.
 */
const RENEWAL_COUNT_CAP = 1000

/**
 * `GET /realms/:id/renewals/history`: a realm's whole record over a period,
 * every node's or one node's, newest first, two hundred at a time. Requires
 * auditor.
 */
function useRenewalHistory(realmId: string, filter: RenewalFilter, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: renewalKeys.history(realmId, filter),
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ ...filter, limit: "200", ...(pageParam ? { cursor: pageParam } : {}) })
      const page = await read<ApiPage<ApiRealmRenewal>>(await fetch(`/api/guardian/realms/${enc(realmId)}/renewals/history?${q}`))
      return { items: page.items.map((r) => renewalFromApi(r.nodeId, r)), next: page.next }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /realms/:id/renewals/history.csv`: the record over a period as a file, whole. */
const renewalsCsvHref = (realmId: string, filter: RenewalFilter = {}) =>
  `/api/guardian/realms/${enc(realmId)}/renewals/history.csv?${new URLSearchParams({ ...filter })}`

/** `GET /realms/:id/renewals`, as the API answers it. */
interface ApiRenewalSummary {
  hours: RenewalHour[]
  lastRefusal: ApiRealmRenewal | null
  latest: ApiRealmRenewal[]
  /** Every node's attempts ever, by node id, up to `RENEWAL_COUNT_CAP`. */
  counts: Record<string, number>
}

/** One hour of a realm's last day: when it began, and how its renewals went. */
interface RenewalHour {
  at: string
  renewed: number
  refused: number
}

/**
 * One realm's last day: each hour, counted by the API, its latest refusal, and
 * each node's latest attempt; and how many attempts each node has made.
 */
interface RenewalSummary {
  hours: RenewalHour[]
  lastRefusal: RenewalRecord | null
  latest: RenewalRecord[]
  counts: Record<string, number>
}

/** `GET /realms/:id/renewals`: a realm's last day at a glance. Requires auditor. */
const renewalsQuery = (realmId: string) =>
  queryOptions({
    queryKey: renewalKeys.renewals(realmId),
    queryFn: async (): Promise<RenewalSummary> => {
      const s = await read<ApiRenewalSummary>(await fetch(`/api/guardian/realms/${enc(realmId)}/renewals`))
      return {
        hours: s.hours,
        lastRefusal: s.lastRefusal ? renewalFromApi(s.lastRefusal.nodeId, s.lastRefusal) : null,
        latest: s.latest.map((r) => renewalFromApi(r.nodeId, r)),
        counts: s.counts,
      }
    },
    retry: retryUnlessAnswered,
  })

const newestFirst = (a: RenewalRecord, b: RenewalRecord) => b.at.localeCompare(a.at)

/**
 * Every realm's last day by hour, summed slot by slot, oldest first, each
 * named by the hour it ends in. The API counted them; nothing is counted here.
 */
function byHour(summaries: RenewalSummary[]) {
  const first = summaries[0]?.hours
  return Array.from({ length: 24 }, (_, i) => {
    const begins = first?.[i] ? Date.parse(first[i].at) : getNow() - (24 - i) * HOUR
    const sum = (outcome: "renewed" | "refused") => summaries.reduce((n, s) => n + (s.hours[i]?.[outcome] ?? 0), 0)
    return { hour: `${p2(new Date(begins + HOUR).getUTCHours())}:00`, renewed: sum("renewed"), refused: sum("refused") }
  })
}

/**
 * Every realm's last day in one: each node's latest attempt, newest first
 * (`data`), the latest refusal, the day by hour, and each node's count of
 * attempts by node id, as the API counted them. Combined here rather than by
 * the pages, so it is done once when a summary changes, not by every reader
 * at every render.
 */
function combineRenewals(results: UseQueryResult<RenewalSummary>[]) {
  const summaries = results.flatMap((r) => (r.data ? [r.data] : []))
  return {
    data: summaries.flatMap((s) => s.latest).sort(newestFirst),
    lastRefusal: summaries.flatMap((s) => (s.lastRefusal ? [s.lastRefusal] : [])).sort(newestFirst)[0] ?? null,
    byHour: byHour(summaries),
    counts: Object.assign({}, ...summaries.map((s) => s.counts)) as Record<string, number>,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** The last day of renewals in the overlay realms given: each node's latest attempt, newest first. */
function useRenewals(realmIds: string[], enabled: boolean) {
  return useQueries({ queries: enabled ? realmIds.map(renewalsQuery) : [], combine: combineRenewals })
}

/** The Renewals page's reads, again on the operator's ask: each realm's last day, and every page of its record read so far. */
function useRefreshRenewalRecord(realmIds: string[]) {
  return useRefresh(realmIds.flatMap((id) => [renewalKeys.renewals(id), renewalKeys.history(id, {})]))
}

export {
  RENEWAL_COUNT_CAP,
  renewalKeys,
  renewalsCsvHref,
  renewalsQuery,
  useRefreshRenewalRecord,
  useRenewalHistory,
  useRenewals,
}
