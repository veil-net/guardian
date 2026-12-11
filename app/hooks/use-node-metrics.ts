"use client"

import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query"

import type { ApiNodeFlows, ApiNodeHistory, ApiNodeInBand } from "@/lib/guardian/api-types"
import { read, retryUnlessAnswered } from "@/lib/query"
import { nodeKeys } from "@/hooks/use-nodes"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * One node's telemetry in full, for its panel: what its realm's admin node last
 * heard from it in-band, its history in Prometheus, and its flows.
 *
 *     ["realms", realmId, "nodes", nodeId, "in-band"]               the last answer
 *     ["realms", realmId, "nodes", nodeId, "metrics", { range }]    its history
 *     ["realms", realmId, "nodes", nodeId, "flows", { window }]     its flows
 *
 * A file of its own rather than part of `use-telemetry`: that one is imported
 * by `use-nodes`, and these keys build on `nodeKeys`.
 */
const nodeMetricKeys = {
  inBand: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "in-band"] as const,
  history: (realmId: string, nodeId: string, range: HistoryRange) =>
    [...nodeKeys.node(realmId, nodeId), "metrics", { range }] as const,
  flows: (realmId: string, nodeId: string, window: FlowWindow) =>
    [...nodeKeys.node(realmId, nodeId), "flows", { window }] as const,
}

type HistoryRange = "1h" | "6h" | "24h" | "7d"
type FlowWindow = "15m" | "1h" | "24h"

const enc = encodeURIComponent
const nodePath = (realmId: string, nodeId: string) => `/api/guardian/realms/${enc(realmId)}/nodes/${enc(nodeId)}`

/**
 * A new range or window keeps the last answer on screen until its own arrives;
 * another node never shows this one's, under its name. The node id is the
 * key's fourth part (`nodeKeys.node`).
 */
const sameNode =
  (nodeId: string) =>
  <T>(previous: T | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined) =>
    previousQuery?.queryKey[3] === nodeId ? keepPreviousData(previous) : undefined

/** `GET …/in-band`: asked every 30 s by the admin node, so read every 15 s. */
const inBandQuery = (realmId: string, nodeId: string, poll: boolean) =>
  queryOptions({
    queryKey: nodeMetricKeys.inBand(realmId, nodeId),
    queryFn: async () => read<ApiNodeInBand>(await fetch(`${nodePath(realmId, nodeId)}/in-band`)),
    refetchInterval: poll ? 15_000 : false,
    retry: retryUnlessAnswered,
  })

/** `GET …/metrics?range=`: Prometheus scrapes every 30 s, so a minute is plenty. */
const historyQuery = (realmId: string, nodeId: string, range: HistoryRange, poll: boolean) =>
  queryOptions({
    queryKey: nodeMetricKeys.history(realmId, nodeId, range),
    queryFn: async () => read<ApiNodeHistory>(await fetch(`${nodePath(realmId, nodeId)}/metrics?range=${range}`)),
    refetchInterval: poll ? 60_000 : false,
    placeholderData: sameNode(nodeId),
    retry: retryUnlessAnswered,
  })

/** `GET …/flows?window=`: auditor and above, so asked only for them. */
const flowsQuery = (realmId: string, nodeId: string, window: FlowWindow, poll: boolean) =>
  queryOptions({
    queryKey: nodeMetricKeys.flows(realmId, nodeId, window),
    queryFn: async () => read<ApiNodeFlows>(await fetch(`${nodePath(realmId, nodeId)}/flows?window=${window}`)),
    refetchInterval: poll ? 60_000 : false,
    placeholderData: sameNode(nodeId),
    retry: retryUnlessAnswered,
  })

function useNodeInBand(realmId: string, nodeId: string, { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...inBandQuery(realmId, nodeId, poll), enabled })
}

function useNodeHistory(
  realmId: string,
  nodeId: string,
  range: HistoryRange,
  { enabled, poll }: { enabled: boolean; poll: boolean }
) {
  return useQuery({ ...historyQuery(realmId, nodeId, range, poll), enabled })
}

function useNodeFlows(
  realmId: string,
  nodeId: string,
  window: FlowWindow,
  { enabled, poll }: { enabled: boolean; poll: boolean }
) {
  return useQuery({ ...flowsQuery(realmId, nodeId, window, poll), enabled })
}

/** A node's flows over one window, read again on the operator's ask. */
function useRefreshNodeFlows(realmId: string, nodeId: string, window: FlowWindow) {
  return useRefresh([nodeMetricKeys.flows(realmId, nodeId, window)])
}

export {
  nodeMetricKeys,
  useNodeFlows,
  useNodeHistory,
  useNodeInBand,
  useRefreshNodeFlows,
  type FlowWindow,
  type HistoryRange,
}
