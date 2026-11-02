"use client"

import * as React from "react"
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, DownloadIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { InfoTip } from "@/components/console/info-tip"
import {
  BLOCKER_LABEL,
  keyExchangeLabel,
  POLICY_LABEL,
  protocolFamily,
  protocolLabel,
  RISK_SHORT,
  RiskBadge,
  RISKS,
  serviceName,
  SOURCE_LABEL,
  WINDOW_WORDS,
  type InventoryParams,
} from "@/components/console/inventory/vocabulary"
import { RowOpenButton, Segmented, TableRows, rowOpenProps, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { inventoryExportHref, rankedServices, type InventoryReport } from "@/hooks/use-inventory"
import type { Refresh } from "@/hooks/use-refresh"
import type { ApiInventoryService, InventoryBlocker, InventoryPolicy, InventoryRisk, InventorySource } from "@/lib/guardian/api-types"
import { ago } from "@/lib/guardian/format"

type SortKey = "risk" | "service" | "machines" | "seen"
interface Sort {
  by: SortKey
  desc: boolean
}

const ANY = "any"
const ALL = "all"

const compare: Record<SortKey, (a: ApiInventoryService, b: ApiInventoryService) => number> = {
  risk: (a, b) => RISKS.indexOf(a.risk) - RISKS.indexOf(b.risk),
  service: (a, b) => serviceName(a).localeCompare(serviceName(b), "en", { numeric: true }),
  machines: (a, b) => a.machines - b.machines,
  seen: (a, b) => Date.parse(a.lastSeen) - Date.parse(b.lastSeen),
}

/** Everything a search matches in a pair, lower-cased. */
const haystack = (s: ApiInventoryService) =>
  [serviceName(s), s.application, s.group, s.keyExchange, protocolLabel(s)].filter(Boolean).join(" ").toLowerCase()

/** Values of `key` among `rows`, with how many rows have each, most first. */
function countsOf(rows: ApiInventoryService[], key: (s: ApiInventoryService) => string) {
  const counts = new Map<string, number>()
  for (const s of rows) counts.set(key(s), (counts.get(key(s)) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

/**
 * The inventory itself: every service pair in the window, searchable and
 * filtered by risk, blocker, protocol, source and policy, each row opening its
 * sheet. Source and policy are asked of the API; the rest filter what came back.
 */
export function InventoryServices({
  report,
  everySource,
  params,
  set,
  realmLabel,
  refresh,
  onOpen,
}: {
  report: InventoryReport
  /** The same window over every source, for the source filter's counts. */
  everySource: InventoryReport | undefined
  params: InventoryParams
  set: (change: Partial<InventoryParams>) => void
  realmLabel: string
  refresh: Refresh
  onOpen: (id: string) => void
}) {
  const [query, setQuery] = React.useState("")
  const [protocol, setProtocol] = React.useState(ALL)
  const [sort, setSort] = React.useState<Sort>({ by: "service", desc: false })
  const { risk, blocker } = params

  const all = rankedServices(report)
  const needle = query.trim().toLowerCase()
  const bySearch = (s: ApiInventoryService) => !needle || haystack(s).includes(needle)
  const byRisk = (s: ApiInventoryService) => risk === ALL || s.risk === risk
  const byBlocker = (s: ApiInventoryService) => blocker === ANY || s.blocker === blocker
  const byProtocol = (s: ApiInventoryService) => protocol === ALL || protocolFamily(s) === protocol

  // Each filter's counts are what choosing it would leave, given the others.
  const forRisk = all.filter((s) => bySearch(s) && byBlocker(s) && byProtocol(s))
  const forBlocker = all.filter((s) => bySearch(s) && byRisk(s) && byProtocol(s))
  const forProtocol = all.filter((s) => bySearch(s) && byRisk(s) && byBlocker(s))
  const forSource = (everySource ? rankedServices(everySource) : all).filter(
    (s) => bySearch(s) && byRisk(s) && byBlocker(s) && byProtocol(s)
  )
  const protocols = countsOf(forProtocol, protocolFamily)
  if (protocol !== ALL && !protocols.some(([p]) => p === protocol)) protocols.push([protocol, 0])
  const riskCount = (r: InventoryRisk | typeof ALL) => (r === ALL ? forRisk.length : forRisk.filter((s) => s.risk === r).length)
  const blockerCount = (b: InventoryBlocker | typeof ANY) =>
    b === ANY ? forBlocker.length : forBlocker.filter((s) => s.blocker === b).length
  const sourceCount = (src: InventorySource) =>
    everySource || src === params.source ? (src === "all" ? forSource.length : forSource.filter((s) => s.source === src).length) : null

  const rows = all
    .filter((s) => bySearch(s) && byRisk(s) && byBlocker(s) && byProtocol(s))
    .sort((a, b) => (sort.desc ? compare[sort.by](b, a) : compare[sort.by](a, b)) || compare.service(a, b))
  const filterKey = `${params.realm}|${params.window}|${params.source}|${params.policy}|${risk}|${blocker}|${protocol}|${sort.by}|${sort.desc}`
  const { pageRows, pager } = usePager(rows, 10, `${filterKey}|${needle}`)
  const narrowed = needle !== "" || risk !== ALL || blocker !== ANY || protocol !== ALL
  const clear = () => {
    setQuery("")
    setProtocol(ALL)
    set({ risk: "all", blocker: "any" })
  }
  const sortBy = (by: SortKey) => setSort((s) => (s.by === by ? { by, desc: !s.desc } : { by, desc: by === "machines" || by === "seen" }))
  const counted = (label: string, n: number | null) => (n === null ? label : `${label} (${n})`)

  return (
    <Card className="min-h-70 flex-1 gap-0 py-0">
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Search services, applications, groups" label="Search services" />
        <Segmented
          className="max-w-full overflow-x-auto max-md:hidden"
          label="Filter by risk"
          value={risk}
          onValueChange={(v) => set({ risk: v })}
          items={[
            { value: ALL, label: "All", count: riskCount(ALL) },
            ...RISKS.map((r) => ({ value: r, label: RISK_SHORT[r], count: riskCount(r) })),
          ]}
        />
        <NativeSelect
          size="sm"
          aria-label="Risk"
          className="md:hidden"
          value={risk}
          onChange={(e) => set({ risk: e.target.value as InventoryParams["risk"] })}
        >
          <NativeSelectOption value={ALL}>{counted("Risk: All", riskCount(ALL))}</NativeSelectOption>
          {RISKS.map((r) => (
            <NativeSelectOption key={r} value={r}>
              {counted(RISK_SHORT[r], riskCount(r))}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          aria-label="Blocker"
          value={blocker}
          onChange={(e) => set({ blocker: e.target.value as InventoryParams["blocker"] })}
        >
          <NativeSelectOption value={ANY}>{counted("Blocker: any", blockerCount(ANY))}</NativeSelectOption>
          {(["server", "client", "unclear"] as const).map((b) => (
            <NativeSelectOption key={b} value={b}>
              {counted(BLOCKER_LABEL[b].toLowerCase(), blockerCount(b))}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect size="sm" aria-label="Protocol" value={protocol} onChange={(e) => setProtocol(e.target.value)}>
          <NativeSelectOption value={ALL}>{counted("All protocols", forProtocol.length)}</NativeSelectOption>
          {protocols.map(([p, n]) => (
            <NativeSelectOption key={p} value={p}>
              {counted(p, n)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          aria-label="Source"
          value={params.source}
          onChange={(e) => set({ source: e.target.value as InventorySource })}
        >
          <NativeSelectOption value="all">{counted("Host network and overlay", sourceCount("all"))}</NativeSelectOption>
          <NativeSelectOption value="interfaces">{counted("Host network", sourceCount("interfaces"))}</NativeSelectOption>
          <NativeSelectOption value="overlay">{counted("Overlay", sourceCount("overlay"))}</NativeSelectOption>
        </NativeSelect>
        <span className="flex items-center gap-1.5">
          <NativeSelect
            size="sm"
            aria-label="Policy"
            value={params.policy}
            onChange={(e) => set({ policy: e.target.value as InventoryPolicy })}
          >
            {(["nist", "cnsa"] as const).map((p) => (
              <NativeSelectOption key={p} value={p}>
                Policy: {POLICY_LABEL[p]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <InfoTip label="About policy">
            Changes which groups pass. NIST/OMB passes ML-KEM-768 hybrids; CNSA 2.0 wants ML-KEM-1024. sntrup and Kyber
            drafts show as Medium risk: post-quantum, not FIPS 203.
          </InfoTip>
        </span>
        <TableRefresh refresh={refresh} label="Refresh services" />
        <ExportMenu params={params} realmLabel={realmLabel} />
      </DataToolbar>

      <div className="flex-1">
        <ul aria-label="Services" className="divide-y md:hidden">
          {pageRows.map((s) => (
            <li key={s.id}>
              <ServiceListItem s={s} onOpen={onOpen} />
            </li>
          ))}
        </ul>
        <Table className="min-w-240 max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <SortHead label="Risk" by="risk" sort={sort} onSort={sortBy} className="w-32" />
              <SortHead label="Service" by="service" sort={sort} onSort={sortBy} />
              <TableHead className={cn(tableHead, "w-22")}>Protocol</TableHead>
              <TableHead className={cn(tableHead, "w-48")}>Key exchange</TableHead>
              <TableHead className={cn(tableHead, "w-21")}>Blocker</TableHead>
              <TableHead className={cn(tableHead, "w-44")}>Application</TableHead>
              <SortHead label="Machines" by="machines" sort={sort} onSort={sortBy} className="w-24" end />
              <SortHead label="Last seen" by="seen" sort={sort} onSort={sortBy} className="w-24" />
              <TableHead className={cn(tableHead, "w-6")}>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${filterKey}|${pager.page}|${pager.size}`}>
            {pageRows.map((s) => (
              <ServiceRow key={s.id} s={s} onOpen={onOpen} />
            ))}
          </TableRows>
        </Table>
        {rows.length === 0 && (
          <NoMatch onClear={narrowed ? clear : undefined}>
            {all.length ? "No service matches." : `Nothing assessed yet in ${realmLabel}.`}
          </NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

/** The two exports, over the realm, window, source and policy on screen: links the browser saves. */
function ExportMenu({ params, realmLabel }: { params: InventoryParams; realmLabel: string }) {
  const filters = { window: params.window, source: params.source, policy: params.policy }
  const scope = [
    realmLabel,
    WINDOW_WORDS[params.window],
    params.source === "all" ? null : SOURCE_LABEL[params.source],
    POLICY_LABEL[params.policy],
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
        <DownloadIcon data-icon="inline-start" />
        Export
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{scope}</DropdownMenuLabel>
          <DropdownMenuItem render={<a href={inventoryExportHref(params.realm, "cbom", filters)} download />}>
            CycloneDX CBOM <span className="text-muted-foreground">(JSON)</span>
          </DropdownMenuItem>
          <DropdownMenuItem render={<a href={inventoryExportHref(params.realm, "csv", filters)} download />}>
            Inventory <span className="text-muted-foreground">(CSV, M-23-02 columns)</span>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Under a service: where it was seen. */
const seenOn = (s: ApiInventoryService) => SOURCE_LABEL[s.source]

function ServiceRow({ s, onOpen }: { s: ApiInventoryService; onOpen: (id: string) => void }) {
  const openIt = () => onOpen(s.id)
  const open = rowOpenProps(openIt)
  return (
    <TableRow {...open} className={cn(open.className, "hover:bg-muted")}>
      <TableCell className={tableCell}>
        <RiskBadge risk={s.risk} />
      </TableCell>
      <TableCell className={tableCell}>
        <RowOpenButton
          name={`${serviceName(s)} from ${s.application ?? "an unnamed application"}`}
          onOpen={openIt}
          className="block max-w-72 font-mono"
        >
          {serviceName(s)}
        </RowOpenButton>
        <span className="text-xs text-muted-foreground">{seenOn(s)}</span>
      </TableCell>
      <TableCell className={tableCell}>{protocolLabel(s)}</TableCell>
      <TableCell className={cn(tableCell, "font-mono text-xs")}>{keyExchangeLabel(s)}</TableCell>
      <TableCell className={cn(tableCell, !s.blocker && "text-muted-foreground")}>
        {s.blocker ? BLOCKER_LABEL[s.blocker] : "—"}
      </TableCell>
      <TableCell className={cn(tableCell, "max-w-44 truncate font-mono")}>{s.application ?? "—"}</TableCell>
      <TableCell className={cn(tableCell, "text-right font-mono")}>{s.machines}</TableCell>
      <TableCell className={cn(tableCell, "text-xs text-muted-foreground")}>{ago(s.lastSeen)}</TableCell>
      <TableCell className={tableCell}>
        <ChevronRightIcon
          aria-hidden
          className="size-4 text-muted-foreground transition-transform group-hover/row:translate-x-0.5"
        />
      </TableCell>
    </TableRow>
  )
}

/** One pair on a phone: the row opens it; its verdict, risk, blocker and when it was last seen. */
function ServiceListItem({ s, onOpen }: { s: ApiInventoryService; onOpen: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(s.id)}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono">
          <span className="sr-only">Open </span>
          {serviceName(s)}
        </span>
        <span className="block truncate font-mono text-xs text-muted-foreground">{keyExchangeLabel(s)}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 text-xs">
        <RiskBadge risk={s.risk} />
        <span className="text-muted-foreground">
          {s.blocker ? `Blocker: ${BLOCKER_LABEL[s.blocker]} · ` : ""}
          {ago(s.lastSeen)}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

/** A column header that sorts the table; pressing it again turns the order round. */
function SortHead({
  label,
  by,
  sort,
  onSort,
  end = false,
  className,
}: {
  label: string
  by: SortKey
  sort: Sort
  onSort: (by: SortKey) => void
  end?: boolean
  className?: string
}) {
  const active = sort.by === by
  const Arrow = sort.desc ? ArrowDownIcon : ArrowUpIcon
  return (
    <TableHead
      aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
      className={cn(tableHead, end && "text-right", className)}
    >
      <button
        type="button"
        onClick={() => onSort(by)}
        className={cn(
          "inline-flex items-center gap-1 font-medium outline-none hover:text-foreground focus-visible:underline",
          end && "flex-row-reverse"
        )}
      >
        {label}
        <Arrow className={cn("size-3", !active && "invisible")} aria-hidden />
      </button>
    </TableHead>
  )
}
