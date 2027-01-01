"use client"

import * as React from "react"
import Link from "next/link"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  FolderOpenIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ChoiceList } from "@/components/console/choice-list"
import { s3ExplorerHref } from "@/components/console/data/connect-s3-sheet"
import { ResidencyPicker } from "@/components/console/data/residency-picker"
import { IdpProvenanceBadge } from "@/components/console/idp/policy-mappings-panel"
import { CopyCodeBlock, dataRealmLabelWithAnchor } from "@/components/console/views/data-shared"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, problemOf, ProblemText, type FieldProblem } from "@/components/console/form-field"
import { LabelWithInfo } from "@/components/console/info-tip"
import {
  Callout,
  softBadge,
  StatusDot,
} from "@/components/console/primitives"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
import {
  useCreateDataAcl,
  useCreateDataBucket,
  useCreateDataFreeze,
  useDataCluster,
  useDeleteDataAcl,
  useSimulateDataAcl,
  useUpdateDataAcl,
  useUpdateDataBucket,
} from "@/hooks/use-data"
import { useCloseS3Session, useCreateS3Bucket, useOpenS3Session } from "@/hooks/use-data-s3"
import {
  cliCreateBucket,
  cliSeedLures,
  DATA_FREEZE_TTL_PRESETS,
  DATA_OP_LABELS,
  DATA_OPS,
  erasureProfileForNodes,
  policyGrantsBridgeAdmin,
  realmAnchorPath,
  sortDataAclRules,
  validateBucketName,
  validateKeyPrefix,
  type ApiDataAcl,
  type ApiDataAclPeerKind,
  type ApiDataAclRule,
  type ApiDataAclSpec,
  type ApiDataBucket,
  type ApiDataClusterNode,
  type ApiDataOpKind,
  type ApiDataSimulationResult,
} from "@/lib/guardian/data"
import { fdate, getNow, short } from "@/lib/guardian/format"
import { evaluateBucketResidency, formatResidencySummary, isIdpRuleId } from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"

type BucketPreset = "realm-rw" | "read-only" | "compartment" | "canary" | "inherit"
type PolicyPreset = "full" | "rw" | "ro" | "custom"

const FULL_OPS: ApiDataOpKind[] = ["get", "put", "list", "delete", "admin"]
const RW_OPS: ApiDataOpKind[] = ["get", "put", "list"]
const RO_OPS: ApiDataOpKind[] = ["get", "list"]

const BUCKET_PRESET_DEFAULT_OPS: Record<Exclude<BucketPreset, "inherit" | "canary">, ApiDataOpKind[]> = {
  "realm-rw": FULL_OPS,
  "read-only": RO_OPS,
  compartment: FULL_OPS,
}

function makePolicyPresetRules(preset: PolicyPreset, realmAnchorId: string): ApiDataAclRule[] {
  switch (preset) {
    case "full":
      return [
        {
          id: "realm-full",
          action: "allow",
          peerKind: "realm",
          realmId: realmAnchorId,
          ops: [...FULL_OPS],
          priority: 100,
        },
      ]
    case "rw":
      return [
        {
          id: "realm-rw",
          action: "allow",
          peerKind: "realm",
          realmId: realmAnchorId,
          ops: [...RW_OPS],
          priority: 100,
        },
      ]
    case "ro":
      return [
        {
          id: "realm-read",
          action: "allow",
          peerKind: "realm",
          realmId: realmAnchorId,
          ops: [...RO_OPS],
          priority: 100,
        },
      ]
    case "custom":
      return []
  }
}

const THROUGHPUT_PRESETS = [
  { id: "unlimited", label: "Unlimited", opsPerSec: 0, maxConcurrentStreams: 0 },
  { id: "balanced", label: "Balanced (500 ops/s · 64 streams)", opsPerSec: 500, maxConcurrentStreams: 64 },
  { id: "strict", label: "Strict (100 ops/s · 16 streams)", opsPerSec: 100, maxConcurrentStreams: 16 },
] as const

const EXPIRY_PRESETS = [
  { value: "none", label: "No expiry", ms: 0 },
  { value: "24h", label: "24 hours", ms: 86_400_000 },
  { value: "7d", label: "7 days", ms: 7 * 86_400_000 },
  { value: "30d", label: "30 days", ms: 30 * 86_400_000 },
] as const

const BUCKET_STEPS: Step[] = [
  { id: "identity", label: "Identity" },
  { id: "preset", label: "Policy preset" },
  { id: "guardrails", label: "Guardrails" },
  { id: "review", label: "Review" },
]

const POLICY_STEPS: Step[] = [
  { id: "posture", label: "Posture" },
  { id: "rules", label: "Access rules" },
  { id: "residency", label: "Residency & traps" },
  { id: "review", label: "Review & test" },
]

const FREEZE_STEPS: Step[] = [
  { id: "mode", label: "Action" },
  { id: "scope", label: "Scope & duration" },
  { id: "confirm", label: "Confirm" },
]

function presetToSpec(opts: {
  bucket: string
  preset: BucketPreset
  ops: ApiDataOpKind[]
  realmAnchorId: string
  writerNodeAnchor: string
  compartment: string
  prefix: string
  residencyRealms?: string[]
  residencyTaints?: string[]
}): ApiDataAclSpec | null {
  const base: ApiDataAclSpec = {
    id: `acl-${opts.bucket || "default"}`.slice(0, 64),
    bucket: opts.bucket,
    defaultDeny: true,
    rules: [],
    residencyTaints: [...(opts.residencyTaints ?? [])],
    residencyRealms: [...(opts.residencyRealms ?? [])],
    canaryBucket: false,
    canaryPrefixes: [],
    requireJitDekWrap: false,
    opsPerSec: 0,
    maxConcurrentStreams: 0,
  }
  switch (opts.preset) {
    case "inherit":
      return null
    case "realm-rw":
      return {
        ...base,
        rules: [
          {
            id: "realm-rw",
            action: "allow",
            peerKind: "realm",
            realmId: opts.realmAnchorId,
            ...(opts.prefix ? { keyPrefix: opts.prefix } : {}),
            ops: opts.ops,
            priority: 100,
          },
        ],
      }
    case "read-only":
      return {
        ...base,
        rules: [
          ...(opts.writerNodeAnchor
            ? [
                {
                  id: "writer-allow",
                  action: "allow" as const,
                  peerKind: "id" as const,
                  peerId: opts.writerNodeAnchor,
                  ...(opts.prefix ? { keyPrefix: opts.prefix } : {}),
                  ops: ["get", "put", "list", "admin"] as ApiDataOpKind[],
                  priority: 200,
                },
              ]
            : []),
          {
            id: "realm-read",
            action: "allow",
            peerKind: "realm",
            realmId: opts.realmAnchorId,
            ops: opts.ops,
            priority: 100,
          },
        ],
      }
    case "compartment":
      return {
        ...base,
        residencyTaints:
          opts.residencyTaints && opts.residencyTaints.length > 0
            ? [...opts.residencyTaints]
            : opts.compartment
              ? [opts.compartment]
              : [],
        rules: [
          {
            id: "compartment-rw",
            action: "allow",
            peerKind: "taint",
            taint: opts.compartment || "restricted",
            ...(opts.prefix ? { keyPrefix: opts.prefix } : {}),
            ops: opts.ops,
            priority: 150,
          },
        ],
      }
    case "canary":
      return {
        ...base,
        canaryBucket: true,
        opsPerSec: 100,
        maxConcurrentStreams: 16,
        rules: [],
      }
  }
}

/**
 * Guided 4-step bucket registration wizard (+ post-commit host CLI handoff).
 */
export function RegisterBucketWizard({
  realmId,
  initialName = "",
  savedKeyNode = null,
  storageNodeCount,
  hasRealmDefaultAcl,
  onClose,
  onCreated,
  onConnectS3,
}: {
  realmId: string
  initialName?: string
  savedKeyNode?: ApiDataClusterNode | null
  storageNodeCount: number
  hasRealmDefaultAcl: boolean
  onClose: () => void
  onCreated: (bucket: ApiDataBucket) => void
  onConnectS3: (bucketName: string) => void
}) {
  const g = useConsole()
  const mountedRef = useMountedRef()
  const submitInFlightRef = React.useRef(false)
  const realm = g.realms.find((r) => r.id === realmId)
  const realmDisplay = dataRealmLabelWithAnchor(g.realms, g.realmLabel, realmId)
  const realmPath = realmAnchorPath(g.realms, realmId)
  const realmNodes = g.nodes.filter((n) => n.realm === realmId && n.status === "active" && !n.observer)
  const createBucket = useCreateDataBucket(realmId)
  const updateBucket = useUpdateDataBucket(realmId)
  const createAcl = useCreateDataAcl(realmId)
  const updateAcl = useUpdateDataAcl(realmId)
  const deleteAcl = useDeleteDataAcl(realmId)
  const createFreeze = useCreateDataFreeze(realmId)
  const openS3 = useOpenS3Session(realmId)
  const createS3Bucket = useCreateS3Bucket(realmId)
  const closeS3 = useCloseS3Session(realmId)
  const cluster = useDataCluster("all", g.can.dataRead && Boolean(realmId))
  const clusterNodes = React.useMemo(() => cluster.data?.nodes ?? [], [cluster.data?.nodes])
  const steps = useSteps(BUCKET_STEPS.length)

  const initialErasure = erasureProfileForNodes(storageNodeCount)
  const [name, setName] = React.useState(initialName)
  const [description, setDescription] = React.useState("")
  const [resilienceNote, setResilienceNote] = React.useState(`${initialErasure.label} auto`)
  const [createPhysical, setCreatePhysical] = React.useState(Boolean(savedKeyNode) && !initialName)
  const [preset, setPreset] = React.useState<BucketPreset>("realm-rw")
  const [presetOps, setPresetOps] = React.useState<ApiDataOpKind[]>([
    ...BUCKET_PRESET_DEFAULT_OPS["realm-rw"],
  ])
  const [writerNode, setWriterNode] = React.useState(realmNodes[0]?.anchor ?? "")
  const [compartment, setCompartment] = React.useState(realm?.name ?? "office")
  const [residencyRealms, setResidencyRealms] = React.useState<string[]>([])
  const [residencyTaints, setResidencyTaints] = React.useState<string[]>([])
  const [prefix, setPrefix] = React.useState("")
  const [requireJit, setRequireJit] = React.useState(false)
  const [initialWorm, setInitialWorm] = React.useState(false)
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const [registeredBucket, setRegisteredBucket] = React.useState<ApiDataBucket | null>(null)
  const [publishedAcl, setPublishedAcl] = React.useState<{ id: string; bucket: string; key: string } | null>(null)
  const [createdBucket, setCreatedBucket] = React.useState<ApiDataBucket | null>(null)
  const [physicalCreatedFor, setPhysicalCreatedFor] = React.useState<string | null>(null)
  const physicalCreated = Boolean(createdBucket && physicalCreatedFor === createdBucket.name)

  const residencyEval = React.useMemo(
    () =>
      evaluateBucketResidency(clusterNodes, g.realms, {
        residencyRealms: preset === "inherit" ? [] : residencyRealms,
        residencyTaints: preset === "inherit" ? [] : residencyTaints,
      }),
    [clusterNodes, g.realms, preset, residencyRealms, residencyTaints]
  )
  const effectiveNodeCount =
    preset === "inherit" ? storageNodeCount : residencyEval.eligibleNodes.length
  const erasure = erasureProfileForNodes(effectiveNodeCount)

  const draftPresetSpec = presetToSpec({
    bucket: name.trim(),
    preset,
    ops: presetOps,
    realmAnchorId: realm?.anchorRealmId ?? "",
    writerNodeAnchor: writerNode,
    compartment: compartment.trim(),
    prefix: prefix.trim(),
    residencyRealms,
    residencyTaints,
  })
  const showBucketAdminWarning =
    Boolean(draftPresetSpec) &&
    preset !== "canary" &&
    !policyGrantsBridgeAdmin(draftPresetSpec!, realmPath)

  const pending =
    createBucket.isPending ||
    updateBucket.isPending ||
    createAcl.isPending ||
    updateAcl.isPending ||
    deleteAcl.isPending ||
    createFreeze.isPending ||
    openS3.isPending ||
    createS3Bucket.isPending ||
    closeS3.isPending

  function handleClose() {
    if (pending || submitInFlightRef.current) return
    onClose()
  }

  function check(at: number): FieldProblem | null {
    if (at === 0) {
      const err = validateBucketName(name.trim())
      if (err) return { field: "rb-name", message: err }
    }
    if (at === 2) {
      if (prefix.trim()) {
        const pErr = validateKeyPrefix(prefix.trim())
        if (pErr) return { field: "rb-prefix", message: pErr }
      }
      if (preset === "compartment" && !compartment.trim()) {
        return { field: "rb-comp", message: "Enter a compartment taint label." }
      }
      if (preset !== "inherit" && preset !== "canary" && presetOps.length === 0) {
        return { field: "rb-ops", message: "Select at least one allowed operation." }
      }
    }
    return null
  }

  async function submit() {
    if (pending || submitInFlightRef.current) return
    const p0 = check(0)
    if (p0) {
      steps.go(0)
      return setProblem(p0)
    }
    const p2 = check(2)
    if (p2) {
      steps.go(2)
      return setProblem(p2)
    }
    const bucketName = name.trim()
    setError("")
    submitInFlightRef.current = true
    try {
      let created: ApiDataBucket
      if (registeredBucket && registeredBucket.name === bucketName) {
        const nextDesc = description.trim()
        const nextRes = resilienceNote.trim()
        const changed =
          (nextDesc || null) !== (registeredBucket.description ?? null) ||
          (nextRes || null) !== (registeredBucket.resilienceNote ?? null)
        if (changed) {
          created = await updateBucket.mutateAsync({
            bucketId: registeredBucket.id,
            body: { description: nextDesc, resilienceNote: nextRes },
          })
          if (!mountedRef.current) return
          setRegisteredBucket(created)
        } else {
          created = registeredBucket
        }
      } else {
        created = await createBucket.mutateAsync({
          name: bucketName,
          description: description.trim() || undefined,
          resilienceNote: resilienceNote.trim() || undefined,
        })
        if (!mountedRef.current) return
        setRegisteredBucket(created)
      }
      // Create the physical S3 bucket BEFORE publishing restrictive ACLs or WORM
      // holds so a newly registered bucket cannot lock itself out on creation.
      if (createPhysical && savedKeyNode && physicalCreatedFor !== bucketName) {
        const sess = await openS3.mutateAsync({ nodeId: savedKeyNode.id })
        try {
          await createS3Bucket.mutateAsync({ sessionId: sess.sessionId, name: bucketName })
          if (mountedRef.current) setPhysicalCreatedFor(bucketName)
        } finally {
          await closeS3.mutateAsync(sess.sessionId).catch(() => undefined)
        }
        if (!mountedRef.current) return
      }
      const spec = presetToSpec({
        bucket: bucketName,
        preset,
        ops: presetOps,
        realmAnchorId: realm?.anchorRealmId ?? "",
        writerNodeAnchor: writerNode,
        compartment: compartment.trim(),
        prefix: prefix.trim(),
        residencyRealms,
        residencyTaints,
      })
      if (spec) {
        spec.requireJitDekWrap = requireJit
        const aclKey = JSON.stringify({ bucket: bucketName, spec })
        if (!publishedAcl || publishedAcl.bucket !== bucketName) {
          const acl = await createAcl.mutateAsync({
            name: `${bucketName} ACL`,
            spec,
          })
          if (!mountedRef.current) return
          setPublishedAcl({ id: acl.id, bucket: bucketName, key: aclKey })
        } else if (publishedAcl.key !== aclKey) {
          const acl = await updateAcl.mutateAsync({
            aclId: publishedAcl.id,
            body: { name: `${bucketName} ACL`, spec },
          })
          if (!mountedRef.current) return
          setPublishedAcl({ id: acl.id, bucket: bucketName, key: aclKey })
        }
      } else if (publishedAcl?.bucket === bucketName) {
        await deleteAcl.mutateAsync(publishedAcl.id)
        if (!mountedRef.current) return
        setPublishedAcl(null)
      }
      if (initialWorm) {
        await createFreeze.mutateAsync({
          bucket: bucketName,
          suspect: "",
          reason: "Initial WORM retention hold enabled at registration",
          notAfter: null,
        })
        if (!mountedRef.current) return
      }
      if (!mountedRef.current) return
      g.flash(`Registered ${created.name}`)
      setCreatedBucket(created)
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      submitInFlightRef.current = false
    }
  }

  if (createdBucket) {
    const cliLines = [
      cliCreateBucket(createdBucket.name),
      ...(preset === "canary" ? [cliSeedLures(createdBucket.name, "corp")] : []),
    ]
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className={stepsDialog}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <StatusDot tone="ok" className="size-2.5" />
              <span>{createdBucket.name} registered</span>
            </DialogTitle>
            <DialogDescription>
              {physicalCreated
                ? `Physical bucket created on ${savedKeyNode?.name ?? "the storage node"} via its sealed S3 key.`
                : "Run the command below on any storage node host to create the physical bucket shards."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-1 text-sm">
            <div className="flex gap-2.5 border bg-muted px-3 py-2.5 text-xs/relaxed">
              <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary dark:text-sidebar-primary" />
              <span>
                Metadata{preset !== "inherit" ? " and ACL policy" : ""}
                {initialWorm ? " and WORM hold" : ""}
                {physicalCreated ? " and physical S3 bucket" : ""} published.
              </span>
            </div>
            {(!physicalCreated || preset === "canary") && (
              <CopyCodeBlock
                prompt
                lines={
                  physicalCreated
                    ? [cliSeedLures(createdBucket.name, "corp")]
                    : cliLines
                }
                label="Copy bucket initialization commands"
              />
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                onCreated(createdBucket)
                onConnectS3(createdBucket.name)
              }}
            >
              External S3 client
            </Button>
            <Link
              href={s3ExplorerHref({ realmId, bucket: createdBucket.name })}
              onClick={() => onCreated(createdBucket)}
              className={buttonVariants({ variant: "outline" })}
            >
              <FolderOpenIcon data-icon="inline-start" aria-hidden />
              Open S3 browser
            </Link>
            <Button onClick={() => onCreated(createdBucket)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  const presetLabels: Record<BucketPreset, string> = {
    "realm-rw": "Realm read & write",
    "read-only": "Read-only archive",
    compartment: "Compartment-isolated vault",
    canary: "Canary honeypot",
    inherit: hasRealmDefaultAcl ? "Inherit realm default" : "No ACL (configure later)",
  }

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className={stepsDialog}>
        <StepsForm
          title="Register bucket"
          description={`Register metadata and publish an initial access policy in ${realmDisplay}.`}
          steps={BUCKET_STEPS}
          flow={steps}
          check={check}
          onSubmit={() => void submit()}
          submitLabel="Register and publish"
          pendingLabel="Publishing…"
          pending={pending}
          error={error}
          setError={setError}
          setProblem={setProblem}
        >
          {steps.at === 0 && (
            <FieldGroup>
              <FormField
                id="rb-name"
                label="Bucket name"
                hint={
                  registeredBucket
                    ? "Bucket metadata registered; retrying remaining steps."
                    : "Lowercase letters, digits, hyphens, dots (1–63)."
                }
                problem={problemOf(problem, "rb-name")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={name}
                    disabled={Boolean(registeredBucket)}
                    onChange={(e) => {
                      setName(e.target.value)
                      setProblem(null)
                    }}
                    placeholder="mission-archives"
                    autoFocus
                  />
                )}
              </FormField>
              <FormField id="rb-desc" label="Description" optional hint="Purpose or owning team.">
                {(aria) => (
                  <Input
                    {...aria}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Encrypted reports and mission artifacts"
                  />
                )}
              </FormField>
              {savedKeyNode && (
                <Field orientation="horizontal">
                  <Checkbox
                    id="rb-physical"
                    checked={createPhysical}
                    onCheckedChange={(v) => setCreatePhysical(v === true)}
                  />
                  <FieldContent>
                    <FieldLabel htmlFor="rb-physical">
                      Create physical bucket on {savedKeyNode.name} now
                    </FieldLabel>
                    <FieldDescription>
                      Uses the node&apos;s sealed S3 key via an ephemeral VeilNet bridge.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              )}
              <FormField
                id="rb-res"
                label="Resilience note"
                optional
                info={{
                  label: "About Reed-Solomon placement",
                  text: `Anchor computes shard counts automatically from eligible storage nodes. With ${storageNodeCount} storage node${storageNodeCount === 1 ? "" : "s"} in this realm, new objects use ${erasure.label}.`,
                }}
                hint={`${erasure.label} auto · ${erasure.detail}`}
                after={
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {[`${erasure.label} auto`, "RS(2, 1) cross-zone", "WORM archival"].map((chip) => (
                      <Button
                        key={chip}
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setResilienceNote(chip)}
                      >
                        {chip}
                      </Button>
                    ))}
                  </div>
                }
              >
                {(aria) => (
                  <Input
                    {...aria}
                    value={resilienceNote}
                    onChange={(e) => setResilienceNote(e.target.value)}
                  />
                )}
              </FormField>
            </FieldGroup>
          )}

          {steps.at === 1 && (
            <ChoiceList
              name="rb-preset"
              legend="Access policy preset"
              info={{
                label: "About policy presets",
                text: "Presets compile into a standard PolicyDataACL replicated to storage nodes in this realm. You can customize rules at any time.",
              }}
              value={preset}
              onChange={(v) => {
                const next = v as BucketPreset
                setPreset(next)
                if (next !== "inherit" && next !== "canary") {
                  setPresetOps([...BUCKET_PRESET_DEFAULT_OPS[next]])
                }
                if (next === "compartment") {
                  const trimmed = compartment.trim()
                  if (trimmed) {
                    setResidencyTaints((prev) => (prev.length > 0 ? prev : [trimmed]))
                  }
                }
              }}
              choices={[
                {
                  value: "realm-rw",
                  title: "Realm read & write",
                  detail: "Default deny; allows get, put, list, delete, and admin for nodes in this realm.",
                  aside: <Badge variant="secondary" className={softBadge}>Recommended</Badge>,
                },
                {
                  value: "read-only",
                  title: "Read-only archive",
                  detail: "Default deny; realm reads freely, one writer node may upload and manage keys.",
                },
                {
                  value: "compartment",
                  title: "Compartment-isolated vault",
                  detail: "Restricts access and shard residency to a single compartment taint.",
                },
                {
                  value: "canary",
                  title: "Canary honeypot",
                  detail: "Flags every operation as CANARY_HIT; pairs with conflux data -seed-lures.",
                  aside: <Badge variant="outline" className={toneBadge.bad}>Trap</Badge>,
                },
                {
                  value: "inherit",
                  title: hasRealmDefaultAcl ? "Inherit realm default" : "Configure policy later",
                  detail: hasRealmDefaultAcl
                    ? "Falls back to this realm's default PolicyDataACL."
                    : "No bucket ACL published now — unprotected buckets allow all realm members.",
                },
              ]}
            />
          )}

          {steps.at === 2 && (
            <FieldGroup>
              {preset === "read-only" && (
                <Field>
                  <FieldLabel htmlFor="rb-writer">Authorized writer node</FieldLabel>
                  <NativeSelect id="rb-writer" value={writerNode} onChange={(e) => setWriterNode(e.target.value)}>
                    {realmNodes.map((n) => (
                      <NativeSelectOption key={n.id} value={n.anchor}>
                        {n.name} ({short(n.anchor)})
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              {preset === "compartment" && (
                <FormField
                  id="rb-comp"
                  label="Compartment (taint)"
                  hint="Applied to both access rule and shard residency."
                  problem={problemOf(problem, "rb-comp")}
                >
                  {(aria) => (
                    <Input
                      {...aria}
                      className="font-mono"
                      value={compartment}
                      onChange={(e) => {
                        const next = e.target.value
                        const prevTrimmed = compartment.trim()
                        setCompartment(next)
                        setResidencyTaints((prev) => {
                          const nextTrimmed = next.trim()
                          if (prev.length === 0) return nextTrimmed ? [nextTrimmed] : []
                          if (prev.length === 1 && prev[0] === prevTrimmed) {
                            return nextTrimmed ? [nextTrimmed] : []
                          }
                          return prev
                        })
                        setProblem(null)
                      }}
                      placeholder="office"
                    />
                  )}
                </FormField>
              )}
              {preset !== "inherit" && preset !== "canary" && (
                <Field>
                  <FieldLabel>
                    {preset === "read-only" ? "Realm reader operations" : "Allowed operations"}
                  </FieldLabel>
                  <div className="flex flex-wrap gap-3 text-xs">
                    {DATA_OPS.map((op) => (
                      <label key={op} className="flex items-center gap-1.5">
                        <Checkbox
                          checked={presetOps.includes(op)}
                          onCheckedChange={(v) => {
                            setProblem(null)
                            setPresetOps((prev) =>
                              v === true
                                ? ([...new Set([...prev, op])] as ApiDataOpKind[])
                                : prev.filter((x) => x !== op)
                            )
                          }}
                        />
                        <span>{DATA_OP_LABELS[op]}</span>
                      </label>
                    ))}
                  </div>
                  {problemOf(problem, "rb-ops") && (
                    <ProblemText>{problemOf(problem, "rb-ops")}</ProblemText>
                  )}
                  {showBucketAdminWarning && (
                    <Callout tone="warn" className="text-xs">
                      No realm-wide <code className="font-mono">admin</code> grant: rules missing <code className="font-mono">admin</code>, scoped to a key prefix, or targeting a specific node <code className="font-mono">id</code> or compartment <code className="font-mono">taint</code> do not cover Guardian&apos;s ephemeral S3 bridge AnchorID, which may get <code className="font-mono">403 AccessDenied</code> for bucket administration or key wrap.
                    </Callout>
                  )}
                </Field>
              )}
              {preset !== "inherit" && preset !== "canary" && (
                <FormField
                  id="rb-prefix"
                  label="Restrict rule to key prefix"
                  optional
                  hint="Leave blank for whole bucket (e.g. reports/)."
                  problem={problemOf(problem, "rb-prefix")}
                >
                  {(aria) => (
                    <Input
                      {...aria}
                      className="font-mono"
                      value={prefix}
                      onChange={(e) => {
                        setPrefix(e.target.value)
                        setProblem(null)
                      }}
                      placeholder="reports/"
                    />
                  )}
                </FormField>
              )}
              {preset !== "inherit" && (
                <ResidencyPicker
                  idPrefix="rb-residency"
                  selectedRealms={residencyRealms}
                  onRealmsChange={setResidencyRealms}
                  selectedTaints={residencyTaints}
                  onTaintsChange={(next) => {
                    setResidencyTaints(next)
                    if (preset === "compartment" && !compartment.trim() && next.length > 0) {
                      setCompartment(next[0])
                    }
                  }}
                  realms={g.realms}
                  nodes={clusterNodes}
                  clusterPending={cluster.isPending}
                  clusterError={cluster.error?.message ?? null}
                  knownTaints={compartment.trim() ? [compartment.trim()] : []}
                />
              )}
              {preset !== "inherit" && (
                <Field orientation="horizontal">
                  <Checkbox
                    id="rb-jit"
                    checked={requireJit}
                    onCheckedChange={(v) => setRequireJit(v === true)}
                  />
                  <FieldContent>
                    <LabelWithInfo
                      htmlFor="rb-jit"
                      infoLabel="About JIT DEK wrap"
                      info="Requires an active temporary access (JIT) grant when wrapping or rotating object data encryption keys."
                    >
                      Require JIT grant for DEK wrap
                    </LabelWithInfo>
                    <FieldDescription>Adds extra approval control for sensitive buckets.</FieldDescription>
                  </FieldContent>
                </Field>
              )}
              <Field orientation="horizontal">
                <Checkbox
                  id="rb-worm"
                  checked={initialWorm}
                  onCheckedChange={(v) => setInitialWorm(v === true)}
                />
                <FieldContent>
                  <LabelWithInfo
                    htmlFor="rb-worm"
                    infoLabel="About initial WORM hold"
                    info="Applies an indefinite whole-bucket WORM hold immediately, blocking puts, deletes, and key admin operations until manually lifted."
                  >
                    Apply whole-bucket WORM hold
                  </LabelWithInfo>
                  <FieldDescription>Immutable retention until an operator lifts the hold.</FieldDescription>
                </FieldContent>
              </Field>
            </FieldGroup>
          )}

          {steps.at === 3 && (
            <StepsReview
              label="Bucket registration review"
              onEdit={steps.go}
              rows={[
                ["Realm", realmDisplay, 0],
                ["Bucket name", name.trim() || "—", 0],
                ["Resilience", resilienceNote.trim() || "—", 0],
                ["Policy preset", presetLabels[preset], 1],
                ...(preset !== "inherit" && preset !== "canary"
                  ? ([["Allowed ops", presetOps.join(", ") || "—", 2]] as [string, string, number][])
                  : []),
                ...(preset !== "inherit"
                  ? ([
                      [
                        "Residency",
                        formatResidencySummary(g.realms, residencyRealms, residencyTaints),
                        2,
                      ],
                      [
                        "Estimated RS",
                        cluster.isPending
                          ? "Loading…"
                          : cluster.error
                            ? "Unavailable"
                            : `${residencyEval.rsProfile?.label ?? "No RS"} (${residencyEval.eligibleNodes.length} eligible node${residencyEval.eligibleNodes.length === 1 ? "" : "s"})`,
                        2,
                      ],
                    ] as [string, string, number][])
                  : []),
                ["WORM hold", initialWorm ? "Enabled (indefinite)" : "Disabled", 2],
              ]}
            >
              {preset === "inherit" && !hasRealmDefaultAcl && (
                <div className="flex items-start gap-2 bg-muted px-3 py-2.5 text-xs">
                  <StatusDot tone="warn" className="mt-1.5" />
                  <span className="text-foreground/60">
                    This realm has no default ACL policy. Until a policy is added, every verified node in {realm?.name ?? "this realm"} can read and write this bucket.
                  </span>
                </div>
              )}
            </StepsReview>
          )}
        </StepsForm>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Guided 4-step PolicyDataACL builder supporting both bucket overrides and
 * the realm-wide default policy (`bucket === ""`), with embedded draft simulation.
 */
export function DataPolicyWizard({
  realmId,
  bucketName,
  existing,
  onClose,
}: {
  realmId: string
  /** Empty string edits the realm-wide default policy. */
  bucketName: string
  existing: ApiDataAcl | null
  onClose: () => void
}) {
  const g = useConsole()
  const mountedRef = useMountedRef()
  const submitInFlightRef = React.useRef(false)
  const realm = g.realms.find((r) => r.id === realmId)
  const realmDisplay = dataRealmLabelWithAnchor(g.realms, g.realmLabel, realmId)
  const realmPath = realmAnchorPath(g.realms, realmId)
  const realmNodes = g.nodes.filter((n) => n.realm === realmId && n.status === "active" && !n.observer)
  const create = useCreateDataAcl(realmId)
  const update = useUpdateDataAcl(realmId)
  const simulate = useSimulateDataAcl(realmId)
  const cluster = useDataCluster("all", g.can.dataRead && Boolean(realmId))
  const clusterNodes = React.useMemo(() => cluster.data?.nodes ?? [], [cluster.data?.nodes])
  const steps = useSteps(POLICY_STEPS.length)

  const isOwn = Boolean(existing && existing.bucket === bucketName)
  const isDefault = bucketName === ""
  const taintsRedacted = Boolean(existing?.taintsRedacted)

  const [policyPreset, setPolicyPreset] = React.useState<PolicyPreset | "">(existing ? "" : "full")
  const [defaultDeny, setDefaultDeny] = React.useState(existing?.spec.defaultDeny ?? true)
  const [expiry, setExpiry] = React.useState(existing?.notAfter ? "keep" : "none")
  const [rules, setRules] = React.useState<ApiDataAclRule[]>(
    existing?.spec.rules
      ? sortDataAclRules(existing.spec.rules).map((r) => ({ ...r, ops: [...r.ops] }))
      : makePolicyPresetRules("full", realm?.anchorRealmId ?? "")
  )
  const [requireJit, setRequireJit] = React.useState(existing?.spec.requireJitDekWrap ?? false)
  const [canaryBucket, setCanaryBucket] = React.useState(existing?.spec.canaryBucket ?? false)
  const [canaryText, setCanaryText] = React.useState((existing?.spec.canaryPrefixes ?? []).join(", "))
  const [residencyRealms, setResidencyRealms] = React.useState<string[]>(
    () => [...(existing?.spec.residencyRealms ?? [])]
  )
  const [residencyTaints, setResidencyTaints] = React.useState<string[]>(
    () => [...(existing?.spec.residencyTaints ?? [])]
  )
  const existingOps = existing?.spec.opsPerSec ?? 0
  const existingStreams = existing?.spec.maxConcurrentStreams ?? 0
  const matchedPreset = THROUGHPUT_PRESETS.find(
    (t) => t.opsPerSec === existingOps && t.maxConcurrentStreams === existingStreams
  )
  const hasCustomRate = Boolean(existing) && !matchedPreset
  const [throughput, setThroughput] = React.useState<string>(matchedPreset?.id ?? (hasCustomRate ? "custom" : "unlimited"))
  const [simCaller, setSimCaller] = React.useState(realmNodes[0]?.anchor ?? "")
  const [simOp, setSimOp] = React.useState<ApiDataOpKind>("get")
  const [simKey, setSimKey] = React.useState("")
  const [simTaints, setSimTaints] = React.useState("")
  const [simResult, setSimResult] = React.useState<ApiDataSimulationResult | null>(null)
  const [error, setError] = React.useState("")

  const buildSpec = (): ApiDataAclSpec => {
    const preset = THROUGHPUT_PRESETS.find((t) => t.id === throughput)
    const opsPerSec = throughput === "custom" ? existingOps : (preset?.opsPerSec ?? 0)
    const maxConcurrentStreams =
      throughput === "custom" ? existingStreams : (preset?.maxConcurrentStreams ?? 0)
    return {
      id: existing?.spec.id && isOwn ? existing.spec.id : `acl-${bucketName || "default"}`.slice(0, 64),
      bucket: bucketName,
      defaultDeny,
      rules: rules.map((r, i) => ({
        ...r,
        priority: (rules.length - i) * 100,
      })),
      residencyTaints: taintsRedacted
        ? [...(existing?.spec.residencyTaints ?? [])]
        : [...residencyTaints],
      residencyRealms: [...residencyRealms],
      canaryBucket,
      canaryPrefixes: canaryText.split(",").map((s) => s.trim()).filter(Boolean),
      requireJitDekWrap: requireJit,
      opsPerSec,
      maxConcurrentStreams,
    }
  }

  const moveRule = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= rules.length) return
    setPolicyPreset("")
    setRules((prev) => {
      const next = [...prev]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  const updateRule = (idx: number, patch: Partial<ApiDataAclRule>) => {
    setPolicyPreset("")
    setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }

  const addRule = () => {
    setPolicyPreset("")
    setRules((prev) => [
      ...prev,
      {
        id: `rule-${prev.length + 1}`,
        action: "allow",
        peerKind: "realm",
        realmId: realm?.anchorRealmId ?? "",
        ops: ["get", "list"],
        priority: 100,
      },
    ])
  }

  const draftSpecForCheck = buildSpec()
  const hasBridgeAdmin = policyGrantsBridgeAdmin(draftSpecForCheck, realmPath)
  const grantRealmAdmin = () => {
    const realmAnchor = realm?.anchorRealmId ?? ""
    if (!realmAnchor) {
      setError("Current realm has no anchorRealmId; cannot add a realm admin rule.")
      return
    }
    setPolicyPreset("")
    setRules((prev) => {
      const ids = new Set(prev.map((r) => r.id))
      let newId = "realm-admin"
      for (let n = 2; ids.has(newId); n += 1) newId = `realm-admin-${n}`
      const nextRule: ApiDataAclRule = {
        id: newId,
        action: "allow",
        peerKind: "realm",
        realmId: realmAnchor,
        ops: ["admin"],
        priority: (prev.length + 1) * 100,
      }
      // Place above the first broad deny covering this realm/any while keeping leading targeted id/taint denies intact.
      const firstBroadAdminDeny = prev.findIndex(
        (r) =>
          r.action === "deny" &&
          r.ops.includes("admin") &&
          !r.keyPrefix &&
          (r.peerKind === "any" ||
            (r.peerKind === "realm" && Boolean(r.realmId) && realmPath.includes(r.realmId!)))
      )
      if (firstBroadAdminDeny >= 0) {
        return [
          ...prev.slice(0, firstBroadAdminDeny),
          nextRule,
          ...prev.slice(firstBroadAdminDeny),
        ]
      }
      return [...prev, nextRule]
    })
  }
  const bridgeAdminWarning = !hasBridgeAdmin ? (
    <Callout
      tone="warn"
      className="text-xs"
      action={
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!realm?.anchorRealmId}
          onClick={grantRealmAdmin}
        >
          Allow admin for {realm?.name ?? "realm"}
        </Button>
      }
    >
      <b className="font-semibold">Admin lockout risk:</b> no effective realm-wide <code className="font-mono">admin</code> allow rule covers {realm?.name ?? "this realm"}. Rules missing <code className="font-mono">admin</code>, scoped to a key prefix, or targeting a specific node <code className="font-mono">id</code> or compartment <code className="font-mono">taint</code> do not cover Guardian&apos;s ephemeral S3 bridge AnchorID.
    </Callout>
  ) : null

  const check = (at: number): string | null => {
    if (at === 1) {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i]
        if (r.ops.length === 0) return `Rule ${i + 1}: select at least one operation.`
        if (r.keyPrefix) {
          const err = validateKeyPrefix(r.keyPrefix)
          if (err) return `Rule ${i + 1}: ${err}`
        }
        if (r.peerKind === "id" && !r.peerId?.trim()) return `Rule ${i + 1}: select a specific node.`
        if (r.peerKind === "realm" && !r.realmId?.trim()) return `Rule ${i + 1}: select a realm.`
        if (r.peerKind === "taint" && !r.taint?.trim()) return `Rule ${i + 1}: enter a compartment taint.`
      }
    }
    return null
  }

  const runDraftSim = () => {
    const callerNode = g.nodes.find((n) => n.anchor === simCaller.trim())
    const callerRealmPath = realmAnchorPath(g.realms, callerNode?.realm)
    simulate.mutate(
      {
        bucket: bucketName || "sample-bucket",
        callerAnchorId: simCaller.trim(),
        callerRealmPath,
        callerTaints: simTaints.split(",").map((s) => s.trim()).filter(Boolean),
        op: simOp,
        key: simKey.trim(),
        draftSpec: buildSpec(),
      },
      { onSuccess: setSimResult }
    )
  }

  const pending = create.isPending || update.isPending

  function handleClose() {
    if (pending || submitInFlightRef.current) return
    onClose()
  }

  async function submit() {
    if (pending || submitInFlightRef.current) return
    if (taintsRedacted) {
      setError("Cannot overwrite a policy while its residency compartments are redacted for this role.")
      return
    }
    setError("")
    const spec = buildSpec()
    const exp = EXPIRY_PRESETS.find((e) => e.value === expiry)
    const notAfter =
      expiry === "keep" && existing?.notAfter
        ? existing.notAfter
        : exp && exp.ms > 0
          ? new Date(getNow() + exp.ms).toISOString()
          : null
    submitInFlightRef.current = true
    try {
      if (isOwn && existing) {
        await update.mutateAsync({
          aclId: existing.id,
          body: { name: isDefault ? `${realm?.name ?? "Realm"} default ACL` : `${bucketName} ACL`, spec, notAfter },
        })
      } else {
        await create.mutateAsync({
          name: isDefault ? `${realm?.name ?? "Realm"} default ACL` : `${bucketName} ACL`,
          spec,
          notAfter,
        })
      }
      if (!mountedRef.current) return
      g.flash(isDefault ? "Realm default policy published" : `Policy published for ${bucketName}`)
      onClose()
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      submitInFlightRef.current = false
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className={stepsDialog}>
        <StepsForm
          title={isDefault ? `Realm default access policy · ${realm?.name ?? "Realm"}` : `Access policy for ${bucketName}`}
          description={
            isDefault
              ? `Applies to every bucket in ${realmDisplay} without a bucket-specific override.`
              : `Realm ${realmDisplay} · replicated to storage nodes and evaluated by verified overlay AnchorID.`
          }
          steps={POLICY_STEPS}
          flow={steps}
          check={check}
          onSubmit={() => void submit()}
          submitLabel={isOwn ? "Save policy" : "Publish policy"}
          pendingLabel="Publishing…"
          pending={pending}
          error={error}
          setError={setError}
        >
          {steps.at === 0 && (
            <FieldGroup>
              {!existing && (
                <ChoiceList
                  name="dp-preset"
                  legend="Quick-start preset"
                  value={policyPreset}
                  onChange={(v) => {
                    const next = v as PolicyPreset
                    setPolicyPreset(next)
                    setDefaultDeny(true)
                    setRules(makePolicyPresetRules(next, realm?.anchorRealmId ?? ""))
                  }}
                  choices={[
                    {
                      value: "full",
                      title: "Realm full access",
                      detail: `Default deny; allows get, put, list, delete, and admin for ${realm?.name ?? "this realm"}.`,
                      aside: <Badge variant="secondary" className={softBadge}>Recommended</Badge>,
                    },
                    {
                      value: "rw",
                      title: "Realm read & write (no delete/admin)",
                      detail: "Default deny; allows get, put, and list only. Bucket creation requires admin.",
                    },
                    {
                      value: "ro",
                      title: "Read-only archive",
                      detail: "Default deny; allows get and list only.",
                    },
                    {
                      value: "custom",
                      title: "Strict deny-all / Custom",
                      detail: "Default deny with zero rules; add explicit allow rules in the next step.",
                    },
                  ]}
                />
              )}
              <ChoiceList
                name="dp-posture"
                legend="Unmatched request posture"
                value={defaultDeny ? "deny" : "allow"}
                onChange={(v) => {
                  setPolicyPreset("")
                  setDefaultDeny(v === "deny")
                }}
                choices={[
                  {
                    value: "deny",
                    title: "Default deny",
                    detail: "Deny any operation not explicitly matched by an allow rule.",
                    aside: <Badge variant="secondary" className={softBadge}>Recommended</Badge>,
                  },
                  {
                    value: "allow",
                    title: "Default allow",
                    detail: "Allow same-realm members unless explicitly blocked by a deny rule.",
                  },
                ]}
              />
              <Field>
                <LabelWithInfo
                  htmlFor="dp-expiry"
                  infoLabel="About policy expiry"
                  info="Time-bounded policies expire automatically on storage nodes without needing manual removal."
                >
                  Policy expiry
                </LabelWithInfo>
                <NativeSelect id="dp-expiry" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
                  {existing?.notAfter && (
                    <NativeSelectOption value="keep">
                      Keep current expiry ({fdate(existing.notAfter)})
                    </NativeSelectOption>
                  )}
                  {EXPIRY_PRESETS.map((p) => (
                    <NativeSelectOption key={p.value} value={p.value}>
                      {p.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </FieldGroup>
          )}

          {steps.at === 1 && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  Top rule has highest priority. Deny beats allow on ties.
                </span>
                <Button type="button" variant="outline" size="sm" onClick={addRule}>
                  <PlusIcon data-icon="inline-start" />
                  Add rule
                </Button>
              </div>
              {existing && (existing.idpProvenance?.length > 0 || existing.spec.rules.some((r) => isIdpRuleId(r.id))) && (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">IdP provenance</span>
                    <IdpProvenanceBadge
                      provenance={existing.idpProvenance}
                      hasIdpRules={existing.spec.rules.some((r) => isIdpRuleId(r.id))}
                    />
                  </div>
                  <Callout tone="warn" className="text-xs">
                    This policy contains rules compiled from an IdP group mapping. Editing or removing <code className="font-mono">idp-*</code> rules manually will be overwritten the next time the IdP mapping compiles.
                  </Callout>
                </div>
              )}
              {bridgeAdminWarning}
              {rules.length === 0 ? (
                <p className="border bg-muted px-3 py-4 text-center text-xs text-foreground/60">
                  No rules configured. All requests use {defaultDeny ? "default deny" : "default allow"}.
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {rules.map((r, idx) => (
                    <div key={`${r.id}-${idx}`} className="flex flex-col gap-2.5 border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
                          <StatusDot tone={r.action === "allow" ? "ok" : "bad"} />
                          <span>#{idx + 1} · {r.id}</span>
                          {isIdpRuleId(r.id) && <IdpProvenanceBadge ruleId={r.id} compact />}
                        </span>
                        <div className="flex items-center gap-1">
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Move rule ${idx + 1} up`}
                                  disabled={idx === 0}
                                  onClick={() => moveRule(idx, -1)}
                                />
                              }
                            >
                              <ArrowUpIcon />
                            </TooltipTrigger>
                            <TooltipContent>Move rule up</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Move rule ${idx + 1} down`}
                                  disabled={idx === rules.length - 1}
                                  onClick={() => moveRule(idx, 1)}
                                />
                              }
                            >
                              <ArrowDownIcon />
                            </TooltipTrigger>
                            <TooltipContent>Move rule down</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Remove rule ${idx + 1}`}
                                  onClick={() => {
                                    setPolicyPreset("")
                                    setRules((prev) => prev.filter((_, i) => i !== idx))
                                  }}
                                />
                              }
                            >
                              <Trash2Icon />
                            </TooltipTrigger>
                            <TooltipContent>Remove rule</TooltipContent>
                          </Tooltip>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <NativeSelect
                          aria-label={`Rule ${idx + 1} action`}
                          value={r.action}
                          onChange={(e) => updateRule(idx, { action: e.target.value as "allow" | "deny" })}
                        >
                          <NativeSelectOption value="allow">Allow</NativeSelectOption>
                          <NativeSelectOption value="deny">Deny</NativeSelectOption>
                        </NativeSelect>
                        <NativeSelect
                          aria-label={`Rule ${idx + 1} subject`}
                          value={r.peerKind}
                          onChange={(e) => {
                            const next = e.target.value as ApiDataAclPeerKind
                            updateRule(idx, {
                              peerKind: next,
                              peerId: next === "id" ? (realmNodes[0]?.anchor ?? "") : undefined,
                              realmId: next === "realm" ? (realm?.anchorRealmId ?? "") : undefined,
                              taint: next === "taint" ? (realm?.name ?? "") : undefined,
                            })
                          }}
                        >
                          <NativeSelectOption value="realm">Realm</NativeSelectOption>
                          <NativeSelectOption value="id">Specific node</NativeSelectOption>
                          <NativeSelectOption value="taint">Compartment (taint)</NativeSelectOption>
                          <NativeSelectOption value="any">Any node</NativeSelectOption>
                        </NativeSelect>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {r.peerKind === "realm" && (
                          <NativeSelect
                            aria-label={`Rule ${idx + 1} realm`}
                            value={r.realmId ?? ""}
                            onChange={(e) => updateRule(idx, { realmId: e.target.value })}
                          >
                            {g.realms.filter((rm) => rm.status !== "archived" && Boolean(rm.anchorRealmId)).map((rm) => (
                              <NativeSelectOption key={rm.id} value={rm.anchorRealmId}>
                                {rm.name} ({short(rm.anchorRealmId)})
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                        )}
                        {r.peerKind === "id" && (
                          <NativeSelect
                            aria-label={`Rule ${idx + 1} node`}
                            value={r.peerId ?? ""}
                            onChange={(e) => updateRule(idx, { peerId: e.target.value })}
                          >
                            {realmNodes.map((n) => (
                              <NativeSelectOption key={n.id} value={n.anchor}>
                                {n.name}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                        )}
                        {r.peerKind === "taint" && (
                          <Input
                            aria-label={`Rule ${idx + 1} compartment taint`}
                            className="font-mono text-xs"
                            value={r.taint ?? ""}
                            onChange={(e) => updateRule(idx, { taint: e.target.value })}
                            placeholder="office"
                          />
                        )}
                        <Input
                          aria-label={`Rule ${idx + 1} key prefix`}
                          className="font-mono text-xs"
                          value={r.keyPrefix ?? ""}
                          onChange={(e) => updateRule(idx, { keyPrefix: e.target.value })}
                          placeholder="Key prefix (optional)"
                        />
                      </div>
                      <div className="flex flex-wrap gap-3 text-xs">
                        {DATA_OPS.map((op) => (
                          <label key={op} className="flex items-center gap-1.5">
                            <Checkbox
                              checked={r.ops.includes(op)}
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
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {steps.at === 2 && (
            <FieldGroup>
              <Field orientation="horizontal">
                <Checkbox
                  id="dp-jit"
                  checked={requireJit}
                  onCheckedChange={(v) => setRequireJit(v === true)}
                />
                <FieldContent>
                  <LabelWithInfo
                    htmlFor="dp-jit"
                    infoLabel="About JIT DEK wrap"
                    info="Requires an active temporary access (JIT) grant for DEK wrap operations."
                  >
                    Require JIT grant for DEK wrap
                  </LabelWithInfo>
                </FieldContent>
              </Field>
              <Field orientation="horizontal">
                <Checkbox
                  id="dp-canary"
                  checked={canaryBucket}
                  onCheckedChange={(v) => setCanaryBucket(v === true)}
                />
                <FieldContent>
                  <LabelWithInfo
                    htmlFor="dp-canary"
                    infoLabel="About canary traps"
                    info="Any access to a canary bucket or prefix emits a CANARY_HIT event. Seed synthetic decoy files with conflux data -seed-lures."
                  >
                    Treat entire bucket as canary trap
                  </LabelWithInfo>
                </FieldContent>
              </Field>
              <FormField id="dp-canary-prefixes" label="Canary prefixes" optional hint="Comma-separated (e.g. canary/, traps/).">
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={canaryText}
                    onChange={(e) => setCanaryText(e.target.value)}
                    placeholder="canary/"
                  />
                )}
              </FormField>
              <ResidencyPicker
                idPrefix="dp-residency"
                selectedRealms={residencyRealms}
                onRealmsChange={setResidencyRealms}
                selectedTaints={residencyTaints}
                onTaintsChange={setResidencyTaints}
                taintsRedacted={taintsRedacted}
                realms={g.realms}
                nodes={clusterNodes}
                clusterPending={cluster.isPending}
                clusterError={cluster.error?.message ?? null}
              />
              <Field>
                <FieldLabel htmlFor="dp-rate">Rate &amp; stream limits</FieldLabel>
                <NativeSelect id="dp-rate" value={throughput} onChange={(e) => setThroughput(e.target.value)}>
                  {hasCustomRate && (
                    <NativeSelectOption value="custom">
                      Custom ({existingOps} ops/s · {existingStreams} streams)
                    </NativeSelectOption>
                  )}
                  {THROUGHPUT_PRESETS.map((t) => (
                    <NativeSelectOption key={t.id} value={t.id}>
                      {t.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </FieldGroup>
          )}

          {steps.at === 3 && (
            <StepsReview
              label="Access policy review"
              onEdit={steps.go}
              rows={[
                ["Realm", realmDisplay, 0],
                ["Target", isDefault ? "Realm default (all unprotected buckets)" : bucketName, 0],
                ["Posture", defaultDeny ? "Default deny" : "Default allow", 0],
                ["Rules", `${rules.length} ordered rule${rules.length === 1 ? "" : "s"}`, 1],
                [
                  "Expiry",
                  expiry === "keep" && existing?.notAfter
                    ? `Keep (${fdate(existing.notAfter)})`
                    : (EXPIRY_PRESETS.find((e) => e.value === expiry)?.label ?? "No expiry"),
                  0,
                ],
                [
                  "Residency",
                  formatResidencySummary(g.realms, residencyRealms, residencyTaints, { taintsRedacted }),
                  2,
                ],
                ["Canary", canaryBucket ? "Whole bucket" : canaryText.trim() || "Off", 2],
              ]}
            >
              {bridgeAdminWarning}
              <div className="flex flex-col gap-3 border p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Test this draft before publishing</span>
                  <Button type="button" variant="outline" size="xs" onClick={runDraftSim} disabled={simulate.isPending}>
                    <PlayIcon data-icon="inline-start" />
                    Test draft
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <NativeSelect aria-label="Simulation caller" value={simCaller} onChange={(e) => setSimCaller(e.target.value)}>
                    {realmNodes.map((n) => (
                      <NativeSelectOption key={n.id} value={n.anchor}>
                        {n.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <NativeSelect aria-label="Simulation operation" value={simOp} onChange={(e) => setSimOp(e.target.value as ApiDataOpKind)}>
                    {DATA_OPS.map((op) => (
                      <NativeSelectOption key={op} value={op}>
                        {DATA_OP_LABELS[op]}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Input
                    aria-label="Simulation key"
                    className="font-mono text-xs"
                    value={simKey}
                    onChange={(e) => setSimKey(e.target.value)}
                    placeholder="reports/q3.pdf"
                  />
                </div>
                <Input
                  aria-label="Simulation caller compartments"
                  className="font-mono text-xs"
                  value={simTaints}
                  onChange={(e) => setSimTaints(e.target.value)}
                  placeholder="Caller compartments (optional, e.g. office)"
                />
                {simulate.error && <ProblemText>{simulate.error.message}</ProblemText>}
                {simResult && (
                  <div className="flex flex-wrap items-center gap-2 bg-muted px-3 py-2">
                    <StatusDot tone={simResult.redirectBucket ? "warn" : simResult.allowed ? "ok" : "bad"} />
                    <b className="font-semibold">
                      {simResult.redirectBucket
                        ? `Redirected to ${simResult.redirectBucket}`
                        : simResult.allowed
                          ? "Allowed"
                          : "Denied"}
                    </b>
                    <span className="font-mono text-foreground/60">{simResult.reason}</span>
                    {simResult.ruleId && <span className="font-mono text-foreground/60">· {simResult.ruleId}</span>}
                    {simResult.canaryHit && (
                      <Badge variant="outline" className={toneBadge.bad}>
                        Canary hit
                      </Badge>
                    )}
                  </div>
                )}
              </div>
            </StepsReview>
          )}
        </StepsForm>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Guided 3-step hold/freeze wizard supporting whole-bucket WORM holds and
 * realm-wide or bucket-scoped suspect-caller freezes with decoy redirect.
 */
export function DataFreezeWizard({
  realmId,
  buckets,
  initialBucket,
  canDecoy,
  onClose,
}: {
  realmId: string
  buckets: ApiDataBucket[]
  initialBucket?: string
  canDecoy: boolean
  onClose: () => void
}) {
  const g = useConsole()
  const mountedRef = useMountedRef()
  const submitInFlightRef = React.useRef(false)
  const create = useCreateDataFreeze(realmId)
  const steps = useSteps(FREEZE_STEPS.length)
  const realmNodes = g.nodes.filter((n) => n.realm === realmId && n.status === "active" && !n.observer)

  const [mode, setMode] = React.useState<"worm" | "suspect">(initialBucket ? "worm" : "suspect")
  const [bucket, setBucket] = React.useState(initialBucket ?? (buckets[0]?.name ?? ""))
  const [suspect, setSuspect] = React.useState(realmNodes[0]?.anchor ?? "")
  const [indefinite, setIndefinite] = React.useState(true)
  const [ttlMinutes, setTtlMinutes] = React.useState(1440)
  const [decoyBucket, setDecoyBucket] = React.useState("")
  const [reason, setReason] = React.useState("")
  const [confirmName, setConfirmName] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")

  const effectiveBucket = mode === "worm" && !bucket ? (buckets[0]?.name ?? "") : bucket

  const check = (at: number): FieldProblem | null => {
    if (at === 1) {
      if (mode === "worm" && !effectiveBucket) return { field: "df-bucket", message: "Select a bucket for WORM hold." }
      if (mode === "suspect" && !suspect.trim()) return { field: "df-suspect", message: "Select a suspect caller." }
      if (!reason.trim()) return { field: "df-reason", message: "Enter a reason or ticket reference." }
    }
    return null
  }

  function handleClose() {
    if (create.isPending || submitInFlightRef.current) return
    onClose()
  }

  async function submit() {
    if (create.isPending || submitInFlightRef.current) return
    if (mode === "worm" && confirmName.trim() !== effectiveBucket) {
      return setProblem({ field: "df-confirm", message: `Type ${effectiveBucket} to confirm.` })
    }
    setError("")
    const notAfter =
      mode === "worm" && indefinite
        ? null
        : new Date(getNow() + ttlMinutes * 60_000).toISOString()
    submitInFlightRef.current = true
    try {
      await create.mutateAsync({
        bucket: effectiveBucket,
        suspect: mode === "suspect" ? suspect.trim() : "",
        decoyBucket: mode === "suspect" && effectiveBucket && canDecoy ? decoyBucket.trim() : "",
        reason: reason.trim(),
        notAfter,
      })
      if (!mountedRef.current) return
      g.flash(mode === "worm" ? `WORM hold applied to ${effectiveBucket}` : "Suspect freeze applied")
      onClose()
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      submitInFlightRef.current = false
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className={stepsDialog}>
        <StepsForm
          title="Apply hold or freeze"
          description="Enforce immutable WORM retention or contain a suspect caller across storage nodes."
          steps={FREEZE_STEPS}
          flow={steps}
          check={check}
          onSubmit={() => void submit()}
          submitLabel={mode === "worm" ? "Apply WORM hold" : "Freeze caller"}
          pendingLabel="Applying…"
          pending={create.isPending}
          error={error}
          setError={setError}
          setProblem={setProblem}
        >
          {steps.at === 0 && (
            <ChoiceList
              name="df-mode"
              legend="Protection type"
              value={mode}
              onChange={(v) => {
                const nextMode = v as "worm" | "suspect"
                setMode(nextMode)
                if (nextMode === "worm" && !bucket && buckets.length > 0) {
                  const first = buckets[0].name
                  setBucket(first)
                  if (decoyBucket === first) setDecoyBucket("")
                }
              }}
              choices={[
                {
                  value: "worm",
                  title: "Whole-bucket WORM hold",
                  detail: "Blocks writes, deletes, and key admin operations for every caller until lifted.",
                },
                {
                  value: "suspect",
                  title: "Suspect-caller freeze",
                  detail: "Isolates one AnchorID across one bucket or all buckets in this realm (max 7 days).",
                },
              ]}
            />
          )}

          {steps.at === 1 && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="df-bucket">Target bucket</FieldLabel>
                <NativeSelect
                  id="df-bucket"
                  value={effectiveBucket}
                  onChange={(e) => {
                    const nextBucket = e.target.value
                    setBucket(nextBucket)
                    if (!nextBucket || decoyBucket === nextBucket) setDecoyBucket("")
                  }}
                >
                  {mode === "suspect" && <NativeSelectOption value="">All buckets in realm</NativeSelectOption>}
                  {buckets.map((b) => (
                    <NativeSelectOption key={b.id} value={b.name}>
                      {b.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              {mode === "suspect" && (
                <Field>
                  <FieldLabel htmlFor="df-suspect">Suspect caller node</FieldLabel>
                  <NativeSelect id="df-suspect" value={suspect} onChange={(e) => setSuspect(e.target.value)}>
                    {realmNodes.map((n) => (
                      <NativeSelectOption key={n.id} value={n.anchor}>
                        {n.name} ({short(n.anchor)})
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              {mode === "worm" && (
                <Field orientation="horizontal">
                  <Checkbox id="df-indef" checked={indefinite} onCheckedChange={(v) => setIndefinite(v === true)} />
                  <FieldContent>
                    <FieldLabel htmlFor="df-indef">Indefinite hold (until manually lifted)</FieldLabel>
                  </FieldContent>
                </Field>
              )}
              {(mode === "suspect" || !indefinite) && (
                <Field>
                  <FieldLabel htmlFor="df-ttl">Duration (max 7 days)</FieldLabel>
                  <NativeSelect id="df-ttl" value={String(ttlMinutes)} onChange={(e) => setTtlMinutes(Number(e.target.value))}>
                    {DATA_FREEZE_TTL_PRESETS.map((p) => (
                      <NativeSelectOption key={p.minutes} value={String(p.minutes)}>
                        {p.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              {mode === "suspect" && effectiveBucket && canDecoy && (
                <Field>
                  <LabelWithInfo
                    htmlFor="df-decoy"
                    infoLabel="About decoy redirects"
                    info="Silently serves reads from a synthetic honeypot bucket. Populate lures with conflux data -seed-lures."
                  >
                    Decoy redirect bucket
                  </LabelWithInfo>
                  <NativeSelect id="df-decoy" value={decoyBucket} onChange={(e) => setDecoyBucket(e.target.value)}>
                    <NativeSelectOption value="">None (block writes only)</NativeSelectOption>
                    {buckets.filter((b) => b.name !== effectiveBucket).map((b) => (
                      <NativeSelectOption key={b.id} value={b.name}>
                        {b.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              <FormField id="df-reason" label="Reason" hint="Ticket or incident reference." problem={problemOf(problem, "df-reason")}>
                {(aria) => (
                  <Input
                    {...aria}
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value)
                      setProblem(null)
                    }}
                    placeholder="INC-2026-0412 legal preservation"
                  />
                )}
              </FormField>
            </FieldGroup>
          )}

          {steps.at === 2 && (
            <StepsReview
              label="Hold or freeze confirmation"
              onEdit={steps.go}
              rows={[
                ["Action", mode === "worm" ? "Whole-bucket WORM hold" : "Suspect-caller freeze", 0],
                ["Bucket", effectiveBucket || "All buckets in realm", 1],
                ...(mode === "suspect" ? ([["Suspect", short(suspect), 1]] as [string, string, number][]) : []),
                ...(mode === "suspect" && effectiveBucket && canDecoy && decoyBucket
                  ? ([["Decoy redirect", decoyBucket, 1]] as [string, string, number][])
                  : []),
                ["Duration", mode === "worm" && indefinite ? "Indefinite" : `${ttlMinutes} min`, 1],
                ["Reason", reason.trim(), 1],
              ]}
            >
              <ConsequenceList
                items={
                  mode === "worm"
                    ? [
                        { key: "now", when: "Now", what: `All put, delete, and key-rotation ops on ${effectiveBucket} are refused across storage nodes.` },
                        { key: "reads", when: "Reads", what: "Authorized reads continue according to the bucket ACL policy." },
                        { key: "undo", when: "Undo", what: "An operator must manually lift the hold from Data." },
                      ]
                    : [
                        { key: "now", when: "Now", what: `Writes from ${short(suspect)} are blocked${decoyBucket ? ` and reads redirect to ${decoyBucket}` : ""}.` },
                        { key: "auto", when: "Expiry", what: `Automatically expires after ${ttlMinutes} min.` },
                      ]
                }
              />
              {mode === "worm" && (
                <FormField
                  id="df-confirm"
                  label={`Type ${effectiveBucket} to confirm`}
                  problem={problemOf(problem, "df-confirm")}
                >
                  {(aria) => (
                    <Input
                      {...aria}
                      className={cn("font-mono")}
                      value={confirmName}
                      onChange={(e) => {
                        setConfirmName(e.target.value)
                        setProblem(null)
                      }}
                      placeholder={effectiveBucket}
                    />
                  )}
                </FormField>
              )}
            </StepsReview>
          )}
        </StepsForm>
      </DialogContent>
    </Dialog>
  )
}
