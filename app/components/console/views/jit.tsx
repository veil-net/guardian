"use client"

import * as React from "react"
import { BoxIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
  Loading,
  Meter,
  Page,
  PageHeader,
  Segmented,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { emptyCard, EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import {
  useApproveJitGrant,
  useDenyJitGrant,
  useExtendJitGrant,
  useRealmJitGrants,
  useRequestJitGrant,
  useRevokeJitGrant,
} from "@/hooks/use-jit"
import { useMe } from "@/hooks/use-me"
import type { ApiJitGrant } from "@/lib/guardian/api-types"
import { getNow } from "@/lib/guardian/format"
import { TTL_PRESETS } from "@/lib/guardian/policies"
import { toneBadge } from "@/lib/guardian/tone"

type JitFilter = "pending" | "active" | "history" | "all"

function minutesLeft(notAfter: string): number {
  return Math.max(0, Math.round((Date.parse(notAfter) - getNow()) / 60_000))
}

function durationMinutes(notBefore: string, notAfter: string): number {
  return Math.max(1, Math.round((Date.parse(notAfter) - Date.parse(notBefore)) / 60_000))
}

function formatGrantWhat(g: ApiJitGrant): string {
  const proto = (g.proto ?? "any").toUpperCase()
  if (g.portStart && g.portEnd) {
    return g.portStart === g.portEnd ? `${proto}/${g.portStart}` : `${proto}/${g.portStart}-${g.portEnd}`
  }
  return proto
}

/**
 * Network · Temporary access (offline JIT workflow):
 * - All eligible non-auditors submit requests; a peer must approve (strict
 *   separation of duties — self-approval and self-extension are blocked for
 *   every role, and there is no direct self-grant path).
 * - Operators review, approve, deny, extend, and revoke grants.
 * - Auditors and viewer-only Managers have read-only visibility (viewer-only
 *   Managers who own a node may still submit requests involving owned nodes).
 */
export function JitView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.jitRead ? (
        <Page>
          <PageHeader
            title="Temporary access"
            description="Review requests and approve time-bounded access with separation of duties."
          />
          <RoleRequired title="Network access required">
            Temporary access is unavailable without Network access.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <JitContent />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function JitContent() {
  const g = useConsole()
  const fallback = useFallbackRealm()
  const [params] = useScopedParams(
    (_, realm) => ({ realm: realm === ALL_REALMS ? "" : realm }),
    (p) => `/network/jit${p.realm ? `?realm=${encodeURIComponent(p.realm)}` : ""}`
  )
  const realmId = params.realm || fallback
  const realm = g.realms.find((r) => r.id === realmId)
  const [filter, setFilter] = React.useState<JitFilter>("pending")
  const [query, setQuery] = React.useState("")
  const [requestRealm, setRequestRealm] = React.useState<{ realmId: string } | null>(null)
  const [revokeTarget, setRevokeTarget] = React.useState<ApiJitGrant | null>(null)
  const [pendingId, setPendingId] = React.useState<string | null>(null)

  const me = useMe(g.live, { poll: false })
  const grants = useRealmJitGrants(realmId, { enabled: Boolean(realm) && g.can.jitRead })
  const requestJit = useRequestJitGrant(realmId)
  const approveJit = useApproveJitGrant(realmId)
  const denyJit = useDenyJitGrant(realmId)
  const extendJit = useExtendJitGrant(realmId)
  const revokeJit = useRevokeJitGrant(realmId)

  const all = React.useMemo(() => grants.data ?? [], [grants.data])
  const realmNodes = React.useMemo(
    () => g.nodes.filter((n) => realm && n.realm === realm.id && n.status === "active" && !n.observer),
    [g.nodes, realm],
  )
  const visible = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return all.filter((x) => {
      if (filter === "history") {
        if (x.status !== "expired" && x.status !== "revoked" && x.status !== "denied") return false
      } else if (filter !== "all" && x.status !== filter) {
        return false
      }
      if (q) {
        const cn = realmNodes.find((n) => n.id === x.clientNodeId)?.name ?? ""
        const tn = realmNodes.find((n) => n.id === x.targetNodeId)?.name ?? ""
        const hay = [x.requesterUsername ?? "", cn, tn, x.reason, x.externalTicketId ?? ""].join(" ").toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [all, filter, query, realmNodes])
  const pager = usePager(visible, 10, `${realmId}:${filter}:${query.trim()}`)

  if (!realm) {
    return (
      <Page>
        <PageHeader
          title="Temporary access"
          description="Review requests and approve time-bounded access with separation of duties."
        />
        <EmptyState icon={<BoxIcon />} title="No realms available" className={emptyCard}>
          {g.isUserOnly
            ? "You do not own any active nodes yet."
            : "No active sub-realms are currently allocated to your account."}
        </EmptyState>
      </Page>
    )
  }

  const canOperate = g.can.jitWrite && g.canOperateRealm(realm.id)
  const currentSubject = me.data?.subject ?? g.session.subject
  const currentUsername = me.data?.username ?? g.session.username
  const ownedRealmNodes = realmNodes.filter((n) => n.owner.subject === currentSubject)
  const isScopedToOwned = g.isUserOnly || (!g.isAuditorOnly && !canOperate)
  const canRequest = !g.isAuditorOnly
  const requestDisabledReason =
    isScopedToOwned && ownedRealmNodes.length === 0
      ? "You do not own an active node in this realm"
      : ""
  const nodeName = (id: string | null) => realmNodes.find((n) => n.id === id)?.name ?? (id ? id.slice(0, 8) : "—")

  const counts = {
    pending: all.filter((x) => x.status === "pending").length,
    active: all.filter((x) => x.status === "active").length,
    history: all.filter((x) => x.status === "expired" || x.status === "revoked" || x.status === "denied").length,
    all: all.length,
  }

  const refreshHandle = {
    lastUpdated: () => grants.dataUpdatedAt,
    pending: grants.isFetching,
    refresh: async () => {
      await grants.refetch()
    },
  }

  const statusBadge = (x: ApiJitGrant) => {
    if (x.status === "pending") {
      return (
        <Badge variant="outline" className={toneBadge.warn}>
          Pending approval
        </Badge>
      )
    }
    if (x.status === "active") {
      const left = minutesLeft(x.notAfter)
      return (
        <Badge variant="outline" className={left < 15 ? toneBadge.warn : toneBadge.ok}>
          {left}m left
        </Badge>
      )
    }
    if (x.status === "revoked") {
      return (
        <Badge variant="outline" className={toneBadge.bad}>
          Revoked early
        </Badge>
      )
    }
    if (x.status === "denied") {
      return (
        <Badge variant="outline" className={toneBadge.bad}>
          Denied
        </Badge>
      )
    }
    return (
      <Badge variant="outline" className={toneBadge.muted}>
        Expired
      </Badge>
    )
  }

  const isSelfRequest = (x: ApiJitGrant) =>
    currentSubject
      ? x.requesterSubject === currentSubject
      : Boolean(currentUsername) && x.requesterUsername === currentUsername

  const renderActions = (x: ApiJitGrant) => {
    if (!canOperate) return null
    const rowBusy = pendingId === x.id
    if (x.status === "pending") {
      const self = isSelfRequest(x)
      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {self ? (
            <span className="inline-flex items-center gap-1.5">
              <Blocked reason="You cannot approve your own request">
                <Button size="xs" disabled>
                  Approve
                </Button>
              </Blocked>
              <span className="text-xs text-muted-foreground">Self-approval blocked</span>
            </span>
          ) : (
            <Button
              size="xs"
              disabled={rowBusy}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => {
                setPendingId(x.id)
                void approveJit
                  .mutateAsync(x.id)
                  .then(() => g.flash("Temporary access approved"))
                  .catch((e) => g.flash(e instanceof Error ? e.message : "Could not approve"))
                  .finally(() => setPendingId((cur) => (cur === x.id ? null : cur)))
              }}
            >
              Approve
            </Button>
          )}
          <Button
            variant="outline"
            size="xs"
            disabled={rowBusy}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              setPendingId(x.id)
              void denyJit
                .mutateAsync({ id: x.id })
                .then(() => g.flash("Request denied"))
                .catch((e) => g.flash(e instanceof Error ? e.message : "Could not deny"))
                .finally(() => setPendingId((cur) => (cur === x.id ? null : cur)))
            }}
          >
            Deny
          </Button>
        </div>
      )
    }
    if (x.status === "active") {
      const self = isSelfRequest(x)
      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {self ? (
            <Blocked reason="You cannot extend your own temporary access grant">
              <Button variant="outline" size="xs" disabled>
                Extend +30m
              </Button>
            </Blocked>
          ) : (
            <Button
              variant="outline"
              size="xs"
              disabled={rowBusy}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => {
                setPendingId(x.id)
                const nextEnd = new Date(Math.max(getNow(), Date.parse(x.notAfter)) + 30 * 60_000).toISOString()
                void extendJit
                  .mutateAsync({ id: x.id, notAfter: nextEnd })
                  .then(() => g.flash("Extended by 30 minutes"))
                  .catch((e) => g.flash(e instanceof Error ? e.message : "Could not extend"))
                  .finally(() => setPendingId((cur) => (cur === x.id ? null : cur)))
              }}
            >
              Extend +30m
            </Button>
          )}
          <Button variant="destructive" size="xs" disabled={rowBusy} onClick={() => setRevokeTarget(x)}>
            Revoke now
          </Button>
        </div>
      )
    }
    return null
  }

  return (
    <Page>
      <PageHeader
        title="Temporary access"
        description={
          g.isUserOnly
            ? "Request short-term access to a node — automatically revoked when time is up."
            : "Review requests and approve time-bounded access with separation of duties."
        }
        scope={<RealmScope place="page" />}
      >
        {canRequest && (
          <Blocked reason={requestDisabledReason}>
            <Button
              size="sm"
              disabled={Boolean(requestDisabledReason)}
              onClick={() => setRequestRealm({ realmId: realm.id })}
            >
              <PlusIcon data-icon="inline-start" />
              Request temporary access
            </Button>
          </Blocked>
        )}
      </PageHeader>

      {grants.isPending ? (
        <Loading label="Loading temporary access" />
      ) : grants.error ? (
        <ReadError
          title="Could not load temporary access"
          error={grants.error}
          retry={grants}
        />
      ) : (
        <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
          <DataToolbar>
            <TableSearch
              value={query}
              onChange={setQuery}
              placeholder="Person, node, reason or ticket"
              label="Search temporary access"
            />
            <Segmented<JitFilter>
              value={filter}
              onValueChange={setFilter}
              label="Filter temporary access"
              items={[
                { value: "pending", label: "Pending approval", count: counts.pending },
                { value: "active", label: "Active", count: counts.active },
                { value: "history", label: "History", count: counts.history },
                { value: "all", label: "All", count: counts.all },
              ]}
            />
            {(query.trim() || filter !== "all") && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setQuery("")
                  setFilter("all")
                }}
              >
                Clear filters
              </Button>
            )}
            <TableRefresh refresh={refreshHandle} label="Refresh temporary access" />
          </DataToolbar>

          <div className={cn("flex-1", dataPanelBody)}>
            <Table className="max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Person</TableHead>
                  <TableHead className={tableHead}>Access requested</TableHead>
                  <TableHead className={tableHead}>Reason &amp; ticket</TableHead>
                  <TableHead className={tableHead}>Status</TableHead>
                  <TableHead className={cn(tableHead, "text-right")} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {pager.pageRows.map((x) => {
                  const total = durationMinutes(x.notBefore, x.notAfter)
                  const left = minutesLeft(x.notAfter)
                  const pct = Math.min(100, Math.max(4, Math.round((left / total) * 100)))
                  return (
                    <TableRow key={x.id}>
                      <TableCell className={tableCell}>
                        <div className="text-sm font-medium">{x.requesterUsername ?? x.requesterSubject.slice(0, 8)}</div>
                        <div className="text-xs text-muted-foreground">
                          {x.approverUsername || x.approverSubject
                            ? `${x.status === "denied" ? "Denied" : "Approved"} by ${x.approverUsername ?? x.approverSubject!.slice(0, 8)}`
                            : x.status === "pending"
                              ? "Awaiting peer approval"
                              : "Decision recorded"}
                        </div>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        <div className="font-mono font-medium">
                          {nodeName(x.clientNodeId)} → {nodeName(x.targetNodeId)}
                        </div>
                        <div className="text-muted-foreground">
                          {formatGrantWhat(x)} · {total}m
                        </div>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        <div>{x.reason}</div>
                        <div className="font-mono text-muted-foreground">
                          {x.externalTicketId ? x.externalTicketId : "Approved in Guardian"}
                        </div>
                      </TableCell>
                      <TableCell className={cn(tableCell, "min-w-36")}>
                        {statusBadge(x)}
                        {x.status === "active" && (
                          <Meter value={pct} tone={left < 15 ? "warn" : "ok"} label="Time remaining" className="mt-1.5" />
                        )}
                      </TableCell>
                      <TableCell className={cn(tableCell, "whitespace-nowrap text-right")}>{renderActions(x)}</TableCell>
                    </TableRow>
                  )
                })}
                {visible.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="p-0">
                      <NoMatch
                        onClear={
                          query.trim() || filter !== "all"
                            ? () => {
                                setQuery("")
                                setFilter("all")
                              }
                            : undefined
                        }
                      >
                        No requests in this view.
                      </NoMatch>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>

            {/* Mobile cards */}
            <ul className="divide-y md:hidden">
            {pager.pageRows.map((x) => {
              const total = durationMinutes(x.notBefore, x.notAfter)
              const left = minutesLeft(x.notAfter)
              const pct = Math.min(100, Math.max(4, Math.round((left / total) * 100)))
              return (
                <li key={x.id} className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{x.requesterUsername ?? x.requesterSubject.slice(0, 8)}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {nodeName(x.clientNodeId)} → {nodeName(x.targetNodeId)} · {formatGrantWhat(x)}
                      </div>
                    </div>
                    {statusBadge(x)}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {x.reason}
                    {x.externalTicketId ? ` · ${x.externalTicketId}` : ""}
                  </div>
                  {x.status === "active" && (
                    <Meter value={pct} tone={left < 15 ? "warn" : "ok"} label="Time remaining" />
                  )}
                  {renderActions(x)}
                </li>
              )
            })}
            {visible.length === 0 && (
              <li className="p-4">
                <NoMatch
                  onClear={
                    query.trim() || filter !== "all"
                      ? () => {
                          setQuery("")
                          setFilter("all")
                        }
                      : undefined
                  }
                >
                  No requests in this view.
                </NoMatch>
              </li>
            )}
          </ul>
          </div>
          {visible.length > 0 && <DataPager pager={pager.pager} />}
        </Card>
      )}

      <RequestJitDialog
        key={`${realm.id}-${requestRealm?.realmId === realm.id ? "open" : "closed"}`}
        open={requestRealm?.realmId === realm.id}
        onOpenChange={(open) => {
          const origin = requestRealm
          const rId = realm.id
          setRequestRealm((cur) => (open ? { realmId: rId } : cur === origin ? null : cur))
        }}
        isScopedToOwned={isScopedToOwned}
        nodes={isScopedToOwned ? ownedRealmNodes : realmNodes}
        onSubmit={async (payload) => {
          const origin = requestRealm
          await requestJit.mutateAsync(payload)
          g.flash("Temporary access requested")
          setRequestRealm((cur) => (cur === origin ? null : cur))
        }}
      />

      <RevokeJitDialog
        key={`${realm.id}:${revokeTarget?.realmId === realm.id ? revokeTarget.id : "closed"}`}
        grant={revokeTarget?.realmId === realm.id ? revokeTarget : null}
        onClose={() => {
          const originRealm = realm.id
          setRevokeTarget((cur) => (cur?.realmId === originRealm ? null : cur))
        }}
        onConfirm={async (reason) => {
          const originTarget = revokeTarget
          const originRealm = realm.id
          if (!originTarget || originTarget.realmId !== originRealm) return
          const res = await revokeJit.mutateAsync({ id: originTarget.id, reason })
          g.flash(
            res.killFlowsError
              ? `Access revoked (${res.flowsKilled} active flow(s) terminated; flow cleanup warning: ${res.killFlowsError})`
              : `Access revoked (${res.flowsKilled} active flow(s) terminated)`
          )
          setRevokeTarget((cur) => (cur?.id === originTarget.id ? null : cur))
        }}
      />
    </Page>
  )
}

function RequestJitDialog({
  open,
  onOpenChange,
  isScopedToOwned,
  nodes,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isScopedToOwned: boolean
  nodes: Array<{ id: string; name: string }>
  onSubmit: (body: {
    targetNodeId: string
    clientNodeId: string
    proto: string
    portStart: number | null
    portEnd: number | null
    notAfter: string
    reason: string
    externalTicketId?: string | null
  }) => Promise<void>
}) {
  const [clientNodeId, setClientNodeId] = React.useState(nodes[0]?.id ?? "")
  const [targetNodeId, setTargetNodeId] = React.useState(nodes[1]?.id ?? "")
  const [proto, setProto] = React.useState("tcp")
  const [port, setPort] = React.useState("5432")
  const [ttlMinutes, setTtlMinutes] = React.useState(60)
  const [reason, setReason] = React.useState("")
  const [externalTicketId, setExternalTicketId] = React.useState("")
  const [error, setError] = React.useState("")
  const [pending, setPending] = React.useState(false)

  const parsedPort = port.trim() ? Number(port) : null
  const singleNodeFallback = isScopedToOwned && nodes.length < 2

  const handleClientChange = (nextId: string) => {
    setClientNodeId(nextId)
    if (!singleNodeFallback && targetNodeId === nextId) {
      const alt = nodes.find((n) => n.id !== nextId)
      setTargetNodeId(alt?.id ?? "")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Request temporary access</DialogTitle>
          <DialogDescription>
            Your request waits for peer approval and automatically expires when the window ends (max 7 days).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="jit-client">From node</FieldLabel>
              <NativeSelect id="jit-client" value={clientNodeId} onChange={(e) => handleClientChange(e.target.value)}>
                {nodes.map((n) => (
                  <NativeSelectOption key={n.id} value={n.id}>
                    {n.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="jit-target">To node</FieldLabel>
              {singleNodeFallback ? (
                <Input
                  id="jit-target"
                  value={targetNodeId}
                  onChange={(e) => setTargetNodeId(e.target.value)}
                  placeholder="Target node ID"
                />
              ) : (
                <NativeSelect id="jit-target" value={targetNodeId} onChange={(e) => setTargetNodeId(e.target.value)}>
                  {nodes.map((n) => (
                    <NativeSelectOption key={n.id} value={n.id}>
                      {n.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="jit-proto">Protocol</FieldLabel>
              <NativeSelect id="jit-proto" value={proto} onChange={(e) => setProto(e.target.value)}>
                <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                <NativeSelectOption value="udp">UDP</NativeSelectOption>
                <NativeSelectOption value="icmp">ICMP</NativeSelectOption>
                <NativeSelectOption value="any">Any</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="jit-port">Port (blank = any)</FieldLabel>
              <Input id="jit-port" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
            </Field>
          </div>
          <Field>
            <FieldLabel>Duration</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {TTL_PRESETS.map((p) => (
                <Button
                  key={p.minutes}
                  type="button"
                  size="xs"
                  variant={ttlMinutes === p.minutes ? "default" : "outline"}
                  onClick={() => setTtlMinutes(p.minutes)}
                >
                  {p.label}
                </Button>
              ))}
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor="jit-reason">Reason</FieldLabel>
            <Input id="jit-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Investigate database latency" />
          </Field>
          <Field>
            <FieldLabel htmlFor="jit-ticket">External ticket ID (optional)</FieldLabel>
            <Input id="jit-ticket" value={externalTicketId} onChange={(e) => setExternalTicketId(e.target.value)} placeholder="CHG-4012" />
          </Field>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!reason.trim() || !targetNodeId.trim() || pending || clientNodeId === targetNodeId.trim()}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              setPending(true)
              setError("")
              void onSubmit({
                clientNodeId,
                targetNodeId: targetNodeId.trim(),
                proto,
                portStart: parsedPort,
                portEnd: parsedPort,
                notAfter: new Date(getNow() + ttlMinutes * 60_000).toISOString(),
                reason: reason.trim(),
                externalTicketId: externalTicketId.trim() || null,
              })
                .then(() => {
                  setReason("")
                  setExternalTicketId("")
                })
                .catch((e) => setError(e instanceof Error ? e.message : "Request failed"))
                .finally(() => setPending(false))
            }}
          >
            Submit request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RevokeJitDialog({
  grant,
  onClose,
  onConfirm,
}: {
  grant: ApiJitGrant | null
  onClose: () => void
  onConfirm: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = React.useState("")
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState("")
  return (
    <Dialog open={Boolean(grant)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Revoke temporary access</DialogTitle>
          <DialogDescription>
            This revokes the grant across the realm and severs any active flows carrying its grant ID.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field>
            <FieldLabel htmlFor="revoke-jit-reason">Reason (optional)</FieldLabel>
            <Input id="revoke-jit-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Completed early" />
          </Field>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              setPending(true)
              setError("")
              void onConfirm(reason.trim() || "Revoked by operator")
                .then(() => setReason(""))
                .catch((e) => setError(e instanceof Error ? e.message : "Could not revoke"))
                .finally(() => setPending(false))
            }}
          >
            Revoke now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
