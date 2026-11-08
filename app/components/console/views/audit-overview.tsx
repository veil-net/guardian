"use client"

import type * as React from "react"
import Link from "next/link"
import { ChevronRightIcon, InfoIcon, PackageIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Overdue } from "@/components/console/audit/test-controls"
import {
  auditHref,
  CONTROL_SAID,
  controlsHref,
  frameworksWords,
  frameworkWord,
  Mark,
  PACK_SAID,
  periodWords,
  REQUEST_SAID,
  reviewsHref,
  testOrder,
  testSaid,
  testsHref,
  type Framework,
} from "@/components/console/audit/vocabulary"
import { NeedsAuditor } from "@/components/console/discover/scope"
import {
  FactFlow,
  FigureStrip,
  KeyFigure,
  linkText,
  Loading,
  Meter,
  MixBar,
  MixLegend,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  type StripFigure,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import {
  packManifestHref,
  useAuditCatalogue,
  useAuditDetails,
  useAudits,
  useAuditTests,
  useEvidenceItems,
  usePacks,
  useReviews,
  useSigningKeys,
} from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuditTest } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"

/** How many rows an overview's card lists before it leads to its page. */
const LISTED = 6

/**
 * Audit's overview: each framework's requirements by their tests' status, how
 * guardian's own tests stand, the latest access review, what outside auditors
 * are waiting on, the packs built and what evidence can be made. Every figure
 * is a read the console already makes. Guardian supplies the evidence; it
 * certifies nothing. Auditor and up.
 */
export function AuditOverviewView() {
  const g = useConsole()
  const header = (
    <PageHeader title="Audit" description="Evidence from this guardian, mapped to compliance frameworks.">
      {g.can.audit && (
        <>
          <Link href="/audit/evidence" className={buttonVariants({ variant: "outline" })}>
            Evidence library
          </Link>
          <Button onClick={() => g.openModal({ kind: "evidence-pack" })}>
            <PackageIcon data-icon="inline-start" />
            Build evidence pack
          </Button>
        </>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Evidence and audit test results are available to the Auditor, Manager and Admin roles."
      />
    )
  return (
    <Page>
      {header}
      <ProductPages product="audit" />
      <Note className="flex items-start gap-2 text-foreground ring-1 ring-foreground/10">
        <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span>
          Guardian supplies evidence; it does not certify compliance.{" "}
          <span className="text-foreground/60">Control ownership, policies and attestation remain with your organisation and its auditor.</span>
        </span>
      </Note>
      <Frameworks />
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <TestsCard className="lg:col-span-2" />
        <div className="flex min-w-0 flex-col gap-4">
          <ReviewCard />
          <RequestsCard />
        </div>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <PacksCard className="lg:col-span-2" />
        <EvidenceCard />
      </div>
    </Page>
  )
}

/** A framework's requirements by their status, worst first, each part with its words. */
function statusParts(f: Framework): { key: string; label: string; value: number; tone: Tone }[] {
  return (["failing", "attention", "passing", "untested"] as const).map((s) => ({
    key: s,
    label: CONTROL_SAID[s].word,
    value: f.controls.filter((c) => c.status === s).length,
    tone: CONTROL_SAID[s].tone,
  }))
}

/** Each framework: how many requirements guardian holds evidence for, of how many, and how their tests stand. */
function Frameworks() {
  const g = useConsole()
  const catalogue = useAuditCatalogue(g.can.audit)
  if (catalogue.isPending) return <Loading label="Loading catalogue…" lines={3} className="rounded-xl bg-card p-4 ring-1 ring-foreground/10" />
  if (catalogue.error) return <Note>{catalogue.error.message}</Note>
  const figures: StripFigure[] = (catalogue.data?.frameworks ?? []).map((f) => {
    const parts = statusParts(f)
    const [failing, attention, passing] = parts.map((p) => p.value)
    const partial = f.controls.filter((c) => c.coverage === "partial").length
    return {
      key: f.id,
      label: frameworkWord(f.id),
      value: f.controls.length,
      of: `of ${f.controls.length + f.outside.length} mapped`,
      href: controlsHref({ framework: f.id }),
      // Nothing failing is not everything passing: on a fresh stack no test has run yet.
      note:
        [failing && `${failing} failing`, attention && `${attention} need attention`].filter(Boolean).join(" · ") ||
        (passing ? "All tests passing" : "Untested"),
      children: (
        <>
          <MixBar
            className="mt-1"
            parts={parts}
            label={`${frameworkWord(f.id)} requirements by test status: ${parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`}
          />
          <span className="text-xs text-muted-foreground">
            Coverage: {f.controls.length - partial} full · {partial} partial
          </span>
        </>
      ),
    }
  })
  return <FigureStrip label="Frameworks" figures={figures} className="lg:grid-cols-3 xl:grid-cols-6" />
}

/** What a test found, said in a line: how many, since when, who answers, and whether it is overdue. */
function testLine(t: ApiAuditTest) {
  return [
    `Exceptions: ${t.found} of ${t.total}`,
    t.since && t.status !== "passing" ? `since ${fdate(t.since)}` : null,
    t.owner ? `owner: ${t.owner}` : null,
  ]
    .filter(Boolean)
    .join(" · ")
}

/** How guardian's tests stand, and those to look at, worst first. */
function TestsCard({ className }: { className?: string }) {
  const g = useConsole()
  const tests = useAuditTests(g.can.audit)
  const all = Object.values(tests.data ?? {}).sort((a, b) => Number(b.overdue) - Number(a.overdue) || testOrder(a) - testOrder(b) || a.title.localeCompare(b.title))
  const parts = (["failing", "attention", "passing"] as const).map((s) => ({
    key: s,
    label: testSaid(s).word,
    value: all.filter((t) => t.status === s).length,
    tone: testSaid(s).tone,
  }))
  const look = all.filter((t) => t.status !== "passing")
  const shown = look.slice(0, LISTED)

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Tests"
        meta="Run against guardian's records"
        action={
          <Link href="/audit/tests" className={linkText}>
            All {all.length || ""} tests
          </Link>
        }
      />
      {tests.isPending ? (
        <Loading label="Loading tests…" lines={4} className="p-4" />
      ) : tests.error ? (
        <Note>{tests.error.message}</Note>
      ) : (
        <>
          <div className="flex flex-col gap-2 border-b px-4 py-3">
            <MixBar parts={parts} label={`Tests: ${parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`} />
            <MixLegend parts={parts} />
          </div>
          {shown.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">All tests passing. Results are retained as evidence.</p>
          ) : (
            <ul aria-label="Tests requiring review" className="divide-y">
              {shown.map((t) => (
                <li key={t.id}>
                  <Link
                    href={testsHref({ test: t.id })}
                    className="flex items-start gap-3 px-4 py-2.5 outline-none hover:bg-muted/50 focus-visible:bg-muted active:bg-muted"
                  >
                    <Mark said={testSaid(t.status)} className="w-36 shrink-0 text-sm max-sm:hidden" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">
                        {t.title}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <Mark said={testSaid(t.status)} className="text-foreground sm:hidden" />
                        {testLine(t)}
                        {t.overdue && <Overdue />}
                      </span>
                    </span>
                    <ChevronRightIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
              {look.length > shown.length && (
                <li className="px-4 py-2.5">
                  {/* Failing, needing attention and not yet run: every test, worst first, holds them all. */}
                  <Link href={testsHref()} className={linkText}>
                    {look.length - shown.length} more requiring review
                  </Link>
                </li>
              )}
            </ul>
          )}
        </>
      )}
    </Card>
  )
}

/** The latest access review: open with how far it has got, or closed, by whom, and whether anyone else could have. */
function ReviewCard() {
  const g = useConsole()
  const reviews = useReviews(g.can.audit)
  const all = Object.values(reviews.data ?? {}).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const r = all.find((x) => x.status === "open") ?? all[0]
  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Access review"
        action={
          <Link href="/audit/reviews" className={linkText}>
            All reviews
          </Link>
        }
      />
      {reviews.isPending ? (
        <Loading label="Loading access reviews…" lines={3} className="p-4" />
      ) : reviews.error ? (
        <Note>{reviews.error.message}</Note>
      ) : !r ? (
        <div className="flex flex-col items-start gap-2 px-4 py-3 text-sm text-muted-foreground">
          No access review yet. Evidence packs record the access review item as unavailable.
          {g.can.realm && (
            <Button variant="outline" size="sm" onClick={() => g.openModal({ kind: "start-review" })}>
              Start access review
            </Button>
          )}
        </div>
      ) : (
        <Link href={reviewsHref(r.id)} className="flex flex-col gap-2 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:bg-muted">
          <span className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{r.title}</span>
            <Mark said={r.status === "open" ? { tone: "warn", word: "Open" } : { tone: "ok", word: "Closed" }} className="shrink-0 text-xs" />
          </span>
          <span className="flex items-center gap-2">
            <Meter value={r.items ? (r.decided / r.items) * 100 : 0} tone="ok" label={`${r.title}: ${r.decided} of ${r.items} decided`} />
            <span className="w-16 shrink-0 text-right font-mono text-xs">
              {r.decided} of {r.items}
            </span>
          </span>
          <span className="text-xs text-muted-foreground">
            {r.status === "open" ? `Started by ${r.startedBy}, ${fdate(r.startedAt)}` : `Closed by ${r.closedBy}${r.closedAt ? `, ${fdate(r.closedAt)}` : ""}`}
          </span>
          {r.noIndependentReviewer && (
            <Badge variant="outline" className="w-fit">
              No independent reviewer
            </Badge>
          )}
        </Link>
      )}
    </Card>
  )
}

/** What outside auditors wait on: every unanswered request in an open audit. */
function RequestsCard() {
  const g = useConsole()
  const audits = useAudits(g.can.audit)
  const open = Object.values(audits.data ?? {}).filter((a) => a.status === "open")
  const details = useAuditDetails(
    open.map((a) => a.id),
    g.can.audit
  )
  const waiting = details.data
    .flatMap((a) => a.requests.filter((r) => r.status === "open").map((r) => ({ a, r })))
    .sort((x, y) => x.r.raisedAt.localeCompare(y.r.raisedAt))
  const shown = waiting.slice(0, LISTED)

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Auditor requests"
        meta={audits.data ? `${open.length} open audit${open.length === 1 ? "" : "s"}` : undefined}
        action={
          <Link href="/audit/audits" className={linkText}>
            All audits
          </Link>
        }
      />
      {audits.isPending || details.pending ? (
        <Loading label="Loading audits…" lines={3} className="p-4" />
      ) : (audits.error ?? details.error) ? (
        <Note>{(audits.error ?? details.error)!.message}</Note>
      ) : shown.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">{open.length ? "No open requests." : "No open audits."}</p>
      ) : (
        <ul aria-label="Open requests" className="divide-y">
          {shown.map(({ a, r }) => (
            <li key={r.id}>
              <Link href={auditHref(a.id)} className="flex items-start gap-3 px-4 py-2.5 outline-none hover:bg-muted/50 focus-visible:bg-muted active:bg-muted">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">{r.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {a.name} · {r.raisedBy}, {fdate(r.raisedAt)}
                  </span>
                </span>
                <Mark said={REQUEST_SAID[r.status]} className="shrink-0 text-xs" />
              </Link>
            </li>
          ))}
          {waiting.length > shown.length && <li className="px-4 py-2.5 text-xs text-muted-foreground">{waiting.length - shown.length} more</li>}
        </ul>
      )}
    </Card>
  )
}

/** The latest packs built, with how each settled and its manifest as signed. */
function PacksCard({ className }: { className?: string }) {
  const g = useConsole()
  const packs = usePacks(g.can.audit)
  const shown = Object.values(packs.data ?? {})
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 3)
  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Recent evidence packs"
        meta="With signed manifests"
        action={
          <Link href="/audit/evidence#packs" className={linkText}>
            All packs
          </Link>
        }
      />
      {packs.isPending ? (
        <Loading label="Loading evidence packs…" lines={3} className="p-4" />
      ) : packs.error ? (
        <Note>{packs.error.message}</Note>
      ) : shown.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">No evidence packs built.</p>
      ) : (
        <ul aria-label="Recent evidence packs" className="divide-y">
          {shown.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm">
                  {frameworksWords(p.frameworks)} · {periodWords(p.period)}
                </span>
                <span className="block text-xs text-muted-foreground">
                  Built by {p.builtBy}, {fdate(p.startedAt)}
                </span>
              </span>
              <Mark said={PACK_SAID[p.status]} className="text-xs" />
              {p.status === "complete" && (
                <a href={packManifestHref(p.id)} download className="text-xs text-primary underline-offset-4 hover:underline dark:text-sidebar-primary" aria-label={`Manifest for the pack built ${fdate(p.startedAt)}`}>
                  Manifest
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** Whether each item can be made now, guardian's own known gaps, and the keys a pack is signed with. */
function EvidenceCard() {
  const g = useConsole()
  const items = useEvidenceItems(g.can.audit)
  const catalogue = useAuditCatalogue(g.can.audit)
  const keys = useSigningKeys(g.can.audit)
  const all = Object.values(items.data ?? {})
  const ready = all.filter((e) => e.available)
  const unmade = all.filter((e) => !e.available)
  const gaps = catalogue.data?.gaps ?? []
  const openGaps = gaps.filter((x) => x.status === "open").length
  const inUse = Object.values(keys.data ?? {}).filter((k) => !k.retiredAt)

  let body: React.ReactNode
  if (items.isPending) body = <Loading label="Loading evidence…" lines={3} className="p-4" />
  else if (items.error) body = <Note>{items.error.message}</Note>
  else
    body = (
      <div className="flex flex-col gap-4 p-4">
        <KeyFigure value={ready.length} note={`of ${all.length} evidence items available`} />
        <FactFlow
          stack
          facts={[
            { key: "unmade", k: "Unavailable items", v: unmade.length ? unmade.map((e) => e.name).join(", ") : "None" },
            {
              key: "gaps",
              k: "Known gaps",
              v: (
                <span>
                  <span className="font-mono">{openGaps}</span> open of {gaps.length}, included in every pack
                </span>
              ),
            },
            {
              key: "keys",
              k: "Pack signing algorithms",
              v: inUse.length ? inUse.map((k) => k.algorithm).join(" and ") : keys.isPending ? "…" : "No active key",
            },
          ]}
        />
      </div>
    )

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Evidence"
        action={
          <Link href="/audit/evidence" className={linkText}>
            All evidence
          </Link>
        }
      />
      {body}
    </Card>
  )
}
