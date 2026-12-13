"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { findingRef } from "@/components/console/agent/finding-sheet"
import { STATUS_FILTERS, statusesOf, type AgentParams, type StatusFilter } from "@/components/console/agent/params"
import {
  CATEGORIES,
  CATEGORY_WORD,
  CONFIDENCE_WORD,
  SEVERITIES,
  SEVERITY_TONE,
  SEVERITY_WORD,
  SeverityBadge,
  STATUS_TONE,
  STATUS_WORD,
} from "@/components/console/agent/vocabulary"
import { HourBars } from "@/components/console/compact-strip"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { FiltersButton, FilterSheet, type Facet } from "@/components/console/facets"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import {
  BarList,
  dataPanel,
  dataPanelBody,
  Loading,
  LoadOlder,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { Sparkline } from "@/components/console/protect/overview-panels"
import { StateMark } from "@/components/console/protect/vocabulary"
import { EmptyState, ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import {
  useFindings,
  useFindingSummary,
  useRefreshFindings,
  windowStart,
  type FindingFilters,
} from "@/hooks/use-findings"
import type {
  ApiAgentTask,
  ApiFinding,
  ApiFindingSummary,
  FindingCategory,
  FindingSeverity,
} from "@/lib/guardian/api-types"
import { fday, ftime, getNow, plural } from "@/lib/guardian/format"

/** The days the chart and the tiles read: the last 30, the reader's midnight to midnight. */
export const SUMMARY_DAYS = 30

type SetParams = (change: Partial<AgentParams>) => void

/** The summary the page and the nav's badge read alike, so the two share an entry. */
export function useAgentSummary(realm: string, enabled: boolean, poll = false) {
  const from = React.useMemo(() => windowStart(SUMMARY_DAYS, new Date(getNow())), [])
  const s = { realm: realm || undefined, from, days: SUMMARY_DAYS }
  return { key: s, read: useFindingSummary(s, enabled, poll) }
}

/**
 * The findings the agent wrote in the realms the person sees: its figures,
 * each day's and each category's, and the list, filtered by the API, a
 * finding's sheet a click away.
 */
export function FindingsTab({
  params,
  set,
  hunt,
}: {
  params: AgentParams
  set: SetParams
  hunt: ApiAgentTask | undefined
}) {
  const g = useConsole()
  const filters: FindingFilters = {
    realm: params.realm || undefined,
    status: statusesOf(params.status),
    severity: params.severity ? [params.severity] : undefined,
    category: params.category ? [params.category] : undefined,
  }
  const summary = useAgentSummary(params.realm, true, g.live)
  const list = useFindings(filters, true, g.live)
  const refresh = useRefreshFindings(filters, summary.key)

  return (
    <>
      <Figures summary={summary.read.data} pending={summary.read.isPending} error={summary.read.error} hunt={hunt} />
      <Charts
        summary={summary.read.data}
        pending={summary.read.isPending}
        onCategory={(category) => set({ category })}
      />
      <FindingsTable params={params} set={set} list={list} refresh={refresh} />
    </>
  )
}

const total = (c: Record<FindingSeverity, number>) => SEVERITIES.reduce((n, s) => n + c[s], 0)

function Figures({
  summary: s,
  pending,
  error,
  hunt,
}: {
  summary: ApiFindingSummary | undefined
  pending: boolean
  error: Error | null
  hunt: ApiAgentTask | undefined
}) {
  const state: Tile["state"] = pending ? "loading" : error || !s ? { error: "Could not be read." } : "ready"
  const open = s ? total(s.open) : 0
  const lastWeek = s ? s.perDay.slice(-7) : []
  const run = hunt?.lastCheckIn
  const tiles: Tile[] = [
    {
      key: "open",
      area: "Findings",
      label: "Open",
      figure: open,
      state,
      bar:
        s && open
          ? {
              label: SEVERITIES.map((k) => `${s.open[k]} ${SEVERITY_WORD[k].toLowerCase()}`).join(", "),
              parts: SEVERITIES.map((k) => ({ key: k, value: s.open[k], tone: SEVERITY_TONE[k] })),
            }
          : undefined,
      counts: s
        ? SEVERITIES.filter((k) => s.open[k]).map((k) => ({
            key: k,
            tone: SEVERITY_TONE[k],
            n: s.open[k],
            word: SEVERITY_WORD[k].toLowerCase(),
          }))
        : undefined,
    },
    {
      key: "new",
      area: "Findings",
      label: "New this week",
      figure: s?.newLastWeek ?? 0,
      state,
      picture: (
        <Sparkline
          points={lastWeek.map((d, i) => [i, total(d)])}
          label={`Findings each day over the last 7 days: ${lastWeek.map(total).join(", ")}`}
        />
      ),
      counts: s ? [{ key: "benign", n: s.closedByAgentLastWeek, word: "closed by the agent as benign" }] : undefined,
    },
    {
      key: "ack",
      area: "People",
      label: "Time to acknowledge",
      info: {
        label: "About time to acknowledge",
        text: "From the agent reporting a finding to a person acknowledging it: the median over the last 30 days.",
      },
      figure: s?.acknowledgeMedianMinutes != null ? `${Math.round(s.acknowledgeMedianMinutes)} min` : "—",
      context: s?.acknowledgeMedianMinutes != null ? "median over 30 days" : "none acknowledged in 30 days",
      state,
    },
    {
      key: "run",
      area: "Last run",
      label: "Records examined",
      figure: run ? run.recordsExamined.toLocaleString("en") : "—",
      context: run ? `${ftime(run.from).slice(-5)} to ${ftime(run.to).slice(-5)}` : "no hunt yet",
      counts: run
        ? [
            {
              key: "written",
              n: run.findingsWritten,
              word: run.findingsWritten === 1 ? "finding written" : "findings written",
            },
          ]
        : undefined,
      state: "ready",
    },
  ]
  return <TileStrip tiles={tiles} label="The agent's figures" />
}

const SEVERITY_LEGEND = [
  { key: "critical", label: "Critical", tone: SEVERITY_TONE.critical },
  { key: "high", label: "High", tone: SEVERITY_TONE.high },
  { key: "medium", label: "Medium", tone: SEVERITY_TONE.medium },
  { key: "low", label: "Low and info", tone: SEVERITY_TONE.low },
]

function Charts({
  summary: s,
  pending,
  onCategory,
}: {
  summary: ApiFindingSummary | undefined
  pending: boolean
  onCategory: (c: FindingCategory) => void
}) {
  const days = s?.perDay ?? []
  const dayOf = (i: number) => (s ? new Date(new Date(s.from).getTime() + i * 864e5 + 12 * 36e5).toISOString() : "")
  const byCategory = s
    ? (Object.entries(s.openByCategory) as [FindingCategory, number][])
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1])
    : []
  const most = Math.max(1, ...byCategory.map(([, n]) => n))
  const sum = days.reduce((n, d) => n + total(d), 0)
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card className="gap-0 py-0">
        <div className="flex flex-col gap-2 px-4 py-3.5">
          {pending || !s ? (
            <Loading label="Loading findings per day…" lines={3} />
          ) : (
            <HourBars
              title={`Findings per day · last ${SUMMARY_DAYS} days, by severity`}
              label={`${plural(sum, "finding")} reported over the last ${SUMMARY_DAYS} days`}
              legend={SEVERITY_LEGEND}
              barsClassName="h-24"
              slots={days.map((d, i) => ({
                key: String(i),
                parts: [
                  { key: "low", value: d.low + d.info, tone: SEVERITY_TONE.low },
                  { key: "medium", value: d.medium, tone: SEVERITY_TONE.medium },
                  { key: "high", value: d.high, tone: SEVERITY_TONE.high },
                  { key: "critical", value: d.critical, tone: SEVERITY_TONE.critical },
                ],
              }))}
              ticks={[fday(dayOf(0)), fday(dayOf(days.length - 1))]}
            />
          )}
        </div>
      </Card>
      <Card className="gap-0 py-0">
        <PanelHeader title="Open findings by category" />
        <div className="px-4 py-3.5">
          {pending || !s ? (
            <Loading label="Loading categories…" lines={3} />
          ) : byCategory.length === 0 ? (
            <p className="text-sm text-muted-foreground">None open.</p>
          ) : (
            <BarList
              label="Open findings by category"
              labelClassName="w-36"
              bars={byCategory.map(([c, n]) => ({
                key: c,
                name: CATEGORY_WORD[c],
                label: (
                  <button
                    type="button"
                    onClick={() => onCategory(c)}
                    className="cursor-pointer underline-offset-4 outline-none hover:underline focus-visible:underline"
                  >
                    {CATEGORY_WORD[c]}
                  </button>
                ),
                value: n,
                of: most,
                tone: "default",
              }))}
            />
          )}
        </div>
      </Card>
    </div>
  )
}

function FindingsTable({
  params,
  set,
  list,
  refresh,
}: {
  params: AgentParams
  set: SetParams
  list: ReturnType<typeof useFindings>
  refresh: ReturnType<typeof useRefreshFindings>
}) {
  const g = useConsole()
  const [query, setQuery] = React.useState("")
  const [filtersOpen, setFiltersOpen] = React.useState(false)
  const q = query.trim().toLowerCase()
  const nodeName = (id: string) => g.nodeById(id)?.name ?? id
  const all = list.data ?? []
  const rows = all.filter(
    (f) =>
      !q ||
      `${f.title} ${f.summary} ${f.nodeIds.map(nodeName).join(" ")} ${CATEGORY_WORD[f.category]}`
        .toLowerCase()
        .includes(q)
  )
  const filterKey = `${params.status}|${params.severity}|${params.category}|${params.realm}`
  const { pageRows, pager } = usePager(rows, 20, `${filterKey}|${q}`)
  const active = (params.status !== "active" ? 1 : 0) + (params.severity ? 1 : 0) + (params.category ? 1 : 0)
  const clear = () => {
    set({ status: "active", severity: "", category: "" })
    setQuery("")
  }
  const open = (f: ApiFinding) => set({ finding: findingRef(f.realmId, f.id) })
  const realmName = (id: string) => g.realmById(id)?.name ?? id

  const facets: Facet[] = [
    {
      id: "status",
      title: "Status",
      options: STATUS_FILTERS.map((s) => ({ value: s.value, words: s.label, count: null })),
      chosen: [params.status],
      toggle: (v, on) => set({ status: on ? (v as StatusFilter) : "active" }),
    },
    {
      id: "severity",
      title: "Severity",
      options: SEVERITIES.map((s) => ({
        value: s,
        words: SEVERITY_WORD[s],
        mark: <StatusDot tone={SEVERITY_TONE[s]} className="size-2" />,
        count: null,
      })),
      chosen: params.severity ? [params.severity] : [],
      toggle: (v, on) => set({ severity: on ? (v as FindingSeverity) : "" }),
    },
    {
      id: "category",
      title: "Category",
      options: CATEGORIES.map((c) => ({ value: c, words: CATEGORY_WORD[c], count: null })),
      chosen: params.category ? [params.category] : [],
      toggle: (v, on) => set({ category: on ? (v as FindingCategory) : "" }),
    },
  ]

  return (
    <section aria-label="Findings" className="flex min-h-0 flex-1 flex-col">
      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch
            value={query}
            onChange={setQuery}
            placeholder="Title, node or category"
            label="Search findings"
            className="sm:w-64"
          />
          <NativeSelect
            size="sm"
            aria-label="Status"
            className="max-md:hidden"
            value={params.status}
            onChange={(e) => set({ status: e.target.value as StatusFilter })}
          >
            {STATUS_FILTERS.map((s) => (
              <NativeSelectOption key={s.value} value={s.value}>
                {s.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            aria-label="Severity"
            className="max-md:hidden"
            value={params.severity}
            onChange={(e) => set({ severity: e.target.value as FindingSeverity | "" })}
          >
            <NativeSelectOption value="">Any severity</NativeSelectOption>
            {SEVERITIES.map((s) => (
              <NativeSelectOption key={s} value={s}>
                {SEVERITY_WORD[s]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            aria-label="Category"
            className="max-md:hidden"
            value={params.category}
            onChange={(e) => set({ category: e.target.value as FindingCategory | "" })}
          >
            <NativeSelectOption value="">Any category</NativeSelectOption>
            {CATEGORIES.map((c) => (
              <NativeSelectOption key={c} value={c}>
                {CATEGORY_WORD[c]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FiltersButton active={active} open={filtersOpen} onOpen={() => setFiltersOpen(true)} className="md:hidden" />
          <TableRefresh refresh={refresh} label="Refresh findings" />
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          <ul aria-label="Findings" className="divide-y md:hidden">
            {pageRows.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => open(f)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <SeverityBadge severity={f.severity} />
                      <span className="sr-only">Open </span>
                      <span className="truncate font-medium">{f.title}</span>
                    </span>
                    <span className="truncate text-xs text-foreground/60">
                      <span className="font-mono">{f.nodeIds.map(nodeName).join(", ")}</span> ·{" "}
                      {CATEGORY_WORD[f.category]} · {STATUS_WORD[f.status]} · {ftime(f.lastSeen)}
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>

          <Table className="min-w-230 text-xs max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={cn(tableHead, "w-24")}>Severity</TableHead>
                <TableHead className={tableHead}>Finding</TableHead>
                <TableHead className={cn(tableHead, "w-36")}>Nodes</TableHead>
                <TableHead className={cn(tableHead, "w-36")}>Category</TableHead>
                <TableHead className={cn(tableHead, "w-24")}>Confidence</TableHead>
                <TableHead className={cn(tableHead, "w-32")}>Status</TableHead>
                <TableHead className={cn(tableHead, "w-28")}>Last seen (UTC)</TableHead>
                <TableHead className={cn(tableHead, "w-6")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${filterKey}|${pager.page}|${pager.size}`}>
              {pageRows.map((f) => {
                const row = rowOpenProps(() => open(f))
                return (
                  <TableRow key={f.id} {...row} className={cn(row.className, "hover:bg-muted")}>
                    <TableCell className={tableCell}>
                      <SeverityBadge severity={f.severity} />
                    </TableCell>
                    <TableCell className={cn(tableCell, "whitespace-normal")}>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <RowOpenButton
                          name={f.title}
                          onOpen={() => open(f)}
                          className="text-sm font-medium whitespace-normal"
                        >
                          {f.title}
                        </RowOpenButton>
                        <span className="text-foreground/60">
                          {realmName(f.realmId)} · {plural(f.evidenceCount, "record")}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className={cn(tableCell, "font-mono whitespace-normal")}>
                      {f.nodeIds.map(nodeName).join(", ") || "—"}
                    </TableCell>
                    <TableCell className={tableCell}>{CATEGORY_WORD[f.category]}</TableCell>
                    <TableCell className={tableCell}>{CONFIDENCE_WORD[f.confidence]}</TableCell>
                    <TableCell className={tableCell}>
                      <StateMark state={{ tone: STATUS_TONE[f.status], word: STATUS_WORD[f.status] }} />
                    </TableCell>
                    <TableCell className={cn(tableCell, "font-mono text-foreground/60 tabular-nums")}>
                      {ftime(f.lastSeen)}
                    </TableCell>
                    <TableCell className={tableCell}>
                      <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>

          {list.isPending && <Loading label="Loading findings…" shape="rows" lines={4} />}
          {!list.isPending && list.error && (
            <ReadError title="The findings could not be loaded" error={list.error} retry={list} />
          )}
          {!list.isPending &&
            !list.error &&
            rows.length === 0 &&
            (active || q ? (
              <NoMatch
                detail={narrowedBy(query, [
                  params.status !== "active" &&
                    `Status: ${STATUS_FILTERS.find((s) => s.value === params.status)?.label}`,
                  params.severity && `Severity: ${SEVERITY_WORD[params.severity]}`,
                  params.category && `Category: ${CATEGORY_WORD[params.category]}`,
                ])}
                onClear={clear}
              >
                {list.hasNextPage
                  ? "No matching finding in the pages loaded so far. Load older ones below."
                  : "No finding matches."}
              </NoMatch>
            ) : (
              <EmptyState title="Nothing open">
                The agent has found nothing that is open or acknowledged in these realms.
              </EmptyState>
            ))}
        </div>

        <DataPager pager={pager} />
        {list.hasNextPage && (
          <LoadOlder
            what="findings"
            framed
            reading={list.isFetchingNextPage}
            onLoad={() => void list.fetchNextPage()}
          />
        )}
      </Card>
      <FilterSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        facets={facets}
        shown={plural(rows.length, "finding")}
        onClear={active ? clear : undefined}
      />
    </section>
  )
}
