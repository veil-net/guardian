"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { PlusIcon, RefreshCwIcon, ShieldOffIcon } from "lucide-react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { CopyButton } from "@/components/console/copy-button"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  linkText,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { EmptyState, ReadError } from "@/components/console/states"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useDataCluster, useDeleteDataFreeze, useRealmsDataFreezes } from "@/hooks/use-data"
import {
  cliScrubDataNode,
  formatBytes,
  isIndefiniteFreeze,
  type ApiDataClusterNode,
  type ApiDataFreeze,
} from "@/lib/guardian/data"
import { ftime, plural, short } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"
import { cn } from "cn"

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
})
const hrefOf = (p: { realm: string }) =>
  p.realm && p.realm !== ALL_REALMS ? `/data?realm=${encodeURIComponent(p.realm)}` : "/data"

export function DataOverviewView() {
  const g = useConsole()
  const router = useRouter()
  React.useEffect(() => {
    if (g.isUserOnly) router.replace("/data/audit")
  }, [g.isUserOnly, router])
  if (g.isUserOnly) return null
  return (
    <RequireCredential>
      <DataOverview />
    </RequireCredential>
  )
}

function DataOverview() {
  const g = useConsole()
  const [, , scope] = useScopedParams(parse, hrefOf)
  const realmId = scope === ALL_REALMS ? "all" : scope
  const cluster = useDataCluster(realmId, g.can.dataRead)
  const [selectedNode, setSelectedNode] = React.useState<ApiDataClusterNode | null>(null)
  const [lifting, setLifting] = React.useState<ApiDataFreeze | null>(null)

  const realmLabel = (id: string) => {
    const r = g.realms.find((x) => x.id === id)
    return r ? g.realmLabel(r) : id
  }

  const commissionRealm =
    (realmId !== "all" && g.canOperateRealm(realmId)
      ? g.realms.find((r) => r.id === realmId)
      : undefined) ??
    g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id)) ??
    g.realms.find((r) => g.canOperateRealm(r.id))

  const freezeRealmIds =
    realmId === "all" ? g.realms.map((r) => r.id) : [realmId]
  const freezesQuery = useRealmsDataFreezes(freezeRealmIds, g.can.dataRead)

  const d = cluster.data
  const promOk = d?.prometheus === "ok"
  const tiles: Tile[] = [
    {
      key: "nodes",
      area: "Cluster",
      label: "Storage nodes",
      state: cluster.error ? { error: cluster.error.message } : cluster.isPending ? "loading" : "ready",
      figure: d?.dataNodes ?? 0,
      context: d ? `across ${plural(d.zones.length, "zone")}` : "Loading cluster",
      counts: (d?.zones ?? []).slice(0, 3).map((z) => ({
        key: z.zone,
        tone: "ok",
        n: z.count,
        word: z.zone,
      })),
    },
    {
      key: "buckets",
      area: "Buckets",
      label: "Registered",
      state: cluster.error ? { error: cluster.error.message } : cluster.isPending ? "loading" : "ready",
      figure: d?.buckets ?? 0,
      context: d ? `${plural(d.wormBuckets, "WORM locked")} · ${plural(d.activeFreezes, "freeze")}` : "",
      counts: [
        { key: "worm", tone: (d?.wormBuckets ?? 0) > 0 ? "ok" : "muted", n: d?.wormBuckets ?? 0, word: "WORM" },
        { key: "freezes", tone: (d?.activeFreezes ?? 0) > 0 ? "warn" : "muted", n: d?.activeFreezes ?? 0, word: "freezes" },
      ],
      action: { href: realmId === "all" ? "/data/buckets" : `/data/buckets?realm=${encodeURIComponent(realmId)}`, label: "Open", name: "Buckets" },
    },
    {
      key: "capacity",
      area: "Metrics",
      label: "Stored bytes",
      state: cluster.error ? { error: cluster.error.message } : cluster.isPending ? "loading" : "ready",
      figure: promOk ? formatBytes(d?.metrics.storedBytes) : "—",
      context: promOk
        ? `${(d?.metrics.objects ?? 0).toLocaleString()} objects · ${(d?.metrics.shards ?? 0).toLocaleString()} shards`
        : d?.prometheus === "none"
          ? "Prometheus not configured"
          : "Prometheus unavailable",
      counts: promOk
        ? [
            { key: "streams", tone: "ok", n: d?.metrics.activeStreams ?? 0, word: "active streams" },
            { key: "repairs", tone: (d?.metrics.repairsTotal ?? 0) > 0 ? "warn" : "muted", n: d?.metrics.repairsTotal ?? 0, word: "repairs" },
          ]
        : [],
    },
    {
      key: "events",
      area: "Activity",
      label: "Last 24 h",
      state: cluster.error ? { error: cluster.error.message } : cluster.isPending ? "loading" : "ready",
      figure: d?.events24h.ops ?? 0,
      context: d ? `${plural(d.events24h.refused, "refused")} · ${plural(d.events24h.bitrot, "bitrot")}` : "",
      counts: [
        { key: "canary", tone: (d?.events24h.canaryHits ?? 0) > 0 ? "bad" : "muted", n: d?.events24h.canaryHits ?? 0, word: "canary" },
        { key: "bitrot", tone: (d?.events24h.bitrot ?? 0) > 0 ? "warn" : "muted", n: d?.events24h.bitrot ?? 0, word: "bitrot" },
      ],
      action: { href: realmId === "all" ? "/data/audit" : `/data/audit?realm=${encodeURIComponent(realmId)}`, label: "Open", name: "Activity" },
    },
  ]

  return (
    <Page>
      <PageHeader
        title="Data"
        description="Encrypted object storage nodes, buckets, access policies, and active holds."
        scope={<RealmScope place="page" />}
      >
        <Button
          variant="outline"
          onClick={() => {
            void cluster.refetch()
            void freezesQuery.refetchAll()
          }}
          disabled={cluster.isFetching}
        >
          <RefreshCwIcon data-icon="inline-start" className={cn(cluster.isFetching && "animate-spin")} />
          Refresh
        </Button>
        {g.can.commission && commissionRealm && (
          <Button onClick={() => g.openModal({ kind: "commission", realmId: commissionRealm.id })}>
            <PlusIcon data-icon="inline-start" />
            Commission storage node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="data" />

      {cluster.error ? (
        <ReadError title="Could not load storage cluster" error={cluster.error} retry={cluster} />
      ) : (
        <TileStrip label="Data posture" tiles={tiles} />
      )}

      <Card className="overflow-hidden p-0">
        <PanelHeader
          title="Storage nodes"
          meta="Nodes commissioned with the data-node role hint."
        />
        {cluster.isPending ? (
          <div className="p-6">
            <Loading label="Loading storage nodes" />
          </div>
        ) : (d?.nodes ?? []).length === 0 ? (
          <EmptyState title="No storage nodes commissioned">
            Commission a genesis, member, or gateway node with the Storage node option enabled.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Node</TableHead>
                  <TableHead className={tableHead}>Realm</TableHead>
                  <TableHead className={tableHead}>Zone</TableHead>
                  <TableHead className={tableHead}>S3 endpoint hint</TableHead>
                  <TableHead className={tableHead}>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(d?.nodes ?? []).map((n) => (
                  <TableRow
                    key={n.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedNode(n)}
                  >
                    <TableCell className={tableCell}>
                      <button
                        type="button"
                        className={cn(linkText, "text-left font-medium")}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedNode(n)
                        }}
                      >
                        {n.name}
                      </button>
                    </TableCell>
                    <TableCell className={tableCell}>{realmLabel(n.realmId)}</TableCell>
                    <TableCell className={tableCell}>{n.dataZone ?? "—"}</TableCell>
                    <TableCell className={cn(tableCell, "font-mono text-xs")}>
                      {n.dataS3Endpoint ?? "—"}
                    </TableCell>
                    <TableCell className={tableCell}>
                      <span className="inline-flex items-center gap-2"><StatusDot tone={n.status === "active" ? "ok" : "muted"} /><span className="capitalize">{n.status}</span></span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <ActiveFreezesPanel
        freezes={freezesQuery.freezes}
        pending={freezesQuery.isPending}
        error={freezesQuery.error}
        refetchAll={freezesQuery.refetchAll}
        realmLabel={realmLabel}
        onLift={setLifting}
      />

      <Sheet open={!!selectedNode} onOpenChange={(o) => !o && setSelectedNode(null)}>
        <SheetContent className="sm:max-w-md">
          {selectedNode && (
            <>
              <SheetHeader>
                <SheetTitle>{selectedNode.name}</SheetTitle>
                <SheetDescription>
                  Storage node in {realmLabel(selectedNode.realmId)}
                </SheetDescription>
              </SheetHeader>
              <div className="flex flex-col gap-5 px-4 pb-6 text-sm">
                <dl className="grid grid-cols-[7rem_1fr] gap-y-2.5">
                  <dt className="text-muted-foreground">Status</dt>
                  <dd>
                    <span className="inline-flex items-center gap-2"><StatusDot tone={selectedNode.status === "active" ? "ok" : "muted"} /><span className="capitalize">{selectedNode.status}</span></span>
                  </dd>
                  <dt className="text-muted-foreground">Zone</dt>
                  <dd>{selectedNode.dataZone ?? "Unassigned"}</dd>
                  <dt className="text-muted-foreground">S3 hint</dt>
                  <dd className="font-mono text-xs">{selectedNode.dataS3Endpoint ?? "—"}</dd>
                  <dt className="text-muted-foreground">Anchor ID</dt>
                  <dd className="flex items-center gap-1.5 font-mono text-xs">
                    <span>{short(selectedNode.anchorId)}</span>
                    <CopyButton value={selectedNode.anchorId} label="Copy Anchor ID" />
                  </dd>
                </dl>

                <div className="flex flex-col gap-2 border-t pt-4">
                  <h3 className="font-medium">Local maintenance</h3>
                  <p className="text-muted-foreground text-xs">
                    Shard scrubbing runs on the storage node host via Conflux CLI.
                  </p>
                  <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                    <span className="truncate">{cliScrubDataNode()}</span>
                    <CopyButton value={cliScrubDataNode()} label="Copy scrub command" />
                  </div>
                </div>

                <div className="flex items-center gap-2 border-t pt-4">
                  <Link
                    href={`/protect/telemetry?realm=${encodeURIComponent(selectedNode.realmId)}`}
                    className={cn(linkText, "text-sm")}
                  >
                    Open node telemetry
                  </Link>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {lifting && (
        <LiftFreezeDialog
          freeze={lifting}
          onClose={() => setLifting(null)}
          onDone={() => {
            setLifting(null)
            void cluster.refetch()
          }}
        />
      )}
    </Page>
  )
}

function ActiveFreezesPanel({
  freezes,
  pending,
  error,
  refetchAll,
  realmLabel,
  onLift,
}: {
  freezes: ApiDataFreeze[]
  pending: boolean
  error: Error | null
  refetchAll: () => Promise<unknown>
  realmLabel: (id: string) => string
  onLift: (f: ApiDataFreeze) => void
}) {
  const g = useConsole()

  return (
    <Card className="overflow-hidden p-0">
      <PanelHeader
        title="Active holds and freezes"
        meta="Whole-bucket WORM locks and suspect-caller freezes currently enforced by storage nodes."
      />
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
      ) : (
        <div className="overflow-x-auto">
          <Table>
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
            <TableBody>
              {freezes.map((f) => {
                const canLift =
                  g.can.dataWrite &&
                  g.canOperateRealm(f.realmId) &&
                  (!f.decoyBucket || g.can.dataDecoy)
                return (
                  <TableRow key={f.id}>
                    <TableCell className={tableCell}>
                      <div className="font-medium">{f.bucket || "All buckets"}</div>
                      <div className="text-muted-foreground text-xs">{realmLabel(f.realmId)}</div>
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
                    <TableCell className={cn(tableCell, "text-right")}>
                      {canLift ? (
                        <Button variant="outline" size="sm" onClick={() => onLift(f)}>
                          <ShieldOffIcon data-icon="inline-start" />
                          Lift
                        </Button>
                      ) : (
                        <span className="text-muted-foreground text-xs">
                          {f.decoyBucket && !g.can.dataDecoy ? "Admin only" : "Read-only"}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  )
}

function LiftFreezeDialog({
  freeze,
  onClose,
  onDone,
}: {
  freeze: ApiDataFreeze
  onClose: () => void
  onDone: () => void
}) {
  const g = useConsole()
  const lift = useDeleteDataFreeze(freeze.realmId)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Lift freeze on {freeze.bucket || "all buckets"}?</DialogTitle>
          <DialogDescription>
            {freeze.suspect
              ? `Removes the freeze on suspect caller ${short(freeze.suspect)}${freeze.decoyBucket ? ` and stops redirecting reads to ${freeze.decoyBucket}` : ""}.`
              : "Removes the whole-bucket WORM lock and allows authorized writes, deletes, and key admin operations again."}
          </DialogDescription>
        </DialogHeader>
        {lift.error && <p role="alert" className="text-destructive text-sm">{lift.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={lift.isPending}
            onClick={() => {
              lift.mutate(freeze.id, {
                onSuccess: () => {
                  g.flash("Freeze lifted")
                  onDone()
                },
              })
            }}
          >
            Lift freeze
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
