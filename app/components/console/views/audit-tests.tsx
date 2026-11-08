"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Overdue, RunTestsButton, TestDeadlineEdit, TestOwnerEdit, TestStatusCell } from "@/components/console/audit/test-controls"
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
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Page,
  PageHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { useAuditCatalogue, useAuditTests, useRefreshAuditTests } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuditTest, ApiCatalogue } from "@/lib/guardian/api-types"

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
 * Guardian's tests of its own records: each one's status and since when, what
 * it found, who answers for it and by when, and the requirements it bears on.
 * A manager runs them now; an admin names an owner and a deadline in place.
 * Each row opens the test. Auditor and up.
 */
export function AuditTestsView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Tests"
      description="Automated checks of guardian's own records, mapped to framework requirements."
      info={{
        label: "About audit tests",
        text: "Tests run hourly and on demand by a manager. A source that cannot be read is marked Needs attention, never Passing. A passing test does not mean a requirement is met; that determination is the auditor's.",
      }}
    >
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
      <Tests />
    </Page>
  )
}

/** Whether a test bears on a framework's requirements: every test, with none chosen. */
const inFramework = (catalogue: ApiCatalogue | undefined, t: ApiAuditTest, framework: string) =>
  !framework || requirementsOf(catalogue, t.id).some((r) => r.framework.id === framework)

function Tests() {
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
          <Segmented
            className="max-w-full overflow-x-auto"
            label="Filter tests"
            value={status}
            onValueChange={(s) => set({ status: s })}
            items={FILTERS.map((f) => ({
              value: f.value,
              label: f.label,
              count: ofFramework.filter((t) => f.value === "all" || t.status === f.value).length,
            }))}
          />
          <NativeSelect size="sm" aria-label="Framework" value={framework} onChange={(e) => set({ framework: e.target.value })}>
            <NativeSelectOption value="">All frameworks</NativeSelectOption>
            {FRAMEWORK_IDS.map((f) => (
              <NativeSelectOption key={f} value={f}>
                {frameworkWord(f)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <TableRefresh refresh={refresh} label="Refresh tests" />
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          {/* A phone lists the tests to tap, each opening the test, where its owner and deadline are edited. */}
          <ul aria-label="Tests" className="divide-y md:hidden">
            {pageRows.map((t) => (
              <li key={t.id}>
                <TestListItem t={t} onOpen={() => open(t.id)} />
              </li>
            ))}
          </ul>

          <Table className="min-w-250 text-sm max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={head}>Test</TableHead>
                <TableHead className={cn(head, "w-44")}>Status</TableHead>
                <TableHead className={cn(head, "w-24 text-right")}>Exceptions</TableHead>
                <TableHead className={cn(head, "w-44")}>Owner</TableHead>
                <TableHead className={cn(head, "w-40")}>
                  <span className="inline-flex items-center gap-1.5">
                    Deadline
                    <InfoTip label="About deadlines">Days a test may stay failing or needing attention before it is overdue.</InfoTip>
                  </span>
                </TableHead>
                <TableHead className={cn(head, "w-56")}>Requirements</TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${status}|${framework}|${pager.page}|${pager.size}`}>
              {pageRows.map((t) => {
                const row = rowOpenProps(() => open(t.id))
                return (
                  <TableRow key={t.id} {...row} className={cn(row.className, "hover:bg-muted")} aria-label={t.title}>
                    <TableCell className={cn(cell, "whitespace-normal")}>
                      <RowOpenButton name={t.title} onOpen={() => open(t.id)} className="block font-medium whitespace-normal">
                        {t.title}
                      </RowOpenButton>
                      <span className="text-xs text-muted-foreground">Remediation in {AREA_WORD[t.area]}</span>
                    </TableCell>
                    <TableCell className={cell}>
                      <TestStatusCell test={t} />
                    </TableCell>
                    <TableCell className={cn(cell, "text-right font-mono text-xs", !t.found && "text-muted-foreground")}>
                      {t.found} <span className="text-muted-foreground">of {t.total}</span>
                    </TableCell>
                    <TableCell className={cell}>
                      <TestOwnerEdit test={t} />
                    </TableCell>
                    <TableCell className={cell}>
                      <TestDeadlineEdit test={t} />
                    </TableCell>
                    <TableCell className={cn(cell, "whitespace-normal")}>
                      <BearsOn test={t} catalogue={catalogue.data} framework={framework} />
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>
          {tests.isPending && <Loading label="Loading tests…" lines={5} className="p-4" />}
          {!tests.isPending && rows.length === 0 && (
            <NoMatch onClear={narrowed ? clear : undefined}>
              {tests.error ? tests.error.message : narrowed ? "No tests match." : "No tests have run."}
            </NoMatch>
          )}
        </div>
        <DataPager pager={pager} />
      </Card>
      <TestSheet open={params.test || null} onClose={() => set({ test: "" })} />
    </>
  )
}

/** The requirements a test is mapped to: one framework's by id, or how many in which frameworks. */
function BearsOn({ test, catalogue, framework }: { test: ApiAuditTest; catalogue: ApiCatalogue | undefined; framework: string }) {
  const bears = requirementsOf(catalogue, test.id)
  if (!bears.length) return <span className="text-xs text-muted-foreground">None mapped</span>
  if (framework) {
    const ids = bears.filter((b) => b.framework.id === framework).map((b) => b.control.id)
    return (
      <span className="flex flex-wrap gap-1">
        {ids.slice(0, 4).map((id) => (
          <Badge key={id} variant="secondary" className="font-mono">
            {id}
          </Badge>
        ))}
        {ids.length > 4 && <span className="text-xs text-muted-foreground">+{ids.length - 4}</span>}
      </span>
    )
  }
  const frameworks = [...new Set(bears.map((b) => b.framework.id))]
  return (
    <span className="text-xs">
      <span className="font-mono">{bears.length}</span>{" "}
      <span className="text-muted-foreground">in {frameworks.map(frameworkWord).join(", ")}</span>
    </span>
  )
}

/** One test on a phone: the whole row opens it, with its status, what it found and whether it is overdue. */
function TestListItem({ t, onOpen }: { t: ApiAuditTest; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium">
          <span className="sr-only">Open </span>
          {t.title}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <Mark said={testSaid(t.status)} className="text-foreground" />
          <span>
            Exceptions: {t.found} of {t.total} · {AREA_WORD[t.area]}
          </span>
          {t.overdue && <Overdue />}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
