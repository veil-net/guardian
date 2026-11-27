"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { InfoTip } from "@/components/console/info-tip"
import { observeCommand, type InventoryParams } from "@/components/console/inventory/vocabulary"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Meter,
  RowOpenButton,
  Segmented,
  StatusDot,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import type { Refresh } from "@/hooks/use-refresh"
import type { ApiInventoryMachine } from "@/lib/guardian/api-types"
import { ago } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"
import { ReadError } from "@/components/console/states"

type Coverage = InventoryParams["coverage"]

/** A machine's observer state, as Discover and the readiness report say it. */
export const MACHINE_STATE: Record<ApiInventoryMachine["state"], { label: string; tone: Tone }> = {
  observing: { label: "Observing", tone: "ok" },
  "not-observing": { label: "Not observing", tone: "muted" },
  // As Discover's coverage says it: asked and silent is Medium, never the red of a risk.
  silent: { label: "Not reporting", tone: "default" },
}

/** Those that need something done first: the observer off, then not reporting, then the rest by name. */
const ORDER: ApiInventoryMachine["state"][] = ["not-observing", "silent", "observing"]

/** 1,284: by hand, like the rest of the console's numbers, so every render agrees. */
const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")

/**
 * The observers: which nodes observe, which were never asked to, and which
 * were asked and have sent nothing in the window, in one realm or every realm.
 * A row opens its node sheet.
 */
export function InventoryMachines({
  machines,
  pending,
  error,
  params,
  set,
  refresh,
}: {
  machines: ApiInventoryMachine[] | undefined
  pending: boolean
  error: Error | null
  params: InventoryParams
  set: (change: Partial<InventoryParams>) => void
  refresh: Refresh
}) {
  const g = useConsole()
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const coverage = params.coverage

  const all = [...(machines ?? [])].sort(
    (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name)
  )
  const searched = all.filter((m) => !q || m.name.toLowerCase().includes(q))
  const rows = searched.filter((m) => coverage === "all" || m.state === coverage)
  const { pageRows, pager } = usePager(rows, 20, `${params.realm}|${params.window}|${coverage}|${q}`)
  const count = (c: Coverage) => (c === "all" ? searched.length : searched.filter((m) => m.state === c).length)

  return (
    <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Node name" label="Search observers" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter by coverage"
          value={coverage}
          onValueChange={(v) => set({ coverage: v })}
          items={[
            { value: "all", label: "All", count: count("all") },
            { value: "observing", label: "Observing", count: count("observing") },
            { value: "not-observing", label: "Not observing", count: count("not-observing") },
            { value: "silent", label: "Not reporting", count: count("silent") },
          ]}
        />
        <TableRefresh refresh={refresh} label="Refresh observers" />
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {pending ? (
          <Loading label="Loading observers…" shape="rows" lines={4} />
        ) : error ? (
          <ReadError title="Observers could not be loaded" error={error} />
        ) : (
          <>
            <ul aria-label="Nodes" className="divide-y md:hidden">
              {pageRows.map((m) => (
                <li key={`${m.realmId}:${m.nodeId}`}>
                  <MachineListItem m={m} address={g.nodeById(m.nodeId)?.address ?? null} />
                </li>
              ))}
            </ul>
            <Table className="min-w-200 max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Node</TableHead>
                  <TableHead className={cn(tableHead, "w-24")}>Realm</TableHead>
                  <TableHead className={cn(tableHead, "w-40")}>Coverage</TableHead>
                  <TableHead className={cn(tableHead, "w-28 text-right")}>Records</TableHead>
                  <TableHead className={cn(tableHead, "w-30")}>Last record</TableHead>
                  <TableHead className={cn(tableHead, "w-38")}>Quantum-safe</TableHead>
                  <TableHead className={cn(tableHead, "w-6")}>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${params.realm}|${params.window}|${coverage}|${pager.page}|${pager.size}`}>
                {pageRows.map((m) => (
                  <MachineRow key={`${m.realmId}:${m.nodeId}`} m={m} />
                ))}
              </TableRows>
            </Table>
            {rows.length === 0 && (
              <NoMatch
                onClear={
                  coverage !== "all" || q
                    ? () => {
                        setQuery("")
                        set({ coverage: "all" })
                      }
                    : undefined
                }
              >
                {all.length ? "No node matches." : params.realm === "all" ? "No active nodes yet." : "No active nodes in this realm."}
              </NoMatch>
            )}
          </>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

/** How to turn the observer on, on the node itself. */
function TurnItOn({ className }: { className?: string }) {
  const command = observeCommand(useConsole().deployment.otlpEndpoint)
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span className="text-xs text-muted-foreground max-md:hidden">Enable observer:</span>
      <code className="bg-muted px-2 py-0.5 font-mono text-xs max-md:flex-1 max-md:truncate max-md:py-2">{command}</code>
      <CopyButton value={command} label="Copy command" />
      <InfoTip label="About enabling the observer">
        Run this on the node: conflux restarts with the observer enabled and records arrive within a minute. --export
        sends them to this guardian, which a node commissioned without Observe traffic needs; other export settings
        are kept.
      </InfoTip>
    </div>
  )
}

function MachineRow({ m }: { m: ApiInventoryMachine }) {
  const g = useConsole()
  const node = g.nodeById(m.nodeId)
  const realm = g.realmById(m.realmId)
  const openIt = () => g.openNode(m.nodeId)
  const open = rowOpenProps(openIt)
  const state = MACHINE_STATE[m.state]

  return (
    <TableRow {...open} className={cn(open.className, "hover:bg-muted")}>
      <TableCell className={tableCell}>
        <RowOpenButton name={m.name} onOpen={openIt} className="block font-medium">
          {m.name}
        </RowOpenButton>
        {node?.address && <span className="font-mono text-xs text-muted-foreground">{node.address}</span>}
      </TableCell>
      <TableCell className={tableCell}>{realm ? g.realmLabel(realm) : m.realmId}</TableCell>
      <TableCell className={tableCell}>
        <span className="flex items-center gap-2">
          <StatusDot tone={state.tone} />
          {state.label}
        </span>
      </TableCell>
      {m.state === "not-observing" ? (
        <TableCell colSpan={3} className={tableCell}>
          <TurnItOn />
        </TableCell>
      ) : (
        <>
          <TableCell className={cn(tableCell, "text-right font-mono", !m.records && "text-muted-foreground")}>
            {m.records ? thousands(m.records) : "—"}
          </TableCell>
          <TableCell className={cn(tableCell, "text-xs text-muted-foreground")}>{ago(m.lastRecordAt)}</TableCell>
          <TableCell className={tableCell}>
            {m.safePct === null ? (
              <span className="text-muted-foreground">—</span>
            ) : (
              <div className="flex w-28 flex-col gap-1">
                <span className="font-mono text-xs">{m.safePct}%</span>
                <Meter value={m.safePct} tone="ok" label={`${m.name} quantum-safe share`} />
              </div>
            )}
          </TableCell>
        </>
      )}
      <TableCell className={tableCell}>
        <ChevronRightIcon
          aria-hidden
          className="size-4 text-muted-foreground transition-transform group-hover/row:translate-x-0.5"
        />
      </TableCell>
    </TableRow>
  )
}

/** One node on a phone: the row opens its sheet; one with the observer off says how to turn it on. */
function MachineListItem({ m, address }: { m: ApiInventoryMachine; address: string | null }) {
  const g = useConsole()
  const state = MACHINE_STATE[m.state]
  const detail =
    m.state === "observing"
      ? `${thousands(m.records)} records · ${ago(m.lastRecordAt)}`
      : m.state === "silent"
        ? "no records yet"
        : address
  return (
    <>
      <button
        type="button"
        onClick={() => g.openNode(m.nodeId)}
        className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
      >
        <StatusDot tone={state.tone} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            <span className="sr-only">Open </span>
            {m.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {state.label}
            {detail ? ` · ${detail}` : ""}
          </span>
        </span>
        {m.safePct !== null && <span className="shrink-0 font-mono text-xs">{m.safePct}%</span>}
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {m.state === "not-observing" && <TurnItOn className="px-4 pb-3 pl-8.5" />}
    </>
  )
}
