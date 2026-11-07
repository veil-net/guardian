"use client"

import * as React from "react"

import { RequireCredential } from "@/components/console/first-run"
import {
  ExportMenu,
  NeedsAuditor,
  PolicyChoice,
  RealmChoice,
  ScopeControls,
  useAddressParams,
  useFallbackRealm,
  useRealmName,
  useScopeRealms,
  WindowChoice,
} from "@/components/console/discover/scope"
import { algorithmsOf, InventoryAlgorithms } from "@/components/console/inventory/algorithms"
import { InventoryConnections } from "@/components/console/inventory/connections"
import { CoverageLine, NothingAssessed } from "@/components/console/inventory/empty"
import { InventoryMachines } from "@/components/console/inventory/machines"
import { ServiceSheet, type OpenPair } from "@/components/console/inventory/service-sheet"
import { inventoryHref, inventoryParamsFrom, type InventoryParams } from "@/components/console/inventory/vocabulary"
import { Loading, Note, Page, PageHeader, Segmented } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import {
  useRealmInventoryMachines,
  useRefreshInventories,
  useRefreshInventoryMachines,
  useScopedInventory,
} from "@/hooks/use-inventory"

/**
 * The PQC inventory: every cryptographic exchange each realm's observing
 * machines saw (its connections, the algorithms they agreed, and the machines
 * that observe), how exposed each is to a quantum computer, and who must
 * change to fix it. One realm, or every realm summed. Auditors and up read
 * it; a user is told it is not theirs.
 */
export function InventoryView() {
  return (
    <RequireCredential>
      <Inventory />
    </RequireCredential>
  )
}

function Inventory() {
  const g = useConsole()
  const fallback = useFallbackRealm("first")
  const realmIds = g.realms.map((r) => r.id)
  const [params, set] = useAddressParams((sp) => inventoryParamsFrom(sp, realmIds, fallback), inventoryHref)
  const [open, setOpen] = React.useState<OpenPair | null>(null)
  const scopeName = useRealmName()(params.realm)

  const realms = useScopeRealms(params.realm)
  const filters = { window: params.window, source: params.source, policy: params.policy }
  const report = useScopedInventory(realms, filters, { enabled: g.can.audit, poll: g.live })
  // The source facet counts every source; the default, so usually read already.
  const everySource = useScopedInventory(realms, { ...filters, source: "all" }, {
    enabled: g.can.audit && params.tab === "connections" && params.source !== "all",
  })
  const machines = useRealmInventoryMachines(realms, params.window, {
    enabled: g.can.audit && params.tab === "observers",
    poll: g.live,
  })
  const refresh = useRefreshInventories(realms, filters)
  const refreshMachines = useRefreshInventoryMachines(realms, params.window)

  const header = (
    <PageHeader
      title="Inventory"
      description="Every cryptographic exchange the fleet makes, and where each was seen."
      info={{
        label: "About the PQC inventory",
        text: "Built from the key exchanges your machines see in transit. A service pair is one application and the service it reached.",
      }}
    >
      {g.can.audit && (
        <ScopeControls>
          <RealmChoice value={params.realm} onChange={(realm) => set({ realm })} />
          <PolicyChoice value={params.policy} onChange={(policy) => set({ policy })} />
          <WindowChoice value={params.window} onChange={(window) => set({ window })} />
          <ExportMenu scope={params} />
        </ScopeControls>
      )}
    </PageHeader>
  )

  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="The PQC inventory needs guardian-auditor"
        text="It lists what every machine talks to, and how, which is an auditor's record to read."
      />
    )

  const data = report.data
  const tabs = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Segmented
        label="View"
        listClassName="max-sm:w-full"
        className="max-sm:w-full"
        value={params.tab}
        onValueChange={(tab: InventoryParams["tab"]) => set({ tab })}
        items={[
          { value: "connections", label: "Connections", count: data?.services.length },
          { value: "algorithms", label: "Algorithms", count: data ? algorithmsOf(data.services).length : undefined },
          { value: "observers", label: "Observers", count: data?.coverage.machines },
        ]}
      />
      {data && <CoverageLine coverage={data.coverage} className="ml-auto max-sm:ml-0" />}
    </div>
  )

  const body = (() => {
    if (params.tab === "observers")
      return (
        <InventoryMachines
          machines={machines.machines}
          pending={machines.pending}
          error={machines.error}
          params={params}
          set={set}
          refresh={refreshMachines}
        />
      )
    if (report.pending) return <Loading label="Reading the inventory…" lines={6} />
    if (report.error || !data) return <Note>{report.error?.message ?? "The inventory could not be read."}</Note>
    if (data.summary.pairs === 0) return <NothingAssessed observers={inventoryHref({ ...params, tab: "observers" })} />
    if (params.tab === "algorithms")
      return <InventoryAlgorithms services={data.services} refresh={refresh} onPick={(group) => set({ tab: "connections", group })} />
    return (
      <InventoryConnections
        // A search a link opens with is the box's first value; a new one opens fresh.
        key={params.q}
        report={data}
        everySource={params.source === "all" ? data : everySource.data}
        params={params}
        set={set}
        scopeName={scopeName}
        refresh={refresh}
        onOpen={(s) => setOpen({ realmId: s.realmId, id: s.id })}
      />
    )
  })()

  return (
    <Page className="flex-1">
      {header}
      {tabs}
      {body}
      <ServiceSheet open={open} window={params.window} policy={params.policy} onClose={() => setOpen(null)} />
    </Page>
  )
}
