"use client"

import { queryOptions, useQueries, type UseQueryResult } from "@tanstack/react-query"

import type { ApiRealmTelemetry } from "@/lib/guardian/api-types"
import { telemetryFromApi } from "@/lib/guardian/map"
import type { MetricsStore, NodeTelemetry } from "@/lib/guardian/types"
import { ApiError, read, retryUnlessAnswered, type ById } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

/**
 * What each node in an overlay realm reports, joined from Prometheus.
 *
 *     ["realms", realmId, "telemetry"]    that realm's nodes, by node id
 */
const telemetryKeys = {
  telemetry: (realmId: string) => [...realmKeys.realm(realmId), "telemetry"] as const,
}

interface RealmTelemetry {
  configured: boolean
  byNode: ById<NodeTelemetry>
}

/** `GET /realms/:id/telemetry`, sampled every 15 s on live data, as the design says. */
const telemetryQuery = (realmId: string, poll: boolean) =>
  queryOptions({
    queryKey: telemetryKeys.telemetry(realmId),
    queryFn: async (): Promise<RealmTelemetry> => {
      const t = await read<ApiRealmTelemetry>(await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/telemetry`))
      return {
        configured: t.configured,
        byNode: Object.fromEntries(t.nodes.map((x) => [x.node.id, telemetryFromApi(x.node, x.telemetry)])),
      }
    },
    refetchInterval: poll ? 15_000 : false,
    retry: retryUnlessAnswered,
  })

/** A 503 from the metrics store is a state to show, not a failure. */
const unavailable = (e: unknown) => e instanceof ApiError && e.status === 503

function combineTelemetry(results: UseQueryResult<RealmTelemetry>[]) {
  const store: MetricsStore = results.some((r) => unavailable(r.error))
    ? "down"
    : results.some((r) => r.data && !r.data.configured)
      ? "none"
      : "ok"
  return {
    data: Object.assign({}, ...results.map((r) => r.data?.byNode ?? {})) as ById<NodeTelemetry>,
    store,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error && !unavailable(r.error))?.error ?? null,
  }
}

/** Every overlay realm's telemetry at once, merged by node id. */
function useRealmTelemetry(realmIds: string[], { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQueries({
    queries: enabled ? realmIds.map((id) => telemetryQuery(id, poll)) : [],
    combine: combineTelemetry,
  })
}

export { telemetryKeys, telemetryQuery, useRealmTelemetry }
