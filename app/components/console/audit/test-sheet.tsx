"use client"

import * as React from "react"
import Link from "next/link"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Overdue, RunTestsButton, scheduleWords, TestDeadlineEdit, TestOwnerEdit } from "@/components/console/audit/test-controls"
import {
  AREA_HREF,
  AREA_WORD,
  CONTROL_SAID,
  controlsHref,
  frameworkWord,
  Mark,
  requirementsOf,
  testSaid,
} from "@/components/console/audit/vocabulary"
import { InfoTip } from "@/components/console/info-tip"
import { Eyebrow, linkText, Loading, SheetSection } from "@/components/console/primitives"
import { StatusHistory, type StatusChange } from "@/components/console/status-history"
import { useAuditCatalogue, useAuditTest, useAuditTests } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiAuditTest, ApiAuditTestDetail } from "@/lib/guardian/api-types"
import { fdate, ftime, plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * One test: how it stands, since when and when it last ran, overdue or not,
 * in its header; what it found, who answers for it and its deadline (an
 * admin's, in place); what it checks; each exception; every change of status;
 * and the requirements it supports, each with its own status. Its area's page
 * and Run tests in its footer. 672 wide, from the right; from the bottom on a phone.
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
              {detail.error ? (
                <ReadError title="The test could not be loaded" error={detail.error} retry={detail} />
              ) : (
                <Loading label="Loading test results…" shape="facts" lines={6} className="p-4" />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** The record's changes, newest first, each from the status before it; the oldest is where the record starts. */
function changesOf(history: ApiAuditTestDetail["history"]): StatusChange[] {
  return history.map((h, n) => {
    const before = history[n + 1]
    return {
      key: `${h.at}-${n}`,
      at: fdate(h.at),
      from: before ? testSaid(before.status) : null,
      start: before ? undefined : "First run",
      to: testSaid(h.status),
      figure: `${h.found} of ${h.total}`,
      quiet: h.found === 0,
    }
  })
}

function TestBody({ test, detail }: { test: ApiAuditTest; detail: ApiAuditTestDetail }) {
  const op = useOperator()
  const catalogue = useAuditCatalogue(op.can.audit)
  const said = testSaid(test.status)
  const bears = requirementsOf(catalogue.data, test.id)
  const frameworks = [...new Set(bears.map((b) => b.framework.id))]
  const id = React.useId()
  const changes = changesOf(detail.history)
  const canOpenArea = test.area !== "protect" || op.can.protect

  return (
    <>
      <SheetHeader className="gap-1.5 px-4 pt-3.5 pb-3 pr-12 sm:px-5">
        <Eyebrow className="text-foreground/60">Audit test · {AREA_WORD[test.area]}</Eyebrow>
        <SheetTitle className="text-xl font-semibold">{test.title}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          <Mark said={said} className="font-medium" />
          <SheetDescription className="text-xs tabular-nums">
            {test.since ? `since ${fdate(test.since)} · ` : ""}
            {test.checkedAt ? `last run ${ftime(test.checkedAt)} UTC` : "not run"}
          </SheetDescription>
          {test.overdue && <Overdue className="border-l pl-2.5" />}
        </div>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto border-t px-4 pt-4 pb-6 sm:px-5">
        <dl className="grid grid-cols-1 items-start gap-x-5 gap-y-3 text-sm sm:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Exceptions</dt>
            <dd className="flex min-h-7 items-center font-mono tabular-nums">
              {test.found}
              <span className="text-muted-foreground">&nbsp;of {test.total}</span>
            </dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Owner</dt>
            <dd className="min-w-0">
              <TestOwnerEdit test={test} />
            </dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="flex items-center gap-1 text-xs text-muted-foreground">
              Deadline
              <InfoTip label="About deadlines">Days a test may stay failing or needing attention before it is overdue.</InfoTip>
            </dt>
            <dd className="min-w-0">
              <TestDeadlineEdit test={test} />
            </dd>
          </div>
        </dl>

        <SheetSection id={`${id}-checks`} title="What it checks">
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm max-sm:grid-cols-[6.5rem_minmax(0,1fr)]">
            <dt className="text-xs/5 text-muted-foreground">Tested</dt>
            <dd className="tabular-nums">{test.checkedAt ? `${plural(test.total, "item")} in the last run` : "Not run yet"}</dd>
            <dt className="text-xs/5 text-muted-foreground">Runs</dt>
            <dd className="tabular-nums">{sentence(scheduleWords({ at: test.nextRunAt, everySeconds: test.everySeconds }))}, and on demand by an admin</dd>
            <dt className="text-xs/5 text-muted-foreground">Unreadable source</dt>
            <dd>Marked Needs attention, never Passing</dd>
            <dt className="text-xs/5 text-muted-foreground">Remediation in</dt>
            <dd>
              {canOpenArea ? (
                <Link href={AREA_HREF[test.area]} className={linkText}>
                  {AREA_WORD[test.area]}
                </Link>
              ) : (
                AREA_WORD[test.area]
              )}
            </dd>
          </dl>
        </SheetSection>

        <SheetSection id={`${id}-found`} title="Exceptions" meta={detail.items.length ? String(detail.items.length) : undefined}>
          {detail.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {test.status === "passing" ? `No exceptions in ${test.total} items tested.` : "No exceptions listed."}
            </p>
          ) : (
            <ul aria-label="Exceptions" className="divide-y border">
              {detail.items.map((i, n) => (
                <li key={`${i.label}-${n}`} className="grid gap-x-4 gap-y-0.5 px-3 py-2.5 sm:grid-cols-[12.5rem_minmax(0,1fr)] sm:items-baseline">
                  <span className="min-w-0 font-mono text-xs font-medium wrap-anywhere">{i.label}</span>
                  <span className="min-w-0 text-sm text-foreground/60">{i.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </SheetSection>

        <SheetSection
          id={`${id}-history`}
          title="Status history"
          meta={plural(changes.length, "change")}
          info={{ label: "About the history", text: "Each change of status, newest first. Only changes are recorded, so each start date is exact." }}
        >
          <StatusHistory label="Status history" changes={changes} />
        </SheetSection>

        <SheetSection
          id={`${id}-bears`}
          title="Requirements it supports"
          meta={bears.length ? `${bears.length} in ${plural(frameworks.length, "framework")}` : undefined}
          info={{
            label: "About requirement status",
            text: "A requirement's status is the worst of its audit tests. It passes guardian's tests of its own records; whether it is met is the auditor's determination.",
          }}
        >
          {catalogue.isPending ? (
            <Loading label="Loading catalogue…" lines={2} />
          ) : bears.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requirement in the catalogue is mapped to this test.</p>
          ) : (
            <ul aria-label="Requirements it supports" className="divide-y border">
              {bears.map((b, n) => (
                <li key={`${b.framework.id}-${b.control.id}`} className="grid min-h-8 grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-1.5">
                  <span className="text-xs text-foreground/60">{n === 0 || bears[n - 1].framework.id !== b.framework.id ? frameworkWord(b.framework.id) : ""}</span>
                  <Link
                    href={controlsHref({ framework: b.framework.id, control: b.control.id })}
                    className="min-w-0 truncate text-sm underline-offset-4 outline-none hover:underline focus-visible:underline"
                    title={`${b.control.id} ${b.control.title}`}
                  >
                    <span className="font-mono text-xs font-semibold">{b.control.id}</span> {b.control.title}
                  </Link>
                  <Mark said={CONTROL_SAID[b.control.status]} className="text-xs" />
                </li>
              ))}
            </ul>
          )}
        </SheetSection>
      </div>

      <SheetFooter className="mt-0 flex-row flex-wrap items-center border-t bg-muted/50 px-4 py-3 sm:px-5">
        <span className="mr-auto text-xs text-foreground/60">Results are retained as evidence.</span>
        {canOpenArea && (
          <Link href={AREA_HREF[test.area]} className={cn(buttonVariants({ variant: "outline" }))}>
            Open {AREA_WORD[test.area]}
          </Link>
        )}
        <RunTestsButton />
      </SheetFooter>
    </>
  )
}
