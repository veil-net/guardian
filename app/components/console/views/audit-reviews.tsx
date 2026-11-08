"use client"

import * as React from "react"
import { DownloadIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { closing, CloseReviewDialog, DecisionEdit, otherAdmins } from "@/components/console/audit/review-controls"
import { Mark, periodWords, reviewsHref, type Said } from "@/components/console/audit/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import { pendingWord, roleWord } from "@/components/console/manage/vocabulary"
import {
  Loading,
  Meter,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  softBadge,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { reviewCsvHref, useRefreshReviews, useReview, useReviews } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiReview, ApiReviewDetail, ApiReviewItem } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"

const head = tableHead
const cell = tableCell

/** A review's state: open with how far it has got, or closed, and by whom. */
const reviewSaid = (r: ApiReview): Said =>
  r.status === "open" ? { tone: "warn", word: "Open" } : { tone: "ok", word: "Closed" }

/**
 * Access reviews: everyone's access, as it stood when each began, decided row
 * by row with separation of duties exactly as the API keeps it, then closed;
 * each as a CSV. An admin starts, decides and closes; auditors read. A review
 * in the address (`?review=`) is open below the list; the newest open one
 * otherwise.
 */
export function AuditReviewsView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Access reviews"
      description="Everyone's access, reviewed row by row: keep, change or remove."
      info={{
        label: "About access reviews",
        text: "A decision changes nothing: People does that, and records it. The latest review closed in a period is the access-review evidence.",
      }}
    >
      {g.can.realm && (
        <Button onClick={() => g.openModal({ kind: "start-review" })}>
          <PlusIcon data-icon="inline-start" />
          Start review
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Access reviews need guardian-auditor"
        text="Who was kept, changed or removed, and by whom, is a record for an auditor."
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
  const all = reviews.data ?? []
  const asked = params.review
  const chosen = all.find((r) => r.id === asked) ?? all.find((r) => r.status === "open") ?? all[0]
  const refresh = useRefreshReviews(chosen?.id)
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const rows = all.filter((r) => !q || `${r.title} ${r.startedBy} ${r.closedBy ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 10, q)
  const choose = (id: string) => set({ review: id })

  return (
    <>
      <Card className="gap-0 py-0">
        <PanelHeader title="Reviews" meta="Newest first" />
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Title or admin" label="Search reviews" />
          <TableRefresh refresh={refresh} label="Refresh reviews" />
        </DataToolbar>
        <ul aria-label="Reviews" className="divide-y md:hidden">
          {pageRows.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => choose(r.id)}
                aria-current={r.id === chosen?.id ? "true" : undefined}
                className="flex min-h-14 w-full flex-col gap-1 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium">
                    <span className="sr-only">Open </span>
                    {r.title}
                  </span>
                  <Mark said={reviewSaid(r)} className="shrink-0 text-xs" />
                </span>
                {r.id === chosen?.id && (
                  <Badge variant="secondary" className={cn("w-fit", softBadge)}>
                    Shown below
                  </Badge>
                )}
                <span className="text-xs text-muted-foreground">
                  {r.decided} of {r.items} decided · started by {r.startedBy}, {fdate(r.startedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <Table className="min-w-200 text-sm max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Review</TableHead>
              <TableHead className={cn(head, "w-56")}>Period</TableHead>
              <TableHead className={cn(head, "w-44")}>Decided</TableHead>
              <TableHead className={cn(head, "w-56")}>Status</TableHead>
              <TableHead className={cn(head, "w-20")}>
                <span className="sr-only">File</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${pager.page}|${pager.size}`}>
            {pageRows.map((r) => {
              const row = rowOpenProps(() => choose(r.id))
              const current = r.id === chosen?.id
              return (
                <TableRow key={r.id} {...row} aria-current={current ? "true" : undefined} className={cn(row.className, "hover:bg-muted")} aria-label={r.title}>
                  <TableCell className={cell}>
                    <span className="flex min-w-0 items-center gap-2">
                      <RowOpenButton name={r.title} onOpen={() => choose(r.id)} className="block font-medium">
                        {r.title}
                      </RowOpenButton>
                      {current && (
                        <Badge variant="secondary" className={cn("shrink-0", softBadge)}>
                          Shown below
                        </Badge>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Started by {r.startedBy}, {fdate(r.startedAt)}
                    </span>
                  </TableCell>
                  <TableCell className={cn(cell, "text-xs")}>{periodWords(r.period)}</TableCell>
                  <TableCell className={cell}>
                    <span className="flex items-center gap-2">
                      <Meter value={r.items ? (r.decided / r.items) * 100 : 0} tone="ok" label={`${r.title}: ${r.decided} of ${r.items} decided`} />
                      <span className="w-14 shrink-0 text-right font-mono text-xs">
                        {r.decided}/{r.items}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className={cell}>
                    <ReviewState r={r} />
                  </TableCell>
                  <TableCell className={cn(cell, "text-right")}>
                    <a
                      href={reviewCsvHref(r.id)}
                      download
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`${r.title} as CSV`}
                      className="text-xs text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"
                    >
                      CSV
                    </a>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {reviews.isPending && <Loading label="Reading the reviews…" lines={3} className="p-4" />}
        {!reviews.isPending && rows.length === 0 && (
          <NoMatch onClear={q ? () => setQuery("") : undefined}>
            {reviews.error ? reviews.error.message : q ? "No review matches." : "No review yet: an admin starts one."}
          </NoMatch>
        )}
        {all.length > 0 && <DataPager pager={pager} />}
      </Card>
      {chosen && <Review key={chosen.id} id={chosen.id} />}
    </>
  )
}

/** Closed or open, and on a closed one who closed it and whether anyone else could have. */
function ReviewState({ r }: { r: ApiReview }) {
  return (
    <span className="flex flex-col gap-0.5">
      <Mark said={reviewSaid(r)} />
      {r.status === "closed" && (
        <span className="text-xs text-muted-foreground">
          by {r.closedBy}
          {r.closedAt ? `, ${fdate(r.closedAt)}` : ""}
        </span>
      )}
      {r.noIndependentReviewer && <NoIndependentReviewer />}
    </span>
  )
}

/** Closed by its starter, there being no other enabled admin: the review's own record of the gap. */
function NoIndependentReviewer() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge variant="outline">No independent reviewer</Badge>
      <InfoTip label="About no independent reviewer">
        No other admin was enabled: the admin who started it closed it, their own row undecided. The evidence says so.
      </InfoTip>
    </span>
  )
}

type RowFilter = "all" | "open" | "decided"

/** One review: who started it and for what period, each row with what bears on it and its decision, and closing it. */
function Review({ id }: { id: string }) {
  const g = useConsole()
  const review = useReview(id, g.can.audit)
  const r = review.data
  if (!r)
    return (
      <Card className="gap-0 py-0">
        <PanelHeader title="Review" />
        {review.error ? <Note>{review.error.message}</Note> : <Loading label="Reading the review…" lines={5} className="p-4" />}
      </Card>
    )
  return <ReviewCard r={r} />
}

function ReviewCard({ r }: { r: ApiReviewDetail }) {
  const g = useConsole()
  const me = g.session.username
  const [filter, setFilter] = React.useState<RowFilter>("all")
  const [query, setQuery] = React.useState("")
  const [closeOpen, setCloseOpen] = React.useState(false)
  const close = closing(r, me)
  const q = query.trim().toLowerCase()
  const test = (x: ApiReviewItem) => filter === "all" || (filter === "open" ? !x.decision : !!x.decision)
  const rows = r.rows.filter(test).filter((x) => !q || `${x.username} ${roleWord(x.role)} ${x.note ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${q}`)
  const narrowed = filter !== "all" || q !== ""
  const starter = r.startedBy === me
  const titleId = React.useId()

  return (
    <Card className="gap-0 py-0" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={titleId} className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {r.title}
            <Mark said={reviewSaid(r)} className="text-xs font-normal" />
          </h2>
          <span className="text-xs text-muted-foreground">
            Started by {r.startedBy}, {fdate(r.startedAt)} · counts over {periodWords(r.period)}
            {r.status === "closed" && r.closedBy ? ` · closed by ${r.closedBy}${r.closedAt ? `, ${fdate(r.closedAt)}` : ""}` : ""}
            {r.note ? ` · ${r.note}` : ""}
          </span>
          {r.noIndependentReviewer && <NoIndependentReviewer />}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <a href={reviewCsvHref(r.id)} download className={buttonVariants({ variant: "outline", size: "sm" })}>
            <DownloadIcon data-icon="inline-start" />
            Review CSV
          </a>
          {g.can.realm && r.status === "open" && (
            <>
              {close.refused ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                    <Button size="sm" disabled>
                      Close review
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{close.refused}</TooltipContent>
                </Tooltip>
              ) : (
                <Button size="sm" onClick={() => setCloseOpen(true)}>
                  Close review
                </Button>
              )}
              <CloseReviewDialog review={r} open={closeOpen} onOpenChange={setCloseOpen} />
            </>
          )}
        </div>
      </div>
      {g.can.realm && r.status === "open" && starter && (
        <Note className="border-b">
          {otherAdmins(r)
            ? "You started this review: your own row, the admins' rows and closing it are for another admin."
            : "No other admin is enabled: you decide the admins' rows and close it yourself, and the review records that it had no independent reviewer."}
        </Note>
      )}
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Username, role or note" label="Search the review" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter the review"
          value={filter}
          onValueChange={setFilter}
          items={[
            { value: "all", label: "All", count: r.rows.length },
            { value: "open", label: "To decide", count: r.rows.filter((x) => !x.decision).length },
            { value: "decided", label: "Decided", count: r.rows.filter((x) => !!x.decision).length },
          ]}
        />
      </DataToolbar>

      <ul aria-label="Accounts in the review" className="divide-y md:hidden">
        {pageRows.map((x) => (
          <li key={x.accountId} className="flex flex-col gap-1.5 px-4 py-2.5">
            <span className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate font-mono text-sm font-medium">{x.username}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{roleWord(x.role)}</span>
            </span>
            <span className="text-xs text-muted-foreground">{bearsOn(x)}</span>
            <DecisionEdit review={r} row={x} />
          </li>
        ))}
      </ul>

      <Table className="min-w-250 text-sm max-md:hidden">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Account</TableHead>
            <TableHead className={cn(head, "w-32")}>Last sign-in</TableHead>
            <TableHead className={cn(head, "w-24 text-right")}>Machines</TableHead>
            <TableHead className={cn(head, "w-24 text-right")}>Certificates</TableHead>
            <TableHead className={cn(head, "w-28 text-right")}>
              <span className="inline-flex items-center gap-1.5">
                Changes
                <InfoTip label="About changes">Changes made to the account in the review&apos;s period.</InfoTip>
              </span>
            </TableHead>
            <TableHead className={cn(head, "w-72")}>Decision</TableHead>
          </TableRow>
        </TableHeader>
        <TableRows animateKey={`${filter}|${pager.page}|${pager.size}`}>
          {pageRows.map((x) => (
            <TableRow key={x.accountId} className="hover:bg-muted/50" aria-label={x.username}>
              <TableCell className={cn(cell, "whitespace-normal")}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-medium">{x.username}</span>
                  {x.username === me && <Badge variant="outline">you</Badge>}
                </span>
                <span className="block text-xs text-muted-foreground">{stateWords(x)}</span>
              </TableCell>
              <TableCell className={cn(cell, "font-mono text-xs", !x.lastSignInAt && "text-muted-foreground")}>
                {x.lastSignInAt ? fdate(x.lastSignInAt) : "None"}
              </TableCell>
              <TableCell className={cn(cell, "text-right font-mono text-xs", !x.machines && "text-muted-foreground")}>{x.machines}</TableCell>
              <TableCell className={cn(cell, "text-right font-mono text-xs", !x.certificates && "text-muted-foreground")}>{x.certificates}</TableCell>
              <TableCell className={cn(cell, "text-right font-mono text-xs", !x.accessChanges && "text-muted-foreground")}>{x.accessChanges}</TableCell>
              <TableCell className={cell}>
                <DecisionEdit review={r} row={x} />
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
          {narrowed ? "No account matches." : "The review holds no account."}
        </NoMatch>
      )}
      <DataPager pager={pager} />
    </Card>
  )
}

/** An account as the review saw it: its role, whether it could sign in, what Keycloak still asked of it. */
const stateWords = (x: ApiReviewItem) =>
  [
    roleWord(x.role),
    x.enabled ? null : "disabled",
    x.pending.length ? `to ${x.pending.map(pendingWord).join(", ")}` : null,
    x.federated ? "agency IdP" : null,
    x.protected ? "Keycloak only" : null,
  ]
    .filter(Boolean)
    .join(" · ")

/** What bears on keeping an account, in a line: a phone's row. */
const bearsOn = (x: ApiReviewItem) =>
  [
    stateWords(x),
    `${x.machines} machine${x.machines === 1 ? "" : "s"}`,
    `${x.certificates} certificate${x.certificates === 1 ? "" : "s"}`,
    `${x.accessChanges} change${x.accessChanges === 1 ? "" : "s"}`,
    x.lastSignInAt ? `signed in ${fdate(x.lastSignInAt)}` : "never signed in",
  ].join(" · ")
