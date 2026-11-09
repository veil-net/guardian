"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  everyWords,
  lastRun,
  nextRun,
  Overdue,
  RunTestsButton,
  scheduleWords,
  TestDeadlineEdit,
  TestOwnerEdit,
} from "@/components/console/audit/test-controls"
import { TestSheet } from "@/components/console/audit/test-sheet"
import {
  AREA_WORD,
  FRAMEWORK_IDS,
  frameworkWord,
  Mark,
  requirementsOf,
  testOrder,
  testSaid,
  testsHref,
  type TestFilter,
  type TestsParams,
} from "@/components/console/audit/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import { collapse } from "@/components/console/motion"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Page,
  PageHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { useAuditCatalogue, useAuditTests, useRefreshAuditTests } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuditTest, ApiCatalogue } from "@/lib/guardian/api-types"
import { fdate, ftime, plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

const FILTERS: { value: TestFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "failing", label: "Failing" },
  { value: "attention", label: "Needs attention" },
  { value: "passing", label: "Passing" },
]

const parse = (sp: URLSearchParams): TestsParams => ({
  status: FILTERS.find((f) => f.value === sp.get("status"))?.value ?? "all",
  framework: FRAMEWORK_IDS.find((f) => f === sp.get("framework")) ?? "",
  test: sp.get("test") ?? "",
})

const head = tableHead
const cell = tableCell

/**
 * Guardian's tests of its own records, a fitted table: each one's status as
 * its dot and word, the requirements it maps, where it is remediated, what it
 * found, since when, and who answers for it by when (an admin's, in place).
 * A manager runs them now. Each row opens the test. On a phone, the tests in
 * their status's group, passing folded away. Auditor and up.
 */
export function AuditTestsView() {
  const g = useConsole()
  const tests = useAuditTests(g.can.audit)
  const all = Object.values(tests.data ?? {})
  const schedule = nextRun(all)
  const ran = lastRun(all)
  // When they last ran and run next, as the API schedules them: in the header, and a phone's toolbar.
  const runs = schedule && `${ran ? `Last run ${ftime(ran)} UTC` : "Not run yet"} · ${scheduleWords(schedule)}`
  const header = (
    <PageHeader
      title="Tests"
      description="Automated checks of guardian's own records, mapped to framework requirements."
      info={{
        label: "About audit tests",
        text: `Tests run ${schedule ? everyWords(schedule.everySeconds) : "on a schedule"} and on demand by a manager. A source that cannot be read is marked Needs attention, never Passing. A passing test does not mean a requirement is met; that determination is the auditor's.`,
      }}
    >
      {g.can.audit && runs && <span className="text-xs text-muted-foreground tabular-nums max-md:hidden">{runs}</span>}
      <RunTestsButton />
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Audit test results are available to the Auditor, Manager and Admin roles."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <ProductPages product="audit" />
      <Tests runs={runs} />
    </Page>
  )
}

/** Whether a test bears on a framework's requirements: every test, with none chosen. */
const inFramework = (catalogue: ApiCatalogue | undefined, t: ApiAuditTest, framework: string) =>
  !framework || requirementsOf(catalogue, t.id).some((r) => r.framework.id === framework)

function Tests({ runs }: { runs: string | null }) {
  const g = useConsole()
  const tests = useAuditTests(g.can.audit)
  const catalogue = useAuditCatalogue(g.can.audit)
  const refresh = useRefreshAuditTests()
  const [params, set] = useAddressParams(parse, testsHref)
  const [query, setQuery] = React.useState("")
  const { status, framework } = params

  const all = Object.values(tests.data ?? {}).sort((a, b) => testOrder(a) - testOrder(b) || a.title.localeCompare(b.title))
  const ofFramework = all.filter((t) => inFramework(catalogue.data, t, framework))
  const q = query.trim().toLowerCase()
  const rows = ofFramework
    .filter((t) => status === "all" || t.status === status)
    .filter(
      (t) =>
        !q ||
        `${t.title} ${AREA_WORD[t.area]} ${t.owner ?? ""} ${requirementsOf(catalogue.data, t.id)
          .map((r) => r.control.id)
          .join(" ")}`
          .toLowerCase()
          .includes(q)
    )
  const { pageRows, pager } = usePager(rows, 20, `${status}|${framework}|${q}`)
  const narrowed = status !== "all" || framework !== "" || q !== ""
  const clear = () => {
    set({ status: "all", framework: "" })
    setQuery("")
  }
  const open = (id: string) => set({ test: id })

  return (
    <>
      <Card className={cn("gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Test, requirement or owner" label="Search tests" />
          {/* A phone's groups say the statuses with their counts; the filter is a wide screen's. */}
          <Segmented
            className="max-w-full overflow-x-auto max-md:hidden"
            label="Filter tests"
            value={status}
            onValueChange={(s) => set({ status: s })}
            items={FILTERS.map((f) => ({
              value: f.value,
              label: f.label,
              count: ofFramework.filter((t) => f.value === "all" || t.status === f.value).length,
            }))}
          />
          <NativeSelect
            size="sm"
            aria-label="Framework"
            className="max-sm:w-full"
            value={framework}
            onChange={(e) => set({ framework: e.target.value })}
          >
            <NativeSelectOption value="">All frameworks</NativeSelectOption>
            {FRAMEWORK_IDS.map((f) => (
              <NativeSelectOption key={f} value={f}>
                {frameworkWord(f)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums md:hidden">{runs}</span>
          <TableRefresh refresh={refresh} label="Refresh tests" className="max-md:ml-0" />
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          {!tests.isPending && <PhoneGroups rows={rows} onOpen={open} />}

          <Table className="min-w-250 text-sm max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={cn(head, "w-36")}>Status</TableHead>
                <TableHead className={head}>Test</TableHead>
                <TableHead className={cn(head, "w-22")}>Area</TableHead>
                <TableHead className={cn(head, "w-22 text-right")}>Exceptions</TableHead>
                <TableHead className={cn(head, "w-26")}>Since</TableHead>
                <TableHead className={cn(head, "w-44")}>Owner</TableHead>
                <TableHead className={cn(head, "w-36")}>
                  <span className="inline-flex items-center gap-1.5">
                    Deadline
                    <InfoTip label="About deadlines">Days a test may stay failing or needing attention before it is overdue.</InfoTip>
                  </span>
                </TableHead>
                <TableHead className={cn(head, "w-8")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${status}|${framework}|${pager.page}|${pager.size}`}>
              {pageRows.map((t) => {
                const row = rowOpenProps(() => open(t.id))
                return (
                  <TableRow key={t.id} {...row} className={cn(row.className, "hover:bg-muted")} aria-label={t.title}>
                    <TableCell className={cell}>
                      <Mark said={testSaid(t.status)} />
                    </TableCell>
                    <TableCell className={cn(cell, "whitespace-normal")}>
                      <RowOpenButton name={t.title} onOpen={() => open(t.id)} className="block font-medium whitespace-normal">
                        {t.title}
                      </RowOpenButton>
                      <Maps test={t} catalogue={catalogue.data} framework={framework} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-foreground/60")}>{AREA_WORD[t.area]}</TableCell>
                    <TableCell className={cn(cell, "text-right font-mono text-xs tabular-nums")}>
                      <span className={cn(!t.found && "text-muted-foreground")}>{t.found}</span>
                      <span className="text-muted-foreground"> of {t.total}</span>
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs text-foreground/60 tabular-nums")}>{t.since ? fdate(t.since) : "—"}</TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      <TestOwnerEdit test={t} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-xs")}>
                      <TestDeadlineEdit test={t} stack />
                    </TableCell>
                    <TableCell className={cell}>
                      <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground transition-transform group-hover/row:translate-x-0.5" />
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>
          {tests.isPending && <Loading label="Loading tests…" shape="rows" lines={5} />}
          {!tests.isPending && tests.error && <ReadError title="Tests could not be loaded" error={tests.error} retry={tests} />}
          {!tests.isPending && !tests.error && rows.length === 0 && (
            <NoMatch onClear={narrowed ? clear : undefined}>{narrowed ? "No tests match." : "No tests have run."}</NoMatch>
          )}
        </div>
        <DataPager pager={pager} className="max-md:hidden" />
        <p className="border-t px-4 py-3 text-xs text-muted-foreground tabular-nums md:hidden">{plural(rows.length, "test")}</p>
      </Card>
      <TestSheet open={params.test || null} onClose={() => set({ test: "" })} />
    </>
  )
}

/** The requirements a test maps: one framework's by id, or how many in how many frameworks, each named in its title. */
function Maps({ test, catalogue, framework }: { test: ApiAuditTest; catalogue: ApiCatalogue | undefined; framework: string }) {
  const bears = requirementsOf(catalogue, test.id)
  if (!catalogue) return null
  if (!bears.length) return <span className="block text-xs text-muted-foreground">No requirement mapped</span>
  const frameworks = [...new Set(bears.map((b) => b.framework.id))]
  const ids = (f: string) =>
    bears
      .filter((b) => b.framework.id === f)
      .map((b) => b.control.id)
      .join(", ")
  const full = frameworks.map((f) => `${frameworkWord(f)}: ${ids(f)}`).join(" · ")
  const words = framework
    ? `${frameworkWord(framework)}: ${ids(framework)}`
    : `${plural(bears.length, "requirement")} in ${plural(frameworks.length, "framework")}`
  return (
    <span className="line-clamp-1 text-xs break-all text-muted-foreground" title={full}>
      {words}
    </span>
  )
}

/** The phone's groups: worst first, what needs doing open and passing folded away until asked for. */
const GROUPS: { status: ApiAuditTest["status"]; word: string }[] = [
  { status: "failing", word: "Failing" },
  { status: "attention", word: "Needs attention" },
  { status: "passing", word: "Passing" },
  { status: null, word: "Not run" },
]

function PhoneGroups({ rows, onOpen }: { rows: ApiAuditTest[]; onOpen: (id: string) => void }) {
  const [shown, setShown] = React.useState<Record<string, boolean>>({ failing: true, attention: true, passing: false, none: true })
  const id = React.useId()
  return (
    <div className="md:hidden">
      {GROUPS.map((grp) => {
        const key = grp.status ?? "none"
        const items = rows.filter((t) => t.status === grp.status)
        if (!items.length) return null
        const open = shown[key]
        const said = testSaid(grp.status)
        return (
          <section key={key} aria-labelledby={`${id}-${key}`}>
            <h2 id={`${id}-${key}`} className="text-xs">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={`${id}-${key}-list`}
                onClick={() => setShown((s) => ({ ...s, [key]: !s[key] }))}
                className="flex h-11 w-full items-center gap-2 border-b bg-muted px-4 text-left font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <StatusDot tone={said.tone} className="size-2" />
                {grp.word}
                <span className="font-normal text-foreground/60 tabular-nums">{items.length}</span>
                <span className="ml-auto font-medium text-foreground/60">{open ? "Hide" : "Show"}</span>
                <ChevronDownIcon aria-hidden className={cn("size-4 text-foreground/60 transition-transform", open && "rotate-180")} />
              </button>
            </h2>
            <AnimatePresence initial={false}>
              {open && (
                <motion.div key="list" {...collapse} className="overflow-hidden">
                  <ul id={`${id}-${key}-list`} aria-label={grp.word} className="divide-y border-b">
                    {items.map((t) => (
                      <li key={t.id}>
                        <TestListItem t={t} onOpen={() => onOpen(t.id)} />
                      </li>
                    ))}
                  </ul>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        )
      })}
    </div>
  )
}

/** One test on a phone: the whole row opens it, with where it is remediated, what it found, since when and who answers for it. */
function TestListItem({ t, onOpen }: { t: ApiAuditTest; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-16 w-full items-center gap-3 py-3 pr-3 pl-4 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">
          <span className="sr-only">Open </span>
          {t.title}
        </span>
        <span className="text-xs text-muted-foreground">
          {AREA_WORD[t.area]} · <span className={cn("font-mono tabular-nums", t.found && "text-foreground")}>{t.found}</span> of{" "}
          <span className="font-mono tabular-nums">{t.total}</span> exceptions
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>
            Since <span className="text-foreground/60 tabular-nums">{t.since ? fdate(t.since) : "—"}</span> · Owner: {t.owner ?? "Unassigned"}
          </span>
          {t.overdue && <Overdue className="text-foreground" />}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
