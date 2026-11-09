"use client"

import * as React from "react"
import { DownloadIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { Facets, FilterChip, FiltersButton, FilterSheet, type Facet } from "@/components/console/facets"
import {
  accountEntry,
  ActivityTable,
  controlEntry,
  newestFirst,
  pkiEntry,
  useActivityContext,
  type ActivityEntry,
  type RecordKind,
} from "@/components/console/manage/activity"
import { personName } from "@/components/console/manage/vocabulary"
import { dataPanel, dataPanelBody, filterRail, Loading, Page, PageHeader, StatusDot } from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { accountEventsCsvHref, useAccountEvents } from "@/hooks/use-accounts"
import { pkiEventsCsvHref, usePkiEvents } from "@/hooks/use-certificates"
import { useConsole, useRefreshManageRecords } from "@/hooks/use-console"
import { controlEventsCsvHref, useControlEvents } from "@/hooks/use-control"
import { plural } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"
import { ALL_REALMS } from "@/stores/scope"
import { ReadError, retryAll } from "@/components/console/states"

type RecordFilter = "accounts" | "certificates" | "control"

const RECORDS: { value: RecordFilter; words: string; kind: RecordKind }[] = [
  { value: "accounts", words: "Accounts", kind: "Account" },
  { value: "certificates", words: "Certificates", kind: "Certificate" },
  { value: "control", words: "Control", kind: "Control" },
]

/** How a line ended, as the outcome facet lists it. */
const OUTCOMES: { words: string; tone: Tone }[] = [
  { words: "Done", tone: "ok" },
  { words: "Failed", tone: "bad" },
  { words: "Refused", tone: "warn" },
  { words: "Not confirmed", tone: "muted" },
]

/** The actor facet's value for what guardian did itself. */
const GUARDIAN = "guardian"

/**
 * What a link to Activity says: the records, outcomes and actors it is
 * narrowed to, each a comma-separated list (none is every one), and the realm
 * the control record reads, the scope's.
 */
interface ActivityParams {
  record: RecordFilter[]
  outcome: string[]
  actor: string[]
  realm: string
}

const listOf = (sp: URLSearchParams, key: string) => (sp.get(key) ?? "").split(",").filter(Boolean)

const parse = (sp: URLSearchParams, realm: string): ActivityParams => ({
  record: listOf(sp, "record").filter((r): r is RecordFilter => RECORDS.some((x) => x.value === r)),
  outcome: listOf(sp, "outcome").filter((o) => OUTCOMES.some((x) => x.words === o)),
  actor: listOf(sp, "actor"),
  realm: realm === ALL_REALMS ? "" : realm,
})

/** The Activity page with these choices. */
export function activityHref({ record = [], outcome = [], actor = [], realm = "" }: Partial<ActivityParams>) {
  const q = new URLSearchParams()
  if (record.length) q.set("record", record.join(","))
  if (outcome.length) q.set("outcome", outcome.join(","))
  if (actor.length) q.set("actor", actor.join(","))
  if (realm) q.set("realm", realm)
  // Commas read as commas in a link a person copies.
  const s = q.toString().replaceAll("%2C", ",")
  return `/manage/activity${s ? `?${s}` : ""}`
}

/**
 * What was done here as one record, newest first: accounts and certificates
 * (deployment-wide) and each realm's control record (the realm scope's), the
 * API's logs a page at a time, each with its whole record as a CSV, narrowed
 * by the facets beside it. Every change is written before it is made, so a
 * refusal stays on the record as failed. Auditor and up.
 */
export function ManageActivityView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Activity"
      scope={g.can.audit && <RealmScope place="page" />}
      description="Account, control and certificate events, newest first."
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
        text="Account, control and certificate activity is available to the Auditor, Manager and Admin roles."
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
  const [params, set] = useScopedParams(parse, activityHref)
  const realmIds = params.realm ? [params.realm] : g.realms.map((r) => r.id)
  return (
    <ControlLogs ids={realmIds} logs={[]}>
      {(logs) => <Record logs={logs} params={params} set={set} />}
    </ControlLogs>
  )
}

/** One realm's control record as the page reads it: its id, and its `useInfiniteQuery`. */
interface ControlLog {
  realmId: string
  read: ReturnType<typeof useControlEvents>
}

/**
 * Each realm's control record, one `useInfiniteQuery` a realm: a component a
 * realm, each asking its one hook, however many realms the scope holds; the
 * last hands them all to `children`.
 */
function ControlLogs({ ids, logs, children }: { ids: string[]; logs: ControlLog[]; children: (logs: ControlLog[]) => React.ReactNode }) {
  if (ids.length === 0) return children(logs)
  const [realmId, ...rest] = ids
  return (
    <ControlLogReader key={realmId} realmId={realmId} rest={rest} logs={logs}>
      {children}
    </ControlLogReader>
  )
}

function ControlLogReader({
  realmId,
  rest,
  logs,
  children,
}: {
  realmId: string
  rest: string[]
  logs: ControlLog[]
  children: (logs: ControlLog[]) => React.ReactNode
}) {
  const g = useConsole()
  const read = useControlEvents(realmId, g.can.audit)
  return (
    <ControlLogs ids={rest} logs={[...logs, { realmId, read }]}>
      {children}
    </ControlLogs>
  )
}

type SetParams = ReturnType<typeof useScopedParams<ActivityParams>>[1]

function Record({ logs, params, set }: { logs: ControlLog[]; params: ActivityParams; set: SetParams }) {
  const g = useConsole()
  const ctx = useActivityContext()
  const accounts = useAccountEvents(g.can.audit)
  const pki = usePkiEvents(g.can.audit)
  const refresh = useRefreshManageRecords(logs.map((l) => l.realmId))
  const [query, setQuery] = React.useState("")
  const [filtersOpen, setFiltersOpen] = React.useState(false)

  // Every log read, as one: each log's lines down to the oldest entry read of
  // any log with more to read, since below it another log's entries would sit
  // among ones not read yet; Load older brings the next page of each.
  const reads = [
    { kind: "accounts" as const, read: accounts },
    { kind: "certificates" as const, read: pki },
    ...logs.map((l) => ({ kind: "control" as const, read: l.read })),
  ]
  const edge = (rows: { at: string }[] | undefined, more: boolean) => (more && rows?.length ? rows[rows.length - 1].at : "")
  const cutoff = reads.map(({ read }) => edge(read.data, read.hasNextPage)).sort().at(-1) ?? ""
  const entries: (ActivityEntry & { kind: RecordFilter; actorKey: string })[] = [
    ...(accounts.data ?? []).map((e) => ({ ...accountEntry(e, ctx), kind: "accounts" as const })),
    ...(pki.data ?? []).map((e) => ({ ...pkiEntry(e, ctx), kind: "certificates" as const })),
    ...logs.flatMap(({ realmId, read }) => (read.data ?? []).map((e) => ({ ...controlEntry(e, realmId, ctx), kind: "control" as const }))),
  ]
    .filter((e) => e.at >= cutoff)
    .map((e) => ({ ...e, actorKey: e.actor ?? GUARDIAN }))
    .sort(newestFirst)

  const q = query.trim().toLowerCase()
  const tests = {
    search: (e: (typeof entries)[number]) => !q || `${e.words} ${e.from ?? ""} ${e.record}`.toLowerCase().includes(q),
    record: (e: (typeof entries)[number]) => !params.record.length || params.record.includes(e.kind),
    outcome: (e: (typeof entries)[number]) => !params.outcome.length || params.outcome.includes(e.outcome.word),
    actor: (e: (typeof entries)[number]) => !params.actor.length || params.actor.includes(e.actorKey),
  }
  type TestId = keyof typeof tests
  // Each facet's counts are what choosing it would leave, given the others.
  const allBut = (skip: TestId | null) => (e: (typeof entries)[number]) => (Object.keys(tests) as TestId[]).every((k) => k === skip || tests[k](e))
  const pool = (skip: TestId) => entries.filter(allBut(skip))
  const rows = entries.filter(allBut(null))
  const filterKey = [params.record, params.outcome, params.actor, params.realm].join("|")
  const { pageRows, pager } = usePager(rows, 20, `${filterKey}|${q}`)

  // From the address as it is now, so two quick ticks both count.
  const toggler = (id: "record" | "outcome" | "actor") => (value: string, on: boolean) =>
    set((now) => {
      const chosen: string[] = now[id]
      return { [id]: on ? [...chosen.filter((x) => x !== value), value] : chosen.filter((x) => x !== value) } as Partial<ActivityParams>
    })
  // A record's whole CSV, where the record is in view: every record, or those chosen.
  const shows = (r: RecordFilter) => !params.record.length || params.record.includes(r)
  const actors = [...new Set(entries.map((e) => e.actorKey))]
    .map((key) => {
      const a = key === GUARDIAN ? undefined : ctx.person(key)
      return { key, words: a ? personName(a) : key }
    })
    .sort((x, y) => Number(x.key === GUARDIAN) - Number(y.key === GUARDIAN) || x.words.localeCompare(y.words))
  const csv = (href: string, label: string) => (
    <a
      href={href}
      download
      aria-label={label}
      className="inline-flex h-6 shrink-0 items-center gap-1 px-1 text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
    >
      <DownloadIcon aria-hidden className="size-3.5" />
      CSV
    </a>
  )
  const scoped = params.realm ? g.realmById(params.realm) : undefined

  const facets: Facet[] = [
    {
      id: "record",
      title: "Record",
      options: RECORDS.map((r) => ({
        value: r.value,
        words: r.words,
        count: pool("record").filter((e) => e.kind === r.value).length,
        after: shows(r.value) && r.value !== "control" ? csv(r.value === "accounts" ? accountEventsCsvHref() : pkiEventsCsvHref(), `${r.words} CSV`) : undefined,
      })),
      chosen: params.record,
      toggle: toggler("record"),
      foot: logs.length > 0 && shows("control") && (
        <div className="flex flex-col gap-1 pt-1 pl-6.5 text-xs">
          <span className="text-muted-foreground">Control CSV, one per realm</span>
          <span className="flex flex-wrap gap-x-2.5 gap-y-1">
            {logs.map(({ realmId }) => {
              const r = g.realmById(realmId)
              const name = r?.name ?? realmId
              return (
                <a
                  key={realmId}
                  href={controlEventsCsvHref(realmId)}
                  download
                  aria-label={`${name} control CSV`}
                  className="font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
                >
                  {name}
                </a>
              )
            })}
          </span>
        </div>
      ),
    },
    {
      id: "outcome",
      title: "Outcome",
      options: OUTCOMES.map((o) => ({
        value: o.words,
        words: o.words,
        mark: <StatusDot tone={o.tone} className="size-2" />,
        count: pool("outcome").filter((e) => e.outcome.word === o.words).length,
      })),
      chosen: params.outcome,
      toggle: toggler("outcome"),
    },
    {
      id: "actor",
      title: "Actor",
      options: actors.map((a) => ({ value: a.key, words: a.words, count: pool("actor").filter((e) => e.actorKey === a.key).length })),
      chosen: params.actor,
      toggle: toggler("actor"),
    },
  ]
  const chips = facets
    .filter((f) => f.chosen.length)
    .map((f) => ({
      id: f.id,
      title: f.title,
      words: f.options.filter((o) => f.chosen.includes(o.value)).map((o) => o.words),
      clear: () => set({ [f.id]: [] } as Partial<ActivityParams>),
    }))
  // The realm is the scope's, chosen in the top bar: clearing the record's filters leaves it.
  const narrowed = q !== "" || chips.length > 0
  const clear = () => {
    setQuery("")
    set({ record: [], outcome: [], actor: [] })
  }

  const more = reads.some(({ read }) => read.hasNextPage)
  const reading = reads.some(({ read }) => read.isFetchingNextPage)
  const readOlder = () => {
    for (const { read } of reads) if (read.hasNextPage) void read.fetchNextPage()
  }
  const pending = reads.some(({ read }) => read.isPending)
  const error = reads.find(({ read }) => read.error)?.read.error ?? null

  return (
    <div className="grid min-h-0 flex-1 items-start gap-4 lg:grid-cols-[14.5rem_minmax(0,1fr)]">
      <aside aria-label="Filters" className={cn("flex flex-col gap-3 max-lg:hidden", filterRail)}>
        <p className="text-xs/relaxed text-muted-foreground">
          Accounts and certificates are deployment-wide. Control follows the realm scope:{" "}
          <b className="font-semibold text-foreground">{scoped ? g.realmLabel(scoped) : "All realms"}</b>.
        </p>
        <Facets facets={facets} />
      </aside>

      <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <FiltersButton active={chips.length} open={filtersOpen} onOpen={() => setFiltersOpen(true)} />
          <TableSearch value={query} onChange={setQuery} placeholder="Actor, action or address" label="Search activity" />
          {chips.map((c) => (
            <FilterChip key={c.id} title={c.title} words={c.words} onClear={c.clear} />
          ))}
          {chips.length > 0 && rows.length > 0 && (
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear filters
            </Button>
          )}
          {/* Below lg the facets, and the files beside them, are in the sheet: the records' files stay at hand. */}
          <span className="flex flex-wrap items-center gap-2 lg:hidden">
            {shows("accounts") && (
              <a href={accountEventsCsvHref()} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                <DownloadIcon data-icon="inline-start" />
                Accounts CSV
              </a>
            )}
            {shows("certificates") && (
              <a href={pkiEventsCsvHref()} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                <DownloadIcon data-icon="inline-start" />
                Certificates CSV
              </a>
            )}
          </span>
          <TableRefresh refresh={refresh} label="Refresh activity" />
        </DataToolbar>

        <FilterSheet
          open={filtersOpen}
          onOpenChange={setFiltersOpen}
          facets={facets}
          shown={plural(rows.length, "entry", "entries")}
          onClear={chips.length > 0 ? clear : undefined}
        />

        <div className={cn("flex-1", dataPanelBody)}>
          <ActivityTable entries={pageRows} ctx={ctx} label="Activity" wide animateKey={`${filterKey}|${pager.page}|${pager.size}`} />
          {pending && <Loading label="Loading activity…" shape="rows" lines={5} />}
          {!pending && error && <ReadError title="Activity could not be loaded" error={error} retry={retryAll(reads.map(({ read }) => read))} />}
          {!pending && !error && rows.length === 0 && (
            <NoMatch onClear={narrowed ? clear : undefined}>{narrowed ? "No entry matches." : "No activity recorded."}</NoMatch>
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
    </div>
  )
}
