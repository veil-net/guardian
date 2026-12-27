"use client"

import * as React from "react"
import {
  LockIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldOffIcon,
  Trash2Icon,
} from "lucide-react"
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
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  dataPanel,
  dataPanelBody,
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
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { dataRealmLabel, LiftFreezeDialog } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import {
  useCreateDataAcl,
  useCreateDataBucket,
  useCreateDataFreeze,
  useDataAcls,
  useDataBuckets,
  useDataFreezes,
  useDeleteDataAcl,
  useDeleteDataBucket,
  useSimulateDataAcl,
  useUpdateDataAcl,
  useUpdateDataBucket,
} from "@/hooks/use-data"
import {
  cliCreateBucket,
  cliRotateBucketKey,
  DATA_FREEZE_TTL_PRESETS,
  DATA_OP_LABELS,
  DATA_OPS,
  isIndefiniteFreeze,
  validateBucketName,
  type ApiDataAcl,
  type ApiDataAclPeerKind,
  type ApiDataAclRule,
  type ApiDataAclSpec,
  type ApiDataBucket,
  type ApiDataFreeze,
  type ApiDataOpKind,
  type ApiDataSimulationResult,
} from "@/lib/guardian/data"
import { ftime, short } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

type FilterKind = "all" | "protected" | "unprotected" | "locked" | "canary"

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

  const filtered = React.useMemo(() => {
    const q = params.q.trim().toLowerCase()
    return (buckets.data ?? []).filter((b) => {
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
  }, [buckets.data, params.filter, params.q])

  const selectedBucket = (buckets.data ?? []).find((b) => b.name === selectedName) ?? null
  const selectedAcl = React.useMemo(() => {
    if (!selectedBucket) return null
    const all = acls.data ?? []
    const exact = all.find((a) => a.bucket === selectedBucket.name)
    if (exact) return exact
    return all.find((a) => a.bucket === "" && a.status === "active") ?? null
  }, [acls.data, selectedBucket])
  const selectedFreezes = selectedBucket
    ? (freezes.data ?? []).filter((f) => !f.bucket || f.bucket === selectedBucket.name)
    : []

  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)
  const { pageRows, pager } = usePager(filtered, 20, `${realmId}|${params.filter}|${params.q}`)
  const hasFilters = Boolean(params.q.trim()) || params.filter !== "all"
  const bucketRefresh = {
    lastUpdated: () => buckets.dataUpdatedAt,
    pending: buckets.isFetching || acls.isFetching || freezes.isFetching,
    refresh: async () => {
      await Promise.all([buckets.refetch(), acls.refetch(), freezes.refetch()])
    },
  }

  return (
    <Page className="flex-1">
      <PageHeader
        title="Buckets"
        description={
          realmId
            ? `Buckets, ACL policies, and WORM holds in ${realmLabel(realmId)}.`
            : "Select a realm to manage buckets and ACL policies."
        }
        scope={<RealmScope place="page" />}
      >
        <Button
          variant="outline"
          onClick={() => {
            void buckets.refetch()
            void acls.refetch()
            void freezes.refetch()
          }}
          disabled={buckets.isFetching}
        >
          <RefreshCwIcon data-icon="inline-start" className={cn(buckets.isFetching && "animate-spin")} />
          Refresh
        </Button>
        {g.can.dataRead && realmId && (
          <Button variant="outline" onClick={() => setSimulateOpen(true)}>
            <PlayIcon data-icon="inline-start" />
            Test bucket access
          </Button>
        )}
        {canOperate && (
          <Button onClick={() => setRegisterOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            Register bucket
          </Button>
        )}
      </PageHeader>

      <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
        <DataToolbar>
          <TableSearch
            value={params.q}
            onChange={(q) => set({ q })}
            placeholder="Bucket name or description"
            label="Search buckets"
          />
          <Segmented
            label="Filter buckets"
            value={params.filter}
            onValueChange={(v) => set({ filter: v as FilterKind })}
            items={[
              { value: "all", label: "All" },
              { value: "protected", label: "Protected" },
              { value: "unprotected", label: "Unprotected" },
              { value: "locked", label: "Locked" },
              { value: "canary", label: "Canary" },
            ]}
          />
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={() => set({ q: "", filter: "all" })}>
              Clear filters
            </Button>
          )}
          <TableRefresh refresh={bucketRefresh} label="Refresh buckets" />
        </DataToolbar>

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
                    className="flex min-h-14 w-full flex-col gap-1 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                  >
                    <span className="font-medium">
                      <span className="sr-only">Open </span>
                      {b.name}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {b.ops24h} ops · {b.refused24h} refused · epoch {b.lastKeyEpoch}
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
              <TableBody>
                {pageRows.map((b) => (
                  <TableRow
                    key={b.id}
                    {...rowOpenProps(() => setSelectedName(b.name))}
                  >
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
                        <span className="inline-flex items-center gap-2 text-muted-foreground"><StatusDot tone="muted" /><span>No ACL</span></span>
                      ) : b.aclDefaultDeny ? (
                        <span className="inline-flex items-center gap-2"><StatusDot tone="ok" /><span>Default deny</span></span>
                      ) : (
                        <span className="inline-flex items-center gap-2"><StatusDot tone="warn" /><span>Default allow</span></span>
                      )}
                    </TableCell>
                    <TableCell className={tableCell}>
                      <div className="flex flex-wrap gap-1.5">
                        {b.wormLocked && (
                          <Badge variant="outline" className={toneBadge.ok}>
                            WORM
                          </Badge>
                        )}
                        {b.activeFreezes > 0 && !b.wormLocked && (
                          <Badge variant="outline" className={toneBadge.warn}>
                            {b.activeFreezes} freeze{b.activeFreezes === 1 ? "" : "s"}
                          </Badge>
                        )}
                        {b.canaryEnabled && (
                          <Badge variant="outline" className={toneBadge.bad}>
                            Canary
                          </Badge>
                        )}
                        {!b.wormLocked && b.activeFreezes === 0 && !b.canaryEnabled && (
                          <span className="text-muted-foreground text-xs">—</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right tabular-nums")}>
                      {b.lastKeyEpoch}
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right tabular-nums")}>
                      {b.ops24h}
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right tabular-nums")}>
                      {b.refused24h}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
        </div>
        <DataPager pager={pager} />
      </Card>

      {registerOpen && realmId && (
        <RegisterBucketDialog
          realmId={realmId}
          onClose={() => setRegisterOpen(false)}
          onCreated={(b) => {
            setRegisterOpen(false)
            setSelectedName(b.name)
          }}
        />
      )}

      {simulateOpen && realmId && (
        <SimulateAccessDialog
          realmId={realmId}
          buckets={buckets.data ?? []}
          initialBucket={selectedBucket?.name ?? buckets.data?.[0]?.name ?? ""}
          onClose={() => setSimulateOpen(false)}
        />
      )}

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
          allBuckets={buckets.data ?? []}
          onClose={() => setSelectedName(null)}
          onSimulate={() => setSimulateOpen(true)}
        />
      )}
    </Page>
  )
}

function RegisterBucketDialog({
  realmId,
  onClose,
  onCreated,
}: {
  realmId: string
  onClose: () => void
  onCreated: (b: ApiDataBucket) => void
}) {
  const g = useConsole()
  const create = useCreateDataBucket(realmId)
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [resilienceNote, setResilienceNote] = React.useState("")
  const [localError, setLocalError] = React.useState<string | null>(null)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    const err = validateBucketName(trimmed)
    if (err) {
      setLocalError(err)
      return
    }
    setLocalError(null)
    create.mutate(
      {
        name: trimmed,
        description: description.trim() || undefined,
        resilienceNote: resilienceNote.trim() || undefined,
      },
      {
        onSuccess: (created) => {
          g.flash(`Registered bucket ${created.name}`)
          onCreated(created)
        },
      }
    )
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Register bucket</DialogTitle>
          <DialogDescription>
            Records bucket metadata in Guardian. Run the CLI command on a storage node to create the physical bucket.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="bucket-name">Bucket name</FieldLabel>
            <Input
              id="bucket-name"
              placeholder="e.g. mission-archives"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="bucket-desc">Description</FieldLabel>
            <Input
              id="bucket-desc"
              placeholder="Purpose or owner notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="bucket-resilience">Resilience note</FieldLabel>
            <Input
              id="bucket-resilience"
              placeholder="e.g. RS(2,1) across site-a and site-b"
              value={resilienceNote}
              onChange={(e) => setResilienceNote(e.target.value)}
            />
          </Field>
          {(localError || create.error) && (
            <p role="alert" className="text-destructive text-sm">
              {localError ?? create.error?.message}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              Register bucket
            </Button>
          </DialogFooter>
        </form>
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
  allBuckets,
  onClose,
  onSimulate,
}: {
  realmId: string
  bucket: ApiDataBucket
  acl: ApiDataAcl | null
  freezes: ApiDataFreeze[]
  canOperate: boolean
  canDecoy: boolean
  metadataLoaded: boolean
  allBuckets: ApiDataBucket[]
  onClose: () => void
  onSimulate: () => void
}) {
  const g = useConsole()
  const update = useUpdateDataBucket(realmId)
  const del = useDeleteDataBucket(realmId)
  const [editing, setEditing] = React.useState(false)
  const [desc, setDesc] = React.useState(bucket.description ?? "")
  const [resNote, setResNote] = React.useState(bucket.resilienceNote ?? "")
  const [confirmDelete, setConfirmDelete] = React.useState(false)
  const [lockOpen, setLockOpen] = React.useState(false)
  const [lifting, setLifting] = React.useState<ApiDataFreeze | null>(null)


  const canDelete =
    canOperate &&
    metadataLoaded &&
    (!acl || acl.bucket === "" || acl.status !== "active") &&
    !freezes.some((f) => f.bucket === bucket.name)

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span>{bucket.name}</span>
            {bucket.wormLocked && (
              <Badge variant="outline" className={toneBadge.ok}>
                WORM
              </Badge>
            )}
            {bucket.canaryEnabled && (
              <Badge variant="outline" className={toneBadge.bad}>
                Canary
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription>
            {bucket.description || "Encrypted object storage bucket"}
          </SheetDescription>
        </SheetHeader>

        <Tabs defaultValue="overview" className="px-4 pb-6">
          <TabsList className="mb-4">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="acl">Access rules</TabsTrigger>
            <TabsTrigger value="freezes">Locks &amp; freezes ({freezes.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="flex flex-col gap-5 text-sm">
            {editing ? (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  update.mutate(
                    {
                      bucketId: bucket.id,
                      body: {
                        description: desc.trim(),
                        resilienceNote: resNote.trim(),
                      },
                    },
                    {
                      onSuccess: () => {
                        setEditing(false)
                        g.flash("Bucket details updated")
                      },
                    }
                  )
                }}
              >
                <Field>
                  <FieldLabel htmlFor="edit-desc">Description</FieldLabel>
                  <Input id="edit-desc" value={desc} onChange={(e) => setDesc(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="edit-res">Resilience note</FieldLabel>
                  <Input id="edit-res" value={resNote} onChange={(e) => setResNote(e.target.value)} />
                </Field>
                {update.error && <p className="text-destructive text-sm">{update.error.message}</p>}
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={update.isPending}>
                    Save
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <dl className="grid grid-cols-[7.5rem_1fr] gap-y-2.5">
                <dt className="text-muted-foreground">Key epoch</dt>
                <dd className="tabular-nums">{bucket.lastKeyEpoch}</dd>
                <dt className="text-muted-foreground">Resilience</dt>
                <dd>{bucket.resilienceNote ?? "—"}</dd>
                <dt className="text-muted-foreground">Ops (24h)</dt>
                <dd className="tabular-nums">
                  {bucket.ops24h} ({bucket.refused24h} refused)
                </dd>
                <dt className="text-muted-foreground">ACL posture</dt>
                <dd>{!bucket.hasAcl ? "No ACL" : bucket.aclDefaultDeny ? "Default deny" : "Default allow"}</dd>
              </dl>
            )}

            <div className="flex flex-wrap gap-2">
              {canOperate && !editing && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDesc(bucket.description ?? "")
                    setResNote(bucket.resilienceNote ?? "")
                    setEditing(true)
                  }}
                >
                  <PencilIcon data-icon="inline-start" />
                  Edit details
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={onSimulate}>
                <PlayIcon data-icon="inline-start" />
                Test bucket access
              </Button>
              {canOperate && (
                <Button variant="outline" size="sm" onClick={() => setLockOpen(true)}>
                  <LockIcon data-icon="inline-start" />
                  Lock or freeze
                </Button>
              )}
              {canOperate && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!canDelete}
                  onClick={() => setConfirmDelete(true)}
                  title={!canDelete ? "Remove ACL and active freezes first" : undefined}
                >
                  <Trash2Icon data-icon="inline-start" />
                  Delete
                </Button>
              )}
            </div>

            <div className="flex flex-col gap-2.5 border-t pt-4">
              <h3 className="font-medium">Local host commands</h3>
              <p className="text-muted-foreground text-xs">
                Bucket creation and key rotation run locally on a storage node via Conflux CLI. Guardian never holds S3 credentials or DEKs.
              </p>
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                <span className="truncate">{cliCreateBucket(bucket.name)}</span>
                <CopyButton value={cliCreateBucket(bucket.name)} label="Copy create-bucket command" />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                <span className="truncate">{cliRotateBucketKey(bucket.name)}</span>
                <CopyButton value={cliRotateBucketKey(bucket.name)} label="Copy rotate-key command" />
              </div>
            </div>
          </TabsContent>

          <TabsContent value="acl">
            <AclEditor
              key={`${bucket.name}-${acl?.id ?? "none"}-${acl?.updatedAt ?? ""}`}
              realmId={realmId}
              bucketName={bucket.name}
              acl={acl}
              canOperate={canOperate}
            />
          </TabsContent>

          <TabsContent value="freezes" className="flex flex-col gap-4 text-sm">
            {canOperate && (
              <div className="flex justify-end">
                <Button size="sm" onClick={() => setLockOpen(true)}>
                  <LockIcon data-icon="inline-start" />
                  Lock or freeze bucket
                </Button>
              </div>
            )}
            {freezes.length === 0 ? (
              <EmptyState title="No active holds or freezes">
                Use a whole-bucket WORM hold for immutable retention or a bounded freeze to contain a suspect caller.
              </EmptyState>
            ) : (
              <div className="flex flex-col divide-y border-t border-b">
                {freezes.map((f) => {
                  const canLift = canOperate && (!f.decoyBucket || canDecoy)
                  return (
                    <div key={f.id} className="flex flex-col gap-1.5 py-3">
                      <div className="flex items-center justify-between gap-2">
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
                          {!f.bucket && (
                            <Badge variant="outline">All buckets</Badge>
                          )}
                          <span className="text-muted-foreground text-xs">
                            {isIndefiniteFreeze(f) ? "Indefinite hold" : `Expires ${ftime(f.notAfter!)}`}
                          </span>
                        </div>
                        {canLift && (
                          <Button variant="outline" size="sm" onClick={() => setLifting(f)}>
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
        </Tabs>

        {lockOpen && (
          <LockBucketDialog
            realmId={realmId}
            bucketName={bucket.name}
            canDecoy={canDecoy}
            allBuckets={allBuckets}
            onClose={() => setLockOpen(false)}
          />
        )}

        <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete bucket {bucket.name}?</DialogTitle>
              <DialogDescription>
                Removes the metadata record from Guardian. Physical shards on storage nodes are untouched.
              </DialogDescription>
            </DialogHeader>
            {del.error && <p role="alert" className="text-destructive text-sm">{del.error.message}</p>}
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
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

        {lifting && (
          <LiftFreezeDialog
            freeze={lifting}
            onClose={() => setLifting(null)}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function AclEditor({
  realmId,
  bucketName,
  acl,
  canOperate,
}: {
  realmId: string
  bucketName: string
  acl: ApiDataAcl | null
  canOperate: boolean
}) {
  const g = useConsole()
  const create = useCreateDataAcl(realmId)
  const update = useUpdateDataAcl(realmId)
  const remove = useDeleteDataAcl(realmId)

  const isOwnAcl = Boolean(acl && acl.bucket === bucketName)
  const isInherited = Boolean(acl && acl.bucket === "")
  const isPaused = Boolean(isOwnAcl && acl?.status === "paused")
  const canEdit = canOperate && !isPaused

  const defaultAclId = `acl-${bucketName}`.slice(0, 64)
  const initial: ApiDataAclSpec = acl?.spec
    ? {
        ...acl.spec,
        id: isInherited ? defaultAclId : acl.spec.id,
        bucket: bucketName,
      }
    : {
        id: defaultAclId,
        bucket: bucketName,
        defaultDeny: true,
        rules: [],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      }

  const [spec, setSpec] = React.useState<ApiDataAclSpec>(initial)
  const [canaryText, setCanaryText] = React.useState(initial.canaryPrefixes.join(", "))
  const [taintsText, setTaintsText] = React.useState(initial.residencyTaints.join(", "))
  const [realmsText, setRealmsText] = React.useState(initial.residencyRealms.join(", "))


  const addRule = () => {
    setSpec((prev) => {
      const used = new Set(prev.rules.map((r) => r.id))
      let n = 1
      while (used.has(`rule-${n}`)) n++
      return {
      ...prev,
      rules: [
        ...prev.rules,
        {
          id: `rule-${n}`,
          action: "allow",
          peerKind: "realm",
          realmId: g.realms.find((r) => r.id === realmId)?.anchorRealmId ?? "",
          ops: ["get", "list"],
          priority: 100,
        },
      ],
    }
    })
  }

  const updateRule = (idx: number, patch: Partial<ApiDataAclRule>) => {
    setSpec((prev) => ({
      ...prev,
      rules: prev.rules.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    }))
  }

  const removeRule = (idx: number) => {
    setSpec((prev) => ({
      ...prev,
      rules: prev.rules.filter((_, i) => i !== idx),
    }))
  }

  const save = () => {
    const sanitizedRules: ApiDataAclRule[] = spec.rules.map((r) => {
      const base: ApiDataAclRule = {
        id: r.id,
        action: r.action,
        peerKind: r.peerKind,
        ops: r.ops,
        priority: r.priority,
      }
      if (r.keyPrefix) base.keyPrefix = r.keyPrefix
      if (r.peerKind === "id" && r.peerId !== undefined) base.peerId = r.peerId
      if (r.peerKind === "realm" && r.realmId !== undefined) base.realmId = r.realmId
      if (r.peerKind === "taint" && r.taint !== undefined) base.taint = r.taint
      return base
    })
    const payload: ApiDataAclSpec = {
      ...spec,
      bucket: bucketName,
      rules: sanitizedRules,
      canaryPrefixes: canaryText.split(",").map((s) => s.trim()).filter(Boolean),
      residencyTaints: taintsText.split(",").map((s) => s.trim()).filter(Boolean),
      residencyRealms: realmsText.split(",").map((s) => s.trim()).filter(Boolean),
    }
    if (isOwnAcl && acl) {
      update.mutate(
        { aclId: acl.id, body: { name: `${bucketName} ACL`, spec: payload } },
        { onSuccess: () => g.flash(`Updated ACL for ${bucketName}`) }
      )
    } else {
      create.mutate(
        { name: `${bucketName} ACL`, spec: payload },
        { onSuccess: () => g.flash(`Published ACL for ${bucketName}`) }
      )
    }
  }

  const err = create.error ?? update.error ?? remove.error

  return (
    <div className="flex flex-col gap-4 text-sm">
      {isInherited && (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Inheriting the realm default ACL. Publishing below creates a bucket-specific override for {bucketName}.
        </p>
      )}
      {isPaused && (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          This ACL is paused and cannot be edited until resumed or removed.
        </p>
      )}
      {acl?.taintsRedacted && (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Compartment (taint) selectors are redacted for read-only accounts.
        </p>
      )}

      <div className="flex flex-col gap-3">
        <label className="flex items-center gap-2">
          <Checkbox
            checked={spec.defaultDeny}
            disabled={!canEdit}
            onCheckedChange={(v) => setSpec((p) => ({ ...p, defaultDeny: v === true }))}
          />
          <span>Default deny (deny operations not matched by an allow rule)</span>
        </label>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={spec.requireJitDekWrap}
            disabled={!canEdit}
            onCheckedChange={(v) => setSpec((p) => ({ ...p, requireJitDekWrap: v === true }))}
          />
          <span>Require active temporary access (JIT) grant for DEK wrap</span>
        </label>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={spec.canaryBucket}
            disabled={!canEdit}
            onCheckedChange={(v) => setSpec((p) => ({ ...p, canaryBucket: v === true }))}
          />
          <span>Treat entire bucket as a canary trap</span>
        </label>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="acl-canary">Canary prefixes</FieldLabel>
          <Input
            id="acl-canary"
            disabled={!canEdit}
            placeholder="canary/, traps/"
            value={canaryText}
            onChange={(e) => setCanaryText(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="acl-realms">Residency realm IDs</FieldLabel>
          <Input
            id="acl-realms"
            disabled={!canEdit}
            placeholder="Comma-separated realm IDs"
            value={realmsText}
            onChange={(e) => setRealmsText(e.target.value)}
          />
        </Field>
        {canEdit && (
          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="acl-taints">Residency compartments (taints)</FieldLabel>
            <Input
              id="acl-taints"
              placeholder="e.g. office, restricted"
              value={taintsText}
              onChange={(e) => setTaintsText(e.target.value)}
            />
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="acl-ops-sec">Max ops/sec (0 = unlimited)</FieldLabel>
          <Input
            id="acl-ops-sec"
            type="number"
            min={0}
            disabled={!canEdit}
            value={spec.opsPerSec}
            onChange={(e) => setSpec((p) => ({ ...p, opsPerSec: Number(e.target.value) || 0 }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="acl-streams">Max concurrent streams</FieldLabel>
          <Input
            id="acl-streams"
            type="number"
            min={0}
            disabled={!canEdit}
            value={spec.maxConcurrentStreams}
            onChange={(e) =>
              setSpec((p) => ({ ...p, maxConcurrentStreams: Number(e.target.value) || 0 }))
            }
          />
        </Field>
      </div>

      <div className="flex flex-col gap-3 border-t pt-4">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">Access rules ({spec.rules.length})</h3>
          {canEdit && (
            <Button type="button" variant="outline" size="sm" onClick={addRule}>
              <PlusIcon data-icon="inline-start" />
              Add rule
            </Button>
          )}
        </div>
        {spec.rules.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No explicit rules configured. Access falls back to the default posture above.
          </p>
        ) : (
          <div className="flex flex-col divide-y border-t border-b">
            {spec.rules.map((r, idx) => (
              <div key={`${r.id}-${idx}`} className="flex flex-col gap-2.5 py-3">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Input
                    aria-label={`Rule ${idx + 1} ID`}
                    disabled={!canEdit}
                    value={r.id}
                    onChange={(e) => updateRule(idx, { id: e.target.value })}
                    placeholder="rule-id"
                    className="h-8 font-mono text-xs"
                  />
                  <NativeSelect
                    aria-label={`Rule ${idx + 1} action`}
                    disabled={!canEdit}
                    value={r.action}
                    onChange={(e) => updateRule(idx, { action: e.target.value as "allow" | "deny" })}
                    className="h-8"
                  >
                    <NativeSelectOption value="allow">Allow</NativeSelectOption>
                    <NativeSelectOption value="deny">Deny</NativeSelectOption>
                  </NativeSelect>
                  <NativeSelect
                    aria-label={`Rule ${idx + 1} subject`}
                    disabled={!canEdit}
                    value={r.peerKind}
                    onChange={(e) => {
                      const next = e.target.value as ApiDataAclPeerKind
                      if (next === "any") {
                        updateRule(idx, {
                          peerKind: "any",
                          peerId: undefined,
                          realmId: undefined,
                          taint: undefined,
                        })
                      } else if (next === "id") {
                        updateRule(idx, {
                          peerKind: "id",
                          peerId: "",
                          realmId: undefined,
                          taint: undefined,
                        })
                      } else if (next === "realm") {
                        updateRule(idx, {
                          peerKind: "realm",
                          peerId: undefined,
                          realmId: g.realms.find((x) => x.id === realmId)?.anchorRealmId ?? "",
                          taint: undefined,
                        })
                      } else {
                        updateRule(idx, {
                          peerKind: "taint",
                          peerId: undefined,
                          realmId: undefined,
                          taint: "",
                        })
                      }
                    }}
                    className="h-8"
                  >
                    <NativeSelectOption value="any">Any node</NativeSelectOption>
                    <NativeSelectOption value="id">Node ID</NativeSelectOption>
                    <NativeSelectOption value="realm">Realm</NativeSelectOption>
                    <NativeSelectOption value="taint">Compartment (taint)</NativeSelectOption>
                  </NativeSelect>
                  <Input
                    aria-label={`Rule ${idx + 1} priority`}
                    type="number"
                    disabled={!canEdit}
                    value={r.priority}
                    onChange={(e) => updateRule(idx, { priority: Number(e.target.value) || 0 })}
                    placeholder="Priority"
                    className="h-8 tabular-nums"
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {r.peerKind === "id" && (
                    <Input
                      aria-label={`Rule ${idx + 1} peer Anchor ID`}
                      disabled={!canEdit}
                      value={r.peerId ?? ""}
                      onChange={(e) => updateRule(idx, { peerId: e.target.value })}
                      placeholder="Anchor ID"
                      className="h-8 font-mono text-xs"
                    />
                  )}
                  {r.peerKind === "realm" && (
                    <Input
                      aria-label={`Rule ${idx + 1} realm ID`}
                      disabled={!canEdit}
                      value={r.realmId ?? ""}
                      onChange={(e) => updateRule(idx, { realmId: e.target.value })}
                      placeholder="Realm ID"
                      className="h-8 font-mono text-xs"
                    />
                  )}
                  {r.peerKind === "taint" && (
                    <Input
                      aria-label={`Rule ${idx + 1} compartment taint`}
                      disabled={!canEdit}
                      value={r.taint ?? ""}
                      onChange={(e) => updateRule(idx, { taint: e.target.value })}
                      placeholder={acl?.taintsRedacted ? "Redacted" : "Compartment taint"}
                      className="h-8 font-mono text-xs"
                    />
                  )}
                  <Input
                    aria-label={`Rule ${idx + 1} key prefix`}
                    disabled={!canEdit}
                    value={r.keyPrefix ?? ""}
                    onChange={(e) => updateRule(idx, { keyPrefix: e.target.value })}
                    placeholder="Key prefix (optional)"
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-3 text-xs">
                    {DATA_OPS.map((op) => {
                      const checked = r.ops.includes(op)
                      return (
                        <label key={op} className="flex items-center gap-1.5">
                          <Checkbox
                            checked={checked}
                            disabled={!canEdit}
                            onCheckedChange={(v) => {
                              const nextOps =
                                v === true
                                  ? ([...new Set([...r.ops, op])] as ApiDataOpKind[])
                                  : r.ops.filter((x) => x !== op)
                              updateRule(idx, { ops: nextOps })
                            }}
                          />
                          <span>{DATA_OP_LABELS[op]}</span>
                        </label>
                      )
                    })}
                  </div>
                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeRule(idx)}
                      aria-label={`Remove rule ${idx + 1}`}
                    >
                      <Trash2Icon className="size-4 text-muted-foreground" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {err && (
        <p role="alert" className="text-destructive text-sm">
          {err.message}
        </p>
      )}

      {canOperate && (
        <div className="flex flex-wrap justify-between gap-2 pt-2">
          {isOwnAcl && acl ? (
            <Button
              type="button"
              variant="outline"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(acl.id, { onSuccess: () => g.flash(`Removed ACL for ${bucketName}`) })
              }
            >
              Remove ACL
            </Button>
          ) : (
            <span />
          )}
          <Button type="button" onClick={save} disabled={!canEdit || create.isPending || update.isPending}>
            {isOwnAcl ? "Save ACL policy" : "Publish ACL policy"}
          </Button>
        </div>
      )}
    </div>
  )
}

function LockBucketDialog({
  realmId,
  bucketName,
  canDecoy,
  allBuckets,
  onClose,
}: {
  realmId: string
  bucketName: string
  canDecoy: boolean
  allBuckets: ApiDataBucket[]
  onClose: () => void
}) {
  const g = useConsole()
  const create = useCreateDataFreeze(realmId)
  const [mode, setMode] = React.useState<"worm" | "suspect">("worm")
  const [indefinite, setIndefinite] = React.useState(true)
  const [ttlMinutes, setTtlMinutes] = React.useState<number>(1440)
  const [suspect, setSuspect] = React.useState("")
  const [decoyBucket, setDecoyBucket] = React.useState("")
  const [reason, setReason] = React.useState("")
  const [confirmName, setConfirmName] = React.useState("")
  const [localError, setLocalError] = React.useState<string | null>(null)

  const realmNodes = g.nodes.filter((n) => n.realm === realmId && n.status === "active")
  const decoyOptions = allBuckets.filter((b) => b.name !== bucketName)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!reason.trim()) {
      setLocalError("Enter a reason for this lock or freeze.")
      return
    }
    if (mode === "worm" && confirmName.trim() !== bucketName) {
      setLocalError(`Type "${bucketName}" to confirm the whole-bucket WORM hold.`)
      return
    }
    if (mode === "suspect" && !suspect.trim()) {
      setLocalError("Select or enter the suspect caller Anchor ID.")
      return
    }
    setLocalError(null)
    const notAfter =
      mode === "worm" && indefinite
        ? null
        : new Date(Date.now() + ttlMinutes * 60_000).toISOString()
    create.mutate(
      {
        bucket: bucketName,
        suspect: mode === "suspect" ? suspect.trim() : "",
        decoyBucket: mode === "suspect" && canDecoy ? decoyBucket.trim() : "",
        reason: reason.trim(),
        notAfter,
      },
      {
        onSuccess: () => {
          g.flash(mode === "worm" ? `WORM hold applied to ${bucketName}` : `Suspect freeze applied on ${bucketName}`)
          onClose()
        },
      }
    )
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Lock or freeze {bucketName}</DialogTitle>
          <DialogDescription>
            Whole-bucket WORM holds block writes, deletes, and key admin operations. Suspect freezes isolate one caller and always require a bounded expiry.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Segmented
            label="Freeze mode"
            value={mode}
            onValueChange={(v) => setMode(v as "worm" | "suspect")}
            items={[
              { value: "worm", label: "Whole-bucket WORM" },
              { value: "suspect", label: "Suspect caller" },
            ]}
          />

          {mode === "suspect" && (
            <Field>
              <FieldLabel htmlFor="freeze-suspect">Suspect caller</FieldLabel>
              <Input
                id="freeze-suspect"
                list="freeze-suspect-nodes"
                placeholder="anchor1..."
                value={suspect}
                onChange={(e) => setSuspect(e.target.value)}
                className="font-mono text-xs"
              />
              <datalist id="freeze-suspect-nodes">
                {realmNodes.map((n) => (
                  <option key={n.id} value={n.anchor}>
                    {n.name}
                  </option>
                ))}
              </datalist>
            </Field>
          )}

          {mode === "worm" && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={indefinite} onCheckedChange={(v) => setIndefinite(v === true)} />
              <span>Indefinite hold (until manually lifted)</span>
            </label>
          )}

          {(mode === "suspect" || !indefinite) && (
            <Field>
              <FieldLabel htmlFor="freeze-ttl">Duration (max 7 days)</FieldLabel>
              <NativeSelect
                id="freeze-ttl"
                value={String(ttlMinutes)}
                onChange={(e) => setTtlMinutes(Number(e.target.value))}
              >
                {DATA_FREEZE_TTL_PRESETS.map((p) => (
                  <NativeSelectOption key={p.minutes} value={String(p.minutes)}>
                    {p.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}

          {mode === "suspect" && canDecoy && (
            <Field>
              <FieldLabel htmlFor="freeze-decoy">Decoy redirect bucket (optional, admin only)</FieldLabel>
              <NativeSelect
                id="freeze-decoy"
                value={decoyBucket}
                onChange={(e) => setDecoyBucket(e.target.value)}
              >
                <NativeSelectOption value="">None (block writes only)</NativeSelectOption>
                {decoyOptions.map((b) => (
                  <NativeSelectOption key={b.id} value={b.name}>
                    {b.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}

          <Field>
            <FieldLabel htmlFor="freeze-reason">Reason</FieldLabel>
            <Input
              id="freeze-reason"
              placeholder="Ticket or incident reference"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>

          {mode === "worm" && (
            <Field>
              <FieldLabel htmlFor="freeze-confirm">Type {bucketName} to confirm</FieldLabel>
              <Input
                id="freeze-confirm"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={bucketName}
              />
            </Field>
          )}

          {(localError || create.error) && (
            <p role="alert" className="text-destructive text-sm">
              {localError ?? create.error?.message}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {mode === "worm" ? "Apply WORM hold" : "Freeze caller"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function SimulateAccessDialog({
  realmId,
  buckets,
  initialBucket,
  onClose,
}: {
  realmId: string
  buckets: ApiDataBucket[]
  initialBucket: string
  onClose: () => void
}) {
  const g = useConsole()
  const sim = useSimulateDataAcl(realmId)
  const realmNodes = g.nodes.filter((n) => n.realm === realmId)
  const [bucket, setBucket] = React.useState(initialBucket)
  const effectiveBucket = bucket || initialBucket || buckets[0]?.name || ""
  const [callerAnchorId, setCallerAnchorId] = React.useState(realmNodes[0]?.anchor ?? "")
  const [op, setOp] = React.useState<ApiDataOpKind>("get")
  const [key, setKey] = React.useState("")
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
            Evaluates the realm&apos;s published ACLs and active freezes using the same precedence order as storage nodes.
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
            <Input
              id="sim-caller"
              list="sim-caller-nodes"
              value={callerAnchorId}
              onChange={(e) => setCallerAnchorId(e.target.value)}
              placeholder="anchor1..."
              className="font-mono text-xs"
            />
            <datalist id="sim-caller-nodes">
              {realmNodes.map((n) => (
                <option key={n.id} value={n.anchor}>
                  {n.name}
                </option>
              ))}
            </datalist>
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
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={callerQuarantined}
              onCheckedChange={(v) => setCallerQuarantined(v === true)}
            />
            <span>Simulate caller in soft quarantine</span>
          </label>

          {sim.error && (
            <p role="alert" className="text-destructive text-sm">
              {sim.error.message}
            </p>
          )}

          {result && (
            <div className="flex flex-col gap-1.5 rounded-md border bg-muted/40 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium">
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
                <span className="text-muted-foreground font-mono text-xs">{result.reason}</span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                {result.ruleId && <span>Rule: {result.ruleId}</span>}
                {result.grantId && <span>Grant: {result.grantId}</span>}
                {result.canaryHit && <span className="text-destructive font-medium">Canary triggered</span>}
                {result.requireJitDekWrap && <span>Requires JIT DEK wrap</span>}
              </div>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" disabled={sim.isPending || !effectiveBucket}>
              Run simulation
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
