"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronRightIcon, ClipboardCheckIcon, PackageIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  auditSaid,
  auditHref,
  FRAMEWORK_IDS,
  frameworksWords,
  frameworkWord,
  Mark,
  periodWords,
  REQUEST_SAID,
} from "@/components/console/audit/vocabulary"
import { auditorOf, AuditEvidence, AuditMembers, closedReason, CloseAudit, RaiseRequestDialog, RequestItem } from "@/components/console/audit/workspace"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  rowOpenProps,
  Segmented,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { auditPackHref, useAudit, useAudits, useRefreshAudits } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import type { ApiAudit, ApiAuditRequest, ApiAuditSummary } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { ApiError } from "@/lib/query"
import type { Tone } from "@/lib/guardian/tone"
import { useUiStore } from "@/stores/ui"
import { emptyCard, EmptyState, ReadError } from "@/components/console/states"

const head = tableHead
const cell = tableCell

/** Why a role below auditor reads no audit. */
const NEEDS_ROLE = "Audits are available to the Auditor and Admin roles, and to admitted external auditors."

type StatusFilter = "all" | ApiAudit["status"]

/**
 * The audits outside auditors work in, a fitted table: each one's frameworks,
 * period, its external auditors and its requests, and its state, leading to
 * the audit. An admin opens one; auditors and up read every one; an outside
 * auditor, only those it is a member of. Read without the fleet, so the
 * outside auditor's console shows it too.
 */
export function AuditsView() {
  const op = useOperator()
  const openModal = useUiStore((s) => s.openModal)
  const reads = op.can.audit || op.externalAuditor
  const header = (
    <PageHeader
      title="Audits"
      description={
        op.can.audit ? "Workspaces for external auditors, each with its period, members and requests." : "Audits you are a member of."
      }
      info={{
        label: "About audits",
        text: "External auditors can access an audit only while admitted, and only for its period and frameworks. Membership, requests and comments are retained.",
      }}
    >
      {op.can.realm && (
        <Button onClick={() => openModal({ kind: "new-audit" })}>
          <PlusIcon data-icon="inline-start" />
          Create audit
        </Button>
      )}
    </PageHeader>
  )
  if (!reads) return <NeedsAuditor header={header} title="Auditor role required" text={NEEDS_ROLE} />
  return (
    <Page className="flex-1">
      {header}
      {!op.externalAuditor && <ProductPages product="audit" />}
      <AuditList />
    </Page>
  )
}

/** Who works in an audit, as a cell says it: its auditors now by name, or none, and what the record holds of them. */
function membersOf(a: ApiAuditSummary) {
  const now = a.admitted
  return {
    tone: (now.length ? "ok" : "muted") as Tone,
    words: now.length ? now.join(", ") : "None admitted",
    mono: now.length > 0,
    meta:
      now.length || a.removed
        ? [`${now.length} admitted`, a.removed ? `${a.removed} removed` : null].filter(Boolean).join(" · ")
        : a.status === "open"
          ? "Admit from the audit page"
          : "",
  }
}

/** An audit's requests, as a cell says them: how many wait on someone, and how the rest settled. */
function requestsOf(a: ApiAuditSummary) {
  const { open, answered, accepted, rejected } = a.requestCounts
  const raised = open + answered + accepted + rejected
  if (!raised) return { tone: "muted" as Tone, words: "None raised", meta: "" }
  const settled = [`${raised} raised`, answered ? `${answered} answered` : null, accepted ? `${accepted} accepted` : null, rejected ? `${rejected} rejected` : null]
  return {
    tone: open ? REQUEST_SAID.open.tone : answered ? REQUEST_SAID.answered.tone : REQUEST_SAID.accepted.tone,
    words: open ? `${open} open` : answered ? `${answered} awaiting a decision` : "All settled",
    meta: settled.filter(Boolean).join(" · "),
  }
}

const parseListParams = (sp: URLSearchParams) => {
  const s = sp.get("status")
  const fw = sp.get("framework") ?? ""
  return {
    status: (s === "open" || s === "closed" ? s : "all") as StatusFilter,
    framework: FRAMEWORK_IDS.includes(fw as (typeof FRAMEWORK_IDS)[number]) ? fw : "",
  }
}

const auditsListHref = ({ status, framework }: { status: StatusFilter; framework: string }) => {
  const q = new URLSearchParams()
  if (status !== "all") q.set("status", status)
  if (framework) q.set("framework", framework)
  const s = q.toString()
  return `/audit/audits${s ? `?${s}` : ""}`
}

function AuditList() {
  const op = useOperator()
  const router = useRouter()
  const reads = op.can.audit || op.externalAuditor
  const audits = useAudits(reads)
  const refresh = useRefreshAudits()
  const all = Object.values(audits.data ?? {}).sort((a, b) => Number(a.status !== "open") - Number(b.status !== "open") || b.createdAt.localeCompare(a.createdAt))
  const [query, setQuery] = React.useState("")
  const [{ status, framework }, setParams] = useAddressParams(parseListParams, auditsListHref)
  const setStatus = (next: StatusFilter) => setParams({ status: next })
  const setFramework = (next: string) => setParams({ framework: next })
  const q = query.trim().toLowerCase()
  const ofFramework = all.filter((a) => !framework || a.frameworks.includes(framework))
  const rows = ofFramework
    .filter((a) => status === "all" || a.status === status)
    .filter(
      (a) =>
        !q ||
        `${a.name} ${a.frameworks.map(frameworkWord).join(" ")} ${a.admitted.join(" ")}`.toLowerCase().includes(q)
    )
  const { pageRows, pager } = usePager(rows, 10, `${status}|${framework}|${q}`)
  const narrowed = status !== "all" || framework !== "" || q !== ""
  const clear = () => {
    setParams({ status: "all", framework: "" })
    setQuery("")
  }

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Audit name, framework or member" label="Search audits" className="sm:w-72" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter audits"
          value={status}
          onValueChange={setStatus}
          items={[
            { value: "all", label: "All", count: ofFramework.length },
            { value: "open", label: "Open", count: ofFramework.filter((a) => a.status === "open").length },
            { value: "closed", label: "Closed", count: ofFramework.filter((a) => a.status === "closed").length },
          ]}
        />
        <NativeSelect size="sm" aria-label="Framework" value={framework} onChange={(e) => setFramework(e.target.value)}>
          <NativeSelectOption value="">All frameworks</NativeSelectOption>
          {FRAMEWORK_IDS.map((f) => (
            <NativeSelectOption key={f} value={f}>
              {frameworkWord(f)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TableRefresh refresh={refresh} label="Refresh audits" />
      </DataToolbar>
      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Audits" className="divide-y md:hidden">
          {pageRows.map((a) => {
            const m = membersOf(a)
            const r = requestsOf(a)
            return (
              <li key={a.id}>
                <Link href={auditHref(a.id)} className="flex min-h-14 items-center gap-3 px-4 py-2.5 outline-none active:bg-muted focus-visible:bg-muted">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-medium">
                        <span className="sr-only">Open </span>
                        {a.name}
                      </span>
                      <Mark said={auditSaid(a)} className="shrink-0 text-xs" />
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {frameworksWords(a.frameworks)} · {periodWords(a.period)}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {m.words} · {r.words}
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            )
          })}
        </ul>
        <Table className="min-w-250 text-sm max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Audit</TableHead>
              <TableHead className={cn(head, "w-32")}>Frameworks</TableHead>
              <TableHead className={cn(head, "w-50")}>Period</TableHead>
              <TableHead className={cn(head, "w-48")}>External auditors</TableHead>
              <TableHead className={cn(head, "w-56")}>Requests</TableHead>
              <TableHead className={cn(head, "w-24")}>Status</TableHead>
              <TableHead className={cn(head, "w-8")}>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${status}|${framework}|${pager.page}|${pager.size}`}>
            {pageRows.map((a) => {
              const m = membersOf(a)
              const r = requestsOf(a)
              const row = rowOpenProps(() => router.push(auditHref(a.id)))
              return (
                <TableRow key={a.id} {...row} className={cn(row.className, "hover:bg-muted")}>
                  <TableCell className={cn(cell, "whitespace-normal")}>
                    <Link
                      href={auditHref(a.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="block font-medium underline-offset-4 outline-none hover:underline focus-visible:underline"
                    >
                      {a.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      Created by <span className="font-mono">{a.createdBy}</span>, {fdate(a.createdAt)}
                    </span>
                  </TableCell>
                  <TableCell className={cn(cell, "whitespace-normal")}>{frameworksWords(a.frameworks)}</TableCell>
                  <TableCell className={cn(cell, "text-xs tabular-nums")}>{periodWords(a.period)}</TableCell>
                  <TableCell className={cn(cell, "whitespace-normal")}>
                    <span className="flex items-center gap-1.5">
                      <StatusDot tone={m.tone} className="size-2" />
                      <span className={cn("truncate", m.mono && "font-mono")}>{m.words}</span>
                    </span>
                    {m.meta && <span className="block text-xs text-muted-foreground">{m.meta}</span>}
                  </TableCell>
                  <TableCell className={cn(cell, "whitespace-normal")}>
                    <span className="flex items-center gap-1.5">
                      <StatusDot tone={r.tone} className="size-2" />
                      {r.words}
                    </span>
                    {r.meta && <span className="block text-xs text-muted-foreground tabular-nums">{r.meta}</span>}
                  </TableCell>
                  <TableCell className={cell}>
                    <Mark said={auditSaid(a)} />
                  </TableCell>
                  <TableCell className={cell}>
                    <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground transition-transform group-hover/row:translate-x-0.5" />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {audits.isPending && <Loading label="Loading audits…" shape="rows" lines={3} />}
        {!audits.isPending && audits.error && <ReadError title="Audits could not be loaded" error={audits.error} retry={audits} />}
        {!audits.isPending && !audits.error && rows.length === 0 &&
          (all.length === 0 ? (
            <EmptyState icon={<ClipboardCheckIcon />} title="No audits" className="py-10">
              {op.can.audit
                ? "Create an audit to admit external auditors and collect scoped evidence."
                : "You are not a member of any audit. An admin can admit your account."}
            </EmptyState>
          ) : (
            <NoMatch
              detail={narrowedBy(query, [
                status !== "all" && `Status: ${status === "open" ? "Open" : "Closed"}`,
                framework && `Framework: ${frameworkWord(framework)}`,
              ])}
              onClear={narrowed ? clear : undefined}
            >
              No audit matches. Closed audits stay listed here, read-only, with their requests and members.
            </NoMatch>
          ))}
      </div>
      {all.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}

type RequestFilter = "all" | ApiAuditRequest["status"]

/** The request the address opens (`?request=…`), as a link from elsewhere names it. */
const parse = (sp: URLSearchParams) => ({ request: sp.get("request") ?? "" })

/**
 * One audit: its frameworks, period and state in its header with the pack for
 * its period; its requests, each with its conversation, filtered by status;
 * who works in it, and its evidence for its period; an admin's close last.
 * An outside auditor raises and decides; managers answer; an admin admits,
 * removes and closes. A request the address names (`?request=…`, the
 * overview's link) is opened where it is. An audit this reader may not read
 * is not found, whether it exists or not.
 */
export function AuditView({ id }: { id: string }) {
  const op = useOperator()
  const reads = op.can.audit || op.externalAuditor
  const audit = useAudit(id, reads)
  const [address] = useAddressParams(parse, (p) => auditHref(id, p.request || undefined))
  const [raising, setRaising] = React.useState(false)
  const [filter, setFilter] = React.useState<RequestFilter>("all")
  const a = audit.data

  if (!reads) return <NeedsAuditor header={<PageHeader title="Audit" />} title="Auditor role required" text={NEEDS_ROLE} />
  // The API names no audit it will not show; a malformed id is no audit either.
  if (audit.error instanceof ApiError && (audit.error.status === 404 || audit.error.status === 400))
    return (
      <Page className="flex-1">
        <EmptyState
          heading={1}
          icon={<ClipboardCheckIcon />}
          title="Audit not found"
          className={emptyCard}
          action={
            <Link href="/audit/audits" className={buttonVariants({ variant: "outline" })}>
              All audits
            </Link>
          }
        >
          This audit does not exist, or you do not have access to it.
        </EmptyState>
      </Page>
    )
  if (!a)
    return (
      <Page className="flex-1">
        <PageHeader title="Audit" />
        {audit.error ? (
          <Card className="gap-0 py-0">
            <ReadError title="The audit could not be loaded" error={audit.error} retry={audit} />
          </Card>
        ) : (
          <Loading label="Loading audit…" shape="facts" lines={6} className="bg-card p-4 ring-1 ring-foreground/10" />
        )}
      </Page>
    )

  const closed = closedReason(a)
  const member = auditorOf(a, op)
  const count = (s: ApiAuditRequest["status"]) => a.requests.filter((r) => r.status === s).length
  const shown = [...a.requests]
    .filter((r) => filter === "all" || r.status === filter)
    .sort((x, y) => Number(x.status !== "open") - Number(y.status !== "open") || y.raisedAt.localeCompare(x.raisedAt))
  const what = `${frameworksWords(a.frameworks)}, ${periodWords(a.period)}`

  return (
    <Page className="flex-1">
      <PageHeader
        title={a.name}
        status={<Mark said={auditSaid(a)} />}
        description={
          <>
            {frameworksWords(a.frameworks)} · {periodWords(a.period)} · created by <span className="font-mono">{a.createdBy}</span>, {fdate(a.createdAt)}
            {a.closedAt && (
              <>
                {" "}
                · closed by <span className="font-mono">{a.closedBy}</span>, {fdate(a.closedAt)}
              </>
            )}
          </>
        }
      >
        <a
          href={auditPackHref(a.id)}
          download
          className={cn(buttonVariants({ variant: member ? "outline" : "default" }))}
          aria-label={`Download evidence pack for ${what}`}
        >
          <PackageIcon data-icon="inline-start" />
          Download evidence pack
        </a>
        {member &&
          (closed ? (
            <Blocked reason={closed}>
              <Button disabled>
                <PlusIcon data-icon="inline-start" />
                Raise request
              </Button>
            </Blocked>
          ) : (
            <Button onClick={() => setRaising(true)}>
              <PlusIcon data-icon="inline-start" />
              Raise request
            </Button>
          ))}
      </PageHeader>
      <div className="flex flex-wrap items-start gap-4">
        <section aria-labelledby="audit-requests" className="min-w-0 grow-999 basis-150">
          <Card className="gap-0 py-0">
            <PanelHeader
              title={<span id="audit-requests">Requests</span>}
              meta={a.requests.length ? `${a.requests.length} raised · ${count("open")} open` : undefined}
              action={
                a.requests.length > 0 && (
                  <Segmented
                    label="Filter requests"
                    value={filter}
                    onValueChange={setFilter}
                    className="max-w-full overflow-x-auto"
                    items={[
                      { value: "all", label: "All", count: a.requests.length },
                      { value: "open", label: "Open", count: count("open") },
                      { value: "answered", label: "Answered", count: count("answered") },
                      { value: "accepted", label: "Accepted", count: count("accepted") },
                      { value: "rejected", label: "Rejected", count: count("rejected") },
                    ]}
                  />
                )
              }
            />
            {a.requests.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">
                {op.externalAuditor ? "No requests. Raise a request for the evidence you need." : "No requests. The audit's external auditors raise requests here."}
              </p>
            ) : shown.length === 0 ? (
              <NoMatch onClear={() => setFilter("all")}>No request matches.</NoMatch>
            ) : (
              <ul aria-label="Requests" className="divide-y">
                {shown.map((r) => (
                  <RequestItem key={r.id} audit={a} request={r} addressed={r.id === address.request} />
                ))}
              </ul>
            )}
          </Card>
        </section>
        <div className="flex min-w-0 grow basis-90 flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader title="Members" meta="Admitted external auditors" />
            <AuditMembers audit={a} />
          </Card>
          <Card className="gap-0 py-0">
            <PanelHeader title="Evidence" meta="For the audit period" />
            <AuditEvidence audit={a} />
          </Card>
          <CloseAudit audit={a} />
        </div>
      </div>
      <RaiseRequestDialog audit={a} open={raising} onOpenChange={setRaising} />
    </Page>
  )
}

