"use client"

import * as React from "react"
import { keepPreviousData, queryOptions, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query"

import type {
  ApiAgentPlan,
  ApiInventory,
  ApiInventoryChange,
  ApiInventoryMachine,
  ApiInventoryPlan,
  ApiInventoryService,
  ApiInventoryServiceDetail,
  ApiNarrative,
  ApiPlanPair,
  ApiPlanStep,
  ApiReadinessReport,
  InventoryPolicy,
  InventorySource,
  InventoryWindow,
} from "@/lib/guardian/api-types"
import { WORST } from "@/lib/guardian/exports"
import { byId, type ById, read, readOnce, retryUnlessAnswered } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"
import { ALL_REALMS } from "@/stores/scope"

/**
 * An overlay realm's PQC inventory: the key exchanges its observing machines
 * saw, one row per service pair, as the API judged them. Auditor and up — the
 * API refuses a user, and the console asks only for those it would answer.
 *
 *     ["realms", realmId, "inventory", { window, source, policy }]                  the inventory
 *     ["realms", realmId, "inventory", "services", serviceId, { window, policy }]   one pair, with its evidence
 *     ["realms", realmId, "inventory", "machines", { window }]                      who observes
 *     ["realms", realmId, "inventory", "plan", { window, source, policy }]          the migration plan
 *     ["realms", realmId, "inventory", "plan", "agent"]                             an AI agent's analysis of it
 *     ["realms", realmId, "inventory", "report", { window, source, policy, narrative }]  a readiness report, read once
 *     ["inventory", "report", { window, source, policy, narrative }]                     every realm's, read once
 *     ["realms", realmId, "inventory", "report", "narrative"]                       an AI agent's sections for it
 *     ["inventory", "report", "narrative"]                                          and for every realm's
 *
 * A record, not something the console writes: nothing here is a mutation. An
 * AI agent's plan and report sections are written by its account alone.
 */
interface InventoryFilters {
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
}

/** A readiness report's filters: the inventory's, and whether it carries the AI agent's sections (`none`: the computed report alone). */
interface ReportFilters extends InventoryFilters {
  narrative?: "agent" | "none"
}

const inventoryKeys = {
  inventory: (realmId: string) => [...realmKeys.realm(realmId), "inventory"] as const,
  report: (realmId: string, { window, source, policy }: InventoryFilters) =>
    [...inventoryKeys.inventory(realmId), { window, source, policy }] as const,
  service: (realmId: string, serviceId: string, { window, policy }: Pick<InventoryFilters, "window" | "policy">) =>
    [...inventoryKeys.inventory(realmId), "services", serviceId, { window, policy }] as const,
  machines: (realmId: string, window: InventoryWindow) => [...inventoryKeys.inventory(realmId), "machines", { window }] as const,
  plan: (realmId: string, { window, source, policy }: InventoryFilters) =>
    [...inventoryKeys.inventory(realmId), "plan", { window, source, policy }] as const,
  readiness: (realmId: string, { window, source, policy, narrative = "agent" }: ReportFilters) =>
    [...inventoryKeys.inventory(realmId), "report", { window, source, policy, narrative }] as const,
  allReadiness: ({ window, source, policy, narrative = "agent" }: ReportFilters) =>
    ["inventory", "report", { window, source, policy, narrative }] as const,
  agentPlan: (realmId: string) => [...inventoryKeys.inventory(realmId), "plan", "agent"] as const,
  narrative: (realmId: string) => [...inventoryKeys.inventory(realmId), "report", "narrative"] as const,
  allNarrative: ["inventory", "report", "narrative"] as const,
}

/**
 * The inventory as the cache holds it: its pairs as a map by id, and their ids
 * in the API's order — worst risk first, then the most recently seen — which
 * is the order every list of them reads in.
 */
interface InventoryReport extends Omit<ApiInventory, "services"> {
  services: ById<ApiInventoryService>
  ranked: string[]
}

/** The pairs, in the API's order. */
const rankedServices = (report: InventoryReport) => report.ranked.map((id) => report.services[id])

const enc = encodeURIComponent
const inventoryPath = (realmId: string) => `/api/guardian/realms/${enc(realmId)}/inventory`
const search = (params: Record<string, string>) => new URLSearchParams(params).toString()

/**
 * A new window, source or policy keeps the last answer on screen until its own
 * arrives; another realm never shows this one's.
 */
const sameRealm =
  (realmId: string) =>
  <T>(previous: T | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined) =>
    previousQuery?.queryKey[1] === realmId ? keepPreviousData(previous) : undefined

/** `GET /realms/:id/inventory`. The observer reports every minute, so a minute is plenty. */
const inventoryQuery = (realmId: string, filters: InventoryFilters, poll: boolean) =>
  queryOptions({
    queryKey: inventoryKeys.report(realmId, filters),
    queryFn: async (): Promise<InventoryReport> => {
      const { services, ...rest } = await read<ApiInventory>(
        await fetch(`${inventoryPath(realmId)}?${search({ window: filters.window, source: filters.source, policy: filters.policy })}`)
      )
      return { ...rest, services: byId(services), ranked: services.map((s) => s.id) }
    },
    refetchInterval: poll ? 60_000 : false,
    placeholderData: sameRealm(realmId),
    retry: retryUnlessAnswered,
  })

/** `GET /realms/:id/inventory/services/:serviceId`: what the detail sheet shows. */
const serviceQuery = (realmId: string, serviceId: string, filters: Pick<InventoryFilters, "window" | "policy">) =>
  queryOptions({
    queryKey: inventoryKeys.service(realmId, serviceId, filters),
    queryFn: async () =>
      read<ApiInventoryServiceDetail>(
        await fetch(`${inventoryPath(realmId)}/services/${enc(serviceId)}?${search({ window: filters.window, policy: filters.policy })}`)
      ),
    retry: retryUnlessAnswered,
  })

/** `GET /realms/:id/inventory/machines`, by node id. */
const machinesQuery = (realmId: string, window: InventoryWindow, poll: boolean) =>
  queryOptions({
    queryKey: inventoryKeys.machines(realmId, window),
    queryFn: async (): Promise<ById<ApiInventoryMachine>> =>
      Object.fromEntries(
        (await read<ApiInventoryMachine[]>(await fetch(`${inventoryPath(realmId)}/machines?${search({ window })}`))).map((m) => [
          m.nodeId,
          m,
        ])
      ),
    refetchInterval: poll ? 60_000 : false,
    placeholderData: sameRealm(realmId),
    retry: retryUnlessAnswered,
  })

/**
 * `GET /realms/:id/inventory/plan`: the migration plan over every pair, worked
 * out by the API from the rows the inventory reads, so polled as that is.
 */
const planQuery = (realmId: string, filters: InventoryFilters, poll: boolean) =>
  queryOptions({
    queryKey: inventoryKeys.plan(realmId, filters),
    queryFn: async () =>
      read<ApiInventoryPlan>(
        await fetch(`${inventoryPath(realmId)}/plan?${search({ window: filters.window, source: filters.source, policy: filters.policy })}`)
      ),
    refetchInterval: poll ? 60_000 : false,
    placeholderData: sameRealm(realmId),
    retry: retryUnlessAnswered,
  })

/**
 * `GET /realms/:id/inventory/plan/agent`: the newest analysis an AI agent
 * wrote of the realm's plan, or null. Never polled: the agent writes one a
 * week, and each read counts what changed since on the API; a visit to the
 * page reads it again.
 */
const agentPlanQuery = (realmId: string) =>
  queryOptions({
    queryKey: inventoryKeys.agentPlan(realmId),
    queryFn: async () => (await read<{ plan: ApiAgentPlan | null }>(await fetch(`${inventoryPath(realmId)}/plan/agent`))).plan,
    retry: retryUnlessAnswered,
  })

/**
 * The AI agent's analyses of the plans in scope: one read per realm, the
 * realms it wrote one for in `plans`. A realm that could not be read is the
 * error, from its first failed attempt: the computed plan stands without it,
 * so it does not wait on the retries.
 */
function useScopedAgentPlans(realmIds: string[], { enabled }: { enabled: boolean }) {
  return useQueries({
    queries: enabled ? realmIds.map((id) => agentPlanQuery(id)) : [],
    combine: combineAgentPlans,
  })
}

function combineAgentPlans(results: UseQueryResult<ApiAgentPlan | null>[]) {
  return {
    plans: results.flatMap((r) => (r.data ? [r.data] : [])),
    pending: results.some((r) => r.isPending && r.failureCount === 0),
    error: results.map((r) => r.error ?? (r.failureCount > 0 ? r.failureReason : null)).find(Boolean) ?? null,
  }
}

/**
 * `GET /realms/:id/inventory/report/narrative`, or `GET
 * /inventory/report/narrative` for every realm's (`ALL_REALMS`): the newest
 * sections an AI agent wrote for the readiness report, or null.
 */
const narrativeQuery = (realm: string) =>
  queryOptions({
    queryKey: realm === ALL_REALMS ? inventoryKeys.allNarrative : inventoryKeys.narrative(realm),
    queryFn: async () =>
      (
        await read<{ narrative: ApiNarrative | null }>(
          await fetch(`${realm === ALL_REALMS ? "/api/guardian/inventory" : inventoryPath(realm)}/report/narrative`)
        )
      ).narrative,
    retry: retryUnlessAnswered,
  })

function useNarrative(realm: string, { enabled }: { enabled: boolean }) {
  return useQuery({ ...narrativeQuery(realm), enabled })
}

/**
 * Every realm's inventory over the same filters: one read per realm, each the
 * same entry a one-realm read makes, so the Overview's sums and Discover's
 * pages come from one cache. `reports` is in `realmIds`' order, undefined until
 * a realm's answer is in. One realm is a list of one.
 */
function useRealmInventories(
  realmIds: string[],
  filters: InventoryFilters,
  { enabled, poll = false }: { enabled: boolean; poll?: boolean }
) {
  return useQueries({
    queries: enabled ? realmIds.map((id) => inventoryQuery(id, filters, poll)) : [],
    combine: combineReports<InventoryReport>,
  })
}

/** One read per realm, in `realmIds`' order: each realm's answer, undefined until it is in. */
function combineReports<T>(results: UseQueryResult<T>[]) {
  return {
    reports: results.map((r) => r.data),
    pending: results.some((r) => r.isPending),
    isFetching: results.some((r) => r.isFetching),
    error: results.find((r) => r.error)?.error ?? null,
    refetch: () => Promise.all(results.map((r) => r.refetch())),
  }
}

/**
 * Discover reads one realm or every realm. Every realm is one read per realm,
 * summed here, so each page draws one shape either way: the pairs carry their
 * realm, and a pair's `key` is unique across realms (its id is unique within
 * one).
 */
interface ScopedService extends ApiInventoryService {
  realmId: string
  key: string
}

interface ScopedChange extends ApiInventoryChange {
  realmId: string
  key: string
}

interface ScopedInventory extends Omit<ApiInventory, "services" | "changes"> {
  realmIds: string[]
  /** Worst risk first, then the most recently seen: the API's order, across realms. */
  services: ScopedService[]
  changes: { becameSafe: ScopedChange[]; regressed: ScopedChange[]; noLongerObserved: ScopedChange[] }
}

const SUMMARY: (keyof ApiInventory["summary"])[] = [
  "pairs",
  "safe",
  "critical",
  "high",
  "medium",
  "unassessed",
  "none",
  "blockedByServer",
  "blockedByClient",
  "blockedByProtocol",
  "blockedUnclear",
  "serverReady",
]

const tagged =
  (realmId: string) =>
  <T extends { id: string }>(x: T) => ({ ...x, realmId, key: `${realmId}:${x.id}` })

const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b)

/**
 * `reports` in `realmIds`' order, summed: undefined until every one is in. One
 * realm keeps the API's own order; several are put back in it.
 */
function mergeInventories(realmIds: string[], reports: (InventoryReport | undefined)[]): ScopedInventory | undefined {
  if (!reports.length || reports.some((r) => !r)) return undefined
  const all = reports as InventoryReport[]
  const sum = (f: (r: InventoryReport) => number) => all.reduce((n, r) => n + f(r), 0)
  const services = all.flatMap((r, i) => rankedServices(r).map(tagged(realmIds[i])))
  if (all.length > 1)
    services.sort((a, b) => WORST.indexOf(a.risk) - WORST.indexOf(b.risk) || b.lastSeen.localeCompare(a.lastSeen))
  const changes = (k: keyof ApiInventory["changes"]) =>
    all.flatMap((r, i) => r.changes[k].map(tagged(realmIds[i]))).sort((a, b) => b.at.localeCompare(a.at))
  const days = new Map<string, { day: string; pairs: number; safe: number }>()
  for (const r of all)
    for (const t of r.trend) {
      const d = days.get(t.day) ?? { day: t.day, pairs: 0, safe: 0 }
      days.set(t.day, { day: t.day, pairs: d.pairs + t.pairs, safe: d.safe + t.safe })
    }
  return {
    realmIds,
    window: all[0].window,
    source: all[0].source,
    policy: all[0].policy,
    coverage: {
      machines: sum((r) => r.coverage.machines),
      observing: sum((r) => r.coverage.observing),
      reporting: sum((r) => r.coverage.reporting),
      lastRecordAt: all.reduce<string | null>((at, r) => later(at, r.coverage.lastRecordAt), null),
    },
    summary: Object.fromEntries(SUMMARY.map((k) => [k, sum((r) => r.summary[k])])) as ApiInventory["summary"],
    services,
    total: sum((r) => r.total),
    changes: { becameSafe: changes("becameSafe"), regressed: changes("regressed"), noLongerObserved: changes("noLongerObserved") },
    trend: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
  }
}

/**
 * The inventory of one realm or several, summed as one: what every Discover
 * page reads. `data` waits for every realm.
 */
function useScopedInventory(
  realmIds: string[],
  filters: InventoryFilters,
  { enabled, poll = false }: { enabled: boolean; poll?: boolean }
) {
  const { reports, pending, isFetching, error, refetch } = useRealmInventories(realmIds, filters, { enabled, poll })
  // By value: the caller's list is a new array each render.
  const ids = realmIds.join("\n")
  const data = React.useMemo(() => mergeInventories(ids ? ids.split("\n") : [], reports), [ids, reports])
  const shown = useKept(ids, data)
  return { data: shown, pending: pending && !shown, isFetching, error, refetch }
}

/**
 * The last answer for the same realms while a new window, source or policy is
 * read, as `keepPreviousData` keeps one query's: one read per realm is a new
 * query each, which keeps nothing. Another set of realms never shows this
 * one's.
 */
function useKept<T>(ids: string, data: T | undefined) {
  const [kept, setKept] = React.useState<{ ids: string; data: T } | null>(null)
  if (data !== undefined && (kept?.data !== data || kept.ids !== ids)) setKept({ ids, data })
  return data ?? (kept?.ids === ids ? kept.data : undefined)
}

/**
 * A step of the plan across realms: its realm, a key unique across them, and
 * its pairs each keyed as a `ScopedService` is, so a pair finds its step.
 */
interface ScopedStep extends Omit<ApiPlanStep, "key" | "pairs"> {
  realmId: string
  key: string
  pairs: (ApiPlanPair & { realmId: string; key: string })[]
}

interface ScopedPlan extends Omit<ApiInventoryPlan, "steps"> {
  realmIds: string[]
  /** In the order to make them, across realms. */
  steps: ScopedStep[]
  /** Each pair's step, counted from 1, by the pair's key. */
  stepByPair: Record<string, number>
}

/**
 * The plan's order, as the API orders one realm's: exposed now first, then
 * the change that fixes the most flows, then by subject.
 */
const byPlanOrder = (a: ScopedStep, b: ScopedStep) =>
  WORST.indexOf(a.worst) - WORST.indexOf(b.worst) || b.flows - a.flows || a.subject.localeCompare(b.subject)

/**
 * `plans` in `realmIds`' order, as one plan: undefined until every one is in.
 * One realm keeps the API's order; several are put back in it, and their
 * steps numbered again. A change is never across realms, so none is merged.
 */
function mergePlans(realmIds: string[], plans: (ApiInventoryPlan | undefined)[]): ScopedPlan | undefined {
  if (!plans.length || plans.some((p) => !p)) return undefined
  const all = plans as ApiInventoryPlan[]
  const sum = (f: (p: ApiInventoryPlan) => number) => all.reduce((n, p) => n + f(p), 0)
  const steps = all.flatMap((p, i) =>
    p.steps.map((s) => ({ ...s, realmId: realmIds[i], key: `${realmIds[i]}|${s.key}`, pairs: s.pairs.map(tagged(realmIds[i])) }))
  )
  if (all.length > 1) steps.sort(byPlanOrder)
  const groupTotals = new Map<string, { group: string | null; keyExchange: string; pairs: number }>()
  for (const p of all) {
    for (const g of p.other.groups) {
      const k = `${g.group ?? ""}\0${g.keyExchange}`
      const cur = groupTotals.get(k)
      if (cur) cur.pairs += g.pairs
      else groupTotals.set(k, { ...g })
    }
  }
  return {
    realmIds,
    window: all[0].window,
    source: all[0].source,
    policy: all[0].policy,
    steps,
    stepByPair: Object.fromEntries(steps.flatMap((s, i) => s.pairs.map((p) => [p.key, i + 1]))),
    atRisk: sum((p) => p.atRisk),
    flows: sum((p) => p.flows),
    other: {
      policy: all[0].other.policy,
      pairs: sum((p) => p.other.pairs),
      groups: [...groupTotals.values()],
    },
    // The deployment's, the same in every realm.
    deadlines: all[0].deadlines,
  }
}

/**
 * The migration plan of one realm or several, as one: what the plan page and
 * a pair's sheet read. One read per realm, under that realm's inventory key;
 * `data` waits for every realm, and keeps the last answer for the same realms
 * while new filters are read.
 */
function useScopedPlan(
  realmIds: string[],
  filters: InventoryFilters,
  { enabled, poll = false }: { enabled: boolean; poll?: boolean }
) {
  const { reports, pending, isFetching, error, refetch } = useQueries({
    queries: enabled ? realmIds.map((id) => planQuery(id, filters, poll)) : [],
    combine: combineReports<ApiInventoryPlan>,
  })
  const ids = realmIds.join("\n")
  const data = React.useMemo(() => mergePlans(ids ? ids.split("\n") : [], reports), [ids, reports])
  const shown = useKept(ids, data)
  return { data: shown, pending: pending && !shown, isFetching, error, refetch }
}

/**
 * A readiness report, one realm's or every realm's (`ALL_REALMS`):
 * `GET /realms/:id/inventory/report` or `GET /inventory/report`, with
 * `narrative=none` for the computed report alone, without the AI agent's
 * sections. The API records each read under the id it answers, so it is a
 * read-once document: never refetched, never retried, and let go with the
 * page (`gcTime: 0`), so the next visit is a new report under a new id.
 */
const readinessQuery = (realm: string, filters: ReportFilters) =>
  queryOptions({
    queryKey: realm === ALL_REALMS ? inventoryKeys.allReadiness(filters) : inventoryKeys.readiness(realm, filters),
    queryFn: async () =>
      read<ApiReadinessReport>(
        await fetch(
          `${realm === ALL_REALMS ? "/api/guardian/inventory" : inventoryPath(realm)}/report?${search({
            window: filters.window,
            source: filters.source,
            policy: filters.policy,
            ...(filters.narrative === "none" ? { narrative: "none" } : {}),
          })}`
        )
      ),
    ...readOnce,
  })

/** The readiness report the document page shows. */
function useReadinessReport(realm: string, filters: ReportFilters, { enabled }: { enabled: boolean }) {
  return useQuery({ ...readinessQuery(realm, filters), enabled })
}

/** One pair with its evidence, while its sheet is open. */
function useInventoryService(
  realmId: string,
  serviceId: string | null,
  filters: Pick<InventoryFilters, "window" | "policy">
) {
  return useQuery({ ...serviceQuery(realmId, serviceId ?? "", filters), enabled: serviceId !== null })
}

/** Who observes, in every realm of `realmIds`: one read per realm, flattened. */
function useRealmInventoryMachines(
  realmIds: string[],
  window: InventoryWindow,
  { enabled, poll }: { enabled: boolean; poll: boolean }
) {
  const q = useQueries({
    queries: enabled ? realmIds.map((id) => machinesQuery(id, window, poll)) : [],
    combine: combineMachines,
  })
  const machines = useKept(realmIds.join("\n"), q.machines)
  return { ...q, machines, pending: q.pending && !machines }
}

function combineMachines(results: UseQueryResult<ById<ApiInventoryMachine>>[]) {
  return {
    machines: results.every((r) => r.data) ? results.flatMap((r) => Object.values(r.data!)) : undefined,
    pending: results.some((r) => r.isPending),
    isFetching: results.some((r) => r.isFetching),
    error: results.find((r) => r.error)?.error ?? null,
    refetch: () => Promise.all(results.map((r) => r.refetch())),
  }
}

/** The inventories of `realmIds`, read again on the operator's ask. */
function useRefreshInventories(realmIds: string[], filters: InventoryFilters) {
  return useRefresh(realmIds.map((id) => inventoryKeys.report(id, filters)))
}

/** Who observes in `realmIds`, read again on the operator's ask. */
function useRefreshInventoryMachines(realmIds: string[], window: InventoryWindow) {
  return useRefresh(realmIds.map((id) => inventoryKeys.machines(id, window)))
}

/**
 * Where an export downloads from: `GET /realms/:id/inventory/cbom` (CycloneDX
 * 1.6) or `/csv`, over the filters on screen. A link, not a query: the browser
 * saves what the API names, and nothing of it is cached here.
 */
const inventoryExportHref = (realmId: string, kind: "cbom" | "csv", filters: InventoryFilters) =>
  `${inventoryPath(realmId)}/${kind}?${search({ window: filters.window, source: filters.source, policy: filters.policy })}`

/**
 * Every realm's CBOM in one CycloneDX 1.6 file: `GET /inventory/cbom`, over
 * the window and filters on screen. A link, like the realm's own.
 */
const allRealmsCbomHref = (filters: InventoryFilters) =>
  `/api/guardian/inventory/cbom?${search({ window: filters.window, source: filters.source, policy: filters.policy })}`

export {
  allRealmsCbomHref,
  inventoryExportHref,
  inventoryKeys,
  rankedServices,
  useInventoryService,
  useNarrative,
  useReadinessReport,
  useRealmInventories,
  useRealmInventoryMachines,
  useRefreshInventories,
  useRefreshInventoryMachines,
  useScopedAgentPlans,
  useScopedInventory,
  useScopedPlan,
  type InventoryFilters,
  type InventoryReport,
  type ReportFilters,
  type ScopedChange,
  type ScopedInventory,
  type ScopedPlan,
  type ScopedService,
  type ScopedStep,
}
