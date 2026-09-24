"use client"

import * as React from "react"
import { DownloadIcon, LockIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { RequireCredential } from "@/components/console/first-run"
import {
  Page,
  PageHeader,
  PanelHeader,
  Segmented,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ftime, getNow, short } from "@/lib/guardian/format"
import { useConsole } from "@/hooks/use-console"
import type { RenewalRecord } from "@/lib/guardian/types"

type OutcomeFilter = "all" | RenewalRecord["outcome"]

const FILTERS: { value: OutcomeFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "renewed", label: "Renewed" },
  { value: "refused", label: "Refused" },
]

const headRow = tableHeadRow
const head = tableHead
const cell = tableCell

interface Row extends RenewalRecord {
  key: string
  node: string
  realm: string
}

export function RenewalsView() {
  return (
    <RequireCredential>
      <Renewals />
    </RequireCredential>
  )
}

function Renewals() {
  const g = useConsole()
  return (
    <Page className="flex-1">
      <PageHeader
        title="Renewals"
        description="Every time a machine came back for a fresh credential. Bearer <nodeId>.<secret>, no session, no person."
      />
      {g.can.audit ? (
        <RenewalRecordCard />
      ) : (
        <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyMedia>
              <LockIcon className="size-5 text-muted-foreground" />
            </EmptyMedia>
            <EmptyTitle className="font-semibold">The renewal record needs guardian-auditor</EmptyTitle>
            <EmptyDescription>
              It carries refusal reasons and source addresses. Whether a machine you deployed is renewing shows on its
              own page.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Page>
  )
}

function RenewalRecordCard() {
  const g = useConsole()
  const [filter, setFilter] = React.useState<OutcomeFilter>("all")

  // Only renewals of nodes in an overlay realm that is still shown: not archived, and allowed by the chain.
  const realmIds = new Set(g.realms.map((r) => r.id))
  const rows: Row[] = []
  g.renewals.forEach((r, i) => {
    const n = g.nodeById(r.nodeId)
    if (!n || !realmIds.has(n.realm) || (filter !== "all" && r.outcome !== filter)) return
    rows.push({ ...r, key: `${i}`, node: n.name, realm: g.realmById(n.realm)?.name ?? n.realm })
  })
  const { pageRows, pager } = usePager(rows, 20, filter)

  const exportCsv = () => {
    const file = `renewals-${new Date(getNow()).toISOString().slice(0, 10)}.csv`
    downloadCsv(file, [
      ["When (UTC)", "Node", "Realm", "Outcome", "Reason", "Source", "Presented AnchorID"],
      ...rows.map((r) => [r.at, r.node, r.realm, r.outcome, r.reason, r.source, r.anchor]),
    ])
    g.flash(`${file} — ${rows.length} rows`)
  }

  return (
    <Card className="min-h-70 flex-1 gap-0 py-0">
      <PanelHeader
        title="Renewal record"
        meta={`${rows.length} entries · newest first`}
        action={
          <>
            <Segmented label="Filter by outcome" value={filter} onValueChange={setFilter} items={FILTERS} />
            <Button variant="outline" onClick={exportCsv}>
              <DownloadIcon data-icon="inline-start" />
              Export
            </Button>
          </>
        }
        className="gap-y-2"
      />

      <div className="flex-1">
        <Table className="min-w-225 text-xs">
          <TableHeader>
            <TableRow className={headRow}>
              <TableHead className={cn(head, "w-28")}>When (UTC)</TableHead>
              <TableHead className={head}>Node</TableHead>
              <TableHead className={cn(head, "w-20")}>Realm</TableHead>
              <TableHead className={cn(head, "w-22")}>Outcome</TableHead>
              <TableHead className={head}>Reason</TableHead>
              <TableHead className={cn(head, "w-32")}>Source</TableHead>
              <TableHead className={head}>Presented AnchorID</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageRows.map((r) => (
              <TableRow key={r.key} className="hover:bg-muted">
                <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{ftime(r.at)}</TableCell>
                <TableCell className={cn(cell, "font-medium")}>
                  <button
                    type="button"
                    onClick={() => g.openNode(r.nodeId)}
                    className="cursor-pointer underline underline-offset-2 outline-none hover:decoration-2 focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {r.node}
                  </button>
                </TableCell>
                <TableCell className={cell}>{r.realm}</TableCell>
                <TableCell className={cell}>
                  <Badge variant={r.outcome === "refused" ? "destructive" : "secondary"}>{r.outcome}</Badge>
                </TableCell>
                <TableCell className={cn(cell, "text-muted-foreground")}>{r.reason || "—"}</TableCell>
                <TableCell className={cn(cell, "font-mono")}>{r.source}</TableCell>
                <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{short(r.anchor)}</TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="py-9 text-center text-sm text-muted-foreground">
                  No renewal matches.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <DataPager pager={pager} />
    </Card>
  )
}

/** Quotes what CSV needs quoted, and defuses a cell a spreadsheet would read as a formula. */
function csvCell(v: string) {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function downloadCsv(file: string, rows: string[][]) {
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\r\n")
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = file
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
