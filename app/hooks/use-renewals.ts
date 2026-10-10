"use client"

import { queryOptions, useQueries, type UseQueryResult } from "@tanstack/react-query"

import type { ApiRealmRenewal } from "@/lib/guardian/api-types"
import { renewalFromApi } from "@/lib/guardian/map"
import type { RenewalRecord } from "@/lib/guardian/types"
import { read, retryUnlessAnswered } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

/**
 * Every time a machine came back for a fresh credential, a realm at a time.
 *
 *     ["realms", realmId, "renewals"]    every node's record in one overlay realm
 *
 * One request per realm, not per node: a page load used to send one for every
 * node, all to one throttled route from one address, and an auditor with a
 * modest fleet could be throttled by their own console.
 */
const renewalKeys = {
  renewals: (realmId: string) => [...realmKeys.realm(realmId), "renewals"] as const,
}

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

function combineRenewals(results: UseQueryResult<RenewalRecord[]>[]) {
  return {
    data: results.flatMap((r) => r.data ?? []).sort((a, b) => b.at.localeCompare(a.at)),
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** The renewal record of every node in the overlay realms given, newest first. */
function useRenewals(realmIds: string[], enabled: boolean) {
  return useQueries({ queries: enabled ? realmIds.map(renewalsQuery) : [], combine: combineRenewals })
}

export { renewalKeys, renewalsQuery, useRenewals }
