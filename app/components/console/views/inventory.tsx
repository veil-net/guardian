"use client"

import * as React from "react"

import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import {
  ExportMenu,
  NeedsAuditor,
  PolicyChoice,
  ScopeSheet,
  useScopeRealms,
  WindowChoice,
} from "@/components/console/discover/scope"
import { algorithmsOf, InventoryAlgorithms } from "@/components/console/inventory/algorithms"
import { InventoryConnections } from "@/components/console/inventory/connections"
import { CoverageLine, NothingAssessed } from "@/components/console/inventory/empty"
import { InventoryMachines } from "@/components/console/inventory/machines"
import { ServiceSheet, type OpenPair } from "@/components/console/inventory/service-sheet"
import { inventoryHref, inventoryParamsFrom, type InventoryParams } from "@/components/console/inventory/vocabulary"
import { HeaderFold, Loading, Page, PageHeader, toPageTop, UnderlineTabs } from "@/components/console/primitives"
import { useScopedParams } from "@/components/console/realm-scope"
import { useConsole } from "@/hooks/use-console"
import {
  useRealmInventoryMachines,
  useRefreshInventories,
  useRefreshInventoryMachines,
  useScopedInventory,
} from "@/hooks/use-inventory"
import { EmptyState, ReadError } from "@/components/console/states"

/**
 * The PQC inventory: every cryptographic exchange each realm's observing
 * nodes saw (its connections, the algorithms they agreed, and the nodes that
 * observe), how exposed each is to a quantum computer, and which side must
 * change to fix it. One realm, or every realm summed. Auditors and up read
 * it; a user is told it is not theirs.
 */
export function InventoryView() {
  return (
    <RequireCapability capability="discovery">
      <RequireCredential>
        <Inventory />
      </RequireCredential>
    </RequireCapability>
  )
}

function Inventory() {
  const g = useConsole()
  const realmIds = g.realms.map((r) => r.id)
  // The realm is the scope's: one, or every realm summed.
  const [params, set] = useScopedParams((sp, realm) => ({ ...inventoryParamsFrom(sp, realmIds, realm), realm }), inventoryHref)
  const [open, setOpen] = React.useState<OpenPair | null>(null)

  const realms = useScopeRealms(params.realm)
  const filters = { window: params.window, source: params.source, policy: params.policy }
  const report = useScopedInventory(realms, filters, { enabled: g.can.realmAudit, poll: g.live })
  // The source facet counts every source; the default, so usually read already.
  const everySource = useScopedInventory(realms, { ...filters, source: "all" }, {
    enabled: g.can.realmAudit && params.tab === "connections" && params.source !== "all",
  })
  const machines = useRealmInventoryMachines(realms, params.window, {
    enabled: g.can.realmAudit && params.tab === "observers",
    poll: g.live,
  })
  const refresh = useRefreshInventories(realms, filters)
  const refreshMachines = useRefreshInventoryMachines(realms, params.window)

  const data = report.data
  // In the page's header, so they stay as the table scrolls beneath; on a phone the coverage line folds away once it has.
  const tabs = g.can.realmAudit && (
    <div className="flex flex-col">
      <UnderlineTabs
        label="View"
        value={params.tab}
        onValueChange={(tab: InventoryParams["tab"]) => {
          set({ tab })
          toPageTop()
        }}
        items={[
          // Every pair seen, which may be more than the API lists.
          { value: "connections", label: "Connections", count: data?.total },
          { value: "algorithms", label: "Algorithms", count: data ? algorithmsOf(data.services).length : undefined },
          { value: "observers", label: "Observers", count: data?.coverage.machines },
        ]}
        end={
          <div className="flex flex-wrap items-center gap-2 max-md:hidden">
            <PolicyChoice value={params.policy} onChange={(policy) => set({ policy })} />
            <WindowChoice value={params.window} onChange={(window) => set({ window })} />
          </div>
        }
      />
      {/* What every figure below is read against: over the facets, or the table where there are none. */}
      {data && (
        <HeaderFold>
          {/* Padded inside the fold, by the reach of the line's info mark: folded, nothing of it is left, and the fold
              measures nothing outside itself. Under the tabs' rule it is the header's last line, so it rules the edge
              once the page has scrolled beneath. */}
          <div className="border-b border-transparent py-2 transition-colors duration-200 ease-out group-data-stuck/head:border-border motion-reduce:transition-none">
            <CoverageLine coverage={data.coverage} />
          </div>
        </HeaderFold>
      )}
    </div>
  )

  // The policy and the window sit at the end of the views' row; on a phone, in the scope sheet with the realm.
  const header = (
    <PageHeader
      title="Inventory"
      scope={g.can.realmAudit && <ScopeSheet scope={params} set={set} />}
      description="Every key exchange observed in the fleet's traffic, with its quantum risk."
      info={{
        label: "About the PQC inventory",
        text: "Built from key exchanges that nodes with the observer enabled record in transit. A service pair is one application and the service it connects to.",
      }}
      below={tabs}
    >
      {g.can.realmAudit && <ExportMenu scope={params} />}
    </PageHeader>
  )

  if (!g.can.realmAudit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="The PQC inventory is available to the Auditor, Manager and Admin roles."
      />
    )

  const body = (() => {
    if (g.realms.length === 0)
      return (
        <EmptyState title="No realms allocated" className="bg-card ring-1 ring-foreground/10">
          No active sub-realms are currently allocated to your account.
        </EmptyState>
      )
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
    if (report.pending) return <Loading label="Loading inventory…" shape="rows" lines={6} className="bg-card ring-1 ring-foreground/10" />
    if (report.error || !data)
      return <ReadError title="The inventory could not be loaded" error={report.error} retry={report} className="bg-card ring-1 ring-foreground/10" />
    if (data.summary.pairs === 0) return <NothingAssessed observers={inventoryHref({ ...params, tab: "observers" })} realm={params.realm} />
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
        refresh={refresh}
        onOpen={(s) => setOpen({ realmId: s.realmId, id: s.id })}
      />
    )
  })()

  return (
    <Page className="flex-1">
      {header}
      {body}
      <ServiceSheet
        open={open}
        window={params.window}
        policy={params.policy}
        scope={params.realm}
        onClose={() => setOpen(null)}
      />
    </Page>
  )
}
