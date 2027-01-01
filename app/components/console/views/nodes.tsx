"use client"

import * as React from "react"
import { ChevronRightIcon, DownloadIcon, PlusIcon, ServerIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { downloadCsv } from "@/components/console/csv"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { NodeListItem } from "@/components/console/node-list"
import {
  dataPanel,
  dataPanelBody,
  Page,
  PageHeader,
  RowOpenButton,
  Segmented,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { OwnerEdit, usePeople } from "@/components/console/protect/owner"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import {
  CredentialMeter,
  credShort,
  machinesHref,
  machineState,
  observerMark,
  observerOf,
  type MachineFilter,
  type MachinesParams,
  ownerName,
  reachedText,
  StateMark,
} from "@/components/console/protect/vocabulary"
import { EmptyState, RoleRequired } from "@/components/console/states"
import { useConsole, useRefreshFleet, type NodeView } from "@/hooks/use-console"
import { today } from "@/lib/guardian/exports"
import { plural } from "@/lib/guardian/format"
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

/** The address's filter and owner; the realm is the scope's, every realm kept as none. */
const parse = (sp: URLSearchParams, realm: string): MachinesParams => ({
  filter: FILTERS.find((f) => f.value === sp.get("filter"))?.value ?? "all",
  realm: realm === ALL_REALMS ? "" : realm,
  owner: sp.get("owner") ?? "",
})

const head = tableHead
const cell = tableCell

export function NodesView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.protect ? (
        <Page>
          <PageHeader title="Nodes" description="Commissioned nodes across your realms." />
          <RoleRequired title="Manager or User role required">
            Network fleet operations are not part of the Auditor role.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <Machines />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function Machines() {
  const g = useConsole()
  const refresh = useRefreshFleet()
  const people = usePeople()
  const [params, set] = useScopedParams(parse, machinesHref)
  const [query, setQuery] = React.useState("")
  const { filter, realm, owner } = params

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
  // The realm is the scope's, chosen in the top bar: clearing the table's filters leaves it.
  const narrowed = filter !== "all" || owner !== "" || q !== ""
  const clear = () => {
    set({ filter: "all", owner: "" })
    setQuery("")
  }

  const commissionRealm = g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id)) ?? g.realms.find((r) => g.canOperateRealm(r.id))
  const openCommission = () => commissionRealm && g.openModal({ kind: "commission", realmId: commissionRealm.id })

  const exportCsv = () => {
    const file = `nodes-${today()}.csv`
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
        scope={<RealmScope place="page" />}
        description={g.isUserOnly ? "Your nodes, with their current status." : "Every node commissioned by this guardian, with its current status."}
        info={{
          label: "About nodes",
          text: "Each node is commissioned here by an operator, who owns it until a manager transfers ownership. Nodes cannot enrol themselves.",
        }}
      >
        {g.can.commission && commissionRealm && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch
            value={query}
            onChange={setQuery}
            placeholder={g.isUserOnly ? "Name, address or AnchorID" : "Name, address, AnchorID or owner"}
            label="Search nodes"
            className="sm:w-72"
          />
          <Segmented
            className="max-w-full overflow-x-auto"
            label="Filter nodes"
            value={filter}
            onValueChange={(f) => set({ filter: f })}
            items={FILTERS.map((f) => ({ value: f.value, label: f.label, count: scoped.filter(f.test).length }))}
          />
          {/* A user owns every node they see. */}
          {!g.isUserOnly && (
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
          )}
          <div className="ml-auto flex items-center gap-2">
            <TableRefresh refresh={refresh} label="Refresh nodes" className="ml-0" />
            {(() => {
              const exportReason = rows.length === 0 ? "No nodes match the current filters." : null
              return (
                <Tooltip disabled={!exportReason}>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={exportCsv}
                        disabled={rows.length === 0}
                        focusableWhenDisabled
                        className="data-disabled:opacity-50"
                      >
                        <DownloadIcon data-icon="inline-start" />
                        Export CSV
                      </Button>
                    }
                  />
                  {exportReason ? <TooltipContent>{exportReason}</TooltipContent> : null}
                </Tooltip>
              )
            })()}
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

          <Table className="min-w-250 max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={head}>Node</TableHead>
                <TableHead className={head}>Address</TableHead>
                <TableHead className={cn(head, "w-30")}>Status</TableHead>
                <TableHead className={cn(head, "w-32")}>Reached</TableHead>
                <TableHead className={cn(head, "w-13 text-right")}>Peers</TableHead>
                <TableHead className={cn(head, "w-32")}>Credential</TableHead>
                {!g.isUserOnly && <TableHead className={cn(head, "w-36")}>Owner</TableHead>}
                <TableHead className={cn(head, "w-32")}>Observer</TableHead>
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
                    <TableCell className={cn(cell, "text-xs text-foreground/60")}>{reachedText(t)}</TableCell>
                    <TableCell className={cn(cell, "text-right font-mono text-xs")}>{t.silent ? "—" : t.peers}</TableCell>
                    <TableCell className={cell}>
                      <CredentialMeter n={n} />
                    </TableCell>
                    {!g.isUserOnly && (
                      <TableCell className={cn(cell, "text-xs")}>
                        <OwnerEdit n={n} />
                      </TableCell>
                    )}
                    <TableCell className={cn(cell, "text-xs")}>
                      {observer ? (
                        <StateMark state={observerMark(observer)} />
                      ) : (
                        <span className="text-muted-foreground">—</span>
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
          {rows.length === 0 &&
            (all.length === 0 ? (
              <EmptyState icon={<ServerIcon />} title="No nodes commissioned" className="py-12">
                {g.isUserOnly
                  ? "No active nodes are assigned to you yet."
                  : "Commission a node to join machines to your overlay realms."}
              </EmptyState>
            ) : (
              <NoMatch
                onClear={narrowed ? clear : undefined}
                detail={narrowedBy(query, [
                  filter !== "all" && `Status: ${FILTERS.find((f) => f.value === filter)?.label}`,
                  owner && `Owner: ${ownerName(counted.get(owner)?.owner ?? { subject: owner, username: owner }, people)}`,
                ])}
              >
                No node matches.
              </NoMatch>
            ))}
        </div>

        <DataPager pager={pager} />
      </Card>
    </Page>
  )
}
