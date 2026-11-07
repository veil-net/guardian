"use client"

import * as React from "react"
import { AnimatePresence } from "motion/react"
import { LockIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { NO_ROLE, RoleSelect, roleOf } from "@/components/console/account-dialogs"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { InfoTip } from "@/components/console/info-tip"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import {
  Loading,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  Segmented,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import {
  useAccountEvents,
  useAccounts,
  useRefreshAccounts,
  useSignOutAccount,
  useUpdateAccount,
} from "@/hooks/use-accounts"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount, ApiAccountEvent } from "@/lib/guardian/api-types"
import { fdate, ftime } from "@/lib/guardian/format"
import { toneText, type Tone } from "@/lib/guardian/tone"

/**
 * The people who may sign in, as Keycloak holds them: their role, whether they
 * have finished their first sign-in, and every change an admin made. Auditors
 * read it; admins change it; nobody below sees it.
 */
export function AccountsView() {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  return (
    <Page className="flex-1">
      <PageHeader
        title="People"
        description="Kept in Keycloak. Admins change them here."
        info={{
          label: "About accounts",
          text: "The people who may sign in to this console, and their roles. Auditors read them; admins change them.",
        }}
      >
        {g.can.realm && !brokered && (
          <Button onClick={() => g.openModal({ kind: "new-account" })}>
            <PlusIcon data-icon="inline-start" />
            Create account
          </Button>
        )}
      </PageHeader>
      {g.can.audit ? (
        <>
          <People />
          <Activity />
        </>
      ) : (
        <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyMedia>
              <LockIcon className="size-5 text-muted-foreground" />
            </EmptyMedia>
            <EmptyTitle className="font-semibold">Accounts need guardian-auditor</EmptyTitle>
            <EmptyDescription>
              Who holds which role, and who changed it, is an access review. Your own account is in Keycloak&apos;s
              account page, from the menu under your name.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Page>
  )
}

const head = tableHead
const cell = tableCell

/** What an account's state reads as, and its dot. */
function stateOf(a: ApiAccount): { label: string; tone: Tone } {
  if (!a.enabled) return { label: "Disabled", tone: "bad" }
  if (a.pending.length) return { label: "Not signed in yet", tone: "warn" }
  return { label: "Active", tone: "ok" }
}

type StateFilter = "all" | "active" | "pending" | "disabled"

const STATES: { value: StateFilter; label: string; test: (a: ApiAccount) => boolean }[] = [
  { value: "all", label: "All", test: () => true },
  { value: "active", label: "Active", test: (a) => a.enabled && !a.pending.length },
  { value: "pending", label: "Not signed in", test: (a) => a.enabled && a.pending.length > 0 },
  { value: "disabled", label: "Disabled", test: (a) => !a.enabled },
]

const ANY_ROLE = ""

/**
 * A row's own action beside its value: shown with the row under a pointer or
 * keyboard focus, so a column of them does not shout, and always on touch.
 */
const rowAction =
  "ml-auto pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:focus-visible:opacity-100"

/** What an admin may change on this account here: nothing on their own or a protected one. */
function changeable(a: ApiAccount, isAdmin: boolean, brokered: boolean) {
  const open = isAdmin && !a.self && !a.protected
  // Brokered: the IdP holds everything but the emergency lock on a federated account.
  return { role: open && !brokered, enabled: open && (!brokered || a.federated), any: open && (!brokered || a.federated) }
}

function People() {
  const g = useConsole()
  const accounts = useAccounts(g.can.audit)
  const refresh = useRefreshAccounts()
  const brokered = g.deployment.identityMode === "brokered"
  const [filter, setFilter] = React.useState<StateFilter>("all")
  const [role, setRole] = React.useState(ANY_ROLE)
  const [query, setQuery] = React.useState("")

  const all = Object.values(accounts.data ?? {}).sort((a, b) => a.username.localeCompare(b.username))
  const ofRole = all.filter((a) => !role || (a.role ?? NO_ROLE) === role)
  const test = (STATES.find((x) => x.value === filter) ?? STATES[0]).test
  const q = query.trim().toLowerCase()
  const rows = ofRole
    .filter(test)
    .filter((a) => !q || `${a.username} ${a.firstName} ${a.lastName} ${a.email ?? ""}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${role}|${q}`)
  const narrowed = filter !== "all" || role !== ANY_ROLE || q !== ""

  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="People"
        meta={accounts.isPending ? "reading Keycloak…" : `${all.length} account${all.length === 1 ? "" : "s"}`}
      />
      {brokered && (
        <Note className="flex items-center gap-1.5 border-b">
          The agency identity provider holds these accounts and grants their roles at every sign-in.
          <InfoTip label="About brokered accounts">
            Create, re-role and remove people there. Disabling a federated account here is a lock the IdP cannot undo.
          </InfoTip>
        </Note>
      )}
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Username, name or email" label="Search accounts" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter accounts"
          value={filter}
          onValueChange={setFilter}
          items={STATES.map((x) => ({ value: x.value, label: x.label, count: ofRole.filter(x.test).length }))}
        />
        <NativeSelect size="sm" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)} className="font-mono">
          <NativeSelectOption value={ANY_ROLE}>any role</NativeSelectOption>
          {["guardian-admin", "guardian-manager", "guardian-auditor", "guardian-user"].map((r) => (
            <NativeSelectOption key={r} value={r}>
              {r}
            </NativeSelectOption>
          ))}
          <NativeSelectOption value={NO_ROLE}>no role</NativeSelectOption>
        </NativeSelect>
        <TableRefresh refresh={refresh} label="Refresh accounts" />
      </DataToolbar>
      <Table className="min-w-200 text-sm">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Account</TableHead>
            <TableHead className={cn(head, "w-72")}>Role</TableHead>
            <TableHead className={cn(head, "w-56")}>State</TableHead>
            <TableHead className={cn(head, "w-28")}>Created</TableHead>
            <TableHead className={cn(head, "w-14")}>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableRows animateKey={`${filter}|${role}|${pager.page}|${pager.size}`}>
          {pageRows.map((a) => {
            const state = stateOf(a)
            const may = changeable(a, g.can.realm, brokered)
            return (
              <TableRow key={a.id} className="group/row hover:bg-muted" aria-label={a.username}>
                <TableCell className={cell}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-medium">{a.username}</span>
                    {a.self && <Badge variant="outline">you</Badge>}
                    {a.federated && <Badge variant="secondary">agency IdP</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {[`${a.firstName} ${a.lastName}`.trim(), a.email].filter(Boolean).join(" · ") || "—"}
                  </div>
                </TableCell>
                <TableCell className={cell}>
                  <RoleCell account={a} editable={may.role} />
                </TableCell>
                <TableCell className={cell}>
                  <span className="flex min-h-7 items-center gap-2">
                    <StatusDot tone={a.protected ? "muted" : state.tone} />
                    {a.protected ? "Protected" : state.label}
                    {a.protected && <InfoTip label={`Why ${a.username} is protected`}>{a.protected}</InfoTip>}
                    {a.pending.length > 0 && !a.protected && a.enabled && (
                      <InfoTip label={`What ${a.username} has still to do`}>
                        At their first sign-in: {a.pending.map(pendingWord).join(", ")}.
                      </InfoTip>
                    )}
                    {may.enabled &&
                      (a.enabled ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          className={rowAction}
                          onClick={() => g.openModal({ kind: "account-enable", accountId: a.id })}
                        >
                          Disable
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className={rowAction}
                          onClick={() => g.openModal({ kind: "account-enable", accountId: a.id })}
                        >
                          Enable
                        </Button>
                      ))}
                  </span>
                </TableCell>
                <TableCell className={cn(cell, "font-mono text-xs text-muted-foreground")}>
                  {a.createdAt ? fdate(a.createdAt) : "—"}
                </TableCell>
                <TableCell className={cell}>{may.any && <AccountActions account={a} brokered={brokered} />}</TableCell>
              </TableRow>
            )
          })}
        </TableRows>
      </Table>
      {accounts.isPending && <Loading label="Reading Keycloak…" lines={5} className="p-4" />}
      {!accounts.isPending && rows.length === 0 && (
        <NoMatch onClear={narrowed ? () => (setFilter("all"), setRole(ANY_ROLE), setQuery("")) : undefined}>
          {accounts.error ? accounts.error.message : narrowed ? "No account matches." : "No accounts."}
        </NoMatch>
      )}
      <DataPager pager={pager} />
    </Card>
  )
}

/** What Keycloak still asks of someone at their first sign-in. */
export function pendingWord(action: string) {
  return action === "CONFIGURE_TOTP" ? "set up TOTP" : action === "UPDATE_PASSWORD" ? "choose a password" : action.toLowerCase()
}

/** An account's role, edited in its cell by an admin who may change it. */
function RoleCell({ account: a, editable }: { account: ApiAccount; editable: boolean }) {
  const g = useConsole()
  const update = useUpdateAccount()
  const { editing, pencil, open, close } = useEditing()
  const [role, setRole] = React.useState<string>(a.role ?? NO_ROLE)
  const [error, setError] = React.useState("")
  const now = a.role ?? NO_ROLE

  const cancel = () => {
    setError("")
    close()
  }
  async function save() {
    if (role === now) return cancel()
    try {
      await update.mutateAsync({ id: a.id, role: roleOf(role) })
      g.flash(`${a.username} is now ${role === NO_ROLE ? "without a role" : role}, from their next request.`)
      cancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <EditForm
          key="edit"
          label={`${a.username}’s role`}
          onSubmit={save}
          onCancel={cancel}
          pending={update.isPending}
          error={error}
        >
          <RoleSelect
            id={`role-${a.id}`}
            compact
            aria-label={`Role for ${a.username}`}
            value={role}
            onChange={(v) => {
              setRole(v)
              setError("")
            }}
            autoFocus
          />
        </EditForm>
      ) : (
        <span key="view" className="flex min-h-7 items-center gap-1.5">
          <span className="font-mono text-xs">{a.role ?? "no role"}</span>
          {editable && (
            <EditButton
              ref={pencil}
              label={`${a.username}’s role`}
              onClick={() => {
                setRole(now)
                open()
              }}
            />
          )}
        </span>
      )}
    </AnimatePresence>
  )
}

/** The rest of what an admin may do to this account, in its row's menu. */
function AccountActions({ account: a, brokered }: { account: ApiAccount; brokered: boolean }) {
  const g = useConsole()
  const signOut = useSignOutAccount()
  const open = (kind: "account-reset" | "account-delete") => g.openModal({ kind, accountId: a.id })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More for ${a.username}`} />}>
        <MoreHorizontalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {!brokered && <DropdownMenuItem onClick={() => open("account-reset")}>Reset password…</DropdownMenuItem>}
        <DropdownMenuItem
          onClick={() =>
            signOut.mutate(a.id, {
              onSuccess: () => g.flash(`${a.username} is signed out everywhere.`),
              onError: (err) => g.flash(err.message),
            })
          }
        >
          Sign out everywhere
        </DropdownMenuItem>
        {!brokered && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => open("account-delete")}>
              Delete…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const ACTION: Record<ApiAccountEvent["action"], string> = {
  created: "created",
  "role-changed": "changed the role of",
  disabled: "disabled",
  enabled: "enabled",
  "password-reset": "reset the password of",
  deleted: "deleted",
  "signed-out": "signed out",
  unlocked: "unlocked",
}

/**
 * How Keycloak answered, said only when it was not done: the record is written
 * before Keycloak is asked, so one it refused stays as `failed`, and one the API
 * never settled -- it stopped while Keycloak was answering -- as `pending`.
 */
const OUTCOME: Record<Exclude<ApiAccountEvent["outcome"], "done">, { label: string; tone: Tone }> = {
  failed: { label: "failed", tone: "bad" },
  pending: { label: "not confirmed", tone: "muted" },
}

const outcomeOf = (e: ApiAccountEvent) => (e.outcome === "done" ? null : OUTCOME[e.outcome])

/** What changed, beyond the action itself: the role before and after. */
function detailOf(e: ApiAccountEvent) {
  const role = (r: string | null | undefined) => r ?? "no role"
  if (e.action === "role-changed") return `${role(e.details.from)} → ${role(e.details.to)}`
  if (e.action === "created" || e.action === "deleted") return role(e.details.role)
  return ""
}

function Activity() {
  const g = useConsole()
  const events = useAccountEvents(g.can.audit)
  const refresh = useRefreshAccounts()
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const all = events.data ?? []
  const rows = all.filter(
    (e) =>
      !q ||
      `${e.actor} ${ACTION[e.action]} ${e.target} ${outcomeOf(e)?.label ?? ""} ${detailOf(e)} ${e.sourceAddr ?? ""}`
        .toLowerCase()
        .includes(q),
  )
  const { pageRows, pager } = usePager(rows, 15, q)

  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Activity" meta="what admins changed here · newest first" />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Who, whom or what" label="Search activity" />
        <TableRefresh refresh={refresh} label="Refresh activity" />
      </DataToolbar>
      {/* No minimum width: nothing in it is focusable, so a table that scrolled
          sideways on a phone would be one a keyboard could not scroll. */}
      <Table className="text-xs">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={cn(head, "w-28")}>When (UTC)</TableHead>
            <TableHead className={head}>Change</TableHead>
            <TableHead className={head}>Role</TableHead>
            <TableHead className={cn(head, "w-32")}>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableRows animateKey={`${pager.page}|${pager.size}`}>
          {pageRows.map((e) => (
            <TableRow key={e.id} className="hover:bg-muted">
              <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{ftime(e.at)}</TableCell>
              <TableCell className={cn(cell, "whitespace-normal")}>
                <span className="font-mono">{e.actor}</span> {ACTION[e.action]}{" "}
                <span className="font-mono">{e.target}</span>
                {outcomeOf(e) && (
                  <>
                    {" · "}
                    <span className={cn("font-medium", toneText[outcomeOf(e)!.tone])}>{outcomeOf(e)!.label}</span>
                  </>
                )}
              </TableCell>
              <TableCell className={cn(cell, "font-mono whitespace-normal text-muted-foreground")}>
                {detailOf(e) || "—"}
              </TableCell>
              <TableCell className={cn(cell, "font-mono")}>{e.sourceAddr ?? "—"}</TableCell>
            </TableRow>
          ))}
          {!events.isPending && rows.length === 0 && (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={4} className="py-9 text-center text-sm text-muted-foreground">
                {events.error ? events.error.message : q ? "No change matches." : "Nothing changed here yet."}
              </TableCell>
            </TableRow>
          )}
        </TableRows>
      </Table>
      {events.isPending && <Loading label="Reading the record…" lines={4} className="p-4" />}
      <DataPager pager={pager} />
    </Card>
  )
}
