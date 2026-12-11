"use client"

import type * as React from "react"
import Link from "next/link"
import { DownloadIcon, PackageIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { AttentionList, type AttentionBand, type AttentionItem } from "@/components/console/attention-list"
import { refusalToDecide } from "@/components/console/audit/review-controls"
import { lastRun, Overdue } from "@/components/console/audit/test-controls"
import {
  AREA_WORD,
  auditHref,
  CONTROL_SAID,
  controlsHref,
  frameworksWords,
  frameworkWord,
  Mark,
  PACK_SAID,
  periodDays,
  periodWords,
  REQUEST_SAID,
  reviewSaid,
  reviewsHref,
  testsHref,
  type Framework,
} from "@/components/console/audit/vocabulary"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { TileStrip, type Tile, type TileCount } from "@/components/console/figure-tiles"
import { InfoTip } from "@/components/console/info-tip"
import { KeyFigure, linkText, Loading, Meter, Page, PageHeader, PanelHeader, StatusDot } from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import {
  packManifestHref,
  useAuditCatalogue,
  useAuditDetails,
  useAudits,
  useAuditTests,
  useEvidenceItems,
  usePacks,
  useReview,
  useReviews,
  useSigningKeys,
} from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiPack, ApiReview } from "@/lib/guardian/api-types"
import { fdate, ftime, plural } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"
import { ReadError, retryAll } from "@/components/console/states"
import { NoMatch } from "@/components/console/data-toolbar"

/** How many rows a side panel lists before it leads to its page. */
const LISTED = 5

/**
 * Audit's overview: each framework's mapped requirements by their tests'
 * status and coverage, as aligned tiles; the tests needing attention, worst
 * first, each opened from its row; beside them the access review in
 * progress, what outside auditors wait on, and the packs built. Every figure
 * is a read the console already makes. Guardian supplies the evidence and a
 * mapping for the deployer's auditor to review; it certifies nothing.
 * Auditor and up.
 */
export function AuditOverviewView() {
  const g = useConsole()
  const header = (
    <PageHeader title="Audit" description="Evidence and audit tests from this guardian, mapped to six frameworks.">
      {g.can.audit && (
        <Button onClick={() => g.openModal({ kind: "evidence-pack" })}>
          <PackageIcon data-icon="inline-start" />
          Build evidence pack
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Evidence and audit test results are available to the Auditor and Admin roles."
      />
    )
  return (
    <Page>
      {header}
      <ProductPages product="audit" />
      <Frameworks />
      <div className="flex flex-wrap items-start gap-4">
        <TestsNeedingAttention className="min-w-0 grow-999 basis-140" />
        <div className="flex min-w-0 grow basis-88 flex-col gap-4">
          <ReviewCard />
          <RequestsCard />
          <PacksCard />
        </div>
      </div>
    </Page>
  )
}

/** A framework's requirements by status, worst first: how many failing, needing attention, passing and untested. */
function statusCounts(f: Framework) {
  const n = (s: Framework["controls"][number]["status"]) => f.controls.filter((c) => c.status === s).length
  return { failing: n("failing"), attention: n("attention"), passing: n("passing"), untested: n("untested") }
}

/** What a framework's tile counts: what is wrong first; with nothing wrong, what passes; with nothing run, what is untested. */
function frameworkCounts({ failing, attention, passing, untested }: ReturnType<typeof statusCounts>): TileCount[] {
  if (failing || attention)
    return [
      ...(failing ? [{ key: "failing", tone: CONTROL_SAID.failing.tone, n: failing, word: "failing" }] : []),
      ...(attention ? [{ key: "attention", tone: CONTROL_SAID.attention.tone, n: attention, word: attention === 1 ? "needs attention" : "need attention" }] : []),
    ]
  // Nothing failing is not everything passing: on a fresh stack no test has run yet.
  if (passing) return [{ key: "passing", tone: CONTROL_SAID.passing.tone, n: passing, word: "passing" }]
  return [{ key: "untested", tone: CONTROL_SAID.untested.tone, n: untested, word: "untested" }]
}

/** Each framework: how many of its requirements guardian maps, of how many, how their tests stand, and how fully they are evidenced. */
function Frameworks() {
  const g = useConsole()
  const catalogue = useAuditCatalogue(g.can.audit)
  const tiles: Tile[] = (catalogue.data?.frameworks ?? []).map((f) => {
    const s = statusCounts(f)
    const partial = f.controls.filter((c) => c.coverage === "partial").length
    const name = frameworkWord(f.id)
    return {
      key: f.id,
      area: name,
      action: { href: controlsHref({ framework: f.id }), label: "Open", name: `${name} controls` },
      figure: f.controls.length,
      context: `of ${f.controls.length + f.outside.length} mapped`,
      bar: {
        label: `${name} requirements by test status: ${s.failing} failing, ${s.attention} need attention, ${s.passing} passing, ${s.untested} untested`,
        parts: [
          { key: "failing", value: s.failing, tone: CONTROL_SAID.failing.tone },
          { key: "attention", value: s.attention, tone: CONTROL_SAID.attention.tone },
          { key: "passing", value: s.passing, tone: CONTROL_SAID.passing.tone },
          { key: "untested", value: s.untested, tone: CONTROL_SAID.untested.tone },
        ],
      },
      counts: frameworkCounts(s),
      foot: `Coverage · ${f.controls.length - partial} full · ${partial} partial`,
    }
  })
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
        <h2 className="text-sm font-semibold">Frameworks</h2>
        {catalogue.data && (
          <span className="text-xs text-muted-foreground">
            Guardian&apos;s mapping <span className="font-mono">{catalogue.data.version}</span>
          </span>
        )}
        <span className="inline-flex items-center gap-1 text-xs text-foreground/60 sm:ml-auto">
          Guardian supplies evidence; it does not certify compliance.
          <InfoTip label="About this notice">Control ownership, policies and attestation remain with your organisation and its auditor.</InfoTip>
        </span>
      </div>
      {catalogue.isPending ? (
        <Loading label="Loading catalogue…" shape="figures" lines={4} className="bg-card ring-1 ring-foreground/10" />
      ) : catalogue.error ? (
        <ReadError title="The catalogue could not be loaded" error={catalogue.error} retry={catalogue} className="bg-card ring-1 ring-foreground/10" />
      ) : (
        <TileStrip label="Frameworks" tiles={tiles} min="11rem" />
      )}
    </div>
  )
}

/** The tests' groups, worst first, each its own word for many in the header's badge. */
const TEST_BANDS: AttentionBand[] = [
  { key: "failing", word: "Failing", tone: "bad" },
  { key: "attention", word: "Needs attention", many: "Need attention", tone: "warn" },
  { key: "none", word: "Not run", tone: "muted" },
]

/** Guardian's tests that are not passing, by status, overdue first within each, each leading to its sheet. */
function TestsNeedingAttention({ className }: { className?: string }) {
  const g = useConsole()
  const tests = useAuditTests(g.can.audit)
  const title = "Tests needing attention"
  if (tests.isPending)
    return (
      <Card className={cn("gap-0 py-0", className)}>
        <PanelHeader title={title} />
        <Loading label="Loading tests…" shape="rows" lines={4} />
      </Card>
    )
  if (tests.error)
    return (
      <Card className={cn("gap-0 py-0", className)}>
        <PanelHeader title={title} />
        <ReadError title="Tests could not be loaded" error={tests.error} retry={tests} />
      </Card>
    )
  const all = Object.values(tests.data ?? {})
  const look = all
    .filter((t) => t.status !== "passing")
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.title.localeCompare(b.title))
  const ran = lastRun(all)
  const items: AttentionItem[] = look.map((t) => ({
    key: t.id,
    level: t.status === "failing" ? "critical" : t.status === "attention" ? "high" : "low",
    band: t.status ?? "none",
    area: AREA_WORD[t.area],
    title: t.title,
    sub: (
      <>
        Exceptions <span className="tabular-nums">{t.found}</span> of <span className="tabular-nums">{t.total}</span> · {t.owner ?? "Unassigned"}
        {t.overdue && (
          <>
            {" "}
            · <Overdue className="align-bottom" />
          </>
        )}
      </>
    ),
    cells: [
      <span key="area" className="text-foreground/60">
        {AREA_WORD[t.area]}
      </span>,
      <span key="since" className="tabular-nums">
        {t.since ? fdate(t.since) : "—"}
      </span>,
    ],
    action: "Open test",
    name: t.title,
    href: testsHref({ test: t.id }),
  }))
  return (
    <AttentionList
      className={className}
      title={title}
      noun="test"
      items={items}
      bands={TEST_BANDS}
      columns={[
        { key: "area", label: "Area", width: "5rem" },
        { key: "since", label: "Since", width: "6.5rem", align: "end" },
      ]}
      actionWidth="6.5rem"
      meta={`${look.length} of ${all.length}${ran ? ` · last run ${ftime(ran)} UTC` : ""}`}
      empty="All tests passing. Results are retained as evidence."
      action={
        <Link href="/audit/tests" className={cn(linkText, "text-xs font-medium")}>
          All tests
        </Link>
      }
    />
  )
}

/** The access review in progress, or the latest: how far it has got, its period, who started it and what is left. */
function ReviewCard() {
  const g = useConsole()
  const reviews = useReviews(g.can.audit)
  const all = Object.values(reviews.data ?? {}).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const r = all.find((x) => x.status === "open") ?? all[0]
  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Access review"
        meta={r ? (r.status === "open" ? "In progress" : "Latest") : undefined}
        action={
          <Link href="/audit/reviews" className={cn(linkText, "text-xs font-medium")}>
            All reviews
          </Link>
        }
      />
      {reviews.isPending ? (
        <Loading label="Loading access reviews…" lines={3} className="p-4" />
      ) : reviews.error ? (
        <ReadError title="Access reviews could not be loaded" error={reviews.error} retry={reviews} />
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
        <ReviewSummary r={r} />
      )}
    </Card>
  )
}

function ReviewSummary({ r }: { r: ApiReview }) {
  const g = useConsole()
  const open = r.status === "open"
  const undecided = r.items - r.decided
  return (
    <div className="flex flex-col gap-3 p-4">
      <span className="flex items-center gap-2">
        <Link href={reviewsHref(r.id)} className="min-w-0 truncate text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:underline">
          {r.title}
        </Link>
        <Mark said={reviewSaid(r)} className="ml-auto shrink-0 text-xs" />
      </span>
      <KeyFigure size="lg" value={r.decided} note={`of ${plural(r.items, "account")} decided`} />
      <Meter value={r.items ? (r.decided / r.items) * 100 : 0} tone="ok" label={`${r.title}: ${r.decided} of ${r.items} decided`} />
      <dl className="mt-1 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
        <dt className="text-muted-foreground">Period</dt>
        <dd>{periodWords(r.period)}</dd>
        <dt className="text-muted-foreground">Started</dt>
        <dd>
          <span className="font-mono">{r.startedBy}</span>, {fdate(r.startedAt)}
        </dd>
        {open ? (
          <>
            <dt className="text-muted-foreground">Undecided</dt>
            <dd className="tabular-nums">
              {plural(undecided, "account")}
              {g.can.realm && undecided > 0 && <Decidable id={r.id} />}
            </dd>
          </>
        ) : (
          <>
            <dt className="text-muted-foreground">Closed</dt>
            <dd>
              <span className="font-mono">{r.closedBy}</span>
              {r.closedAt ? `, ${fdate(r.closedAt)}` : ""}
            </dd>
          </>
        )}
      </dl>
      {r.noIndependentReviewer && (
        <Badge variant="outline" className={cn("w-fit", toneBadge.muted)}>
          No independent reviewer
        </Badge>
      )}
      <Link href={reviewsHref(r.id)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "self-start")}>
        {open && g.can.realm ? "Continue review" : "Open review"}
      </Link>
    </div>
  )
}

/** How many of a review's undecided rows this admin may decide, as the API allows it. */
function Decidable({ id }: { id: string }) {
  const g = useConsole()
  const review = useReview(id, g.can.realm)
  if (!review.data) return null
  const r = review.data
  const mine = r.rows.filter((x) => !x.decision && !refusalToDecide(r, x, g.session.username)).length
  return <> · {mine} you can decide</>
}

/**
 * What outside auditors wait on: every unanswered request in an open audit,
 * the oldest first, each leading to itself on its audit's page. Only the
 * audits the list counts a request open in are read whole, for those requests.
 */
function RequestsCard() {
  const g = useConsole()
  const audits = useAudits(g.can.audit)
  const open = Object.values(audits.data ?? {}).filter((a) => a.status === "open")
  const details = useAuditDetails(
    open.filter((a) => a.requestCounts.open > 0).map((a) => a.id),
    g.can.audit
  )
  const waiting = details.data
    .flatMap((a) => a.requests.filter((r) => r.status === "open").map((r) => ({ a, r })))
    .sort((x, y) => x.r.raisedAt.localeCompare(y.r.raisedAt))
  const shown = waiting.slice(0, LISTED)
  // Managers answer; anyone else reads the request where it is.
  const verb = g.can.realm ? "Answer" : "Open"

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Auditor requests"
        meta={audits.data && !details.pending ? `${waiting.length} open · ${plural(open.length, "open audit")}` : undefined}
        action={
          <Link href="/audit/audits" className={cn(linkText, "text-xs font-medium")}>
            All audits
          </Link>
        }
      />
      {audits.isPending || details.pending ? (
        <Loading label="Loading audits…" shape="rows" lines={3} />
      ) : (audits.error ?? details.error) ? (
        <ReadError title="Audits could not be loaded" error={audits.error ?? details.error} retry={retryAll([audits, details])} />
      ) : shown.length === 0 ? (
        <p className="flex items-center gap-2.5 px-4 py-3 text-sm text-muted-foreground">
          <StatusDot tone="ok" className="size-2" />
          {open.length ? "No open requests." : "No open audits."}
        </p>
      ) : (
        <ul aria-label="Open requests" className="divide-y">
          {shown.map(({ a, r }) => (
            <li key={r.id} className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-x-2.5">
                  <span className="text-sm font-medium">{r.title}</span>
                  <Mark said={REQUEST_SAID[r.status]} className="text-xs" />
                </span>
                <span className="text-xs text-muted-foreground">
                  {a.name} · raised by <span className="font-mono">{r.raisedBy}</span>, {fdate(r.raisedAt)}
                </span>
              </span>
              <Link href={auditHref(a.id, r.id)} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                {verb}
                <span className="sr-only"> the request: {r.title}</span>
              </Link>
            </li>
          ))}
          {waiting.length > shown.length && <li className="px-4 py-2.5 text-xs text-muted-foreground">{waiting.length - shown.length} more</li>}
        </ul>
      )}
    </Card>
  )
}

/** The packs built lately, how each settled, its manifest or a way to build it again; what can be made, and the gaps every pack carries. */
function PacksCard() {
  const g = useConsole()
  const packs = usePacks(g.can.audit)
  const items = useEvidenceItems(g.can.audit)
  const catalogue = useAuditCatalogue(g.can.audit)
  const keys = useSigningKeys(g.can.audit)
  const shown = Object.values(packs.data ?? {})
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 3)
  const signers = Object.values(keys.data ?? {}).filter((k) => !k.retiredAt)
  const all = Object.values(items.data ?? {})
  const ready = all.filter((e) => e.available).length
  const gaps = catalogue.data?.gaps ?? []
  const openGaps = gaps.filter((x) => x.status === "open").length
  const realmName = (id: string) => {
    const r = g.realmById(id)
    return r ? g.realmLabel(r) : id
  }
  const again = (p: ApiPack) => {
    const days = periodDays(p.period)
    g.openModal({
      kind: "evidence-pack",
      frameworks: p.frameworks.length ? p.frameworks : undefined,
      from: days.from || undefined,
      to: days.to || undefined,
      realms: p.realms.length ? p.realms : undefined,
    })
  }

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Recent evidence packs"
        meta={signers.length ? `Signed with ${signers.map((k) => k.algorithm).join(" and ")}` : undefined}
        action={
          <Link href="/audit/evidence#packs" className={cn(linkText, "text-xs font-medium")}>
            All packs
          </Link>
        }
      />
      {packs.isPending ? (
        <Loading label="Loading evidence packs…" shape="rows" lines={3} />
      ) : packs.error ? (
        <ReadError title="Evidence packs could not be loaded" error={packs.error} retry={packs} />
      ) : shown.length === 0 ? (
        <NoMatch className="py-6">No evidence packs built.</NoMatch>
      ) : (
        <ul aria-label="Recent evidence packs" className="divide-y border-b">
          {shown.map((p) => {
            const what = `${frameworksWords(p.frameworks)} · ${periodWords(p.period)}`
            const meta = [
              p.realms.length ? p.realms.map(realmName).join(", ") : "All realms",
              `${p.builtBy}, ${fdate(p.startedAt)}`,
              p.status === "aborted" ? p.error : null,
            ]
              .filter(Boolean)
              .join(" · ")
            return (
              <li key={p.id} className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2.5">
                    <span className="text-sm">{what}</span>
                    <Mark said={PACK_SAID[p.status]} className="text-xs" />
                  </span>
                  <span className="text-xs text-muted-foreground">{meta}</span>
                </span>
                <span className="text-right">
                  {p.status === "complete" ? (
                    <a
                      href={packManifestHref(p.id)}
                      download
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                      aria-label={`Manifest for the pack built ${fdate(p.startedAt)}`}
                    >
                      <DownloadIcon data-icon="inline-start" />
                      Manifest
                    </a>
                  ) : p.status === "aborted" ? (
                    <Button variant="outline" size="sm" onClick={() => again(p)}>
                      Build again
                      <span className="sr-only"> for {what}</span>
                    </Button>
                  ) : null}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {items.data && (
        <ul aria-label="Evidence" className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 py-3 text-xs">
          <li className="inline-flex items-center gap-1.5">
            <StatusDot tone={ready === all.length ? "ok" : "warn"} className="size-2" />
            <span className="tabular-nums">
              {ready} of {all.length} evidence items available
            </span>
          </li>
          {catalogue.data && (
            <li className="inline-flex items-center gap-1.5">
              <StatusDot tone="muted" className="size-2" />
              <span className="tabular-nums">
                {openGaps} of {gaps.length} known gaps open, in every pack
              </span>
            </li>
          )}
        </ul>
      )}
    </Card>
  )
}

