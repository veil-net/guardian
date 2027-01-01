"use client"

import * as React from "react"
import Link from "next/link"
import { FolderOpenIcon, InfoIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { TabsContent } from "@/components/ui/tabs"
import { CopyCodeBlock } from "@/components/console/views/data-shared"
import { CopyButton } from "@/components/console/copy-button"
import {
  FactList,
  Segmented,
  StatusDot,
  UnderlineTabs,
} from "@/components/console/primitives"
import {
  cliStartS3GatewayLines,
  resolveS3Endpoint,
  S3_CREDENTIALS_PATH,
  S3_DEFAULT_REGION,
  s3AwsCliLines,
  s3ConfluxDataLines,
  s3RcloneLines,
  s3SdkLines,
  type ApiDataBucket,
  type ApiDataClusterNode,
} from "@/lib/guardian/data"
import { softBadge } from "@/components/console/primitives"

export function s3ExplorerHref(opts: {
  realmId?: string | null
  nodeId?: string | null
  bucket?: string | null
}): string {
  const qs = new URLSearchParams()
  if (opts.realmId && opts.realmId !== "all") qs.set("realm", opts.realmId)
  if (opts.nodeId) qs.set("node", opts.nodeId)
  if (opts.bucket) qs.set("bucket", opts.bucket)
  const s = qs.toString()
  return s ? `/data/explorer?${s}` : "/data/explorer"
}

type ClientTab = "aws" | "rclone" | "sdk" | "conflux"
type AccessPath = "overlay" | "loopback"

/**
 * Contextual "External S3 client" drawer: resolves a storage node's deterministic
 * VeilNet overlay IPv6 URL, explains the two-layer auth model (host-local SigV4
 * keys + overlay AnchorID ACLs), and renders copy-ready client profiles.
 */
export function ConnectS3Sheet({
  open,
  onOpenChange,
  nodes,
  buckets,
  initialNodeId,
  initialBucket,
  realmLabel,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  nodes: ApiDataClusterNode[]
  buckets: ApiDataBucket[]
  initialNodeId?: string | null
  initialBucket?: string
  realmLabel: (realmId: string) => string
}) {
  const [nodeId, setNodeId] = React.useState(initialNodeId ?? "")
  const [bucket, setBucket] = React.useState(initialBucket ?? "")
  const [path, setPath] = React.useState<AccessPath>("overlay")
  const [tab, setTab] = React.useState<ClientTab>("aws")

  const [prevInit, setPrevInit] = React.useState(`${open}|${initialNodeId ?? ""}|${initialBucket ?? ""}`)
  const curInit = `${open}|${initialNodeId ?? ""}|${initialBucket ?? ""}`
  if (curInit !== prevInit) {
    setPrevInit(curInit)
    if (open) {
      setNodeId(initialNodeId ?? nodes[0]?.id ?? "")
      setBucket(initialBucket ?? buckets[0]?.name ?? "")
    }
  }

  const selectedNode = nodes.find((n) => n.id === nodeId) ?? nodes[0] ?? null
  const resolved = selectedNode
    ? resolveS3Endpoint(selectedNode.dataS3Endpoint, selectedNode.overlayIpv6, selectedNode.address)
    : resolveS3Endpoint(null, null, null)

  const effectiveUrl =
    path === "loopback"
      ? resolved.loopbackUrl
      : resolved.mode === "host" && resolved.directUrl
        ? resolved.directUrl
        : resolved.overlayUrl ?? resolved.overlayIpv4Url ?? resolved.loopbackUrl

  const altEndpointUrl =
    path === "overlay" && resolved.mode === "overlay" && resolved.overlayUrl && resolved.overlayIpv4Url
      ? resolved.overlayIpv4Url
      : null

  const scopedBuckets = selectedNode
    ? buckets.filter((b) => b.realmId === selectedNode.realmId)
    : buckets
  const targetBucket = scopedBuckets.some((b) => b.name === bucket)
    ? bucket
    : scopedBuckets[0]?.name ?? bucket

  const awsLines = s3AwsCliLines(effectiveUrl, targetBucket, S3_DEFAULT_REGION, altEndpointUrl)
  const rcloneLines = s3RcloneLines(effectiveUrl, targetBucket, S3_DEFAULT_REGION)
  const sdkLines = s3SdkLines(effectiveUrl, targetBucket, S3_DEFAULT_REGION)
  const confluxLines = s3ConfluxDataLines(targetBucket)

  const snippetLines =
    tab === "aws" ? awsLines : tab === "rclone" ? rcloneLines : tab === "sdk" ? sdkLines : confluxLines

  const startLines = cliStartS3GatewayLines({
    zone: selectedNode?.dataZone,
    s3Listen: selectedNode?.dataS3Endpoint ?? "overlay:9000",
    maxSize: selectedNode?.dataMaxSize,
    genesis: selectedNode?.role === "genesis",
  })

  const explorerHref = s3ExplorerHref({
    realmId: selectedNode?.realmId ?? null,
    nodeId: selectedNode?.id ?? null,
    bucket: targetBucket || null,
  })

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span>External S3 client</span>
            {resolved.configured && (
              <Badge variant="secondary" className={softBadge}>
                {resolved.mode === "overlay" ? "Overlay listener" : "Host listener"}
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription>
            Set up AWS CLI, rclone, restic, or S3 SDKs outside Guardian using host-local SigV4 keys and overlay identity ACLs.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-col gap-5 px-4 pb-8 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border border-border bg-muted/40 px-3 py-2.5 text-xs">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-foreground">
              <FolderOpenIcon aria-hidden className="size-4 shrink-0 text-primary dark:text-sidebar-primary" />
              <span>Browse, upload, and manage objects directly inside Guardian</span>
            </span>
            <Link
              href={explorerHref}
              prefetch={false}
              onClick={() => onOpenChange(false)}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Open S3 browser
            </Link>
          </div>

          {nodes.length === 0 ? (
            <div className="flex gap-2.5 border bg-muted px-3 py-3 text-xs/relaxed">
              <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground/60" />
              <div className="flex flex-col gap-1">
                <b className="font-semibold">No storage nodes in scope</b>
                <p className="text-foreground/60">
                  Commission a storage node first, then start its S3 gateway with <span className="font-mono">--s3-listen overlay:9000</span>.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="s3-node">Storage node</FieldLabel>
                  <NativeSelect
                    id="s3-node"
                    value={selectedNode?.id ?? ""}
                    onChange={(e) => setNodeId(e.target.value)}
                  >
                    {nodes.map((n) => (
                      <NativeSelectOption key={n.id} value={n.id}>
                        {n.name} ({realmLabel(n.realmId)}{n.dataZone ? ` · ${n.dataZone}` : ""})
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="s3-bucket">Target bucket (optional)</FieldLabel>
                  <NativeSelect
                    id="s3-bucket"
                    value={targetBucket}
                    onChange={(e) => setBucket(e.target.value)}
                  >
                    {scopedBuckets.length === 0 ? (
                      <NativeSelectOption value="">&lt;bucket&gt;</NativeSelectOption>
                    ) : (
                      scopedBuckets.map((b) => (
                        <NativeSelectOption key={b.id} value={b.name}>
                          {b.name}
                        </NativeSelectOption>
                      ))
                    )}
                  </NativeSelect>
                </Field>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">Client path</span>
                <Segmented
                  label="Client connection path"
                  value={path}
                  onValueChange={setPath}
                  items={[
                    { value: "overlay", label: "VeilNet overlay" },
                    { value: "loopback", label: "Node loopback" },
                  ]}
                />
              </div>

              {!resolved.configured && (
                <div className="flex flex-col gap-2.5 border bg-muted p-3 text-xs/relaxed">
                  <div className="flex items-start gap-2">
                    <StatusDot tone="warn" className="mt-1.5" />
                    <div className="min-w-0 flex-1">
                      <b className="font-semibold">No S3 listener hint recorded on {selectedNode?.name}.</b>{" "}
                      <span className="text-foreground/60">
                        Start the gateway on the host first (keep credentials outside <span className="font-mono">/var/lib/.conflux</span>, <span className="font-mono">/tmp</span>, and <span className="font-mono">/home</span>).
                      </span>
                    </div>
                  </div>
                  <CopyCodeBlock prompt lines={startLines} label="Copy start gateway commands" />
                </div>
              )}

              <FactList
                ruled
                wrap
                keyClassName="w-32"
                facts={[
                  {
                    k: "Endpoint URL",
                    v: (
                      <span className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 wrap-anywhere">{effectiveUrl}</span>
                        <CopyButton value={effectiveUrl} label="Copy endpoint URL" />
                      </span>
                    ),
                  },
                  ...(altEndpointUrl
                    ? [
                        {
                          k: "IPv4 URL",
                          v: (
                            <span className="flex items-center gap-1.5">
                              <span className="min-w-0 flex-1 wrap-anywhere">{altEndpointUrl}</span>
                              <CopyButton value={altEndpointUrl} label="Copy IPv4 endpoint URL" />
                            </span>
                          ),
                        },
                      ]
                    : []),
                  {
                    k: "SigV4 region",
                    v: (
                      <span className="flex items-center gap-1.5">
                        <span>{S3_DEFAULT_REGION}</span>
                        <CopyButton value={S3_DEFAULT_REGION} label="Copy region" />
                      </span>
                    ),
                  },
                  {
                    k: "Addressing",
                    v: "Path-style only (http://host:port/bucket/key)",
                  },
                  {
                    k: "Layer 1 · Keys",
                    v: `Persistent on ${selectedNode?.name ?? "host"} — export via ${S3_CREDENTIALS_PATH}`,
                  },
                  {
                    k: "Layer 2 · ACL",
                    v:
                      path === "overlay"
                        ? "Client node’s AnchorID, realm, and compartments over the overlay"
                        : `Local loopback resolves to ${selectedNode?.name ?? "this node"}’s own AnchorID`,
                  },
                ]}
              />

              <UnderlineTabs
                label="S3 client snippets"
                value={tab}
                onValueChange={setTab}
                items={[
                  { value: "aws", label: "AWS CLI" },
                  { value: "rclone", label: "rclone" },
                  { value: "sdk", label: "SDKs" },
                  { value: "conflux", label: "Conflux" },
                ]}
                panels={
                  <div className="pt-3">
                    <TabsContent value={tab} className="mt-0 flex flex-col gap-2">
                      <CopyCodeBlock lines={snippetLines} label={`Copy ${tab} snippet`} />
                      {tab === "aws" && (
                        <p className="text-xs text-muted-foreground">
                          Native <span className="font-mono">aws-chunked</span> streaming SigV4 is supported — no checksum override needed.
                        </p>
                      )}
                      {tab === "conflux" && (
                        <p className="text-xs text-muted-foreground">
                          Run directly on any storage node host; bypasses HTTP S3 and signs requests with the host&apos;s Anchor identity.
                        </p>
                      )}
                    </TabsContent>
                  </div>
                }
              />

              <p className="border-t pt-3 text-xs text-muted-foreground">
                Gateway notes: plain <span className="font-mono">http://</span> (end-to-end encrypted by Anchor&apos;s ML-KEM-1024 + AES-256-GCM overlay), unlimited streaming object size (bounded by node quota &amp; free disk space), and dual-stack IPv6 + overlay IPv4 when configured.
              </p>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
