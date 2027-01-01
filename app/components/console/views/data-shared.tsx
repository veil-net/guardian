"use client"

import * as React from "react"
import { ShieldOffIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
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
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { CodeBlock } from "@/components/console/code-block"
import { ConsequenceList } from "@/components/console/consequence-list"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { ProblemText } from "@/components/console/form-field"
import {
  Blocked,
  Callout,
  dataPanel,
  dataPanelBody,
  Loading,
  PanelHeader,
  Segmented,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useDeleteDataAcl, useDeleteDataFreeze, useSimulateDataAcl } from "@/hooks/use-data"
import type { useRefresh } from "@/hooks/use-refresh"
import {
  DATA_OP_LABELS,
  DATA_OPS,
  isIndefiniteFreeze,
  realmAnchorPath,
  type ApiDataAcl,
  type ApiDataBucket,
  type ApiDataClusterNode,
  type ApiDataFreeze,
  type ApiDataOpKind,
  type ApiDataSimulationResult,
} from "@/lib/guardian/data"
import { ftime, plural, short } from "@/lib/guardian/format"
import { resolveRealmName, type BucketResidencyEvaluation } from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"
import type { OverlayRealm } from "@/lib/guardian/types"

/** Code block with a non-overlapping copy button rail for Data views. */
export function CopyCodeBlock({
  lines,
  label,
  prompt = false,
}: {
  lines: string[]
  label: string
  prompt?: boolean
}) {
  return (
    <div className="dark flex items-start bg-popover text-popover-foreground">
      <div className="min-w-0 flex-1">
        <CodeBlock prompt={prompt} lines={lines} />
      </div>
      <div className="shrink-0 p-1.5">
        <CopyButton value={lines.join("\n")} label={label} className="text-foreground/70" />
      </div>
    </div>
  )
}

/** Display label for a realm ID in Data views, falling back to the raw ID. */
export function dataRealmLabel(
  realms: readonly OverlayRealm[],
  labelOf: (realm: OverlayRealm) => string,
  id: string
): string {
  const r = realms.find((x) => x.id === id)
  return r ? labelOf(r) : id
}

/** Display label including shortened `anchorRealmId` when known. */
export function dataRealmLabelWithAnchor(
  realms: readonly OverlayRealm[],
  labelOf: (realm: OverlayRealm) => string,
  id: string
): string {
  const r = realms.find((x) => x.id === id)
  const label = r ? labelOf(r) : id
  return r?.anchorRealmId ? `${label} (${short(r.anchorRealmId)})` : label
}

/** Confirmation dialog to lift a whole-bucket WORM hold or suspect-caller freeze. */
export function LiftFreezeDialog({
  freeze,
  onClose,
}: {
  freeze: ApiDataFreeze
  onClose: () => void
}) {
  const g = useConsole()
  const lift = useDeleteDataFreeze(freeze.realmId)
  const target = freeze.bucket || "all buckets"
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Lift freeze on {target}?</DialogTitle>
          <DialogDescription>
            {freeze.suspect
              ? `Removes containment for caller ${short(freeze.suspect)} across storage nodes.`
              : `Removes the whole-bucket WORM lock on ${target}.`}
          </DialogDescription>
        </DialogHeader>
        <ConsequenceList
          items={
            freeze.suspect
              ? [
                  {
                    key: "now",
                    when: "Now",
                    what: `Authorizes ${short(freeze.suspect)} to write again according to ACL policies${freeze.decoyBucket ? ` and stops redirecting reads to ${freeze.decoyBucket}` : ""}.`,
                  },
                  {
                    key: "undo",
                    when: "Undo",
                    what: "A new freeze can be applied from Data at any time.",
                  },
                ]
              : [
                  {
                    key: "now",
                    when: "Now",
                    what: `Authorized put, delete, and key-rotation ops resume on ${target}.`,
                  },
                  {
                    key: "kept",
                    when: "Kept",
                    what: "Existing objects and audit history remain intact.",
                  },
                ]
          }
        />
        {lift.error && <ProblemText>{lift.error.message}</ProblemText>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={lift.isPending}
            onClick={() => {
              lift.mutate(freeze.id, {
                onSuccess: () => {
                  g.flash("Freeze lifted")
                  onClose()
                },
              })
            }}
          >
            {lift.isPending ? "Lifting…" : "Lift freeze"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type FreezeScopeFilter = "all" | "worm" | "suspect"

/** Shared active holds and suspect-caller freezes panel used by Data overview and Buckets › Policies & holds. */
export function ActiveFreezesPanel({
  realmId,
  freezes,
  pending,
  error,
  refetchAll,
  refresh,
  realmLabel,
  onLift,
  onApplyFreeze,
  title = "Active holds and freezes",
  meta = "Whole-bucket WORM locks and suspect-caller freezes enforced by storage nodes.",
}: {
  realmId: string
  freezes: ApiDataFreeze[]
  pending: boolean
  error: Error | null
  refetchAll: () => Promise<unknown>
  refresh: ReturnType<typeof useRefresh>
  realmLabel: (id: string) => string
  onLift: (f: ApiDataFreeze) => void
  onApplyFreeze?: () => void
  title?: string
  meta?: string
}) {
  const g = useConsole()
  const [query, setQuery] = React.useState("")
  const [scopeFilter, setScopeFilter] = React.useState<FreezeScopeFilter>("all")
  const q = query.trim().toLowerCase()
  const wormCount = freezes.filter((f) => !f.suspect).length
  const suspectCount = freezes.filter((f) => Boolean(f.suspect)).length
  const filtered = freezes.filter((f) => {
    if (scopeFilter === "worm" && f.suspect) return false
    if (scopeFilter === "suspect" && !f.suspect) return false
    if (q) {
      return [f.bucket || "all buckets", f.reason, f.decoyBucket ?? "", realmLabel(f.realmId)]
        .join(" ")
        .toLowerCase()
        .includes(q)
    }
    return true
  })
  const { pageRows, pager } = usePager(filtered, 10, `${realmId}|${scopeFilter}|${q}`)

  const renderLift = (f: ApiDataFreeze) => {
    const canLift =
      g.can.dataWrite && g.canOperateRealm(f.realmId) && (!f.decoyBucket || g.can.dataDecoy)
    return canLift ? (
      <Button variant="outline" size="sm" className="max-md:h-11" onClick={() => onLift(f)}>
        <ShieldOffIcon data-icon="inline-start" />
        Lift
      </Button>
    ) : (
      <span className="text-xs text-muted-foreground">
        {f.decoyBucket && !g.can.dataDecoy ? "Admin only" : "Read-only"}
      </span>
    )
  }

  return (
    <Card className={cn("min-h-70 gap-0 p-0", dataPanel)}>
      <PanelHeader
        title={title}
        meta={meta}
        action={
          onApplyFreeze && (
            <Button variant="outline" size="sm" onClick={onApplyFreeze}>
              Apply hold or freeze
            </Button>
          )
        }
      />
      <DataToolbar>
        <TableSearch
          value={query}
          onChange={setQuery}
          placeholder="Bucket, realm or reason"
          label="Search active freezes"
        />
        <Segmented
          label="Filter freeze scope"
          value={scopeFilter}
          onValueChange={setScopeFilter}
          items={[
            { value: "all", label: "All", count: freezes.length },
            { value: "worm", label: "WORM holds", count: wormCount },
            { value: "suspect", label: "Suspect freezes", count: suspectCount },
          ]}
        />
        {(q || scopeFilter !== "all") && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("")
              setScopeFilter("all")
            }}
          >
            Clear filters
          </Button>
        )}
        <TableRefresh refresh={refresh} label="Refresh holds and freezes" />
      </DataToolbar>
      <div className={cn("flex-1", dataPanelBody)}>
        {error ? (
          <div className="p-4">
            <ReadError
              title="Could not load active freezes"
              error={error}
              retry={{ refetch: refetchAll, isFetching: pending }}
            />
          </div>
        ) : pending ? (
          <div className="p-6">
            <Loading label="Loading active freezes" />
          </div>
        ) : freezes.length === 0 ? (
          <EmptyState title="No active holds or freezes">
            Buckets are accepting authorized writes and reads according to their ACL policies.
          </EmptyState>
        ) : filtered.length === 0 ? (
          <NoMatch
            onClear={() => {
              setQuery("")
              setScopeFilter("all")
            }}
          >
            No freezes match.
          </NoMatch>
        ) : (
          <>
            <ul aria-label={title} className="divide-y md:hidden">
              {pageRows.map((f) => (
                <li key={f.id} className="space-y-1.5 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium">{f.bucket || "All buckets"}</div>
                      <div className="text-xs text-muted-foreground">{realmLabel(f.realmId)}</div>
                    </div>
                    {f.suspect ? (
                      <Badge variant="outline" className={toneBadge.warn}>
                        Suspect {short(f.suspect)}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className={toneBadge.ok}>
                        Whole-bucket WORM
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {isIndefiniteFreeze(f) ? "Indefinite hold" : ftime(f.notAfter!)}
                    {f.decoyBucket ? ` · Decoy: ${f.decoyBucket}` : ""}
                  </p>
                  {f.reason && <p className="text-sm">{f.reason}</p>}
                  {renderLift(f)}
                </li>
              ))}
            </ul>
            <Table className="max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Bucket</TableHead>
                  <TableHead className={tableHead}>Scope</TableHead>
                  <TableHead className={tableHead}>Decoy redirect</TableHead>
                  <TableHead className={tableHead}>Expiry</TableHead>
                  <TableHead className={tableHead}>Reason</TableHead>
                  <TableHead className={cn(tableHead, "text-right")}>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${realmId}|${scopeFilter}|${pager.page}|${pager.size}`}>
                {pageRows.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell className={tableCell}>
                      <div className="font-medium">{f.bucket || "All buckets"}</div>
                      <div className="text-xs text-muted-foreground">{realmLabel(f.realmId)}</div>
                    </TableCell>
                    <TableCell className={tableCell}>
                      {f.suspect ? (
                        <Badge variant="outline" className={toneBadge.warn}>
                          Suspect {short(f.suspect)}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className={toneBadge.ok}>
                          Whole-bucket WORM
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className={cn(tableCell, "font-mono text-xs")}>
                      {f.decoyBucket || "—"}
                    </TableCell>
                    <TableCell className={tableCell}>
                      {isIndefiniteFreeze(f) ? "Indefinite hold" : ftime(f.notAfter!)}
                    </TableCell>
                    <TableCell className={cn(tableCell, "max-w-xs truncate")}>{f.reason}</TableCell>
                    <TableCell className={cn(tableCell, "text-right")}>{renderLift(f)}</TableCell>
                  </TableRow>
                ))}
              </TableRows>
            </Table>
          </>
        )}
      </div>
      {!error && !pending && filtered.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}

/** Prefixed residency chips (`realm: <name>`, `taint: <name>`) so matching names never look duplicated. */
export function ResidencyChips({
  realms,
  residencyRealms,
  residencyTaints,
  taintsRedacted = false,
  emptyLabel = "Any storage node",
}: {
  realms: readonly { id: string; name: string; anchorRealmId?: string | null }[]
  residencyRealms: readonly string[]
  residencyTaints: readonly string[]
  taintsRedacted?: boolean
  emptyLabel?: string
}) {
  const hasRealms = residencyRealms.length > 0
  const hasTaints = residencyTaints.length > 0
  if (!hasRealms && !hasTaints && !taintsRedacted) {
    return <span className="text-xs text-muted-foreground">{emptyLabel}</span>
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {residencyRealms.map((val) => {
        const name = resolveRealmName(realms, val)
        return (
          <Badge key={`r:${val}`} variant="outline" className={toneBadge.muted}>
            realm: {name}
          </Badge>
        )
      })}
      {taintsRedacted ? (
        <Badge variant="outline" className={toneBadge.warn}>
          Redacted
        </Badge>
      ) : (
        residencyTaints.map((t) => (
          <Badge key={`t:${t}`} variant="outline" className={cn("font-mono", toneBadge.muted)}>
            taint: {t}
          </Badge>
        ))
      )}
    </div>
  )
}

const MAX_NODE_CHIPS = 6

/** Compact chip strip of eligible storage nodes capped at `MAX_NODE_CHIPS` with overflow badge. */
export function EligibleNodesChips({ nodes }: { nodes: readonly ApiDataClusterNode[] }) {
  if (nodes.length === 0) return null
  const visibleNodes = nodes.slice(0, MAX_NODE_CHIPS)
  const overflowNodes = Math.max(0, nodes.length - MAX_NODE_CHIPS)
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Eligible storage nodes">
      {visibleNodes.map((n) => (
        <Badge key={n.id} variant="outline" className={cn("font-mono", toneBadge.muted)}>
          <StatusDot
            tone={n.online === true ? "ok" : n.online === false ? "bad" : "muted"}
            className="mr-1"
          />
          {n.name}
        </Badge>
      ))}
      {overflowNodes > 0 && (
        <Badge variant="outline" className={toneBadge.muted}>
          +{overflowNodes} more
        </Badge>
      )}
    </div>
  )
}

/** Shared residency evaluation summary banner (neutral surface for `ok` / redacted, `Callout` for `warn`/`bad`). */
export function ResidencyEvaluationBanner({
  evaluation,
  totalActiveNodes,
}: {
  evaluation: BucketResidencyEvaluation
  totalActiveNodes: number
}) {
  const rsLabel = evaluation.rsProfile?.label ?? "No RS"
  const matchLine = `Matches ${evaluation.eligibleNodes.length} of ${totalActiveNodes} storage node${totalActiveNodes === 1 ? "" : "s"} across ${plural(evaluation.zones.length, "zone")} → ${rsLabel}`

  if (evaluation.redacted) {
    return (
      <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
        <StatusDot tone="warn" />
        <span className="min-w-0 flex-1 text-foreground">
          {evaluation.warningText ??
            "Taint eligibility cannot be fully computed without compartment read access."}
        </span>
        <Badge variant="outline" className={toneBadge.warn}>
          Partial
        </Badge>
      </div>
    )
  }

  if (evaluation.warningTone === "ok") {
    return (
      <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
        <StatusDot tone="ok" />
        <span className="min-w-0 flex-1 text-foreground">{matchLine}</span>
        <Badge variant="outline" className={toneBadge.ok}>
          {rsLabel}
        </Badge>
      </div>
    )
  }

  return (
    <Callout tone={evaluation.warningTone} className="text-xs">
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">{matchLine}</span>
        {evaluation.warningText && <span>{evaluation.warningText}</span>}
      </div>
    </Callout>
  )
}

/** Compact eligible storage node count + Reed-Solomon profile + tone badge. */
export function ResidencyMatchSummary({
  evaluation,
}: {
  evaluation: BucketResidencyEvaluation
}) {
  const count = evaluation.eligibleNodes.length
  const rsLabel = evaluation.rsProfile?.label ?? "No RS"
  const badgeLabel = evaluation.redacted ? "Partial" : rsLabel
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="font-mono tabular-nums text-muted-foreground">
        {count} node{count === 1 ? "" : "s"}
      </span>
      <Badge variant="outline" className={toneBadge[evaluation.warningTone]}>
        {badgeLabel}
      </Badge>
    </div>
  )
}

/** Confirmation dialog to delete a realm-default or bucket-scoped Data ACL policy. */
export function RemoveAclDialog({
  realmId,
  acl,
  onClose,
}: {
  realmId: string
  acl: ApiDataAcl
  onClose: () => void
}) {
  const g = useConsole()
  const remove = useDeleteDataAcl(realmId)
  const label = acl.bucket || "realm default"
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Remove ACL policy for {label}?</DialogTitle>
          <DialogDescription>
            Deletes this PolicyDataACL from Guardian and storage nodes in the realm.
          </DialogDescription>
        </DialogHeader>
        <ConsequenceList
          items={[
            {
              key: "now",
              when: "Now",
              what: acl.bucket
                ? `${acl.bucket} falls back to the realm default ACL (or allows all realm members if none exists).`
                : "Buckets without overrides will allow all verified realm members.",
            },
            {
              key: "kept",
              when: "Kept",
              what: "Bucket metadata, objects, and active WORM holds remain unchanged.",
            },
          ]}
        />
        {remove.error && <ProblemText>{remove.error.message}</ProblemText>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => {
              remove.mutate(acl.id, {
                onSuccess: () => {
                  g.flash(`Removed ACL policy for ${label}`)
                  onClose()
                },
              })
            }}
          >
            Remove ACL
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Shared ACL simulation dialog used by Buckets and Policies & holds views. */
export function SimulateAccessDialog({
  realmId,
  buckets,
  initialBucket,
  canOperate,
  onClose,
}: {
  realmId: string
  buckets: ApiDataBucket[]
  initialBucket: string
  canOperate: boolean
  onClose: () => void
}) {
  const g = useConsole()
  const sim = useSimulateDataAcl(realmId)
  const realmNodes = g.nodes.filter((n) => n.realm === realmId && !n.observer)
  const [bucket, setBucket] = React.useState(initialBucket)
  const effectiveBucket = bucket || initialBucket || buckets[0]?.name || ""
  const [callerAnchorId, setCallerAnchorId] = React.useState(realmNodes[0]?.anchor ?? "")
  const [op, setOp] = React.useState<ApiDataOpKind>("get")
  const [key, setKey] = React.useState("")
  const [callerTaints, setCallerTaints] = React.useState("")
  const [callerQuarantined, setCallerQuarantined] = React.useState(false)
  const [jitGrant, setJitGrant] = React.useState("")
  const [result, setResult] = React.useState<ApiDataSimulationResult | null>(null)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedCaller = callerAnchorId.trim()
    const callerNode = g.nodes.find((n) => n.anchor === trimmedCaller)
    const callerRealmPath = realmAnchorPath(g.realms, callerNode?.realm)
    sim.mutate(
      {
        bucket: effectiveBucket,
        callerAnchorId: trimmedCaller,
        callerRealmPath,
        ...(canOperate && callerTaints.trim()
          ? { callerTaints: callerTaints.split(",").map((s) => s.trim()).filter(Boolean) }
          : {}),
        op,
        key,
        callerQuarantined,
        callerJitGrantIds: jitGrant.trim() ? [jitGrant.trim()] : [],
      },
      { onSuccess: setResult }
    )
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Test bucket access</DialogTitle>
          <DialogDescription>
            Evaluates published ACLs and active freezes using the same precedence order as storage nodes.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sim-bucket">Bucket</FieldLabel>
              <NativeSelect
                id="sim-bucket"
                value={effectiveBucket}
                onChange={(e) => setBucket(e.target.value)}
              >
                {buckets.map((b) => (
                  <NativeSelectOption key={b.id} value={b.name}>
                    {b.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="sim-op">Operation</FieldLabel>
              <NativeSelect
                id="sim-op"
                value={op}
                onChange={(e) => setOp(e.target.value as ApiDataOpKind)}
              >
                {DATA_OPS.map((o) => (
                  <NativeSelectOption key={o} value={o}>
                    {DATA_OP_LABELS[o]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="sim-caller">Caller node</FieldLabel>
            <NativeSelect
              id="sim-caller"
              value={callerAnchorId}
              onChange={(e) => setCallerAnchorId(e.target.value)}
            >
              {realmNodes.map((n) => (
                <NativeSelectOption key={n.id} value={n.anchor}>
                  {n.name} ({short(n.anchor)})
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sim-key">Object key (optional)</FieldLabel>
              <Input
                id="sim-key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="reports/q3.pdf"
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sim-jit">JIT grant ID (optional)</FieldLabel>
              <Input
                id="sim-jit"
                value={jitGrant}
                onChange={(e) => setJitGrant(e.target.value)}
                placeholder="jit-123"
                className="font-mono text-xs"
              />
            </Field>
          </div>
          {canOperate && (
            <Field>
              <FieldLabel htmlFor="sim-taints">Caller compartments (optional)</FieldLabel>
              <Input
                id="sim-taints"
                value={callerTaints}
                onChange={(e) => setCallerTaints(e.target.value)}
                placeholder="office, restricted"
                className="font-mono text-xs"
              />
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={callerQuarantined}
              onCheckedChange={(v) => setCallerQuarantined(v === true)}
            />
            <span>Simulate caller in soft quarantine</span>
          </label>

          {sim.error && <ProblemText>{sim.error.message}</ProblemText>}

          {result && (
            <div className="flex flex-col gap-1.5 border bg-muted p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2 font-medium">
                <StatusDot
                  tone={result.redirectBucket ? "warn" : result.allowed ? "ok" : "bad"}
                />
                <span>
                  {result.redirectBucket
                    ? `Redirected to decoy (${result.redirectBucket})`
                    : result.allowed
                      ? "Allowed"
                      : "Denied"}
                </span>
                <span className="font-mono text-xs text-foreground/60">{result.reason}</span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-foreground/60">
                {result.ruleId && <span>Rule: {result.ruleId}</span>}
                {result.grantId && <span>Grant: {result.grantId}</span>}
                {result.canaryHit && (
                  <Badge variant="outline" className={toneBadge.bad}>
                    Canary triggered
                  </Badge>
                )}
                {result.requireJitDekWrap && <span>Requires JIT DEK wrap</span>}
              </div>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
            <Blocked reason={!effectiveBucket ? "Register a bucket first." : undefined}>
              <Button type="submit" disabled={sim.isPending || !effectiveBucket}>
                Run simulation
              </Button>
            </Blocked>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
