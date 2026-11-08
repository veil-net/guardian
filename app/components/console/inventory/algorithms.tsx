"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ClassTag } from "@/components/console/certificates/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { kexClass, keyExchangeLabel, protocolFamily, RiskBadge, RISKS } from "@/components/console/inventory/vocabulary"
import { dataPanel, dataPanelBody, RowOpenButton, TableRows, rowOpenProps, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import type { ScopedService } from "@/hooks/use-inventory"
import type { Refresh } from "@/hooks/use-refresh"
import type { InventoryRisk } from "@/lib/guardian/api-types"

/** One key exchange group as the fleet negotiates it: its class, the protocols it runs in, and its pairs. */
export interface Algorithm {
  group: string
  cls: string
  protocols: string[]
  pairs: number
  worst: InventoryRisk
}

/** The groups the pairs agreed, most used first: only what was negotiated, not traffic with no cryptography. */
export function algorithmsOf(services: ScopedService[]): Algorithm[] {
  const by = new Map<string, Algorithm>()
  for (const s of services) {
    const cls = kexClass(s)
    if (!cls) continue
    const group = keyExchangeLabel(s)
    const a = by.get(group) ?? { group, cls, protocols: [], pairs: 0, worst: s.risk }
    a.pairs += 1
    if (RISKS.indexOf(s.risk) < RISKS.indexOf(a.worst)) a.worst = s.risk
    const family = protocolFamily(s)
    if (!a.protocols.includes(family)) a.protocols.push(family)
    by.set(group, a)
  }
  return [...by.values()].sort((a, b) => b.pairs - a.pairs || a.group.localeCompare(b.group))
}

/**
 * The algorithms tab: every key exchange group the window saw, each leading
 * to its connections.
 */
export function InventoryAlgorithms({
  services,
  refresh,
  onPick,
}: {
  services: ScopedService[]
  refresh: Refresh
  onPick: (group: string) => void
}) {
  const [query, setQuery] = React.useState("")
  const all = algorithmsOf(services)
  const needle = query.trim().toLowerCase()
  const rows = all.filter((a) => !needle || `${a.group} ${a.cls} ${a.protocols.join(" ")}`.toLowerCase().includes(needle))
  const { pageRows, pager } = usePager(rows, 10, needle)

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Group, class or protocol" label="Search algorithms" />
        <TableRefresh refresh={refresh} label="Refresh algorithms" />
      </DataToolbar>
      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Algorithms" className="divide-y md:hidden">
          {pageRows.map((a) => (
            <li key={a.group}>
              <button
                type="button"
                onClick={() => onPick(a.group)}
                className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono">
                    <span className="sr-only">Open </span>
                    {a.group}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {a.protocols.join(", ")} · <span className="font-mono text-foreground">{a.pairs}</span> {a.pairs === 1 ? "pair" : "pairs"}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <ClassTag cls={a.cls} />
                </span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
        <Table className="max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Group</TableHead>
              <TableHead className={cn(tableHead, "w-32")}>Class</TableHead>
              <TableHead className={cn(tableHead, "w-24 text-right")}>Pairs</TableHead>
              <TableHead className={cn(tableHead, "w-36")}>Highest risk</TableHead>
              <TableHead className={cn(tableHead, "w-6")}>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${pager.page}|${pager.size}`}>
            {pageRows.map((a) => {
              const open = rowOpenProps(() => onPick(a.group))
              return (
                <TableRow key={a.group} {...open} className={cn(open.className, "hover:bg-muted")}>
                  <TableCell className={tableCell}>
                    <RowOpenButton name={`${a.group} connections`} onOpen={() => onPick(a.group)} className="block font-mono text-xs">
                      {a.group}
                    </RowOpenButton>
                    <span className="text-xs text-muted-foreground">{a.protocols.join(", ")}</span>
                  </TableCell>
                  <TableCell className={tableCell}>
                    <ClassTag cls={a.cls} />
                  </TableCell>
                  <TableCell className={cn(tableCell, "text-right font-mono")}>{a.pairs}</TableCell>
                  <TableCell className={tableCell}>
                    <RiskBadge risk={a.worst} short />
                  </TableCell>
                  <TableCell className={tableCell}>
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 text-muted-foreground transition-transform group-hover/row:translate-x-0.5"
                    />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {rows.length === 0 && (
          <NoMatch onClear={needle ? () => setQuery("") : undefined}>
            {all.length ? "No algorithm matches." : "No key exchange was negotiated in this window."}
          </NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}
