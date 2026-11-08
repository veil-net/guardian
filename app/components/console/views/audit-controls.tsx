"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ControlSheet } from "@/components/console/audit/control-sheet"
import {
  CONTROL_SAID,
  controlsHref,
  COVERAGE_WORD,
  FRAMEWORK_IDS,
  frameworkOf,
  frameworkWord,
  Mark,
  type ControlFilter,
  type ControlsParams,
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
  Note,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { useAuditCatalogue, useRefreshCatalogue } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiCatalogue, ApiCatalogueControl } from "@/lib/guardian/api-types"

const FILTERS: { value: ControlFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "failing", label: "Failing" },
  { value: "attention", label: "Needs attention" },
  { value: "passing", label: "Passing" },
  { value: "untested", label: "Untested" },
]

const parse = (sp: URLSearchParams): ControlsParams => ({
  framework: FRAMEWORK_IDS.find((f) => f === sp.get("framework")) ?? "soc2",
  status: FILTERS.find((f) => f.value === sp.get("status"))?.value ?? "all",
  control: sp.get("control") ?? "",
})

const head = tableHead
const cell = tableCell

/**
 * Guardian's mapping of its records onto each framework: every requirement it
 * holds evidence for, with the server's status from its tests, the evidence,
 * whether guardian covers it or part of it, and the known gaps against it;
 * then how many of the framework's requirements are the deployer's own. Each
 * row opens the requirement. Auditor and up.
 */
export function AuditControlsView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Controls"
      description="Framework requirements mapped to guardian evidence, with test status and known gaps."
    />
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="The control mapping is available to the Auditor, Manager and Admin roles."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <ProductPages product="audit" />
      <Controls />
    </Page>
  )
}

/** What a requirement's row is searched by: its id, its words and its evidence's names. */
const searchText = (c: ApiCatalogueControl, catalogue: ApiCatalogue) =>
  `${c.id} ${c.title} ${c.evidence.map((id) => catalogue.evidence.find((e) => e.id === id)?.name ?? id).join(" ")}`.toLowerCase()

function Controls() {
  const g = useConsole()
  const catalogue = useAuditCatalogue(g.can.audit)
  const refresh = useRefreshCatalogue()
  const [params, set] = useAddressParams(parse, controlsHref)
  const [query, setQuery] = React.useState("")
  const [coverage, setCoverage] = React.useState<"" | ApiCatalogueControl["coverage"]>("")
  const framework = frameworkOf(catalogue.data, params.framework)
  const { status } = params

  const all = framework?.controls ?? []
  const ofCoverage = all.filter((c) => !coverage || c.coverage === coverage)
  const q = query.trim().toLowerCase()
  const rows = ofCoverage
    .filter((c) => status === "all" || c.status === status)
    .filter((c) => !q || (catalogue.data && searchText(c, catalogue.data).includes(q)))
  const { pageRows, pager } = usePager(rows, 20, `${params.framework}|${status}|${coverage}|${q}`)
  const narrowed = status !== "all" || coverage !== "" || q !== ""
  const clear = () => {
    set({ status: "all" })
    setCoverage("")
    setQuery("")
  }
  const open = (id: string) => set({ control: id })
  const evidenceName = (id: string) => catalogue.data?.evidence.find((e) => e.id === id)?.name ?? id

  return (
    <>
      <Segmented
        className="max-w-full overflow-x-auto"
        label="Framework"
        value={params.framework}
        onValueChange={(f) => {
          set({ framework: f, status: "all", control: "" })
          setQuery("")
        }}
        items={(catalogue.data?.frameworks.map((f) => f.id) ?? [...FRAMEWORK_IDS]).map((f) => ({ value: f, label: frameworkWord(f) }))}
      />

      <Note className="flex flex-wrap items-center gap-x-2 gap-y-1 ring-1 ring-foreground/10">
        <span>Guardian&apos;s mapping is guidance for your compliance owner and auditor to review. It does not assert that any requirement is met.</span>
        <InfoTip label="About the mapping">
          Review the mapping against your own scope before relying on it, and maintain your own where it differs. Whether a
          requirement is met is the auditor&apos;s determination; how a framework applies to your organisation is your
          compliance owner&apos;s decision.
        </InfoTip>
        {catalogue.data && (
          <Badge variant="outline" className="bg-background font-mono sm:ml-auto">
            Mapping {catalogue.data.version}
          </Badge>
        )}
      </Note>

      <Card className={cn("gap-0 py-0", dataPanel)}>
        <PanelHeader title={framework ? `${frameworkWord(framework.id)} requirements` : "Requirements"} meta={framework?.edition} />
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Requirement or evidence" label="Search requirements" />
          <Segmented
            className="max-w-full overflow-x-auto"
            label="Filter requirements"
            value={status}
            onValueChange={(s) => set({ status: s })}
            items={FILTERS.map((f) => ({
              value: f.value,
              label: f.label,
              count: ofCoverage.filter((c) => f.value === "all" || c.status === f.value).length,
            }))}
          />
          <NativeSelect size="sm" aria-label="Coverage" value={coverage} onChange={(e) => setCoverage(e.target.value as typeof coverage)}>
            <NativeSelectOption value="">All coverage</NativeSelectOption>
            <NativeSelectOption value="evidence">{COVERAGE_WORD.evidence}</NativeSelectOption>
            <NativeSelectOption value="partial">{COVERAGE_WORD.partial}</NativeSelectOption>
          </NativeSelect>
          <TableRefresh refresh={refresh} label="Refresh requirements" />
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          <ul aria-label="Requirements" className="divide-y md:hidden">
            {pageRows.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => open(c.id)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block">
                      <span className="sr-only">Open </span>
                      <span className="font-mono font-medium">{c.id}</span> {c.title}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <Mark said={CONTROL_SAID[c.status]} className="text-foreground" />
                      <span>
                        {COVERAGE_WORD[c.coverage]} coverage · {c.evidence.length} evidence item{c.evidence.length === 1 ? "" : "s"}
                        {c.gaps.length ? ` · ${c.gaps.length} known gap${c.gaps.length === 1 ? "" : "s"}` : ""}
                      </span>
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>

          <Table className="min-w-250 text-sm max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={head}>Requirement</TableHead>
                <TableHead className={cn(head, "w-96")}>Evidence</TableHead>
                <TableHead className={cn(head, "w-40")}>Test status</TableHead>
                <TableHead className={cn(head, "w-28")}>
                  <span className="inline-flex items-center gap-1.5">
                    Coverage
                    <InfoTip label="About coverage">
                      Full: guardian&apos;s records provide the evidence. Partial: they provide part of it; the rest comes from your
                      organisation.
                    </InfoTip>
                  </span>
                </TableHead>
                <TableHead className={cn(head, "w-28")}>Known gaps</TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${params.framework}|${status}|${coverage}|${pager.page}|${pager.size}`}>
              {pageRows.map((c) => {
                const row = rowOpenProps(() => open(c.id))
                return (
                  <TableRow key={c.id} {...row} className={cn(row.className, "hover:bg-muted")} aria-label={c.id}>
                    <TableCell className={cn(cell, "whitespace-normal")}>
                      <RowOpenButton name={`${c.id} ${c.title}`} onOpen={() => open(c.id)} className="block whitespace-normal">
                        <span className="font-mono font-medium">{c.id}</span> {c.title}
                      </RowOpenButton>
                    </TableCell>
                    <TableCell className={cn(cell, "whitespace-normal")}>
                      <span className="flex flex-wrap gap-1">
                        {c.evidence.slice(0, 4).map((id) => (
                          <Badge key={id} variant="secondary">
                            {evidenceName(id)}
                          </Badge>
                        ))}
                        {c.evidence.length > 4 && <span className="text-xs text-muted-foreground">+{c.evidence.length - 4}</span>}
                      </span>
                    </TableCell>
                    <TableCell className={cell}>
                      <Mark said={CONTROL_SAID[c.status]} />
                    </TableCell>
                    <TableCell className={cell}>
                      {c.coverage === "partial" ? <Badge variant="outline">{COVERAGE_WORD.partial}</Badge> : <span className="text-xs">{COVERAGE_WORD.evidence}</span>}
                    </TableCell>
                    <TableCell className={cn(cell, "font-mono text-xs", !c.gaps.length && "text-muted-foreground")}>
                      {c.gaps.length ? c.gaps.map((n) => `Gap ${n}`).join(", ") : "None"}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>
          {catalogue.isPending && <Loading label="Loading catalogue…" lines={5} className="p-4" />}
          {!catalogue.isPending && rows.length === 0 && (
            <NoMatch onClear={narrowed ? clear : undefined}>
              {catalogue.error
                ? catalogue.error.message
                : narrowed
                  ? "No requirements match."
                  : "No requirements in this framework are mapped to guardian evidence."}
            </NoMatch>
          )}
        </div>
        <DataPager pager={pager} />
        {framework && <Outside key={framework.id} name={frameworkWord(framework.id)} ids={framework.outside} />}
      </Card>
      <ControlSheet catalogue={catalogue.data} framework={framework} open={params.control || null} onClose={() => set({ control: "" })} />
    </>
  )
}

/** The framework's other requirements, by identifier: the deployer's own evidence, never said to be met. */
function Outside({ name, ids }: { name: string; ids: string[] }) {
  const [shown, setShown] = React.useState(false)
  const list = React.useId()
  if (!ids.length) return null
  return (
    <div className="border-t">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
        <span className="min-w-0 flex-1 text-muted-foreground">
          {ids.length} other {name} requirement{ids.length === 1 ? " falls" : "s fall"} outside guardian&apos;s records
          (governance, personnel, physical security, suppliers). Evidence for {ids.length === 1 ? "it" : "them"} comes from
          your organisation.
        </span>
        <Button variant="ghost" size="sm" aria-expanded={shown} aria-controls={list} onClick={() => setShown((s) => !s)}>
          {shown ? "Hide requirements" : "Show requirements"}
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {shown && (
          <motion.div key="outside" id={list} {...collapse} className="overflow-hidden">
            <ul aria-label={`${name} requirements outside guardian's records`} className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto px-4 pb-3">
              {ids.map((id) => (
                <li key={id}>
                  <Badge variant="outline" className="font-mono">
                    {id}
                  </Badge>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
