"use client"

import * as React from "react"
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { Note, Page, PageHeader, PanelHeader, StatusDot, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { useAccountEvents, useAccounts, useSignOutAccount } from "@/hooks/use-accounts"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount, ApiAccountEvent } from "@/lib/guardian/api-types"
import { fdate, ftime } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"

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
        title="Accounts"
        description="The people who may sign in to this console, and their roles. Kept in Keycloak, changed here by admins."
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

function People() {
  const g = useConsole()
  const accounts = useAccounts(g.can.audit)
  const brokered = g.deployment.identityMode === "brokered"
  const rows = Object.values(accounts.data ?? {}).sort((a, b) => a.username.localeCompare(b.username))
  const { pageRows, pager } = usePager(rows, 20, "")

  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="People"
        meta={accounts.isPending ? "reading Keycloak…" : `${rows.length} account${rows.length === 1 ? "" : "s"}`}
      />
      {brokered && (
        <Note className="border-b">
          The agency identity provider holds these accounts, and its groups grant the roles at every sign-in — create,
          re-role and remove people there. Disabling a federated account here is a lock the IdP cannot undo.
        </Note>
      )}
      <Table className="min-w-200 text-sm">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Account</TableHead>
            <TableHead className={cn(head, "w-44")}>Role</TableHead>
            <TableHead className={cn(head, "w-44")}>State</TableHead>
            <TableHead className={cn(head, "w-28")}>Created</TableHead>
            <TableHead className={cn(head, "w-14")}>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageRows.map((a) => {
            const state = stateOf(a)
            return (
              <TableRow key={a.id} className="hover:bg-muted" aria-label={a.username}>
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
                <TableCell className={cn(cell, "font-mono text-xs")}>{a.role ?? "no role"}</TableCell>
                <TableCell className={cell}>
                  <span className="flex items-center gap-2">
                    <StatusDot tone={a.protected ? "muted" : state.tone} />
                    {a.protected ? "Protected" : state.label}
                  </span>
                  {a.protected && <div className="text-xs text-muted-foreground">{a.protected}</div>}
                </TableCell>
                <TableCell className={cn(cell, "font-mono text-xs text-muted-foreground")}>
                  {a.createdAt ? fdate(a.createdAt) : "—"}
                </TableCell>
                <TableCell className={cell}>
                  <AccountActions account={a} brokered={brokered} />
                </TableCell>
              </TableRow>
            )
          })}
          {!accounts.isPending && rows.length === 0 && (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={5} className="py-9 text-center text-sm text-muted-foreground">
                {accounts.error ? accounts.error.message : "No accounts."}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <DataPager pager={pager} />
    </Card>
  )
}

/** What an admin may do to this account. Nothing, for their own or a protected one. */
function AccountActions({ account: a, brokered }: { account: ApiAccount; brokered: boolean }) {
  const g = useConsole()
  const signOut = useSignOutAccount()
  if (!g.can.realm || a.self || a.protected) return null
  // Brokered: the IdP holds everything but the emergency lock on a federated account.
  if (brokered && !a.federated) return null

  const open = (kind: "account-role" | "account-enable" | "account-reset" | "account-delete") =>
    g.openModal({ kind, accountId: a.id })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Change ${a.username}`} />}>
        <MoreHorizontalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {!brokered && <DropdownMenuItem onClick={() => open("account-role")}>Change role…</DropdownMenuItem>}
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
        <DropdownMenuItem onClick={() => open("account-enable")}>{a.enabled ? "Disable…" : "Enable…"}</DropdownMenuItem>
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
}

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
  const rows = events.data ?? []
  const { pageRows, pager } = usePager(rows, 15, "")

  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Activity" meta="what admins changed here · newest first" />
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
        <TableBody>
          {pageRows.map((e) => (
            <TableRow key={e.id} className="hover:bg-muted">
              <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{ftime(e.at)}</TableCell>
              <TableCell className={cn(cell, "whitespace-normal")}>
                <span className="font-mono">{e.actor}</span> {ACTION[e.action]}{" "}
                <span className="font-mono">{e.target}</span>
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
                {events.error ? events.error.message : "Nothing changed here yet."}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <DataPager pager={pager} />
    </Card>
  )
}
