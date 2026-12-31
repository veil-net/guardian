"use client"

import * as React from "react"
import Link from "next/link"
import { FolderOpenIcon, LockIcon, PencilIcon, PlayIcon, PlugIcon, PlusIcon, ShieldAlertIcon, ShieldOffIcon } from "lucide-react"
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
import { ConnectS3Sheet } from "@/components/console/data/connect-s3-sheet"
import { S3ExplorerPanel } from "@/components/console/data/s3-explorer"
import { DataFreezeWizard, DataPolicyWizard, RegisterBucketWizard } from "@/components/console/data/wizards"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataPanel, DataToolbar, NoMatch, SearchRefreshToolbar, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { EndSection } from "@/components/console/end-section"
import { RequireCredential } from "@/components/console/first-run"
import { ProblemText } from "@/components/console/form-field"
import { InlineEdit } from "@/components/console/inline-edit"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Blocked,
  dataPanelBody,
  Eyebrow,
  FactList,
  linkText,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
  toPageTop,
  UnderlineTabs,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { ActiveFreezesPanel, CopyCodeBlock, dataRealmLabel, LiftFreezeDialog } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import {
  dataKeys,
  useDataAcls,
  useDataBuckets,
  useDataCluster,
  useDataFreezes,
  useDeleteDataAcl,
  useDeleteDataBucket,
  useSimulateDataAcl,
  useUpdateDataBucket,
} from "@/hooks/use-data"
import { useRefresh } from "@/hooks/use-refresh"
import {
  cliCreateBucket,
  cliListBucket,
  cliRotateBucketKey,
  cliSeedLures,
  DATA_OP_LABELS,
  DATA_OPS,
  isIndefiniteFreeze,
  policyGrantsBridgeAdmin,
  summarizeDataAclRule,
  type ApiDataAcl,
  type ApiDataBucket,
  type ApiDataFreeze,
  type ApiDataOpKind,
  type ApiDataSimulationResult,
} from "@/lib/guardian/data"
import { fdate, ftime, short } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

type FilterKind = "all" | "protected" | "unprotected" | "locked" | "canary"
type PageTab = "buckets" | "explorer" | "policies"

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
  filter: (sp.get("filter") ?? "all") as FilterKind,
  q: sp.get("q") ?? "",
  tab: (sp.get("tab") === "policies" ? "policies" : sp.get("tab") === "explorer" ? "explorer" : "buckets") as PageTab,
  node: sp.get("node") ?? "",
  bucket: sp.get("bucket") ?? "",
})

const hrefOf = (p: { realm: string; filter: FilterKind; q: string; tab: PageTab; node?: string; bucket?: string }) => {
  const qs = new URLSearchParams()
  if (p.realm && p.realm !== ALL_REALMS) qs.set("realm", p.realm)
  if (p.tab !== "buckets") qs.set("tab", p.tab)
  if (p.filter && p.filter !== "all") qs.set("filter", p.filter)
  if (p.q) qs.set("q", p.q)
  if (p.node) qs.set("node", p.node)
  if (p.bucket) qs.set("bucket", p.bucket)
  const s = qs.toString()
  return s ? `/data/buckets?${s}` : "/data/buckets"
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
  const [registerInitialName, setRegisterInitialName] = React.useState("")
  const [simulateOpen, setSimulateOpen] = React.useState(false)
  const [connectOpen, setConnectOpen] = React.useState(false)
  const [connectBucket, setConnectBucket] = React.useState("")
  const [policyTarget, setPolicyTarget] = React.useState<{ bucketName: string; existing: ApiDataAcl | null } | null>(null)
  const [freezeTarget, setFreezeTarget] = React.useState<{ initialBucket?: string } | null>(null)
  const [lifting, setLifting] = React.useState<ApiDataFreeze | null>(null)
  const [removingAcl, setRemovingAcl] = React.useState<ApiDataAcl | null>(null)

  const bucketList = React.useMemo(() => buckets.data ?? [], [buckets.data])
  const aclList = React.useMemo(() => acls.data ?? [], [acls.data])
  const freezeList = freezes.data ?? []
  const defaultAcl = aclList.find((a) => a.bucket === "" && a.status === "active") ?? null
  const overrideAcls = aclList.filter((a) => a.bucket !== "" && a.status === "active")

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

  const selectedBucket = bucketList.find((b) => b.name === selectedName) ?? null
  const selectedAcl = React.useMemo(() => {
    if (!selectedBucket) return null
    return aclList.find((a) => a.bucket === selectedBucket.name) ?? defaultAcl
  }, [aclList, defaultAcl, selectedBucket])
  const selectedFreezes = selectedBucket
    ? freezeList.filter((f) => !f.bucket || f.bucket === selectedBucket.name)
    : []

  const [overrideQuery, setOverrideQuery] = React.useState("")
  const oq = overrideQuery.trim().toLowerCase()
  const filteredOverrides = overrideAcls.filter(
    (a) => !oq || a.bucket.toLowerCase().includes(oq) || a.name.toLowerCase().includes(oq)
  )
  const { pageRows: overrideRows, pager: overridePager } = usePager(filteredOverrides, 10, `${realmId}|overrides|${oq}`)

  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)
  const realmObj = g.realms.find((r) => r.id === realmId)
  const realmWithAnchor = realmObj?.anchorRealmId
    ? `${realmLabel(realmId)} (${short(realmObj.anchorRealmId)})`
    : realmLabel(realmId)
  const realmNameByAnchor = React.useMemo(
    () => new Map(g.realms.map((r) => [r.anchorRealmId, r.name])),
    [g.realms]
  )
  const nodeNameByAnchor = React.useMemo(
    () => new Map(g.nodes.map((n) => [n.anchor, n.name])),
    [g.nodes]
  )
  const { pageRows, pager } = usePager(filtered, 20, `${realmId}|${params.filter}|${params.q.trim()}`)
  const hasFilters = Boolean(params.q.trim()) || params.filter !== "all"
  const bucketRefresh = useRefresh(
    realmId ? [dataKeys.buckets(realmId), dataKeys.acls(realmId), dataKeys.freezes(realmId)] : []
  )

  return (
    <Page className="flex-1">
      <PageHeader
        title="Buckets"
        description={
          realmId
            ? `Buckets, access policies, and WORM holds in ${realmLabel(realmId)}.`
            : "Select a realm to manage buckets and ACL policies."
        }
        scope={<RealmScope place="page" />}
        below={
          <UnderlineTabs
            label="Buckets and policies views"
            value={params.tab}
            onValueChange={(next) => {
              set({ tab: next })
              toPageTop()
            }}
            items={[
              { value: "buckets", label: "Buckets", count: bucketList.length },
              { value: "explorer", label: "S3 explorer" },
              { value: "policies", label: "Policies & holds", count: aclList.length + freezeList.length },
            ]}
          />
        }
      >
        {g.can.dataRead && realmId && (
          <Button
            variant="outline"
            onClick={() => {
              setConnectBucket(selectedBucket?.name ?? bucketList[0]?.name ?? "")
              setConnectOpen(true)
            }}
          >
            <PlugIcon data-icon="inline-start" />
            Connect S3
          </Button>
        )}
        {g.can.dataRead && realmId && (
          <Button variant="outline" onClick={() => setSimulateOpen(true)}>
            <PlayIcon data-icon="inline-start" />
            Test access
          </Button>
        )}
        {canOperate && params.tab === "buckets" && (
          <Button
            onClick={() => {
              setRegisterInitialName("")
              setRegisterOpen(true)
            }}
          >
            <PlusIcon data-icon="inline-start" />
            Register bucket
          </Button>
        )}
        {canOperate && params.tab === "policies" && (
          <Button onClick={() => setPolicyTarget({ bucketName: "", existing: defaultAcl })}>
            <PlusIcon data-icon="inline-start" />
            {defaultAcl ? "Edit default policy" : "Configure default policy"}
          </Button>
        )}
      </PageHeader>

      {params.tab === "buckets" ? (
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
                  {pageRows.map((b) => (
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
                        <span className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
                          <span>{b.ops24h} ops · {b.refused24h} refused · epoch {b.lastKeyEpoch}</span>
                          {b.wormLocked && <Badge variant="outline" className={toneBadge.ok}>WORM</Badge>}
                          {b.activeFreezes > 0 && !b.wormLocked && (
                            <Badge variant="outline" className={toneBadge.warn}>{b.activeFreezes} freeze{b.activeFreezes === 1 ? "" : "s"}</Badge>
                          )}
                          {b.canaryEnabled && <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Bucket</TableHead>
                      <TableHead className={tableHead}>ACL posture</TableHead>
                      <TableHead className={tableHead}>Protections</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>Key epoch</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>Ops (24h)</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>Refused</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableRows animateKey={`${realmId}|${params.filter}|${pager.page}|${pager.size}`}>
                    {pageRows.map((b) => (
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
                          <div className="flex flex-wrap gap-1.5">
                            {b.wormLocked && <Badge variant="outline" className={toneBadge.ok}>WORM</Badge>}
                            {b.activeFreezes > 0 && !b.wormLocked && (
                              <Badge variant="outline" className={toneBadge.warn}>
                                {b.activeFreezes} freeze{b.activeFreezes === 1 ? "" : "s"}
                              </Badge>
                            )}
                            {b.canaryEnabled && <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>}
                            {!b.wormLocked && b.activeFreezes === 0 && !b.canaryEnabled && (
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
                    ))}
                  </TableRows>
                </Table>
              </>
            )}
          </div>
          {Boolean(realmId) && !buckets.error && !acls.error && !freezes.error && !buckets.isPending && filtered.length > 0 && (
            <DataPager pager={pager} />
          )}
        </DataPanel>
      ) : params.tab === "explorer" ? (
        <S3ExplorerPanel
          key={realmId}
          realmId={realmId}
          nodes={(cluster.data?.nodes ?? []).filter((n) => n.realmId === realmId)}
          registeredBuckets={bucketList}
          initialNodeId={params.node || null}
          initialBucket={params.bucket || undefined}
          canWrite={canOperate}
          onRegisterBucket={(name) => {
            setRegisterInitialName(name)
            setRegisterOpen(true)
          }}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader
              title="Realm default access policy"
              meta={`Fallback PolicyDataACL for any bucket in ${realmWithAnchor} without its own override.`}
              action={
                canOperate && (
                  <div className="flex items-center gap-2">
                    {defaultAcl && (
                      <Button variant="outline" size="sm" onClick={() => setRemovingAcl(defaultAcl)}>
                        Remove
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => setPolicyTarget({ bucketName: "", existing: defaultAcl })}>
                      {defaultAcl ? "Edit policy" : "Configure"}
                    </Button>
                  </div>
                )
              }
            />
            {defaultAcl ? (
              <div className="flex flex-col gap-3 px-4 py-4">
                <FactList
                  ruled
                  facts={[
                    {
                      k: "Posture",
                      v: defaultAcl.spec.defaultDeny ? "Default deny" : "Default allow",
                      tone: defaultAcl.spec.defaultDeny ? "ok" : "warn",
                    },
                    { k: "Rules", v: `${defaultAcl.spec.rules.length} ordered` },
                    { k: "Expiry", v: defaultAcl.notAfter ? fdate(defaultAcl.notAfter) : "No expiry" },
                    { k: "Reached", v: `${defaultAcl.reached} storage node${defaultAcl.reached === 1 ? "" : "s"}` },
                  ]}
                />
                {defaultAcl.spec.rules.length > 0 && (
                  <ul aria-label="Realm default policy rules" className="flex flex-col gap-1 border-t pt-3 font-mono text-xs text-muted-foreground">
                    {defaultAcl.spec.rules.map((r, i) => (
                      <li key={`${r.id}-${i}`} className="flex items-center gap-2">
                        <StatusDot tone={r.action === "allow" ? "ok" : "bad"} />
                        <span>{summarizeDataAclRule(r, realmNameByAnchor, nodeNameByAnchor)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {!policyGrantsBridgeAdmin(defaultAcl.spec) && (
                  <div className="flex flex-wrap items-center gap-2 border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                    <Badge variant="outline" className={toneBadge.warn}>Missing admin grant</Badge>
                    <span>
                      Default deny is active without a realm-wide <code className="font-mono">admin</code> allow rule. Bucket creation and S3 bridge admin calls may return <code className="font-mono">403 AccessDenied</code>.
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-start gap-2.5 px-4 py-4 text-xs/relaxed">
                <StatusDot tone="warn" className="mt-1.5" />
                <span className="text-muted-foreground">
                  No realm default policy configured. Buckets without an explicit ACL allow every verified node in {realmWithAnchor}.
                </span>
              </div>
            )}
          </Card>

          <Card className="gap-0 py-0">
            <PanelHeader
              title="Bucket policy overrides"
              meta={`${overrideAcls.length} active override${overrideAcls.length === 1 ? "" : "s"} in ${realmLabel(realmId)}.`}
            />
            <DataToolbar>
              <TableSearch
                value={overrideQuery}
                onChange={setOverrideQuery}
                placeholder="Filter by bucket or policy name"
                label="Search bucket policy overrides"
              />
              {oq && (
                <Button variant="ghost" size="sm" onClick={() => setOverrideQuery("")}>
                  Clear filters
                </Button>
              )}
              <TableRefresh refresh={bucketRefresh} label="Refresh bucket policies" />
            </DataToolbar>
            {overrideAcls.length === 0 ? (
              <EmptyState title="No bucket-specific policies">
                Select any bucket to configure a guided override policy.
              </EmptyState>
            ) : filteredOverrides.length === 0 ? (
              <NoMatch onClear={() => setOverrideQuery("")}>No bucket policies match.</NoMatch>
            ) : (
              <>
                <ul aria-label="Bucket policy overrides" className="divide-y md:hidden">
                  {overrideRows.map((a) => (
                    <li key={a.id} className="space-y-1.5 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-medium">{a.bucket}</span>
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <StatusDot tone={a.spec.defaultDeny ? "ok" : "warn"} />
                          <span>{a.spec.defaultDeny ? "Default deny" : "Default allow"}</span>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="font-mono tabular-nums">{a.spec.rules.length} rule{a.spec.rules.length === 1 ? "" : "s"}</span>
                        <span>· {a.notAfter ? fdate(a.notAfter) : "No expiry"}</span>
                        {a.spec.requireJitDekWrap && <Badge variant="secondary" className={softBadge}>JIT DEK</Badge>}
                        {(a.spec.canaryBucket || a.spec.canaryPrefixes.length > 0) && (
                          <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>
                        )}
                        {a.spec.residencyTaints.length > 0 && (
                          <Badge variant="outline" className={toneBadge.muted}>Residency</Badge>
                        )}
                      </div>
                      {canOperate && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-11"
                          onClick={() => setPolicyTarget({ bucketName: a.bucket, existing: a })}
                        >
                          Edit policy
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Bucket</TableHead>
                      <TableHead className={tableHead}>Posture</TableHead>
                      <TableHead className={tableHead}>Rules</TableHead>
                      <TableHead className={tableHead}>Protections</TableHead>
                      <TableHead className={tableHead}>Expiry</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableRows animateKey={`${realmId}|overrides|${overridePager.page}|${overridePager.size}`}>
                    {overrideRows.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className={cn(tableCell, "font-medium")}>{a.bucket}</TableCell>
                        <TableCell className={tableCell}>
                          <span className="inline-flex items-center gap-2">
                            <StatusDot tone={a.spec.defaultDeny ? "ok" : "warn"} />
                            <span>{a.spec.defaultDeny ? "Default deny" : "Default allow"}</span>
                          </span>
                        </TableCell>
                        <TableCell className={cn(tableCell, "font-mono tabular-nums")}>{a.spec.rules.length}</TableCell>
                        <TableCell className={tableCell}>
                          <div className="flex flex-wrap gap-1.5">
                            {a.spec.requireJitDekWrap && <Badge variant="secondary" className={softBadge}>JIT DEK</Badge>}
                            {(a.spec.canaryBucket || a.spec.canaryPrefixes.length > 0) && (
                              <Badge variant="outline" className={toneBadge.bad}>Canary</Badge>
                            )}
                            {a.spec.residencyTaints.length > 0 && (
                              <Badge variant="outline" className={toneBadge.muted}>Residency</Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className={tableCell}>{a.notAfter ? fdate(a.notAfter) : "No expiry"}</TableCell>
                        <TableCell className={cn(tableCell, "text-right")}>
                          {canOperate && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setPolicyTarget({ bucketName: a.bucket, existing: a })}
                            >
                              Edit policy
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableRows>
                </Table>
                <DataPager pager={overridePager} />
              </>
            )}
          </Card>

          <ActiveFreezesPanel
            realmId={realmId}
            freezes={freezeList}
            pending={freezes.isPending}
            error={freezes.error}
            refetchAll={() => freezes.refetch()}
            refresh={bucketRefresh}
            realmLabel={realmLabel}
            onLift={setLifting}
            onApplyFreeze={canOperate ? () => setFreezeTarget({}) : undefined}
            title="Holds and suspect freezes"
            meta="Includes realm-wide suspect freezes and whole-bucket WORM locks."
          />
        </div>
      )}

      {registerOpen && realmId && (
        <RegisterBucketWizard
          realmId={realmId}
          initialName={registerInitialName}
          savedKeyNode={
            (cluster.data?.nodes ?? []).find(
              (n) => n.realmId === realmId && n.status === "active" && n.hasSavedS3Credentials
            ) ?? null
          }
          storageNodeCount={(cluster.data?.nodes ?? []).filter((n) => n.realmId === realmId).length}
          hasRealmDefaultAcl={Boolean(defaultAcl)}
          onClose={() => {
            setRegisterOpen(false)
            setRegisterInitialName("")
          }}
          onCreated={(b) => {
            setRegisterOpen(false)
            setRegisterInitialName("")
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
        nodes={cluster.data?.nodes ?? []}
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
          freezes={selectedFreezes}
          canOperate={canOperate}
          canDecoy={g.can.dataDecoy}
          metadataLoaded={acls.isSuccess && freezes.isSuccess}
          onClose={() => setSelectedName(null)}
          onBrowse={() => {
            setSelectedName(null)
            set({ tab: "explorer", bucket: selectedBucket.name })
            toPageTop()
          }}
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

function RemoveAclDialog({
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

function BucketSheet({
  realmId,
  bucket,
  acl,
  freezes,
  canOperate,
  canDecoy,
  metadataLoaded,
  onClose,
  onBrowse,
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
  freezes: ApiDataFreeze[]
  canOperate: boolean
  canDecoy: boolean
  metadataLoaded: boolean
  onClose: () => void
  onBrowse: () => void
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

                <div className="flex flex-wrap gap-2">
                  <Button onClick={onBrowse}>
                    <FolderOpenIcon data-icon="inline-start" />
                    Browse objects
                  </Button>
                  <Button variant="outline" onClick={onConnectS3}>
                    <PlugIcon data-icon="inline-start" />
                    Connect S3 client
                  </Button>
                  <Button variant="outline" onClick={onSimulate}>
                    <PlayIcon data-icon="inline-start" />
                    Test access
                  </Button>
                  {canOperate && (
                    <Button variant="outline" onClick={onApplyFreeze}>
                      <LockIcon data-icon="inline-start" />
                      Lock or freeze
                    </Button>
                  )}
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
                        {acl.spec.rules.map((r, i) => (
                          <div key={`${r.id}-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                            <span className="flex items-center gap-2">
                              <StatusDot tone={r.action === "allow" ? "ok" : "bad"} />
                              <span className="font-mono font-medium">{r.id}</span>
                              <span className="text-muted-foreground">
                                {r.peerKind === "any"
                                  ? "Any node"
                                  : r.peerKind === "id"
                                    ? `Node ${short(r.peerId ?? "")}`
                                    : r.peerKind === "realm"
                                      ? "Realm"
                                      : r.taint
                                        ? `Compartment ${r.taint}`
                                        : "Compartment (redacted)"}
                                {r.keyPrefix ? ` · ${r.keyPrefix}` : ""}
                              </span>
                            </span>
                            <span className="font-mono text-muted-foreground">{r.ops.join(", ")}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {canOperate && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    {isOwnAcl && acl ? (
                      <Button variant="destructive" size="sm" onClick={() => onRemovePolicy(acl)}>
                        Remove ACL
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button onClick={onEditPolicy}>
                      <PencilIcon data-icon="inline-start" />
                      {isOwnAcl ? "Edit policy wizard" : "Set up policy wizard"}
                    </Button>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="freezes" className="mt-0 flex flex-col gap-4">
                {canOperate && (
                  <div className="flex justify-end">
                    <Button size="sm" onClick={onApplyFreeze}>
                      <LockIcon data-icon="inline-start" />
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
                                <ShieldOffIcon data-icon="inline-start" />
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

function SimulateAccessDialog({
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
    const callerRealmAnchor = callerNode
      ? (g.realms.find((r) => r.id === callerNode.realm)?.anchorRealmId ?? "")
      : ""
    sim.mutate(
      {
        bucket: effectiveBucket,
        callerAnchorId: trimmedCaller,
        callerRealmPath: callerRealmAnchor ? [callerRealmAnchor] : [],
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
