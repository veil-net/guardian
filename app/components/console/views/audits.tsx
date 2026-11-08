"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { auditHref, frameworksWords, Mark, periodWords } from "@/components/console/audit/vocabulary"
import { auditorOf, AuditMembers, AuditEvidence, closedReason, FrameworkChips, RaiseRequestDialog, RequestItem } from "@/components/console/audit/workspace"
import { NoMatch, TableRefresh } from "@/components/console/data-toolbar"
import { NeedsAuditor } from "@/components/console/discover/scope"
import {
  Blocked,
  FactFlow,
  linkText,
  Loading,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import { useAudit, useAudits, useRefreshAudits } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import type { ApiAudit } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { ApiError } from "@/lib/query"
import { useUiStore } from "@/stores/ui"

const head = tableHead
const cell = tableCell

/** Why a role below auditor reads no audit. */
const NEEDS_ROLE = "Audits are available to the Auditor, Manager and Admin roles, and to admitted external auditors."

const auditSaid = (a: Pick<ApiAudit, "status">) => (a.status === "open" ? { tone: "ok" as const, word: "Open" } : { tone: "muted" as const, word: "Closed" })

/**
 * The audits outside auditors work in: each one's frameworks, period and
 * state, leading to the audit. An admin opens one; auditors and up read every
 * one; an outside auditor, only those it is a member of. Read without the
 * fleet, so the outside auditor's console shows it too.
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
  if (!reads)
    return <NeedsAuditor header={header} title="Auditor role required" text={NEEDS_ROLE} />
  return (
    <Page className="flex-1">
      {header}
      {!op.externalAuditor && <ProductPages product="audit" />}
      <AuditList />
    </Page>
  )
}

function AuditList() {
  const op = useOperator()
  const audits = useAudits(op.can.audit || op.externalAuditor)
  const refresh = useRefreshAudits()
  const all = Object.values(audits.data ?? {}).sort((a, b) => Number(a.status !== "open") - Number(b.status !== "open") || b.createdAt.localeCompare(a.createdAt))

  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Audits" meta="Open first, newest first" action={<TableRefresh refresh={refresh} label="Refresh audits" className="ml-0" />} />
      <ul aria-label="Audits" className="divide-y md:hidden">
        {all.map((a) => (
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
              </span>
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
      <Table className="text-sm max-md:hidden">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Audit</TableHead>
            <TableHead className={cn(head, "w-56")}>Frameworks</TableHead>
            <TableHead className={cn(head, "w-60")}>Period</TableHead>
            <TableHead className={cn(head, "w-28")}>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {all.map((a) => (
            <TableRow key={a.id} className="hover:bg-muted/50">
              <TableCell className={cell}>
                <Link href={auditHref(a.id)} className={cn(linkText, "font-medium")}>
                  {a.name}
                </Link>
                <span className="block text-xs text-muted-foreground">
                  Created by {a.createdBy}, {fdate(a.createdAt)}
                </span>
              </TableCell>
              <TableCell className={cn(cell, "whitespace-normal")}>
                <FrameworkChips ids={a.frameworks} />
              </TableCell>
              <TableCell className={cn(cell, "text-xs")}>{periodWords(a.period)}</TableCell>
              <TableCell className={cell}>
                <Mark said={auditSaid(a)} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {audits.isPending && <Loading label="Loading audits…" lines={3} className="p-4" />}
      {!audits.isPending && all.length === 0 && (
        <NoMatch>
          {audits.error
            ? audits.error.message
            : op.can.audit
              ? "No audits. An admin can create one and admit external auditors."
              : "You are not a member of any audit. An admin can admit your account."}
        </NoMatch>
      )}
    </Card>
  )
}

/**
 * One audit: its requests and their conversations, who works in it, and its
 * evidence for its period. An outside auditor raises and decides; managers
 * answer; an admin admits and removes. An audit this reader may not read is
 * not found, whether it exists or not.
 */
export function AuditView({ id }: { id: string }) {
  const op = useOperator()
  const reads = op.can.audit || op.externalAuditor
  const audit = useAudit(id, reads)
  const [raising, setRaising] = React.useState(false)
  const a = audit.data

  if (!reads)
    return (
      <NeedsAuditor
        header={<PageHeader title="Audit" />}
        title="Auditor role required"
        text={NEEDS_ROLE}
      />
    )
  // The API names no audit it will not show; a malformed id is no audit either.
  if (audit.error instanceof ApiError && (audit.error.status === 404 || audit.error.status === 400))
    return (
      <Page className="flex-1">
        <PageHeader title="Audit not found" description="This audit does not exist, or you do not have access to it." />
        <p>
          <Link href="/audit/audits" className={linkText}>
            All audits
          </Link>
        </p>
      </Page>
    )
  if (!a)
    return (
      <Page className="flex-1">
        <PageHeader title="Audit" />
        {audit.error ? <Note>{audit.error.message}</Note> : <Loading label="Loading audit…" lines={6} />}
      </Page>
    )

  const closed = closedReason(a)
  const open = a.requests.filter((r) => r.status === "open").length
  const member = auditorOf(a, op)

  return (
    <Page className="flex-1">
      <PageHeader title={a.name} description={`${frameworksWords(a.frameworks)} · ${periodWords(a.period)}`}>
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
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <section aria-labelledby="audit-requests" className="min-w-0 lg:col-span-2">
          <Card className="gap-0 py-0">
            <PanelHeader
              title={<span id="audit-requests">Requests</span>}
              meta={a.requests.length ? `${a.requests.length} raised · ${open} open` : undefined}
            />
            {a.requests.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">
                {op.externalAuditor ? "No requests. Raise a request for the evidence you need." : "No requests. The audit's external auditors raise requests here."}
              </p>
            ) : (
              <ul aria-label="Requests" className="divide-y">
                {[...a.requests]
                  .sort((x, y) => Number(x.status !== "open") - Number(y.status !== "open") || y.raisedAt.localeCompare(x.raisedAt))
                  .map((r) => (
                    <RequestItem key={r.id} audit={a} request={r} />
                  ))}
              </ul>
            )}
          </Card>
        </section>
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader title="Audit details" />
            <FactFlow
              stack
              className="p-4"
              facts={[
                { key: "status", k: "Status", v: <Mark said={auditSaid(a)} /> },
                { key: "frameworks", k: "Frameworks", v: <FrameworkChips ids={a.frameworks} /> },
                { key: "period", k: "Period", v: periodWords(a.period) },
                { key: "opened", k: "Created", v: `by ${a.createdBy}, ${fdate(a.createdAt)}` },
                ...(a.closedAt ? [{ key: "closed", k: "Closed", v: `by ${a.closedBy}, ${fdate(a.closedAt)}` }] : []),
              ]}
            />
          </Card>
          <Card className="gap-0 py-0">
            <PanelHeader title="Members" meta="Admitted external auditors" />
            <AuditMembers audit={a} />
          </Card>
          <Card className="gap-0 py-0">
            <PanelHeader title="Evidence" meta="Limited to the audit period" />
            <AuditEvidence audit={a} />
          </Card>
        </div>
      </div>
      <RaiseRequestDialog audit={a} open={raising} onOpenChange={setRaising} />
    </Page>
  )
}
