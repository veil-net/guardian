"use client"

import * as React from "react"
import Link from "next/link"
import { DownloadIcon, PackageIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import {
  CONTROL_SAID,
  COVERAGE_WORD,
  evidencePageHref,
  frameworkWord,
  GAP_SAID,
  Mark,
  REACH_WORD,
  reachOf,
  testSaid,
  testsHref,
  type Framework,
} from "@/components/console/audit/vocabulary"
import { Note } from "@/components/console/primitives"
import { linkText } from "@/components/console/protect/overview-panels"
import { evidenceHref, useAuditTests } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiCatalogue, ApiCatalogueControl } from "@/lib/guardian/api-types"

/**
 * One requirement in guardian's mapping: what it asks in guardian's words, its
 * status from its tests, the evidence that bears on it (each a download), the
 * tests, and the known gaps against it. 672 wide, from the right; from the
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
  const items = control.evidence.map((id) => catalogue.evidence.find((e) => e.id === id) ?? { id, name: id, kind: "snapshot" as const, description: "" })
  const gaps = control.gaps.map((n) => catalogue.gaps.find((x) => x.number === n) ?? { number: n, title: `Gap ${n}`, status: "open" as const, against: [] })
  const testList = control.tests.map((id) => {
    const ran = tests.data?.find((t) => t.id === id)
    return { id, title: ran?.title ?? catalogue.tests.find((t) => t.id === id)?.title ?? id, ran }
  })

  return (
    <>
      <SheetHeader className="gap-1.5 border-b pr-12">
        <span className="text-xs font-medium text-muted-foreground">
          {frameworkWord(framework.id)} · {framework.edition}
        </span>
        <SheetTitle className="text-lg font-semibold">
          <span className="font-mono">{control.id}</span> {control.title}
        </SheetTitle>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Its tests</span>
            <Mark said={CONTROL_SAID[control.status]} />
          </span>
          <Badge variant={control.coverage === "partial" ? "outline" : "secondary"}>{COVERAGE_WORD[control.coverage]}</Badge>
          <SheetDescription className="text-xs">In guardian&apos;s words; the framework&apos;s text is its own.</SheetDescription>
        </div>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
        {control.note && <Note className="text-sm">{control.note}</Note>}

        <section aria-labelledby="control-evidence" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 id="control-evidence" className="text-sm font-semibold">
              Evidence
            </h3>
            <Link href={evidencePageHref({ framework: framework.id })} className="text-xs text-primary underline-offset-4 hover:underline dark:text-sidebar-primary">
              For a period, on Evidence
            </Link>
          </div>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Guardian holds no file for it.</p>
          ) : (
            <ul aria-label="Evidence" className="divide-y border">
              {items.map((e) => (
                <li key={e.id} className="flex items-start gap-3 px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{e.name}</span>
                    {e.description && <span className="block text-xs text-muted-foreground">{e.description}</span>}
                    <span className="mt-0.5 block text-xs">{reachOf(e) === "period" ? "Every record to now" : REACH_WORD[reachOf(e)]}</span>
                  </span>
                  <a
                    href={evidenceHref(e.id)}
                    download
                    aria-label={`Download ${e.name}`}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0")}
                  >
                    <DownloadIcon data-icon="inline-start" />
                    Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="control-tests" className="flex flex-col gap-2">
          <h3 id="control-tests" className="text-sm font-semibold">
            Tests
          </h3>
          {testList.length === 0 ? (
            <p className="text-sm text-muted-foreground">No test of guardian&apos;s bears on it: it is untested.</p>
          ) : (
            <ul aria-label="Tests" className="divide-y border">
              {testList.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <Mark said={testSaid(t.ran?.status ?? null)} className="w-36 shrink-0" />
                  <Link href={testsHref({ test: t.id })} className={cn(linkText, "min-w-0 flex-1")}>
                    {t.title}
                  </Link>
                  {t.ran && (
                    <span className="font-mono text-xs text-muted-foreground">
                      {t.ran.found} of {t.ran.total}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="control-gaps" className="flex flex-col gap-2">
          <h3 id="control-gaps" className="text-sm font-semibold">
            Known gaps
          </h3>
          {gaps.length === 0 ? (
            <p className="text-sm text-muted-foreground">None of guardian&apos;s known gaps is against it.</p>
          ) : (
            <ul aria-label="Known gaps" className="divide-y border">
              {gaps.map((x) => (
                <li key={x.number} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">Gap {x.number}</span>
                  <span className="min-w-0 flex-1">{x.title}</span>
                  <Mark said={GAP_SAID[x.status]} className="text-xs" />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <SheetFooter className="flex-row flex-wrap items-center gap-2 border-t">
        <span className="mr-auto text-xs text-muted-foreground">A pack holds every file with its SHA-256, signed.</span>
        <Button onClick={() => g.openModal({ kind: "evidence-pack", frameworks: [framework.id] })}>
          <PackageIcon data-icon="inline-start" />
          Build a pack for {frameworkWord(framework.id)}
        </Button>
      </SheetFooter>
    </>
  )
}
