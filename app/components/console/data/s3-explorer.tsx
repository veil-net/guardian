"use client"

import * as React from "react"
import {
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  KeyRoundIcon,
  PlugZapIcon,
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
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ConsequenceList } from "@/components/console/consequence-list"
import { CopyButton } from "@/components/console/copy-button"
import { ConnectNodeS3Dialog } from "@/components/console/data/connect-node-s3-dialog"
import { DataToolbar, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { EndSection } from "@/components/console/end-section"
import { ProblemText } from "@/components/console/form-field"
import {
  Eyebrow,
  FactList,
  linkText,
  Loading,
  PanelHeader,
  rowOpenProps,
  RowOpenButton,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { CopyCodeBlock } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import {
  closeS3SessionKeepalive,
  dataS3DownloadHref,
  dataS3Keys,
  useCloseS3Session,
  useCreateS3Bucket,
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
  resolveS3Endpoint,
  type ApiDataBucket,
  type ApiDataClusterNode,
  type ApiDataS3ObjectItem,
  type ApiDataS3Session,
} from "@/lib/guardian/data"
import { fdate, short } from "@/lib/guardian/format"

const dataPanelBody = "flex min-w-0 flex-col"

/**
 * In-console VeilNet S3 Object Explorer backed by an on-demand userspace
 * `anchord` (`StartForward`) bridge. Supports ephemeral session keys and
 * optional AES-256-GCM sealed per-node S3 credentials.
 */
export function S3ExplorerPanel({
  realmId,
  nodes,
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
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null)
  const [deletingKey, setDeletingKey] = React.useState<string | null>(null)
  const [uploadPercent, setUploadPercent] = React.useState<number | null>(null)
  const [autoError, setAutoError] = React.useState("")
  const autoTriedNodeRef = React.useRef<string | null>(null)
  const openSeqRef = React.useRef(0)
  const mountedRef = React.useRef(true)
  const activeNodeIdRef = React.useRef("")
  const sessionRef = React.useRef<ApiDataS3Session | null>(null)
  const uploadAbortRef = React.useRef<AbortController | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)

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
    setSelectedKey(null)
    setDeletingKey(null)
    setConnectOpen(false)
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
    mountedRef.current = true
    return () => {
      mountedRef.current = false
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
      const seq = ++openSeqRef.current
      void openMutateAsync({ nodeId: targetNodeId }).then(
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
    },
    [openMutateAsync]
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
  }, [session, selectedNode?.id])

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
  const putObject = usePutS3Object(realmId, activeSession?.sessionId ?? null, activeBucket)

  const registeredBucketsReady = !registeredBucketsPending && !registeredBucketsError
  const missingOnNode =
    bucketsQuery.isSuccess && registeredBucketsReady
      ? registeredBuckets.filter((rb) => !physicalBuckets.some((pb) => pb.name === rb.name))
      : []
  const unregisteredOnNode = bucketsQuery.isSuccess
    ? physicalBuckets.filter((pb) => !pb.registered)
    : []

  const q = search.trim().toLowerCase()
  const prefixes = (objectsQuery.data?.commonPrefixes ?? []).filter((p) => !q || p.toLowerCase().includes(q))
  const objects = (objectsQuery.data?.contents ?? []).filter((o) => !q || o.key.toLowerCase().includes(q))

  const crumbs = prefix.split("/").filter(Boolean)
  const resolved = selectedNode
    ? resolveS3Endpoint(selectedNode.dataS3Endpoint, selectedNode.overlayIpv6, selectedNode.address)
    : resolveS3Endpoint(null, null, null)

  function handleDisconnect() {
    if (!activeSession || sessionRef.current?.sessionId !== activeSession.sessionId) return
    const id = activeSession.sessionId
    abortUpload()
    openSeqRef.current += 1
    sessionRef.current = null
    setSession(null)
    setPrefix("")
    setSelectedKey(null)
    setDeletingKey(null)
    closeSession.mutate(id, {
      onError: (err) => g.flash(err.message),
    })
  }

  function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file || !activeBucket) return
    const key = `${prefix}${file.name}`
    uploadAbortRef.current?.abort()
    const controller = new AbortController()
    uploadAbortRef.current = controller
    setUploadPercent(file.size > 0 ? 0 : null)
    putObject.mutate(
      {
        key,
        file,
        signal: controller.signal,
        onProgress: ({ loaded, total }) => {
          if (controller.signal.aborted) return
          setUploadPercent(total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null)
        },
      },
      {
        onSuccess: () => {
          if (!controller.signal.aborted) g.flash(`Uploaded ${key}`)
        },
        onError: (err) => {
          if (!controller.signal.aborted) g.flash(err.message)
        },
        onSettled: () => {
          if (uploadAbortRef.current === controller) {
            uploadAbortRef.current = null
            setUploadPercent(null)
          }
        },
      }
    )
  }

  if (nodes.length === 0) {
    return (
      <Card className="gap-0 py-0">
        <PanelHeader title="S3 object explorer" meta="Direct browsing via an on-demand VeilNet bridge." />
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
              <Badge variant="secondary" className={cn(softBadge, "max-sm:hidden")} title={activeSession.targetAddr}>
                Bridge {short(activeSession.anchorId)}
              </Badge>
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
                <Button
                  size="sm"
                  disabled={openPending}
                  onClick={() => {
                    setAutoError("")
                    openSavedSession(selectedNode.id)
                  }}
                >
                  {openPending && <Spinner data-icon="inline-start" aria-hidden />}
                  Reconnect saved key
                </Button>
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
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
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
                Opening an S3 explorer session requires operator write access. Use the Buckets, Policies &amp; holds, and Activity views for read-only auditing.
              </p>
            )}
          </div>
        </Card>
      ) : (
        <>
          {(unregisteredOnNode.length > 0 || missingOnNode.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 border bg-muted px-4 py-2.5 text-xs">
              <StatusDot tone="ok" />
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
              {missingOnNode.map((rb) => (
                <span key={rb.id} className="inline-flex items-center gap-1.5 border bg-background px-2 py-0.5">
                  <span className="font-mono">{rb.name}</span>
                  <span className="text-foreground/60">not yet on node</span>
                  {canWrite && (
                    <Button
                      size="xs"
                      variant="link"
                      disabled={createPhysical.isPending}
                      className="h-auto px-0 dark:text-sidebar-primary"
                      onClick={() =>
                        createPhysical.mutate(
                          { sessionId: activeSession.sessionId, name: rb.name },
                          {
                            onSuccess: () => g.flash(`Created physical bucket ${rb.name}`),
                            onError: (err) => g.flash(err.message),
                          }
                        )
                      }
                    >
                      Create
                    </Button>
                  )}
                </span>
              ))}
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
                    setSelectedKey(null)
                    setDeletingKey(null)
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
                  <input ref={fileRef} type="file" className="hidden" onChange={handleUpload} />
                  <Button
                    size="sm"
                    disabled={!activeBucket || putObject.isPending}
                    onClick={() => fileRef.current?.click()}
                  >
                    {putObject.isPending ? (
                      <Spinner data-icon="inline-start" aria-hidden />
                    ) : (
                      <UploadIcon data-icon="inline-start" />
                    )}
                    {putObject.isPending
                      ? uploadPercent !== null
                        ? `Uploading… ${uploadPercent}%`
                        : "Uploading…"
                      : "Upload object"}
                  </Button>
                </div>
              )}
            </div>

            <DataToolbar>
              <TableSearch
                value={search}
                onChange={setSearch}
                placeholder="Filter keys in this prefix"
                label="Filter S3 keys"
              />
              <TableRefresh refresh={objectsRefresh} label="Refresh S3 objects" />
            </DataToolbar>

            <div className={dataPanelBody}>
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
              ) : prefixes.length === 0 && objects.length === 0 ? (
                <EmptyState title="No objects in this prefix">
                  Upload a file (large files automatically use 32 MiB chunked multipart uploads) or choose another bucket above.
                </EmptyState>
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
                          onClick={() => setSelectedKey(o.key)}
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
                        <TableRow key={o.key} {...rowOpenProps(() => setSelectedKey(o.key))}>
                          <TableCell className={tableCell}>
                            <RowOpenButton
                              name={o.key}
                              onOpen={() => setSelectedKey(o.key)}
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
                                        onClick={() => setDeletingKey(o.key)}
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
            setConnectOpen(false)
            g.flash(
              next.saved
                ? `Connected and sealed S3 key on ${selectedNode.name}`
                : `Connected to ${selectedNode.name}`
            )
          }}
          onCleared={() => {
            openSeqRef.current += 1
            abortUpload()
            const prev = sessionRef.current
            if (prev) {
              sessionRef.current = null
              closeS3SessionKeepalive(prev.realmId, prev.sessionId)
            }
            setSession(null)
            setSelectedKey(null)
            setDeletingKey(null)
            setConnectOpen(false)
          }}
          onClose={() => setConnectOpen(false)}
        />
      )}

      {selectedKey && activeSession && (
        <S3ObjectSheet
          realmId={realmId}
          sessionId={activeSession.sessionId}
          bucket={activeBucket}
          objectKey={selectedKey}
          canWrite={canWrite}
          onClose={() => setSelectedKey(null)}
          onDelete={(k) => {
            setSelectedKey(null)
            setDeletingKey(k)
          }}
        />
      )}

      {deletingKey && canWrite && activeSession && (
        <DeleteS3ObjectDialog
          realmId={realmId}
          sessionId={activeSession.sessionId}
          bucket={activeBucket}
          objectKey={deletingKey}
          onClose={() => setDeletingKey(null)}
        />
      )}
    </div>
  )
}

export { ConnectNodeS3Dialog }

function S3ObjectSheet({
  realmId,
  sessionId,
  bucket,
  objectKey,
  canWrite,
  onClose,
  onDelete,
}: {
  realmId: string
  sessionId: string
  bucket: string
  objectKey: string
  canWrite: boolean
  onClose: () => void
  onDelete: (key: string) => void
}) {
  const head = useS3ObjectHead(realmId, sessionId, bucket, objectKey)
  const metaEntries = Object.entries(head.data?.userMeta ?? {})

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
  const g = useConsole()
  const del = useDeleteS3Object(realmId, sessionId, bucket)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete {objectKey}?</DialogTitle>
          <DialogDescription>Removes this object from bucket {bucket}.</DialogDescription>
        </DialogHeader>
        <ConsequenceList
          items={[
            { key: "now", when: "Now", what: "Writes and replicates a signed tombstone; reads return 404 immediately." },
            { key: "gc", when: "Shards", what: "Unreferenced encrypted shards are reclaimed on the next scrub GC pass." },
          ]}
        />
        {del.error && <ProblemText>{del.error.message}</ProblemText>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={del.isPending}
            onClick={() =>
              del.mutate(objectKey, {
                onSuccess: () => {
                  g.flash(`Deleted ${objectKey}`)
                  onClose()
                },
              })
            }
          >
            {del.isPending ? "Deleting…" : "Delete object"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
