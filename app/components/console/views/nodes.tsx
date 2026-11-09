"use client"

import * as React from "react"
import { ChevronRightIcon, DownloadIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { downloadCsv } from "@/components/console/csv"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useAddressParams } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { NodeListItem } from "@/components/console/node-list"
import {
  dataPanel,
  dataPanelBody,
  Page,
  PageHeader,
  RowOpenButton,
  Segmented,
  softBadge,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { OwnerEdit, usePeople } from "@/components/console/protect/owner"
import {
  CredentialMeter,
  credShort,
  machinesHref,
  machineState,
  observerOf,
  type MachineFilter,
  type MachinesParams,
  ownerName,
  reachedText,
  StateMark,
} from "@/components/console/protect/vocabulary"
import { useConsole, useRefreshFleet, type NodeView } from "@/hooks/use-console"
import { getNow, plural } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"

type Row = { n: NodeView; t: NodeTelemetry }

const FILTERS: { value: MachineFilter; label: string; test: (r: Row) => boolean }[] = [
  { value: "all", label: "All", test: () => true },
  { value: "connected", label: "Connected", test: ({ n, t }) => !n.revoked && !t.silent },
  { value: "silent", label: "Not reporting", test: ({ n, t }) => !n.revoked && t.silent },
  { value: "expiring", label: "Expiring", test: ({ n }) => !n.revoked && n.days <= 7 },
  { value: "blocked", label: "Blocked", test: ({ n }) => n.block !== null },
  { value: "revoked", label: "Revoked", test: ({ n }) => n.revoked },
]

const parse = (sp: URLSearchParams): MachinesParams => ({
  filter: FILTERS.find((f) => f.value === sp.get("filter"))?.value ?? "all",
  realm: sp.get("realm") ?? "",
  owner: sp.get("owner") ?? "",
})

const head = tableHead
const cell = tableCell

export function NodesView() {
  return (
    <RequireCredential>
      <Machines />
    </RequireCredential>
  )
}

function Machines() {
  const g = useConsole()
  const refresh = useRefreshFleet()
  const people = usePeople()
  const [params, set] = useAddressParams(parse, machinesHref)
  const [query, setQuery] = React.useState("")
  const realm = g.realms.some((r) => r.id === params.realm) ? params.realm : ""
  const { filter, owner } = params

  const all: Row[] = g.nodes.map(g.nodeView).map((n) => ({ n, t: g.telemetryOf(n) }))
  const inRealm = all.filter(({ n }) => !realm || n.realm === realm)
  // Every owner in the realm, by how many nodes each owns.
  const counted = new Map<string, { owner: NodeView["owner"]; count: number }>()
  for (const { n } of inRealm) {
    const o = counted.get(n.owner.subject)
    counted.set(n.owner.subject, { owner: n.owner, count: (o?.count ?? 0) + 1 })
  }
  const owners = [...counted.values()]
    .sort((a, b) => ownerName(a.owner, people).localeCompare(ownerName(b.owner, people)))
  const scoped = inRealm.filter(({ n }) => !owner || n.owner.subject === owner)
  const test = (FILTERS.find((f) => f.value === filter) ?? FILTERS[0]).test
  const q = query.trim().toLowerCase()
  const rows = scoped
    .filter(test)
    .filter(
      ({ n }) =>
        !q ||
        `${n.name} ${n.address ?? ""} ${n.publicAddr ?? ""} ${n.anchor} ${n.realmName} ${ownerName(n.owner, people)}`
          .toLowerCase()
          .includes(q)
    )
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${realm}|${owner}|${q}`)
  const narrowed = filter !== "all" || realm !== "" || owner !== "" || q !== ""
  const clear = () => {
    set({ filter: "all", realm: "", owner: "" })
    setQuery("")
  }

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  const exportCsv = () => {
    const file = `nodes-${new Date(getNow()).toISOString().slice(0, 10)}.csv`
    downloadCsv(file, [
      ["Node", "Realm", "Overlay address", "Public address", "Status", "Reached", "Peers", "Credential", "Not after", "Owner", "Observer", "AnchorID"],
      ...rows.map(({ n, t }) => [
        n.name,
        n.realmName,
        n.address ?? "",
        n.publicAddr ?? "",
        machineState(n, t).word,
        reachedText(t) === "—" ? "" : reachedText(t),
        t.silent ? "" : String(t.peers),
        credShort(n),
        n.notAfter,
        ownerName(n.owner, people),
        observerOf(n, t) ?? "",
        n.anchor,
      ]),
    ])
    g.flash(`${file} downloaded · ${plural(rows.length, "row")}.`)
  }

  return (
    <Page className="flex-1">
      <PageHeader
        title="Nodes"
        description="Every node commissioned by this guardian, with its current status."
        info={{
          label: "About nodes",
          text: "Each node is commissioned here by an operator, who owns it until a manager transfers ownership. Nodes cannot enrol themselves.",
        }}
      >
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Name, address, AnchorID or owner" label="Search nodes" className="sm:w-72" />
          <Segmented
            className="max-w-full overflow-x-auto"
            label="Filter nodes"
            value={filter}
            onValueChange={(f) => set({ filter: f })}
            items={FILTERS.map((f) => ({ value: f.value, label: f.label, count: scoped.filter(f.test).length }))}
          />
          {/* The realm and the owner wrap together, so neither is left alone on a line. */}
          <div className="flex flex-wrap items-center gap-2">
            {g.realms.length > 1 && (
              <NativeSelect size="sm" aria-label="Realm" value={realm} onChange={(e) => set({ realm: e.target.value })}>
                <NativeSelectOption value="">All realms</NativeSelectOption>
                {g.realms.map((r) => (
                  <NativeSelectOption key={r.id} value={r.id}>
                    {g.realmLabel(r)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            <NativeSelect size="sm" aria-label="Owner" value={owner} onChange={(e) => set({ owner: e.target.value })}>
              <NativeSelectOption value="">Any owner</NativeSelectOption>
              {/* One named in the address that owns nothing here still shows, so the choice reads true. */}
              {owner && !owners.some((o) => o.owner.subject === owner) && (
                <NativeSelectOption value={owner}>{`${owner.slice(0, 8)}… · 0`}</NativeSelectOption>
              )}
              {owners.map((o) => (
                <NativeSelectOption key={o.owner.subject} value={o.owner.subject}>
                  {ownerName(o.owner, people)} · {o.count}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={rows.length === 0}>
              <DownloadIcon data-icon="inline-start" />
              Export CSV
            </Button>
            <TableRefresh refresh={refresh} label="Refresh nodes" className="ml-0" />
          </div>
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          {/* A phone gets the rows as a list to tap; the table is for a screen that fits it. */}
          <ul aria-label="Nodes" className="divide-y md:hidden">
            {pageRows.map(({ n }) => (
              <li key={n.id}>
                <NodeListItem n={n} onOpen={() => g.openNode(n.id)} />
              </li>
            ))}
          </ul>

          <Table className="min-w-260 max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={head}>Node</TableHead>
                <TableHead className={head}>Address</TableHead>
                <TableHead className={cn(head, "w-32")}>Status</TableHead>
                <TableHead className={cn(head, "w-36")}>Reached</TableHead>
                <TableHead className={cn(head, "w-14 text-right")}>Peers</TableHead>
                <TableHead className={cn(head, "w-36")}>Credential</TableHead>
                <TableHead className={cn(head, "w-40")}>Owner</TableHead>
                <TableHead className={cn(head, "w-28")}>Observer</TableHead>
                <TableHead className={cn(head, "w-6")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${filter}|${realm}|${owner}|${pager.page}|${pager.size}`}>
              {pageRows.map(({ n, t }) => {
                const openIt = () => g.openNode(n.id)
                const open = rowOpenProps(openIt)
                const observer = observerOf(n, t)
                return (
                  <TableRow key={n.id} {...open} className={cn(open.className, n.revoked && "text-muted-foreground")}>
                    <TableCell className={cell}>
                      <div className="min-w-0">
                        <RowOpenButton name={n.name} onOpen={openIt} className="block font-mono font-medium">
                          {n.name}
                        </RowOpenButton>
                        <div className="max-w-64 truncate text-xs text-muted-foreground">
                          {n.realmName}
                          {n.desc ? ` · ${n.desc}` : ""}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className={cell}>
                      <div className="font-mono text-xs">{n.address ?? "—"}</div>
                      {n.publicAddr && <div className="font-mono text-xs text-muted-foreground">{n.publicAddr}</div>}
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      <StateMark state={machineState(n, t)} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs", t.silent && "text-muted-foreground")}>{reachedText(t)}</TableCell>
                    <TableCell className={cn(cell, "text-right font-mono text-xs")}>{t.silent ? "—" : t.peers}</TableCell>
                    <TableCell className={cell}>
                      <CredentialMeter n={n} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      <OwnerEdit n={n} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      {observer === "Observing" ? (
                        <Badge variant="secondary" className={softBadge}>
                          Observing
                        </Badge>
                      ) : observer === "Not reporting" ? (
                        <Badge variant="outline" className={toneBadge.muted}>
                          Not reporting
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">{observer ?? "—"}</span>
                      )}
                    </TableCell>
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
