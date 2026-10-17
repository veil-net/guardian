"use client"

import * as React from "react"
import { ChevronRightIcon, PlusIcon, SearchIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { RequireCredential } from "@/components/console/first-run"
import { RoleBadge } from "@/components/console/node-sheet"
import {
  Meter,
  Page,
  PageHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useConsole, type NodeView } from "@/hooks/use-console"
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
  const [filter, setFilter] = React.useState(initialFilter)
  const [query, setQuery] = React.useState("")

  const all = g.nodes.map(g.nodeView)
  const test = (FILTERS.find((f) => f.value === filter) ?? FILTERS[0]).test
  const q = query.trim().toLowerCase()
  const rows = all
    .filter(test)
    .filter(
      (n) =>
        !q ||
        `${n.name} ${n.address ?? ""} ${n.publicAddr ?? ""} ${n.anchor} ${n.realmName}`.toLowerCase().includes(q)
    )
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${q}`)

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  return (
    <Page className="flex-1">
      <PageHeader
        title="Nodes"
        description="Commissioned, never enrolled. Each was drawn here by a person holding a role."
      >
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <Card className="min-h-70 flex-1 gap-0 py-0">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <InputGroup className="w-60 max-w-full">
            <InputGroupAddon>
              <SearchIcon className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, address or AnchorID"
              aria-label="Search nodes"
            />
          </InputGroup>
          <Segmented
            className="ml-auto max-w-full overflow-x-auto"
            label="Filter nodes"
            value={filter}
            onValueChange={setFilter}
            items={FILTERS.map((f) => ({ value: f.value, label: f.label, count: all.filter(f.test).length }))}
          />
        </div>

        <div className="flex-1">
          <Table className="min-w-215">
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
            <TableBody>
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
                      <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                )
              })}
              {rows.length === 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={7} className="py-9 text-center text-sm text-muted-foreground">
                    No node matches.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <DataPager pager={pager} />
      </Card>
    </Page>
  )
}
