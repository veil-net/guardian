"use client"

import * as React from "react"
import { ChevronRightIcon, DownloadIcon, LockIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { downloadCsv } from "@/components/console/csv"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { RequireCredential } from "@/components/console/first-run"
import {
  FigureStrip,
  Page,
  PageHeader,
  PanelHeader,
  Segmented,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ago, ftime, getNow, short } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"
import { useConsole, useRefreshRenewals } from "@/hooks/use-console"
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
        description="Every time a machine came back for a fresh credential."
        info={{
          label: "About renewals",
          text: "A machine renews alone, with its bearer <nodeId>.<secret>: no session and no person. A refusal looks the same to it whatever the reason; the reason is here.",
        }}
      />
      {g.can.audit ? (
        <>
          <RenewalFigures />
          <RenewalRecordCard />
        </>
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

const ALL_REALMS = ""

/** The last day at a glance: how many came back, how many were turned away, and the latest refusal. */
function RenewalFigures() {
  const g = useConsole()
  const refused = g.renewals.find((r) => r.outcome === "refused")
  const node = refused ? g.nodeById(refused.nodeId) : undefined
  return (
    <FigureStrip
      label="The last day"
      className="lg:grid-cols-3"
      figures={[
        { key: "renewed", label: "Renewed, 24 h", value: g.renewed24, note: `each for ${g.credDays} days` },
        { key: "refused", label: "Refused, 24 h", value: g.refused24, tone: g.refused24 ? "bad" : "default", note: g.refused24 ? "their reasons are in the record" : "none turned away" },
        {
          key: "latest",
          label: "Latest refusal",
          value: node?.name ?? "—",
          note: refused ? `${refused.reason} · ${ago(refused.at)}` : "nothing refused on record",
        },
      ]}
    />
  )
}

function RenewalRecordCard() {
  const g = useConsole()
  const refresh = useRefreshRenewals()
  const [filter, setFilter] = React.useState<OutcomeFilter>("all")
  const [realm, setRealm] = React.useState(ALL_REALMS)
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()

  // Only renewals of nodes in an overlay realm that is still shown: not archived, and allowed by the chain.
  const realmIds = new Set(g.realms.map((r) => r.id))
  const all: (Row & { realmId: string })[] = []
  g.renewals.forEach((r, i) => {
    const n = g.nodeById(r.nodeId)
    if (!n || !realmIds.has(n.realm)) return
    all.push({ ...r, key: `${i}`, node: n.name, realm: g.realmById(n.realm)?.name ?? n.realm, realmId: n.realm })
  })
  const matching = all.filter(
    (r) =>
      (!realm || r.realmId === realm) &&
      (!q || `${r.node} ${r.realm} ${r.reason} ${r.source} ${r.anchor}`.toLowerCase().includes(q))
  )
  const rows = matching.filter((r) => filter === "all" || r.outcome === filter)
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${realm}|${q}`)
  const narrowed = filter !== "all" || realm !== ALL_REALMS || q !== ""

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
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={rows.length === 0}>
            <DownloadIcon data-icon="inline-start" />
            Export CSV
          </Button>
        }
      />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Node, reason, source or AnchorID" label="Search renewals" />
        <Segmented
          label="Filter by outcome"
          value={filter}
          onValueChange={setFilter}
          items={FILTERS.map((f) => ({
            ...f,
            count: f.value === "all" ? matching.length : matching.filter((r) => r.outcome === f.value).length,
          }))}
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
        <TableRefresh refresh={refresh} label="Refresh renewals" />
      </DataToolbar>

      <div className="flex-1">
        {/* A phone gets each renewal as a line to tap, which opens its node. */}
        <ul aria-label="Renewals" className="divide-y md:hidden">
          {pageRows.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                onClick={() => g.openNode(r.nodeId)}
                className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
              >
                <StatusDot tone={r.outcome === "refused" ? "bad" : "ok"} label={r.outcome} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="sr-only">Open </span>
                    <span className="truncate font-medium">{r.node}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{ftime(r.at)}</span>
                  </span>
                  <span className={cn("block truncate text-xs", toneText[r.outcome === "refused" ? "bad" : "muted"])}>
                    {r.outcome === "refused" ? r.reason : "renewed"} · <span className="font-mono">{r.source}</span>
                  </span>
                </span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>

        <Table className="min-w-225 text-xs max-md:hidden">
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
          <TableRows animateKey={`${filter}|${realm}|${pager.page}|${pager.size}`}>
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
                  <span className={cn("inline-flex items-center gap-1.5 font-medium", r.outcome === "refused" && toneText.bad)}>
                    <StatusDot tone={r.outcome === "refused" ? "bad" : "ok"} className="size-2" />
                    {r.outcome}
                  </span>
                </TableCell>
                <TableCell className={cn(cell, "text-muted-foreground")}>{r.reason || "—"}</TableCell>
                <TableCell className={cn(cell, "font-mono")}>{r.source}</TableCell>
                <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{short(r.anchor)}</TableCell>
              </TableRow>
            ))}
          </TableRows>
        </Table>
        {rows.length === 0 && (
          <NoMatch
            onClear={
              narrowed
                ? () => {
                    setFilter("all")
                    setRealm(ALL_REALMS)
                    setQuery("")
                  }
                : undefined
            }
          >
            No renewal matches.
          </NoMatch>
        )}
      </div>

      <DataPager pager={pager} />
    </Card>
  )
}
