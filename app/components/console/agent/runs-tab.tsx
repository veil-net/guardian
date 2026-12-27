"use client"

import * as React from "react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { spanWords } from "@/components/console/agent/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  LoadOlder,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { Button } from "@/components/ui/button"
import { useAgentRuns, useRefreshRuns } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import type { AgentTask, ApiAgentRun } from "@/lib/guardian/api-types"
import { ftime, listWords, ms, plural } from "@/lib/guardian/format"
import { XIcon } from "lucide-react"

/** A run, or the gap before one where a check-in was missed. */
type Line = { kind: "run"; run: ApiAgentRun } | { kind: "gap"; key: string; from: string | null; to: string }

/** The time between, said: "45 minutes", "3 hours", "4 days". */
function span(from: string, to: string) {
  const m = Math.round((ms(to) - ms(from)) / 60_000)
  if (m < 120) return plural(m, "minute")
  const h = Math.round(m / 60)
  return h < 48 ? plural(h, "hour") : plural(Math.round(h / 24), "day")
}

/** A missed check-in, said: how long, from when to when; or, its last run not loaded, only that it was missed. */
const gapWords = (l: Extract<Line, { kind: "gap" }>) =>
  l.from
    ? `No check-in for ${span(l.from, l.to)}, ${spanWords(l.from, l.to)}.`
    : "A check-in was missed before this run."

/**
 * The active product's own runs (`hunt` for Defence, `quantum-safety` for
 * Discovery), newest first: when each checked in, what it covered and
 * examined, what it wrote and said; and where a check-in was missed, a line
 * saying so.
 */
export function RunsTab({ task }: { task: AgentTask }) {
  const g = useConsole()
  const runsQuery = useAgentRuns(task)
  const refresh = useRefreshRuns(task)
  const [query, setQuery] = React.useState("")
  const needle = query.trim().toLowerCase()
  const isHunt = task === "hunt"

  const allRuns = React.useMemo(
    () => [...(runsQuery.data ?? [])].sort((a, b) => b.at.localeCompare(a.at)),
    [runsQuery.data]
  )
  const realmNames = (ids: string[]) => listWords(ids.map((id) => g.realmById(id)?.name ?? id))
  const covered = (r: ApiAgentRun) =>
    r.task === "hunt" ? spanWords(r.from, r.to) : `Inventory, ${r.realms.length ? realmNames(r.realms) : "all realms"}`

  const lines = React.useMemo(() => {
    const out: Line[] = []
    allRuns.forEach((run, i) => {
      const cov = covered(run)
      if (needle && !`${run.summary} ${cov} ${ftime(run.at)}`.toLowerCase().includes(needle)) return
      out.push({ kind: "run", run })
      if (run.gapBefore && !needle) {
        const before = allRuns[i + 1]
        out.push({ kind: "gap", key: `gap-${run.id}`, from: before?.at ?? null, to: run.at })
      }
    })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allRuns, needle, g.realms])

  const { pageRows, pager } = usePager(lines, 20, `${task}|${needle}`)
  const hasMore = !!runsQuery.hasNextPage
  const pending = runsQuery.isPending
  const error = runsQuery.error

  return (
    <section aria-label="Runs" className="flex min-h-0 flex-1 flex-col">
      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch
            value={query}
            onChange={setQuery}
            placeholder={isHunt ? "Summary, window or time" : "Summary, realm or time"}
            label="Search runs"
          />
          {needle && (
            <Button variant="ghost" size="sm" onClick={() => setQuery("")}>
              <XIcon /> Clear filters
            </Button>
          )}
          <TableRefresh refresh={refresh} label="Refresh runs" />
        </DataToolbar>
        {/* Nothing in a run opens: the body itself takes focus, so a keyboard can scroll it. */}
        <div
          tabIndex={0}
          className={cn(
            "flex-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
            dataPanelBody
          )}
        >
          <ul aria-label="Runs" className="divide-y md:hidden">
            {pageRows.map((l) =>
              l.kind === "gap" ? (
                <li key={l.key} className="bg-destructive/4 px-4 py-2.5 text-xs">
                  {gapWords(l)}
                </li>
              ) : (
                <li key={l.run.id} className="flex flex-col gap-0.5 px-4 py-2.5">
                  <span className="flex items-baseline gap-2">
                    <span className="font-mono text-xs text-foreground/60 tabular-nums">{ftime(l.run.at)}</span>
                    <span className="ml-auto text-xs text-foreground/60">{covered(l.run)}</span>
                  </span>
                  <span className="text-xs text-foreground/60">
                    {l.run.recordsExamined.toLocaleString("en")} examined
                    {isHunt ? ` · ${l.run.findingsWritten} written` : ""}
                  </span>
                  <span className="text-sm">{l.run.summary}</span>
                </li>
              )
            )}
          </ul>
          <Table className="min-w-200 text-xs max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={cn(tableHead, "w-32")}>Checked in (UTC)</TableHead>
                <TableHead className={cn(tableHead, "w-48")}>Covered</TableHead>
                <TableHead className={cn(tableHead, "w-24 text-right")}>Records</TableHead>
                {isHunt && <TableHead className={cn(tableHead, "w-20 text-right")}>Findings</TableHead>}
                <TableHead className={tableHead}>Summary</TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${task}|${pager.page}|${pager.size}`}>
              {pageRows.map((l) =>
                l.kind === "gap" ? (
                  <TableRow key={l.key} className="bg-destructive/4 hover:bg-destructive/6">
                    <TableCell className={cn(tableCell, "font-mono text-foreground/60")}>—</TableCell>
                    <TableCell className={tableCell} colSpan={isHunt ? 4 : 3}>
                      {gapWords(l)}
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow key={l.run.id} className="hover:bg-transparent">
                    <TableCell className={cn(tableCell, "font-mono text-foreground/60 tabular-nums")}>
                      {ftime(l.run.at)}
                    </TableCell>
                    <TableCell className={cn(tableCell, "whitespace-normal")}>{covered(l.run)}</TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                      {l.run.recordsExamined.toLocaleString("en")}
                    </TableCell>
                    {isHunt && (
                      <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                        {l.run.findingsWritten}
                      </TableCell>
                    )}
                    <TableCell className={cn(tableCell, "whitespace-normal")}>{l.run.summary}</TableCell>
                  </TableRow>
                )
              )}
            </TableRows>
          </Table>
          {pending && <Loading label="Loading runs…" shape="rows" lines={4} />}
          {!pending && error && (
            <ReadError title="The runs could not be loaded" error={error} retry={runsQuery} />
          )}
          {!pending && !error && lines.length === 0 && (
            allRuns.length === 0 ? (
              <EmptyState title="No runs yet">
                Each run checks in here as it finishes. Setup&apos;s step 4 has your AI schedule it.
              </EmptyState>
            ) : (
              <NoMatch onClear={() => setQuery("")}>No runs match.</NoMatch>
            )
          )}
        </div>
        <DataPager pager={pager} />
        {hasMore && (
          <LoadOlder
            what="runs"
            framed
            reading={runsQuery.isFetchingNextPage}
            onLoad={() => void runsQuery.fetchNextPage()}
          />
        )}
      </Card>
    </section>
  )
}
