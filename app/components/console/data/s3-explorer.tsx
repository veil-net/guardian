"use client"

import * as React from "react"
import Link from "next/link"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  KeyRoundIcon,
  PlugZapIcon,
  PlusIcon,
  Trash2Icon,
  UnplugIcon,
  UploadIcon,
} from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type Consequence } from "@/components/console/consequence-list"
import { CopyButton } from "@/components/console/copy-button"
import { ConnectNodeS3Dialog } from "@/components/console/data/connect-node-s3-dialog"
import { DataToolbar, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { EndSection } from "@/components/console/end-section"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import {
  Blocked,
  Callout,
  ConfirmConsequenceDialog,
  Eyebrow,
  FactList,
  linkText,
  Loading,
  PanelHeader,
  ReasonTooltip,
  rowOpenProps,
  RowOpenButton,
  scrollDialog,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { CopyCodeBlock, EligibleNodesChips } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
import {
  closeS3SessionKeepalive,
  dataS3DownloadHref,
  dataS3Keys,
  fetchS3ObjectsPage,
  useCloseS3Session,
  useCreateS3Bucket,
  useDeleteS3Bucket,
  useDeleteS3Object,
  useOpenS3Session,
  usePutS3Object,
  useS3Buckets,
  useS3ObjectHead,
  useS3Objects,
} from "@/hooks/use-data-s3"
import { useRefresh } from "@/hooks/use-refresh"
import {
  cliS3Export,
  formatBytes,
  MAX_USER_META_HEADERS,
  resolveS3Endpoint,
  validateS3MetaEntry,
  type ApiDataAcl,
  type ApiDataBucket,
  type ApiDataClusterNode,
  type ApiDataS3ObjectItem,
  type ApiDataS3ObjectList,
  type ApiDataS3Session,
} from "@/lib/guardian/data"
import { fdate, short } from "@/lib/guardian/format"
import {
  evaluateBucketResidency,
  INLINE_THRESHOLD_BYTES,
  type BucketResidencyEvaluation,
} from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"

const explorerTableBody = "flex min-w-0 flex-col"

/**
 * In-console VeilNet S3 browser backed by an on-demand userspace
 * `anchord` (`StartForward`) bridge. Supports ephemeral session keys and
 * optional AES-256-GCM sealed per-node S3 credentials.
 */
export function S3ExplorerPanel({
  realmId,
  nodes,
  clusterNodes,
  acls = [],
  aclsPending = false,
  aclsError = false,
  registeredBuckets,
  registeredBucketsPending = false,
  registeredBucketsError = false,
  initialNodeId,
  initialBucket,
  canWrite,
  onRegisterBucket,
}: {
  realmId: string
  nodes: ApiDataClusterNode[]
  clusterNodes?: ApiDataClusterNode[]
  acls?: ApiDataAcl[]
  aclsPending?: boolean
  aclsError?: boolean
  registeredBuckets: ApiDataBucket[]
  registeredBucketsPending?: boolean
  registeredBucketsError?: boolean
  initialNodeId?: string | null
  initialBucket?: string
  canWrite: boolean
  onRegisterBucket: (name: string) => void
}) {
  const g = useConsole()
  const [pickedNodeId, setPickedNodeId] = React.useState(initialNodeId ?? "")
  const [session, setSession] = React.useState<ApiDataS3Session | null>(null)
  const [bucket, setBucket] = React.useState(initialBucket ?? "")
  const [prefix, setPrefix] = React.useState("")
  const [search, setSearch] = React.useState("")
  const [connectOpen, setConnectOpen] = React.useState(false)
  const [uploadTarget, setUploadTarget] = React.useState<{
    sessionId: string
    bucket: string
    prefix: string
  } | null>(null)
  const [selectedObject, setSelectedObject] = React.useState<{
    sessionId: string
    bucket: string
    key: string
  } | null>(null)
  const [deletingObject, setDeletingObject] = React.useState<{
    sessionId: string
    bucket: string
    key: string
  } | null>(null)
  const [deletingBucketTarget, setDeletingBucketTarget] = React.useState<{
    sessionId: string
    bucket: string
  } | null>(null)
  const [creatingBucket, setCreatingBucket] = React.useState<{
    sessionId: string
    name: string
  } | null>(null)
  const [uploadPercent, setUploadPercent] = React.useState<number | null>(null)
  const [autoError, setAutoError] = React.useState("")
  const [extraState, setExtraState] = React.useState<{
    key: string
    pages: ApiDataS3ObjectList[]
    loading: boolean
    error: string
  }>({ key: "", pages: [], loading: false, error: "" })
  const autoTriedNodeRef = React.useRef<string | null>(null)
  const openSeqRef = React.useRef(0)
  const openInFlightRef = React.useRef<{ seq: number; nodeId: string } | null>(null)
  const loadSeqRef = React.useRef(0)
  const loadMoreInFlightSeqRef = React.useRef<number | null>(null)
  const loadMoreInFlightKeyRef = React.useRef("")
  const pagesKeyRef = React.useRef("")
  const mountedRef = useMountedRef()
  const createBucketInFlightRef = React.useRef(false)
  const activeNodeIdRef = React.useRef("")
  const sessionRef = React.useRef<ApiDataS3Session | null>(null)
  const uploadAbortRef = React.useRef<AbortController | null>(null)

  const selectedNode =
    (pickedNodeId ? nodes.find((n) => n.id === pickedNodeId) : undefined) ??
    (initialNodeId ? nodes.find((n) => n.id === initialNodeId) : undefined) ??
    nodes.find((n) => n.hasSavedS3Credentials) ??
    nodes[0] ??
    null
  const selectedNodeId = selectedNode?.id ?? ""
  const [trackedNodeId, setTrackedNodeId] = React.useState(selectedNodeId)
  if (trackedNodeId !== selectedNodeId) {
    setTrackedNodeId(selectedNodeId)
    setBucket("")
    setPrefix("")
    setSelectedObject(null)
    setDeletingObject(null)
    setDeletingBucketTarget(null)
    setConnectOpen(false)
    setUploadTarget(null)
    setAutoError("")
  }
  const activeSession = session && session.nodeId === selectedNodeId ? session : null
  const openSession = useOpenS3Session(realmId)
  const closeSession = useCloseS3Session(realmId)
  const { mutateAsync: openMutateAsync, isPending: openPending } = openSession
  const { mutate: closeMutate, isPending: closePending } = closeSession

  React.useEffect(() => {
    activeNodeIdRef.current = selectedNode?.id ?? ""
    sessionRef.current = session
  })

  function abortUpload() {
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    setUploadPercent(null)
  }

  // Close any active S3 session when the explorer unmounts (tab switch / realm switch / navigation).
  React.useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
      const current = sessionRef.current
      if (current) {
        sessionRef.current = null
        closeS3SessionKeepalive(current.realmId, current.sessionId)
      }
    }
  }, [])

  const openSavedSession = React.useCallback(
    (targetNodeId: string) => {
      if (openInFlightRef.current?.nodeId === targetNodeId) return
      const seq = ++openSeqRef.current
      openInFlightRef.current = { seq, nodeId: targetNodeId }
      void openMutateAsync({ nodeId: targetNodeId })
        .then(
          (next) => {
            if (!mountedRef.current || openSeqRef.current !== seq || activeNodeIdRef.current !== targetNodeId) {
              closeS3SessionKeepalive(next.realmId, next.sessionId)
              return
            }
            const prev = sessionRef.current
            if (prev && prev.sessionId !== next.sessionId) {
              closeS3SessionKeepalive(prev.realmId, prev.sessionId)
            }
            sessionRef.current = next
            setAutoError("")
            setSession(next)
          },
          (err: unknown) => {
            if (!mountedRef.current || openSeqRef.current !== seq || activeNodeIdRef.current !== targetNodeId) {
              return
            }
            setAutoError(err instanceof Error ? err.message : String(err))
          }
        )
        .finally(() => {
          if (openInFlightRef.current?.seq === seq) {
            openInFlightRef.current = null
          }
        })
    },
    [openMutateAsync, mountedRef]
  )

  // Close any displaced session whose node is no longer selected.
  React.useEffect(() => {
    if (!session || session.nodeId === selectedNode?.id) return
    openSeqRef.current += 1
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    if (sessionRef.current?.sessionId === session.sessionId) {
      sessionRef.current = null
      closeS3SessionKeepalive(session.realmId, session.sessionId)
    }
    queueMicrotask(() => {
      if (!mountedRef.current) return
      setUploadPercent(null)
      setSession((cur) => (cur?.sessionId === session.sessionId ? null : cur))
    })
  }, [session, selectedNode?.id, mountedRef])

  // Auto-connect once when a node with saved sealed S3 credentials is selected.
  React.useEffect(() => {
    if (
      !selectedNode ||
      !canWrite ||
      !selectedNode.hasSavedS3Credentials ||
      session?.nodeId === selectedNode.id ||
      autoTriedNodeRef.current === selectedNode.id ||
      openPending
    ) {
      return
    }
    autoTriedNodeRef.current = selectedNode.id
    openSavedSession(selectedNode.id)
  }, [selectedNode, canWrite, session?.nodeId, openPending, openSavedSession])

  const bucketsQuery = useS3Buckets(realmId, activeSession?.sessionId ?? null)
  const physicalBuckets = React.useMemo(() => bucketsQuery.data ?? [], [bucketsQuery.data])

  const activeBucket =
    bucket && physicalBuckets.some((b) => b.name === bucket)
      ? bucket
      : initialBucket && physicalBuckets.some((b) => b.name === initialBucket)
        ? initialBucket
        : physicalBuckets[0]?.name ?? ""

  const objectsQuery = useS3Objects(
    realmId,
    activeSession?.sessionId ?? null,
    activeBucket,
    prefix
  )
  const objectsRefresh = useRefresh(
    activeSession
      ? [
          dataS3Keys.buckets(realmId, activeSession.sessionId),
          ...(activeBucket ? [dataS3Keys.objects(realmId, activeSession.sessionId, activeBucket, prefix)] : []),
        ]
      : []
  )
  const createPhysical = useCreateS3Bucket(realmId)
  const putObject = usePutS3Object(realmId)

  const pagesKey = `${activeSession?.sessionId ?? ""}|${activeBucket}|${prefix}|${objectsQuery.dataUpdatedAt}`
  const loadingMore = extraState.key === pagesKey ? extraState.loading : false
  const loadMoreError = extraState.key === pagesKey ? extraState.error : ""

  React.useEffect(() => {
    if (pagesKeyRef.current !== pagesKey) {
      pagesKeyRef.current = pagesKey
      loadSeqRef.current += 1
      loadMoreInFlightSeqRef.current = null
      loadMoreInFlightKeyRef.current = ""
    }
  })

  const mergedObjects = React.useMemo(() => {
    const base = objectsQuery.data
    if (!base) {
      return {
        commonPrefixes: [] as string[],
        contents: [] as ApiDataS3ObjectItem[],
        isTruncated: false,
        nextContinuationToken: null as string | null,
      }
    }
    const extraPages = extraState.key === pagesKey ? extraState.pages : []
    const prefixSet = new Set<string>(base.commonPrefixes)
    const objectMap = new Map<string, ApiDataS3ObjectItem>()
    for (const o of base.contents) {
      if (!objectMap.has(o.key)) objectMap.set(o.key, o)
    }
    let tail: ApiDataS3ObjectList = base
    for (const page of extraPages) {
      for (const p of page.commonPrefixes) prefixSet.add(p)
      for (const o of page.contents) {
        if (!objectMap.has(o.key)) objectMap.set(o.key, o)
      }
      tail = page
    }
    return {
      commonPrefixes: [...prefixSet],
      contents: [...objectMap.values()],
      isTruncated: tail.isTruncated,
      nextContinuationToken: tail.nextContinuationToken,
    }
  }, [objectsQuery.data, extraState, pagesKey])

  const registeredBucketsReady = !registeredBucketsPending && !registeredBucketsError
  const missingOnNode =
    bucketsQuery.isSuccess && registeredBucketsReady
      ? registeredBuckets.filter((rb) => !physicalBuckets.some((pb) => pb.name === rb.name))
      : []
  const unregisteredOnNode = bucketsQuery.isSuccess
    ? physicalBuckets.filter((pb) => !pb.registered)
    : []

  const activeRegisteredBucket = activeBucket
    ? registeredBuckets.find((b) => b.name === activeBucket) ?? null
    : null
  const defaultAcl = acls.find((a) => a.bucket === "" && a.status === "active") ?? null
  function residencyOf(bucketName: string) {
    const bucketAcl = bucketName
      ? acls.find((a) => a.bucket === bucketName && a.status === "active") ?? null
      : null
    const effectiveAcl = bucketAcl ?? defaultAcl
    return evaluateBucketResidency(clusterNodes ?? [], g.realms, effectiveAcl
      ? {
          residencyRealms: effectiveAcl.spec.residencyRealms,
          residencyTaints: effectiveAcl.spec.residencyTaints,
          taintsRedacted: effectiveAcl.taintsRedacted,
        }
      : {
          residencyRealms: [],
          residencyTaints: [],
          taintsRedacted: false,
        })
  }
  const residencyReady = clusterNodes !== undefined && !aclsPending && !aclsError
  const residency = residencyOf(activeBucket)
  const rsLabel = residency.rsProfile?.label ?? "No RS"
  const keyEpochLabel = activeRegisteredBucket
    ? String(activeRegisteredBucket.lastKeyEpoch)
    : registeredBucketsPending
      ? "…"
      : registeredBucketsError
        ? "Unavailable"
        : "Unregistered"
  const eligibleSummary = `${residency.eligibleNodes.length} eligible node${residency.eligibleNodes.length === 1 ? "" : "s"}`

  const q = search.trim().toLowerCase()
  const loadedItemCount = mergedObjects.commonPrefixes.length + mergedObjects.contents.length
  const prefixes = mergedObjects.commonPrefixes.filter((p) => !q || p.toLowerCase().includes(q))
  const objects = mergedObjects.contents.filter((o) => !q || o.key.toLowerCase().includes(q))

  const crumbs = prefix.split("/").filter(Boolean)
  const resolved = selectedNode
    ? resolveS3Endpoint(selectedNode.dataS3Endpoint, selectedNode.overlayIpv6, selectedNode.address)
    : resolveS3Endpoint(null, null, null)

  function handleDisconnect() {
    if (!activeSession || sessionRef.current?.sessionId !== activeSession.sessionId) return
    const id = activeSession.sessionId
    abortUpload()
    openSeqRef.current += 1
    loadSeqRef.current += 1
    autoTriedNodeRef.current = activeSession.nodeId
    sessionRef.current = null
    setSession(null)
    setPrefix("")
    setSelectedObject(null)
    setDeletingObject(null)
    setDeletingBucketTarget(null)
    setUploadTarget(null)
    closeSession.mutate(id, {
      onError: (err) => g.flash(err.message),
    })
  }

  function startUpload(
    target: { sessionId: string; bucket: string },
    input: { key: string; file: File; userMeta?: Record<string, string> }
  ) {
    uploadAbortRef.current?.abort()
    const controller = new AbortController()
    uploadAbortRef.current = controller
    setUploadPercent(input.file.size > 0 ? 0 : null)
    setUploadTarget(null)
    void putObject
      .mutateAsync({
        sessionId: target.sessionId,
        bucket: target.bucket,
        key: input.key,
        file: input.file,
        userMeta: input.userMeta,
        signal: controller.signal,
        onProgress: ({ loaded, total }) => {
          if (controller.signal.aborted) return
          setUploadPercent(total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null)
        },
      })
      .then(
        () => {
          if (!controller.signal.aborted) g.flash(`Uploaded ${input.key}`)
        },
        (err: unknown) => {
          if (!controller.signal.aborted) {
            g.flash(err instanceof Error ? err.message : String(err))
          }
        }
      )
      .finally(() => {
        if (uploadAbortRef.current === controller) {
          uploadAbortRef.current = null
          setUploadPercent(null)
        }
      })
  }

  async function handleLoadMore() {
    const requestKey = pagesKey
    if (
      !activeSession ||
      !activeBucket ||
      !mergedObjects.isTruncated ||
      !mergedObjects.nextContinuationToken ||
      loadingMore ||
      (loadMoreInFlightSeqRef.current !== null && loadMoreInFlightKeyRef.current === requestKey)
    ) {
      return
    }
    const token = mergedObjects.nextContinuationToken
    const seq = ++loadSeqRef.current
    loadMoreInFlightSeqRef.current = seq
    loadMoreInFlightKeyRef.current = requestKey
    setExtraState((prev) => ({
      key: requestKey,
      pages: prev.key === requestKey ? prev.pages : [],
      loading: true,
      error: "",
    }))
    try {
      const next = await fetchS3ObjectsPage(
        realmId,
        activeSession.sessionId,
        activeBucket,
        prefix,
        { continuationToken: token }
      )
      if (!mountedRef.current || loadSeqRef.current !== seq || pagesKeyRef.current !== requestKey) {
        return
      }
      setExtraState((prev) => ({
        key: requestKey,
        pages: [...(prev.key === requestKey ? prev.pages : []), next],
        loading: false,
        error: "",
      }))
    } catch (err) {
      if (!mountedRef.current || loadSeqRef.current !== seq || pagesKeyRef.current !== requestKey) {
        return
      }
      setExtraState((prev) => ({
        key: requestKey,
        pages: prev.key === requestKey ? prev.pages : [],
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }))
    } finally {
      if (loadMoreInFlightSeqRef.current === seq) {
        loadMoreInFlightSeqRef.current = null
        loadMoreInFlightKeyRef.current = ""
      }
    }
  }

  const realmQs = realmId ? `?realm=${encodeURIComponent(realmId)}` : ""
  const deleteBucketButton =
    canWrite && activeSession && activeBucket ? (
      <Button
        variant="outline"
        size="xs"
        onClick={() => setDeletingBucketTarget({ sessionId: activeSession.sessionId, bucket: activeBucket })}
      >
        <Trash2Icon data-icon="inline-start" aria-hidden className="size-3.5" />
        Delete bucket
      </Button>
    ) : null

  const placementGapTip = (
    <InfoTip label="About per-object shard placement">
      Per-object storing node IDs, manifest version, per-object key epoch, and live shard counts are not yet exposed by Anchor&apos;s S3 gateway headers. Eligible nodes and RS profile are derived from cluster topology and residency policy.
    </InfoTip>
  )

  if (nodes.length === 0) {
    return (
      <Card className="gap-0 py-0">
        <PanelHeader title="S3 browser" meta="Direct browsing via an on-demand VeilNet bridge." />
        <EmptyState title="No storage nodes in this realm">
          Commission a storage node with S3 enabled to browse buckets and objects directly from Guardian.
        </EmptyState>
      </Card>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-0 py-0">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor="exp-node" className="text-xs font-medium text-muted-foreground">
              Node
            </label>
            <NativeSelect
              id="exp-node"
              size="sm"
              value={selectedNode?.id ?? ""}
              onChange={(e) => {
                abortUpload()
                openSeqRef.current += 1
                const prev = sessionRef.current
                sessionRef.current = null
                if (prev) closeMutate(prev.sessionId)
                setPickedNodeId(e.target.value)
                setSession(null)
                autoTriedNodeRef.current = null
              }}
            >
              {nodes.map((n) => (
                <NativeSelectOption key={n.id} value={n.id}>
                  {n.name}
                  {n.hasSavedS3Credentials ? " · Key saved" : ""}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>

          {activeSession ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-xs">
                <StatusDot tone="ok" />
                <span className="font-medium">Connected</span>
                <span className="font-mono text-muted-foreground">
                  · {short(activeSession.accessKeyId)}{activeSession.saved ? " (saved)" : ""}
                </span>
              </span>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge variant="secondary" className={cn(softBadge, "max-sm:hidden")} tabIndex={0}>
                      Bridge {short(activeSession.anchorId)}
                    </Badge>
                  }
                />
                <TooltipContent className="font-mono">{activeSession.targetAddr}</TooltipContent>
              </Tooltip>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {canWrite && (
                  <Button variant="outline" size="sm" onClick={() => setConnectOpen(true)}>
                    <KeyRoundIcon data-icon="inline-start" />
                    Manage key
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={closePending && closeSession.variables === activeSession.sessionId}
                  onClick={handleDisconnect}
                >
                  <UnplugIcon data-icon="inline-start" />
                  Disconnect
                </Button>
              </div>
            </>
          ) : canWrite ? (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {selectedNode?.hasSavedS3Credentials && (
                <PendingButton
                  size="sm"
                  pending={openPending}
                  pendingLabel="Reconnecting…"
                  focusableWhenDisabled
                  className="data-disabled:opacity-50"
                  onClick={() => {
                    setAutoError("")
                    openSavedSession(selectedNode.id)
                  }}
                >
                  Reconnect saved key
                </PendingButton>
              )}
              <Button
                variant={selectedNode?.hasSavedS3Credentials ? "outline" : "default"}
                size="sm"
                onClick={() => setConnectOpen(true)}
              >
                <PlugZapIcon data-icon="inline-start" />
                Connect with S3 key
              </Button>
            </div>
          ) : (
            <span className="ml-auto text-xs text-muted-foreground">Read-only access</span>
          )}
        </div>

        {(resolved.overlayUrl || resolved.overlayIpv4Url) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t bg-muted/40 px-4 py-2 text-xs text-foreground/60">
            {resolved.overlayUrl && (
              <span className="flex min-w-0 max-w-full items-center gap-1 font-mono">
                <span className="min-w-0 wrap-anywhere">IPv6: {resolved.overlayUrl}</span>
                <CopyButton value={resolved.overlayUrl} label="Copy IPv6 S3 URL" />
              </span>
            )}
            {resolved.overlayIpv4Url && (
              <span className="flex min-w-0 max-w-full items-center gap-1 font-mono">
                <span className="min-w-0 wrap-anywhere">IPv4: {resolved.overlayIpv4Url}</span>
                <CopyButton value={resolved.overlayIpv4Url} label="Copy IPv4 S3 URL" />
              </span>
            )}
            {selectedNode?.dataMaxSize && (
              <span className="font-mono">Quota: {selectedNode.dataMaxSize}</span>
            )}
          </div>
        )}
      </Card>

      {!activeSession ? (
        <Card className="gap-0 py-0">
          <PanelHeader
            title={`Connect to ${selectedNode?.name ?? "storage node"}`}
            meta="Spins up a short-lived userspace VeilNet bridge (no object-size cap; bounded only by node quota and disk)."
          />
          <div className="flex flex-col gap-4 p-4 text-sm">
            {autoError && <ProblemText>{autoError}</ProblemText>}
            {canWrite ? (
              <>
                <p className="text-muted-foreground">
                  Export the storage node&apos;s persistent SigV4 credentials on the host, then connect for this session or save them sealed in Postgres for one-click access and MCP agents.
                </p>
                <CopyCodeBlock prompt lines={[cliS3Export()]} label="Copy export S3 credentials command" />
                <div>
                  <Button onClick={() => setConnectOpen(true)}>
                    <PlugZapIcon data-icon="inline-start" />
                    Connect with S3 key
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-muted-foreground">
                Opening an interactive S3 browser session requires operator write access. Use{" "}
                <Link href={`/data/buckets${realmQs}`} className={linkText}>
                  Buckets
                </Link>
                ,{" "}
                <Link href={`/data/policies${realmQs}`} className={linkText}>
                  Policies &amp; holds
                </Link>
                , and{" "}
                <Link href={`/data/audit${realmQs}`} className={linkText}>
                  Activity
                </Link>{" "}
                for read-only auditing.
              </p>
            )}
          </div>
        </Card>
      ) : (
        <>
          {(unregisteredOnNode.length > 0 || missingOnNode.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 border bg-muted px-4 py-2.5 text-xs">
              <StatusDot tone="warn" />
              <span className="font-medium">Bucket sync:</span>
              {unregisteredOnNode.map((pb) => (
                <span key={pb.name} className="inline-flex items-center gap-1.5 border bg-background px-2 py-0.5">
                  <span className="font-mono">{pb.name}</span>
                  <span className="text-foreground/60">not in Guardian</span>
                  {canWrite && (
                    <Button
                      size="xs"
                      variant="link"
                      className="h-auto px-0 dark:text-sidebar-primary"
                      onClick={() => onRegisterBucket(pb.name)}
                    >
                      Register
                    </Button>
                  )}
                </span>
              ))}
              {missingOnNode.map((rb) => {
                const isThisCreating =
                  creatingBucket?.sessionId === activeSession.sessionId &&
                  creatingBucket.name === rb.name
                const otherCreating = createPhysical.isPending && !isThisCreating
                return (
                  <span key={rb.id} className="inline-flex items-center gap-1.5 border bg-background px-2 py-0.5">
                    <span className="font-mono">{rb.name}</span>
                    <span className="text-foreground/60">not yet on node</span>
                    {canWrite && (
                      <ReasonTooltip reason={otherCreating ? "Another bucket is being created." : null}>
                        <PendingButton
                          size="xs"
                          variant="link"
                          pending={isThisCreating}
                          pendingLabel="Creating…"
                          disabled={otherCreating}
                          focusableWhenDisabled
                          className="h-auto px-0 dark:text-sidebar-primary data-disabled:opacity-50"
                          onClick={() => {
                            if (createPhysical.isPending || createBucketInFlightRef.current) return
                            const reqSessionId = activeSession.sessionId
                            const reqName = rb.name
                            createBucketInFlightRef.current = true
                            setCreatingBucket({ sessionId: reqSessionId, name: reqName })
                            createPhysical.mutate(
                              { sessionId: reqSessionId, name: reqName },
                              {
                                onSuccess: () => {
                                  if (!mountedRef.current || sessionRef.current?.sessionId !== reqSessionId) return
                                  g.flash(`Created physical bucket ${reqName}`)
                                },
                                onError: (err) => {
                                  if (!mountedRef.current || sessionRef.current?.sessionId !== reqSessionId) return
                                  g.flash(err instanceof Error ? err.message : String(err))
                                },
                                onSettled: () => {
                                  createBucketInFlightRef.current = false
                                  if (mountedRef.current) {
                                    setCreatingBucket((prev) =>
                                      prev && prev.sessionId === reqSessionId && prev.name === reqName
                                        ? null
                                        : prev
                                    )
                                  }
                                },
                              }
                            )
                          }}
                        >
                          Create
                        </PendingButton>
                      </ReasonTooltip>
                    )}
                  </span>
                )
              })}
            </div>
          )}

          <Card className="min-h-70 gap-0 p-0">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label="Select physical S3 bucket"
                  size="sm"
                  value={activeBucket}
                  onChange={(e) => {
                    setBucket(e.target.value)
                    setPrefix("")
                    setSelectedObject(null)
                    setDeletingObject(null)
                  }}
                >
                  {physicalBuckets.map((b) => (
                    <NativeSelectOption key={b.name} value={b.name}>
                      {b.name}
                      {!b.registered ? " (unregistered)" : ""}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <nav aria-label="Object prefix path" className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setPrefix("")}
                    className={cn(linkText, "font-mono", !prefix && "font-semibold text-foreground no-underline")}
                  >
                    /
                  </button>
                  {crumbs.map((part, idx) => {
                    const target = `${crumbs.slice(0, idx + 1).join("/")}/`
                    return (
                      <React.Fragment key={target}>
                        <ChevronRightIcon aria-hidden className="size-3 text-muted-foreground" />
                        <button
                          type="button"
                          onClick={() => setPrefix(target)}
                          className={cn(linkText, "font-mono")}
                        >
                          {part}
                        </button>
                      </React.Fragment>
                    )
                  })}
                </nav>
              </div>
              {canWrite && (
                <div className="flex flex-wrap items-center gap-2">
                  <ReasonTooltip
                    reason={
                      putObject.isPending
                        ? "Wait for the current upload to finish."
                        : !activeBucket
                          ? "Create or select a bucket first."
                          : null
                    }
                  >
                    <PendingButton
                      size="sm"
                      disabled={!activeBucket}
                      pending={putObject.isPending}
                      pendingLabel={uploadPercent !== null ? `Uploading… ${uploadPercent}%` : "Uploading…"}
                      focusableWhenDisabled
                      className="data-disabled:opacity-50 transition-colors"
                      onClick={() => {
                        if (!activeSession || !activeBucket) return
                        setUploadTarget({ sessionId: activeSession.sessionId, bucket: activeBucket, prefix })
                      }}
                    >
                      <UploadIcon data-icon="inline-start" />
                      Upload object
                    </PendingButton>
                  </ReasonTooltip>
                </div>
              )}
            </div>

            {bucketsQuery.isSuccess && activeBucket && (
              !residencyReady ? (
                <div
                  role="region"
                  aria-label="Bucket placement summary"
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <StatusDot tone="muted" />
                    <span className="text-foreground/60">
                      {clusterNodes === undefined
                        ? "Cluster topology unavailable"
                        : aclsError
                          ? "Policy unavailable"
                          : "Loading placement…"}
                    </span>
                    <span className="text-foreground/60">
                      Key epoch: <span className="font-mono text-foreground">{keyEpochLabel}</span>
                    </span>
                    {placementGapTip}
                  </div>
                  {deleteBucketButton}
                </div>
              ) : residency.redacted ? (
                <div
                  role="region"
                  aria-label="Bucket placement summary"
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <StatusDot tone="warn" />
                    <span className="font-medium text-foreground">{eligibleSummary}</span>
                    <Badge variant="outline" className={toneBadge.warn}>
                      Partial
                    </Badge>
                    <span className="text-foreground/60">
                      Key epoch: <span className="font-mono text-foreground">{keyEpochLabel}</span>
                    </span>
                    <span className="text-foreground/60">
                      {residency.warningText ?? "Residency compartments are redacted for your role."}
                    </span>
                    {placementGapTip}
                  </div>
                  {deleteBucketButton}
                </div>
              ) : residency.warningTone === "ok" ? (
                <div
                  role="region"
                  aria-label="Bucket placement summary"
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <StatusDot tone="ok" />
                    <span className="font-medium text-foreground">{eligibleSummary}</span>
                    <Badge variant="outline" className={toneBadge.ok}>
                      {rsLabel}
                    </Badge>
                    <span className="text-foreground/60">
                      Key epoch: <span className="font-mono text-foreground">{keyEpochLabel}</span>
                    </span>
                    {placementGapTip}
                  </div>
                  {deleteBucketButton}
                </div>
              ) : (
                <Callout
                  tone={residency.warningTone}
                  role="region"
                  aria-label="Bucket placement summary"
                  className="border-b border-border py-2.5 text-xs"
                  action={deleteBucketButton}
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{eligibleSummary}</span>
                    <Badge
                      variant="outline"
                      className={residency.warningTone === "bad" ? toneBadge.bad : toneBadge.warn}
                    >
                      {rsLabel}
                    </Badge>
                    <span className="text-foreground/60">
                      Key epoch: <span className="font-mono text-foreground">{keyEpochLabel}</span>
                    </span>
                    {residency.warningText && (
                      <span className="text-foreground/80">{residency.warningText}</span>
                    )}
                    {placementGapTip}
                  </div>
                </Callout>
              )
            )}

            <DataToolbar>
              <TableSearch
                value={search}
                onChange={setSearch}
                placeholder="Filter keys in this prefix"
                label="Filter S3 keys"
              />
              <TableRefresh refresh={objectsRefresh} label="Refresh S3 objects" />
            </DataToolbar>

            <div className={explorerTableBody}>
              {bucketsQuery.error || objectsQuery.error ? (
                <div className="p-4">
                  <ReadError
                    title="Could not read bucket contents"
                    error={bucketsQuery.error ?? objectsQuery.error}
                    retry={bucketsQuery.error ? bucketsQuery : objectsQuery}
                  />
                </div>
              ) : bucketsQuery.isPending || (physicalBuckets.length === 0 && registeredBucketsPending) ? (
                <div className="p-6">
                  <Loading label="Loading S3 buckets" />
                </div>
              ) : physicalBuckets.length === 0 ? (
                <EmptyState
                  title="No buckets on this node"
                  action={
                    canWrite && !registeredBucketsError ? (
                      <Button variant="outline" size="sm" onClick={() => onRegisterBucket("")}>
                        Register bucket
                      </Button>
                    ) : undefined
                  }
                >
                  {missingOnNode.length > 0
                    ? canWrite
                      ? "Create a bucket from the Bucket sync bar above or register a bucket to start storing objects."
                      : "Registered buckets have not been created on this node yet. Ask an operator to create one."
                    : registeredBucketsError
                      ? canWrite
                        ? "Could not check registered buckets for this realm. Switch to the Buckets tab to review or register a bucket."
                        : "Could not check registered buckets for this realm. Switch to the Buckets tab to review buckets."
                      : canWrite
                        ? "Register a bucket to start storing objects on this node."
                        : "Ask an operator to register a bucket from the Buckets tab to start storing objects on this node."}
                </EmptyState>
              ) : objectsQuery.isPending ? (
                <div className="p-6">
                  <Loading label="Loading S3 objects" />
                </div>
              ) : (
                <>
                  {prefixes.length === 0 && objects.length === 0 ? (
                    q && loadedItemCount > 0 ? (
                      <EmptyState
                        title="No loaded objects match this filter"
                        action={
                          <Button variant="outline" size="sm" onClick={() => setSearch("")}>
                            Clear filters
                          </Button>
                        }
                      >
                        Clear the filter to see loaded items{mergedObjects.isTruncated ? " or load more objects below." : "."}
                      </EmptyState>
                    ) : (
                      <EmptyState title="No objects in this prefix">
                        Upload a file (large files automatically use 32 MiB chunked multipart uploads) or choose another bucket above.
                      </EmptyState>
                    )
                  ) : (
                    <>
                      <ul aria-label="S3 objects" className="divide-y md:hidden">
                        {prefixes.map((p) => (
                          <li key={p}>
                            <button
                              type="button"
                              onClick={() => setPrefix(p)}
                              className="flex min-h-12 w-full items-center gap-2.5 px-4 py-3 text-left text-sm outline-none active:bg-muted"
                            >
                              <FolderIcon aria-hidden className="size-4 shrink-0 text-primary dark:text-sidebar-primary" />
                              <span className="min-w-0 flex-1 truncate font-mono">{p.slice(prefix.length)}</span>
                            </button>
                          </li>
                        ))}
                        {objects.map((o) => (
                          <li key={o.key}>
                            <button
                              type="button"
                              onClick={() => setSelectedObject({ sessionId: activeSession.sessionId, bucket: activeBucket, key: o.key })}
                              className="flex min-h-14 w-full flex-col gap-0.5 px-4 py-3 text-left outline-none active:bg-muted"
                            >
                              <span className="truncate font-mono text-sm font-medium">
                                <span className="sr-only">Open </span>
                                {o.key.slice(prefix.length)}
                              </span>
                              <span className="font-mono text-xs text-muted-foreground">
                                {formatBytes(o.size)} · {o.lastModified ? fdate(o.lastModified) : "—"}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>

                      <Table className="max-md:hidden">
                        <TableHeader>
                          <TableRow className={tableHeadRow}>
                            <TableHead className={tableHead}>Key</TableHead>
                            <TableHead className={cn(tableHead, "text-right")}>Size</TableHead>
                            <TableHead className={tableHead}>ETag</TableHead>
                            <TableHead className={tableHead}>Modified</TableHead>
                            <TableHead className={cn(tableHead, "text-right")}>Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableRows animateKey={`${activeBucket}|${prefix}`}>
                          {prefixes.map((p) => (
                            <TableRow key={p} {...rowOpenProps(() => setPrefix(p))}>
                              <TableCell className={tableCell} colSpan={4}>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setPrefix(p)
                                  }}
                                  className="inline-flex items-center gap-2 font-mono text-sm font-medium hover:underline"
                                >
                                  <FolderIcon aria-hidden className="size-4 text-primary dark:text-sidebar-primary" />
                                  <span>{p.slice(prefix.length)}</span>
                                </button>
                              </TableCell>
                              <TableCell className={cn(tableCell, "text-right text-xs text-muted-foreground")}>
                                Prefix
                              </TableCell>
                            </TableRow>
                          ))}
                          {objects.map((o: ApiDataS3ObjectItem) => (
                            <TableRow key={o.key} {...rowOpenProps(() => setSelectedObject({ sessionId: activeSession.sessionId, bucket: activeBucket, key: o.key }))}>
                              <TableCell className={tableCell}>
                                <RowOpenButton
                                  name={o.key}
                                  onOpen={() => setSelectedObject({ sessionId: activeSession.sessionId, bucket: activeBucket, key: o.key })}
                                  className={cn(linkText, "font-mono text-sm")}
                                >
                                  {o.key.slice(prefix.length)}
                                </RowOpenButton>
                              </TableCell>
                              <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                                {formatBytes(o.size)}
                              </TableCell>
                              <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>
                                {o.etag ? (o.etag.length > 14 ? short(o.etag) : o.etag) : "—"}
                              </TableCell>
                              <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>
                                {o.lastModified ? fdate(o.lastModified) : "—"}
                              </TableCell>
                              <TableCell className={cn(tableCell, "text-right")} onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1">
                                  <Tooltip>
                                    <TooltipTrigger
                                      render={
                                        <a
                                          href={dataS3DownloadHref(realmId, activeSession.sessionId, activeBucket, o.key)}
                                          aria-label={`Download ${o.key}`}
                                          className={buttonVariants({ variant: "ghost", size: "icon-xs" })}
                                        />
                                      }
                                    >
                                      <DownloadIcon aria-hidden className="size-3.5" />
                                    </TooltipTrigger>
                                    <TooltipContent>Download object</TooltipContent>
                                  </Tooltip>
                                  {canWrite && (
                                    <Tooltip>
                                      <TooltipTrigger
                                        render={
                                          <Button
                                            variant="ghost"
                                            size="icon-xs"
                                            aria-label={`Delete ${o.key}`}
                                            onClick={() => setDeletingObject({ sessionId: activeSession.sessionId, bucket: activeBucket, key: o.key })}
                                          />
                                        }
                                      >
                                        <Trash2Icon aria-hidden className="size-3.5" />
                                      </TooltipTrigger>
                                      <TooltipContent>Delete object</TooltipContent>
                                    </Tooltip>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableRows>
                      </Table>
                    </>
                  )}
                  {((mergedObjects.isTruncated && mergedObjects.nextContinuationToken) || loadMoreError) && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs">
                      <div className="min-w-0 flex-1">
                        {loadMoreError ? (
                          <ProblemText>{loadMoreError}</ProblemText>
                        ) : (
                          <span className="text-muted-foreground">
                            Showing {loadedItemCount} item{loadedItemCount === 1 ? "" : "s"}. More objects available.
                          </span>
                        )}
                      </div>
                      {mergedObjects.isTruncated && mergedObjects.nextContinuationToken && (
                        <PendingButton
                          variant="outline"
                          size="sm"
                          pending={loadingMore}
                          pendingLabel="Loading…"
                          focusableWhenDisabled
                          className="data-disabled:opacity-50"
                          onClick={() => void handleLoadMore()}
                        >
                          Load more
                        </PendingButton>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </Card>
        </>
      )}

      {connectOpen && canWrite && selectedNode && (
        <ConnectNodeS3Dialog
          key={selectedNode.id}
          realmId={realmId}
          node={selectedNode}
          onConnected={(next) => {
            if (!mountedRef.current || activeNodeIdRef.current !== next.nodeId) {
              closeS3SessionKeepalive(next.realmId, next.sessionId)
              return
            }
            openSeqRef.current += 1
            const prev = sessionRef.current
            if (prev && prev.sessionId !== next.sessionId) {
              abortUpload()
              closeS3SessionKeepalive(prev.realmId, prev.sessionId)
            }
            sessionRef.current = next
            setAutoError("")
            setSession(next)
            setUploadTarget(null)
            setSelectedObject(null)
            setDeletingObject(null)
            setDeletingBucketTarget(null)
            setConnectOpen(false)
            g.flash(
              next.saved
                ? `Connected and sealed S3 key on ${selectedNode.name}`
                : `Connected to ${selectedNode.name}`
            )
          }}
          onCleared={() => {
            if (!mountedRef.current || activeNodeIdRef.current !== selectedNode.id) return
            openSeqRef.current += 1
            autoTriedNodeRef.current = selectedNode.id
            abortUpload()
            const prev = sessionRef.current
            if (prev) {
              sessionRef.current = null
              closeS3SessionKeepalive(prev.realmId, prev.sessionId)
            }
            setSession(null)
            setUploadTarget(null)
            setSelectedObject(null)
            setDeletingObject(null)
            setDeletingBucketTarget(null)
            setConnectOpen(false)
          }}
          onClose={() => setConnectOpen(false)}
        />
      )}

      {uploadTarget && canWrite && (
        <UploadS3ObjectDialog
          key={`${uploadTarget.sessionId}|${uploadTarget.bucket}|${uploadTarget.prefix}`}
          bucket={uploadTarget.bucket}
          prefix={uploadTarget.prefix}
          residency={uploadTarget.bucket === activeBucket ? residency : residencyOf(uploadTarget.bucket)}
          onSubmit={(input) => startUpload(uploadTarget, input)}
          onClose={() => setUploadTarget(null)}
        />
      )}

      {selectedObject && (
        <S3ObjectSheet
          key={`${selectedObject.sessionId}|${selectedObject.bucket}|${selectedObject.key}`}
          realmId={realmId}
          sessionId={selectedObject.sessionId}
          bucket={selectedObject.bucket}
          objectKey={selectedObject.key}
          residency={selectedObject.bucket === activeBucket ? residency : residencyOf(selectedObject.bucket)}
          canWrite={canWrite}
          onClose={() => setSelectedObject(null)}
          onDelete={(k) => {
            setSelectedObject(null)
            setDeletingObject({
              sessionId: selectedObject.sessionId,
              bucket: selectedObject.bucket,
              key: k,
            })
          }}
        />
      )}

      {deletingObject && canWrite && (
        <DeleteS3ObjectDialog
          key={`${deletingObject.sessionId}|${deletingObject.bucket}|${deletingObject.key}`}
          realmId={realmId}
          sessionId={deletingObject.sessionId}
          bucket={deletingObject.bucket}
          objectKey={deletingObject.key}
          onClose={() => setDeletingObject(null)}
        />
      )}

      {deletingBucketTarget && canWrite && (
        <DeleteS3BucketDialog
          key={`${deletingBucketTarget.sessionId}|${deletingBucketTarget.bucket}`}
          realmId={realmId}
          sessionId={deletingBucketTarget.sessionId}
          bucket={deletingBucketTarget.bucket}
          onDeleted={() => {
            setDeletingBucketTarget(null)
            setBucket("")
            setPrefix("")
            setSelectedObject(null)
            setDeletingObject(null)
          }}
          onClose={() => setDeletingBucketTarget(null)}
        />
      )}
    </div>
  )
}

export { ConnectNodeS3Dialog }

interface MetaRow {
  id: number
  key: string
  value: string
}

function UploadS3ObjectDialog({
  bucket,
  prefix,
  residency,
  onSubmit,
  onClose,
}: {
  bucket: string
  prefix: string
  residency: BucketResidencyEvaluation
  onSubmit: (input: { key: string; file: File; userMeta?: Record<string, string> }) => void
  onClose: () => void
}) {
  const [file, setFile] = React.useState<File | null>(null)
  const [objectKey, setObjectKey] = React.useState(prefix)
  const [metaOpen, setMetaOpen] = React.useState(false)
  const [metaRows, setMetaRows] = React.useState<MetaRow[]>([])
  const [error, setError] = React.useState("")
  const nextIdRef = React.useRef(1)

  function addMetaRow() {
    const id = nextIdRef.current++
    setMetaRows((prev) => [...prev, { id, key: "", value: "" }])
  }

  function updateMetaRow(id: number, patch: Partial<Pick<MetaRow, "key" | "value">>) {
    setMetaRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
    setError("")
  }

  function removeMetaRow(id: number) {
    setMetaRows((prev) => prev.filter((r) => r.id !== id))
    setError("")
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!file) {
      setError("Choose a file to upload.")
      return
    }
    const trimmedKey = objectKey.trim()
    if (!trimmedKey) {
      setError("Object key is required.")
      return
    }
    const userMeta: Record<string, string> = {}
    const seenKeys = new Set<string>()
    for (const row of metaRows) {
      const k = row.key.trim()
      const v = row.value
      if (!k && !v) continue
      if (!k) {
        setError("Metadata key is required when a value is set.")
        return
      }
      const res = validateS3MetaEntry(k, v)
      if (!res.ok) {
        setError(res.error)
        return
      }
      if (seenKeys.has(res.key)) {
        setError(`Duplicate metadata key "${res.key}".`)
        return
      }
      seenKeys.add(res.key)
      if (seenKeys.size > MAX_USER_META_HEADERS) {
        setError(`At most ${MAX_USER_META_HEADERS} user metadata headers are allowed.`)
        return
      }
      userMeta[res.key] = res.value
    }
    setError("")
    onSubmit({
      key: trimmedKey,
      file,
      userMeta: Object.keys(userMeta).length > 0 ? userMeta : undefined,
    })
  }

  const rsLabel = residency.rsProfile?.label ?? "No RS"
  const encodingPreview = file
    ? file.size <= INLINE_THRESHOLD_BYTES
      ? "Inline (≤ 64 KiB)"
      : `Erasure-coded (${rsLabel})`
    : null

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn(scrollDialog, "sm:max-w-lg")}>
        <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
          <DialogTitle className="min-w-0 leading-snug wrap-anywhere">Upload object to {bucket}</DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">
            Files over 32 MiB upload automatically in chunked multipart requests.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
            <Field>
              <FieldLabel htmlFor="s3-upload-file">File</FieldLabel>
              <Input
                id="s3-upload-file"
                type="file"
                onChange={(e) => {
                  const picked = e.target.files?.[0] ?? null
                  setFile(picked)
                  setError("")
                  if (picked) {
                    setObjectKey(`${prefix}${picked.name}`)
                  }
                }}
              />
              {file && (
                <p className="font-mono text-xs text-muted-foreground">
                  {formatBytes(file.size)} · {encodingPreview}
                </p>
              )}
            </Field>

            <Field>
              <FieldLabel htmlFor="s3-upload-key">Object key</FieldLabel>
              <Input
                id="s3-upload-key"
                value={objectKey}
                onChange={(e) => {
                  setObjectKey(e.target.value)
                  setError("")
                }}
                placeholder="path/to/object.bin"
                className="font-mono"
              />
            </Field>

            <div className="flex flex-col gap-2 border-t pt-3">
              <button
                type="button"
                aria-expanded={metaOpen}
                onClick={() => {
                  setMetaOpen((prev) => {
                    const next = !prev
                    if (next && metaRows.length === 0) addMetaRow()
                    return next
                  })
                }}
                className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-foreground"
              >
                <span>
                  User metadata (x-amz-meta-*)
                  {metaRows.some((r) => r.key.trim()) && (
                    <span className="ml-1.5 font-mono text-muted-foreground">
                      ({metaRows.filter((r) => r.key.trim()).length})
                    </span>
                  )}
                </span>
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    "size-4 text-muted-foreground transition-transform",
                    metaOpen && "rotate-180"
                  )}
                />
              </button>

              {metaOpen && (
                <div className="flex flex-col gap-2 pt-1">
                  {metaRows.map((row, idx) => (
                    <div key={row.id} className="flex items-center gap-2">
                      <Input
                        aria-label={`Metadata key ${idx + 1}`}
                        value={row.key}
                        onChange={(e) => updateMetaRow(row.id, { key: e.target.value })}
                        placeholder="owner"
                        className="font-mono text-xs"
                      />
                      <Input
                        aria-label={`Metadata value ${idx + 1}`}
                        value={row.value}
                        onChange={(e) => updateMetaRow(row.id, { value: e.target.value })}
                        placeholder="secops"
                        className="font-mono text-xs"
                      />
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="max-md:size-11"
                              aria-label={`Remove metadata row ${idx + 1}`}
                              onClick={() => removeMetaRow(row.id)}
                            />
                          }
                        >
                          <Trash2Icon aria-hidden className="size-3.5" />
                        </TooltipTrigger>
                        <TooltipContent>Remove metadata row {idx + 1}</TooltipContent>
                      </Tooltip>
                    </div>
                  ))}
                  <div>
                    <Button type="button" variant="outline" size="xs" onClick={addMetaRow}>
                      <PlusIcon data-icon="inline-start" aria-hidden />
                      Add metadata
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {error && <ProblemText>{error}</ProblemText>}
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Blocked reason={!file ? "Choose a file to upload." : null}>
              <Button type="submit" disabled={!file}>
                <UploadIcon data-icon="inline-start" aria-hidden />
                Upload
              </Button>
            </Blocked>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function S3ObjectSheet({
  realmId,
  sessionId,
  bucket,
  objectKey,
  residency,
  canWrite,
  onClose,
  onDelete,
}: {
  realmId: string
  sessionId: string
  bucket: string
  objectKey: string
  residency: BucketResidencyEvaluation
  canWrite: boolean
  onClose: () => void
  onDelete: (key: string) => void
}) {
  const head = useS3ObjectHead(realmId, sessionId, bucket, objectKey)
  const metaEntries = Object.entries(head.data?.userMeta ?? {})
  const rsLabel = residency.rsProfile?.label ?? "No RS"

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle className="font-mono break-all">{objectKey}</SheetTitle>
          <SheetDescription>Object metadata (HEAD) in bucket {bucket}.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-8 text-sm">
          {head.error ? (
            <ReadError title="Could not read object metadata" error={head.error} retry={head} />
          ) : head.isPending || !head.data ? (
            <Loading label="Loading object metadata" />
          ) : (
            <>
              <FactList
                ruled
                wrap
                keyClassName="w-32"
                facts={[
                  { k: "Bucket", v: <span className="font-mono">{head.data.bucket}</span> },
                  { k: "Size", v: <span className="font-mono tabular-nums">{formatBytes(head.data.contentLength)}</span> },
                  { k: "Content-Type", v: <span className="font-mono">{head.data.contentType}</span> },
                  { k: "ETag", v: <span className="font-mono break-all">{head.data.etag ?? "—"}</span> },
                  { k: "Modified", v: <span className="font-mono">{head.data.lastModified ? fdate(head.data.lastModified) : "—"}</span> },
                ]}
              />

              <div className="flex flex-col gap-2.5 border-t pt-4">
                <div className="flex items-center gap-1.5">
                  <Eyebrow>Derived encoding &amp; placement</Eyebrow>
                  <InfoTip label="About derived encoding and placement">
                    Exact storing node IDs, manifest version, per-object key epoch, and live shard health are not yet exposed by Anchor&apos;s S3 gateway headers. Encoding mode and eligible nodes below are derived from object size, bucket residency policy, and cluster topology.
                  </InfoTip>
                </div>

                {head.data.contentLength <= INLINE_THRESHOLD_BYTES ? (
                  <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
                    <StatusDot tone="ok" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium text-foreground">Inline</span>
                      <span className="text-foreground/60">
                        ≤ 64 KiB — stored directly in the manifest without erasure coding.
                      </span>
                    </div>
                    <Badge variant="outline" className={toneBadge.ok}>
                      Inline
                    </Badge>
                  </div>
                ) : residency.redacted ? (
                  <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
                    <StatusDot tone="warn" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium text-foreground">Erasure-coded</span>
                      <span className="text-foreground/60">
                        {residency.warningText ?? "Residency compartments are redacted for your role."}
                      </span>
                    </div>
                    <Badge variant="outline" className={toneBadge.warn}>
                      Partial
                    </Badge>
                  </div>
                ) : residency.warningTone === "ok" ? (
                  <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
                    <StatusDot tone="ok" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium text-foreground">Erasure-coded</span>
                      <span className="text-foreground/60">
                        {rsLabel} across up to {residency.eligibleNodes.length} eligible node
                        {residency.eligibleNodes.length === 1 ? "" : "s"}, tolerates{" "}
                        {residency.rsProfile?.tolerance ?? 0} node failure
                        {residency.rsProfile?.tolerance === 1 ? "" : "s"}.
                      </span>
                    </div>
                    <Badge variant="outline" className={toneBadge.ok}>
                      {rsLabel}
                    </Badge>
                  </div>
                ) : (
                  <Callout tone={residency.warningTone} title="Erasure-coded" className="text-xs">
                    {rsLabel} across up to {residency.eligibleNodes.length} eligible node
                    {residency.eligibleNodes.length === 1 ? "" : "s"}
                    {residency.rsProfile
                      ? `, tolerates ${residency.rsProfile.tolerance} node failure${residency.rsProfile.tolerance === 1 ? "" : "s"}`
                      : ""}
                    .{residency.warningText ? ` ${residency.warningText}` : ""}
                  </Callout>
                )}

                {residency.redacted ? (
                  <p className="text-xs text-muted-foreground">
                    Eligible node compartments are redacted for your role.
                  </p>
                ) : (
                  <EligibleNodesChips nodes={residency.eligibleNodes} />
                )}
              </div>

              {metaEntries.length > 0 && (
                <div className="flex flex-col gap-2">
                  <Eyebrow>User metadata (x-amz-meta-*)</Eyebrow>
                  <FactList
                    ruled
                    wrap
                    keyClassName="w-32"
                    facts={metaEntries.map(([k, v]) => ({
                      k,
                      v: <span className="font-mono">{v}</span>,
                    }))}
                  />
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <a
                  href={dataS3DownloadHref(realmId, sessionId, bucket, objectKey)}
                  className={buttonVariants()}
                >
                  <DownloadIcon data-icon="inline-start" />
                  Download object
                </a>
              </div>
              {canWrite && (
                <EndSection
                  title="Delete object"
                  action="Delete object"
                  onAction={() => onDelete(objectKey)}
                >
                  Commits a signed tombstone manifest across the bucket&apos;s storage nodes.
                </EndSection>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function DeleteS3BucketDialog({
  realmId,
  sessionId,
  bucket,
  onDeleted,
  onClose,
}: {
  realmId: string
  sessionId: string
  bucket: string
  onDeleted: () => void
  onClose: () => void
}) {
  const del = useDeleteS3Bucket(realmId)
  const items: Consequence[] = [
    {
      key: "now",
      when: "Now",
      what: "Permanently deletes the bucket on the storage node.",
    },
    {
      key: "empty",
      when: "Refused",
      what: "Fails if any objects remain in the bucket. Delete all objects first.",
    },
    {
      key: "meta",
      when: "Metadata",
      what: "Guardian bucket registrations and ACL policies are not automatically removed.",
    },
  ]
  return (
    <ConfirmConsequenceDialog
      title={`Delete bucket ${bucket}?`}
      description="Permanently removes this physical S3 bucket from the storage node."
      items={items}
      confirmLabel="Delete bucket"
      pendingLabel="Deleting…"
      pending={del.isPending}
      error={del.error}
      flashMessage={`Deleted bucket ${bucket}`}
      onConfirm={() => del.mutateAsync({ sessionId, name: bucket })}
      onSuccess={onDeleted}
      onClose={onClose}
    />
  )
}

function DeleteS3ObjectDialog({
  realmId,
  sessionId,
  bucket,
  objectKey,
  onClose,
}: {
  realmId: string
  sessionId: string
  bucket: string
  objectKey: string
  onClose: () => void
}) {
  const del = useDeleteS3Object(realmId)
  return (
    <ConfirmConsequenceDialog
      title={`Delete ${objectKey}?`}
      description={`Removes this object from bucket ${bucket}.`}
      items={[
        { key: "now", when: "Now", what: "Writes and replicates a signed tombstone; reads return 404 immediately." },
        { key: "gc", when: "Shards", what: "Unreferenced encrypted shards are reclaimed on the next scrub GC pass." },
      ]}
      confirmLabel="Delete object"
      pendingLabel="Deleting…"
      pending={del.isPending}
      error={del.error}
      flashMessage={`Deleted ${objectKey}`}
      onConfirm={() => del.mutateAsync({ sessionId, bucket, key: objectKey })}
      onSuccess={onClose}
      onClose={onClose}
    />
  )
}
