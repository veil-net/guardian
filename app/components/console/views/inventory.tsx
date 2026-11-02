"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { LockIcon } from "lucide-react"

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { RequireCredential } from "@/components/console/first-run"
import { InventoryMachines } from "@/components/console/inventory/machines"
import { CoverageStrip, InventoryOverview, NothingAssessed } from "@/components/console/inventory/overview"
import { InventoryServices } from "@/components/console/inventory/services"
import { ServiceSheet } from "@/components/console/inventory/service-sheet"
import { inventoryHref, RISKS, WINDOWS, type InventoryParams } from "@/components/console/inventory/vocabulary"
import { Loading, Note, Page, PageHeader, Segmented } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import {
  useInventory,
  useInventoryMachines,
  useRefreshInventory,
  useRefreshInventoryMachines,
} from "@/hooks/use-inventory"

const TABS: InventoryParams["tab"][] = ["overview", "services", "machines"]

/** The page's choices as the address holds them, each falling back to its default. */
function paramsFrom(sp: URLSearchParams, fallbackRealm: string): InventoryParams {
  const pick = <T extends string>(key: string, of: readonly T[], fallback: T): T => {
    const v = sp.get(key)
    return of.includes(v as T) ? (v as T) : fallback
  }
  return {
    tab: pick("tab", TABS, "overview"),
    realm: sp.get("realm") ?? fallbackRealm,
    window: pick("window", WINDOWS, "7d"),
    source: pick("source", ["all", "interfaces", "overlay"] as const, "all"),
    policy: pick("policy", ["nist", "cnsa"] as const, "nist"),
    risk: pick("risk", ["all", ...RISKS] as const, "all"),
    blocker: pick("blocker", ["any", "server", "client", "unclear"] as const, "any"),
    coverage: pick("coverage", ["all", "observing", "not-observing", "silent"] as const, "all"),
  }
}

/**
 * The PQC inventory: what each realm's observing machines negotiate, how
 * exposed it is to a quantum computer, and who must change to fix it. Auditors
 * and up read it; a user is told it is not theirs.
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
  const sp = useSearchParams()
  // Opens on the first sub-realm, where the workstations are; the guardian realm holds only genesis nodes.
  const fallback = (g.realms.find((r) => r.depth > 0) ?? g.realms[0])?.id ?? ""
  const resolve = (asked: InventoryParams) => ({
    ...asked,
    realm: g.realms.some((r) => r.id === asked.realm) ? asked.realm : fallback,
  })
  const params = resolve(paramsFrom(new URLSearchParams(sp.toString()), fallback))
  const [open, setOpen] = React.useState<string | null>(null)

  // Every choice lives in the address, so a link can open any of them and the
  // back button undoes the last link. A choice made here replaces the entry,
  // built on the address as it is now rather than as last rendered: two quick
  // choices would otherwise each undo the other.
  const set = (change: Partial<InventoryParams>) => {
    const now = resolve(paramsFrom(new URLSearchParams(window.location.search), fallback))
    window.history.replaceState(null, "", inventoryHref({ ...now, ...change }))
  }

  const filters = { window: params.window, source: params.source, policy: params.policy }
  const report = useInventory(params.realm, filters, { enabled: g.can.audit, poll: g.live })
  // The source filter counts every source; the default, so usually read already.
  const everySource = useInventory(params.realm, { ...filters, source: "all" }, {
    enabled: g.can.audit && params.tab === "services" && params.source !== "all",
    poll: false,
  })
  const machines = useInventoryMachines(params.realm, params.window, {
    enabled: g.can.audit && params.tab === "machines",
    poll: g.live,
  })
  const refresh = useRefreshInventory(params.realm, filters)
  const refreshMachines = useRefreshInventoryMachines(params.realm, params.window)
  const realm = g.realmById(params.realm)
  const realmLabel = realm ? g.realmLabel(realm) : params.realm

  const header = (
    <PageHeader
      title="PQC inventory"
      description="Quantum risk in what your machines negotiate, and what blocks the fix."
      info={{
        label: "About the PQC inventory",
        text: "Built from the key exchanges your machines see in transit. A service pair is one application and the service it reached.",
      }}
    >
      {g.can.audit && (
        // One child of the header's actions, so a phone stacks the three full width.
        <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
          <Segmented
            label="View"
            listClassName="max-sm:w-full"
            value={params.tab}
            onValueChange={(tab) => set({ tab })}
            items={[
              { value: "overview", label: "Overview" },
              { value: "services", label: "Services" },
              { value: "machines", label: "Machines" },
            ]}
          />
          <label className="flex items-center gap-2 text-sm font-medium">
            Realm
            <NativeSelect
              className="w-55 font-normal max-sm:w-auto max-sm:flex-1"
              value={params.realm}
              onChange={(e) => set({ realm: e.target.value })}
            >
              {g.realms.map((r) => (
                <NativeSelectOption key={r.id} value={r.id}>
                  {r.depth === 0 ? "guardian realm" : `${r.name} · ${r.cidr}`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          <Segmented
            label="Window"
            listClassName="max-sm:w-full"
            value={params.window}
            onValueChange={(w) => set({ window: w })}
            items={WINDOWS.map((w) => ({ value: w, label: w }))}
          />
        </div>
      )}
    </PageHeader>
  )

  if (!g.can.audit) {
    return (
      <Page className="flex-1">
        {header}
        <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyMedia>
              <LockIcon className="size-5 text-muted-foreground" />
            </EmptyMedia>
            <EmptyTitle className="font-semibold">The PQC inventory needs guardian-auditor</EmptyTitle>
            <EmptyDescription>
              It lists what every machine talks to, and how, which is an auditor&apos;s record to read.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Page>
    )
  }

  const data = report.data
  const body = (() => {
    if (params.tab === "machines")
      return (
        <InventoryMachines
          machines={machines.data}
          pending={machines.isPending}
          error={machines.error}
          params={params}
          set={set}
          refresh={refreshMachines}
        />
      )
    if (report.isPending) return <Loading label="Reading the inventory…" lines={6} />
    if (report.error || !data) return <Note>{report.error?.message ?? "The inventory could not be read."}</Note>
    if (params.tab === "services")
      return (
        <InventoryServices
          report={data}
          everySource={params.source === "all" ? data : everySource.data}
          params={params}
          set={set}
          realmLabel={realmLabel}
          refresh={refresh}
          onOpen={setOpen}
        />
      )
    return (
      <>
        <CoverageStrip report={data} params={params} />
        {data.summary.pairs === 0 ? (
          <NothingAssessed params={params} />
        ) : (
          <InventoryOverview report={data} params={params} onOpen={setOpen} />
        )}
      </>
    )
  })()

  return (
    <Page className="flex-1">
      {header}
      {body}
      <ServiceSheet
        realmId={params.realm}
        serviceId={open}
        window={params.window}
        policy={params.policy}
        onClose={() => setOpen(null)}
      />
    </Page>
  )
}
