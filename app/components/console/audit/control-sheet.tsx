"use client"

import * as React from "react"
import Link from "next/link"
import { DownloadIcon, PackageIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import {
  ALL_RECORDS,
  CONTROL_SAID,
  COVERAGE_WORD,
  evidencePageHref,
  frameworkWord,
  GAP_SAID,
  KIND_WORD,
  Mark,
  REACH_WORD,
  reachOf,
  testOrder,
  testSaid,
  testsHref,
  type Framework,
} from "@/components/console/audit/vocabulary"
import { Eyebrow, linkText, Note, SheetSection } from "@/components/console/primitives"
import { evidenceHref, useAuditTests, useEvidenceItems } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiCatalogue, ApiCatalogueControl } from "@/lib/guardian/api-types"
import { plural } from "@/lib/guardian/format"

/**
 * One requirement in guardian's mapping: what it asks in guardian's words
 * (the framework's own text is authoritative), its status as the worst of its
 * tests, its coverage and the mapping's version; the evidence that bears on it
 * (each a download), its tests worst first, and the known gaps against it; a
 * pack for its framework in the footer. 672 wide, from the right; from the
 * bottom on a phone.
 */
export function ControlSheet({
  catalogue,
  framework,
  open,
  onClose,
}: {
  catalogue: ApiCatalogue | undefined
  framework: Framework | undefined
  open: string | null
  onClose: () => void
}) {
  const [shown, forget] = useLatest(open)
  const control = framework?.controls.find((c) => c.id === shown)
  const phone = useIsMobile()
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet open={open !== null && !!control} onOpenChange={(o) => !o && onClose()} onOpenChangeComplete={(o) => !o && forget()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        initialFocus={body}
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {control && framework && catalogue && <ControlBody catalogue={catalogue} framework={framework} control={control} />}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function ControlBody({ catalogue, framework, control }: { catalogue: ApiCatalogue; framework: Framework; control: ApiCatalogueControl }) {
  const g = useConsole()
  const tests = useAuditTests(g.can.audit)
  const evidenceItems = useEvidenceItems(g.can.audit)
  const id = React.useId()
  const items = control.evidence.map((e) => catalogue.evidence.find((x) => x.id === e) ?? { id: e, name: e, kind: "snapshot" as const, description: "" })
  const gaps = control.gaps.map((n) => catalogue.gaps.find((x) => x.number === n) ?? { number: n, title: `Gap ${n}`, status: "open" as const, against: [] })
  const testList = control.tests
    .map((t) => {
      const ran = tests.data?.[t]
      return { id: t, title: ran?.title ?? catalogue.tests.find((x) => x.id === t)?.title ?? t, ran }
    })
    .sort((a, b) => testOrder({ status: a.ran?.status ?? null }) - testOrder({ status: b.ran?.status ?? null }))
  const openGaps = gaps.filter((x) => x.status === "open").length
  const name = frameworkWord(framework.id)
  const status = CONTROL_SAID[control.status]

  return (
    <>
      <SheetHeader className="gap-1.5 px-4 pt-3.5 pb-3 pr-12 sm:pl-5 sm:pr-12">
        <Eyebrow className="text-foreground/60">
          {name} · {framework.edition}
        </Eyebrow>
        <SheetTitle className="text-xl font-semibold">
          <span className="font-mono">{control.id}</span> {control.title}
        </SheetTitle>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          <Mark said={status} className="font-medium" />
          <span className="text-xs text-muted-foreground tabular-nums">
            <span>{COVERAGE_WORD[control.coverage]} coverage</span> · {plural(items.length, "evidence item")} · {plural(testList.length, "audit test")} ·{" "}
            {plural(gaps.length, "known gap")}
          </span>
        </div>
        <SheetDescription className="text-xs">Summarised by guardian; the framework&apos;s own text is authoritative.</SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto border-t px-4 pt-4 pb-6 sm:px-5">
        <SheetSection id={`${id}-requirement`} title="Requirement">
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm max-sm:grid-cols-[6.5rem_minmax(0,1fr)]">
            <dt className="text-xs/5 text-muted-foreground">Test status</dt>
            <dd>
              {control.status === "untested"
                ? "Untested: no audit test is mapped to it"
                : `${status.word}, the worst of its ${plural(testList.length, "audit test")}`}
            </dd>
            <dt className="text-xs/5 text-muted-foreground">Coverage</dt>
            <dd>
              {control.coverage === "partial"
                ? "Partial: guardian's records provide part of the evidence; the rest comes from your organisation"
                : "Full: guardian's records provide the evidence"}
            </dd>
            <dt className="text-xs/5 text-muted-foreground">Mapping</dt>
            <dd>
              <span className="font-mono text-xs">{catalogue.version}</span> · guidance for your compliance owner and auditor to review
            </dd>
          </dl>
          {control.note && <Note className="text-sm">{control.note}</Note>}
        </SheetSection>

        <SheetSection
          id={`${id}-evidence`}
          title="Evidence"
          meta={String(items.length)}
          action={
            <Link href={evidencePageHref({ framework: framework.id })} className={cn(linkText, "text-xs font-medium")}>
              Choose a period in Evidence
            </Link>
          }
        >
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No evidence items are mapped to this requirement.</p>
          ) : (
            <ul aria-label="Evidence" className="divide-y border">
              {items.map((e) => {
                const live = evidenceItems.data?.[e.id]
                const unavailable = live !== undefined && !live.available
                return (
                  <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3 py-2.5">
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-sm font-medium">{e.name}</span>
                        <span className="text-xs text-muted-foreground">{KIND_WORD[e.kind]}</span>
                      </span>
                      {e.description && <span className="text-xs text-foreground/60">{e.description}</span>}
                      <span className="text-xs text-muted-foreground">{reachOf(e) === "period" ? ALL_RECORDS : REACH_WORD[reachOf(e)]}</span>
                    </span>
                    {unavailable ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button variant="outline" size="sm" disabled focusableWhenDisabled className="data-disabled:opacity-50">
                              <DownloadIcon data-icon="inline-start" />
                              Download
                            </Button>
                          }
                        />
                        <TooltipContent>Not available in this version of guardian.</TooltipContent>
                      </Tooltip>
                    ) : (
                      <a href={evidenceHref(e.id)} download aria-label={`Download ${e.name}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                        <DownloadIcon data-icon="inline-start" />
                        Download
                      </a>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </SheetSection>

        <SheetSection
          id={`${id}-tests`}
          title="Audit tests"
          meta={String(testList.length)}
          action={
            <Link href={testsHref({ framework: framework.id })} className={cn(linkText, "text-xs font-medium")}>
              All tests
            </Link>
          }
        >
          {testList.length === 0 ? (
            <p className="text-sm text-muted-foreground">No audit test is mapped to this requirement.</p>
          ) : (
            <ul aria-label="Audit tests" className="divide-y border">
              {testList.map((t) => (
                <li key={t.id} className="grid min-h-10 grid-cols-[8.5rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-sm max-sm:grid-cols-[minmax(0,1fr)_auto]">
                  <Mark said={testSaid(t.ran?.status ?? null)} className="max-sm:col-span-2" />
                  <Link href={testsHref({ test: t.id })} className="min-w-0 underline-offset-4 outline-none hover:underline focus-visible:underline">
                    {t.title}
                  </Link>
                  {t.ran ? (
                    <span className="font-mono text-xs tabular-nums">
                      <span className={cn(!t.ran.found && "text-muted-foreground")}>{t.ran.found}</span>
                      <span className="text-muted-foreground"> of {t.ran.total}</span>
                    </span>
                  ) : (
                    <span />
                  )}
                </li>
              ))}
            </ul>
          )}
        </SheetSection>

        <SheetSection
          id={`${id}-gaps`}
          title="Known gaps"
          meta={gaps.length ? `${openGaps} open` : undefined}
          info={{
            label: "About known gaps",
            text: "Limitations documented in guardian's compliance document, each mapped to the requirements it affects. Every evidence pack includes them.",
          }}
        >
          {gaps.length === 0 ? (
            <p className="text-sm text-muted-foreground">No known gaps are recorded against this requirement.</p>
          ) : (
            <ul aria-label="Known gaps" className="divide-y border">
              {gaps.map((x) => (
                <li key={x.number} className="grid min-h-10 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-sm">
                  <span className="font-mono text-xs text-foreground/60">Gap {x.number}</span>
                  <span className="min-w-0">{x.title}</span>
                  <Mark said={GAP_SAID[x.status]} className="text-xs" />
                </li>
              ))}
            </ul>
          )}
        </SheetSection>
      </div>

      <SheetFooter className="mt-0 flex-row flex-wrap items-center border-t bg-muted/50 px-4 py-3 sm:px-5">
        <span className="mr-auto text-xs text-foreground/60">Each pack includes every file with its SHA-256 digest, signed.</span>
        <Button onClick={() => g.openModal({ kind: "evidence-pack", frameworks: [framework.id] })}>
          <PackageIcon data-icon="inline-start" />
          Build evidence pack for {name}
        </Button>
      </SheetFooter>
    </>
  )
}
