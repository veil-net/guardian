"use client"

import * as React from "react"
import { DownloadIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import {
  accountEntry,
  Actor,
  entryMeta,
  newestFirst,
  OutcomeMark,
  pkiEntry,
  RecordBadge,
  useActivityContext,
} from "@/components/console/manage/activity"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Note,
  Page,
  PageHeader,
  Segmented,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { accountEventsCsvHref, useAccountEvents } from "@/hooks/use-accounts"
import { pkiEventsCsvHref, usePkiEvents } from "@/hooks/use-certificates"
import { useConsole, useRefreshManageRecords } from "@/hooks/use-console"
import { ftime } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"

type RecordFilter = "all" | "accounts" | "certificates"

interface ActivityParams {
  record: RecordFilter
}

const RECORDS: RecordFilter[] = ["all", "accounts", "certificates"]

const parse = (sp: URLSearchParams): ActivityParams => ({ record: RECORDS.find((r) => r === sp.get("record")) ?? "all" })

/** The Activity page on one record or both: what a link to it says. */
export const activityHref = ({ record }: Partial<ActivityParams>) =>
  `/manage/activity${record && record !== "all" ? `?record=${record}` : ""}`

const head = tableHead
const cell = tableCell

/**
 * What was done to accounts and to certificates here, as one record, newest
 * first: the API's two logs, a page at a time, each with its whole record as
 * a CSV. Every change is written before it is made, so a refusal stays on the
 * record as failed. Auditor and up.
 */
export function ManageActivityView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Activity"
      description="Account and certificate events, newest first."
      info={{
        label: "About activity",
        text: "Each change is logged before it is applied, so a rejected change is recorded as failed. CSV exports contain the complete log.",
      }}
    />
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Account and certificate activity is available to the Auditor, Manager and Admin roles."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <Activity />
    </Page>
  )
}

function Activity() {
  const g = useConsole()
  const ctx = useActivityContext()
  const accounts = useAccountEvents(g.can.audit)
  const pki = usePkiEvents(g.can.audit)
  const refresh = useRefreshManageRecords()
  const [params, set] = useAddressParams(parse, activityHref)
  const [query, setQuery] = React.useState("")
  const { record } = params
  const wantAccounts = record !== "certificates"
  const wantPki = record !== "accounts"

  const accountRows = accounts.data ?? []
  const pkiRows = pki.data ?? []
  // Below the oldest entry read of a log with more to read, the other log's
  // entries would sit among ones not read yet: the merged record stops there
  // until Load older brings the next page.
  const edge = (rows: { at: string }[], more: boolean) => (more && rows.length ? rows[rows.length - 1].at : "")
  const cutoff = [wantAccounts ? edge(accountRows, accounts.hasNextPage) : "", wantPki ? edge(pkiRows, pki.hasNextPage) : ""]
    .sort()
    .at(-1)!
  const accountEntries = accountRows.map((e) => accountEntry(e, ctx)).filter((e) => e.at >= cutoff)
  const pkiEntries = pkiRows.map((e) => pkiEntry(e, ctx)).filter((e) => e.at >= cutoff)
  const merged = [...(wantAccounts ? accountEntries : []), ...(wantPki ? pkiEntries : [])].sort(newestFirst)
  const q = query.trim().toLowerCase()
  const rows = merged.filter((e) => !q || `${e.words} ${e.from ?? ""} ${e.record}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, `${record}|${q}`)
  const more = (wantAccounts && accounts.hasNextPage) || (wantPki && pki.hasNextPage)
  const reading = accounts.isFetchingNextPage || pki.isFetchingNextPage
  const readOlder = () => {
    if (wantAccounts && accounts.hasNextPage) void accounts.fetchNextPage()
    if (wantPki && pki.hasNextPage) void pki.fetchNextPage()
  }
  const pending = (wantAccounts && accounts.isPending) || (wantPki && pki.isPending)
  const error = (wantAccounts && accounts.error) || (wantPki && pki.error) || null
  const csv = buttonVariants({ variant: "outline", size: "sm" })

  return (
    <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Actor, action or address" label="Search activity" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Record"
          value={record}
          onValueChange={(r) => set({ record: r })}
          items={[
            { value: "all", label: "All", count: accountEntries.length + pkiEntries.length },
            { value: "accounts", label: "Accounts", count: accountEntries.length },
            { value: "certificates", label: "Certificates", count: pkiEntries.length },
          ]}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {wantAccounts && (
            <a href={accountEventsCsvHref()} download className={csv}>
              <DownloadIcon data-icon="inline-start" />
              Accounts CSV
            </a>
          )}
          {wantPki && (
            <a href={pkiEventsCsvHref()} download className={csv}>
              <DownloadIcon data-icon="inline-start" />
              Certificates CSV
            </a>
          )}
          <TableRefresh refresh={refresh} label="Refresh activity" className="ml-0" />
        </div>
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {/* A phone reads the record as a list; nothing in a line opens but what it names. */}
        <ol aria-label="Activity" className="divide-y md:hidden">
          {pageRows.map((e) => (
            <li key={e.key} className="flex items-start gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm wrap-anywhere">
                  <Actor username={e.actor} ctx={ctx} />: {e.what}
                </span>
                {e.problem && <span className={cn("block text-xs", toneText.bad)}>{e.problem}</span>}
                <span className="block text-xs text-muted-foreground">
                  {e.record} · {entryMeta(e, ctx, { who: false })}
                </span>
              </span>
              <OutcomeMark outcome={e.outcome} className="mt-0.5 shrink-0" />
            </li>
          ))}
        </ol>

        <Table className="min-w-200 max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={cn(head, "w-32")}>Time (UTC)</TableHead>
              <TableHead className={cn(head, "w-40")}>Actor</TableHead>
              <TableHead className={head}>Action</TableHead>
              <TableHead className={cn(head, "w-32")}>Outcome</TableHead>
              <TableHead className={cn(head, "w-32")}>Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${record}|${pager.page}|${pager.size}`}>
            {pageRows.map((e) => (
              <TableRow key={e.key} className="hover:bg-muted/50">
                <TableCell className={cn(cell, "font-mono text-xs text-muted-foreground")}>{ftime(e.at)}</TableCell>
                <TableCell className={cn(cell, "text-sm")}>
                  <Actor username={e.actor} ctx={ctx} />
                </TableCell>
                <TableCell className={cn(cell, "whitespace-normal")}>
                  <span className="flex items-start gap-2">
                    <RecordBadge record={e.record} className="mt-px" />
                    <span className="min-w-0 text-sm wrap-anywhere">
                      {e.what}
                      {e.problem && <span className={cn("block text-xs", toneText.bad)}>{e.problem}</span>}
                    </span>
                  </span>
                </TableCell>
                <TableCell className={cell}>
                  <OutcomeMark outcome={e.outcome} />
                </TableCell>
                <TableCell className={cn(cell, "font-mono text-xs")}>{e.from ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableRows>
        </Table>
        {pending && <Loading label="Loading activity…" lines={5} className="p-4" />}
        {!pending && error && <Note>{error.message}</Note>}
        {!pending && !error && rows.length === 0 && (
          <NoMatch onClear={q || record !== "all" ? () => (setQuery(""), set({ record: "all" })) : undefined}>
            {q || record !== "all" ? "No entry matches." : "No activity recorded."}
          </NoMatch>
        )}
      </div>

      <DataPager pager={pager} />
      {more && (
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-2.5 text-xs text-muted-foreground">
          Older entries are available.
          <Button
            variant="outline"
            size="sm"
            className="ml-auto data-disabled:opacity-50"
            disabled={reading}
            focusableWhenDisabled
            onClick={readOlder}
          >
            {reading && <Spinner data-icon="inline-start" aria-hidden />}
            {reading ? "Loading…" : "Load older"}
          </Button>
        </div>
      )}
    </Card>
  )
}
