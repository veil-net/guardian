"use client"

import * as React from "react"
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Algorithm } from "@/components/console/class-mark"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { Facets, FilterChip, FiltersButton, FilterSheet, type Facet } from "@/components/console/facets"
import {
  APP_PROTOCOLS,
  appProtocolLabel,
  CRITICAL_WHY,
  isListedProtocol,
  KEX_WORDS,
  kexClass,
  keyExchangeLabel,
  protocolGroup,
  PROTOCOLS,
  protocolLabel,
  RiskBadge,
  RISKS,
  ServiceName,
  serviceName,
  SOURCE_LABEL,
  WHO_LABEL,
  type InventoryParams,
  type WhoFilter,
} from "@/components/console/inventory/vocabulary"
import {
  dataPanel,
  dataPanelBody,
  filterRail,
  RowOpenButton,
  softBadge,
  StatusDot,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import type { ScopedInventory, ScopedService } from "@/hooks/use-inventory"
import type { Refresh } from "@/hooks/use-refresh"
import type { InventorySource } from "@/lib/guardian/api-types"
import { ago, plural } from "@/lib/guardian/format"
import { riskTone } from "@/lib/guardian/tone"

type SortKey = "risk" | "service" | "machines" | "seen"
interface Sort {
  by: SortKey
  desc: boolean
}

const compare: Record<SortKey, (a: ScopedService, b: ScopedService) => number> = {
  risk: (a, b) => RISKS.indexOf(a.risk) - RISKS.indexOf(b.risk),
  service: (a, b) => serviceName(a).localeCompare(serviceName(b), "en", { numeric: true }),
  machines: (a, b) => a.machines - b.machines,
  seen: (a, b) => Date.parse(a.lastSeen) - Date.parse(b.lastSeen),
}

/** Everything a search matches in a pair, lower-cased. */
const haystack = (s: ScopedService) =>
  [serviceName(s), s.application, s.group, s.keyExchange, keyExchangeLabel(s), protocolLabel(s), s.appProtocol, appProtocolLabel(s)].filter(Boolean).join(" ").toLowerCase()

/**
 * Whether a pair is under a protocol filter's choice: its protocol group, or
 * the application protocol it speaks, so PostgreSQL inside TLS is under both.
 */
const isProtocol = (s: ScopedService, p: string) => protocolGroup(s).key === p || s.appProtocol === p

/** Who must change, as its filter reads: the blocker, or a client-blocked pair whose server is ready. */
const isWho = (s: ScopedService, w: WhoFilter) => (w === "ready" ? s.blocker === "client" && s.serverReady : s.blocker === w)

const WHO: { value: WhoFilter; label: string }[] = [
  { value: "server", label: WHO_LABEL.server },
  { value: "client", label: WHO_LABEL.client },
  { value: "replace", label: WHO_LABEL.replace },
  { value: "unclear", label: WHO_LABEL.unclear },
  { value: "ready", label: "Server ready (update client)" },
]

type FacetId = "risk" | "blocker" | "protocol" | "kex" | "source"

/**
 * The inventory's connections: every service pair in the window, narrowed by
 * the facets beside it (risk, remediation, protocol, key exchange, network;
 * the protocol's lists the application protocols too)
 * and a search, each row opening its finding. The network and the policy are
 * asked of the API; the rest narrow what came back.
 */
export function InventoryConnections({
  report,
  everySource,
  params,
  set,
  refresh,
  onOpen,
}: {
  report: ScopedInventory
  /** The same window over every source, for the source facet's counts. */
  everySource: ScopedInventory | undefined
  params: InventoryParams
  set: (change: Partial<InventoryParams> | ((now: InventoryParams) => Partial<InventoryParams>)) => void
  refresh: Refresh
  onOpen: (s: ScopedService) => void
}) {
  const g = useConsole()
  const [query, setQuery] = React.useState(params.q)
  const [sort, setSort] = React.useState<Sort>({ by: "risk", desc: false })
  const [filtersOpen, setFiltersOpen] = React.useState(false)
  const { risk, blocker, protocol, kex, group } = params
  const many = report.realmIds.length > 1

  const all = report.services
  const needle = query.trim().toLowerCase()
  const tests: Record<FacetId | "group" | "search", (s: ScopedService) => boolean> = {
    search: (s) => !needle || haystack(s).includes(needle),
    risk: (s) => !risk.length || risk.includes(s.risk),
    blocker: (s) => !blocker.length || blocker.some((w) => isWho(s, w)),
    protocol: (s) => !protocol.length || protocol.some((p) => isProtocol(s, p)),
    kex: (s) => !kex.length || kex.includes(s.keyExchange),
    group: (s) => !group || keyExchangeLabel(s) === group,
    // Asked of the API: every row that came back passes.
    source: () => true,
  }
  // Each facet's counts are what choosing it would leave, given the others.
  const allBut = (skip: FacetId | null) => (s: ScopedService) =>
    (Object.keys(tests) as (keyof typeof tests)[]).every((k) => k === skip || tests[k](s))
  const pool = (skip: FacetId) => all.filter(allBut(skip))
  const forSource = (everySource?.services ?? all).filter(allBut(null))
  const sourceCount = (src: Exclude<InventorySource, "all">) =>
    everySource || params.source === src || params.source === "all" ? forSource.filter((s) => s.source === src).length : null
  const present = (key: (s: ScopedService) => string, label: (s: ScopedService) => string) => {
    const seen = new Map<string, { label: string; n: number }>()
    for (const s of all) seen.set(key(s), { label: label(s), n: (seen.get(key(s))?.n ?? 0) + 1 })
    return [...seen.entries()].sort((a, b) => b[1].n - a[1].n || a[1].label.localeCompare(b[1].label))
  }
  // From the address as it is now, so two quick ticks both count.
  const toggler = (id: "risk" | "blocker" | "protocol" | "kex") => (value: string, on: boolean) =>
    set((now) => {
      const chosen: string[] = now[id]
      return { [id]: on ? [...chosen.filter((x) => x !== value), value] : chosen.filter((x) => x !== value) } as Partial<InventoryParams>
    })

  const facets: Facet<FacetId>[] = [
    {
      id: "risk",
      title: "Risk",
      info: {
        label: "About the risk tiers",
        text: `Critical: exposed now. ${CRITICAL_WHY} High: classical key exchange, exposed to harvest now, decrypt later. Medium: post-quantum, but not FIPS 203. Not assessed: never counted as quantum-safe. No cryptography: a protocol without encryption, such as ICMP or DNS.`,
      },
      options: RISKS.map((r) => ({
        value: r,
        words: RiskWords[r],
        mark: <StatusDot tone={riskTone[r]} className="size-2" />,
        count: pool("risk").filter((s) => s.risk === r).length,
      })),
      chosen: risk,
      toggle: toggler("risk"),
    },
    {
      id: "blocker",
      title: "Remediation",
      info: {
        label: "About remediation",
        text: "Server: the server declined the client's post-quantum offer. Client: the client made no post-quantum offer. Server ready (update client): the server already negotiates post-quantum with other clients, so a client update is sufficient.",
      },
      options: WHO.map((w) => ({ value: w.value, words: w.label, count: pool("blocker").filter((s) => isWho(s, w.value)).length })),
      chosen: blocker,
      toggle: toggler("blocker"),
    },
    {
      id: "protocol",
      title: "Protocol",
      // The ten anchor identifies and the application protocols it names, always; then whatever else was seen:
      // the rest by transport, and an application protocol this console has no name for yet.
      // A word anchor wrote as a protocol and as an application protocol is one choice, under the protocol's name.
      options: [
        ...PROTOCOLS.map((p) => [p.key, { label: p.label, n: 0 }] as const),
        ...APP_PROTOCOLS.map((p) => [p.key, { label: p.label, n: 0 }] as const),
        ...present((s) => protocolGroup(s).key, (s) => protocolGroup(s).label).filter(([key]) => !isListedProtocol(key)),
        ...present((s) => s.appProtocol ?? "", (s) => s.appProtocol ?? "").filter(([key]) => key && !isListedProtocol(key)),
        ...protocol.filter((p) => !isListedProtocol(p) && !all.some((s) => isProtocol(s, p))).map((p) => [p, { label: p, n: 0 }] as const),
      ]
        .filter(([value], i, choices) => choices.findIndex(([v]) => v === value) === i)
        .map(([value, { label }]) => ({ value, words: label, count: pool("protocol").filter((s) => isProtocol(s, value)).length })),
      chosen: protocol,
      toggle: toggler("protocol"),
    },
    {
      id: "kex",
      title: "Key exchange",
      options: present((s) => s.keyExchange, (s) => sentence(KEX_WORDS[s.keyExchange] ?? s.keyExchange)).map(([value, { label }]) => ({
        value,
        words: label,
        count: pool("kex").filter((s) => s.keyExchange === value).length,
      })),
      chosen: kex,
      toggle: toggler("kex"),
    },
    {
      id: "source",
      title: "Network",
      info: { label: "About the network", text: "Where the traffic was observed: on a node's host network, or on the overlay between nodes." },
      options: (["interfaces", "overlay"] as const).map((src) => ({
        value: src,
        words: src === "interfaces" ? "Host network" : "Overlay",
        count: sourceCount(src),
      })),
      chosen: params.source === "all" ? [] : [params.source],
      // Both, or neither, is every source.
      toggle: (value, on) =>
        set((now) => {
          const was: string[] = now.source === "all" ? [] : [now.source]
          const next = on ? [...was.filter((x) => x !== value), value] : was.filter((x) => x !== value)
          return { source: next.length === 1 ? (next[0] as InventorySource) : "all" }
        }),
    },
  ]

  const rows = all
    .filter(allBut(null))
    .sort((a, b) => (sort.desc ? compare[sort.by](b, a) : compare[sort.by](a, b)) || (sort.by === "risk" ? 0 : compare.service(a, b)))
  const filterKey = [params.realm, params.window, params.source, params.policy, risk, blocker, protocol, kex, group, sort.by, sort.desc].join("|")
  const { pageRows, pager } = usePager(rows, 10, `${filterKey}|${needle}`)
  const chips = [
    ...facets.filter((f) => f.chosen.length).map((f) => ({
      id: f.id as string,
      title: f.title,
      words: f.options.filter((o) => f.chosen.includes(o.value)).map((o) => o.words),
      clear: () => set(f.id === "source" ? { source: "all" } : ({ [f.id]: [] } as Partial<InventoryParams>)),
    })),
    ...(group ? [{ id: "group", title: "Group", words: [group], clear: () => set({ group: null }) }] : []),
  ]
  const narrowed = needle !== "" || chips.length > 0
  const clear = () => {
    setQuery("")
    set({ risk: [], blocker: [], protocol: [], kex: [], group: null, source: "all", q: "" })
  }
  const sortBy = (by: SortKey) => setSort((s) => (s.by === by ? { by, desc: !s.desc } : { by, desc: by === "machines" || by === "seen" }))

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[14.5rem_minmax(0,1fr)]">
      <aside aria-label="Filters" className={cn("max-lg:hidden", filterRail)}>
        <Facets facets={facets} />
      </aside>

      <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <FiltersButton active={chips.length} open={filtersOpen} onOpen={() => setFiltersOpen(true)} />
          <TableSearch value={query} onChange={setQuery} placeholder="Server, app, protocol or group" label="Search connections" className="sm:w-80 md:w-72" />
          {chips.map((c) => (
            <FilterChip key={c.id} title={c.title} words={c.words} onClear={c.clear} />
          ))}
          {chips.length > 0 && rows.length > 0 && (
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear filters
            </Button>
          )}
          <TableRefresh refresh={refresh} label="Refresh connections" />
        </DataToolbar>

        <FilterSheet
          open={filtersOpen}
          onOpenChange={setFiltersOpen}
          facets={facets}
          shown={plural(rows.length, "connection")}
          onClear={chips.length > 0 ? clear : undefined}
        />

        <div className={cn("flex-1", dataPanelBody)}>
          <ul aria-label="Connections" className="divide-y md:hidden">
            {pageRows.map((s) => (
              <li key={s.key}>
                <ConnectionListItem s={s} onOpen={onOpen} />
              </li>
            ))}
          </ul>
          <div className="max-md:hidden">
            {/* Wide enough that a service's name breaks only at its dots: a panel narrower than this scrolls sideways. */}
            <Table className="min-w-256">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <SortHead label="Service" by="service" sort={sort} onSort={sortBy} />
                  <TableHead className={cn(tableHead, "w-28")}>Application</TableHead>
                  <TableHead className={cn(tableHead, "w-18")}>Protocol</TableHead>
                  <TableHead className={tableHead}>Application protocol</TableHead>
                  <TableHead className={cn(tableHead, "w-36")}>Key exchange</TableHead>
                  <SortHead label="Risk" by="risk" sort={sort} onSort={sortBy} className="w-20" />
                  <TableHead className={cn(tableHead, "w-24")}>Remediation</TableHead>
                  <SortHead label="Nodes" by="machines" sort={sort} onSort={sortBy} className="w-16" end />
                  <SortHead label="Last seen" by="seen" sort={sort} onSort={sortBy} className="w-20" />
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${filterKey}|${pager.page}|${pager.size}`}>
                {pageRows.map((s) => (
                  <ConnectionRow key={s.key} s={s} realm={many ? realmName(g, s.realmId) : null} onOpen={onOpen} />
                ))}
              </TableRows>
            </Table>
          </div>
          {rows.length === 0 && (
            <NoMatch
              detail={narrowedBy(query, chips.map((c) => `${c.title}: ${c.words.join(", ")}`))}
              onClear={narrowed ? clear : undefined}
            >
              {all.length ? "No connection matches." : "No connections assessed yet."}
            </NoMatch>
          )}
        </div>
        {/* The API lists the pairs most at risk, up to its limit, and counts them all. */}
        <DataPager
          pager={pager}
          note={
            report.total <= all.length
              ? undefined
              : many
                ? // Each realm answers for itself, so the list is each one's most at risk, not the most at risk of them all.
                  `${report.total} seen, ${all.length} listed: each realm's most at risk`
                : `${report.total} seen, the ${all.length} most at risk listed`
          }
        />
      </Card>
    </div>
  )
}

/** A verdict as a filter lists it: "Not observed". */
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

const RiskWords: Record<string, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  safe: "Quantum-safe",
  unassessed: "Not assessed",
  none: "No cryptography",
}

const realmName = (g: ReturnType<typeof useConsole>, realmId: string) => {
  const realm = g.realmById(realmId)
  return realm ? g.realmLabel(realm) : realmId
}

/** Under a service: its realm when the page reads every realm, and the network it was observed on. */
const seenOn = (s: ScopedService, realm: string | null) => [realm, SOURCE_LABEL[s.source]].filter(Boolean).join(" · ")

/** The key exchange, in mono, and its class mark beside it, or under it (`stack`) in a table's cell. */
export function KeyExchange({ s, stack = false }: { s: Pick<ScopedService, "group" | "keyExchange"> & { riskCode?: ScopedService["riskCode"] }; stack?: boolean }) {
  return <Algorithm name={keyExchangeLabel(s)} cls={kexClass(s)} muted={!kexClass(s)} stack={stack} />
}

/** The side that must change (the remediation), and that the server is ready where it is. */
export function WhoMustChange({ s }: { s: Pick<ScopedService, "blocker" | "serverReady"> }) {
  if (!s.blocker) return <span className="text-muted-foreground">—</span>
  return (
    <span className="flex flex-col items-start gap-1">
      <span className={cn(s.blocker === "unclear" && "text-muted-foreground")}>{WHO_LABEL[s.blocker]}</span>
      {s.serverReady && (
        <Badge variant="secondary" className={softBadge}>
          Server ready
        </Badge>
      )}
    </span>
  )
}

function ConnectionRow({ s, realm, onOpen }: { s: ScopedService; realm: string | null; onOpen: (s: ScopedService) => void }) {
  const openIt = () => onOpen(s)
  const open = rowOpenProps(openIt)
  return (
    <TableRow {...open} className={cn(open.className, "hover:bg-muted")}>
      {/* The one column that gives: it takes the room the others leave. A name longer than that goes on to further
          lines, whole; where it was seen, under it, is cut short and whole in its title. */}
      <TableCell className={cn(tableCell, "w-full max-w-0")}>
        <RowOpenButton
          name={`${serviceName(s)} from ${s.application ?? "an unidentified application"}`}
          onOpen={openIt}
          className="block max-w-full font-mono font-medium wrap-anywhere whitespace-normal"
        >
          <ServiceName s={s} />
        </RowOpenButton>
        <span className="block truncate text-xs text-muted-foreground" title={seenOn(s, realm)}>
          {seenOn(s, realm)}
        </span>
      </TableCell>
      {/* What ran it, as the observer named it: cut short here, whole in its title. */}
      <TableCell className={cn(tableCell, "max-w-28 truncate font-mono")} title={s.application ?? undefined}>
        {s.application ?? <span className="text-muted-foreground">unidentified</span>}
      </TableCell>
      <TableCell className={tableCell}>{protocolLabel(s)}</TableCell>
      {/* A name this console has not got is anchor's word, however long: cut short here, whole in its title. */}
      <TableCell className={cn(tableCell, "max-w-32 truncate")} title={appProtocolLabel(s) ?? undefined}>
        {appProtocolLabel(s) ?? <span className="text-muted-foreground">—</span>}
      </TableCell>
      {/* A long group (sntrup761x25519-sha512) wraps at its hyphen rather than widening the table. */}
      <TableCell className={cn(tableCell, "whitespace-normal")}>
        <KeyExchange s={s} stack />
      </TableCell>
      <TableCell className={tableCell}>
        <RiskBadge risk={s.risk} short />
      </TableCell>
      <TableCell className={tableCell}>
        <WhoMustChange s={s} />
      </TableCell>
      <TableCell className={cn(tableCell, "text-right tabular-nums")}>{s.machines}</TableCell>
      <TableCell className={cn(tableCell, "text-xs text-muted-foreground tabular-nums")}>{ago(s.lastSeen)}</TableCell>
    </TableRow>
  )
}

/** One pair on a phone, a card the whole row opens: the service, its application, protocol and key exchange, its risk and remediation. */
function ConnectionListItem({ s, onOpen }: { s: ScopedService; onOpen: (s: ScopedService) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(s)}
      className="flex w-full items-center gap-3 py-3 pr-2 pl-4 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate font-mono font-medium">
          <span className="sr-only">Open </span>
          {serviceName(s)}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          <span className="font-mono">{s.application ?? "unidentified"}</span> · {protocolLabel(s)} ·{" "}
          {s.appProtocol && <>{appProtocolLabel(s)} · </>}
          <span className="font-mono text-foreground/60">{keyExchangeLabel(s)}</span>
        </span>
        <span className="flex min-h-5.5 flex-wrap items-center gap-2 text-xs">
          <RiskBadge risk={s.risk} short />
          {s.blocker && (
            <span className="whitespace-nowrap">
              <span className="text-muted-foreground">Remediation</span> {WHO_LABEL[s.blocker]}
            </span>
          )}
          {s.serverReady && (
            <Badge variant="secondary" className={softBadge}>
              Server ready
            </Badge>
          )}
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
