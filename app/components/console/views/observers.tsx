"use client"

import * as React from "react"
import { ChevronRightIcon, PlusIcon, ScanEyeIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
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
  softBadge,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { usePeople } from "@/components/console/protect/owner"
import {
  CredentialMeter,
  observerMark,
  observerOf,
  ownerName,
  reachedText,
  StateMark,
  type MachineState,
} from "@/components/console/protect/vocabulary"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { EmptyState, RoleRequired } from "@/components/console/states"
import { useConsole, useRefreshFleet, type NodeView } from "@/hooks/use-console"
import { coverageKeys, useCoverageByNode } from "@/hooks/use-findings"
import type { ApiFlowCoverage } from "@/lib/guardian/api-types"
import { ago } from "@/lib/guardian/format"
import type { NodeTelemetry } from "@/lib/guardian/types"

type Row = { n: NodeView; t: NodeTelemetry; cov?: ApiFlowCoverage["nodes"][number] }

const COVERAGE_WORD = { observing: "Observing", silent: "Not reporting", off: "Off" } as const

/** Its state, from its flow records where the coverage has it (an observer alone sends no in-band telemetry), else its telemetry. */
const stateOf = ({ n, t, cov }: Row) => (n.revoked ? null : cov ? COVERAGE_WORD[cov.state] : observerOf(n, t))
/** A row's state as its dot and word, wide or on a phone. */
const markOf = (r: Row): MachineState => {
  const word = stateOf(r)
  return word === null ? { tone: "muted", word: "Revoked" } : observerMark(word)
}
type Filter = "all" | "observing" | "silent" | "only" | "revoked"

const FILTERS: { value: Filter; label: string; test: (r: Row) => boolean }[] = [
  { value: "all", label: "All", test: () => true },
  { value: "observing", label: "Observing", test: (r) => stateOf(r) === "Observing" },
  { value: "silent", label: "Not reporting", test: (r) => stateOf(r) === "Not reporting" },
  { value: "only", label: "Observer only", test: ({ n }) => n.observer },
  { value: "revoked", label: "Revoked", test: ({ n }) => n.revoked },
]

type Params = { filter: Filter; realm: string }

const parse = (sp: URLSearchParams, realm: string): Params => ({
  filter: FILTERS.find((f) => f.value === sp.get("filter"))?.value ?? "all",
  realm: realm === ALL_REALMS ? "" : realm,
})

const observersHref = (p: Partial<Params>) => {
  const q = new URLSearchParams()
  if (p.filter && p.filter !== "all") q.set("filter", p.filter)
  if (p.realm) q.set("realm", p.realm)
  const s = q.toString()
  return `/discover/observers${s ? `?${s}` : ""}`
}

const head = tableHead
const cell = tableCell

/**
 * Discover's observers: every machine whose flow records feed the PQC inventory, and commissioning one. An auditor
 * reads them, as the rest of Discover; commissioning is a manager's, in the realms they operate.
 */
export function ObserversView() {
  const g = useConsole()
  return (
    <RequireCapability capability="discovery">
      {!g.can.discover ? (
        <Page>
          <PageHeader title="Observers" description="Machines that record which services they reach, for the PQC inventory." />
          <RoleRequired title="Auditor or Manager role required">Observers are available to the Auditor, Manager and Admin roles.</RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <Observers />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function Observers() {
  const g = useConsole()
  const people = usePeople()
  const [params, set] = useScopedParams(parse, observersHref)
  const [query, setQuery] = React.useState("")
  const { filter, realm } = params

  // An observer is any node that records flows, or was one: an overlay node observing beside its
  // anchor, or one commissioned to observe alone. Its state is its flow records', read again with the fleet.
  const covered = realm ? [realm] : g.realms.filter((r) => r.status === "active").map((r) => r.id)
  const coverage = useCoverageByNode(covered, g.live)
  const refresh = useRefreshFleet(undefined, coverageKeys(covered))
  const all: Row[] = g.nodes
    .map(g.nodeView)
    .filter((n) => (n.observer || n.flows) && (!realm || n.realm === realm))
    .map((n) => ({ n, t: g.telemetryOf(n), cov: coverage.get(n.id) }))
  const test = (FILTERS.find((f) => f.value === filter) ?? FILTERS[0]).test
  const q = query.trim().toLowerCase()
  const rows = all
    .filter(test)
    .filter(({ n }) => !q || `${n.name} ${n.realmName} ${n.anchor} ${ownerName(n.owner, people)}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${realm}|${q}`)
  const narrowed = filter !== "all" || q !== ""
  const clear = () => {
    set({ filter: "all" })
    setQuery("")
  }

  // The realm in scope when it is a sub-realm this operator runs, else the first one they do.
  const commissionRealm =
    g.realms.find((r) => r.id === realm && r.depth > 0 && g.canOperateRealm(r.id)) ??
    g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id))
  const firstRealm = g.can.realm && g.adopted && g.pathLen > 0 && !g.realms.some((r) => r.depth > 0 && r.status === "active")

  return (
    <Page className="flex-1">
      <PageHeader
        title="Observers"
        scope={<RealmScope place="page" />}
        description="Machines that record which services they reach, for the PQC inventory."
        info={{
          label: "About observers",
          text: "An observer records the cryptography of its host's traffic, never the content. One commissioned here runs conflux observe: no anchor and no overlay address.",
        }}
      >
        {commissionRealm ? (
          <Button onClick={() => g.openModal({ kind: "commission-observer", realmId: commissionRealm.id })}>
            <PlusIcon data-icon="inline-start" />
            Commission observer
          </Button>
        ) : (
          // An observer joins a sub-realm: an admin makes the first here, where Network's Realms page may be disabled.
          firstRealm && (
            <Button onClick={() => g.openModal({ kind: "new-realm" })}>
              <PlusIcon data-icon="inline-start" />
              New sub-realm
            </Button>
          )
        )}
      </PageHeader>

      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Name, realm or owner" label="Search observers" className="sm:w-72" />
          <Segmented
            className="max-w-full overflow-x-auto"
            label="Filter observers"
            value={filter}
            onValueChange={(f) => set({ filter: f as Filter })}
            items={FILTERS.map((f) => ({ value: f.value, label: f.label, count: all.filter(f.test).length }))}
          />
          <TableRefresh refresh={refresh} label="Refresh observers" />
        </DataToolbar>
        <div className={cn("flex-1", dataPanelBody)}>
          <ul aria-label="Observers" className="divide-y md:hidden">
            {pageRows.map((row) => (
              <li key={row.n.id}>
                <NodeListItem n={row.n} observed={markOf(row)} onOpen={() => g.openNode(row.n.id)} />
              </li>
            ))}
          </ul>
          <Table className="min-w-200 max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={head}>Observer</TableHead>
                <TableHead className={cn(head, "w-36")}>Runs as</TableHead>
                <TableHead className={cn(head, "w-32")}>Status</TableHead>
                <TableHead className={cn(head, "w-32")}>Last report</TableHead>
                <TableHead className={cn(head, "w-32")}>Credential</TableHead>
                <TableHead className={cn(head, "w-36")}>Owner</TableHead>
                <TableHead className={cn(head, "w-6")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${filter}|${realm}|${pager.page}|${pager.size}`}>
              {pageRows.map((row) => {
                const { n, t, cov } = row
                const openIt = () => g.openNode(n.id)
                const open = rowOpenProps(openIt)
                return (
                  <TableRow key={n.id} {...open} className={cn(open.className, n.revoked && "text-muted-foreground")}>
                    <TableCell className={cell}>
                      <RowOpenButton name={n.name} onOpen={openIt} className="block font-mono font-medium">
                        {n.name}
                      </RowOpenButton>
                      <div className="max-w-72 truncate text-xs text-muted-foreground">
                        {n.realmName}
                        {n.desc ? ` · ${n.desc}` : ""}
                      </div>
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      {n.observer ? (
                        <Badge variant="secondary" className={softBadge}>
                          Observer only
                        </Badge>
                      ) : (
                        <span className="text-foreground/60">Overlay node</span>
                      )}
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      <StateMark state={markOf(row)} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs text-foreground/60")}>{cov ? ago(cov.lastRecordAt) : reachedText(t)}</TableCell>
                    <TableCell className={cell}>
                      <CredentialMeter n={n} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>{ownerName(n.owner, people)}</TableCell>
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
              <EmptyState icon={<ScanEyeIcon />} title="No observers yet" className="py-12">
                Commission an observer to start the PQC inventory.
              </EmptyState>
            ) : (
              <NoMatch
                onClear={narrowed ? clear : undefined}
                detail={narrowedBy(query, [filter !== "all" && `Status: ${FILTERS.find((f) => f.value === filter)?.label}`])}
              >
                No observer matches.
              </NoMatch>
            ))}
        </div>
        <DataPager pager={pager} />
      </Card>
    </Page>
  )
}
