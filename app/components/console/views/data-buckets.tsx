"use client"

import * as React from "react"
import Link from "next/link"
import { FolderOpenIcon, LockIcon, PencilIcon, PlayIcon, PlugIcon, PlusIcon, ShieldAlertIcon, ShieldOffIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { TabsContent } from "@/components/ui/tabs"
import { ConsequenceList } from "@/components/console/consequence-list"
import { ConnectS3Sheet, s3ExplorerHref } from "@/components/console/data/connect-s3-sheet"
import { DataFreezeWizard, DataPolicyWizard, RegisterBucketWizard } from "@/components/console/data/wizards"
import { IdpProvenanceBadge } from "@/components/console/idp/policy-mappings-panel"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataPanel, NoMatch, SearchRefreshToolbar } from "@/components/console/data-toolbar"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { EndSection } from "@/components/console/end-section"
import { RequireCredential } from "@/components/console/first-run"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { InlineEdit } from "@/components/console/inline-edit"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Callout,
  dataPanelBody,
  Eyebrow,
  FactList,
  linkText,
  Loading,
  Page,
  PageHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
  UnderlineTabs,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import {
  CopyCodeBlock,
  dataRealmLabel,
  LiftFreezeDialog,
  RemoveAclDialog,
  ResidencyChips,
  ResidencyMatchSummary,
  SimulateAccessDialog,
} from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import {
  dataKeys,
  useDataAcls,
  useDataBuckets,
  useDataCluster,
  useDataFreezes,
  useDeleteDataBucket,
  useUpdateDataBucket,
} from "@/hooks/use-data"
import { useRefresh } from "@/hooks/use-refresh"
import {
  cliCreateBucket,
  cliListBucket,
  cliRotateBucketKey,
  cliSeedLures,
  isIndefiniteFreeze,
  sortDataAclRules,
  summarizeDataAclRule,
  type ApiDataAcl,
  type ApiDataBucket,
  type ApiDataClusterNode,
  type ApiDataFreeze,
} from "@/lib/guardian/data"
import { fdate, ftime, plural, short } from "@/lib/guardian/format"
import { evaluateBucketResidency } from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"

type FilterKind = "all" | "protected" | "unprotected" | "locked" | "canary"

const MAX_NODE_CHIPS = 6

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
  filter: (sp.get("filter") ?? "all") as FilterKind,
  q: sp.get("q") ?? "",
})

const hrefOf = (p: { realm: string; filter: FilterKind; q: string }) => {
  const qs = new URLSearchParams()
  if (p.realm && p.realm !== ALL_REALMS) qs.set("realm", p.realm)
  if (p.filter && p.filter !== "all") qs.set("filter", p.filter)
  if (p.q) qs.set("q", p.q)
  const s = qs.toString()
  return s ? `/data/buckets?${s}` : "/data/buckets"
}

function effectiveSpecForBucket(acl: ApiDataAcl | null) {
  if (!acl) {
    return { residencyRealms: [] as string[], residencyTaints: [] as string[], taintsRedacted: false }
  }
  return {
    residencyRealms: acl.spec.residencyRealms,
    residencyTaints: acl.spec.residencyTaints,
    taintsRedacted: acl.taintsRedacted,
  }
}

export function DataBucketsView() {
  const g = useConsole()
  return (
    <RequireCapability capability="data">
      {g.isUserOnly ? (
        <Page>
          <PageHeader title="Buckets" description="Bucket management requires auditor access or higher." />
          <RoleRequired title="Auditor access required">
            Data buckets and ACL policies require auditor access or higher.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <DataBuckets />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function DataBuckets() {
  const g = useConsole()
  const [params, set, scope] = useScopedParams(parse, hrefOf)
  const fallbackRealm = useFallbackRealm()
  const realmId = scope !== ALL_REALMS ? scope : fallbackRealm
  const canOperate = g.can.dataWrite && Boolean(realmId) && g.canOperateRealm(realmId)

  const cluster = useDataCluster(realmId || "all", g.can.dataRead && Boolean(realmId))
  const buckets = useDataBuckets(realmId, g.can.dataRead && Boolean(realmId))
  const acls = useDataAcls(realmId, g.can.dataRead && Boolean(realmId))
  const freezes = useDataFreezes(realmId, g.can.dataRead && Boolean(realmId))

  const [selectedName, setSelectedName] = React.useState<string | null>(null)
  const [prevRealmId, setPrevRealmId] = React.useState(realmId)
  if (realmId !== prevRealmId) {
    setPrevRealmId(realmId)
    setSelectedName(null)
  }
  const [registerOpen, setRegisterOpen] = React.useState(false)
  const [simulateOpen, setSimulateOpen] = React.useState(false)
  const [connectOpen, setConnectOpen] = React.useState(false)
  const [connectBucket, setConnectBucket] = React.useState("")
  const [policyTarget, setPolicyTarget] = React.useState<{ bucketName: string; existing: ApiDataAcl | null } | null>(null)
  const [freezeTarget, setFreezeTarget] = React.useState<{ initialBucket?: string } | null>(null)
  const [lifting, setLifting] = React.useState<ApiDataFreeze | null>(null)
  const [removingAcl, setRemovingAcl] = React.useState<ApiDataAcl | null>(null)

  const clusterNodes = React.useMemo(() => cluster.data?.nodes ?? [], [cluster.data?.nodes])
  const bucketList = React.useMemo(() => buckets.data ?? [], [buckets.data])
  const aclList = React.useMemo(() => acls.data ?? [], [acls.data])
  const freezeList = freezes.data ?? []
  const defaultAcl = aclList.find((a) => a.bucket === "" && a.status === "active") ?? null

  const filtered = React.useMemo(() => {
    const q = params.q.trim().toLowerCase()
    return bucketList.filter((b) => {
      if (q && !b.name.toLowerCase().includes(q) && !(b.description ?? "").toLowerCase().includes(q)) {
        return false
      }
      switch (params.filter) {
        case "protected":
          return b.hasAcl
        case "unprotected":
          return !b.hasAcl
        case "locked":
          return b.wormLocked || b.activeFreezes > 0
        case "canary":
          return b.canaryEnabled
        default:
          return true
      }
    })
  }, [bucketList, params.filter, params.q])

  const counts = React.useMemo(
    () => ({
      all: bucketList.length,
      protected: bucketList.filter((b) => b.hasAcl).length,
      unprotected: bucketList.filter((b) => !b.hasAcl).length,
      locked: bucketList.filter((b) => b.wormLocked || b.activeFreezes > 0).length,
      canary: bucketList.filter((b) => b.canaryEnabled).length,
    }),
    [bucketList]
  )

  const effectiveAclFor = React.useCallback(
    (bucketName: string) => aclList.find((a) => a.bucket === bucketName && a.status === "active") ?? defaultAcl,
    [aclList, defaultAcl]
  )

  const selectedBucket = bucketList.find((b) => b.name === selectedName) ?? null
  const selectedAcl = selectedBucket ? effectiveAclFor(selectedBucket.name) : null
  const selectedFreezes = selectedBucket
    ? freezeList.filter((f) => !f.bucket || f.bucket === selectedBucket.name)
    : []

  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)
  const realmNameByAnchor = React.useMemo(
    () =>
      new Map(
        g.realms
          .filter((r) => Boolean(r.anchorRealmId))
          .map((r) => [r.anchorRealmId, r.name])
      ),
    [g.realms]
  )
  const nodeNameByAnchor = React.useMemo(
    () => new Map(g.nodes.map((n) => [n.anchor, n.name])),
    [g.nodes]
  )
  const { pageRows, pager } = usePager(filtered, 20, `${realmId}|${params.filter}|${params.q.trim()}`)
  const hasFilters = Boolean(params.q.trim()) || params.filter !== "all"
  const bucketRefresh = useRefresh(
    realmId
      ? [dataKeys.cluster(realmId), dataKeys.buckets(realmId), dataKeys.acls(realmId), dataKeys.freezes(realmId)]
      : []
  )
  const explorerHref = s3ExplorerHref({ realmId, bucket: selectedBucket?.name ?? null })

  return (
    <Page className="flex-1">
      <PageHeader
        title="Buckets"
        description={
          realmId
            ? `Registered buckets, residency posture, and protection status in ${realmLabel(realmId)}.`
            : "Select a realm to manage encrypted storage buckets."
        }
        scope={<RealmScope place="page" />}
      >
        {g.can.dataRead && realmId && (
          <Link href={explorerHref} className={buttonVariants({ variant: "outline" })}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden />
            Open S3 browser
          </Link>
        )}
        {g.can.dataRead && realmId && (
          <Button
            variant="outline"
            onClick={() => {
              setConnectBucket(selectedBucket?.name ?? bucketList[0]?.name ?? "")
              setConnectOpen(true)
            }}
          >
            <PlugIcon data-icon="inline-start" aria-hidden />
            External S3 client
          </Button>
        )}
        {canOperate && (
          <Button onClick={() => setRegisterOpen(true)}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            Register bucket
          </Button>
        )}
      </PageHeader>

      <DataPanel>
        <SearchRefreshToolbar
          searchValue={params.q}
          onSearchChange={(q) => set({ q })}
          searchPlaceholder="Bucket name or description"
          searchLabel="Search buckets"
          hasFilters={hasFilters}
          onClearFilters={() => set({ q: "", filter: "all" })}
          refresh={bucketRefresh}
          refreshLabel="Refresh buckets"
        >
          <Segmented
            label="Filter buckets"
            className="max-sm:hidden"
            value={params.filter}
            onValueChange={(v) => set({ filter: v as FilterKind })}
            items={[
              { value: "all", label: "All", count: counts.all },
              { value: "protected", label: "Protected", count: counts.protected },
              { value: "unprotected", label: "Unprotected", count: counts.unprotected },
              { value: "locked", label: "Locked", count: counts.locked },
              { value: "canary", label: "Canary", count: counts.canary },
            ]}
          />
          <NativeSelect
            size="sm"
            className="w-full sm:hidden"
            aria-label="Filter buckets"
            value={params.filter}
            onChange={(e) => set({ filter: e.target.value as FilterKind })}
          >
            <NativeSelectOption value="all">All buckets ({counts.all})</NativeSelectOption>
            <NativeSelectOption value="protected">Protected ({counts.protected})</NativeSelectOption>
            <NativeSelectOption value="unprotected">Unprotected ({counts.unprotected})</NativeSelectOption>
            <NativeSelectOption value="locked">Locked ({counts.locked})</NativeSelectOption>
            <NativeSelectOption value="canary">Canary ({counts.canary})</NativeSelectOption>
          </NativeSelect>
        </SearchRefreshToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          {!realmId ? (
            <EmptyState title="No realm available">
              Create or request access to a realm to manage buckets and ACL policies.
            </EmptyState>
          ) : buckets.error || acls.error || freezes.error ? (
            <div className="p-4">
              <ReadError
                title="Could not load bucket data"
                error={buckets.error ?? acls.error ?? freezes.error}
                retry={{
                  refetch: () => Promise.all([buckets.refetch(), acls.refetch(), freezes.refetch()]),
                  isFetching: buckets.isFetching || acls.isFetching || freezes.isFetching,
                }}
              />
            </div>
          ) : buckets.isPending ? (
            <div className="p-6">
              <Loading label="Loading buckets" />
            </div>
          ) : filtered.length === 0 ? (
            <NoMatch onClear={hasFilters ? () => set({ q: "", filter: "all" }) : undefined}>
              {hasFilters ? "No buckets match these filters." : "No buckets registered yet."}
            </NoMatch>
          ) : (
            <>
              <ul aria-label="Buckets" className="divide-y md:hidden">
                {pageRows.map((b) => {
                  const effAcl = effectiveAclFor(b.name)
                  const spec = effectiveSpecForBucket(effAcl)
                  const ev = evaluateBucketResidency(clusterNodes, g.realms, spec)
                  return (
                    <li key={b.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedName(b.name)}
                        className="flex min-h-14 w-full flex-col gap-1.5 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                      >
                        <span className="flex items-center gap-2">
                          <StatusDot tone={!b.hasAcl ? "muted" : b.aclDefaultDeny ? "ok" : "warn"} />
                          <span className="truncate font-medium">
                            <span className="sr-only">Open </span>
                            {b.name}
                          </span>
                          <span className="ml-auto text-xs text-muted-foreground">
                            {!b.hasAcl ? "No ACL" : b.aclDefaultDeny ? "Default deny" : "Default allow"}
                          </span>
                        </span>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <ResidencyChips
                            realms={g.realms}
                            residencyRealms={spec.residencyRealms}
                            residencyTaints={spec.residencyTaints}
                            taintsRedacted={spec.taintsRedacted}
                          />
                          <ResidencyMatchSummary evaluation={ev} />
                        </div>
                        <span className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
                          <span>{b.ops24h} ops · {b.refused24h} refused · epoch {b.lastKeyEpoch}</span>
                          {effAcl && effAcl.idpProvenance?.length > 0 && (
                            <IdpProvenanceBadge provenance={effAcl.idpProvenance} compact />
                          )}
                          {b.wormLocked && <Badge variant="outline" className={toneBadge.ok}>WORM</Badge>}
                          {b.activeFreezes > 0 && !b.wormLocked && (
                            <Badge variant="outline" className={toneBadge.warn}>{b.activeFreezes} freeze{b.activeFreezes === 1 ? "" : "s"}</Badge>
                          )}
                          {b.canaryEnabled && <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <Table className="max-md:hidden">
                <TableHeader>
                  <TableRow className={tableHeadRow}>
                    <TableHead className={tableHead}>Bucket</TableHead>
                    <TableHead className={tableHead}>ACL posture</TableHead>
                    <TableHead className={tableHead}>Residency</TableHead>
                    <TableHead className={tableHead}>Placement</TableHead>
                    <TableHead className={tableHead}>Protections</TableHead>
                    <TableHead className={cn(tableHead, "text-right")}>Key epoch</TableHead>
                    <TableHead className={cn(tableHead, "text-right")}>Ops (24h)</TableHead>
                    <TableHead className={cn(tableHead, "text-right")}>Refused</TableHead>
                  </TableRow>
                </TableHeader>
                <TableRows animateKey={`${realmId}|${params.filter}|${pager.page}|${pager.size}`}>
                  {pageRows.map((b) => {
                    const effAcl = effectiveAclFor(b.name)
                    const spec = effectiveSpecForBucket(effAcl)
                    const ev = evaluateBucketResidency(clusterNodes, g.realms, spec)
                    return (
                      <TableRow key={b.id} {...rowOpenProps(() => setSelectedName(b.name))}>
                        <TableCell className={tableCell}>
                          <RowOpenButton
                            name={b.name}
                            onOpen={() => setSelectedName(b.name)}
                            className={cn(linkText, "block font-medium")}
                          >
                            {b.name}
                          </RowOpenButton>
                          {b.description && (
                            <div className="max-w-sm truncate text-xs text-muted-foreground">
                              {b.description}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={tableCell}>
                          {!b.hasAcl ? (
                            <span className="inline-flex items-center gap-2 text-muted-foreground">
                              <StatusDot tone="muted" />
                              <span>No ACL</span>
                            </span>
                          ) : b.aclDefaultDeny ? (
                            <span className="inline-flex items-center gap-2">
                              <StatusDot tone="ok" />
                              <span>Default deny</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-2">
                              <StatusDot tone="warn" />
                              <span>Default allow</span>
                            </span>
                          )}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <ResidencyChips
                            realms={g.realms}
                            residencyRealms={spec.residencyRealms}
                            residencyTaints={spec.residencyTaints}
                            taintsRedacted={spec.taintsRedacted}
                          />
                        </TableCell>
                        <TableCell className={tableCell}>
                          <ResidencyMatchSummary evaluation={ev} />
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap gap-1.5">
                            {effAcl && effAcl.idpProvenance?.length > 0 && (
                              <IdpProvenanceBadge provenance={effAcl.idpProvenance} compact />
                            )}
                            {b.wormLocked && <Badge variant="outline" className={toneBadge.ok}>WORM</Badge>}
                            {b.activeFreezes > 0 && !b.wormLocked && (
                              <Badge variant="outline" className={toneBadge.warn}>
                                {b.activeFreezes} freeze{b.activeFreezes === 1 ? "" : "s"}
                              </Badge>
                            )}
                            {b.canaryEnabled && <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>}
                            {!(effAcl && effAcl.idpProvenance?.length > 0) && !b.wormLocked && b.activeFreezes === 0 && !b.canaryEnabled && (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                          {b.lastKeyEpoch}
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                          {b.ops24h}
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                          {b.refused24h}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableRows>
              </Table>
            </>
          )}
        </div>
        {Boolean(realmId) && !buckets.error && !acls.error && !freezes.error && !buckets.isPending && filtered.length > 0 && (
          <DataPager pager={pager} />
        )}
      </DataPanel>

      {registerOpen && realmId && (
        <RegisterBucketWizard
          realmId={realmId}
          savedKeyNode={
            clusterNodes.find(
              (n) => n.realmId === realmId && n.status === "active" && n.hasSavedS3Credentials
            ) ?? null
          }
          storageNodeCount={clusterNodes.filter((n) => n.realmId === realmId).length}
          hasRealmDefaultAcl={Boolean(defaultAcl)}
          onClose={() => setRegisterOpen(false)}
          onCreated={(b) => {
            setRegisterOpen(false)
            setSelectedName(b.name)
          }}
          onConnectS3={(bucketName) => {
            setConnectBucket(bucketName)
            setConnectOpen(true)
          }}
        />
      )}

      {policyTarget && realmId && (
        <DataPolicyWizard
          realmId={realmId}
          bucketName={policyTarget.bucketName}
          existing={policyTarget.existing}
          onClose={() => setPolicyTarget(null)}
        />
      )}

      {freezeTarget && realmId && (
        <DataFreezeWizard
          realmId={realmId}
          buckets={bucketList}
          initialBucket={freezeTarget.initialBucket}
          canDecoy={g.can.dataDecoy}
          onClose={() => setFreezeTarget(null)}
        />
      )}

      {simulateOpen && realmId && (
        <SimulateAccessDialog
          realmId={realmId}
          buckets={bucketList}
          initialBucket={selectedBucket?.name ?? bucketList[0]?.name ?? ""}
          canOperate={canOperate}
          onClose={() => setSimulateOpen(false)}
        />
      )}

      <ConnectS3Sheet
        open={connectOpen}
        onOpenChange={setConnectOpen}
        nodes={clusterNodes}
        buckets={bucketList}
        initialBucket={connectBucket}
        realmLabel={realmLabel}
      />

      {selectedBucket && realmId && (
        <BucketSheet
          key={selectedBucket.id}
          realmId={realmId}
          bucket={selectedBucket}
          acl={selectedAcl}
          clusterNodes={clusterNodes}
          freezes={selectedFreezes}
          realmNameByAnchor={realmNameByAnchor}
          nodeNameByAnchor={nodeNameByAnchor}
          canOperate={canOperate}
          canDecoy={g.can.dataDecoy}
          metadataLoaded={acls.isSuccess && freezes.isSuccess}
          onClose={() => setSelectedName(null)}
          onSimulate={() => setSimulateOpen(true)}
          onConnectS3={() => {
            setConnectBucket(selectedBucket.name)
            setConnectOpen(true)
          }}
          onEditPolicy={() => setPolicyTarget({ bucketName: selectedBucket.name, existing: selectedAcl })}
          onRemovePolicy={(a) => setRemovingAcl(a)}
          onApplyFreeze={() => setFreezeTarget({ initialBucket: selectedBucket.name })}
          onLiftFreeze={(f) => setLifting(f)}
        />
      )}

      {lifting && <LiftFreezeDialog freeze={lifting} onClose={() => setLifting(null)} />}

      {removingAcl && realmId && (
        <RemoveAclDialog
          realmId={realmId}
          acl={removingAcl}
          onClose={() => setRemovingAcl(null)}
        />
      )}
    </Page>
  )
}

function BucketSheet({
  realmId,
  bucket,
  acl,
  clusterNodes,
  freezes,
  realmNameByAnchor,
  nodeNameByAnchor,
  canOperate,
  canDecoy,
  metadataLoaded,
  onClose,
  onSimulate,
  onConnectS3,
  onEditPolicy,
  onRemovePolicy,
  onApplyFreeze,
  onLiftFreeze,
}: {
  realmId: string
  bucket: ApiDataBucket
  acl: ApiDataAcl | null
  clusterNodes: ApiDataClusterNode[]
  freezes: ApiDataFreeze[]
  realmNameByAnchor: Map<string, string>
  nodeNameByAnchor: Map<string, string>
  canOperate: boolean
  canDecoy: boolean
  metadataLoaded: boolean
  onClose: () => void
  onSimulate: () => void
  onConnectS3: () => void
  onEditPolicy: () => void
  onRemovePolicy: (acl: ApiDataAcl) => void
  onApplyFreeze: () => void
  onLiftFreeze: (f: ApiDataFreeze) => void
}) {
  const g = useConsole()
  const update = useUpdateDataBucket(realmId)
  const del = useDeleteDataBucket(realmId)
  const [tab, setTab] = React.useState<"overview" | "acl" | "freezes">("overview")
  const [confirmDelete, setConfirmDelete] = React.useState(false)

  const isOwnAcl = Boolean(acl && acl.bucket === bucket.name)
  const hasBlockingAcl = Boolean(acl && acl.bucket === bucket.name && acl.status === "active")
  const hasBlockingFreeze = freezes.some((f) => f.bucket === bucket.name)
  const deleteReason = !metadataLoaded
    ? "Loading policy and freeze metadata."
    : hasBlockingAcl
      ? "Remove the bucket ACL policy first."
      : hasBlockingFreeze
        ? "Lift active holds or freezes on this bucket first."
        : null

  const spec = effectiveSpecForBucket(acl)
  const residencyEval = evaluateBucketResidency(clusterNodes, g.realms, spec)
  const visibleNodes = residencyEval.eligibleNodes.slice(0, MAX_NODE_CHIPS)
  const overflowNodes = Math.max(0, residencyEval.eligibleNodes.length - MAX_NODE_CHIPS)
  const rsLabel = residencyEval.rsProfile?.label ?? "No RS"
  const activeCount = clusterNodes.filter((n) => n.dataNode && n.status === "active").length
  const matchLine = `Matches ${residencyEval.eligibleNodes.length} of ${activeCount} storage node${activeCount === 1 ? "" : "s"} across ${plural(residencyEval.zones.length, "zone")} → ${rsLabel}`

  const browseHref = s3ExplorerHref({ realmId, bucket: bucket.name })
  const policiesHref = `/data/policies?realm=${encodeURIComponent(realmId)}`

  const cliLines = [
    cliCreateBucket(bucket.name),
    cliListBucket(bucket.name),
    cliRotateBucketKey(bucket.name),
    ...(bucket.canaryEnabled ? [cliSeedLures(bucket.name, "corp")] : []),
  ]

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{bucket.name}</span>
            {bucket.wormLocked && <Badge variant="outline" className={toneBadge.ok}>WORM</Badge>}
            {bucket.canaryEnabled && <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>}
          </SheetTitle>
          <SheetDescription>
            {bucket.description || "Encrypted object storage bucket"}
          </SheetDescription>
        </SheetHeader>

        <UnderlineTabs
          label="Bucket details"
          value={tab}
          onValueChange={setTab}
          className="px-4"
          items={[
            { value: "overview", label: "Overview" },
            { value: "acl", label: "Access policy" },
            { value: "freezes", label: "Holds & freezes", count: freezes.length },
          ]}
          panels={
            <div className="px-4 pt-4 pb-8 text-sm">
              <TabsContent value="overview" className="mt-0 flex flex-col gap-5">
                {!bucket.hasAcl && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border bg-muted px-3 py-2.5 text-xs">
                    <span className="flex items-center gap-2">
                      <StatusDot tone="warn" />
                      <span className="text-foreground/60">Unprotected bucket: all realm members can read and write.</span>
                    </span>
                    {canOperate && (
                      <Button variant="outline" size="xs" onClick={onEditPolicy}>
                        Set up policy
                      </Button>
                    )}
                  </div>
                )}

                <FactList
                  ruled
                  wrap
                  keyClassName="w-32"
                  facts={[
                    {
                      k: "Description",
                      v: (
                        <InlineEdit
                          label="description"
                          value={bucket.description ?? ""}
                          canEdit={canOperate}
                          maxLength={256}
                          onSave={async (next) => {
                            await update.mutateAsync({ bucketId: bucket.id, body: { description: next.trim() } })
                            g.flash("Description updated")
                          }}
                        >
                          <span>{bucket.description ?? "—"}</span>
                        </InlineEdit>
                      ),
                    },
                    {
                      k: "Resilience",
                      v: (
                        <InlineEdit
                          label="resilience note"
                          value={bucket.resilienceNote ?? ""}
                          canEdit={canOperate}
                          maxLength={256}
                          onSave={async (next) => {
                            await update.mutateAsync({ bucketId: bucket.id, body: { resilienceNote: next.trim() } })
                            g.flash("Resilience note updated")
                          }}
                        >
                          <span>{bucket.resilienceNote ?? "—"}</span>
                        </InlineEdit>
                      ),
                    },
                    { k: "Key epoch", v: bucket.lastKeyEpoch },
                    {
                      k: "Ops (24h)",
                      v: (
                        <Link
                          href={`/data/audit?realm=${encodeURIComponent(realmId)}&bucket=${encodeURIComponent(bucket.name)}`}
                          className={linkText}
                        >
                          {bucket.ops24h} ({bucket.refused24h} refused)
                        </Link>
                      ),
                    },
                    {
                      k: "ACL posture",
                      v: !bucket.hasAcl ? "No ACL" : bucket.aclDefaultDeny ? "Default deny" : "Default allow",
                      tone: !bucket.hasAcl ? "muted" : bucket.aclDefaultDeny ? "ok" : "warn",
                    },
                  ]}
                />

                <div className="flex flex-col gap-2.5 border-t pt-4">
                  <div className="flex items-center gap-1.5">
                    <Eyebrow>Effective residency &amp; placement</Eyebrow>
                    <InfoTip label="About shard placement and zones">
                      Anchor&apos;s locked placement engine hashes on sub-realm and node ID (HRW domain) rather than operator-assigned dataZone labels, and Anchor does not expose per-object shard placement maps.
                    </InfoTip>
                  </div>
                  <ResidencyChips
                    realms={g.realms}
                    residencyRealms={spec.residencyRealms}
                    residencyTaints={spec.residencyTaints}
                    taintsRedacted={spec.taintsRedacted}
                  />
                  {residencyEval.redacted ? (
                    <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
                      <StatusDot tone="warn" />
                      <span className="min-w-0 flex-1 text-foreground">
                        {residencyEval.warningText ?? "Residency compartments are redacted for this role."}
                      </span>
                      <Badge variant="outline" className={toneBadge.warn}>
                        Partial
                      </Badge>
                    </div>
                  ) : residencyEval.warningTone === "ok" ? (
                    <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
                      <StatusDot tone="ok" />
                      <span className="min-w-0 flex-1 text-foreground">{matchLine}</span>
                      <Badge variant="outline" className={toneBadge.ok}>
                        {rsLabel}
                      </Badge>
                    </div>
                  ) : (
                    <Callout tone={residencyEval.warningTone} className="text-xs">
                      <div className="flex flex-col gap-0.5">
                        <span className="font-semibold">{matchLine}</span>
                        {residencyEval.warningText && <span>{residencyEval.warningText}</span>}
                      </div>
                    </Callout>
                  )}
                  {residencyEval.eligibleNodes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5" aria-label="Eligible storage nodes">
                      {visibleNodes.map((n) => (
                        <Badge key={n.id} variant="outline" className={cn("font-mono", toneBadge.muted)}>
                          <StatusDot tone={n.online === true ? "ok" : n.online === false ? "bad" : "muted"} className="mr-1" />
                          {n.name}
                        </Badge>
                      ))}
                      {overflowNodes > 0 && (
                        <Badge variant="outline" className={toneBadge.muted}>
                          +{overflowNodes} more
                        </Badge>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Link href={browseHref} className={buttonVariants({ variant: "default" })}>
                    <FolderOpenIcon data-icon="inline-start" aria-hidden />
                    Browse in Guardian
                  </Link>
                  <Button variant="outline" onClick={onConnectS3}>
                    <PlugIcon data-icon="inline-start" aria-hidden />
                    External S3 client
                  </Button>
                  <Button variant="outline" onClick={onSimulate}>
                    <PlayIcon data-icon="inline-start" aria-hidden />
                    Test access
                  </Button>
                  {canOperate && (
                    <Button variant="outline" onClick={onApplyFreeze}>
                      <LockIcon data-icon="inline-start" aria-hidden />
                      Lock or freeze
                    </Button>
                  )}
                  <Link href={policiesHref} className={cn(linkText, "ml-1 text-sm")}>
                    Edit policy
                  </Link>
                </div>

                <div className="flex flex-col gap-2 border-t pt-4">
                  <Eyebrow>Host commands (run on storage node)</Eyebrow>
                  <CopyCodeBlock prompt lines={cliLines} label="Copy bucket CLI commands" />
                </div>

                {canOperate && (
                  <EndSection
                    title={`Delete ${bucket.name}`}
                    action="Delete bucket"
                    reason={deleteReason}
                    onAction={() => setConfirmDelete(true)}
                  >
                    Removes the metadata record from Guardian. Physical encrypted shards on storage nodes are untouched.
                  </EndSection>
                )}
              </TabsContent>

              <TabsContent value="acl" className="mt-0 flex flex-col gap-4">
                {!acl ? (
                  <EmptyState title="No ACL policy configured">
                    Publish a guided PolicyDataACL to restrict access by realm, node, compartment, prefix, and operation.
                  </EmptyState>
                ) : (
                  <>
                    {!isOwnAcl && (
                      <div className="flex items-center gap-2 border bg-muted px-3 py-2 text-xs text-foreground/60">
                        <StatusDot tone="ok" />
                        <span>Inheriting the realm default policy. Edit below to create a bucket-specific override.</span>
                      </div>
                    )}
                    {acl.taintsRedacted && (
                      <div className="flex items-center gap-2 border bg-muted px-3 py-2 text-xs text-foreground/60">
                        <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0" />
                        <span>Compartment (taint) selectors are redacted for read-only accounts.</span>
                      </div>
                    )}
                    {acl.idpProvenance?.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-foreground/60">Managed by</span>
                          <IdpProvenanceBadge provenance={acl.idpProvenance} />
                        </div>
                        <Link href={policiesHref} className={cn(linkText, "text-xs")}>
                          Manage policies &amp; IdP mappings
                        </Link>
                      </div>
                    )}
                    <FactList
                      ruled
                      facts={[
                        {
                          k: "Posture",
                          v: acl.spec.defaultDeny ? "Default deny" : "Default allow",
                          tone: acl.spec.defaultDeny ? "ok" : "warn",
                        },
                        { k: "Rules", v: `${acl.spec.rules.length} ordered` },
                        { k: "JIT DEK wrap", v: acl.spec.requireJitDekWrap ? "Required" : "Not required" },
                        {
                          k: "Canary",
                          v: acl.spec.canaryBucket
                            ? "Whole bucket"
                            : acl.spec.canaryPrefixes.join(", ") || "Off",
                        },
                        { k: "Expiry", v: acl.notAfter ? fdate(acl.notAfter) : "No expiry" },
                      ]}
                    />
                    {acl.spec.rules.length > 0 && (
                      <div className="flex flex-col divide-y border">
                        {sortDataAclRules(acl.spec.rules).map((r, i) => (
                          <div key={`${r.id}-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                            <span className="flex flex-wrap items-center gap-2">
                              <StatusDot tone={r.action === "allow" ? "ok" : "bad"} />
                              <span className="font-mono font-medium">{r.id}</span>
                              <IdpProvenanceBadge ruleId={r.id} compact />
                              <span className="text-muted-foreground">
                                {summarizeDataAclRule(r, realmNameByAnchor, nodeNameByAnchor)}
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div className="flex flex-wrap items-center gap-3">
                    {canOperate && isOwnAcl && acl ? (
                      <Button variant="destructive" size="sm" onClick={() => onRemovePolicy(acl)}>
                        Remove ACL
                      </Button>
                    ) : null}
                    <Link href={policiesHref} className={cn(linkText, "text-xs")}>
                      Policies &amp; IdP mappings
                    </Link>
                  </div>
                  {canOperate && (
                    <Button onClick={onEditPolicy}>
                      <PencilIcon data-icon="inline-start" aria-hidden />
                      {isOwnAcl ? "Edit policy wizard" : "Set up policy wizard"}
                    </Button>
                  )}
                </div>
              </TabsContent>

              <TabsContent value="freezes" className="mt-0 flex flex-col gap-4">
                {canOperate && (
                  <div className="flex justify-end">
                    <Button size="sm" onClick={onApplyFreeze}>
                      <LockIcon data-icon="inline-start" aria-hidden />
                      Lock or freeze bucket
                    </Button>
                  </div>
                )}
                {freezes.length === 0 ? (
                  <EmptyState title="No active holds or freezes">
                    Apply a WORM hold for immutable retention or a bounded freeze to contain a suspect caller.
                  </EmptyState>
                ) : (
                  <div className="flex flex-col divide-y border">
                    {freezes.map((f) => {
                      const canLift = canOperate && (!f.decoyBucket || canDecoy)
                      return (
                        <div key={f.id} className="flex flex-col gap-1.5 px-3 py-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {f.suspect ? (
                                <Badge variant="outline" className={toneBadge.warn}>
                                  Suspect {short(f.suspect)}
                                </Badge>
                              ) : (
                                <Badge variant="outline" className={toneBadge.ok}>
                                  Whole-bucket WORM
                                </Badge>
                              )}
                              <span className="text-xs text-muted-foreground">
                                {isIndefiniteFreeze(f) ? "Indefinite hold" : `Expires ${ftime(f.notAfter!)}`}
                              </span>
                            </div>
                            {canLift && (
                              <Button variant="outline" size="sm" onClick={() => onLiftFreeze(f)}>
                                <ShieldOffIcon data-icon="inline-start" aria-hidden />
                                Lift
                              </Button>
                            )}
                          </div>
                          <p className="text-sm">{f.reason || "No reason recorded."}</p>
                          {f.decoyBucket && (
                            <p className="font-mono text-xs text-muted-foreground">
                              Decoy redirect: {f.decoyBucket}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </TabsContent>
            </div>
          }
        />

        <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete bucket {bucket.name}?</DialogTitle>
              <DialogDescription>
                Removes Guardian metadata only; physical shards remain on storage nodes.
              </DialogDescription>
            </DialogHeader>
            <ConsequenceList
              items={[
                { key: "now", when: "Now", what: `${bucket.name} is removed from Guardian's bucket registry.` },
                { key: "kept", when: "Kept", what: "Encrypted shards and past audit records remain intact." },
              ]}
            />
            {del.error && <ProblemText>{del.error.message}</ProblemText>}
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={del.isPending}
                onClick={() => {
                  del.mutate(bucket.id, {
                    onSuccess: () => {
                      g.flash(`Deleted bucket ${bucket.name}`)
                      setConfirmDelete(false)
                      onClose()
                    },
                  })
                }}
              >
                Delete bucket
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  )
}
