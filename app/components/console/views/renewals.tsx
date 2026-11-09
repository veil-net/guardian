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
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CompactStrip, HourBars } from "@/components/console/compact-strip"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { RequireCredential } from "@/components/console/first-run"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  dataPanel,
  dataPanelBody,
  linkText,
  Loading,
  Note,
  Page,
  PageHeader,
  rowOpenProps,
  Segmented,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { StateMark } from "@/components/console/protect/vocabulary"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { ago, ftime, short } from "@/lib/guardian/format"
import { useConsole } from "@/hooks/use-console"
import { renewalsCsvHref, useRefreshRenewalRecord, useRenewalHistory, useRenewals } from "@/hooks/use-renewals"
import type { RenewalRecord } from "@/lib/guardian/types"

type OutcomeFilter = "all" | RenewalRecord["outcome"]

const FILTERS: { value: OutcomeFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "renewed", label: "Renewed" },
  { value: "refused", label: "Refused" },
]


/** An outcome as a column or a line says it. */
const OUTCOME_WORD: Record<RenewalRecord["outcome"], string> = { renewed: "Renewed", refused: "Refused" }

/** The record's filters, in the address so a link opens them: the outcome, and one realm or every one. */
interface RenewalsParams {
  outcome: OutcomeFilter
  realm: string
}

/** The address's outcome; the realm is the scope's, every realm kept as none. */
const parse = (sp: URLSearchParams, realm: string): RenewalsParams => ({
  outcome: FILTERS.find((f) => f.value === sp.get("outcome"))?.value ?? "all",
  realm: realm === ALL_REALMS ? "" : realm,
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
  const [params, set] = useScopedParams(parse, renewalsHref)
  return (
    <Page className="flex-1">
      <PageHeader
        title="Renewals"
        scope={g.can.audit && <RealmScope place="page" />}
        description="Every node credential renewal attempt, renewed or refused."
        info={{
          label: "About renewals",
          text: "Nodes renew automatically with their bearer token (<nodeId>.<secret>), without a user session. A refused node is not told why; the reason is recorded here.",
        }}
      >
        {g.can.audit && <ExportRecord realm={params.realm} />}
      </PageHeader>
      {g.can.audit ? (
        <>
          <RenewalFigures onRefused={() => set({ outcome: "refused" })} />
          <RenewalRecordCard params={params} set={set} />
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

/** The whole record as a file, every outcome: the realm's one, or one file a realm. */
function ExportRecord({ realm }: { realm: string }) {
  const g = useConsole()
  const one = realm || (g.realms.length === 1 ? g.realms[0].id : "")
  if (one)
    return (
      <a href={renewalsCsvHref(one)} download className={buttonVariants({ variant: "outline" })}>
        <DownloadIcon data-icon="inline-start" />
        Export CSV
      </a>
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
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

/**
 * The last day in one short strip over the record: how many renewed, how many
 * were refused (with the way to them), the latest refusal, and the day by hour.
 */
function RenewalFigures({ onRefused }: { onRefused: () => void }) {
  const g = useConsole()
  const { lastRefusal: refused } = useRenewals(
    g.realms.map((r) => r.id),
    g.can.audit
  )
  const node = refused ? g.nodeById(refused.nodeId) : undefined
  const hours = g.renewalsByHour
  const peak = hours.reduce((best, h) => (h.renewed > best.renewed ? h : best), hours[0])
  const refusedAt = hours.filter((h) => h.refused > 0).map((h) => h.hour)
  return (
    <CompactStrip
      label="Last 24 hours"
      figures={[
        { key: "renewed", label: "Renewed · 24 h", figure: g.renewed24, note: `${g.credDays} days each` },
        {
          key: "refused",
          label: "Refused · 24 h",
          figure: g.refused24,
          tone: g.refused24 ? "warn" : undefined,
          note: g.refused24 ? undefined : "None refused",
          action: g.refused24 > 0 && (
            <button type="button" onClick={onRefused} className={cn(linkText, "cursor-pointer text-xs font-medium")}>
              Show refused
            </button>
          ),
        },
        {
          key: "latest",
          label: "Latest refusal",
          figure: node?.name ?? "—",
          mono: true,
          note: refused ? `${refused.reason} · ${ago(refused.at)}` : "None in the last 24 hours",
        },
      ]}
    >
      <HourBars
        title="By hour"
        label={`Renewals by hour over the last 24 hours: ${g.renewed24} renewed${peak ? `, peaking at ${peak.renewed} at ${peak.hour}` : ""}; ${
          g.refused24 ? `${g.refused24} refused, at ${refusedAt.join(", ")}` : "none refused"
        }`}
        legend={[
          { key: "renewed", label: "Renewed", tone: "ok" },
          { key: "refused", label: "Refused", tone: "warn" },
        ]}
        slots={hours.map((h) => ({
          key: h.hour,
          parts: [
            { key: "renewed", value: h.renewed, tone: "ok" },
            { key: "refused", value: h.refused, tone: "warn" },
          ],
        }))}
        ticks={[...[0, 6, 12, 18].map((i) => hours[i]?.hour ?? ""), "Now"]}
      />
    </CompactStrip>
  )
}

type SetParams = ReturnType<typeof useScopedParams<RenewalsParams>>[1]

/**
 * The whole record, every shown realm's, a page of each at a time. The search
 * is kept here, above the reads, so a realm coming or going keeps it.
 */
function RenewalRecordCard({ params, set }: { params: RenewalsParams; set: SetParams }) {
  const g = useConsole()
  const [query, setQuery] = React.useState("")
  return (
    <RealmLogs ids={g.realms.map((r) => r.id)} logs={[]}>
      {(logs) => <RecordCard logs={logs} query={query} setQuery={setQuery} params={params} set={set} />}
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

function RecordCard({
  logs,
  query,
  setQuery,
  params,
  set,
}: {
  logs: RealmLog[]
  query: string
  setQuery: (q: string) => void
  params: RenewalsParams
  set: SetParams
}) {
  const g = useConsole()
  const refresh = useRefreshRenewalRecord(logs.map((l) => l.realmId))
  const realm = params.realm
  const filter = params.outcome
  const q = query.trim().toLowerCase()

  // The realms asked for; below the oldest entry read of one with more to read,
  // another's entries would sit among ones not read yet, so the merged record
  // stops there until Load older brings its next page.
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
  // The realm is the scope's, chosen in the top bar: clearing the record's filters leaves it.
  const filtered = filter !== "all" || q !== ""
  const narrowed = filtered || realm !== ""

  const more = wanted.some(({ read }) => read.hasNextPage)
  const reading = wanted.some(({ read }) => read.isFetchingNextPage)
  const readOlder = () => {
    for (const { read } of wanted) if (read.hasNextPage) void read.fetchNextPage()
  }
  const pending = wanted.some(({ read }) => read.isPending)
  const error = wanted.find(({ read }) => read.error)?.read.error ?? null
  const scoped = realm ? g.realmById(realm) : undefined

  return (
    <section aria-label="Renewal record" className="flex min-h-0 flex-1 flex-col">
      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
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
          <span className="text-xs text-muted-foreground">Newest first · {scoped ? g.realmLabel(scoped) : "all realms"}</span>
          <TableRefresh refresh={refresh} label="Refresh renewals" />
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          {/* A phone gets each renewal as a line to tap, which opens its node. */}
          <ul aria-label="Renewals" className="divide-y md:hidden">
            {pageRows.map((r) => (
              <li key={r.key} className={cn(r.outcome === "refused" && "bg-destructive/4")}>
                <button
                  type="button"
                  onClick={() => g.openNode(r.nodeId)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
                >
                  <StatusDot tone={r.outcome === "refused" ? "warn" : "ok"} label={OUTCOME_WORD[r.outcome]} className="size-2" />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="sr-only">Open </span>
                      <span className="truncate font-mono font-medium">{r.node}</span>
                      <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{ftime(r.at)}</span>
                    </span>
                    <span className={cn("block truncate text-xs", r.outcome === "refused" ? "text-foreground" : "text-muted-foreground")}>
                      {r.outcome === "refused" ? r.reason : OUTCOME_WORD.renewed} · {r.realm} · <span className="font-mono">{r.source}</span>
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>

          <Table className="min-w-230 text-xs max-md:hidden">
            <TableHeader>
              <TableRow className={headRow}>
                <TableHead className={cn(head, "w-28")}>When (UTC)</TableHead>
                <TableHead className={cn(head, "w-44")}>Node</TableHead>
                <TableHead className={cn(head, "w-26")}>Outcome</TableHead>
                <TableHead className={head}>Reason</TableHead>
                <TableHead className={cn(head, "w-32")}>Source</TableHead>
                <TableHead className={cn(head, "w-36")}>Presented AnchorID</TableHead>
                <TableHead className={cn(head, "w-6")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${filter}|${realm}|${pager.page}|${pager.size}`}>
              {pageRows.map((r) => {
                const open = rowOpenProps(() => g.openNode(r.nodeId))
                const refusedRow = r.outcome === "refused"
                return (
                  <TableRow key={r.key} {...open} className={cn(open.className, refusedRow ? "bg-destructive/4 hover:bg-destructive/6" : "hover:bg-muted")}>
                    <TableCell className={cn(cell, "font-mono text-foreground/60 tabular-nums")}>{ftime(r.at)}</TableCell>
                    <TableCell className={cell}>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            g.openNode(r.nodeId)
                          }}
                          className="w-fit cursor-pointer truncate font-mono text-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:underline"
                        >
                          {r.node}
                        </button>
                        <span className="text-foreground/60">{r.realm}</span>
                      </span>
                    </TableCell>
                    <TableCell className={cell}>
                      <StateMark state={{ tone: refusedRow ? "warn" : "ok", word: OUTCOME_WORD[r.outcome] }} />
                    </TableCell>
                    <TableCell className={cn(cell, "whitespace-normal", refusedRow ? "text-foreground" : "text-muted-foreground")}>{r.reason || "—"}</TableCell>
                    <TableCell className={cn(cell, "font-mono")}>{r.source}</TableCell>
                    <TableCell className={cn(cell, "font-mono text-foreground/60")} title={r.anchor}>
                      {short(r.anchor)}
                    </TableCell>
                    <TableCell className={cell}>
                      <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>
          {pending && <Loading label="Loading renewals…" lines={5} className="p-4" />}
          {!pending && error && <Note>{error.message}</Note>}
          {!pending && !error && rows.length === 0 && (
            <NoMatch
              onClear={
                filtered
                  ? () => {
                      set({ outcome: "all" })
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
    </section>
  )
}
