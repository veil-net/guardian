"use client"

import * as React from "react"
import { ChevronDownIcon, ChevronRightIcon, DownloadIcon, LockIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useAddressParams } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import {
  dataPanel,
  dataPanelBody,
  FigureStrip,
  Loading,
  Note,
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
import { ago, ftime, short } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"
import { useConsole } from "@/hooks/use-console"
import { renewalsCsvHref, useRefreshRenewalRecord, useRenewalHistory, useRenewals } from "@/hooks/use-renewals"
import type { RenewalRecord } from "@/lib/guardian/types"

type OutcomeFilter = "all" | RenewalRecord["outcome"]

const FILTERS: { value: OutcomeFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "renewed", label: "Renewed" },
  { value: "refused", label: "Refused" },
]

const ALL_REALMS = ""

/** An outcome as a column or a line says it. */
const OUTCOME_WORD: Record<RenewalRecord["outcome"], string> = { renewed: "Renewed", refused: "Refused" }

/** The record's filters, in the address so a link opens them: the outcome, and one realm or every one. */
interface RenewalsParams {
  outcome: OutcomeFilter
  realm: string
}

const parse = (sp: URLSearchParams): RenewalsParams => ({
  outcome: FILTERS.find((f) => f.value === sp.get("outcome"))?.value ?? "all",
  realm: sp.get("realm") ?? ALL_REALMS,
})

const renewalsHref = ({ outcome, realm }: RenewalsParams) => {
  const q = new URLSearchParams()
  if (outcome !== "all") q.set("outcome", outcome)
  if (realm) q.set("realm", realm)
  const s = q.toString()
  return `/protect/renewals${s ? `?${s}` : ""}`
}

const headRow = tableHeadRow
const head = tableHead
const cell = tableCell

interface Row extends RenewalRecord {
  key: string
  node: string
  realm: string
  realmId: string
}

/** One realm's record as the page reads it: its id, and its `useInfiniteQuery`. */
interface RealmLog {
  realmId: string
  read: ReturnType<typeof useRenewalHistory>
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
        description="Every node credential renewal attempt."
        info={{
          label: "About renewals",
          text: "Nodes renew automatically with their bearer token (<nodeId>.<secret>), without a user session. A refused node is not told why; the reason is recorded here.",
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
            <EmptyTitle className="font-semibold">Auditor role required</EmptyTitle>
            <EmptyDescription>
              The renewal record contains refusal reasons and source addresses, and is available to the Auditor, Manager
              and Admin roles. Each node&apos;s last renewal is shown in its details.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Page>
  )
}

/** The last day at a glance: how many renewed, how many were refused, and the latest refusal. */
function RenewalFigures() {
  const g = useConsole()
  const { lastRefusal: refused } = useRenewals(
    g.realms.map((r) => r.id),
    g.can.audit
  )
  const node = refused ? g.nodeById(refused.nodeId) : undefined
  return (
    <FigureStrip
      label="Last 24 hours"
      className="max-sm:[&>*:last-child:nth-child(odd)]:col-span-2 lg:grid-cols-3"
      figures={[
        { key: "renewed", label: "Renewed, 24 h", value: g.renewed24, note: `Valid for ${g.credDays} days each` },
        { key: "refused", label: "Refused, 24 h", value: g.refused24, tone: g.refused24 ? "bad" : "default", note: g.refused24 ? "Reasons are in the record below" : "None refused" },
        {
          key: "latest",
          label: "Latest refusal",
          value: node?.name ?? "—",
          note: refused ? `${refused.reason} · ${ago(refused.at)}` : "None in the last 24 hours",
        },
      ]}
    />
  )
}

/**
 * The whole record, every shown realm's, a page of each at a time. The search
 * is kept here, above the reads, so a realm coming or going keeps it.
 */
function RenewalRecordCard() {
  const g = useConsole()
  const [query, setQuery] = React.useState("")
  return (
    <RealmLogs ids={g.realms.map((r) => r.id)} logs={[]}>
      {(logs) => <RecordCard logs={logs} query={query} setQuery={setQuery} />}
    </RealmLogs>
  )
}

/**
 * Each realm's record, one `useInfiniteQuery` a realm: a component a realm,
 * each asking its one hook, however many realms there are; the last hands
 * them all to `children`.
 */
function RealmLogs({ ids, logs, children }: { ids: string[]; logs: RealmLog[]; children: (logs: RealmLog[]) => React.ReactNode }) {
  if (ids.length === 0) return children(logs)
  const [realmId, ...rest] = ids
  return (
    <RealmLogReader key={realmId} realmId={realmId} rest={rest} logs={logs}>
      {children}
    </RealmLogReader>
  )
}

function RealmLogReader({
  realmId,
  rest,
  logs,
  children,
}: {
  realmId: string
  rest: string[]
  logs: RealmLog[]
  children: (logs: RealmLog[]) => React.ReactNode
}) {
  const read = useRenewalHistory(realmId, {}, true)
  return (
    <RealmLogs ids={rest} logs={[...logs, { realmId, read }]}>
      {children}
    </RealmLogs>
  )
}

function RecordCard({ logs, query, setQuery }: { logs: RealmLog[]; query: string; setQuery: (q: string) => void }) {
  const g = useConsole()
  const refresh = useRefreshRenewalRecord(logs.map((l) => l.realmId))
  const [params, set] = useAddressParams(parse, renewalsHref)
  const realm = g.realms.some((r) => r.id === params.realm) ? params.realm : ALL_REALMS
  const filter = params.outcome
  const q = query.trim().toLowerCase()

  // The realms asked for; below the oldest entry read of one with more to read,
  // another's entries would sit among ones not read yet, so the merged record
  // stops there until Read older brings its next page.
  const wanted = logs.filter((l) => !realm || l.realmId === realm)
  const edge = ({ read }: RealmLog) => (read.hasNextPage && read.data?.length ? read.data[read.data.length - 1].at : "")
  const cutoff = wanted.map(edge).sort().at(-1) ?? ""
  const all: Row[] = wanted
    .flatMap(({ realmId, read }) =>
      (read.data ?? [])
        .filter((r) => r.at >= cutoff)
        .map((r, i) => ({
          ...r,
          key: `${realmId}:${i}`,
          node: g.nodeById(r.nodeId)?.name ?? short(r.nodeId),
          realm: g.realmById(realmId)?.name ?? realmId,
          realmId,
        }))
    )
    .sort((a, b) => b.at.localeCompare(a.at))
  const matching = all.filter((r) => !q || `${r.node} ${r.realm} ${r.reason} ${r.source} ${r.anchor}`.toLowerCase().includes(q))
  const rows = matching.filter((r) => filter === "all" || r.outcome === filter)
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${realm}|${q}`)
  const narrowed = filter !== "all" || realm !== ALL_REALMS || q !== ""

  const more = wanted.some(({ read }) => read.hasNextPage)
  const reading = wanted.some(({ read }) => read.isFetchingNextPage)
  const readOlder = () => {
    for (const { read } of wanted) if (read.hasNextPage) void read.fetchNextPage()
  }
  const pending = wanted.some(({ read }) => read.isPending)
  const error = wanted.find(({ read }) => read.error)?.read.error ?? null
  const one = realm || (g.realms.length === 1 ? g.realms[0].id : "")
  const csv = buttonVariants({ variant: "outline", size: "sm" })

  return (
    <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
      <PanelHeader
        title="Renewal record"
        meta={`${rows.length} entries · newest first`}
        action={
          // The whole record as a file, every outcome: one realm's, or one file a realm.
          one ? (
            <a href={renewalsCsvHref(one)} download className={csv}>
              <DownloadIcon data-icon="inline-start" />
              Export CSV
            </a>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
                <DownloadIcon data-icon="inline-start" />
                Export CSV
                <ChevronDownIcon data-icon="inline-end" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Full record, one file per realm</DropdownMenuLabel>
                  {g.realms.map((r) => (
                    <DropdownMenuItem key={r.id} render={<a href={renewalsCsvHref(r.id)} download />}>
                      {g.realmLabel(r)} <span className="text-muted-foreground">(CSV)</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
      />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Node, reason, source or AnchorID" label="Search renewals" className="sm:w-80" />
        <Segmented
          label="Filter by outcome"
          value={filter}
          onValueChange={(outcome) => set({ outcome })}
          items={FILTERS.map((f) => ({
            ...f,
            count: f.value === "all" ? matching.length : matching.filter((r) => r.outcome === f.value).length,
          }))}
        />
        {g.realms.length > 1 && (
          <NativeSelect size="sm" aria-label="Realm" value={realm} onChange={(e) => set({ realm: e.target.value })}>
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

      <div className={cn("flex-1", dataPanelBody)}>
        {/* A phone gets each renewal as a line to tap, which opens its node. */}
        <ul aria-label="Renewals" className="divide-y md:hidden">
          {pageRows.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                onClick={() => g.openNode(r.nodeId)}
                className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
              >
                <StatusDot tone={r.outcome === "refused" ? "bad" : "ok"} label={OUTCOME_WORD[r.outcome]} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="sr-only">Open </span>
                    <span className="truncate font-medium">{r.node}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{ftime(r.at)}</span>
                  </span>
                  <span className={cn("block truncate text-xs", toneText[r.outcome === "refused" ? "bad" : "muted"])}>
                    {r.outcome === "refused" ? r.reason : OUTCOME_WORD.renewed} · <span className="font-mono">{r.source}</span>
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
                    {OUTCOME_WORD[r.outcome]}
                  </span>
                </TableCell>
                <TableCell className={cn(cell, "text-muted-foreground")}>{r.reason || "—"}</TableCell>
                <TableCell className={cn(cell, "font-mono")}>{r.source}</TableCell>
                <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{short(r.anchor)}</TableCell>
              </TableRow>
            ))}
          </TableRows>
        </Table>
        {pending && <Loading label="Loading renewals…" lines={5} className="p-4" />}
        {!pending && error && <Note>{error.message}</Note>}
        {!pending && !error && rows.length === 0 && (
          <NoMatch
            onClear={
              narrowed
                ? () => {
                    set({ outcome: "all", realm: ALL_REALMS })
                    setQuery("")
                  }
                : undefined
            }
          >
            {narrowed ? "No renewal matches." : "No renewals recorded."}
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
