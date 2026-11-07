"use client"

import * as React from "react"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { RequireCredential } from "@/components/console/first-run"
import { NodeListItem } from "@/components/console/node-list"
import { RoleBadge } from "@/components/console/node-sheet"
import {
  Meter,
  Page,
  PageHeader,
  RowOpenButton,
  Segmented,
  StatusDot,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useConsole, useRefreshFleet, type NodeView } from "@/hooks/use-console"
import { toneText } from "@/lib/guardian/tone"

export type NodeFilter = "all" | "genesis" | "member" | "expiring" | "blocked" | "revoked"

const FILTERS: { value: NodeFilter; label: string; test: (n: NodeView) => boolean }[] = [
  { value: "all", label: "All", test: () => true },
  { value: "genesis", label: "Genesis", test: (n) => n.genesis },
  { value: "member", label: "Member", test: (n) => !n.genesis },
  { value: "expiring", label: "Expiring", test: (n) => !n.revoked && n.days <= 7 },
  { value: "blocked", label: "Blocked", test: (n) => n.block !== null },
  { value: "revoked", label: "Revoked", test: (n) => n.revoked },
]

const ALL_REALMS = ""

const headRow = tableHeadRow
const head = tableHead
const cell = tableCell

export function NodesView({ initialFilter = "all" }: { initialFilter?: NodeFilter }) {
  return (
    <RequireCredential>
      <Nodes initialFilter={initialFilter} />
    </RequireCredential>
  )
}

function Nodes({ initialFilter }: { initialFilter: NodeFilter }) {
  const g = useConsole()
  const refresh = useRefreshFleet()
  const [filter, setFilter] = React.useState(initialFilter)
  const [realm, setRealm] = React.useState(ALL_REALMS)
  const [query, setQuery] = React.useState("")

  const all = g.nodes.map(g.nodeView)
  const inRealm = all.filter((n) => !realm || n.realm === realm)
  const test = (FILTERS.find((f) => f.value === filter) ?? FILTERS[0]).test
  const q = query.trim().toLowerCase()
  const rows = inRealm
    .filter(test)
    .filter(
      (n) =>
        !q ||
        `${n.name} ${n.address ?? ""} ${n.publicAddr ?? ""} ${n.anchor} ${n.realmName}`.toLowerCase().includes(q)
    )
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${realm}|${q}`)
  const narrowed = filter !== "all" || realm !== ALL_REALMS || q !== ""
  const clear = () => {
    setFilter("all")
    setRealm(ALL_REALMS)
    setQuery("")
  }

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  return (
    <Page className="flex-1">
      <PageHeader
        title="Machines"
        description={`${all.length} ${all.length === 1 ? "node" : "nodes"} in ${g.realms.length} ${g.realms.length === 1 ? "realm" : "realms"}`}
        info={{
          label: "About nodes",
          text: "Each node is commissioned here by someone with a role. Nodes never enrol themselves.",
        }}
      >
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <Card className="min-h-70 flex-1 gap-0 py-0">
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Name, address or AnchorID" label="Search nodes" />
          <Segmented
            className="max-w-full overflow-x-auto"
            label="Filter nodes"
            value={filter}
            onValueChange={setFilter}
            items={FILTERS.map((f) => ({ value: f.value, label: f.label, count: inRealm.filter(f.test).length }))}
          />
          {g.realms.length > 1 && (
            <NativeSelect size="sm" aria-label="Realm" value={realm} onChange={(e) => setRealm(e.target.value)}>
              <NativeSelectOption value={ALL_REALMS}>All realms</NativeSelectOption>
              {g.realms.map((r) => (
                <NativeSelectOption key={r.id} value={r.id}>
                  {g.realmLabel(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
          <TableRefresh refresh={refresh} label="Refresh nodes" />
        </DataToolbar>

        <div className="flex-1">
          {/* A phone gets the rows as a list to tap; the table is for a screen that fits it. */}
          <ul aria-label="Nodes" className="divide-y md:hidden">
            {pageRows.map((n) => (
              <li key={n.id}>
                <NodeListItem n={n} onOpen={() => g.openNode(n.id)} />
              </li>
            ))}
          </ul>

          <Table className="min-w-215 max-md:hidden">
            <TableHeader>
              <TableRow className={headRow}>
                <TableHead className={head}>Node</TableHead>
                <TableHead className={cn(head, "w-22")}>Realm</TableHead>
                <TableHead className={cn(head, "w-21")}>Role</TableHead>
                <TableHead className={head}>Overlay address</TableHead>
                <TableHead className={cn(head, "w-30")}>Credential</TableHead>
                <TableHead className={cn(head, "w-25")}>Renewed</TableHead>
                <TableHead className={cn(head, "w-6")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${filter}|${realm}|${pager.page}|${pager.size}`}>
              {pageRows.map((n) => {
                const openIt = () => g.openNode(n.id)
                const open = rowOpenProps(openIt)
                return (
                  <TableRow key={n.id} {...open} className={cn(open.className, n.revoked && "text-muted-foreground")}>
                    <TableCell className={cell}>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <StatusDot tone={n.dotTone} />
                        <div className="min-w-0">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <RowOpenButton name={n.name} onOpen={openIt} className="font-medium">
                              {n.name}
                            </RowOpenButton>
                            {n.block && <Badge variant="destructive">blocked</Badge>}
                          </div>
                          <div className="truncate font-mono text-xs text-muted-foreground">{n.anchorShort}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className={cell}>{n.realmName}</TableCell>
                    <TableCell className={cell}>
                      <RoleBadge role={n.role} />
                    </TableCell>
                    <TableCell className={cn(cell, "font-mono text-xs")}>{n.addrShown ?? "—"}</TableCell>
                    <TableCell className={cell}>
                      <div className="flex flex-col gap-1">
                        <span className={cn("text-xs font-medium", toneText[n.credTone])}>{n.credLabel}</span>
                        <Meter value={n.pct} tone={n.credTone} label="Credential remaining" />
                      </div>
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs text-muted-foreground")}>{n.renewedAgo}</TableCell>
                    <TableCell className={cell}>
                      <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>
          {rows.length === 0 && <NoMatch onClear={narrowed ? clear : undefined}>No node matches.</NoMatch>}
        </div>

        <DataPager pager={pager} />
      </Card>
    </Page>
  )
}
