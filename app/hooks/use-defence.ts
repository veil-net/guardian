"use client"

import { queryOptions, useQuery } from "@tanstack/react-query"

import { read, retryUnlessAnswered } from "@/lib/query"

export type DefenceMechanism = "canary" | "tarpit" | "mirage" | "host-defense" | "redirect" | "freeze-egress"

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
}

export interface ApiDefenceBinding {
  id: string
  nodeId: string
  nodeName: string
  realmId: string
  kind: DefenceMechanism
  title: string
  status: "active" | "expiring"
  target: string
  config: { k: string; v: string }[]
  notAfter: string | null
  ttlLabel: string
  ttlPct: number
  catches24h: number
}

export interface ApiDefenceOverviewData {
  catches: ApiDefenceCatch[]
  bindings: ApiDefenceBinding[]
  totalCatches24h: number
  catchesByNode24h: Record<string, number>
}

const defenceKeys = {
  all: ["defence"] as const,
  overview: ["defence", "overview"] as const,
}

const defenceOverviewQuery = () =>
  queryOptions({
    queryKey: defenceKeys.overview,
    queryFn: async () => read<ApiDefenceOverviewData>(await fetch("/api/guardian/defence/overview")),
    retry: retryUnlessAnswered,
  })

export function useDefenceOverview(enabled = true) {
  return useQuery({ ...defenceOverviewQuery(), enabled })
}

export { defenceKeys }
