"use client"

import { queryOptions, useQuery } from "@tanstack/react-query"

import { read, retryUnlessAnswered } from "@/lib/query"

export type DefenceMechanism = "canary" | "tarpit" | "mirage" | "host-defense" | "redirect" | "freeze-egress"
export type DefenceLayer = "active" | "host"
export type DefenceBindingSource = "guardian" | "cli"
export type DefenceCliScope = "host" | "overlay"
export type DefenceSourceFilter = "all" | DefenceBindingSource
export type DefenceProtectionSort = "catches_desc" | "catches_asc" | "title_asc" | "title_desc"

export interface NodeHostDefenseMetrics {
  bindings: number
  activeConnections: number
  hitsTotal: number
}

export interface ApiDefenceCatch {
  id: string
  at: string
  nodeId: string
  nodeName: string
  realmId: string
  mechanism: DefenceMechanism
  severity: "critical" | "high" | "medium"
  sourceAddr: string
  dst: string
  proto: string
  summary: string
  detail: string
  actionTaken: string
  findingId?: string | null
  stage?: string
  reason?: string | null
  ruleId?: string | null
  count?: number
  probeDetail?: string | null
  payloadSample?: string | null
}

export interface ApiDefenceBinding {
  id: string
  nodeId: string
  nodeName: string
  realmId: string
  kind: DefenceMechanism
  layer: DefenceLayer
  scope: "realm" | "node"
  title: string
  source: DefenceBindingSource
  managed: boolean
  bindingId?: string
  ruleIds?: string[]
  cliScope?: DefenceCliScope
  cliInspectCmd?: string
  cliRemoveCmd?: string
  status: "active" | "expiring"
  target: string
  config: { k: string; v: string }[]
  notAfter: string | null
  ttlLabel: string
  ttlPct: number
  catches24h: number
  lastSeenAt?: string | null
  activeConnections?: number
  cliBindingCount?: number
}

export interface ApiDefenceOverviewData {
  catches: ApiDefenceCatch[]
  bindings: ApiDefenceBinding[]
  totalCatches24h: number
  catchesByNode24h: Record<string, number>
  hostDefenseByNode?: Record<string, NodeHostDefenseMetrics>
}

export interface DefenceProtectionsParams {
  q?: string
  realm?: string
  layer?: "all" | DefenceLayer
  kind?: DefenceMechanism | ""
  source?: DefenceSourceFilter
  node?: string
  sort?: DefenceProtectionSort
  page?: number
  pageSize?: number
}

export interface ApiDefenceProtectionsData {
  items: ApiDefenceBinding[]
  total: number
  page: number
  pageSize: number
  counts: {
    all: number
    guardian: number
    cli: number
  }
  layerCounts: {
    active: number
    host: number
  }
  hostDefenseByNode: Record<string, NodeHostDefenseMetrics>
}

export interface DefenceCatchesParams {
  realm?: string
  node?: string
  limit?: number
}

export interface ApiDefenceCatchesData {
  catches: ApiDefenceCatch[]
}

const defenceKeys = {
  all: ["defence"] as const,
  overview: ["defence", "overview"] as const,
  protections: (params: DefenceProtectionsParams) => ["defence", "protections", params] as const,
  catches: (params: DefenceCatchesParams) => ["defence", "catches", params] as const,
}

const defenceOverviewQuery = () =>
  queryOptions({
    queryKey: defenceKeys.overview,
    queryFn: async () => read<ApiDefenceOverviewData>(await fetch("/api/guardian/defence/overview")),
    retry: retryUnlessAnswered,
  })

const defenceCatchesQuery = (params: DefenceCatchesParams) => {
  const qs = new URLSearchParams()
  if (params.realm && params.realm !== "all") qs.set("realm", params.realm)
  if (params.node) qs.set("node", params.node)
  if (params.limit) qs.set("limit", String(params.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ""
  return queryOptions({
    queryKey: defenceKeys.catches(params),
    queryFn: async ({ signal }) =>
      read<ApiDefenceCatchesData>(await fetch(`/api/guardian/defence/catches${suffix}`, { signal })),
    retry: retryUnlessAnswered,
  })
}

const defenceProtectionsQuery = (params: DefenceProtectionsParams) => {
  const qs = new URLSearchParams()
  if (params.q?.trim()) qs.set("q", params.q.trim())
  if (params.realm && params.realm !== "all") qs.set("realm", params.realm)
  if (params.layer && params.layer !== "all") qs.set("layer", params.layer)
  if (params.kind) qs.set("kind", params.kind)
  if (params.source && params.source !== "all") qs.set("source", params.source)
  if (params.node) qs.set("node", params.node)
  if (params.sort && params.sort !== "catches_desc") qs.set("sort", params.sort)
  if (params.page && params.page > 1) qs.set("page", String(params.page))
  if (params.pageSize) qs.set("pageSize", String(params.pageSize))
  const suffix = qs.toString() ? `?${qs.toString()}` : ""
  return queryOptions({
    queryKey: defenceKeys.protections(params),
    queryFn: async ({ signal }) =>
      read<ApiDefenceProtectionsData>(await fetch(`/api/guardian/defence/protections${suffix}`, { signal })),
    retry: retryUnlessAnswered,
  })
}

export function useDefenceOverview(enabled = true) {
  return useQuery({ ...defenceOverviewQuery(), enabled })
}

export function useDefenceProtections(params: DefenceProtectionsParams, enabled = true) {
  return useQuery({ ...defenceProtectionsQuery(params), enabled })
}

export function useDefenceCatches(params: DefenceCatchesParams, enabled = true) {
  return useQuery({ ...defenceCatchesQuery(params), enabled })
}

export { defenceKeys }
