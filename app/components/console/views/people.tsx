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
import { AccountActions, EnableButton, RoleEdit, UnlockButton } from "@/components/console/manage/person-controls"
import {
  ACCOUNT_STATE,
  ACCOUNT_STATES,
  accountState,
  changeable,
  Initials,
  lastSignInDate,
  NO_ROLE,
  ownedBy,
  pendingWord,
  peopleHref,
  personHref,
  personName,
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
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useAccounts, useRefreshAccounts } from "@/hooks/use-accounts"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount } from "@/lib/guardian/api-types"
import { plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

const FILTERS: { value: PeopleFilter; label: string; test: (a: ApiAccount) => boolean }[] = [
  { value: "all", label: "All", test: () => true },
  ...ACCOUNT_STATES.map((s) => ({ value: s, label: ACCOUNT_STATE[s].word, test: (a: ApiAccount) => accountState(a) === s })),
]

const ROLES = [...ROLE_ORDER, NO_ROLE]

const parse = (sp: URLSearchParams): PeopleParams => ({
  filter: FILTERS.find((f) => f.value === sp.get("filter"))?.value ?? "all",
  role: ROLES.find((r) => r === sp.get("role")) ?? "",
})

const head = tableHead
const cell = tableCell

/**
 * The people who may sign in, as Keycloak holds them: their role, their one
 * state (Active, Pending setup, Locked out, Disabled), when they last signed
 * in and the nodes they own, and every change an admin may make, beside the
 * value it changes. Auditors read it; admins change it; nobody below sees it.
 * Each row opens the person.
 */
export function PeopleView() {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const header = (
    <PageHeader
      title="People"
      description={
        g.can.readsEveryone
          ? "Console accounts, their roles and sign-in state, and the nodes each owns."
          : "Users who own a node in your realms, and their sign-in state."
      }
      info={{
        label: "About people",
        text: "Accounts are held in Keycloak. Auditors can view them; admins manage them here.",
      }}
    >
      {g.can.people && !brokered && (
        <Button onClick={() => g.openModal({ kind: "new-account" })}>
          <PlusIcon data-icon="inline-start" />
          {g.isAdmin ? "Create account" : "Create user"}
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.manage)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor or Manager role required"
        text="People and their roles are available to the Auditor, Manager and Admin roles."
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
  const accounts = useAccounts(g.can.manage)
  const refresh = useRefreshAccounts()
  const brokered = g.deployment.identityMode === "brokered"
  const [params, set] = useAddressParams(parse, peopleHref)
  const [query, setQuery] = React.useState("")
  const nodes = g.nodes.filter((n) => n.status === "active")
  // A manager's list holds only users, those who own a node in a realm they operate: their nodes say more than a role,
  // and it has no role to choose, so one the address names is not applied.
  const managerView = !g.can.readsEveryone
  const { filter } = params
  const role = managerView ? "" : params.role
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
  const ofRoleCount = (r: string) => all.filter((a) => (a.role ?? NO_ROLE) === r).length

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
        {!managerView && (
          <NativeSelect size="sm" aria-label="Role" className="max-sm:w-full" value={role} onChange={(e) => set({ role: e.target.value })}>
            <NativeSelectOption value="">Any role · {all.length}</NativeSelectOption>
            {ROLES.map((r) => (
              <NativeSelectOption key={r} value={r}>
                {roleWord(r)} · {ofRoleCount(r)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {narrowed && rows.length > 0 && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear filters
          </Button>
        )}
        <TableRefresh refresh={refresh} label="Refresh people" />
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {/* A phone gets the people as a list to tap, each opening the person, where every change waits. */}
        <ul aria-label="People" className="divide-y md:hidden">
          {pageRows.map((a) => (
            <li key={a.id}>
              <PersonListItem a={a} machines={ownedBy(nodes, a).length} />
            </li>
          ))}
        </ul>

        <Table className="min-w-230 text-sm max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Person</TableHead>
              <TableHead className={cn(head, "w-58")}>{managerView ? "Nodes" : "Role"}</TableHead>
              <TableHead className={cn(head, "w-64")}>State</TableHead>
              <TableHead className={cn(head, "w-30")}>Last sign-in</TableHead>
              {!managerView && <TableHead className={cn(head, "w-24 text-right")}>Nodes owned</TableHead>}
              <TableHead className={cn(head, "w-14")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${filter}|${role}|${pager.page}|${pager.size}`}>
            {pageRows.map((a) => {
              const may = changeable(a, g.can.people, brokered, g.isAdmin)
              const href = personHref(a.id)
              const open = rowOpenProps(() => router.push(href))
              const machines = ownedBy(nodes, a).length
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
                          <PersonTags a={a} />
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          <span className="font-mono">{a.username}</span>
                          {a.email ? ` · ${a.email}` : ""}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className={cell}>
                    {managerView ? (
                      <span className="font-mono text-xs">
                        {ownedBy(nodes, a)
                          .map((n) => n.name)
                          .join(", ")}
                      </span>
                    ) : (
                      <div className="flex flex-col gap-0.5">
                        <RoleEdit account={a} editable={may.role} />
                        {a.role === "guardian-manager" && (
                          <span className="text-xs text-muted-foreground">
                            {a.realmScope === "specific" ? "Allocated sub-realms" : "All realms"}
                          </span>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className={cell}>
                    <span className="flex min-h-7 items-center gap-2">
                      <PersonStateMark state={ACCOUNT_STATE[accountState(a)]} className="shrink-0" />
                      {accountState(a) === "pending" && (
                        <InfoTip label={`Setup required for ${a.username}`}>
                          Required at next sign-in: {a.pending.map(pendingWord).join(", ")}.
                        </InfoTip>
                      )}
                      {a.lockedOut && may.unlock && <UnlockButton account={a} />}
                      {may.enabled && <EnableButton account={a} quiet />}
                    </span>
                  </TableCell>
                  <TableCell className={cn(cell, "text-xs", a.lastSignInAt ? "font-mono" : "text-muted-foreground")}>
                    {lastSignInDate(a) ?? (a.lockedOut === null ? "Unknown" : "None recorded")}
                  </TableCell>
                  {!managerView && (
                    <TableCell className={cn(cell, "text-right tabular-nums", !machines && "text-muted-foreground")}>{machines}</TableCell>
                  )}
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
        {accounts.isPending && <Loading label="Loading accounts…" shape="rows" lines={5} />}
        {!accounts.isPending && accounts.error && <ReadError title="Accounts could not be loaded" error={accounts.error} retry={accounts} />}
        {!accounts.isPending && !accounts.error && rows.length === 0 && (
          <NoMatch onClear={narrowed ? clear : undefined}>{narrowed ? "No person matches." : "No accounts."}</NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

/** What marks an account beside its name: it is the operator's, the agency's, or Keycloak's alone. */
function PersonTags({ a }: { a: ApiAccount }) {
  return (
    <>
      {a.self && <Badge variant="outline">you</Badge>}
      {a.federated && <Badge variant="outline">Agency IdP</Badge>}
      {a.protected && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <Badge variant="outline">Keycloak only</Badge>
          <InfoTip label={`Why ${a.username} is protected`}>
            {a.username} {a.protected}. It can be changed only in Keycloak.
          </InfoTip>
        </span>
      )}
    </>
  )
}

/**
 * One person on a phone: the whole row opens them. Their name, tag and state;
 * their role, username and nodes; their last sign-in, after a lockout that
 * holds while the account is disabled.
 */
function PersonListItem({ a, machines }: { a: ApiAccount; machines: number }) {
  const state = accountState(a)
  return (
    <Link
      href={personHref(a.id)}
      className="flex w-full items-center gap-3 py-3 pr-2 pl-4 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <Initials a={a} className="size-10" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-medium">
            <span className="sr-only">Open </span>
            {personName(a)}
          </span>
          {(a.self || a.protected) && (
            <Badge variant="outline" className="shrink-0 font-normal text-foreground/60">
              {a.self ? "you" : "Keycloak only"}
            </Badge>
          )}
          <PersonStateMark state={ACCOUNT_STATE[state]} className="ml-auto shrink-0 text-xs" />
        </span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            {roleWord(a.role)}
            {a.role === "guardian-manager" ? ` (${a.realmScope === "specific" ? "allocated sub-realms" : "all realms"})` : ""} ·{" "}
            <span className="font-mono">{a.username}</span>
          </span>
          <span className="ml-auto shrink-0 tabular-nums">{plural(machines, "node")}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          {a.lockedOut && state !== "locked" && (
            <>
              <StatusDot tone="warn" className="size-2" />
              <span className="shrink-0">Locked out</span>
              <span aria-hidden className="text-muted-foreground">
                ·
              </span>
            </>
          )}
          <span className="shrink-0 text-muted-foreground">Last sign-in</span>
          <span className={cn(a.lastSignInAt ? "font-mono tabular-nums" : "text-muted-foreground")}>
            {lastSignInDate(a) ?? (a.lockedOut === null ? "Unknown" : "None recorded")}
          </span>
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}
