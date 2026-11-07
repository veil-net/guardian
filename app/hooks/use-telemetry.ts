"use client"

import { queryOptions, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query"

import type { ApiRealmFlows, ApiRealmHour, ApiRealmTelemetry } from "@/lib/guardian/api-types"
import { telemetryFromApi } from "@/lib/guardian/map"
import type { InBandState, MetricsStore, NodeTelemetry } from "@/lib/guardian/types"
import { ApiError, read, retryUnlessAnswered, type ById } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

/**
 * What each node in an overlay realm reports: in-band from the realm's admin node
 * when it has a fresh answer, from Prometheus otherwise, joined by the API.
 *
 *     ["realms", realmId, "telemetry"]                          that realm's nodes, by node id
 *     ["realms", realmId, "telemetry", "hour"]                  its last hour
 *     ["realms", realmId, "telemetry", "flows", { window, top }]  its largest flows
 */
const telemetryKeys = {
  telemetry: (realmId: string) => [...realmKeys.realm(realmId), "telemetry"] as const,
  hour: (realmId: string) => [...telemetryKeys.telemetry(realmId), "hour"] as const,
  flows: (realmId: string, window: string, top: number) =>
    [...telemetryKeys.telemetry(realmId), "flows", { window, top }] as const,
}

interface RealmTelemetry {
  realmId: string
  prometheus: ApiRealmTelemetry["prometheus"]
  inBand: { state: InBandState; reason: string | null }
  byNode: ById<NodeTelemetry>
}

/** `GET /realms/:id/telemetry`, sampled every 15 s on live data, as the design says. */
const telemetryQuery = (realmId: string, poll: boolean) =>
  queryOptions({
    queryKey: telemetryKeys.telemetry(realmId),
    queryFn: async (): Promise<RealmTelemetry> => {
      const t = await read<ApiRealmTelemetry>(await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/telemetry`))
      return {
        realmId,
        prometheus: t.prometheus,
        inBand: t.inBand,
        byNode: Object.fromEntries(t.nodes.map((x) => [x.node.id, telemetryFromApi(x.node, x.telemetry)])),
      }
    },
    refetchInterval: poll ? 15_000 : false,
    retry: retryUnlessAnswered,
  })

/** A 503 is a state to show, not a failure. */
const unavailable = (e: unknown) => e instanceof ApiError && e.status === 503

function combineTelemetry(results: UseQueryResult<RealmTelemetry>[]) {
  const store: MetricsStore = results.some((r) => unavailable(r.error) || r.data?.prometheus === "down")
    ? "down"
    : results.some((r) => r.data?.prometheus === "none")
      ? "none"
      : "ok"
  return {
    data: Object.assign({}, ...results.map((r) => r.data?.byNode ?? {})) as ById<NodeTelemetry>,
    store,
    /** Each realm's admin node, by realm id. */
    inBand: Object.fromEntries(results.flatMap((r) => (r.data ? [[r.data.realmId, r.data.inBand]] : []))) as ById<{
      state: InBandState
      reason: string | null
    }>,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error && !unavailable(r.error))?.error ?? null,
  }
}

/** `GET /realms/:id/telemetry/hour`: the realm's last hour from Prometheus, summed across nodes. */
const hourQuery = (realmId: string, poll: boolean) =>
  queryOptions({
    queryKey: telemetryKeys.hour(realmId),
    queryFn: async () =>
      read<ApiRealmHour>(await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/telemetry/hour`)),
    refetchInterval: poll ? 30_000 : false,
    retry: retryUnlessAnswered,
  })

function useRealmHour(realmId: string, { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...hourQuery(realmId, poll), enabled })
}

/** Every overlay realm's telemetry at once, merged by node id. */
function useRealmTelemetry(realmIds: string[], { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQueries({
    queries: enabled ? realmIds.map((id) => telemetryQuery(id, poll)) : [],
    combine: combineTelemetry,
  })
}

/**
 * `GET /realms/:id/flows?window&top`: the realm's largest flows across its
 * members, a member-to-member flow once. Auditor and above, so asked only for
 * them; read on the operator's ask, never polled.
 */
function useRealmFlows(realmId: string, { window, top, enabled }: { window: string; top: number; enabled: boolean }) {
  return useQuery({
    queryKey: telemetryKeys.flows(realmId, window, top),
    queryFn: async () =>
      read<ApiRealmFlows>(
        await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/flows?window=${encodeURIComponent(window)}&top=${top}`)
      ),
    enabled,
    retry: retryUnlessAnswered,
  })
}

export { telemetryKeys, telemetryQuery, useRealmFlows, useRealmHour, useRealmTelemetry }
