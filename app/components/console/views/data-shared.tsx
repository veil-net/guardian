"use client"

import * as React from "react"
import { ShieldOffIcon } from "lucide-react"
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
  dataPanel,
  dataPanelBody,
  Loading,
  PanelHeader,
  Segmented,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useDeleteDataFreeze } from "@/hooks/use-data"
import type { useRefresh } from "@/hooks/use-refresh"
import { isIndefiniteFreeze, type ApiDataFreeze } from "@/lib/guardian/data"
import { ftime, short } from "@/lib/guardian/format"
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
