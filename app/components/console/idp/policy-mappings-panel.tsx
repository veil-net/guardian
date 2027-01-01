"use client"

import * as React from "react"
import Link from "next/link"
import {
  EyeIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import {
  Callout,
  ConfirmConsequenceDialog,
  linkText,
  Loading,
  PanelHeader,
  ReasonTooltip,
  scrollDialog,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { EmptyState, ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import {
  idpFilterKey,
  idpKeys,
  useCompileIdpMapping,
  useIdpConnectors,
  useIdpLinks,
  useIdpMappingPreview,
  useIdpMappings,
  useIdpMutations,
  useIdpStatus,
} from "@/hooks/use-idp"
import { useMountedRef } from "@/hooks/use-latest"
import { useRefresh } from "@/hooks/use-refresh"
import { isValidCidr } from "@/lib/guardian/control"
import {
  DATA_OP_LABELS,
  DATA_OPS,
  validateBucketName,
  validateKeyPrefix,
  type ApiDataOpKind,
} from "@/lib/guardian/data"
import { ftime, short } from "@/lib/guardian/format"
import {
  POSTURE_LABEL,
  type IdpCompilePreview,
  type IdpConnectorView,
  type IdpIdentityLinkView,
  type IdpMappingTargetKind,
  type IdpPolicyMappingView,
  type IdpPolicyProvenance,
} from "@/lib/guardian/idp"
import { PROTO_LABEL } from "@/lib/guardian/policies"
import { isIdpRuleId } from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"

function errMsg(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function parseTemplateOps(raw: unknown): ApiDataOpKind[] {
  if (!Array.isArray(raw)) return ["get", "list"]
  const valid = new Set<string>(DATA_OPS)
  const ops = raw.filter((o): o is ApiDataOpKind => typeof o === "string" && valid.has(o))
  return ops.length > 0 ? [...new Set(ops)] : ["get", "list"]
}

function summarizeTemplate(targetKind: IdpMappingTargetKind, tmpl: Record<string, unknown>): string {
  const action = tmpl.action === "deny" ? "Deny" : "Allow"
  const priority = typeof tmpl.priority === "number" ? tmpl.priority : 100
  if (targetKind === "data-acl") {
    const ops = parseTemplateOps(tmpl.ops).join(", ")
    const prefix = typeof tmpl.keyPrefix === "string" && tmpl.keyPrefix ? ` · ${tmpl.keyPrefix}` : ""
    const jit = tmpl.requireJitDekWrap === true ? " · JIT" : ""
    return `${action} · ${ops}${prefix}${jit} · prio ${priority}`
  }
  const proto = typeof tmpl.proto === "number" ? tmpl.proto : 6
  const protoName = PROTO_LABEL[proto] ?? `Proto ${proto}`
  const rawMin = tmpl.portMin ?? tmpl.portStart
  const rawMax = tmpl.portMax ?? tmpl.portEnd
  const pMin = typeof rawMin === "number" ? rawMin : 0
  const pMax = typeof rawMax === "number" ? rawMax : pMin
  const svc = pMin === 0 && pMax === 0 ? protoName : pMin === pMax ? `${protoName}/${pMin}` : `${protoName}/${pMin}-${pMax}`
  const dst = typeof tmpl.dstPrefix === "string" && tmpl.dstPrefix ? ` · ${tmpl.dstPrefix}` : " · any dst"
  return `${action} · ${svc}${dst} · prio ${priority}`
}

function mappingRulePrefix(mappingId: string): string {
  return `idp-${mappingId.slice(0, 8).toLowerCase()}-`
}

export function idpMappingDeleteConsequences(mappingId?: string) {
  const prefixText = mappingId ? ` (${mappingRulePrefix(mappingId)}*)` : ""
  return [
    {
      key: "now",
      when: "Now",
      what: `Refused if the target policy is paused (nothing removed, mapping kept). Otherwise removes this mapping's compiled rules${prefixText} from the active target policy; if no rules remain, deletes the policy unless it is explicitly default-allow and was not created by this mapping (in which case the empty policy stays).`,
    },
    {
      key: "kept",
      when: "Kept",
      what: "Rules owned by other mappings or authored manually stay on the target policy.",
    },
    {
      key: "undo",
      when: "Undo",
      what: "Cannot be undone. Recreating the mapping requires entering its configuration again and recompiling.",
    },
  ]
}

function targetDisplayLabel(targetKind: IdpMappingTargetKind, targetKey: string): string {
  if (targetKind === "network-rules") return "Network rules"
  return targetKey ? `Bucket: ${targetKey}` : "Realm default ACL"
}

export function IdpProvenanceBadge({
  provenance,
  ruleId,
  hasIdpRules = false,
  compact = false,
  className,
}: {
  provenance?: readonly IdpPolicyProvenance[]
  ruleId?: string | null
  hasIdpRules?: boolean
  compact?: boolean
  className?: string
}) {
  const list = provenance ?? []
  if (list.length > 0) {
    const tooltipLines = list.map((p) => `${p.groupName} (${p.connectorName})`)
    if (compact) {
      const first = list[0]
      const extra = list.length > 1 ? ` +${list.length - 1}` : ""
      return (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="outline"
                className={cn(toneBadge.ok, "font-normal", className)}
              >
                IdP: {first.groupName}
                {extra}
              </Badge>
            }
          />
          <TooltipContent>
            <div className="space-y-0.5 text-xs">
              <div className="font-medium">Managed by IdP mapping</div>
              {tooltipLines.map((line, i) => (
                <div key={`${line}-${i}`}>{line}</div>
              ))}
            </div>
          </TooltipContent>
        </Tooltip>
      )
    }
    return (
      <span className={cn("inline-flex flex-wrap items-center gap-1.5", className)}>
        {list.map((p) => (
          <Tooltip key={p.mappingId}>
            <TooltipTrigger
              render={
                <Badge variant="outline" className={cn(toneBadge.ok, "font-normal")}>
                  IdP: {p.groupName}
                </Badge>
              }
            />
            <TooltipContent>
              {p.groupName} ({p.connectorName})
            </TooltipContent>
          </Tooltip>
        ))}
      </span>
    )
  }

  if (isIdpRuleId(ruleId) || hasIdpRules) {
    const isSingleRule = isIdpRuleId(ruleId)
    const label = isSingleRule || compact ? "IdP rule" : "IdP-managed rules"
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Badge
              variant="outline"
              className={cn(toneBadge.muted, "font-normal", className)}
            >
              {label}
            </Badge>
          }
        />
        <TooltipContent>
          {isSingleRule
            ? "This rule ID matches the IdP compiler prefix (idp-********-*) and may be overwritten on the next mapping compile."
            : "This policy contains rules matching the IdP compiler prefix (idp-********-*) that may be overwritten on the next mapping compile."}
        </TooltipContent>
      </Tooltip>
    )
  }

  return null
}

export interface IdpMappingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  connectors: readonly IdpConnectorView[]
  realms: readonly { id: string; name: string }[]
  defaultRealmId?: string
  defaultTargetKind?: IdpMappingTargetKind
  defaultTargetKey?: string
  lockTarget?: boolean
  editing?: IdpPolicyMappingView | null
  onSaved?: (mapping: IdpPolicyMappingView) => void
}

export function IdpMappingDialog({
  open,
  onOpenChange,
  connectors,
  realms,
  defaultRealmId,
  defaultTargetKind = "data-acl",
  defaultTargetKey = "",
  lockTarget = false,
  editing = null,
  onSaved,
}: IdpMappingDialogProps) {
  const mut = useIdpMutations()
  const saving = mut.createMapping.isPending || mut.updateMapping.isPending
  const saveMappingInFlightRef = React.useRef(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && (saving || saveMappingInFlightRef.current)) return
        onOpenChange(next)
      }}
    >
      <DialogContent className={cn(scrollDialog, "sm:max-w-lg")}>
        {open ? (
          <IdpMappingDialogForm
            key={`${editing?.id ?? "new"}:${defaultRealmId ?? ""}:${defaultTargetKind}:${defaultTargetKey}`}
            mut={mut}
            saveMappingInFlightRef={saveMappingInFlightRef}
            connectors={connectors}
            realms={realms}
            defaultRealmId={defaultRealmId}
            defaultTargetKind={defaultTargetKind}
            defaultTargetKey={defaultTargetKey}
            lockTarget={lockTarget}
            editing={editing}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

const KNOWN_PROTO_VALUES = new Set(["0", "1", "6", "17"])

function IdpMappingDialogForm({
  mut,
  saveMappingInFlightRef,
  connectors,
  realms,
  defaultRealmId,
  defaultTargetKind,
  defaultTargetKey,
  lockTarget,
  editing,
  onClose,
  onSaved,
}: {
  mut: ReturnType<typeof useIdpMutations>
  saveMappingInFlightRef: React.MutableRefObject<boolean>
  connectors: readonly IdpConnectorView[]
  realms: readonly { id: string; name: string }[]
  defaultRealmId?: string
  defaultTargetKind: IdpMappingTargetKind
  defaultTargetKey: string
  lockTarget: boolean
  editing: IdpPolicyMappingView | null
  onClose: () => void
  onSaved?: (mapping: IdpPolicyMappingView) => void
}) {
  const mountedRef = useMountedRef()
  const isEditing = Boolean(editing)
  const tmpl = editing?.specTemplate ?? {}

  const [connectorId, setConnectorId] = React.useState(
    editing?.connectorId ?? connectors[0]?.id ?? "",
  )
  const [realmId, setRealmId] = React.useState(
    editing?.realmId ?? (defaultRealmId && realms.some((r) => r.id === defaultRealmId) ? defaultRealmId : realms[0]?.id ?? ""),
  )
  const [groupName, setGroupName] = React.useState(editing?.groupName ?? "")
  const [targetKind, setTargetKind] = React.useState<IdpMappingTargetKind>(
    editing?.targetKind ?? defaultTargetKind,
  )
  const [targetKey, setTargetKey] = React.useState(
    editing?.targetKey ?? (defaultTargetKind === "data-acl" ? defaultTargetKey : ""),
  )
  const [enabled, setEnabled] = React.useState(editing?.enabled ?? true)
  const [action, setAction] = React.useState<"allow" | "deny">(
    tmpl.action === "deny" ? "deny" : "allow",
  )
  const [priority, setPriority] = React.useState(
    String(typeof tmpl.priority === "number" ? tmpl.priority : 100),
  )
  const [defaultDeny, setDefaultDeny] = React.useState(
    typeof tmpl.defaultDeny === "boolean" ? tmpl.defaultDeny : true,
  )
  const [ops, setOps] = React.useState<ApiDataOpKind[]>(() =>
    editing?.targetKind === "data-acl" || (!editing && defaultTargetKind === "data-acl")
      ? parseTemplateOps(tmpl.ops)
      : ["get", "list"],
  )
  const [keyPrefix, setKeyPrefix] = React.useState(
    typeof tmpl.keyPrefix === "string" ? tmpl.keyPrefix : "",
  )
  const [requireJitDekWrap, setRequireJitDekWrap] = React.useState(
    tmpl.requireJitDekWrap === true,
  )
  const [dstPrefix, setDstPrefix] = React.useState(
    typeof tmpl.dstPrefix === "string" ? tmpl.dstPrefix : "",
  )
  const rawPortMin = tmpl.portMin ?? tmpl.portStart
  const rawPortMax = tmpl.portMax ?? tmpl.portEnd
  const [proto, setProto] = React.useState(
    typeof tmpl.proto === "number" ? String(tmpl.proto) : "6",
  )
  const [portMin, setPortMin] = React.useState(
    typeof rawPortMin === "number" && rawPortMin > 0 ? String(rawPortMin) : "",
  )
  const [portMax, setPortMax] = React.useState(
    typeof rawPortMax === "number" && rawPortMax > 0 ? String(rawPortMax) : "",
  )
  const [error, setError] = React.useState<string | null>(null)
  const protoNumForOption = Number(proto)
  const hasCustomProto =
    proto.trim() !== "" &&
    Number.isInteger(protoNumForOption) &&
    protoNumForOption >= 0 &&
    protoNumForOption <= 255 &&
    !KNOWN_PROTO_VALUES.has(proto)

  const pending = mut.createMapping.isPending || mut.updateMapping.isPending
  const showBridgeAdminWarn =
    targetKind === "data-acl" && action === "allow" && ops.includes("admin")

  const connectorName =
    connectors.find((c) => c.id === connectorId)?.name ?? short(connectorId)
  const realmName = realms.find((r) => r.id === realmId)?.name ?? realmId

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (pending || saveMappingInFlightRef.current) return
    setError(null)

    const prio = priority.trim() === "" ? 100 : Number(priority)
    if (!Number.isInteger(prio) || prio < 0 || prio > 65535) {
      return setError("Priority must be an integer between 0 and 65535.")
    }

    let specTemplate: Record<string, unknown>
    if (targetKind === "data-acl") {
      if (ops.length === 0) {
        return setError("Select at least one data operation.")
      }
      const trimmedPrefix = keyPrefix.trim()
      if (trimmedPrefix) {
        const kpErr = validateKeyPrefix(trimmedPrefix)
        if (kpErr) return setError(kpErr)
      }
      specTemplate = {
        action,
        ops: [...ops],
        priority: prio,
        defaultDeny,
        ...(trimmedPrefix ? { keyPrefix: trimmedPrefix } : {}),
        ...(requireJitDekWrap ? { requireJitDekWrap: true } : {}),
      }
    } else {
      const trimmedDst = dstPrefix.trim()
      if (trimmedDst && !isValidCidr(trimmedDst)) {
        return setError("Destination prefix must be a valid CIDR (e.g. 10.20.0.0/24).")
      }
      const protoNum = Number(proto)
      if (!Number.isInteger(protoNum) || protoNum < 0 || protoNum > 255) {
        return setError("Protocol must be an integer between 0 and 255.")
      }
      const rawMin = portMin.trim() === "" ? 0 : Number(portMin)
      const rawMax = portMax.trim() === "" ? rawMin : Number(portMax)
      if (!Number.isInteger(rawMin) || !Number.isInteger(rawMax)) {
        return setError("Ports must be integers.")
      }
      if (!((rawMin === 0 && rawMax === 0) || (rawMin >= 1 && rawMax >= rawMin && rawMax <= 65535))) {
        return setError("Ports must both be 0 (any) or 1 <= min <= max <= 65535.")
      }
      specTemplate = {
        action,
        priority: prio,
        defaultDeny,
        ...(trimmedDst ? { dstPrefix: trimmedDst } : {}),
        proto: protoNum,
        portMin: rawMin,
        portMax: rawMax,
      }
    }

    saveMappingInFlightRef.current = true
    try {
      if (isEditing && editing) {
        const saved = await mut.updateMapping.mutateAsync({
          id: editing.id,
          body: { enabled, specTemplate },
        })
        if (mountedRef.current) {
          onSaved?.(saved)
          onClose()
        }
        return
      }
      const trimmedGroup = groupName.trim()
      if (!connectorId || !realmId || !trimmedGroup) {
        return setError("Connector, realm, and group name are required.")
      }
      const trimmedKey = targetKind === "data-acl" ? targetKey.trim() : ""
      if (targetKind === "data-acl" && trimmedKey) {
        const bucketErr = validateBucketName(trimmedKey)
        if (bucketErr) return setError(bucketErr)
      }
      const saved = await mut.createMapping.mutateAsync({
        connectorId,
        realmId,
        groupName: trimmedGroup,
        targetKind,
        targetKey: trimmedKey,
        enabled,
        specTemplate,
      })
      if (mountedRef.current) {
        onSaved?.(saved)
        onClose()
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(errMsg(err, isEditing ? "Failed to update policy mapping." : "Failed to create policy mapping."))
      }
    } finally {
      saveMappingInFlightRef.current = false
    }
  }

  return (
    <form onSubmit={handleSubmit} className="contents">
      <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
        <DialogTitle className="min-w-0 wrap-anywhere">
          {isEditing ? "Edit policy mapping" : "New policy mapping"}
        </DialogTitle>
        <DialogDescription className="min-w-0 wrap-anywhere">
          {isEditing
            ? "Update enabled state and compiled rule template. Connector, realm, group, and target stay fixed."
            : "Map an IdP group to compiled AnchorID rules without publishing group names or UPNs to anchor."}
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {error ? <ProblemText>{error}</ProblemText> : null}

        {isEditing ? (
          <div className="grid grid-cols-1 gap-2 border border-border bg-muted/40 p-3 text-xs sm:grid-cols-2">
            <div>
              <span className="text-foreground/60">Connector: </span>
              <span className="font-medium text-foreground">{connectorName}</span>
            </div>
            <div>
              <span className="text-foreground/60">Realm: </span>
              <span className="font-medium text-foreground">{realmName}</span>
            </div>
            <div>
              <span className="text-foreground/60">Group: </span>
              <span className="font-mono font-medium text-foreground">{groupName}</span>
            </div>
            <div>
              <span className="text-foreground/60">Target: </span>
              <span className="font-medium text-foreground">{targetDisplayLabel(targetKind, targetKey)}</span>
            </div>
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="idp-map-connector">Connector</FieldLabel>
                <NativeSelect
                  id="idp-map-connector"
                  value={connectorId}
                  onChange={(e) => setConnectorId(e.target.value)}
                >
                  {connectors.map((c) => (
                    <NativeSelectOption key={c.id} value={c.id}>
                      {c.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="idp-map-realm">Realm</FieldLabel>
                <NativeSelect
                  id="idp-map-realm"
                  value={realmId}
                  disabled={lockTarget}
                  onChange={(e) => setRealmId(e.target.value)}
                >
                  {realms.map((r) => (
                    <NativeSelectOption key={r.id} value={r.id}>
                      {r.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="idp-map-group">IdP group name</FieldLabel>
              <Input
                id="idp-map-group"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={targetKind === "data-acl" ? "finance-readers" : "secops-admins"}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="idp-map-kind">Target kind</FieldLabel>
                <NativeSelect
                  id="idp-map-kind"
                  value={targetKind}
                  disabled={lockTarget}
                  onChange={(e) => {
                    const next = e.target.value as IdpMappingTargetKind
                    setTargetKind(next)
                    if (next === "network-rules") setTargetKey("")
                  }}
                >
                  <NativeSelectOption value="data-acl">Data bucket ACL</NativeSelectOption>
                  <NativeSelectOption value="network-rules">Network rules</NativeSelectOption>
                </NativeSelect>
              </Field>
              {targetKind === "data-acl" && (
                <Field>
                  <FieldLabel htmlFor="idp-map-bucket">Bucket name (blank = realm default)</FieldLabel>
                  <Input
                    id="idp-map-bucket"
                    className="font-mono"
                    value={targetKey}
                    disabled={lockTarget && defaultTargetKey !== ""}
                    onChange={(e) => setTargetKey(e.target.value)}
                    placeholder="finance-ledger"
                  />
                </Field>
              )}
            </div>
          </>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="idp-map-action">Action</FieldLabel>
            <NativeSelect
              id="idp-map-action"
              value={action}
              onChange={(e) => setAction(e.target.value as "allow" | "deny")}
            >
              <NativeSelectOption value="allow">Allow</NativeSelectOption>
              <NativeSelectOption value="deny">Deny</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="idp-map-priority">Priority</FieldLabel>
            <Input
              id="idp-map-priority"
              type="number"
              min={0}
              max={65535}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </Field>
        </div>

        {targetKind === "data-acl" ? (
          <div className="space-y-3 border border-border p-3">
            <Field>
              <FieldLabel>Allowed / denied operations</FieldLabel>
              <div className="flex flex-wrap gap-3 text-xs">
                {DATA_OPS.map((op) => (
                  <label key={op} className="flex items-center gap-1.5">
                    <Checkbox
                      checked={ops.includes(op)}
                      onCheckedChange={(checked) =>
                        setOps((prev) =>
                          checked === true
                            ? [...new Set([...prev, op])]
                            : prev.filter((x) => x !== op),
                        )
                      }
                    />
                    <span>{DATA_OP_LABELS[op]}</span>
                  </label>
                ))}
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="idp-map-prefix">Key prefix (optional)</FieldLabel>
              <Input
                id="idp-map-prefix"
                className="font-mono"
                value={keyPrefix}
                onChange={(e) => setKeyPrefix(e.target.value)}
                placeholder="reports/"
              />
            </Field>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={requireJitDekWrap}
                onCheckedChange={(v) => setRequireJitDekWrap(v === true)}
              />
              Require JIT grant for DEK wrap
            </label>
            {showBridgeAdminWarn && (
              <Callout tone="warn" className="text-xs">
                <b className="font-semibold">S3 bridge admin note:</b> IdP mappings compile to per-node{" "}
                <code className="font-mono">peerKind: &quot;id&quot;</code> rules, which do not cover Guardian&apos;s ephemeral S3 bridge AnchorID. Ensure a realm-wide <code className="font-mono">admin</code> rule exists before relying on bridge bucket administration.
              </Callout>
            )}
          </div>
        ) : (
          <div className="space-y-3 border border-border p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="idp-map-dst">Destination CIDR (optional)</FieldLabel>
                <Input
                  id="idp-map-dst"
                  className="font-mono"
                  value={dstPrefix}
                  onChange={(e) => setDstPrefix(e.target.value)}
                  placeholder="10.20.0.0/24"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="idp-map-proto">Protocol</FieldLabel>
                <NativeSelect
                  id="idp-map-proto"
                  value={proto}
                  onChange={(e) => setProto(e.target.value)}
                >
                  <NativeSelectOption value="6">TCP (6)</NativeSelectOption>
                  <NativeSelectOption value="17">UDP (17)</NativeSelectOption>
                  <NativeSelectOption value="1">ICMP (1)</NativeSelectOption>
                  <NativeSelectOption value="0">Any (0)</NativeSelectOption>
                  {hasCustomProto && (
                    <NativeSelectOption value={proto}>Protocol {proto}</NativeSelectOption>
                  )}
                </NativeSelect>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="idp-map-port-min">Port min (blank = any)</FieldLabel>
                <Input
                  id="idp-map-port-min"
                  type="number"
                  min={0}
                  max={65535}
                  value={portMin}
                  onChange={(e) => setPortMin(e.target.value)}
                  placeholder="443"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="idp-map-port-max">Port max (blank = same as min)</FieldLabel>
                <Input
                  id="idp-map-port-max"
                  type="number"
                  min={0}
                  max={65535}
                  value={portMax}
                  onChange={(e) => setPortMax(e.target.value)}
                  placeholder="443"
                />
              </Field>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-5 pt-1 text-xs">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={defaultDeny}
              onCheckedChange={(v) => setDefaultDeny(v === true)}
            />
            Default deny when creating new policy
          </label>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={enabled}
              onCheckedChange={(v) => setEnabled(v === true)}
            />
            Enabled
          </label>
        </div>
      </div>

      <DialogFooter className="mx-0 mb-0 shrink-0">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              if (pending || saveMappingInFlightRef.current) return
              onClose()
            }}
          >
            Cancel
          </Button>
          <PendingButton
            type="submit"
            pending={pending}
            pendingLabel={isEditing ? "Saving…" : "Creating…"}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
          >
            {isEditing ? "Save changes" : "Create mapping"}
          </PendingButton>
        </DialogFooter>
    </form>
  )
}

export interface IdpCompilePreviewDialogProps {
  mapping: IdpPolicyMappingView | null
  connectorName?: string
  links?: readonly IdpIdentityLinkView[]
  linksError?: Error | null
  nodes?: readonly { id: string; name: string; anchor?: string; anchorId?: string }[]
  canWrite: boolean
  parentCompilePending?: boolean
  onOpenChange: (open: boolean) => void
  onCompiled?: (result: IdpCompilePreview) => void
  targetHref?: string
}

export function IdpCompilePreviewDialog({
  mapping,
  connectorName,
  links = [],
  linksError = null,
  nodes = [],
  canWrite,
  parentCompilePending = false,
  onOpenChange,
  onCompiled,
  targetHref,
}: IdpCompilePreviewDialogProps) {
  const [compilingId, setCompilingId] = React.useState<string | null>(null)
  const compilingInFlightRef = React.useRef(false)
  const isCompiling = Boolean(mapping && compilingId === mapping.id)
  return (
    <Dialog
      open={Boolean(mapping)}
      onOpenChange={(o) => {
        if (!o && (isCompiling || compilingInFlightRef.current)) return
        onOpenChange(o)
      }}
    >
      <DialogContent showCloseButton={false} className={cn(scrollDialog, "sm:max-w-xl")}>
        {mapping ? (
          <IdpCompilePreviewBody
            key={mapping.id}
            mapping={mapping}
            connectorName={connectorName}
            links={links}
            linksError={linksError}
            nodes={nodes}
            canWrite={canWrite}
            parentCompilePending={parentCompilePending}
            compilingInFlightRef={compilingInFlightRef}
            onCompilingChange={(active) => setCompilingId(active ? mapping.id : null)}
            onClose={() => onOpenChange(false)}
            onCompiled={onCompiled}
            targetHref={targetHref}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function IdpCompilePreviewBody({
  mapping,
  connectorName,
  links,
  linksError,
  nodes,
  canWrite,
  parentCompilePending,
  compilingInFlightRef,
  onCompilingChange,
  onClose,
  onCompiled,
  targetHref,
}: {
  mapping: IdpPolicyMappingView
  connectorName?: string
  links: readonly IdpIdentityLinkView[]
  linksError: Error | null
  nodes: readonly { id: string; name: string; anchor?: string; anchorId?: string }[]
  canWrite: boolean
  parentCompilePending: boolean
  compilingInFlightRef: React.MutableRefObject<boolean>
  onCompilingChange: (compiling: boolean) => void
  onClose: () => void
  onCompiled?: (result: IdpCompilePreview) => void
  targetHref?: string
}) {
  // React Query aborts the in-flight dry-run POST on unmount/close via `signal`,
  // so Strict Mode in dev cancels and re-issues while production sends 1 POST.
  const previewQuery = useIdpMappingPreview(mapping.id, canWrite)
  const { mutateAsync: runCompile } = useCompileIdpMapping()
  const preview = previewQuery.data ?? null
  const previewError = previewQuery.error
    ? errMsg(previewQuery.error, "Failed to run dry-run compile preview.")
    : null
  const [compiling, setCompiling] = React.useState(false)
  const [compileError, setCompileError] = React.useState<string | null>(null)
  const mountedRef = useMountedRef()
  const loadingPreview = canWrite && previewQuery.isPending

  const rulePrefix = `${mappingRulePrefix(mapping.id)}*`
  const tmpl = mapping.specTemplate
  const isBridgeAdmin =
    mapping.targetKind === "data-acl" &&
    tmpl.action === "allow" &&
    parseTemplateOps(tmpl.ops).includes("admin")

  const nodeByAnchor = React.useMemo(() => {
    const map = new Map<string, { id: string; name: string }>()
    for (const n of nodes) {
      const a = n.anchor ?? n.anchorId
      if (a) map.set(a, { id: n.id, name: n.name })
    }
    return map
  }, [nodes])

  const linkByAnchor = React.useMemo(() => {
    const map = new Map<string, IdpIdentityLinkView>()
    for (const l of links) {
      if (l.connectorId === mapping.connectorId) {
        map.set(l.anchorId, l)
      }
    }
    return map
  }, [links, mapping.connectorId])

  async function handleCompileNow() {
    if (!canWrite || !mapping.enabled || compiling || parentCompilePending || compilingInFlightRef.current) return
    compilingInFlightRef.current = true
    setCompiling(true)
    onCompilingChange(true)
    setCompileError(null)
    try {
      const res = await runCompile({ id: mapping.id, dryRun: false })
      if (!mountedRef.current) return
      onCompiled?.(res)
      onClose()
    } catch (err) {
      if (!mountedRef.current) return
      setCompileError(errMsg(err, "Failed to compile policy mapping."))
    } finally {
      compilingInFlightRef.current = false
      onCompilingChange(false)
      if (mountedRef.current) setCompiling(false)
    }
  }

  return (
    <>
      <DialogHeader className="min-w-0 shrink-0 px-4 pt-4">
        <DialogTitle className="min-w-0 wrap-anywhere">Dry-run compile preview</DialogTitle>
        <DialogDescription className="min-w-0 wrap-anywhere">
          Group <strong className="font-mono text-foreground">{mapping.groupName}</strong> resolves to{" "}
          {preview ? preview.ruleCount : mapping.lastCompiledCount} compliant AnchorID(s) — zero UPNs or group names are published to anchor.
        </DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-xs">
        <div className="grid grid-cols-1 gap-2 border border-border bg-muted/40 p-3 sm:grid-cols-2">
          <div>
            <span className="text-foreground/60">Connector: </span>
            <span className="font-medium text-foreground">{connectorName ?? short(mapping.connectorId)}</span>
          </div>
          <div>
            <span className="text-foreground/60">Target: </span>
            <span className="font-medium text-foreground">
              {targetDisplayLabel(mapping.targetKind, mapping.targetKey)}
            </span>
          </div>
          <div>
            <span className="text-foreground/60">Rule ID prefix: </span>
            <span className="font-mono font-medium text-foreground">{rulePrefix}</span>
          </div>
          <div>
            <span className="text-foreground/60">Template: </span>
            <span className="font-mono text-foreground">
              {summarizeTemplate(mapping.targetKind, tmpl)}
            </span>
          </div>
          <div>
            <span className="text-foreground/60">Default posture: </span>
            <span className="font-medium text-foreground">
              {tmpl.defaultDeny === false ? "Default allow" : "Default deny"}
            </span>
          </div>
          <div>
            <span className="text-foreground/60">Status: </span>
            <span className="font-medium text-foreground">
              {mapping.enabled ? "Enabled" : "Disabled"}
            </span>
          </div>
        </div>

        {isBridgeAdmin && (
          <Callout tone="warn" className="text-xs">
            <b className="font-semibold">S3 bridge admin note:</b> this mapping grants <code className="font-mono">admin</code> per matched node AnchorID, which does not cover Guardian&apos;s ephemeral S3 bridge AnchorID.
          </Callout>
        )}

        {!canWrite ? (
          <div className="border border-border bg-muted/40 p-3 text-foreground">
            Dry-run compile preview requires Administrator access. Existing compiled rules remain visible on the policy screen.
          </div>
        ) : loadingPreview ? (
          <div className="py-4">
            <Loading label="Running dry-run preview" />
          </div>
        ) : previewError ? (
          <ProblemText>{previewError}</ProblemText>
        ) : preview && preview.matchedAnchorIds.length === 0 ? (
          <div className="border border-border bg-muted/40 p-3 text-foreground/60">
            No compliant, active nodes matched this group.
          </div>
        ) : preview ? (
          <div className="overflow-x-auto border border-border">
            <Table>
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Node</TableHead>
                  <TableHead className={tableHead}>UPN</TableHead>
                  <TableHead className={tableHead}>Posture</TableHead>
                  <TableHead className={tableHead}>AnchorID</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.matchedAnchorIds.map((anchorId) => {
                  const node = nodeByAnchor.get(anchorId)
                  const link = linkByAnchor.get(anchorId)
                  const postureText = link?.userDisabled
                    ? "Disabled"
                    : link
                      ? POSTURE_LABEL[link.postureState]
                      : "Unknown"
                  const postureTone = link?.userDisabled
                    ? "bad"
                    : link?.postureState === "compliant"
                      ? "ok"
                      : link?.postureState === "non_compliant"
                        ? "bad"
                        : "muted"
                  return (
                    <TableRow key={anchorId}>
                      <TableCell className={cn(tableCell, "font-medium")}>
                        {node?.name ?? "Unmatched node"}
                      </TableCell>
                      <TableCell className={tableCell}>
                        {link?.upn ?? "—"}
                      </TableCell>
                      <TableCell className={tableCell}>
                        <Badge variant="outline" className={toneBadge[postureTone]}>
                          {postureText}
                        </Badge>
                      </TableCell>
                      <TableCell className={cn(tableCell, "font-mono text-muted-foreground max-sm:py-3.5")}>
                        <span className="inline-flex items-center gap-1">
                          <span className="max-sm:hidden">
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <span
                                    tabIndex={0}
                                    className="cursor-default focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                                  >
                                    {short(anchorId)}
                                  </span>
                                }
                              />
                              <TooltipContent className="font-mono">{anchorId}</TooltipContent>
                            </Tooltip>
                          </span>
                          <span className="font-mono text-xs sm:hidden">{short(anchorId)}</span>
                          <InfoTip label="Show full AnchorID" className="sm:hidden after:-inset-3.5">
                            <span className="font-mono break-all">{anchorId}</span>
                          </InfoTip>
                        </span>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        ) : null}

        {canWrite && linksError ? (
          <ProblemText>
            Could not load identity links for UPN/posture enrichment: {errMsg(linksError, "request failed.")}
          </ProblemText>
        ) : null}

        {compileError ? <ProblemText>{compileError}</ProblemText> : null}
      </div>

      <DialogFooter className="mx-0 mb-0 shrink-0 flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={compiling}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => {
            if (compiling || compilingInFlightRef.current) return
            onClose()
          }}
        >
          Close
        </Button>
        {targetHref && (
          <Link href={targetHref} className={buttonVariants({ variant: "outline" })}>
            Open policy screen
          </Link>
        )}
        {canWrite && (
          <ReasonTooltip
            reason={
              !mapping.enabled
                ? "Mapping is disabled"
                : loadingPreview
                  ? "Loading preview…"
                  : compiling || parentCompilePending
                    ? "Compile already in progress"
                    : null
            }
          >
            <PendingButton
              type="button"
              pending={compiling}
              pendingLabel="Compiling…"
              disabled={!mapping.enabled || loadingPreview || parentCompilePending}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => void handleCompileNow()}
            >
              Compile now
            </PendingButton>
          </ReasonTooltip>
        )}
      </DialogFooter>
    </>
  )
}

export interface IdpPolicyMappingsPanelProps {
  realmId: string
  targetKind: IdpMappingTargetKind
  targetKey?: string
  title?: string
}

export function IdpPolicyMappingsPanel({
  realmId,
  targetKind,
  targetKey,
  title,
}: IdpPolicyMappingsPanelProps) {
  const g = useConsole()
  const canRead = g.can.idpRead
  const canWrite = g.can.idpWrite

  const status = useIdpStatus(canRead)
  const idpEnabled = canRead && status.data?.enabled === true
  const connectors = useIdpConnectors(idpEnabled)
  const mappings = useIdpMappings(idpEnabled, { realmId })
  const refreshMappings = useRefresh([idpFilterKey(idpKeys.mappings, { realmId })])
  const mut = useIdpMutations()
  const mounted = useMountedRef()

  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<IdpPolicyMappingView | null>(null)
  const [previewing, setPreviewing] = React.useState<IdpPolicyMappingView | null>(null)
  const [deleting, setDeleting] = React.useState<IdpPolicyMappingView | null>(null)
  const [search, setSearch] = React.useState("")
  const compileInFlightRef = React.useRef(false)
  const links = useIdpLinks(
    idpEnabled && canWrite && Boolean(previewing),
    previewing ? { realmId: previewing.realmId, connectorId: previewing.connectorId } : { realmId },
  )

  const connectorList = connectors.data ?? []
  const connectorNameById = new Map(connectorList.map((c) => [c.id, c.name]))
  const allMappings = mappings.data ?? []
  const filteredMappings = allMappings.filter(
    (m) =>
      m.targetKind === targetKind &&
      (targetKey === undefined || m.targetKey === targetKey),
  )
  const searchNeedle = search.trim().toLowerCase()
  const visibleMappings = filteredMappings.filter((m) => {
    if (!searchNeedle) return true
    const connName = connectorNameById.get(m.connectorId) ?? short(m.connectorId)
    return `${m.groupName} ${connName} ${targetDisplayLabel(m.targetKind, m.targetKey)} ${summarizeTemplate(m.targetKind, m.specTemplate)}`
      .toLowerCase()
      .includes(searchNeedle)
  })
  const mappingPager = usePager(
    visibleMappings,
    10,
    `${realmId}:${targetKind}:${targetKey ?? ""}:${searchNeedle}`,
  )

  if (!canRead) return null

  const panelTitle =
    title ??
    (targetKind === "data-acl"
      ? "IdP group policy mappings (Data ACL)"
      : "IdP group policy mappings (Network rules)")

  const realms = g.realms.filter((r) => r.status !== "archived").map((r) => ({ id: r.id, name: r.name }))
  const compilingId = mut.compileMapping.isPending && mut.compileMapping.variables?.dryRun === false
    ? mut.compileMapping.variables.id
    : null

  const handleCompile = (m: IdpPolicyMappingView) => {
    if (!canWrite || !m.enabled || mut.compileMapping.isPending || compileInFlightRef.current) return
    compileInFlightRef.current = true
    mut.compileMapping.mutate(
      { id: m.id, dryRun: false },
      {
        onSuccess: (res) => {
          if (mounted.current) g.flash(`Compiled ${res.ruleCount} rule(s) for ${m.groupName}.`)
        },
        onError: (err) => {
          if (mounted.current) g.flash(errMsg(err, "Failed to compile policy mapping."))
        },
        onSettled: () => {
          compileInFlightRef.current = false
        },
      },
    )
  }

  const anyError = status.error || connectors.error || mappings.error

  return (
    <Card className="gap-0 py-0" data-testid="idp-policy-mappings-panel">
      <PanelHeader
        title={panelTitle}
        meta="Compile IdP groups into local AnchorID rules. Group names and UPNs stay inside Guardian."
        action={
          canWrite && idpEnabled && connectorList.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditing(null)
                setDialogOpen(true)
              }}
            >
              <PlusIcon data-icon="inline-start" aria-hidden />
              New mapping
            </Button>
          ) : undefined
        }
      />

      {status.isPending ? (
        <div className="px-4 py-4">
          <Loading label="Loading IdP status" />
        </div>
      ) : anyError ? (
        <div className="p-4">
          <ReadError
            title="Could not load IdP policy mappings"
            error={anyError}
            retry={{
              refetch: () =>
                Promise.all([status.refetch(), connectors.refetch(), mappings.refetch()]),
              isFetching: status.isFetching || connectors.isFetching || mappings.isFetching,
            }}
          />
        </div>
      ) : status.data?.enabled === false ? (
        <div className="p-4">
          <div className="border border-border bg-muted/40 px-3 py-2.5 text-xs text-foreground">
            Enterprise IdP connectors are disabled on this Guardian server. Set{" "}
            <code className="font-mono">GUARDIAN_IDP_CONNECTORS=on</code> in{" "}
            <code className="font-mono">secrets/.env</code> (or Helm{" "}
            <code className="font-mono">overlay.idpConnectors=true</code>) to compile IdP group memberships into policy rules.
          </div>
        </div>
      ) : connectors.isPending || mappings.isPending ? (
        <div className="px-4 py-4">
          <Loading label="Loading policy mappings" />
        </div>
      ) : connectorList.length === 0 ? (
        <div className="p-4">
          <div className="border border-border bg-muted/40 px-3 py-2.5 text-xs text-foreground">
            No IdP connectors configured yet.{" "}
            <Link href="/manage/integrations" className={linkText}>
              {canWrite ? "Configure in Manage → Integrations" : "View in Manage → Integrations"}
            </Link>
            .
          </div>
        </div>
      ) : filteredMappings.length === 0 ? (
        <EmptyState title="No IdP policy mappings">
          {targetKind === "data-acl"
            ? "Create a mapping to compile an IdP group directly into Data ACL rules for this realm or bucket."
            : "Create a mapping to compile an IdP group directly into Network access rules for this realm."}
        </EmptyState>
      ) : (
        <>
          <DataToolbar>
            <TableSearch
              value={search}
              onChange={setSearch}
              placeholder="Group, connector or template"
              label="Search policy mappings"
            />
            {searchNeedle ? (
              <Button variant="ghost" size="sm" onClick={() => setSearch("")}>
                Clear search
              </Button>
            ) : null}
            <TableRefresh refresh={refreshMappings} label="Refresh policy mappings" />
          </DataToolbar>

          {visibleMappings.length === 0 ? (
            <NoMatch onClear={() => setSearch("")}>No IdP policy mappings match.</NoMatch>
          ) : (
          <>
          <ul aria-label="IdP policy mappings" className="divide-y md:hidden">
            {mappingPager.pageRows.map((m) => {
              const connName = connectorNameById.get(m.connectorId) ?? short(m.connectorId)
              const isCompilingThis = compilingId === m.id
              return (
                <li key={m.id} className="space-y-2 px-4 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-medium">{m.groupName}</span>
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <StatusDot tone={m.enabled ? "ok" : "muted"} />
                      {m.enabled ? "Enabled" : "Disabled"}
                    </span>
                  </div>
                  <div className="text-muted-foreground">
                    {connName} · {targetDisplayLabel(m.targetKind, m.targetKey)}
                  </div>
                  <div className="font-mono text-muted-foreground">
                    {summarizeTemplate(m.targetKind, m.specTemplate)}
                  </div>
                  <div className="text-muted-foreground">
                    {m.lastCompiledAt
                      ? `Compiled ${m.lastCompiledCount} node(s) · ${ftime(m.lastCompiledAt)}`
                      : "Not compiled yet"}
                  </div>
                  {canWrite && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-11"
                        onClick={() => setPreviewing(m)}
                      >
                        <EyeIcon data-icon="inline-start" aria-hidden />
                        Preview
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-11"
                        onClick={() => {
                          setEditing(m)
                          setDialogOpen(true)
                        }}
                      >
                        <PencilIcon data-icon="inline-start" aria-hidden />
                        Edit
                      </Button>
                      <ReasonTooltip
                        reason={
                          !m.enabled
                            ? "Mapping is disabled"
                            : mut.compileMapping.isPending
                              ? "Compile already in progress"
                              : null
                        }
                      >
                        <PendingButton
                          variant="outline"
                          size="sm"
                          className="h-11 data-disabled:opacity-50"
                          pending={isCompilingThis}
                          pendingLabel="Compiling…"
                          disabled={!m.enabled || mut.compileMapping.isPending}
                          focusableWhenDisabled
                          onClick={() => handleCompile(m)}
                        >
                          <PlayIcon data-icon="inline-start" aria-hidden />
                          Compile
                        </PendingButton>
                      </ReasonTooltip>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="ml-auto size-11"
                              aria-label={`Delete mapping ${m.groupName}`}
                              onClick={() => {
                                mut.deleteMapping.reset()
                                setDeleting(m)
                              }}
                            />
                          }
                        >
                          <Trash2Icon aria-hidden />
                        </TooltipTrigger>
                        <TooltipContent>Delete mapping</TooltipContent>
                      </Tooltip>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>

          <div className="overflow-x-auto max-md:hidden">
            <Table>
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Group</TableHead>
                  <TableHead className={tableHead}>Connector</TableHead>
                  <TableHead className={tableHead}>Target</TableHead>
                  <TableHead className={tableHead}>Template</TableHead>
                  <TableHead className={tableHead}>Status</TableHead>
                  <TableHead className={tableHead}>Compiled</TableHead>
                  {canWrite && <TableHead className={cn(tableHead, "text-right")}>Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {mappingPager.pageRows.map((m) => {
                  const connName = connectorNameById.get(m.connectorId) ?? short(m.connectorId)
                  const isCompilingThis = compilingId === m.id
                  return (
                    <TableRow key={m.id}>
                      <TableCell className={cn(tableCell, "font-mono font-medium")}>
                        {m.groupName}
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>{connName}</TableCell>
                      <TableCell className={cn(tableCell, "text-xs")}>
                        {targetDisplayLabel(m.targetKind, m.targetKey)}
                      </TableCell>
                      <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>
                        {summarizeTemplate(m.targetKind, m.specTemplate)}
                      </TableCell>
                      <TableCell className={tableCell}>
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <StatusDot tone={m.enabled ? "ok" : "muted"} />
                          {m.enabled ? "Enabled" : "Disabled"}
                        </span>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-xs text-muted-foreground")}>
                        {m.lastCompiledAt ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span
                                  tabIndex={0}
                                  className="cursor-default focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                                >
                                  {m.lastCompiledCount} node{m.lastCompiledCount === 1 ? "" : "s"}
                                </span>
                              }
                            />
                            <TooltipContent>{ftime(m.lastCompiledAt)}</TooltipContent>
                          </Tooltip>
                        ) : (
                          "Never"
                        )}
                      </TableCell>
                      {canWrite && (
                        <TableCell className={cn(tableCell, "whitespace-nowrap text-right")}>
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => setPreviewing(m)}
                            >
                              Preview
                            </Button>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                setEditing(m)
                                setDialogOpen(true)
                              }}
                            >
                              Edit
                            </Button>
                            <ReasonTooltip
                              reason={
                                !m.enabled
                                  ? "Mapping is disabled"
                                  : mut.compileMapping.isPending
                                    ? "Compile already in progress"
                                    : null
                              }
                            >
                              <PendingButton
                                variant="outline"
                                size="xs"
                                className="data-disabled:opacity-50"
                                pending={isCompilingThis}
                                pendingLabel="Compiling…"
                                disabled={!m.enabled || mut.compileMapping.isPending}
                                focusableWhenDisabled
                                onClick={() => handleCompile(m)}
                              >
                                Compile
                              </PendingButton>
                            </ReasonTooltip>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Delete mapping ${m.groupName}`}
                                    onClick={() => {
                                      mut.deleteMapping.reset()
                                      setDeleting(m)
                                    }}
                                  />
                                }
                              >
                                <Trash2Icon aria-hidden />
                              </TooltipTrigger>
                              <TooltipContent>Delete mapping</TooltipContent>
                            </Tooltip>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <DataPager pager={mappingPager.pager} />
          </>
          )}
        </>
      )}

      {canWrite && (
        <IdpMappingDialog
          open={dialogOpen}
          onOpenChange={(o) => {
            setDialogOpen(o)
            if (!o) setEditing(null)
          }}
          connectors={connectorList}
          realms={realms}
          defaultRealmId={realmId}
          defaultTargetKind={targetKind}
          defaultTargetKey={targetKey ?? ""}
          lockTarget={targetKey !== undefined}
          editing={editing}
          onSaved={(saved) =>
            g.flash(
              editing
                ? `Updated mapping for ${saved.groupName}.`
                : `Created mapping for ${saved.groupName}.`,
            )
          }
        />
      )}

      <IdpCompilePreviewDialog
        mapping={previewing}
        connectorName={previewing ? connectorNameById.get(previewing.connectorId) : undefined}
        links={links.data ?? []}
        linksError={links.error}
        nodes={g.nodes}
        canWrite={canWrite}
        parentCompilePending={mut.compileMapping.isPending}
        onOpenChange={(o) => {
          if (!o) setPreviewing(null)
        }}
        onCompiled={(res) =>
          g.flash(`Compiled ${res.ruleCount} rule(s) for ${res.groupName}.`)
        }
      />

      {deleting ? (
        <ConfirmConsequenceDialog
          key={deleting.id}
          title="Delete policy mapping"
          description={
            <>
              This deletes the policy mapping for{" "}
              <span className="font-mono font-medium text-foreground">{deleting.groupName}</span>.
            </>
          }
          items={idpMappingDeleteConsequences(deleting.id)}
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          pending={mut.deleteMapping.isPending}
          error={mut.deleteMapping.error}
          flashMessage={`Deleted mapping for ${deleting.groupName}.`}
          onConfirm={() => mut.deleteMapping.mutateAsync(deleting.id)}
          onSuccess={() => setDeleting(null)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </Card>
  )
}
