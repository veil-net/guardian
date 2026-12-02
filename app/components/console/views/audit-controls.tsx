"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { ChevronRightIcon, PackageIcon } from "lucide-react"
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
  GAP_SAID,
  Mark,
  testsHref,
  type ControlFilter,
  type ControlsParams,
  type Framework,
} from "@/components/console/audit/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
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
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
  toPageTop,
  UnderlineTabs,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { evidenceHref, useAuditCatalogue, useRefreshCatalogue } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiCatalogue, ApiCatalogueControl } from "@/lib/guardian/api-types"
import { plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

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
 * Guardian's mapping of its records onto each framework, a framework a tab:
 * what it maps and what falls outside guardian's records, how the mapped
 * requirements' tests stand, how fully guardian evidences them and the known
 * gaps against them, as tiles; then each requirement with its status from
 * its tests, its evidence, its tests and its gaps, opened from its row. The
 * mapping is guardian's, for the deployer's auditor to review; it asserts
 * nothing is met. Auditor and up.
 */
export function AuditControlsView() {
  const g = useConsole()
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={<ControlsHeader />}
        title="Auditor role required"
        text="The control mapping is available to the Auditor, Manager and Admin roles."
      />
    )
  return (
    <>
      {/* A phone's way to Audit's other pages, over the page: it scrolls away, and the title and the frameworks pin
          once it has. Under the header it would part the frameworks from what they switch; in the header, folding,
          it would leave its room blank beneath; and inside `Page` the header would take the page for scrolled before
          it had reached the top (`StickyHeader`'s sentinel sits where its `Page` starts). */}
      <div className="pt-4 empty:hidden md:hidden">
        <ProductPages product="audit" />
      </div>
      <Page className="flex-1">
        <Controls />
      </Page>
    </>
  )
}

/** The page's header: its title, the pack of the framework shown, and the frameworks' tabs, which stay as the page scrolls. */
function ControlsHeader({ framework, tabs }: { framework?: ApiCatalogue["frameworks"][number]; tabs?: React.ReactNode }) {
  const g = useConsole()
  return (
    <PageHeader title="Controls" description="Framework requirements mapped to guardian's evidence and audit tests." below={tabs}>
      {g.can.audit && framework && (
        <Button onClick={() => g.openModal({ kind: "evidence-pack", frameworks: [framework.id] })}>
          <PackageIcon data-icon="inline-start" />
          Build evidence pack for {frameworkWord(framework.id)}
        </Button>
      )}
    </PageHeader>
  )
}

/** What a requirement's row is searched by: its id, its words and its evidence's names. */
const searchText = (c: ApiCatalogueControl, catalogue: ApiCatalogue) =>
  `${c.id} ${c.title} ${c.evidence.map((id) => catalogue.evidence.find((e) => e.id === id)?.name ?? id).join(" ")}`.toLowerCase()

/** Known gaps by number, as a cell says them: "Gap 9", "Gaps 1, 17, 18". */
export const gapsWords = (ns: number[]) => (ns.length ? `${ns.length === 1 ? "Gap" : "Gaps"} ${ns.join(", ")}` : "—")

function Controls() {
  const g = useConsole()
  const catalogue = useAuditCatalogue(g.can.audit)
  const refresh = useRefreshCatalogue()
  const [params, set] = useAddressParams(parse, controlsHref)
  const [query, setQuery] = React.useState("")
  const [coverage, setCoverage] = React.useState<"" | ApiCatalogueControl["coverage"]>("")
  const [outside, setOutside] = React.useState(false)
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
  const name = framework ? frameworkWord(framework.id) : ""

  return (
    <>
      <ControlsHeader
        framework={framework}
        tabs={
          <UnderlineTabs
            label="Framework"
            value={params.framework}
            onValueChange={(f) => {
              set({ framework: f, status: "all", control: "" })
              setQuery("")
              setCoverage("")
              setOutside(false)
              toPageTop()
            }}
            items={(catalogue.data?.frameworks ?? []).map((f) => ({ value: f.id, label: frameworkWord(f.id), count: f.controls.length }))}
            end={
              catalogue.data && (
                <>
                  <span className="text-xs text-muted-foreground max-sm:hidden">Guardian&apos;s mapping, for your auditor to review</span>
                  <Badge variant="outline" className="font-mono">
                    Mapping {catalogue.data.version}
                  </Badge>
                  <InfoTip label="About the mapping">
                    Guardian&apos;s mapping is guidance for your compliance owner and auditor to review. It does not assert that any
                    requirement is met.
                  </InfoTip>
                </>
              )
            }
          />
        }
      />

      {catalogue.isPending ? (
        <Loading label="Loading catalogue…" lines={3} className="bg-card p-4 ring-1 ring-foreground/10" />
      ) : catalogue.error ? (
        <ReadError title="The catalogue could not be loaded" error={catalogue.error} retry={catalogue} className="bg-card ring-1 ring-foreground/10" />
      ) : (
        framework &&
        catalogue.data && (
          <Summary catalogue={catalogue.data} framework={framework} outside={outside} onOutside={() => setOutside((s) => !s)} />
        )
      )}

      <AnimatePresence initial={false}>
        {framework && outside && (
          <motion.div key={framework.id} {...collapse} id="outside-list" className="overflow-hidden bg-card ring-1 ring-foreground/10">
            <div className="flex flex-col gap-2 px-4 py-3">
              <p className="text-xs text-foreground/60">
                Governance, personnel, physical security and suppliers. Evidence for these comes from your organisation.
              </p>
              <ul aria-label={`${name} requirements outside guardian's records`} className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                {framework.outside.map((id) => (
                  <li key={id}>
                    <Badge variant="outline" className="font-mono">
                      {id}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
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
                        {COVERAGE_WORD[c.coverage]} coverage · {plural(c.evidence.length, "evidence item")}
                        {c.gaps.length ? ` · ${plural(c.gaps.length, "known gap")}` : ""}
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
                <TableHead className={cn(head, "w-38")}>Test status</TableHead>
                <TableHead className={cn(head, "w-22")}>Coverage</TableHead>
                <TableHead className={cn(head, "w-20 text-right")}>Evidence</TableHead>
                <TableHead className={cn(head, "w-16 text-right")}>Tests</TableHead>
                <TableHead className={cn(head, "w-32")}>Known gaps</TableHead>
                <TableHead className={cn(head, "w-8")}>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableRows animateKey={`${params.framework}|${status}|${coverage}|${pager.page}|${pager.size}`}>
              {pageRows.map((c) => {
                const row = rowOpenProps(() => open(c.id))
                const evidence = c.evidence.map(evidenceName).join(" · ")
                return (
                  <TableRow key={c.id} {...row} className={cn(row.className, "hover:bg-muted")} aria-label={c.id}>
                    <TableCell className={cn(cell, "max-w-0")}>
                      <RowOpenButton name={`${c.id} ${c.title}`} onOpen={() => open(c.id)} className="block max-w-full">
                        <span className="font-mono font-semibold">{c.id}</span> {c.title}
                      </RowOpenButton>
                      <span className="block truncate text-xs text-muted-foreground" title={evidence}>
                        {evidence}
                      </span>
                    </TableCell>
                    <TableCell className={cell}>
                      <Mark said={CONTROL_SAID[c.status]} />
                    </TableCell>
                    <TableCell className={cn(cell, c.coverage === "partial" && "text-foreground/60")}>{COVERAGE_WORD[c.coverage]}</TableCell>
                    <TableCell className={cn(cell, "text-right font-mono text-xs tabular-nums")}>{c.evidence.length}</TableCell>
                    <TableCell className={cn(cell, "text-right font-mono text-xs tabular-nums", !c.tests.length && "text-muted-foreground")}>
                      {c.tests.length}
                    </TableCell>
                    <TableCell className={cn(cell, "font-mono text-xs whitespace-normal", !c.gaps.length && "text-muted-foreground")}>
                      {gapsWords(c.gaps)}
                    </TableCell>
                    <TableCell className={cell}>
                      <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground transition-transform group-hover/row:translate-x-0.5" />
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableRows>
          </Table>
          {catalogue.isPending && <Loading label="Loading catalogue…" shape="rows" lines={5} />}
          {!catalogue.isPending && !catalogue.error && rows.length === 0 && (
            <NoMatch onClear={narrowed ? clear : undefined}>
              {narrowed ? "No requirements match." : "No requirements in this framework are mapped to guardian evidence."}
            </NoMatch>
          )}
        </div>
        <DataPager pager={pager} />
      </Card>
      <ControlSheet catalogue={catalogue.data} framework={framework} open={params.control || null} onClose={() => set({ control: "" })} />
    </>
  )
}

/**
 * The framework's mapping in four aligned tiles: what guardian maps and what
 * falls outside its records (listed on request), how the mapped requirements'
 * tests stand, how fully guardian evidences them, and the known gaps against
 * them, which every pack carries.
 */
function Summary({
  catalogue,
  framework,
  outside,
  onOutside,
}: {
  catalogue: ApiCatalogue
  framework: Framework
  outside: boolean
  onOutside: () => void
}) {
  const name = frameworkWord(framework.id)
  const all = framework.controls
  const n = (s: ApiCatalogueControl["status"]) => all.filter((c) => c.status === s).length
  const [failing, attention, passing, untested] = [n("failing"), n("attention"), n("passing"), n("untested")]
  const partial = all.filter((c) => c.coverage === "partial").length
  const numbers = [...new Set(all.flatMap((c) => c.gaps))].sort((a, b) => a - b)
  const gaps = numbers.flatMap((x) => catalogue.gaps.filter((gap) => gap.number === x))
  const gapCount = (s: (typeof gaps)[number]["status"]) => gaps.filter((x) => x.status === s).length
  const tiles: Tile[] = [
    {
      key: "mapped",
      area: name,
      label: framework.edition,
      figure: all.length,
      context: `of ${all.length + framework.outside.length} requirements mapped`,
      picture: (
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-foreground/60 tabular-nums">
          {framework.outside.length} outside guardian&apos;s records
          {framework.outside.length > 0 && (
            <button
              type="button"
              aria-expanded={outside}
              aria-controls="outside-list"
              onClick={onOutside}
              className="cursor-pointer font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
            >
              {outside ? "Hide" : "Show"}
              <span className="sr-only"> {name} requirements outside guardian&apos;s records</span>
            </button>
          )}
        </span>
      ),
    },
    {
      key: "status",
      label: "Test status",
      action: { href: testsHref({ framework: framework.id }), label: "Tests", name: `for ${name}` },
      figure: passing,
      context: `of ${all.length} passing`,
      bar: {
        label: `${name} requirements by test status: ${failing} failing, ${attention} need attention, ${passing} passing, ${untested} untested`,
        parts: [
          { key: "failing", value: failing, tone: CONTROL_SAID.failing.tone },
          { key: "attention", value: attention, tone: CONTROL_SAID.attention.tone },
          { key: "passing", value: passing, tone: CONTROL_SAID.passing.tone },
          { key: "untested", value: untested, tone: CONTROL_SAID.untested.tone },
        ],
      },
      counts: [
        ...(failing ? [{ key: "failing", tone: CONTROL_SAID.failing.tone, n: failing, word: "failing" }] : []),
        ...(attention ? [{ key: "attention", tone: CONTROL_SAID.attention.tone, n: attention, word: attention === 1 ? "needs attention" : "need attention" }] : []),
        ...(untested ? [{ key: "untested", tone: CONTROL_SAID.untested.tone, n: untested, word: "untested" }] : []),
      ],
    },
    {
      key: "coverage",
      label: "Coverage",
      info: {
        label: "About coverage",
        text: "Full: guardian's records provide the evidence. Partial: they provide part of it; the rest comes from your organisation.",
      },
      figure: all.length - partial,
      context: `of ${all.length} fully evidenced`,
      bar: {
        label: `${name} coverage: ${all.length - partial} full, ${partial} partial`,
        parts: [
          { key: "full", value: all.length - partial, tone: "ok" },
          { key: "partial", value: partial, tone: "muted" },
        ],
      },
      counts: partial ? [{ key: "partial", tone: "muted", n: partial, word: "partial, the rest from your organisation" }] : [],
    },
    {
      key: "gaps",
      label: "Known gaps",
      action: { href: evidenceHref("known-gaps"), label: "Known gaps document", download: true },
      figure: gapCount("open"),
      context: `open, of ${gaps.length} recorded`,
      picture: (
        <span className="block truncate font-mono text-xs text-foreground/60" title={gapsWords(numbers)}>
          {gapsWords(numbers)}
        </span>
      ),
      counts: [
        ...(gapCount("accepted") ? [{ key: "accepted", tone: GAP_SAID.accepted.tone, n: gapCount("accepted"), word: "accepted" }] : []),
        ...(gapCount("by design") ? [{ key: "design", tone: GAP_SAID["by design"].tone, n: gapCount("by design"), word: "by design" }] : []),
        ...(gapCount("closed") ? [{ key: "closed", tone: GAP_SAID.closed.tone, n: gapCount("closed"), word: "closed" }] : []),
        { key: "packs", n: "", word: "In every evidence pack" },
      ],
    },
  ]
  return <TileStrip label={`${name} coverage`} tiles={tiles} />
}
