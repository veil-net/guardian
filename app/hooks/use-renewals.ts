"use client"

import { queryOptions, useInfiniteQuery, useQueries, type UseQueryResult } from "@tanstack/react-query"

import type { ApiPage, ApiRealmRenewal } from "@/lib/guardian/api-types"
import { renewalFromApi } from "@/lib/guardian/map"
import { getNow, p2 } from "@/lib/guardian/format"
import type { RenewalRecord } from "@/lib/guardian/types"
import { pageItems, read, retryUnlessAnswered, type RecordRange } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

/**
 * Every time a machine came back for a fresh credential, a realm at a time.
 *
 *     ["realms", realmId, "renewals"]                           each node's latest, in one overlay realm
 *     ["realms", realmId, "renewals", "history", {from, to}]    the whole record over a period
 *
 * One request per realm, not per node: a page load used to send one for every
 * node, all to one throttled route from one address, and an auditor with a
 * modest fleet could be throttled by their own console.
 */
const renewalKeys = {
  renewals: (realmId: string) => [...realmKeys.realm(realmId), "renewals"] as const,
  history: (realmId: string, range: RecordRange) =>
    [...realmKeys.realm(realmId), "renewals", "history", range] as const,
}

const enc = encodeURIComponent

/**
 * `GET /realms/:id/renewals/history`: a realm's whole record over a period,
 * newest first, two hundred at a time. Requires auditor.
 */
function useRenewalHistory(realmId: string, range: RecordRange, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: renewalKeys.history(realmId, range),
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ ...range, limit: "200", ...(pageParam ? { cursor: pageParam } : {}) })
      return read<ApiPage<ApiRealmRenewal>>(await fetch(`/api/guardian/realms/${enc(realmId)}/renewals/history?${q}`))
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /realms/:id/renewals/history.csv`: the record over a period as a file, whole. */
const renewalsCsvHref = (realmId: string, range: RecordRange = {}) =>
  `/api/guardian/realms/${enc(realmId)}/renewals/history.csv?${new URLSearchParams({ ...range })}`

/** `GET /realms/:id/renewals`: each node's latest fifty. Requires auditor. */
const renewalsQuery = (realmId: string) =>
  queryOptions({
    queryKey: renewalKeys.renewals(realmId),
    queryFn: async () =>
      (await read<ApiRealmRenewal[]>(await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/renewals`))).map(
        (r) => renewalFromApi(r.nodeId, r)
      ),
    retry: retryUnlessAnswered,
  })

/** The last 24 hours of the renewal record, by hour, oldest first. */
function byHour(renewals: RenewalRecord[]) {
  const end = getNow()
  const start = end - 24 * 3_600_000
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const at = new Date(start + (i + 1) * 3_600_000)
    return { hour: `${p2(at.getUTCHours())}:00`, renewed: 0, refused: 0 }
  })
  for (const r of renewals) {
    const t = new Date(r.at).getTime()
    if (t <= start || t > end) continue
    buckets[Math.min(23, Math.floor((t - start) / 3_600_000))][r.outcome]++
  }
  return buckets
}

/**
 * Every realm's record in one, and its last day by hour. Counted here rather
 * than by the pages, so it is counted once when the record changes, not by
 * every reader at every render.
 */
function combineRenewals(results: UseQueryResult<RenewalRecord[]>[]) {
  const data = results.flatMap((r) => r.data ?? []).sort((a, b) => b.at.localeCompare(a.at))
  return {
    data,
    byHour: byHour(data),
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** The renewal record of every node in the overlay realms given, newest first. */
function useRenewals(realmIds: string[], enabled: boolean) {
  return useQueries({ queries: enabled ? realmIds.map(renewalsQuery) : [], combine: combineRenewals })
}

export { renewalKeys, renewalsCsvHref, renewalsQuery, useRenewalHistory, useRenewals }
