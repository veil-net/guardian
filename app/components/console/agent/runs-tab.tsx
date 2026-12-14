"use client"

import * as React from "react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { spanWords } from "@/components/console/agent/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, TableRefresh } from "@/components/console/data-toolbar"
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
import { EmptyState, ReadError, retryAll } from "@/components/console/states"
import { useAgentRuns, useRefreshRuns } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { TASK_WORD } from "@/lib/guardian/agent-clients"
import type { ApiAgentRun } from "@/lib/guardian/api-types"
import { ftime, listWords, ms, plural } from "@/lib/guardian/format"
import { mergedRecord } from "@/lib/query"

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
 * The person's own runs, both tasks', newest first: when each checked in,
 * what it covered and examined, what it wrote and said; and where a check-in
 * was missed, a line saying so.
 */
export function RunsTab() {
  const g = useConsole()
  const hunt = useAgentRuns("hunt")
  const quantum = useAgentRuns("quantum-safety")
  const refresh = useRefreshRuns()
  const reads = [hunt, quantum]
  const record = mergedRecord(reads)

  const lines = React.useMemo(() => {
    const runs = reads
      .flatMap((r) => r.data ?? [])
      .filter((r) => r.at >= record.cutoff)
      .sort((a, b) => b.at.localeCompare(a.at))
    const out: Line[] = []
    runs.forEach((run) => {
      out.push({ kind: "run", run })
      // The run before is looked for in all of its task's loaded runs: the other task's log may stop sooner.
      if (run.gapBefore) {
        const own = (run.task === "hunt" ? hunt : quantum).data ?? []
        const before = own.find((r) => r.at < run.at)
        out.push({ kind: "gap", key: `gap-${run.id}`, from: before?.at ?? null, to: run.at })
      }
    })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hunt.data, quantum.data, record.cutoff])

  const { pageRows, pager } = usePager(lines, 20)
  const realmNames = (ids: string[]) => listWords(ids.map((id) => g.realmById(id)?.name ?? id))
  const covered = (r: ApiAgentRun) =>
    r.task === "hunt" ? spanWords(r.from, r.to) : `Inventory, ${r.realms.length ? realmNames(r.realms) : "all realms"}`

  return (
    <section aria-label="Runs" className="flex min-h-0 flex-1 flex-col">
      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <span className="text-xs text-muted-foreground">Your agent&apos;s check-ins, newest first</span>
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
                    <span className="font-medium">{TASK_WORD[l.run.task]}</span>
                    <span className="ml-auto font-mono text-xs text-foreground/60 tabular-nums">{ftime(l.run.at)}</span>
                  </span>
                  <span className="text-xs text-foreground/60">
                    {covered(l.run)} · {l.run.recordsExamined.toLocaleString("en")} examined · {l.run.findingsWritten}{" "}
                    written
                  </span>
                  <span className="text-sm">{l.run.summary}</span>
                </li>
              )
            )}
          </ul>
          <Table className="min-w-230 text-xs max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={cn(tableHead, "w-28")}>Checked in (UTC)</TableHead>
                <TableHead className={cn(tableHead, "w-48")}>Task</TableHead>
                <TableHead className={cn(tableHead, "w-40")}>Covered</TableHead>
                <TableHead className={cn(tableHead, "w-24 text-right")}>Records</TableHead>
                <TableHead className={cn(tableHead, "w-20 text-right")}>Findings</TableHead>
                <TableHead className={tableHead}>Summary</TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${pager.page}|${pager.size}`}>
              {pageRows.map((l) =>
                l.kind === "gap" ? (
                  <TableRow key={l.key} className="bg-destructive/4 hover:bg-destructive/6">
                    <TableCell className={cn(tableCell, "font-mono text-foreground/60")}>—</TableCell>
                    <TableCell className={tableCell} colSpan={5}>
                      {gapWords(l)}
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow key={l.run.id} className="hover:bg-transparent">
                    <TableCell className={cn(tableCell, "font-mono text-foreground/60 tabular-nums")}>
                      {ftime(l.run.at)}
                    </TableCell>
                    <TableCell className={tableCell}>{TASK_WORD[l.run.task]}</TableCell>
                    <TableCell className={cn(tableCell, "whitespace-normal")}>{covered(l.run)}</TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                      {l.run.recordsExamined.toLocaleString("en")}
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                      {l.run.findingsWritten}
                    </TableCell>
                    <TableCell className={cn(tableCell, "whitespace-normal")}>{l.run.summary}</TableCell>
                  </TableRow>
                )
              )}
            </TableRows>
          </Table>
          {record.pending && <Loading label="Loading runs…" shape="rows" lines={4} />}
          {!record.pending && record.error && (
            <ReadError title="The runs could not be loaded" error={record.error} retry={retryAll(reads)} />
          )}
          {!record.pending && !record.error && lines.length === 0 && (
            <EmptyState title="No runs yet">
              Each run of your agent checks in here as it finishes. Setup&apos;s step 4 has your AI schedule it.
            </EmptyState>
          )}
        </div>
        <DataPager pager={pager} />
        {record.more && <LoadOlder what="runs" framed reading={record.reading} onLoad={record.readOlder} />}
      </Card>
    </section>
  )
}
