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
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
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
  useCreateJitGrant,
  useDenyJitGrant,
  useExtendJitGrant,
  useRealmJitGrants,
  useRequestJitGrant,
  useRevokeJitGrant,
} from "@/hooks/use-jit"
import type { ApiJitGrant } from "@/lib/guardian/api-types"
import { getNow } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

type JitFilter = "pending" | "active" | "history" | "all"

const TTL_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: "15m", minutes: 15 },
  { label: "30m", minutes: 30 },
  { label: "1h", minutes: 60 },
  { label: "6h", minutes: 360 },
]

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
 * Protect · Temporary access (offline JIT workflow):
 * - Admins & Managers review requests, grant, extend, and revoke (with strict
 *   separation of duties — self-approval is blocked for every role).
 * - Users submit self-service requests involving nodes they own.
 * - Auditors and viewer-only Managers have read-only visibility.
 */
export function JitView() {
  const g = useConsole()
  if (!g.can.jitRead) {
    return (
      <Page>
        <PageHeader
          title="Temporary access"
          description="Review requests and grant time-bounded access with separation of duties."
        />
        <RoleRequired title="Protect access required">
          Temporary access is unavailable when Protect is disabled.
        </RoleRequired>
      </Page>
    )
  }
  return (
    <RequireCredential>
      <JitContent />
    </RequireCredential>
  )
}

function JitContent() {
  const g = useConsole()
  const fallback = useFallbackRealm()
  const [params] = useScopedParams(
    (_, realm) => ({ realm: realm === ALL_REALMS ? "" : realm }),
    (p) => `/protect/jit${p.realm ? `?realm=${encodeURIComponent(p.realm)}` : ""}`
  )
  const realmId = params.realm || fallback
  const realm = g.realms.find((r) => r.id === realmId)
  const [filter, setFilter] = React.useState<JitFilter>("pending")
  const [requestOpen, setRequestOpen] = React.useState(false)
  const [revokeTarget, setRevokeTarget] = React.useState<ApiJitGrant | null>(null)

  const grants = useRealmJitGrants(realmId, { enabled: Boolean(realm) && g.can.jitRead })
  const requestJit = useRequestJitGrant(realmId)
  const createJit = useCreateJitGrant(realmId)
  const approveJit = useApproveJitGrant(realmId)
  const denyJit = useDenyJitGrant(realmId)
  const extendJit = useExtendJitGrant(realmId)
  const revokeJit = useRevokeJitGrant(realmId)

  if (!realm) {
    return (
      <Page>
        <PageHeader
          title="Temporary access"
          description="Review requests and grant time-bounded access with separation of duties."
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
  const canRequest = g.isUserOnly || canOperate
  const currentSubject = g.session.subject
  const currentUsername = g.session.username
  const realmNodes = g.nodes.filter((n) => n.realm === realm.id && n.status === "active" && !n.observer)
  const nodeName = (id: string | null) => realmNodes.find((n) => n.id === id)?.name ?? (id ? id.slice(0, 8) : "—")

  const all = grants.data ?? []
  const counts = {
    pending: all.filter((x) => x.status === "pending").length,
    active: all.filter((x) => x.status === "active").length,
    history: all.filter((x) => x.status === "expired" || x.status === "revoked" || x.status === "denied").length,
    all: all.length,
  }
  const visible = all.filter((x) => {
    if (filter === "all") return true
    if (filter === "history") return x.status === "expired" || x.status === "revoked" || x.status === "denied"
    return x.status === filter
  })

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
    (Boolean(currentSubject) && x.requesterSubject === currentSubject) ||
    (Boolean(currentUsername) && x.requesterUsername === currentUsername)

  const renderActions = (x: ApiJitGrant) => {
    if (!canOperate) return null
    if (x.status === "pending") {
      const self = isSelfRequest(x)
      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {self ? (
            <span className="inline-flex items-center gap-1.5" title="You cannot approve your own request">
              <Button size="xs" disabled>
                Approve
              </Button>
              <span className="hidden text-xs text-muted-foreground sm:inline">Self-approval blocked</span>
            </span>
          ) : (
            <Button
              size="xs"
              disabled={approveJit.isPending}
              onClick={() =>
                void approveJit
                  .mutateAsync(x.id)
                  .then(() => g.flash("Temporary access approved"))
                  .catch((e) => g.flash(e instanceof Error ? e.message : "Could not approve"))
              }
            >
              Approve
            </Button>
          )}
          <Button
            variant="outline"
            size="xs"
            disabled={denyJit.isPending}
            onClick={() =>
              void denyJit
                .mutateAsync({ id: x.id })
                .then(() => g.flash("Request denied"))
                .catch((e) => g.flash(e instanceof Error ? e.message : "Could not deny"))
            }
          >
            Deny
          </Button>
        </div>
      )
    }
    if (x.status === "active") {
      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={extendJit.isPending}
            onClick={() => {
              const nextEnd = new Date(Math.max(getNow(), Date.parse(x.notAfter)) + 30 * 60_000).toISOString()
              void extendJit
                .mutateAsync({ id: x.id, notAfter: nextEnd })
                .then(() => g.flash("Extended by 30 minutes"))
                .catch((e) => g.flash(e instanceof Error ? e.message : "Could not extend"))
            }}
          >
            Extend +30m
          </Button>
          <Button variant="destructive" size="xs" onClick={() => setRevokeTarget(x)}>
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
            : "Review requests and grant time-bounded access with separation of duties."
        }
        scope={<RealmScope place="page" />}
      >
        {canRequest && (
          <Button size="sm" onClick={() => setRequestOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            {g.isUserOnly ? "Request temporary access" : "Grant temporary access"}
          </Button>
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
        <Card className="gap-0 py-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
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
            <span className="font-mono text-xs text-muted-foreground">{visible.length} shown</span>
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <Table>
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
                {visible.map((x) => {
                  const total = durationMinutes(x.notBefore, x.notAfter)
                  const left = minutesLeft(x.notAfter)
                  const pct = Math.min(100, Math.max(4, Math.round((left / total) * 100)))
                  return (
                    <TableRow key={x.id}>
                      <TableCell className={tableCell}>
                        <div className="text-sm font-medium">{x.requesterUsername ?? x.requesterSubject.slice(0, 8)}</div>
                        <div className="text-xs text-muted-foreground">
                          {x.approverUsername ? `Approved by ${x.approverUsername}` : "Awaiting peer approval"}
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
                    <TableCell colSpan={5} className="py-8 text-center text-xs text-muted-foreground">
                      No requests in this view.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          {/* Mobile cards */}
          <ul className="divide-y md:hidden">
            {visible.map((x) => {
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
              <li className="p-6 text-center text-xs text-muted-foreground">No requests in this view.</li>
            )}
          </ul>
        </Card>
      )}

      <RequestOrGrantDialog
        key={`${realm.id}-${requestOpen ? "open" : "closed"}`}
        open={requestOpen}
        onOpenChange={setRequestOpen}
        isUserOnly={g.isUserOnly}
        nodes={realmNodes}
        onSubmit={async (payload) => {
          if (g.isUserOnly) {
            await requestJit.mutateAsync(payload)
            g.flash("Temporary access requested")
          } else {
            await createJit.mutateAsync(payload)
            g.flash("Temporary access granted")
          }
          setRequestOpen(false)
        }}
      />

      <RevokeJitDialog
        grant={revokeTarget}
        onClose={() => setRevokeTarget(null)}
        onConfirm={async (reason) => {
          if (!revokeTarget) return
          const res = await revokeJit.mutateAsync({ id: revokeTarget.id, reason })
          g.flash(`Access revoked (${res.flowsKilled} active flow(s) terminated)`)
          setRevokeTarget(null)
        }}
      />
    </Page>
  )
}

function RequestOrGrantDialog({
  open,
  onOpenChange,
  isUserOnly,
  nodes,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isUserOnly: boolean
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
  const singleNodeFallback = isUserOnly && nodes.length < 2

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isUserOnly ? "Request temporary access" : "Grant temporary access"}</DialogTitle>
          <DialogDescription>
            {isUserOnly
              ? "Your request waits for peer approval and automatically expires when the window ends."
              : "Direct grants apply immediately and automatically expire (max 7 days)."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="jit-client">From node</FieldLabel>
              <NativeSelect id="jit-client" value={clientNodeId} onChange={(e) => setClientNodeId(e.target.value)}>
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
          <div className="grid grid-cols-2 gap-3">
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
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!reason.trim() || !targetNodeId.trim() || pending || clientNodeId === targetNodeId.trim()}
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
            {isUserOnly ? "Submit request" : "Grant access"}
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
  return (
    <Dialog open={Boolean(grant)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Revoke temporary access</DialogTitle>
          <DialogDescription>
            This revokes the grant across the realm and severs any active flows carrying its grant ID.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="revoke-jit-reason">Reason (optional)</FieldLabel>
          <Input id="revoke-jit-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Completed early" />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => {
              setPending(true)
              void onConfirm(reason.trim() || "Revoked by operator")
                .then(() => setReason(""))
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
