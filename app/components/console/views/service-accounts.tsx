"use client"

import * as React from "react"
import { BotIcon, KeyRoundIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, PowerIcon, Trash2Icon } from "lucide-react"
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
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor } from "@/components/console/discover/scope"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Note,
  Page,
  PageHeader,
  Segmented,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useRefreshServiceAccounts, useServiceAccounts } from "@/hooks/use-service-accounts"
import type { ApiServiceAccount } from "@/lib/guardian/api-types"
import { ago, fdate } from "@/lib/guardian/format"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

type Filter = "all" | "active" | "inactive"

const REALM_SCOPE_WORD: Record<ApiServiceAccount["realmScope"], string> = {
  all: "All realms",
  specific: "Specific sub-realms",
  "own-created": "Own sub-realms",
}

function statusOf(sa: ApiServiceAccount): { label: string; tone: Tone; active: boolean } {
  if (sa.revoked) return { label: "Revoked", tone: "muted", active: false }
  if (!sa.enabled) return { label: "Disabled", tone: "muted", active: false }
  if (sa.expired) return { label: "Expired", tone: "warn", active: false }
  return { label: "Active", tone: "ok", active: true }
}

export function ServiceAccountsView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Service accounts"
      description="Keycloak client_credentials accounts scoped for MCP agents and external automation."
      info={{
        label: "About service accounts",
        text: "Each service account is a confidential Keycloak client with explicit capability scopes and a realm boundary. Every request to /mcp is authorised against live policy.",
      }}
    >
      {g.can.realm && (
        <Button onClick={() => g.openModal({ kind: "new-service-account" })}>
          <PlusIcon data-icon="inline-start" />
          Create service account
        </Button>
      )}
    </PageHeader>
  )

  if (!g.can.audit) {
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Service accounts are visible to Auditor, Manager and Admin roles. Admins can create, rotate, and revoke them."
      />
    )
  }

  return (
    <Page className="flex-1">
      {header}
      <ServiceAccountsPanel />
    </Page>
  )
}

function ServiceAccountsPanel() {
  const g = useConsole()
  const list = useServiceAccounts(g.can.audit)
  const refresh = useRefreshServiceAccounts()
  const [query, setQuery] = React.useState("")
  const [filter, setFilter] = React.useState<Filter>("all")

  const all = list.data?.serviceAccounts ?? []
  const q = query.trim().toLowerCase()
  const rows = all
    .filter((sa) => {
      if (filter === "all") return true
      const active = statusOf(sa).active
      return filter === "active" ? active : !active
    })
    .filter(
      (sa) =>
        !q ||
        `${sa.name} ${sa.description} ${sa.clientId} ${sa.scopes.join(" ")}`.toLowerCase().includes(q)
    )
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${q}`)
  const mcpUrl = list.data?.mcpUrl ?? `${g.deployment.apiUrl.replace(/\/+$/, "")}/mcp`

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      <Note className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b">
        <span>MCP Streamable HTTP endpoint:</span>
        <span className="font-mono text-foreground select-all">{mcpUrl}</span>
      </Note>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Name, client ID or scope" label="Search service accounts" />
        <Segmented
          label="Filter service accounts"
          value={filter}
          onValueChange={(v) => setFilter(v as Filter)}
          items={[
            { value: "all", label: "All", count: all.length },
            { value: "active", label: "Active", count: all.filter((s) => statusOf(s).active).length },
            { value: "inactive", label: "Inactive", count: all.filter((s) => !statusOf(s).active).length },
          ]}
        />
        <TableRefresh refresh={refresh} label="Refresh service accounts" />
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {list.isPending ? (
          <Loading shape="rows" label="Loading service accounts…" />
        ) : list.isError ? (
          <ReadError title="Could not load service accounts" error={list.error} retry={list} />
        ) : all.length === 0 ? (
          <EmptyState
            icon={<BotIcon />}
            title="No service accounts"
            action={
              g.can.realm && (
                <Button onClick={() => g.openModal({ kind: "new-service-account" })}>
                  <PlusIcon data-icon="inline-start" />
                  Create service account
                </Button>
              )
            }
          >
            Create a scoped service account to connect AI agents or external automation through the MCP endpoint.
          </EmptyState>
        ) : (
          <>
            <ul aria-label="Service accounts" className="divide-y md:hidden">
              {pageRows.map((sa) => {
                const st = statusOf(sa)
                return (
                  <li key={sa.id} className="flex flex-col gap-2 px-4 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-mono font-medium">{sa.name}</div>
                        <div className="truncate font-mono text-xs text-muted-foreground">{sa.clientId}</div>
                      </div>
                      <ServiceAccountMenu sa={sa} canEdit={g.can.realm && !sa.revoked} />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="inline-flex items-center gap-1.5">
                        <StatusDot tone={st.tone} className="size-2" />
                        {st.label}
                      </span>
                      <span className="text-muted-foreground">·</span>
                      <span>{REALM_SCOPE_WORD[sa.realmScope]}</span>
                      <span className="text-muted-foreground">·</span>
                      <span className="tabular-nums">{sa.scopes.length} scopes</span>
                      <span className="text-muted-foreground">·</span>
                      <span className="text-muted-foreground tabular-nums">
                        {sa.revoked && sa.revokedAt
                          ? `Revoked ${fdate(sa.revokedAt)}`
                          : `Expires ${fdate(sa.expiresAt)}`}
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>

            <Table className="min-w-220 text-sm max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Service account</TableHead>
                  <TableHead className={cn(tableHead, "w-56")}>Capabilities</TableHead>
                  <TableHead className={cn(tableHead, "w-36")}>Realm scope</TableHead>
                  <TableHead className={cn(tableHead, "w-28")}>Status</TableHead>
                  <TableHead className={cn(tableHead, "w-32")}>Expires</TableHead>
                  <TableHead className={cn(tableHead, "w-28")}>Last used</TableHead>
                  <TableHead className={cn(tableHead, "w-14")}>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${filter}|${pager.page}|${pager.size}`}>
                {pageRows.map((sa) => {
                  const st = statusOf(sa)
                  return (
                    <TableRow key={sa.id} className={cn(!st.active && "text-muted-foreground")}>
                      <TableCell className={tableCell}>
                        <div className="min-w-0">
                          <div className="truncate font-mono font-medium">{sa.name}</div>
                          <div className="truncate font-mono text-xs text-muted-foreground">{sa.clientId}</div>
                          {sa.description && (
                            <div className="max-w-72 truncate text-xs text-muted-foreground">{sa.description}</div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={tableCell}>
                        <div className="flex flex-wrap gap-1">
                          {sa.scopes.slice(0, 3).map((s) => (
                            <Badge key={s} variant="outline" className="font-mono text-xs">
                              {s}
                            </Badge>
                          ))}
                          {sa.scopes.length > 3 && (
                            <Badge variant="outline" className={cn(toneBadge.muted, "text-xs tabular-nums")}>
                              +{sa.scopes.length - 3}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        <div>{REALM_SCOPE_WORD[sa.realmScope]}</div>
                        {sa.realmScope === "specific" && (
                          <div className="text-muted-foreground tabular-nums">
                            {sa.realmIds.length} sub-realm{sa.realmIds.length === 1 ? "" : "s"}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot tone={st.tone} className="size-2" />
                          {st.label}
                        </span>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs text-muted-foreground tabular-nums")}>
                        {sa.revoked && sa.revokedAt ? `Revoked ${fdate(sa.revokedAt)}` : fdate(sa.expiresAt)}
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs text-muted-foreground tabular-nums")}>
                        {sa.lastUsedAt ? ago(sa.lastUsedAt) : "Never"}
                      </TableCell>
                      <TableCell className={tableCell}>
                        <ServiceAccountMenu sa={sa} canEdit={g.can.realm && !sa.revoked} />
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>

            {rows.length === 0 && (
              <NoMatch
                onClear={() => {
                  setQuery("")
                  setFilter("all")
                }}
              >
                No service account matches.
              </NoMatch>
            )}
          </>
        )}
      </div>
      {rows.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}

function ServiceAccountMenu({ sa, canEdit }: { sa: ApiServiceAccount; canEdit: boolean }) {
  const g = useConsole()
  if (!canEdit) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${sa.name}`} />}>
        <MoreHorizontalIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => g.openModal({ kind: "edit-service-account", serviceAccountId: sa.id })}>
          <PencilIcon />
          Edit scopes &amp; realms
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => g.openModal({ kind: "rotate-service-account", serviceAccountId: sa.id })}>
          <KeyRoundIcon />
          Rotate secret
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => g.openModal({ kind: "toggle-service-account", serviceAccountId: sa.id })}>
          <PowerIcon />
          {sa.enabled ? "Disable" : "Enable"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onClick={() => g.openModal({ kind: "delete-service-account", serviceAccountId: sa.id })}
        >
          <Trash2Icon />
          Revoke
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
