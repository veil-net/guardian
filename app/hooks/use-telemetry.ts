"use client"

import { queryOptions, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query"

import type { ApiRealmFlows, ApiRealmHour, ApiRealmSeries, ApiRealmTelemetry } from "@/lib/guardian/api-types"
import { telemetryFromApi } from "@/lib/guardian/map"
import type { InBandState, MetricsStore, NodeTelemetry } from "@/lib/guardian/types"
import { ApiError, read, retryUnlessAnswered, type ById } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * What each node in an overlay realm reports: in-band from the realm's admin node
 * when it has a fresh answer, from Prometheus otherwise, joined by the API.
 *
 *     ["realms", realmId, "telemetry"]                          that realm's nodes, by node id
 *     ["realms", realmId, "telemetry", "hour"]                  its last hour
 *     ["realms", realmId, "telemetry", "series", { range }]     each node's connections over a range
 *     ["realms", realmId, "telemetry", "flows", { window, top }]  its largest flows
 */
const telemetryKeys = {
  telemetry: (realmId: string) => [...realmKeys.realm(realmId), "telemetry"] as const,
  hour: (realmId: string) => [...telemetryKeys.telemetry(realmId), "hour"] as const,
  series: (realmId: string, range: SeriesRange) => [...telemetryKeys.telemetry(realmId), "series", { range }] as const,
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

/** The ranges the Telemetry page draws each node's line over. */
type SeriesRange = "1h" | "24h"

/**
 * `GET /realms/:id/telemetry/series?range=`: each node's connections over the
 * range, one read for the realm. Prometheus scrapes every 30 s, so a minute is
 * plenty.
 */
const seriesQuery = (realmId: string, range: SeriesRange, poll: boolean) =>
  queryOptions({
    queryKey: telemetryKeys.series(realmId, range),
    queryFn: async () =>
      read<ApiRealmSeries>(await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/telemetry/series?range=${range}`)),
    refetchInterval: poll ? 60_000 : false,
    retry: retryUnlessAnswered,
  })

/**
 * Each of a realm's nodes' connections over a range, by node id: the lines of
 * the Telemetry page's rows. Read once by the table that draws them, which
 * polls it, rather than once a row.
 */
function useRealmSeries(realmId: string, range: SeriesRange, { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...seriesQuery(realmId, range, poll), enabled: enabled && !!realmId })
}

/** The 30 s step every realm's hour is read at: a point is summed with the others in its slot. */
const HOUR_STEP = 30

/**
 * Every realm's hour in one: each point added to the others that fall in its
 * 30 s slot, since each realm's range starts when it was asked. The store's
 * state is the worst any realm reported.
 */
function combineHours(results: UseQueryResult<ApiRealmHour>[]) {
  if (results.length === 0) {
    return { data: { prometheus: "ok" as const }, pending: false, error: null }
  }
  const ok = results.flatMap((r) => (r.data?.prometheus === "ok" ? [r.data] : []))
  const sum = (key: "connections" | "relay") => {
    const slots = new Map<number, number>()
    for (const h of ok)
      for (const [t, v] of h[key] ?? []) {
        const slot = Math.round(t / HOUR_STEP) * HOUR_STEP
        slots.set(slot, (slots.get(slot) ?? 0) + v)
      }
    return [...slots.entries()].sort((a, b) => a[0] - b[0])
  }
  const prometheus: ApiRealmHour["prometheus"] = results.some((r) => unavailable(r.error) || r.data?.prometheus === "down")
    ? "down"
    : ok.length
      ? "ok"
      : results.some((r) => r.data?.prometheus === "none")
        ? "none"
        : "down"
  const data: ApiRealmHour | undefined = results.every((r) => r.isPending)
    ? undefined
    : prometheus === "ok"
      ? {
          prometheus,
          start: Math.min(...ok.map((h) => h.start ?? Infinity)),
          end: Math.max(...ok.map((h) => h.end ?? 0)),
          connections: sum("connections"),
          relay: sum("relay"),
        }
      : { prometheus }
  return {
    data,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error && !unavailable(r.error))?.error ?? null,
  }
}

/**
 * Every realm's last hour, summed: Protect's overview draws the whole overlay.
 * Each realm's is read under its own key, so the Telemetry page shares them;
 * polled by the one panel that shows it, as a single realm's is.
 */
function useRealmHours(realmIds: string[], { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQueries({ queries: enabled ? realmIds.map((id) => hourQuery(id, poll)) : [], combine: combineHours })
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
const flowsQuery = (realmId: string, window: string, top: number) =>
  queryOptions({
    queryKey: telemetryKeys.flows(realmId, window, top),
    queryFn: async () =>
      read<ApiRealmFlows>(
        await fetch(`/api/guardian/realms/${encodeURIComponent(realmId)}/flows?window=${encodeURIComponent(window)}&top=${top}`)
      ),
    retry: retryUnlessAnswered,
  })

/** One realm's largest flows over a window: the Telemetry page's table. */
function useRealmFlows(realmId: string, { window, top, enabled }: { window: string; top: number; enabled: boolean }) {
  return useQuery({ ...flowsQuery(realmId, window, top), enabled: enabled && !!realmId })
}

/**
 * Every realm's flows in one list, and how each realm's read stands, in the
 * order asked: a realm still loading, or that the store could not answer for,
 * adds none.
 */
function combineFlows(results: UseQueryResult<ApiRealmFlows>[]) {
  return {
    flows: results.flatMap((r) => r.data?.flows ?? []),
    read: results.map((r): FlowsRead => (r.data !== undefined ? "read" : r.isError ? "failed" : "loading")),
  }
}

/** How a realm's flows read stands: read, refused or failed, or still on its way. */
type FlowsRead = "read" | "failed" | "loading"

/**
 * Every realm's largest flows of the last hour, for Protect's network view:
 * each realm's read under its own key, so the Telemetry page's last hour at
 * its top 100 is the same entry. Auditor and above; never polled.
 */
function useAllRealmFlows(realmIds: string[], { enabled }: { enabled: boolean }) {
  return useQueries({ queries: enabled ? realmIds.map((id) => flowsQuery(id, "1h", 100)) : [], combine: combineFlows })
}

/** A realm's largest flows over one window, read again on the operator's ask. */
function useRefreshRealmFlows(realmId: string, window: string, top: number) {
  return useRefresh([telemetryKeys.flows(realmId, window, top)])
}

export {
  telemetryKeys,
  telemetryQuery,
  useAllRealmFlows,
  useRealmFlows,
  useRealmHour,
  useRealmHours,
  useRealmSeries,
  useRealmTelemetry,
  useRefreshRealmFlows,
  type FlowsRead,
  type SeriesRange,
}
