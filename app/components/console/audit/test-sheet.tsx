"use client"

import * as React from "react"
import Link from "next/link"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Overdue, TestDeadlineEdit, TestOwnerEdit } from "@/components/console/audit/test-controls"
import {
  AREA_HREF,
  AREA_WORD,
  controlsHref,
  frameworkWord,
  Mark,
  requirementsOf,
  testSaid,
} from "@/components/console/audit/vocabulary"
import { InfoTip } from "@/components/console/info-tip"
import { FactFlow, linkText, Loading, Note } from "@/components/console/primitives"
import { useAuditCatalogue, useAuditTest, useAuditTests } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiAuditTest, ApiAuditTestDetail } from "@/lib/guardian/api-types"
import { fdate, ftime } from "@/lib/guardian/format"

/**
 * One test: how it stands and since when, who answers for it and its deadline
 * (an admin's, in place), what it found, every change of status, and the
 * requirements it bears on. 672 wide, from the right; from the bottom on a phone.
 */
export function TestSheet({ open, onClose }: { open: string | null; onClose: () => void }) {
  const op = useOperator()
  // Kept while the sheet animates closed, forgotten once it has.
  const [shown, forget] = useLatest(open)
  const detail = useAuditTest(shown ?? "", op.can.audit && !!shown)
  const tests = useAuditTests(op.can.audit)
  // The list's entry carries an owner or deadline just saved; the detail follows it.
  const listed = shown ? tests.data?.[shown] : undefined
  const phone = useIsMobile()
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet open={open !== null} onOpenChange={(o) => !o && onClose()} onOpenChangeComplete={(o) => !o && forget()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        initialFocus={body}
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {detail.data && listed ? (
            <TestBody test={listed} detail={detail.data} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">{listed?.title ?? "Audit test"}</SheetTitle>
                <SheetDescription>{detail.error ? "The test could not be loaded." : "Loading test results…"}</SheetDescription>
              </SheetHeader>
              <div className="p-4">
                {detail.error ? <Note>{detail.error.message}</Note> : <Loading label="Loading test results…" lines={6} />}
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function TestBody({ test, detail }: { test: ApiAuditTest; detail: ApiAuditTestDetail }) {
  const op = useOperator()
  const catalogue = useAuditCatalogue(op.can.audit)
  const said = testSaid(test.status)
  const bears = requirementsOf(catalogue.data, test.id)
  const frameworks = [...new Set(bears.map((b) => b.framework.id))]

  return (
    <>
      <SheetHeader className="gap-1.5 border-b pr-12">
        <span className="text-xs font-medium text-muted-foreground">Audit test · remediation in {AREA_WORD[test.area]}</span>
        <SheetTitle className="text-lg font-semibold">{test.title}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <Mark said={said} />
          <SheetDescription className="text-xs">
            {test.since && test.status !== "passing" ? `since ${fdate(test.since)} · ` : ""}
            {test.checkedAt ? `last run ${ftime(test.checkedAt)} UTC` : "not run"}
          </SheetDescription>
          {test.overdue && <Overdue />}
        </div>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
        <FactFlow
          facts={[
            {
              key: "found",
              k: "Exceptions",
              v: (
                <span className="flex min-h-7 items-center">
                  {test.found} of {test.total}
                </span>
              ),
              mono: true,
            },
            { key: "owner", k: "Owner", v: <TestOwnerEdit test={test} /> },
            { key: "deadline", k: "Deadline", v: <TestDeadlineEdit test={test} /> },
            {
              key: "where",
              k: "Remediation in",
              v: (
                <Link href={AREA_HREF[test.area]} className={linkText}>
                  {AREA_WORD[test.area]}
                </Link>
              ),
            },
          ]}
        />

        <section aria-labelledby="test-found" className="flex flex-col gap-2">
          <h3 id="test-found" className="text-sm font-semibold">
            Exceptions
          </h3>
          {detail.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {test.status === "passing" ? `No exceptions in ${test.total} items tested.` : "No exceptions listed."}
            </p>
          ) : (
            <ul aria-label="Exceptions" className="divide-y border">
              {detail.items.map((i, n) => (
                <li key={`${i.label}-${n}`} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:items-baseline sm:gap-3">
                  <span className="min-w-0 font-mono text-xs font-medium wrap-anywhere sm:w-56 sm:shrink-0">{i.label}</span>
                  <span className="min-w-0 text-sm text-muted-foreground">{i.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="test-history" className="flex flex-col gap-2">
          <h3 id="test-history" className="flex items-center gap-1.5 text-sm font-semibold">
            History
            <InfoTip label="About the history">Each change of status, newest first. Only changes are recorded, so each start date is exact.</InfoTip>
          </h3>
          <ol aria-label="History" className="divide-y border">
            {detail.history.map((h, n) => (
              <li key={`${h.at}-${n}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
                <span className="w-28 shrink-0 font-mono text-xs text-muted-foreground">{fdate(h.at)}</span>
                <Mark said={testSaid(h.status)} />
                <span className="ml-auto font-mono text-xs text-muted-foreground">
                  {h.found} of {h.total}
                </span>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="test-bears" className="flex flex-col gap-2">
          <h3 id="test-bears" className="text-sm font-semibold">
            Mapped requirements
          </h3>
          {catalogue.isPending ? (
            <Loading label="Loading catalogue…" lines={2} />
          ) : bears.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requirement in the catalogue is mapped to this test.</p>
          ) : (
            <dl className="flex flex-col gap-2">
              {frameworks.map((f) => (
                <div key={f} className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3">
                  <dt className="text-xs text-muted-foreground sm:w-24 sm:shrink-0">{frameworkWord(f)}</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {bears
                      .filter((b) => b.framework.id === f)
                      .map((b) => (
                        <Badge key={b.control.id} variant="outline" render={<Link href={controlsHref({ framework: f, control: b.control.id })} />} className={cn("font-mono hover:bg-muted")}>
                          {b.control.id}
                          <span className="sr-only">: {b.control.title}</span>
                        </Badge>
                      ))}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </div>
    </>
  )
}
