"use client"

import * as React from "react"
import { BotIcon, ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import {
  dataPanel,
  dataPanelBody,
  Loading,
  Note,
  Page,
  PageHeader,
  RowOpenButton,
  rowOpenProps,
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
import {
  SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  summarizeCapabilities,
  type ResourceCatalogueEntry,
} from "@/lib/guardian/types"

type Filter = "all" | "active" | "inactive"

const FILTERS: readonly Filter[] = ["all", "active", "inactive"]

const parse = (sp: URLSearchParams): { filter: Filter } => {
  const f = sp.get("filter")
  return { filter: FILTERS.includes(f as Filter) ? (f as Filter) : "all" }
}

const href = ({ filter }: { filter: Filter }) =>
  filter === "all" ? "/manage/service-accounts" : `/manage/service-accounts?filter=${filter}`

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
        text: "Each service account is a confidential Keycloak client with RBAC resource privileges and a realm boundary. Select any row to inspect or configure it in the side panel.",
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
        text="Service accounts are visible to the Auditor and Admin roles. Admins can create, configure, rotate, and revoke them."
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

function CapabilityBadges({
  scopes,
  catalogue,
}: {
  scopes: readonly string[]
  catalogue: readonly ResourceCatalogueEntry[]
}) {
  const cap = summarizeCapabilities(scopes, catalogue)
  if (cap.items.length === 0) {
    return <span className="text-xs text-muted-foreground">No privileges</span>
  }
  const rest = cap.items.slice(3)
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        {cap.items.slice(0, 3).map((item) => (
          <Badge
            key={item.id}
            variant="outline"
            className={cn("gap-1 text-xs", item.mode === "RW" && toneBadge.ok)}
          >
            <span>{item.label}</span>
            <span className="font-mono text-xs font-semibold opacity-80">{item.mode}</span>
          </Badge>
        ))}
        {rest.length > 0 && (
          <Tooltip>
            <TooltipTrigger
              render={<Badge variant="outline" className="text-xs text-muted-foreground tabular-nums" />}
            >
              +{rest.length}
            </TooltipTrigger>
            <TooltipContent>{rest.map((x) => `${x.label} (${x.mode})`).join(", ")}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">
        {cap.writeCount === 0
          ? `Read-only · ${cap.readCount} ${cap.readCount === 1 ? "resource" : "resources"}`
          : `${cap.items.length} ${cap.items.length === 1 ? "resource" : "resources"} · ${cap.readCount} read, ${cap.writeCount} write`}
      </div>
    </div>
  )
}

function ServiceAccountsPanel() {
  const g = useConsole()
  const list = useServiceAccounts(g.can.audit)
  const refresh = useRefreshServiceAccounts()
  const [params, setParams] = useAddressParams(parse, href)
  const [query, setQuery] = React.useState("")
  const { filter } = params

  const catalogue = list.data?.catalogue ?? SERVICE_ACCOUNT_RESOURCE_CATALOGUE
  const all = list.data?.serviceAccounts ?? []
  const realmNames = React.useMemo(
    () => new Map(g.allRealms.map((r) => [r.id, r.name])),
    [g.allRealms]
  )
  const q = query.trim().toLowerCase()
  const rows = all
    .filter((sa) => {
      if (filter === "all") return true
      const active = statusOf(sa).active
      return filter === "active" ? active : !active
    })
    .filter((sa) => {
      if (!q) return true
      const cap = summarizeCapabilities(sa.scopes, catalogue)
      const labels = cap.items.map((x) => x.label).join(" ")
      return `${sa.name} ${sa.description} ${sa.clientId} ${sa.scopes.join(" ")} ${labels}`.toLowerCase().includes(q)
    })
  const { pageRows, pager } = usePager(rows, 20, `${filter}|${q}`)
  const narrowed = filter !== "all" || q !== ""
  const clear = () => {
    setParams({ filter: "all" })
    setQuery("")
  }
  const mcpUrl = list.data?.mcpUrl ?? `${g.deployment.apiUrl.replace(/\/+$/, "")}/mcp`
  const tokenUrl =
    list.data?.tokenUrl ?? `${g.deployment.keycloakUrl.replace(/\/+$/, "")}/realms/guardian/protocol/openid-connect/token`

  const realmListLabel = (sa: ApiServiceAccount) =>
    sa.realmIds.map((id) => realmNames.get(id) ?? id).join(", ")

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      <Note className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-b">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span>MCP endpoint:</span>
          <span className="font-mono break-all text-foreground select-all">{mcpUrl}</span>
          <CopyButton value={mcpUrl} label="Copy MCP endpoint" />
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span>Token URL:</span>
          <span className="font-mono break-all text-foreground select-all">{tokenUrl}</span>
          <CopyButton value={tokenUrl} label="Copy token URL" />
        </span>
      </Note>
      <DataToolbar>
        <TableSearch
          value={query}
          onChange={setQuery}
          placeholder="Name, client ID or resource"
          label="Search service accounts"
        />
        <Segmented
          label="Filter service accounts"
          value={filter}
          onValueChange={(v) => setParams({ filter: v as Filter })}
          items={[
            { value: "all", label: "All", count: all.length },
            { value: "active", label: "Active", count: all.filter((s) => statusOf(s).active).length },
            { value: "inactive", label: "Inactive", count: all.filter((s) => !statusOf(s).active).length },
          ]}
        />
        {narrowed && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear filters
          </Button>
        )}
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
                  <li key={sa.id} className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => g.openServiceAccount(sa.id)}
                      className="flex w-full flex-col gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-mono font-medium">{sa.name}</div>
                          <div className="truncate font-mono text-xs text-muted-foreground">{sa.clientId}</div>
                        </div>
                        <ChevronRightIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      </div>
                      <CapabilityBadges scopes={sa.scopes} catalogue={catalogue} />
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot tone={st.tone} className="size-2" />
                          {st.label}
                        </span>
                        <span className="text-muted-foreground">·</span>
                        <span>
                          {sa.realmScope === "specific" && sa.realmIds.length > 0
                            ? realmListLabel(sa)
                            : REALM_SCOPE_WORD[sa.realmScope]}
                        </span>
                        <span className="text-muted-foreground">·</span>
                        <span className="font-mono text-muted-foreground tabular-nums">
                          {sa.revoked && sa.revokedAt ? `Revoked ${fdate(sa.revokedAt)}` : `Expires ${fdate(sa.expiresAt)}`}
                        </span>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>

            <Table className="min-w-220 text-sm max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Service account</TableHead>
                  <TableHead className={cn(tableHead, "w-76")}>Capabilities</TableHead>
                  <TableHead className={cn(tableHead, "w-40")}>Realm scope</TableHead>
                  <TableHead className={cn(tableHead, "w-28")}>Status</TableHead>
                  <TableHead className={cn(tableHead, "w-32")}>Expires</TableHead>
                  <TableHead className={cn(tableHead, "w-28")}>Last used</TableHead>
                  <TableHead className={cn(tableHead, "w-10")}>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${filter}|${pager.page}|${pager.size}`}>
                {pageRows.map((sa) => {
                  const st = statusOf(sa)
                  return (
                    <TableRow
                      key={sa.id}
                      {...rowOpenProps(() => g.openServiceAccount(sa.id))}
                      className={cn(!st.active && "text-muted-foreground")}
                    >
                      <TableCell className={tableCell}>
                        <div className="min-w-0">
                          <div className="truncate font-mono font-medium text-foreground">{sa.name}</div>
                          <div className="truncate font-mono text-xs text-muted-foreground">{sa.clientId}</div>
                          {sa.description && (
                            <div className="max-w-72 truncate text-xs text-muted-foreground">{sa.description}</div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={tableCell}>
                        <CapabilityBadges scopes={sa.scopes} catalogue={catalogue} />
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        <div>{REALM_SCOPE_WORD[sa.realmScope]}</div>
                        {sa.realmScope === "specific" && sa.realmIds.length > 0 && (
                          <div className="max-w-36 truncate font-mono text-muted-foreground">{realmListLabel(sa)}</div>
                        )}
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        <span className="inline-flex items-center gap-1.5 text-foreground">
                          <StatusDot tone={st.tone} className="size-2" />
                          {st.label}
                        </span>
                      </TableCell>
                      <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground tabular-nums")}>
                        {sa.revoked && sa.revokedAt ? `Revoked ${fdate(sa.revokedAt)}` : fdate(sa.expiresAt)}
                      </TableCell>
                      <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground tabular-nums")}>
                        {sa.lastUsedAt ? ago(sa.lastUsedAt) : "Never"}
                      </TableCell>
                      <TableCell className={tableCell}>
                        <RowOpenButton name={`Open ${sa.name}`} onOpen={() => g.openServiceAccount(sa.id)}>
                          <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
                        </RowOpenButton>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>

            {rows.length === 0 && (
              <NoMatch onClear={clear}>No service account matches.</NoMatch>
            )}
          </>
        )}
      </div>
      {rows.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}
