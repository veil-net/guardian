"use client"

import * as React from "react"
import { DownloadIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { closing, CloseReviewDialog, DecisionEdit, useAdminsNow } from "@/components/console/audit/review-controls"
import { Mark, periodWords, reviewsHref, type Said } from "@/components/console/audit/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import { pendingWord, roleWord } from "@/components/console/manage/vocabulary"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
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
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { reviewCsvHref, useRefreshReviews, useReview, useReviews } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiReview, ApiReviewDetail, ApiReviewItem } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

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
        text="Access review records are available to the Auditor, Manager and Admin roles."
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
      <Card className={cn("gap-0 py-0", dataPanel)}>
        <PanelHeader title="Reviews" meta="Newest first" />
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Title or admin" label="Search reviews" />
          <TableRefresh refresh={refresh} label="Refresh reviews" />
        </DataToolbar>
        <div className={cn("flex-1", dataPanelBody)}>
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
                      Selected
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
                  <span className="sr-only">Download</span>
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
                            Selected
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
                          {r.decided} of {r.items}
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
          {reviews.isPending && <Loading label="Loading access reviews…" lines={3} className="p-4" />}
          {!reviews.isPending && rows.length === 0 && (
            <NoMatch onClear={q ? () => setQuery("") : undefined}>
              {reviews.error ? reviews.error.message : q ? "No access reviews match." : "No access reviews. An admin can start one."}
            </NoMatch>
          )}
        </div>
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

/** Closed by its starter, or with a row no other admin could decide left undecided: the review's own record of the gap. */
function NoIndependentReviewer() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge variant="outline" className={toneBadge.warn}>
        No independent reviewer
      </Badge>
      <InfoTip label="About no independent reviewer">
        Closed by the admin who started it because no other admin was enabled, or closed with an account no other admin
        could decide left undecided. The evidence records this.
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
        <PanelHeader title="Access review" />
        {review.error ? <Note>{review.error.message}</Note> : <Loading label="Loading access review…" lines={5} className="p-4" />}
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
  const admins = useAdminsNow(r)
  const close = closing(r, me, admins)
  const q = query.trim().toLowerCase()
  const test = (x: ApiReviewItem) => filter === "all" || (filter === "open" ? !x.decision : !!x.decision)
  const rows = r.rows.filter(test).filter((x) => !q || `${x.username} ${roleWord(x.role)} ${x.note ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${q}`)
  const narrowed = filter !== "all" || q !== ""
  const starter = r.startedBy === me
  const titleId = React.useId()

  return (
    <Card className={cn("gap-0 py-0", dataPanel)} aria-labelledby={titleId}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={titleId} className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {r.title}
            <Mark said={reviewSaid(r)} className="text-xs font-normal" />
          </h2>
          <span className="text-xs text-muted-foreground">
            Started by {r.startedBy}, {fdate(r.startedAt)} · activity period {periodWords(r.period)}
            {r.status === "closed" && r.closedBy ? ` · closed by ${r.closedBy}${r.closedAt ? `, ${fdate(r.closedAt)}` : ""}` : ""}
            {r.note ? ` · ${r.note}` : ""}
          </span>
          {r.noIndependentReviewer && <NoIndependentReviewer />}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <a href={reviewCsvHref(r.id)} download className={buttonVariants({ variant: "outline", size: "sm" })}>
            <DownloadIcon data-icon="inline-start" />
            Export CSV
          </a>
          {g.can.realm && r.status === "open" && (
            <>
              <Blocked reason={close.refused}>
                <Button size="sm" disabled={!!close.refused} onClick={() => setCloseOpen(true)}>
                  Close review
                </Button>
              </Blocked>
              <CloseReviewDialog review={r} admins={admins} open={closeOpen} onOpenChange={setCloseOpen} />
            </>
          )}
        </div>
      </div>
      {g.can.realm && r.status === "open" && starter && (
        <Note className="border-b">
          {admins.some((a) => a !== me)
            ? "You started this review. Another admin must decide your account and the admin accounts, and close the review."
            : "No other admin is enabled. You can close the review yourself; admin accounts stay undecided and the review records no independent reviewer."}
        </Note>
      )}
      <DataToolbar>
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
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Accounts in this review" className="divide-y md:hidden">
          {pageRows.map((x) => (
            <li key={x.accountId} className="flex flex-col gap-1.5 px-4 py-2.5">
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
              <TableHead className={cn(head, "w-32")}>Last sign-in</TableHead>
              <TableHead className={cn(head, "w-24 text-right")}>Nodes</TableHead>
              <TableHead className={cn(head, "w-24 text-right")}>Certificates</TableHead>
              <TableHead className={cn(head, "w-28 text-right")}>
                <span className="inline-flex items-center gap-1.5">
                  Changes
                  <InfoTip label="About changes">Access changes made to the account during the activity period.</InfoTip>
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
                    {x.username === me && <Badge variant="outline">You</Badge>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{stateWords(x)}</span>
                </TableCell>
                <TableCell className={cn(cell, "font-mono text-xs", !x.lastSignInAt && "text-muted-foreground")}>
                  {x.lastSignInAt ? fdate(x.lastSignInAt) : "Never"}
                </TableCell>
                <TableCell className={cn(cell, "text-right font-mono text-xs", !x.machines && "text-muted-foreground")}>{x.machines}</TableCell>
                <TableCell className={cn(cell, "text-right font-mono text-xs", !x.certificates && "text-muted-foreground")}>{x.certificates}</TableCell>
                <TableCell className={cn(cell, "text-right font-mono text-xs", !x.accessChanges && "text-muted-foreground")}>{x.accessChanges}</TableCell>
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
    </Card>
  )
}

/** An account as the review saw it: its role, whether it could sign in, what Keycloak still asked of it. */
const stateWords = (x: ApiReviewItem, role = true) =>
  [
    role ? roleWord(x.role) : null,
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
    stateWords(x, false),
    `${x.machines} node${x.machines === 1 ? "" : "s"}`,
    `${x.certificates} certificate${x.certificates === 1 ? "" : "s"}`,
    `${x.accessChanges} access change${x.accessChanges === 1 ? "" : "s"}`,
    x.lastSignInAt ? `last sign-in ${fdate(x.lastSignInAt)}` : "no sign-in",
  ]
    .filter(Boolean)
    .join(" · ")
