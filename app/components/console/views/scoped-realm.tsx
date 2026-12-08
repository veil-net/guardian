"use client"

import * as React from "react"
import { BoxIcon, ChevronRightIcon, DownloadIcon, KeyRoundIcon, PlusIcon, ServerIcon, Trash2Icon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText } from "@/components/console/form-field"
import {
  FactList,
  LiftLink,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  StatusDot,
  TableRows,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { ManifestFile } from "@/components/console/manifest-file"
import { EmptyState, ReadError } from "@/components/console/states"
import { confluxDownloadHref, useConflux } from "@/hooks/use-conflux"
import { useOperator } from "@/hooks/use-console"
import { useRealmBlocks } from "@/hooks/use-control"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode, useFetchNodeManifest, useRealmNodes, useRevokeNode } from "@/hooks/use-nodes"
import { useRealms } from "@/hooks/use-realms"
import { useRealmTelemetry } from "@/hooks/use-telemetry"
import { daysLeft, fdate, short } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"
import type { ConfluxNode, OverlayRealm } from "@/lib/guardian/types"

/**
 * Landing page for `guardian-realm-member` accounts (`/realm`): lists all
 * assigned sub-realms, or displays the single assigned sub-realm directly.
 */
export function ScopedRealmsIndexView() {
  const op = useOperator()
  const realmsQ = useRealms({ enabled: true })
  const realms = Object.values(realmsQ.data ?? {}).filter((r) => r.status !== "archived")

  if (realmsQ.isPending) return <Loading label="Loading realms…" />
  if (realmsQ.isError) return <ReadError title="Could not load assigned realms" error={realmsQ.error} retry={realmsQ} />

  if (realms.length === 0) {
    return (
      <Page>
        <EmptyState icon={<BoxIcon />} title="No assigned sub-realms" heading={1}>
          Ask your Guardian administrator to grant you access to a sub-realm.
        </EmptyState>
      </Page>
    )
  }

  if (realms.length === 1) {
    return <ScopedRealmWorkspace realm={realms[0]} />
  }

  return (
    <Page>
      <PageHeader
        title="My realms"
        description="Sub-realms assigned to your account. Select one to view nodes, telemetry, and enrolment manifests."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {realms.map((r) => {
          const membership = op.memberships.find((m) => m.realmId === r.id)
          return (
            <LiftLink
              key={r.id}
              href={`/realm/${encodeURIComponent(r.id)}`}
              className="block outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Card className="flex flex-col gap-3 p-4 transition-colors hover:bg-muted/50">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-semibold">{r.name}</h2>
                    <div className="font-mono text-xs text-muted-foreground">{r.cidr}</div>
                  </div>
                  <Badge variant="outline" className={membership?.access === "operator" ? toneBadge.ok : toneBadge.muted}>
                    {membership?.access === "operator" ? "Operator" : "Viewer"}
                  </Badge>
                </div>
                {r.desc && <p className="line-clamp-2 text-sm text-muted-foreground">{r.desc}</p>}
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="tabular-nums">Expires {fdate(r.notAfter)}</span>
                  <ChevronRightIcon className="size-4" />
                </div>
              </Card>
            </LiftLink>
          )
        })}
      </div>
    </Page>
  )
}

/** Single sub-realm page (`/realm/[id]`) for a scoped member. */
export function ScopedRealmDetailView({ realmId }: { realmId: string }) {
  const realmsQ = useRealms({ enabled: true })
  if (realmsQ.isPending) return <Loading label="Loading realm…" />
  if (realmsQ.isError) return <ReadError title="Could not load sub-realm" error={realmsQ.error} retry={realmsQ} />
  const realm = realmsQ.data?.[realmId]
  if (!realm || realm.status === "archived") {
    return (
      <Page>
        <EmptyState icon={<BoxIcon />} title="Sub-realm not found" heading={1}>
          You do not have access to this sub-realm, or it has been archived.
        </EmptyState>
      </Page>
    )
  }
  return <ScopedRealmWorkspace realm={realm} />
}

function ScopedRealmWorkspace({ realm }: { realm: OverlayRealm }) {
  const op = useOperator()
  const membership = op.memberships.find((m) => m.realmId === realm.id)
  const isOperator = membership?.access === "operator"
  const nodesQ = useRealmNodes([realm.id])
  const telemetryQ = useRealmTelemetry([realm.id], { enabled: true, poll: op.live })
  const blocksQ = useRealmBlocks([realm.id], { enabled: true, poll: op.live })
  const confluxQ = useConflux()

  const [commissionOpen, setCommissionOpen] = React.useState(false)
  const [manifestState, setManifestState] = React.useState<{ nodeName: string; manifest: string } | null>(null)
  const [manifestModal, forgetManifest] = useLatest(manifestState)
  const [fetchingNodeId, setFetchingNodeId] = React.useState<string | null>(null)
  const [revokingState, setRevokingState] = React.useState<ConfluxNode | null>(null)
  const [revoking, forgetRevoking] = useLatest(revokingState)

  const manifestMut = useFetchNodeManifest()

  const nodes = nodesQ.data.filter((n) => n.realm === realm.id)
  const activeNodes = nodes.filter((n) => n.status === "active")
  const blocks = blocksQ.byRealm[realm.id] ?? []

  async function fetchManifest(node: ConfluxNode) {
    setFetchingNodeId(node.id)
    try {
      const manifest = await manifestMut.mutateAsync(node)
      setManifestState({ nodeName: node.name, manifest })
    } catch (err) {
      op.flash(err instanceof Error ? err.message : String(err))
    } finally {
      setFetchingNodeId(null)
    }
  }

  return (
    <Page>
      <PageHeader
        title={realm.name}
        description={realm.desc || `Scoped sub-realm workspace (${realm.cidr}).`}
        status={
          <Badge variant="outline" className={isOperator ? toneBadge.ok : toneBadge.muted}>
            {isOperator ? "Operator" : "Viewer"}
          </Badge>
        }
      >
        {isOperator && (
          <Button onClick={() => setCommissionOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="gap-0 py-0 lg:col-span-2">
          <PanelHeader title="Nodes" meta={`${activeNodes.length} active · ${nodes.length} total`} />
          {nodesQ.pending ? (
            <Loading shape="rows" label="Loading nodes…" />
          ) : nodesQ.error ? (
            <div className="p-4">
              <ReadError title="Could not load nodes" error={nodesQ.error} />
            </div>
          ) : nodes.length === 0 ? (
            <EmptyState
              icon={<ServerIcon />}
              title="No nodes commissioned"
              action={
                isOperator ? (
                  <Button onClick={() => setCommissionOpen(true)}>
                    <PlusIcon data-icon="inline-start" />
                    Commission node
                  </Button>
                ) : undefined
              }
            >
              {isOperator
                ? "Commission your first node to obtain an enrolment manifest."
                : "No nodes have been commissioned in this sub-realm yet."}
            </EmptyState>
          ) : (
            <>
              <ul aria-label={`Nodes in ${realm.name}`} className="divide-y md:hidden">
                {nodes.map((n) => {
                  const t = telemetryQ.data[n.id]
                  const reporting = t && !t.silent
                  const busy = fetchingNodeId === n.id
                  return (
                    <li key={n.id} className="flex flex-col gap-2 px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium">{n.name}</span>
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <StatusDot tone={n.status === "revoked" ? "muted" : reporting ? "ok" : "warn"} className="size-2" />
                          {n.status === "revoked" ? "Revoked" : reporting ? "Connected" : "Not reporting"}
                        </span>
                      </div>
                      <div className="font-mono text-xs text-muted-foreground">{n.address ?? "Gateway"}</div>
                      {isOperator && n.status === "active" && (
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            focusableWhenDisabled
                            className="data-disabled:opacity-50"
                            onClick={() => void fetchManifest(n)}
                          >
                            {busy ? <Spinner data-icon="inline-start" /> : <KeyRoundIcon data-icon="inline-start" />}
                            Manifest
                          </Button>
                          <Button variant="destructive" size="sm" onClick={() => setRevokingState(n)}>
                            Revoke
                          </Button>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
              <Table className="max-md:hidden">
                <TableHeader>
                  <TableRow className={tableHeadRow}>
                    <TableHead className={tableHead}>Node</TableHead>
                    <TableHead className={cn(tableHead, "w-32")}>Overlay IP</TableHead>
                    <TableHead className={cn(tableHead, "w-32")}>Status</TableHead>
                    <TableHead className={cn(tableHead, "w-28")}>Credential</TableHead>
                    {isOperator && <TableHead className={cn(tableHead, "w-44 text-right")}>Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableRows animateKey={realm.id}>
                  {nodes.map((n) => {
                    const t = telemetryQ.data[n.id]
                    const reporting = t && !t.silent
                    const d = daysLeft(n.notAfter)
                    const busy = fetchingNodeId === n.id
                    return (
                      <TableRow key={n.id} className={cn(n.status === "revoked" && "text-muted-foreground")}>
                        <TableCell className={tableCell}>
                          <div className="font-mono font-medium">{n.name}</div>
                          <div className="font-mono text-xs text-muted-foreground">{short(n.anchor)}</div>
                        </TableCell>
                        <TableCell className={cn(tableCell, "font-mono text-xs")}>{n.address ?? "Gateway"}</TableCell>
                        <TableCell className={cn(tableCell, "text-xs")}>
                          <span className="inline-flex items-center gap-1.5">
                            <StatusDot tone={n.status === "revoked" ? "muted" : reporting ? "ok" : "warn"} className="size-2" />
                            {n.status === "revoked" ? "Revoked" : reporting ? "Connected" : "Not reporting"}
                          </span>
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-xs tabular-nums")}>
                          {n.status === "revoked" ? "Revoked" : d < 0 ? `Expired ${-d}d ago` : `${d}d left`}
                        </TableCell>
                        {isOperator && (
                          <TableCell className={cn(tableCell, "text-right")}>
                            {n.status === "active" && (
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={busy}
                                  focusableWhenDisabled
                                  className="data-disabled:opacity-50"
                                  onClick={() => void fetchManifest(n)}
                                >
                                  {busy && <Spinner data-icon="inline-start" />}
                                  Manifest
                                </Button>
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={`Revoke ${n.name}`}
                                        onClick={() => setRevokingState(n)}
                                      />
                                    }
                                  >
                                    <Trash2Icon className="size-3.5" />
                                  </TooltipTrigger>
                                  <TooltipContent>Revoke node</TooltipContent>
                                </Tooltip>
                              </div>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    )
                  })}
                </TableRows>
              </Table>
            </>
          )}
        </Card>

        <div className="flex flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader title="Realm details" />
            <div className="p-4">
              <FactList
                facts={[
                  { k: "CIDR", v: <span className="font-mono">{realm.cidr}</span> },
                  { k: "Delegation", v: `Until ${fdate(realm.notAfter)}` },
                  { k: "Active blocks", v: <span className="tabular-nums">{blocks.length}</span> },
                ]}
              />
            </div>
          </Card>

          <Card className="gap-0 py-0">
            <PanelHeader title="Conflux downloads" meta={confluxQ.data?.tag ?? undefined} />
            <div className="flex flex-col gap-2 p-4">
              {confluxQ.isPending ? (
                <Loading label="Loading builds…" />
              ) : confluxQ.isError ? (
                <ReadError title="Could not load Conflux builds" error={confluxQ.error} retry={confluxQ} />
              ) : confluxQ.data?.binaries?.length ? (
                <>
                  {confluxQ.data.binaries.map((b) => (
                    <a
                      key={b.name}
                      href={confluxDownloadHref(b.name)}
                      download={b.name}
                      className="flex items-center justify-between gap-2 border px-3 py-2 text-xs hover:bg-muted/60"
                    >
                      <span className="truncate font-mono">{b.name}</span>
                      <DownloadIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    </a>
                  ))}
                  <a
                    href={confluxDownloadHref("SHA256SUMS")}
                    download="SHA256SUMS"
                    className="flex items-center justify-between gap-2 border px-3 py-2 text-xs text-muted-foreground hover:bg-muted/60"
                  >
                    <span className="truncate font-mono">SHA256SUMS</span>
                    <DownloadIcon aria-hidden className="size-3.5 shrink-0" />
                  </a>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">No Conflux binaries staged.</p>
              )}
            </div>
          </Card>
        </div>
      </div>

      <ScopedCommissionDialog
        realm={realm}
        open={commissionOpen}
        onOpenChange={setCommissionOpen}
        onCommissioned={(nodeName, manifest) => {
          setCommissionOpen(false)
          setManifestState({ nodeName, manifest })
        }}
      />

      <Dialog
        open={!!manifestState}
        onOpenChange={(o) => !o && setManifestState(null)}
        onOpenChangeComplete={(o) => !o && forgetManifest()}
      >
        <DialogContent className="grid max-h-[90svh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
          {manifestModal && (
            <>
              <DialogHeader>
                <DialogTitle>Enrolment manifest for {manifestModal.nodeName}</DialogTitle>
                <DialogDescription>
                  Save the file and run{" "}
                  <span className="font-mono">conflux enrol --manifest {manifestModal.nodeName}.b64</span> (or pass{" "}
                  <span className="font-mono">--manifest -</span> on stdin) to join {realm.name}.
                </DialogDescription>
              </DialogHeader>
              <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
                <div role="note" className="flex gap-2.5 bg-destructive/10 px-3 py-2.5 text-sm/relaxed dark:bg-destructive/13">
                  <KeyRoundIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <p>
                    <b className="font-semibold">Handle as a secret.</b> This manifest carries the node&apos;s private
                    identity seed and renewal bearer. Store it like an SSH host key; you can retrieve it again while the
                    node remains active.
                  </p>
                </div>
                <ManifestFile blob={manifestModal.manifest} file={`${manifestModal.nodeName}.b64`} />
              </div>
              <DialogFooter>
                <DialogClose render={<Button />}>Done</DialogClose>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!revokingState}
        onOpenChange={(o) => !o && setRevokingState(null)}
        onOpenChangeComplete={(o) => !o && forgetRevoking()}
      >
        <DialogContent>
          {revoking && (
            <ScopedRevokeForm
              key={revoking.id}
              realm={realm}
              node={revoking}
              onDone={() => {
                setRevokingState(null)
                op.flash(`Revoked ${revoking.name}.`)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Page>
  )
}

function ScopedRevokeForm({
  realm,
  node,
  onDone,
}: {
  realm: OverlayRealm
  node: ConfluxNode
  onDone: () => void
}) {
  const revokeMut = useRevokeNode()
  const [error, setError] = React.useState("")

  async function confirm() {
    setError("")
    try {
      await revokeMut.mutateAsync(node)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Revoke {node.name}?</DialogTitle>
        <DialogDescription>Stops credential renewal for this node in {realm.name}.</DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: "The node can no longer renew its overlay credential." },
          { key: "ip", when: "Address", what: "Its overlay IPv4 address is released for reuse." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={revokeMut.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {revokeMut.isPending ? "Revoking…" : "Revoke node"}
        </Button>
      </DialogFooter>
    </>
  )
}

function ScopedCommissionDialog({
  realm,
  open,
  onOpenChange,
  onCommissioned,
}: {
  realm: OverlayRealm
  open: boolean
  onOpenChange: (open: boolean) => void
  onCommissioned: (name: string, manifest: string) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>{open && <ScopedCommissionForm realm={realm} onCommissioned={onCommissioned} />}</DialogContent>
    </Dialog>
  )
}

function ScopedCommissionForm({
  realm,
  onCommissioned,
}: {
  realm: OverlayRealm
  onCommissioned: (name: string, manifest: string) => void
}) {
  const commission = useCommissionNode()
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [error, setError] = React.useState("")

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError("Node name is required.")
    try {
      const res = await commission.mutateAsync({
        realmId: realm.id,
        body: {
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
        },
      })
      onCommissioned(res.node.name, res.manifest)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Commission node in {realm.name}</DialogTitle>
        <DialogDescription>Allocates an overlay address from {realm.cidr} and mints an enrolment manifest.</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <FormField id="sc-node-name" label="Node name">
          {(aria) => (
            <Input
              {...aria}
              className="font-mono"
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError("")
              }}
              placeholder="lab-node-01"
              autoFocus
            />
          )}
        </FormField>
        <FormField id="sc-node-desc" label="Description" optional>
          {(aria) => <Input {...aria} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </FormField>
      </FieldGroup>
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={commission.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {commission.isPending ? "Commissioning…" : "Commission node"}
        </Button>
      </DialogFooter>
    </form>
  )
}
