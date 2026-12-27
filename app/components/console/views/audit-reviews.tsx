"use client"

import * as React from "react"
import { DownloadIcon, PlusIcon, ScaleIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { closing, CloseReviewDialog, decidable, DecisionEdit, refusalToDecide, useAdminsNow } from "@/components/console/audit/review-controls"
import { Mark, periodWords, reviewSaid, reviewsHref } from "@/components/console/audit/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { TileCounts, type TileCount } from "@/components/console/figure-tiles"
import { InfoTip } from "@/components/console/info-tip"
import { pendingWord, roleWord } from "@/components/console/manage/vocabulary"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
  Loading,
  Meter,
  MixBar,
  Page,
  PageHeader,
  PanelHeader,
  Segmented,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { reviewCsvHref, useRefreshReviews, useReview, useReviews } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiReview, ApiReviewDetail, ApiReviewItem } from "@/lib/guardian/api-types"
import { fdate, plural } from "@/lib/guardian/format"
import { toneBadge, type Tone } from "@/lib/guardian/tone"
import { EmptyState, ReadError, type Retryable } from "@/components/console/states"

const head = tableHead
const cell = tableCell

/**
 * Access reviews: the review in the address (`?review=`), or the newest open
 * one, first -- how far it has got and who may still decide what, its
 * separation of duties said before anyone acts, each account with what bears
 * on keeping it and its decision in place, its CSV and its close; then every
 * review, newest first, each opening above. An admin starts, decides and
 * closes; auditors read.
 */
export function AuditReviewsView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Access reviews"
      description="Periodic review of every account's access, with a decision per account."
      info={{
        label: "About access reviews",
        text: "Decisions are recorded only; access changes are made in People. The latest review closed in a period is the access review evidence for that period.",
      }}
    >
      {g.can.realm && (
        <Button onClick={() => g.openModal({ kind: "start-review" })}>
          <PlusIcon data-icon="inline-start" />
          Start access review
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Access review records are available to the Auditor and Admin roles."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <ProductPages product="audit" />
      <Reviews />
    </Page>
  )
}

const parse = (sp: URLSearchParams) => ({ review: sp.get("review") ?? "" })

function Reviews() {
  const g = useConsole()
  const [params, set] = useAddressParams(parse, (p) => reviewsHref(p.review || undefined))
  const reviews = useReviews(g.can.audit)
  const all = Object.values(reviews.data ?? {}).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const chosen = all.find((r) => r.id === params.review) ?? all.find((r) => r.status === "open") ?? all[0]
  return (
    <>
      {chosen && <Review key={chosen.id} id={chosen.id} />}
      <AllReviews all={all} chosen={chosen?.id} pending={reviews.isPending} error={reviews.error} retry={reviews} onChoose={(id) => set({ review: id })} />
    </>
  )
}

/** Every review, newest first: its period, how far it got, how it stands, its CSV; the one above marked. */
function AllReviews({
  all,
  chosen,
  pending,
  error,
  retry,
  onChoose,
}: {
  all: ApiReview[]
  chosen?: string
  pending: boolean
  error?: Error | null
  retry: Retryable
  onChoose: (id: string) => void
}) {
  const refresh = useRefreshReviews(chosen)
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const rows = all.filter((r) => !q || `${r.title} ${r.startedBy} ${r.closedBy ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 10, q)
  const id = React.useId()

  return (
    <Card className={cn("gap-0 py-0", dataPanel)} aria-labelledby={id}>
      <PanelHeader title={<span id={id}>All reviews</span>} meta="Newest first · select one to open it above" />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Title or admin" label="Search reviews" />
        <TableRefresh refresh={refresh} label="Refresh access reviews" />
      </DataToolbar>
      <div className={dataPanelBody}>
      <ul aria-label="Reviews" className="divide-y md:hidden">
        {pageRows.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onChoose(r.id)}
              aria-current={r.id === chosen ? "true" : undefined}
              className="flex min-h-14 w-full flex-col gap-1 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted aria-[current=true]:bg-sidebar-accent"
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium">
                  <span className="sr-only">Open </span>
                  {r.title}
                </span>
                <Mark said={reviewSaid(r)} className="shrink-0 text-xs" />
              </span>
              <span className={cn("text-xs", r.id === chosen ? "text-foreground/60" : "text-muted-foreground")}>
                {r.decided} of {r.items} decided · started by {r.startedBy}, {fdate(r.startedAt)}
                {r.id === chosen ? " · shown above" : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Table className="min-w-200 text-sm max-md:hidden">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Review</TableHead>
            <TableHead className={cn(head, "w-52")}>Activity period</TableHead>
            <TableHead className={cn(head, "w-44")}>Decided</TableHead>
            <TableHead className={cn(head, "w-72")}>Status</TableHead>
            <TableHead className={cn(head, "w-14 text-right")}>
              <span className="sr-only">CSV</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableRows animateKey={`${pager.page}|${pager.size}`}>
          {pageRows.map((r) => {
            const current = r.id === chosen
            // Secondary words on the marked row's tint read at AA in the page's colour, softened.
            const quiet = current ? "text-foreground/60" : "text-muted-foreground"
            return (
              <TableRow
                key={r.id}
                aria-current={current ? "true" : undefined}
                aria-label={r.title}
                className={cn("hover:bg-muted/50", current && "bg-sidebar-accent shadow-[inset_2px_0_0_var(--sidebar-primary)] hover:bg-sidebar-accent")}
              >
                <TableCell className={cn(cell, "whitespace-normal")}>
                  <span className="flex flex-wrap items-center gap-x-2">
                    <button
                      type="button"
                      onClick={() => onChoose(r.id)}
                      className="cursor-pointer text-left font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
                    >
                      <span className="sr-only">Open </span>
                      {r.title}
                    </button>
                    {current && <span className={cn("text-xs", quiet)}>Shown above</span>}
                  </span>
                  <span className={cn("block text-xs", quiet)}>
                    Started by {r.startedBy}, {fdate(r.startedAt)}
                    {r.note ? ` · ${r.note}` : ""}
                  </span>
                </TableCell>
                <TableCell className={cn(cell, "text-xs tabular-nums")}>{periodWords(r.period)}</TableCell>
                <TableCell className={cell}>
                  <span className="flex items-center gap-2">
                    <Meter value={r.items ? (r.decided / r.items) * 100 : 0} tone="ok" label={`${r.title}: ${r.decided} of ${r.items} decided`} />
                    <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums">
                      {r.decided} of {r.items}
                    </span>
                  </span>
                </TableCell>
                <TableCell className={cn(cell, "whitespace-normal")}>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Mark said={reviewSaid(r)} />
                    {r.status === "closed" && (
                      <span className={cn("text-xs", quiet)}>
                        by {r.closedBy}
                        {r.closedAt ? `, ${fdate(r.closedAt)}` : ""}
                      </span>
                    )}
                  </span>
                  {r.noIndependentReviewer && <NoIndependentReviewer className="mt-1" />}
                </TableCell>
                <TableCell className={cn(cell, "text-right")}>
                  <a
                    href={reviewCsvHref(r.id)}
                    download
                    aria-label={`${r.title} as CSV`}
                    className="inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"
                  >
                    CSV
                  </a>
                </TableCell>
              </TableRow>
            )
          })}
        </TableRows>
      </Table>
      {pending && <Loading label="Loading access reviews…" shape="rows" lines={3} />}
      {!pending && error && <ReadError title="Access reviews could not be loaded" error={error} retry={retry} />}
      {!pending && !error && rows.length === 0 &&
        (all.length === 0 ? (
          <EmptyState icon={<ScaleIcon />} title="No access reviews" className="py-10">
            Start an access review to record keep, change, or remove decisions for every account.
          </EmptyState>
        ) : (
          <NoMatch detail={narrowedBy(query, [])} onClear={q ? () => setQuery("") : undefined}>
            No access reviews match.
          </NoMatch>
        ))}
      </div>
      {all.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}

/** Closed by its starter, or with a row no other admin could decide left undecided: the review's own record of the gap. */
function NoIndependentReviewer({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={cn(toneBadge.muted, className)}>
      No independent reviewer
    </Badge>
  )
}

type RowFilter = "all" | "open" | "decided"

/** One review, read with every row. */
function Review({ id }: { id: string }) {
  const g = useConsole()
  const review = useReview(id, g.can.audit)
  const r = review.data
  if (!r)
    return (
      <Card className="gap-0 py-0">
        <PanelHeader title="Access review" />
        {review.error ? (
          <ReadError title="The access review could not be loaded" error={review.error} retry={review} />
        ) : (
          <Loading label="Loading access review…" lines={5} className="p-4" />
        )}
      </Card>
    )
  return <ReviewCard r={r} />
}

/** Why a closed review had no independent reviewer, as the record says it. */
function independenceOf(r: ApiReviewDetail) {
  const undecided = r.rows.filter((x) => !x.decision).map((x) => x.username)
  if (r.closedBy === r.startedBy) return `Closed by ${r.startedBy}, who started it: no other admin was enabled.`
  if (undecided.length)
    return `Closed with ${undecided.join(" and ")} undecided: no other admin could decide ${undecided.length === 1 ? "it" : "them"}.`
  return null
}

/** The separation of duties, said before this admin acts on an open review. */
function dutiesOf(r: ApiReviewDetail, me: string, admins: string[]) {
  const mine = r.rows.find((x) => x.username === me)
  if (mine && !mine.decision && !decidable(r, mine, admins)) {
    const others = admins.filter((a) => a !== me)
    return others.length
      ? `Your account stays undecided: the only other admin, ${others.join(", ")}, started this review. Closing records no independent reviewer.`
      : "No other admin is enabled. You can close the review yourself; admin accounts stay undecided and the review records no independent reviewer."
  }
  if (r.startedBy === me)
    return admins.some((a) => a !== me)
      ? "You started this review. Another admin must decide your account and the admin accounts, and close the review."
      : "No other admin is enabled. You can close the review yourself; admin accounts stay undecided and the review records no independent reviewer."
  return null
}

function ReviewCard({ r }: { r: ApiReviewDetail }) {
  const g = useConsole()
  const refresh = useRefreshReviews(r.id)
  const me = g.session.username
  const admin = g.can.realm
  const open = r.status === "open"
  const [filter, setFilter] = React.useState<RowFilter>("all")
  const [query, setQuery] = React.useState("")
  const [closeOpen, setCloseOpen] = React.useState(false)
  const admins = useAdminsNow(r)
  const close = closing(r, me, admins)
  const q = query.trim().toLowerCase()
  const test = (x: ApiReviewItem) => filter === "all" || (filter === "open" ? !x.decision : !!x.decision)
  const rows = r.rows.filter(test).filter((x) => !q || `${x.username} ${roleWord(x.role)} ${x.note ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${q}`)
  const narrowed = filter !== "all" || q !== ""
  const titleId = React.useId()
  const whyId = React.useId()
  const duties = open && admin ? dutiesOf(r, me, admins) : null
  /** Why the close waits, the CSV and the close, at the review's head; a phone gives each half the width. */
  const actions = (
    <>
      {admin && open && close.refused && (
        <span id={whyId} className="text-xs text-muted-foreground max-md:basis-full">
          {close.refused}
        </span>
      )}
      <a href={reviewCsvHref(r.id)} download className={cn(buttonVariants({ variant: "outline" }), "max-md:flex-1")}>
        <DownloadIcon data-icon="inline-start" />
        Export CSV
      </a>
      {admin && open && (
        <Blocked reason={close.refused} className="max-md:flex-1">
          <Button
            disabled={!!close.refused}
            aria-describedby={close.refused ? whyId : undefined}
            className="w-full"
            onClick={() => setCloseOpen(true)}
          >
            Close review
          </Button>
        </Blocked>
      )}
    </>
  )
  const independence = !open && r.noIndependentReviewer ? independenceOf(r) : null

  return (
    <Card className={cn("gap-0 py-0", dataPanel)} aria-labelledby={titleId}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 p-4">
        <div className="flex min-w-0 grow basis-105 flex-col gap-1">
          <h2 id={titleId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-semibold">
            {r.title}
            <Mark said={reviewSaid(r)} className="text-sm font-normal" />
          </h2>
          <span className="text-xs text-muted-foreground">
            Started by {r.startedBy}, {fdate(r.startedAt)} · activity period {periodWords(r.period)}
            {r.status === "closed" && r.closedBy ? ` · closed by ${r.closedBy}${r.closedAt ? `, ${fdate(r.closedAt)}` : ""}` : ""}
            {r.note ? ` · ${r.note}` : ""}
          </span>
          {r.noIndependentReviewer && (
            <span className="mt-1 flex flex-wrap items-center gap-2">
              <NoIndependentReviewer />
              {independence && <span className="text-xs text-muted-foreground">{independence}</span>}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 max-md:w-full">{actions}</div>
      </div>

      <Progress r={r} me={me} admins={admins} admin={admin} />

      {duties && (
        <div role="note" className="flex items-start gap-2.5 border-t bg-foreground/24 px-4 py-2.5 text-xs dark:bg-foreground/16">
          <ScaleIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            <b className="font-semibold">Separation of duties.</b> {duties}
          </span>
        </div>
      )}

      <DataToolbar className="border-t">
        <TableSearch value={query} onChange={setQuery} placeholder="Username, role or note" label="Search accounts" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter accounts"
          value={filter}
          onValueChange={setFilter}
          items={[
            { value: "all", label: "All", count: r.rows.length },
            { value: "open", label: "Undecided", count: r.rows.filter((x) => !x.decision).length },
            { value: "decided", label: "Decided", count: r.rows.filter((x) => !!x.decision).length },
          ]}
        />
        <TableRefresh refresh={refresh} label="Refresh review" />
      </DataToolbar>

      <div className={dataPanelBody}>
      <ul aria-label="Accounts in this review" className="divide-y md:hidden">
        {pageRows.map((x) => (
          <li key={x.accountId} className="flex flex-col gap-1.5 px-4 py-3">
            <span className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate font-mono text-sm font-medium">{x.username}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{roleWord(x.role)}</span>
            </span>
            <span className="text-xs text-muted-foreground">{bearsOn(x)}</span>
            <DecisionEdit review={r} row={x} admins={admins} />
          </li>
        ))}
      </ul>

      <Table className="min-w-250 text-sm max-md:hidden">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Account</TableHead>
            <TableHead className={cn(head, "w-24")}>Role</TableHead>
            <TableHead className={cn(head, "w-80")}>
              <span className="inline-flex items-center gap-1.5">
                Access in the period
                <InfoTip label="About access in the period">
                  Every node the account commissioned; the certificates it issued and the changes made to it in the activity period.
                </InfoTip>
              </span>
            </TableHead>
            <TableHead className={cn(head, "w-28")}>Last sign-in</TableHead>
            <TableHead className={cn(head, "w-80")}>Decision</TableHead>
          </TableRow>
        </TableHeader>
        <TableRows animateKey={`${filter}|${pager.page}|${pager.size}`}>
          {pageRows.map((x) => (
            <TableRow key={x.accountId} className="align-top hover:bg-muted/50" aria-label={x.username}>
              <TableCell className={cn(cell, "whitespace-normal")}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-medium">{x.username}</span>
                  {x.username === me && (
                    <Badge variant="outline" className="text-foreground/60">
                      You
                    </Badge>
                  )}
                </span>
                {stateWords(x) && <span className="block text-xs text-muted-foreground">{stateWords(x)}</span>}
              </TableCell>
              <TableCell className={cell}>{roleWord(x.role)}</TableCell>
              <TableCell className={cell}>
                <span className="grid grid-cols-[4rem_6.5rem_minmax(0,1fr)] gap-2 text-xs/5">
                  <Count n={x.machines} one="node" />
                  <Count n={x.certificates} one="certificate" />
                  <Count n={x.accessChanges} one="change" />
                </span>
              </TableCell>
              <TableCell className={cn(cell, "text-xs/5 tabular-nums", !x.lastSignInAt && "text-muted-foreground")}>
                {x.lastSignInAt ? fdate(x.lastSignInAt) : "Never"}
              </TableCell>
              <TableCell className={cell}>
                <DecisionEdit review={r} row={x} admins={admins} />
              </TableCell>
            </TableRow>
          ))}
        </TableRows>
      </Table>
      {rows.length === 0 && (
        <NoMatch
          onClear={
            narrowed
              ? () => {
                  setFilter("all")
                  setQuery("")
                }
              : undefined
          }
        >
          {narrowed ? "No accounts match." : "This review contains no accounts."}
        </NoMatch>
      )}
      </div>
      <DataPager pager={pager} />
      {admin && open && <CloseReviewDialog review={r} admins={admins} open={closeOpen} onOpenChange={setCloseOpen} />}
    </Card>
  )
}

/** A figure of an account's access, its number over its noun; nothing is muted. */
function Count({ n, one }: { n: number; one: string }) {
  return (
    <span className={cn("whitespace-nowrap", !n && "text-muted-foreground")}>
      <b className="text-sm font-semibold tabular-nums">{n}</b> {n === 1 ? one : `${one}s`}
    </span>
  )
}

/**
 * How far a review has got, split by who may still decide each row: decided,
 * this admin's to decide, another admin's, and the rows no admin may decide,
 * which stay undecided. Closed, what was left undecided.
 */
function Progress({ r, me, admins, admin }: { r: ApiReviewDetail; me: string; admins: string[]; admin: boolean }) {
  const undecided = r.rows.filter((x) => !x.decision)
  const decided = r.rows.length - undecided.length
  const none = undecided.filter((x) => !decidable(r, x, admins)).length
  const parts: { key: string; value: number; tone: Tone }[] = [{ key: "decided", value: decided, tone: "ok" }]
  const counts: TileCount[] = [{ key: "decided", tone: "ok", n: decided, word: "decided" }]
  if (r.status === "open" && admin) {
    const mine = undecided.filter((x) => decidable(r, x, admins) && !refusalToDecide(r, x, me)).length
    const other = undecided.length - none - mine
    parts.push({ key: "left", value: mine + other, tone: "muted" }, { key: "none", value: none, tone: "default" })
    if (mine) counts.push({ key: "mine", tone: "muted", n: mine, word: "for you to decide" })
    if (other) counts.push({ key: "other", tone: "muted", n: other, word: "for another admin" })
    if (none) counts.push({ key: "none", tone: "default", n: none, word: "no eligible reviewer" })
  } else if (r.status === "open") {
    parts.push({ key: "left", value: undecided.length - none, tone: "muted" }, { key: "none", value: none, tone: "default" })
    if (undecided.length - none) counts.push({ key: "left", tone: "muted", n: undecided.length - none, word: "undecided" })
    if (none) counts.push({ key: "none", tone: "default", n: none, word: "no eligible reviewer" })
  } else {
    parts.push({ key: "left", value: undecided.length, tone: "default" })
    if (undecided.length) counts.push({ key: "left", tone: "default", n: undecided.length, word: "left undecided" })
  }
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t px-4 py-3">
      <span className="flex items-baseline gap-1.5">
        <span className="text-xl font-semibold tabular-nums">
          {decided} of {r.rows.length}
        </span>
        <span className="text-sm text-muted-foreground">decided</span>
      </span>
      <MixBar
        className="max-w-90 min-w-40 grow basis-50"
        parts={parts}
        label={`${decided} of ${r.rows.length} decided${counts
          .slice(1)
          .map((c) => `, ${c.n} ${c.word}`)
          .join("")}`}
      />
      <TileCounts counts={counts} className="self-center" />
    </div>
  )
}

/** An account as the review saw it: whether it could sign in, what Keycloak still asked of it, where it lives. */
const stateWords = (x: ApiReviewItem) =>
  [
    x.enabled ? null : "disabled",
    x.pending.length ? `pending: ${x.pending.map(pendingWord).join(", ")}` : null,
    x.federated ? "agency IdP" : null,
    x.protected ? "Keycloak only" : null,
  ]
    .filter(Boolean)
    .join(" · ")

/** What bears on keeping an account, in a line: a phone's row, whose role already shows beside the username. */
const bearsOn = (x: ApiReviewItem) =>
  [
    stateWords(x),
    plural(x.machines, "node"),
    plural(x.certificates, "certificate"),
    plural(x.accessChanges, "access change"),
    x.lastSignInAt ? `last sign-in ${fdate(x.lastSignInAt)}` : "no sign-in",
  ]
    .filter(Boolean)
    .join(" · ")
