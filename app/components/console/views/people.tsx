"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import { AccountActions, EnableButton, Lockout, RoleEdit } from "@/components/console/manage/person-controls"
import {
  changeable,
  Initials,
  issuedBy,
  lastSignInDate,
  NO_ROLE,
  ownedBy,
  pendingWord,
  peopleHref,
  personHref,
  personName,
  personState,
  PersonStateMark,
  ROLE_ORDER,
  roleWord,
  type PeopleFilter,
  type PeopleParams,
} from "@/components/console/manage/vocabulary"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Note,
  Page,
  PageHeader,
  rowOpenProps,
  Segmented,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useAccounts, useRefreshAccounts } from "@/hooks/use-accounts"
import { useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"

const FILTERS: { value: PeopleFilter; label: string; test: (a: ApiAccount) => boolean }[] = [
  { value: "all", label: "All", test: () => true },
  { value: "active", label: "Active", test: (a) => a.enabled && !a.pending.length },
  { value: "pending", label: "Pending setup", test: (a) => a.enabled && a.pending.length > 0 },
  { value: "disabled", label: "Disabled", test: (a) => !a.enabled },
]

const ROLES = [...ROLE_ORDER, NO_ROLE]

const parse = (sp: URLSearchParams): PeopleParams => ({
  filter: FILTERS.find((f) => f.value === sp.get("filter"))?.value ?? "all",
  role: ROLES.find((r) => r === sp.get("role")) ?? "",
})

const head = tableHead
const cell = tableCell

/**
 * The people who may sign in, as Keycloak holds them: their role, whether they
 * may sign in and when they last did, what they look after, and every change
 * an admin may make, beside the value it changes. Auditors read it; admins
 * change it; nobody below sees it. Each row opens the person.
 */
export function PeopleView() {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const header = (
    <PageHeader
      title="People"
      description="Console accounts, their roles and sign-in status, and what each person owns."
      info={{
        label: "About people",
        text: "Accounts are held in Keycloak. Auditors can view them; admins manage them here.",
      }}
    >
      {g.can.realm && !brokered && (
        <Button onClick={() => g.openModal({ kind: "new-account" })}>
          <PlusIcon data-icon="inline-start" />
          Create account
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="People and their roles are available to the Auditor, Manager and Admin roles. To manage your own account, open Keycloak account from the account menu."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <People />
    </Page>
  )
}

function People() {
  const g = useConsole()
  const router = useRouter()
  const accounts = useAccounts(g.can.audit)
  const certs = useCertificates({ enabled: g.can.audit, poll: false })
  const refresh = useRefreshAccounts()
  const brokered = g.deployment.identityMode === "brokered"
  const [params, set] = useAddressParams(parse, peopleHref)
  const [query, setQuery] = React.useState("")
  const { filter, role } = params

  const certList = Object.values(certs.data ?? {})
  const nodes = g.nodes.filter((n) => n.status === "active")
  const all = Object.values(accounts.data ?? {}).sort((a, b) => personName(a).localeCompare(personName(b)))
  const ofRole = all.filter((a) => !role || (a.role ?? NO_ROLE) === role)
  const test = (FILTERS.find((x) => x.value === filter) ?? FILTERS[0]).test
  const q = query.trim().toLowerCase()
  const rows = ofRole
    .filter(test)
    .filter((a) => !q || `${a.username} ${a.firstName} ${a.lastName} ${a.email ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${role}|${q}`)
  const narrowed = filter !== "all" || role !== "" || q !== ""
  const clear = () => {
    set({ filter: "all", role: "" })
    setQuery("")
  }

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      {brokered && (
        <Note className="flex items-center gap-1.5 border-b">
          Accounts and roles are managed by the agency identity provider and applied at each sign-in.
          <InfoTip label="About brokered accounts">
            Create accounts, change roles and remove accounts in the identity provider. An account disabled here stays
            disabled whatever the identity provider grants.
          </InfoTip>
        </Note>
      )}
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Name, username or email" label="Search people" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter people"
          value={filter}
          onValueChange={(f) => set({ filter: f })}
          items={FILTERS.map((x) => ({ value: x.value, label: x.label, count: ofRole.filter(x.test).length }))}
        />
        <NativeSelect size="sm" aria-label="Role" value={role} onChange={(e) => set({ role: e.target.value })}>
          <NativeSelectOption value="">Any role</NativeSelectOption>
          {ROLES.map((r) => (
            <NativeSelectOption key={r} value={r}>
              {roleWord(r)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <TableRefresh refresh={refresh} label="Refresh people" />
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {/* A phone gets the people as a list to tap, each opening the person, where every change waits. */}
        <ul aria-label="People" className="divide-y md:hidden">
          {pageRows.map((a) => (
            <li key={a.id}>
              <PersonListItem a={a} />
            </li>
          ))}
        </ul>

        <Table className="min-w-250 text-sm max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Person</TableHead>
              <TableHead className={cn(head, "w-36")}>Role</TableHead>
              <TableHead className={cn(head, "w-48")}>Status</TableHead>
              <TableHead className={cn(head, "w-56")}>Last sign-in</TableHead>
              <TableHead className={cn(head, "w-20 text-right")}>Nodes</TableHead>
              <TableHead className={cn(head, "w-24 text-right")}>Certificates</TableHead>
              <TableHead className={cn(head, "w-32 pl-6")}>Created</TableHead>
              <TableHead className={cn(head, "w-14")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${filter}|${role}|${pager.page}|${pager.size}`}>
            {pageRows.map((a) => {
              const state = personState(a)
              const may = changeable(a, g.can.realm, brokered)
              const href = personHref(a.id)
              const open = rowOpenProps(() => router.push(href))
              const machines = ownedBy(nodes, a).length
              const issued = issuedBy(certList, a).length
              return (
                <TableRow key={a.id} {...open} className={cn(open.className, "hover:bg-muted")} aria-label={a.username}>
                  <TableCell className={cell}>
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Initials a={a} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={href}
                            onClick={(e) => e.stopPropagation()}
                            className="font-medium outline-none hover:underline focus-visible:underline underline-offset-4"
                          >
                            {personName(a)}
                          </Link>
                          {a.self && <Badge variant="outline">you</Badge>}
                          {a.federated && <Badge variant="secondary">Agency IdP</Badge>}
                          {a.protected && (
                            <span className="inline-flex items-center gap-1 whitespace-nowrap">
                              <Badge variant="outline">Keycloak only</Badge>
                              <InfoTip label={`Why ${a.username} is protected`}>
                                {a.username} {a.protected}. It can be changed only in Keycloak.
                              </InfoTip>
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          <span className="font-mono">{a.username}</span>
                          {a.email ? ` · ${a.email}` : ""}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className={cell}>
                    <RoleEdit account={a} editable={may.role} />
                  </TableCell>
                  <TableCell className={cell}>
                    <span className="flex min-h-7 items-center gap-2">
                      <PersonStateMark state={state} />
                      {a.pending.length > 0 && a.enabled && (
                        <InfoTip label={`Setup required for ${a.username}`}>
                          Required at next sign-in: {a.pending.map(pendingWord).join(", ")}.
                        </InfoTip>
                      )}
                      {may.enabled && <EnableButton account={a} quiet />}
                    </span>
                  </TableCell>
                  <TableCell className={cell}>
                    <div className="flex flex-col items-start gap-1">
                      <span className={cn("font-mono text-xs", !a.lastSignInAt && "text-muted-foreground")}>
                        {lastSignInDate(a) ?? (a.lockedOut === null ? "Unknown" : "None recorded")}
                      </span>
                      <Lockout account={a} canUnlock={may.unlock} className="flex-nowrap text-xs" />
                    </div>
                  </TableCell>
                  <TableCell className={cn(cell, "text-right font-mono text-xs", !machines && "text-muted-foreground")}>{machines}</TableCell>
                  <TableCell className={cn(cell, "text-right font-mono text-xs", !issued && "text-muted-foreground")}>{issued}</TableCell>
                  <TableCell className={cn(cell, "pl-6 font-mono text-xs text-muted-foreground")}>
                    {a.createdAt ? fdate(a.createdAt) : "—"}
                  </TableCell>
                  <TableCell className={cell}>
                    {may.any ? (
                      <AccountActions account={a} may={may} />
                    ) : (
                      <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {accounts.isPending && <Loading label="Loading accounts…" lines={5} className="p-4" />}
        {!accounts.isPending && rows.length === 0 && (
          <NoMatch onClear={narrowed ? clear : undefined}>
            {accounts.error ? accounts.error.message : narrowed ? "No person matches." : "No accounts."}
          </NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

/** One person on a phone: the whole row opens them, with their state, role and last sign-in. */
function PersonListItem({ a }: { a: ApiAccount }) {
  const state = personState(a)
  return (
    <Link
      href={personHref(a.id)}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <Initials a={a} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 truncate font-medium">
            <span className="sr-only">Open </span>
            {personName(a)}
          </span>
          <PersonStateMark state={state} className="shrink-0 text-xs" />
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {roleWord(a.role)} · <span className="font-mono">{a.username}</span>
          {a.lockedOut ? " · locked out" : lastSignInDate(a) ? ` · signed in ${lastSignInDate(a)}` : ""}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}
