"use client"

import { keepPreviousData, queryOptions, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query"

import type {
  ApiInventory,
  ApiInventoryMachine,
  ApiInventoryService,
  ApiInventoryServiceDetail,
  InventoryPolicy,
  InventorySource,
  InventoryWindow,
} from "@/lib/guardian/api-types"
import { byId, read, retryUnlessAnswered, type ById } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * An overlay realm's PQC inventory: the key exchanges its observing machines
 * saw, one row per service pair, as the API judged them. Auditor and up — the
 * API refuses a user, and the console asks only for those it would answer.
 *
 *     ["realms", realmId, "inventory", { window, source, policy }]                  the inventory
 *     ["realms", realmId, "inventory", "services", serviceId, { window, policy }]   one pair, with its evidence
 *     ["realms", realmId, "inventory", "machines", { window }]                      who observes
 *
 * A record, not something the console writes: nothing here is a mutation.
 */
interface InventoryFilters {
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
}

const inventoryKeys = {
  inventory: (realmId: string) => [...realmKeys.realm(realmId), "inventory"] as const,
  report: (realmId: string, { window, source, policy }: InventoryFilters) =>
    [...inventoryKeys.inventory(realmId), { window, source, policy }] as const,
  service: (realmId: string, serviceId: string, { window, policy }: Pick<InventoryFilters, "window" | "policy">) =>
    [...inventoryKeys.inventory(realmId), "services", serviceId, { window, policy }] as const,
  machines: (realmId: string, window: InventoryWindow) => [...inventoryKeys.inventory(realmId), "machines", { window }] as const,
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

function useInventory(realmId: string, filters: InventoryFilters, { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...inventoryQuery(realmId, filters, poll), enabled })
}

/**
 * Every realm's inventory over the same filters: one read per realm, each the
 * same entry the inventory page reads, so the Overview's sums and the page's
 * figures come from one cache. `reports` is in `realmIds`' order, undefined
 * until a realm's answer is in.
 */
function useRealmInventories(realmIds: string[], filters: InventoryFilters, { enabled }: { enabled: boolean }) {
  return useQueries({
    queries: enabled ? realmIds.map((id) => inventoryQuery(id, filters, false)) : [],
    combine: combineInventories,
  })
}

function combineInventories(results: UseQueryResult<InventoryReport>[]) {
  return {
    reports: results.map((r) => r.data),
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** One pair with its evidence, while its sheet is open. */
function useInventoryService(
  realmId: string,
  serviceId: string | null,
  filters: Pick<InventoryFilters, "window" | "policy">
) {
  return useQuery({ ...serviceQuery(realmId, serviceId ?? "", filters), enabled: serviceId !== null })
}

function useInventoryMachines(realmId: string, window: InventoryWindow, { enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...machinesQuery(realmId, window, poll), enabled })
}

/** The inventory, read again on the operator's ask. */
function useRefreshInventory(realmId: string, filters: InventoryFilters) {
  return useRefresh([inventoryKeys.report(realmId, filters)])
}

/** Who observes, read again on the operator's ask. */
function useRefreshInventoryMachines(realmId: string, window: InventoryWindow) {
  return useRefresh([inventoryKeys.machines(realmId, window)])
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
  useInventory,
  useInventoryMachines,
  useInventoryService,
  useRealmInventories,
  useRefreshInventory,
  useRefreshInventoryMachines,
  type InventoryFilters,
  type InventoryReport,
}
