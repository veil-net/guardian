"use client"

import { queryOptions, useQueries, type UseQueryResult } from "@tanstack/react-query"

import type { ApiRenewal } from "@/lib/guardian/api-types"
import { renewalFromApi } from "@/lib/guardian/map"
import type { ConfluxNode, RenewalRecord } from "@/lib/guardian/types"
import { read, retryUnlessAnswered } from "@/lib/query"
import { nodeKeys } from "@/hooks/use-nodes"

/**
 * Every time a machine came back for a fresh credential.
 *
 *     ["realms", realmId, "nodes", nodeId, "renewals"]    one node's record
 */
const renewalKeys = {
  renewals: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "renewals"] as const,
}

/** `GET /realms/:id/nodes/:id/renewals`. Requires auditor. */
const renewalsQuery = (node: ConfluxNode) =>
  queryOptions({
    queryKey: renewalKeys.renewals(node.realm, node.id),
    queryFn: async () =>
      (
        await read<ApiRenewal[]>(
          await fetch(`/api/guardian/realms/${encodeURIComponent(node.realm)}/nodes/${encodeURIComponent(node.id)}/renewals`)
        )
      ).map((r) => renewalFromApi(node.id, r)),
    retry: retryUnlessAnswered,
  })

function combineRenewals(results: UseQueryResult<RenewalRecord[]>[]) {
  return {
    data: results.flatMap((r) => r.data ?? []).sort((a, b) => b.at.localeCompare(a.at)),
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** The renewal record of every node given, newest first. The API has no fleet-wide route. */
function useNodeRenewals(nodes: ConfluxNode[], enabled: boolean) {
  return useQueries({ queries: enabled ? nodes.map(renewalsQuery) : [], combine: combineRenewals })
}

export { renewalKeys, renewalsQuery, useNodeRenewals }
