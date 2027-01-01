"use client"

import * as React from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BoxIcon,
  PencilIcon,
  PlusIcon,
  ShieldAlertIcon,
  Trash2Icon,
  XIcon,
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataPanel, NoMatch, SearchRefreshToolbar } from "@/components/console/data-toolbar"
import { ProblemText } from "@/components/console/form-field"
import { IdpPolicyMappingsPanel, IdpProvenanceBadge } from "@/components/console/idp/policy-mappings-panel"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Callout,
  dataPanelBody,
  linkText,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  Segmented,
  tableCell,
  tableHead,
  tableHeadRow,
  UnderlineTabs,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { emptyCard, EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useIdpLinks, useIdpStatus } from "@/hooks/use-idp"
import {
  useCreatePolicy,
  useDeletePolicy,
  useRealmPolicies,
  useSimulateRules,
  useUpdatePolicy,
} from "@/hooks/use-policies"
import type {
  ApiPolicy,
  ApiRuleSpec,
  ApiSimulationResult,
} from "@/lib/guardian/api-types"
import { isValidCidr } from "@/lib/guardian/control"
import {
  detectShadowed,
  PROTO_LABEL,
  sortRules,
} from "@/lib/guardian/policies"
import { isIdpRuleId } from "@/lib/guardian/residency"
import { toneBadge, toneText } from "@/lib/guardian/tone"

type PolicyTab = "rules" | "controls"
type RuleFilter = "all" | "allow" | "deny" | "paused"

const RATE_PRESETS: Record<
  string,
  { label: string; packetsPerSec: number; synsPerSec: number; newFlowsPerSec: number }
> = {
  relaxed: { label: "Relaxed", packetsPerSec: 100_000, synsPerSec: 5_000, newFlowsPerSec: 5_000 },
  balanced: { label: "Balanced", packetsPerSec: 50_000, synsPerSec: 1_500, newFlowsPerSec: 2_000 },
  strict: { label: "Strict", packetsPerSec: 10_000, synsPerSec: 300, newFlowsPerSec: 500 },
}

const protoLabel = (proto: number) => PROTO_LABEL[proto] ?? `Proto ${proto}`

function asRuleList(policy: ApiPolicy | undefined): ApiRuleSpec[] {
  if (!policy || !Array.isArray(policy.spec.rules)) return []
  return policy.spec.rules as ApiRuleSpec[]
}

function peerLabel(
  r: ApiRuleSpec,
  nodeNameByAnchor: ReadonlyMap<string, string>,
  upnByAnchor: ReadonlyMap<string, string>
): string {
  if (r.peerKind === "any") return "Any node"
  if (r.peerKind === "id") {
    const id = r.peerId ?? ""
    const nodeName = id ? nodeNameByAnchor.get(id) : undefined
    const upn = id ? upnByAnchor.get(id) : undefined
    if (nodeName && upn) return `${nodeName} (${upn})`
    if (nodeName) return nodeName
    if (upn) return `${upn} (${id.slice(0, 12)}…)`
    return `Node ${id.slice(0, 12)}…`
  }
  if (r.peerKind === "realm") return `Realm: ${r.realmId ?? ""}`
  if (r.taintRedacted) return "Compartment (redacted)"
  return `Compartment: ${r.taint ?? ""}`
}

function dstLabel(r: ApiRuleSpec): string {
  if (r.dstKind === "any") return "Any destination"
  if (r.dstKind === "self") return "This node"
  return r.dstPrefix ?? ""
}

function svcLabel(r: ApiRuleSpec): string {
  const p = protoLabel(r.proto)
  if (!r.portMin && !r.portMax) return p
  if (r.portMin === r.portMax) return `${p}/${r.portMin}`
  return `${p}/${r.portMin}-${r.portMax}`
}

/**
 * Computes rule priorities that guarantee `next` sorts in exact top-to-bottom
 * order under `sortRules` (`priority DESC`, `deny` before `allow`, `id ASC`),
 * preserving every unmoved rule's priority whenever a midpoint gap exists.
 */
function assignOrderPriorities(next: ApiRuleSpec[], movedIndex: number): ApiRuleSpec[] {
  const fallback = () => next.map((r, idx) => ({ ...r, priority: (next.length - idx) * 10 }))
  const prev = movedIndex > 0 ? next[movedIndex - 1] : null
  const after = movedIndex < next.length - 1 ? next[movedIndex + 1] : null
  let candidate: number | null = null

  if (!prev && after) {
    if (after.priority < 65535) candidate = after.priority + 1
  } else if (prev && !after) {
    if (prev.priority > 0) candidate = prev.priority - 1
  } else if (prev && after && prev.priority - after.priority > 1) {
    candidate = Math.floor((prev.priority + after.priority) / 2)
  }

  if (candidate === null || candidate < 0 || candidate > 65535) return fallback()
  const updated = next.map((r, idx) => (idx === movedIndex ? { ...r, priority: candidate } : r))
  const sortedIds = sortRules(updated).map((r) => r.id)
  const expectedIds = updated.map((r) => r.id)
  if (sortedIds.every((id, idx) => id === expectedIds[idx])) return updated
  return fallback()
}

function IconTooltipButton({
  label,
  disabled,
  focusableWhenDisabled,
  className,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  focusableWhenDisabled?: boolean
  className?: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            focusableWhenDisabled={focusableWhenDisabled}
            className={cn(focusableWhenDisabled && "data-disabled:opacity-50", className)}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Network · Policies: replicated overlay access rules, routing sovereignty,
 * encryption enforcement, rate limits, and private DNS.
 * Read-only for Auditors and viewer-only Managers.
 */
export function PoliciesView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.policiesRead ? (
        <Page>
          <PageHeader
            title="Network policies"
            description="Control who can reach what, test connections, and enforce encryption across your overlay."
          />
          <RoleRequired title="Manager or Auditor role required">
            Policy management is not part of the User role. You can request temporary access under Temporary access.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <PoliciesContent />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function PoliciesContent() {
  const g = useConsole()
  const fallback = useFallbackRealm()
  const [params] = useScopedParams(
    (_, realm) => ({ realm: realm === ALL_REALMS ? "" : realm }),
    (p) => `/network/policies${p.realm ? `?realm=${encodeURIComponent(p.realm)}` : ""}`
  )
  const realmId = params.realm || fallback
  const realm = g.realms.find((r) => r.id === realmId)
  const [tab, setTab] = React.useState<PolicyTab>("rules")
  const [ruleSearch, setRuleSearch] = React.useState("")
  const [ruleFilter, setRuleFilter] = React.useState<RuleFilter>("all")

  const [ruleDialog, setRuleDialog] = React.useState<{
    realmId: string
    open: boolean
    editing: ApiRuleSpec | null
  }>({
    realmId: "",
    open: false,
    editing: null,
  })
  const [deleteRuleTarget, setDeleteRuleTarget] = React.useState<{
    realmId: string
    rule: ApiRuleSpec
  } | null>(null)
  const [simRealm, setSimRealm] = React.useState<string | null>(null)
  const [dnsRealm, setDnsRealm] = React.useState<{ realmId: string } | null>(null)

  const policies = useRealmPolicies(realmId, { enabled: Boolean(realm) && g.can.policiesRead })
  const idpStatus = useIdpStatus(g.can.idpRead)
  const idpEnabled = g.can.idpRead && idpStatus.data?.enabled === true
  const idpLinks = useIdpLinks(idpEnabled && Boolean(realm), { realmId })
  const createPolicy = useCreatePolicy(realmId)
  const updatePolicy = useUpdatePolicy(realmId)
  const deletePolicy = useDeletePolicy(realmId)
  const simulate = useSimulateRules(realmId)

  const nodeNameByAnchor = React.useMemo(
    () => new Map(g.nodes.map((n) => [n.anchor, n.name])),
    [g.nodes]
  )
  const upnByAnchor = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const l of idpLinks.data ?? []) {
      if (l.upn && !map.has(l.anchorId)) {
        map.set(l.anchorId, l.upn)
      }
    }
    return map
  }, [idpLinks.data])

  const canEdit = Boolean(realm) && g.can.policiesWrite && g.canOperateRealm(realm!.id)
  const all = React.useMemo(() => policies.data ?? [], [policies.data])
  const rulePolicy = all.find((p) => p.kind === "rules" && p.targetKey === "")
  const rules = React.useMemo(() => sortRules(asRuleList(rulePolicy)), [rulePolicy])
  const shadowed = React.useMemo(
    () => detectShadowed(rules, { includeTaints: canEdit }).byId,
    [rules, canEdit]
  )

  const q = ruleSearch.trim().toLowerCase()
  const filteredRules = React.useMemo(
    () =>
      rules
        .map((r, i) => ({ r, order: i + 1, conflict: shadowed.get(r.id) ?? null }))
        .filter(({ r }) => {
          if (ruleFilter === "allow" && r.action !== "allow") return false
          if (ruleFilter === "deny" && r.action !== "deny") return false
          if (ruleFilter === "paused" && r.enabled !== false) return false
          if (q) {
            const hay = `${r.name ?? ""} ${r.id} ${peerLabel(r, nodeNameByAnchor, upnByAnchor)} ${dstLabel(r)} ${svcLabel(r)}`.toLowerCase()
            if (!hay.includes(q)) return false
          }
          return true
        }),
    [rules, shadowed, ruleFilter, q, nodeNameByAnchor, upnByAnchor]
  )

  const rulePager = usePager(filteredRules, 10, `${realmId}:${ruleFilter}:${q}`)

  if (!realm) {
    return (
      <Page>
        <PageHeader
          title="Network policies"
          description="Control who can reach what, test connections, and enforce encryption across your overlay."
        />
        <EmptyState icon={<BoxIcon />} title="No realms available" className={emptyCard}>
          No active sub-realms are currently allocated to your account.
        </EmptyState>
      </Page>
    )
  }

  const realmNodes = g.nodes
    .filter((n) => n.realm === realm.id && n.status === "active" && !n.observer)
    .map((n) => ({ id: n.id, name: n.name, anchorId: n.anchor }))

  const defaultDeny = Boolean(rulePolicy?.spec.defaultDeny)
  const outboundOnly = Boolean(rulePolicy?.spec.outboundOnly)
  const residencyPolicy = all.find((p) => p.kind === "residency")
  const residencyRules = (Array.isArray(residencyPolicy?.spec.rules) ? residencyPolicy.spec.rules : []) as Array<
    Record<string, unknown>
  >
  const cryptoPolicy = all.find((p) => p.kind === "crypto-gate")
  const ratePolicy = all.find((p) => p.kind === "rate-limit")
  const dnsPolicy = all.find((p) => p.kind === "dns")

  const refreshHandle = {
    lastUpdated: () => policies.dataUpdatedAt,
    pending: policies.isFetching,
    refresh: async () => {
      await policies.refetch()
    },
  }

  const hasIdpRules = Boolean(rulePolicy?.idpProvenance?.length) || rules.some((r) => isIdpRuleId(r.id))

  const saveRuleList = async (
    nextRules: ApiRuleSpec[],
    nextPosture?: { defaultDeny: boolean; outboundOnly: boolean },
    options?: { warnIdp?: boolean }
  ) => {
    const spec = {
      defaultDeny: nextPosture?.defaultDeny ?? defaultDeny,
      outboundOnly: nextPosture?.outboundOnly ?? outboundOnly,
      rules: nextRules,
    }
    if (rulePolicy) {
      await updatePolicy.mutateAsync({ policyId: rulePolicy.id, body: { spec } })
    } else {
      await createPolicy.mutateAsync({ kind: "rules", name: `${realm.name} network rules`, spec })
    }
    g.flash(
      options?.warnIdp && hasIdpRules
        ? "Rules published across realm (manual edits to idp-* rules will be overwritten on next compile)"
        : "Rules published across realm"
    )
  }

  const runRuleSave = (
    nextRules: ApiRuleSpec[],
    nextPosture?: { defaultDeny: boolean; outboundOnly: boolean },
    options?: { warnIdp?: boolean }
  ) => {
    void saveRuleList(nextRules, nextPosture, options).catch((err) =>
      g.flash(err instanceof Error ? err.message : "Could not save rules")
    )
  }

  const moveRule = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= rules.length) return
    const next = [...rules]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    runRuleSave(assignOrderPriorities(next, target), undefined, { warnIdp: true })
  }

  const moveAbove = (ruleId: string, targetId: string) => {
    const fromIdx = rules.findIndex((r) => r.id === ruleId)
    const toIdx = rules.findIndex((r) => r.id === targetId)
    if (fromIdx < 0 || toIdx < 0 || fromIdx <= toIdx) return
    const next = [...rules]
    const [item] = next.splice(fromIdx, 1)
    next.splice(toIdx, 0, item)
    runRuleSave(assignOrderPriorities(next, toIdx), undefined, { warnIdp: true })
  }

  const actions =
    tab === "rules" ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setSimRealm(realm.id)}>
          Test access
        </Button>
        {canEdit && (
          <Button size="sm" onClick={() => setRuleDialog({ realmId: realm.id, open: true, editing: null })}>
            <PlusIcon data-icon="inline-start" />
            New access rule
          </Button>
        )}
      </div>
    ) : canEdit ? (
      <Button size="sm" onClick={() => setDnsRealm({ realmId: realm.id })}>
        <PlusIcon data-icon="inline-start" />
        Add domain rule
      </Button>
    ) : null

  return (
    <Page>
      <ProductPages product="network" />
      <PageHeader
        title="Network policies"
        description="Rules run top to bottom and apply automatically across the realm. Active deception and traps live under Defence."
        scope={<RealmScope place="page" />}
      >
        {actions}
      </PageHeader>

      {policies.isPending ? (
        <Loading label="Loading policies" />
      ) : policies.error ? (
        <ReadError
          title="Could not load policies"
          error={policies.error}
          retry={policies}
        />
      ) : (
        <UnderlineTabs
          value={tab}
          onValueChange={setTab}
          label="Policy sections"
          items={[
            {
              value: "rules",
              label:
                shadowed.size > 0
                  ? `Network access (${rules.length}) · ${shadowed.size} alert`
                  : `Network access (${rules.length})`,
            },
            { value: "controls", label: "Routing, limits, encryption & DNS" },
          ]}
          panels={
            <div className="mt-4 space-y-4">
              {tab === "rules" && (
                <>
                  <Card className="flex flex-row flex-wrap items-center justify-between gap-4 p-4">
                    <div className="flex flex-wrap items-center gap-5 text-sm">
                      <label className="inline-flex items-center gap-2">
                        <Checkbox
                          checked={defaultDeny}
                          disabled={!canEdit || updatePolicy.isPending}
                          onCheckedChange={(checked) =>
                            runRuleSave(rules, { defaultDeny: Boolean(checked), outboundOnly })
                          }
                        />
                        <span className="font-medium">Block unapproved traffic</span>
                        <InfoTip label="About blocking unapproved traffic">
                          When enabled, nodes can only communicate where an Allow rule matches.
                        </InfoTip>
                      </label>
                      <label className="inline-flex items-center gap-2">
                        <Checkbox
                          checked={outboundOnly}
                          disabled={!canEdit || updatePolicy.isPending}
                          onCheckedChange={(checked) =>
                            runRuleSave(rules, { defaultDeny, outboundOnly: Boolean(checked) })
                          }
                        />
                        <span className="font-medium">Outbound-only mode</span>
                        <InfoTip label="About outbound-only mode">
                          Nodes may open outbound connections and receive replies, while unsolicited inbound traffic is dropped.
                        </InfoTip>
                      </label>
                    </div>
                    {!canEdit && (
                      <Badge variant="outline" className={toneBadge.muted}>
                        Read-only
                      </Badge>
                    )}
                  </Card>

                  <DataPanel>
                    {rulePolicy && hasIdpRules && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2.5 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">IdP-managed rules</span>
                          <IdpProvenanceBadge provenance={rulePolicy.idpProvenance} hasIdpRules={hasIdpRules} />
                        </div>
                        <span className="text-foreground/60">
                          Manual edits to <code className="font-mono">idp-*</code> rules will be overwritten on the next compile.
                        </span>
                      </div>
                    )}
                    <SearchRefreshToolbar
                      searchValue={ruleSearch}
                      onSearchChange={setRuleSearch}
                      searchLabel="Search rules"
                      searchPlaceholder="Search rules…"
                      hasFilters={Boolean(ruleSearch.trim()) || ruleFilter !== "all"}
                      onClearFilters={() => {
                        setRuleSearch("")
                        setRuleFilter("all")
                      }}
                      refresh={refreshHandle}
                      refreshLabel="Refresh policies"
                    >
                      <Segmented<RuleFilter>
                        value={ruleFilter}
                        onValueChange={setRuleFilter}
                        label="Filter rules"
                        items={[
                          { value: "all", label: "All", count: rules.length },
                          { value: "allow", label: "Allow", count: rules.filter((r) => r.action === "allow").length },
                          { value: "deny", label: "Block", count: rules.filter((r) => r.action === "deny").length },
                          { value: "paused", label: "Paused", count: rules.filter((r) => r.enabled === false).length },
                        ]}
                      />
                    </SearchRefreshToolbar>

                    <div className={cn("flex-1", dataPanelBody)}>
                      <Table className="max-md:hidden">
                        <TableHeader>
                          <TableRow className={tableHeadRow}>
                            <TableHead className={tableHead}>Order</TableHead>
                            <TableHead className={tableHead}>Rule</TableHead>
                            <TableHead className={tableHead}>Action</TableHead>
                            <TableHead className={tableHead}>Who</TableHead>
                            <TableHead className={tableHead}>Destination</TableHead>
                            <TableHead className={tableHead}>Service</TableHead>
                            <TableHead className={tableHead}>State</TableHead>
                            <TableHead className={cn(tableHead, "text-right")} />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {rulePager.pageRows.map(({ r, order, conflict }) => {
                            const active = r.enabled !== false
                            const conflictPos = conflict ? conflict.displayIndex + 1 : null
                            return (
                              <TableRow key={r.id} className={cn(!active && "opacity-60")}>
                                <TableCell className={cn(tableCell, "whitespace-nowrap")}>
                                  <div className="flex items-center gap-1">
                                    <span className="w-6 font-mono text-xs text-muted-foreground">#{order}</span>
                                    {canEdit && (
                                      <>
                                        <IconTooltipButton
                                          label={`Move ${r.name ?? r.id} up`}
                                          disabled={order === 1}
                                          onClick={() => moveRule(order - 1, -1)}
                                        >
                                          <ArrowUpIcon />
                                        </IconTooltipButton>
                                        <IconTooltipButton
                                          label={`Move ${r.name ?? r.id} down`}
                                          disabled={order === rules.length}
                                          onClick={() => moveRule(order - 1, 1)}
                                        >
                                          <ArrowDownIcon />
                                        </IconTooltipButton>
                                      </>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className={tableCell}>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{r.name ?? r.id}</span>
                                    {isIdpRuleId(r.id) && <IdpProvenanceBadge ruleId={r.id} compact />}
                                    {conflict && conflictPos !== null && (
                                      <>
                                        <Badge variant="outline" className={toneBadge.warn}>
                                          Shadowed by #{conflictPos}
                                        </Badge>
                                        {canEdit && (
                                          <button
                                            type="button"
                                            className={cn(linkText, "cursor-pointer text-xs")}
                                            onClick={() => moveAbove(r.id, conflict.shadowedByRuleId)}
                                          >
                                            Move above #{conflictPos}
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                  <div className="font-mono text-xs text-muted-foreground">priority {r.priority}</div>
                                </TableCell>
                                <TableCell className={tableCell}>
                                  <Badge
                                    variant="outline"
                                    className={active ? (r.action === "deny" ? toneBadge.bad : toneBadge.ok) : toneBadge.muted}
                                  >
                                    {active ? (r.action === "deny" ? "Block" : "Allow") : "Paused"}
                                  </Badge>
                                </TableCell>
                                <TableCell className={cn(tableCell, "text-xs")}>
                                  {peerLabel(r, nodeNameByAnchor, upnByAnchor)}
                                </TableCell>
                                <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>{dstLabel(r)}</TableCell>
                                <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>{svcLabel(r)}</TableCell>
                                <TableCell className={tableCell}>
                                  {canEdit ? (
                                    <Button
                                      variant="outline"
                                      size="xs"
                                      aria-label={`${active ? "Active" : "Paused"} (${r.name ?? r.id}): ${active ? "pause" : "resume"}`}
                                      onClick={() =>
                                        runRuleSave(
                                          rules.map((x) => (x.id === r.id ? { ...x, enabled: !active } : x)),
                                          undefined,
                                          { warnIdp: isIdpRuleId(r.id) },
                                        )
                                      }
                                    >
                                      {active ? "Active" : "Paused"}
                                    </Button>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">{active ? "Active" : "Paused"}</span>
                                  )}
                                </TableCell>
                                <TableCell className={cn(tableCell, "whitespace-nowrap text-right")}>
                                  {canEdit && (
                                    <div className="inline-flex items-center gap-1">
                                      <IconTooltipButton
                                        label={`Edit ${r.name ?? r.id}`}
                                        onClick={() => setRuleDialog({ realmId: realm.id, open: true, editing: r })}
                                      >
                                        <PencilIcon />
                                      </IconTooltipButton>
                                      <IconTooltipButton
                                        label={`Remove ${r.name ?? r.id}`}
                                        onClick={() => setDeleteRuleTarget({ realmId: realm.id, rule: r })}
                                      >
                                        <Trash2Icon />
                                      </IconTooltipButton>
                                    </div>
                                  )}
                                </TableCell>
                              </TableRow>
                            )
                          })}
                          {filteredRules.length === 0 && (
                            <TableRow>
                              <TableCell colSpan={8} className="py-8">
                                <NoMatch
                                  onClear={() => {
                                    setRuleSearch("")
                                    setRuleFilter("all")
                                  }}
                                >
                                  No rule matches.
                                </NoMatch>
                              </TableCell>
                            </TableRow>
                          )}
                          <TableRow className="bg-muted/40">
                            <TableCell className={cn(tableCell, "font-mono text-xs")}>Default</TableCell>
                            <TableCell className={cn(tableCell, "text-xs font-medium")}>All other unmatched traffic</TableCell>
                            <TableCell className={tableCell}>
                              <Badge variant="outline" className={defaultDeny ? toneBadge.bad : toneBadge.ok}>
                                {defaultDeny ? "Block" : "Allow"}
                              </Badge>
                            </TableCell>
                            <TableCell colSpan={5} className={cn(tableCell, "text-xs text-foreground/60")}>
                              Controlled by realm posture above
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>

                      {/* Mobile cards */}
                      <ul className="divide-y md:hidden">
                      {rulePager.pageRows.map(({ r, order, conflict }) => {
                        const active = r.enabled !== false
                        const conflictPos = conflict ? conflict.displayIndex + 1 : null
                        return (
                          <li key={r.id} className={cn("space-y-2 p-4", !active && "opacity-60")}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs text-muted-foreground">#{order}</span>
                                  <span className="text-sm font-medium">{r.name ?? r.id}</span>
                                  {isIdpRuleId(r.id) && <IdpProvenanceBadge ruleId={r.id} compact />}
                                </div>
                                <div className="mt-0.5 text-xs text-muted-foreground">
                                  {peerLabel(r, nodeNameByAnchor, upnByAnchor)} → {dstLabel(r)}
                                </div>
                              </div>
                              <Badge
                                variant="outline"
                                className={active ? (r.action === "deny" ? toneBadge.bad : toneBadge.ok) : toneBadge.muted}
                              >
                                {active ? (r.action === "deny" ? "Block" : "Allow") : "Paused"}
                              </Badge>
                            </div>
                            <div className="font-mono text-xs text-muted-foreground">{svcLabel(r)}</div>
                            {conflict && conflictPos !== null && (
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className={toneBadge.warn}>
                                  Shadowed by #{conflictPos}
                                </Badge>
                                {canEdit && (
                                  <button
                                    type="button"
                                    className={cn(linkText, "cursor-pointer text-xs")}
                                    onClick={() => moveAbove(r.id, conflict.shadowedByRuleId)}
                                  >
                                    Move above #{conflictPos}
                                  </button>
                                )}
                              </div>
                            )}
                            {canEdit && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <Button
                                  variant="outline"
                                  size="xs"
                                  className="max-md:h-11"
                                  onClick={() =>
                                    runRuleSave(
                                      rules.map((x) => (x.id === r.id ? { ...x, enabled: !active } : x)),
                                      undefined,
                                      { warnIdp: isIdpRuleId(r.id) },
                                    )
                                  }
                                >
                                  {active ? "Active" : "Paused"}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="xs"
                                  className="max-md:h-11"
                                  onClick={() => setRuleDialog({ realmId: realm.id, open: true, editing: r })}
                                >
                                  Edit
                                </Button>
                                <IconTooltipButton
                                  label={`Move ${r.name ?? r.id} up`}
                                  className="max-md:size-11"
                                  disabled={order === 1}
                                  onClick={() => moveRule(order - 1, -1)}
                                >
                                  <ArrowUpIcon />
                                </IconTooltipButton>
                                <IconTooltipButton
                                  label={`Move ${r.name ?? r.id} down`}
                                  className="max-md:size-11"
                                  disabled={order === rules.length}
                                  onClick={() => moveRule(order - 1, 1)}
                                >
                                  <ArrowDownIcon />
                                </IconTooltipButton>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="ml-auto max-md:h-11"
                                  onClick={() => setDeleteRuleTarget({ realmId: realm.id, rule: r })}
                                >
                                  Remove
                                </Button>
                              </div>
                            )}
                          </li>
                        )
                      })}
                      {filteredRules.length === 0 && (
                        <li className="p-6">
                          <NoMatch
                            onClear={() => {
                              setRuleSearch("")
                              setRuleFilter("all")
                            }}
                          >
                            No rule matches.
                          </NoMatch>
                        </li>
                      )}
                    </ul>
                    </div>
                    {filteredRules.length > 0 && <DataPager pager={rulePager.pager} />}
                  </DataPanel>

                  <IdpPolicyMappingsPanel key={realmId} realmId={realmId} targetKind="network-rules" />
                </>
              )}

              {tab === "controls" && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* Residency */}
                  <Card className="space-y-3 p-4">
                    <PanelHeader
                      title="Traffic routing & sovereignty"
                      meta="Choose which compartments can carry or exit your traffic."
                    />
                    <div className="space-y-2 text-xs">
                      {residencyRules.map((r) => {
                        const reqRelay = Array.isArray(r.requireRelayTaints) ? r.requireRelayTaints : []
                        const denyExit = Array.isArray(r.denyExitTaints) ? r.denyExitTaints : []
                        return (
                          <div key={String(r.id)} className="space-y-2 border bg-muted/40 p-3">
                            <div className="font-medium">{String(r.id)}</div>
                            <div className="flex flex-wrap gap-1.5">
                              {residencyPolicy?.taintsRedacted ? (
                                <Badge variant="outline" className={toneBadge.muted}>
                                  Compartment selectors redacted
                                </Badge>
                              ) : (
                                <>
                                  {reqRelay.map((x) => (
                                    <Badge key={String(x)} variant="outline" className={toneBadge.ok}>
                                      Relay via {String(x)}
                                    </Badge>
                                  ))}
                                  {denyExit.map((x) => (
                                    <Badge key={String(x)} variant="outline" className={toneBadge.bad}>
                                      No exit via {String(x)}
                                    </Badge>
                                  ))}
                                </>
                              )}
                            </div>
                          </div>
                        )
                      })}
                      {residencyRules.length === 0 && (
                        <p className="text-muted-foreground">No residency constraints configured.</p>
                      )}
                    </div>
                  </Card>

                  {/* Crypto gate */}
                  <CryptoGateCard
                    key={`${realm.id}:${cryptoPolicy?.updatedAt ?? "none"}`}
                    policy={cryptoPolicy}
                    canEdit={canEdit}
                    onSave={async (spec) => {
                      if (cryptoPolicy) {
                        await updatePolicy.mutateAsync({ policyId: cryptoPolicy.id, body: { spec } })
                      } else {
                        await createPolicy.mutateAsync({
                          kind: "crypto-gate",
                          name: `${realm.name} encryption policy`,
                          spec,
                        })
                      }
                      g.flash("Encryption rules saved")
                    }}
                  />

                  {/* Rate limit */}
                  <RateLimitCard
                    key={`${realm.id}:${ratePolicy?.updatedAt ?? "none"}`}
                    policy={ratePolicy}
                    canEdit={canEdit}
                    onSave={async (spec) => {
                      if (ratePolicy) {
                        await updatePolicy.mutateAsync({ policyId: ratePolicy.id, body: { spec } })
                      } else {
                        await createPolicy.mutateAsync({
                          kind: "rate-limit",
                          name: `${realm.name} traffic limits`,
                          spec,
                        })
                      }
                      g.flash("Rate limits saved")
                    }}
                  />

                  {/* Private DNS */}
                  <Card className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">Private DNS &amp; domain blocking</h3>
                        <p className="text-xs text-muted-foreground">
                          Block malicious domains or map friendly names to nodes.
                        </p>
                      </div>
                      {canEdit && (
                        <Button variant="outline" size="xs" onClick={() => setDnsRealm({ realmId: realm.id })}>
                          Add
                        </Button>
                      )}
                    </div>
                    <DnsList
                      policy={dnsPolicy}
                      canEdit={canEdit}
                      pending={updatePolicy.isPending || deletePolicy.isPending}
                      onUpdate={async (spec) => {
                        if (!dnsPolicy) return
                        await updatePolicy.mutateAsync({ policyId: dnsPolicy.id, body: { spec } })
                        g.flash("DNS policy updated")
                      }}
                      onDelete={async () => {
                        if (!dnsPolicy) return
                        await deletePolicy.mutateAsync(dnsPolicy.id)
                        g.flash("DNS policy removed")
                      }}
                      onError={(err) => g.flash(err instanceof Error ? err.message : "Could not update DNS policy")}
                    />
                  </Card>
                </div>
              )}
            </div>
          }
        />
      )}

      <RuleEditorDialog
        key={`rule:${realm.id}:${ruleDialog.open && ruleDialog.realmId === realm.id ? "open" : "closed"}-${ruleDialog.realmId === realm.id ? (ruleDialog.editing?.id ?? "new") : "none"}`}
        open={ruleDialog.open && ruleDialog.realmId === realm.id}
        editing={ruleDialog.realmId === realm.id ? ruleDialog.editing : null}
        nodes={realmNodes}
        onOpenChange={(open) => {
          const origin = ruleDialog
          const rId = realm.id
          setRuleDialog((prev) => {
            if (open) {
              return prev.realmId === rId ? { ...prev, open: true } : { realmId: rId, open: true, editing: null }
            }
            return prev === origin ? { realmId: "", open: false, editing: null } : prev
          })
        }}
        onSave={async (rule) => {
          const origin = ruleDialog
          if (origin.realmId !== realm.id) return
          const exists = rules.some((x) => x.id === rule.id)
          const next = exists ? rules.map((x) => (x.id === rule.id ? rule : x)) : [rule, ...rules]
          await saveRuleList(next, undefined, { warnIdp: isIdpRuleId(rule.id) })
          setRuleDialog((prev) =>
            prev === origin ? { realmId: "", open: false, editing: null } : prev
          )
        }}
      />

      <DeleteRuleDialog
        key={`delete:${realm.id}:${deleteRuleTarget?.realmId === realm.id ? deleteRuleTarget.rule.id : "closed"}`}
        rule={deleteRuleTarget?.realmId === realm.id ? deleteRuleTarget.rule : null}
        onClose={() => {
          const originRealm = realm.id
          setDeleteRuleTarget((cur) => (cur?.realmId === originRealm ? null : cur))
        }}
        onConfirm={async () => {
          const originTarget = deleteRuleTarget
          const originRealm = realm.id
          if (!originTarget || originTarget.realmId !== originRealm) return
          await saveRuleList(
            rules.filter((x) => x.id !== originTarget.rule.id),
            undefined,
            { warnIdp: isIdpRuleId(originTarget.rule.id) }
          )
          setDeleteRuleTarget((cur) =>
            cur?.realmId === originRealm && cur.rule.id === originTarget.rule.id ? null : cur
          )
        }}
      />

      <SimulateDialog
        key={`sim:${realm.id}:${simRealm === realm.id ? "open" : "closed"}`}
        open={simRealm === realm.id}
        onOpenChange={(open) => {
          const originRealm = realm.id
          setSimRealm((cur) => (open ? originRealm : cur === originRealm ? null : cur))
        }}
        canTaint={canEdit}
        nodes={realmNodes}
        simulate={simulate.mutateAsync}
        pending={simulate.isPending}
      />

      <DnsAddDialog
        key={`dns:${realm.id}:${dnsRealm?.realmId === realm.id ? "open" : "closed"}`}
        open={dnsRealm?.realmId === realm.id}
        onOpenChange={(open) => {
          const origin = dnsRealm
          const rId = realm.id
          setDnsRealm((cur) => (open ? { realmId: rId } : cur === origin ? null : cur))
        }}
        policy={dnsPolicy}
        onSave={async (spec) => {
          const origin = dnsRealm
          if (dnsPolicy) {
            await updatePolicy.mutateAsync({ policyId: dnsPolicy.id, body: { spec } })
          } else {
            await createPolicy.mutateAsync({
              kind: "dns",
              name: `${realm.name} private DNS`,
              spec,
            })
          }
          g.flash("Domain rule added")
          setDnsRealm((cur) => (cur === origin ? null : cur))
        }}
      />
    </Page>
  )
}

function CryptoGateCard({
  policy,
  canEdit,
  onSave,
}: {
  policy: ApiPolicy | undefined
  canEdit: boolean
  onSave: (spec: Record<string, unknown>) => Promise<void>
}) {
  const initialTls =
    policy?.spec.minTlsVersion === 771 ||
    policy?.spec.minTlsVersion === 772 ||
    policy?.spec.minTlsVersion === 0
      ? Number(policy.spec.minTlsVersion)
      : 772
  const [mode, setMode] = React.useState<"audit" | "enforce">(policy?.spec.mode === "enforce" ? "enforce" : "audit")
  const [minTlsVersion, setMinTlsVersion] = React.useState<number>(initialTls)
  const [denyPlaintext, setDenyPlaintext] = React.useState(Boolean(policy?.spec.denyPlaintext ?? true))
  const [requirePqc, setRequirePqc] = React.useState(Boolean(policy?.spec.requirePqc ?? true))
  const [exemptDns, setExemptDns] = React.useState(Boolean(policy?.spec.exemptDns ?? true))
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState("")

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Encryption enforcement</h3>
          <p className="text-xs text-muted-foreground">Require modern, quantum-safe encryption on your overlay.</p>
        </div>
        <Badge variant="outline" className={mode === "enforce" ? toneBadge.ok : toneBadge.warn}>
          {mode === "enforce" ? "Blocking violations" : "Monitor only"}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <Segmented<"audit" | "enforce">
          value={mode}
          onValueChange={(v) => {
            if (canEdit) setMode(v)
          }}
          label="Encryption mode"
          items={[
            { value: "audit", label: "Monitor only" },
            { value: "enforce", label: "Block violations" },
          ]}
        />
        <NativeSelect
          value={String(minTlsVersion)}
          disabled={!canEdit}
          aria-label="Minimum TLS version"
          onChange={(e) => setMinTlsVersion(Number(e.target.value))}
        >
          <NativeSelectOption value="772">Require TLS 1.3 or newer</NativeSelectOption>
          <NativeSelectOption value="771">Require TLS 1.2 or newer</NativeSelectOption>
          <NativeSelectOption value="0">No minimum TLS version</NativeSelectOption>
        </NativeSelect>
      </div>
      <div className="space-y-2 text-xs">
        <label className="flex items-center gap-2">
          <Checkbox checked={denyPlaintext} disabled={!canEdit} onCheckedChange={(c) => setDenyPlaintext(Boolean(c))} />
          Block unencrypted traffic
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={requirePqc} disabled={!canEdit} onCheckedChange={(c) => setRequirePqc(Boolean(c))} />
          Require quantum-safe algorithms
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={exemptDns} disabled={!canEdit} onCheckedChange={(c) => setExemptDns(Boolean(c))} />
          Always allow DNS lookups
        </label>
      </div>
      {error && <ProblemText>{error}</ProblemText>}
      {canEdit && (
        <Button
          size="xs"
          disabled={saving}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => {
            setSaving(true)
            setError("")
            void onSave({
              id: String(policy?.spec.id ?? "cg-realm"),
              mode,
              denyPlaintext,
              minTlsVersion,
              requirePqc,
              unknownAction: policy?.spec.unknownAction === "deny" ? "deny" : "allow",
              exemptDns,
              allowPorts: Array.isArray(policy?.spec.allowPorts) ? policy.spec.allowPorts : [53],
              matchTaints: Array.isArray(policy?.spec.matchTaints) ? policy.spec.matchTaints : [],
            })
              .catch((e) => setError(e instanceof Error ? e.message : "Could not save encryption rules"))
              .finally(() => setSaving(false))
          }}
        >
          Save encryption rules
        </Button>
      )}
    </Card>
  )
}

function RateLimitCard({
  policy,
  canEdit,
  onSave,
}: {
  policy: ApiPolicy | undefined
  canEdit: boolean
  onSave: (spec: Record<string, unknown>) => Promise<void>
}) {
  const [pps, setPps] = React.useState(String(policy?.spec.packetsPerSec ?? 50000))
  const [syns, setSyns] = React.useState(String(policy?.spec.synsPerSec ?? 1500))
  const [flows, setFlows] = React.useState(String(policy?.spec.newFlowsPerSec ?? 2000))
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState("")

  return (
    <Card className="space-y-3 p-4">
      <PanelHeader title="Traffic rate limits" meta="Protect nodes from sudden traffic floods." />
      <div className="flex flex-wrap gap-2">
        {Object.entries(RATE_PRESETS).map(([k, p]) => (
          <Button
            key={k}
            variant="outline"
            size="xs"
            disabled={!canEdit}
            onClick={() => {
              setPps(String(p.packetsPerSec))
              setSyns(String(p.synsPerSec))
              setFlows(String(p.newFlowsPerSec))
            }}
          >
            {p.label}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
        <div className="space-y-1 border bg-muted/40 p-2.5">
          <div className="text-foreground/60">Packets/sec</div>
          <Input value={pps} disabled={!canEdit} onChange={(e) => setPps(e.target.value)} className="h-8 font-mono text-xs" />
        </div>
        <div className="space-y-1 border bg-muted/40 p-2.5">
          <div className="text-foreground/60">New connections</div>
          <Input value={syns} disabled={!canEdit} onChange={(e) => setSyns(e.target.value)} className="h-8 font-mono text-xs" />
        </div>
        <div className="space-y-1 border bg-muted/40 p-2.5">
          <div className="text-foreground/60">New streams/sec</div>
          <Input value={flows} disabled={!canEdit} onChange={(e) => setFlows(e.target.value)} className="h-8 font-mono text-xs" />
        </div>
      </div>
      {error && <ProblemText>{error}</ProblemText>}
      {canEdit && (
        <Button
          size="xs"
          disabled={saving}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => {
            setSaving(true)
            setError("")
            void onSave({
              packetsPerSec: Number(pps) || 0,
              packetsBurst: Math.round((Number(pps) || 0) * 0.2),
              synsPerSec: Number(syns) || 0,
              synsBurst: Math.round((Number(syns) || 0) * 0.2),
              newFlowsPerSec: Number(flows) || 0,
              newFlowsBurst: Math.round((Number(flows) || 0) * 0.25),
            })
              .catch((e) => setError(e instanceof Error ? e.message : "Could not save rate limits"))
              .finally(() => setSaving(false))
          }}
        >
          Save rate limits
        </Button>
      )}
    </Card>
  )
}

function DnsList({
  policy,
  canEdit,
  pending,
  onUpdate,
  onDelete,
  onError,
}: {
  policy: ApiPolicy | undefined
  canEdit: boolean
  pending: boolean
  onUpdate: (spec: Record<string, unknown>) => Promise<void>
  onDelete: () => Promise<void>
  onError: (err: unknown) => void
}) {
  const records = (Array.isArray(policy?.spec.records) ? policy.spec.records : []) as Array<Record<string, unknown>>
  const splitZones = (Array.isArray(policy?.spec.splitZones) ? policy.spec.splitZones : []) as Array<Record<string, unknown>>
  const sinkholes = (Array.isArray(policy?.spec.sinkholes) ? policy.spec.sinkholes : []) as Array<Record<string, unknown>>

  if (records.length === 0 && splitZones.length === 0 && sinkholes.length === 0) {
    return <p className="text-xs text-muted-foreground">No private DNS records or sinkholes configured.</p>
  }

  return (
    <div className="space-y-1.5 text-xs">
      {sinkholes.map((s) => (
        <div key={String(s.id)} className="flex items-center justify-between gap-2 border bg-muted/40 p-2">
          <div className="min-w-0 truncate">
            <span className="font-mono font-medium">{String(s.domain)}</span>
            <span className="text-foreground/60"> · {String(s.action)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" className={toneBadge.bad}>
              Blocked
            </Badge>
            {canEdit && (
              <IconTooltipButton
                label={`Remove ${String(s.domain)}`}
                disabled={pending}
                focusableWhenDisabled
                onClick={() => {
                  const nextSinkholes = sinkholes.filter((x) => x.id !== s.id)
                  const req =
                    nextSinkholes.length === 0 && records.length === 0 && splitZones.length === 0
                      ? onDelete()
                      : onUpdate({
                          ...policy?.spec,
                          sinkholes: nextSinkholes,
                        })
                  void req.catch(onError)
                }}
              >
                <XIcon />
              </IconTooltipButton>
            )}
          </div>
        </div>
      ))}
      {records.map((r) => (
        <div key={String(r.name)} className="flex items-center justify-between gap-2 border bg-muted/40 p-2">
          <div className="min-w-0 truncate">
            <span className="font-mono font-medium">{String(r.name)}</span>
            <span className="text-foreground/60"> · TTL {String(r.ttl ?? 60)}s</span>
          </div>
          <Badge variant="outline" className={toneBadge.ok}>
            Private name
          </Badge>
        </div>
      ))}
      {splitZones.map((z) => (
        <div key={String(z.zone)} className="flex items-center justify-between gap-2 border bg-muted/40 p-2">
          <div className="min-w-0 truncate">
            <span className="font-mono font-medium">{String(z.zone)}</span>
            <span className="text-foreground/60">
              {" "}
              · {Array.isArray(z.upstreams) ? z.upstreams.join(", ") : ""}
            </span>
          </div>
          <Badge variant="outline" className={toneBadge.muted}>
            Forwarded
          </Badge>
        </div>
      ))}
    </div>
  )
}

function RuleEditorDialog({
  open,
  editing,
  nodes,
  onOpenChange,
  onSave,
}: {
  open: boolean
  editing: ApiRuleSpec | null
  nodes: Array<{ id: string; name: string; anchorId: string }>
  onOpenChange: (open: boolean) => void
  onSave: (rule: ApiRuleSpec) => Promise<void>
}) {
  const [name, setName] = React.useState(editing?.name ?? "")
  const [action, setAction] = React.useState<"allow" | "deny">(editing?.action ?? "allow")
  const [peerKind, setPeerKind] = React.useState<"any" | "id" | "taint">(
    editing?.peerKind === "id" || editing?.peerKind === "taint" ? editing.peerKind : "any"
  )
  const [peerValue, setPeerValue] = React.useState(
    editing?.peerKind === "id" ? (editing.peerId ?? "") : (editing?.taint ?? "")
  )
  const [dstKind, setDstKind] = React.useState<"any" | "self" | "prefix">(editing?.dstKind ?? "prefix")
  const [dstPrefix, setDstPrefix] = React.useState(editing?.dstPrefix ?? "10.20.0.0/24")
  const [proto, setProto] = React.useState(String(editing?.proto ?? 6))
  const [port, setPort] = React.useState(editing?.portMin ? String(editing.portMin) : "")
  const [priority, setPriority] = React.useState(String(editing?.priority ?? 100))
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState("")

  const parsedPort = port.trim() ? Number(port) : 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit access rule" : "New access rule"}</DialogTitle>
          <DialogDescription>Higher priority rules run first. On ties, Block beats Allow.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {isIdpRuleId(editing?.id) && (
            <Callout tone="warn" className="text-xs">
              This rule was compiled from an IdP group mapping (<code className="font-mono">{editing?.id}</code>). Manual changes will be overwritten the next time the IdP mapping compiles.
            </Callout>
          )}
          <Field>
            <FieldLabel htmlFor="rule-name">Name</FieldLabel>
            <Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Allow ops HTTPS" />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="rule-action">Action</FieldLabel>
              <NativeSelect id="rule-action" value={action} onChange={(e) => setAction(e.target.value as "allow" | "deny")}>
                <NativeSelectOption value="allow">Allow</NativeSelectOption>
                <NativeSelectOption value="deny">Block</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="rule-priority">Priority</FieldLabel>
              <Input id="rule-priority" type="number" min={0} max={65535} value={priority} onChange={(e) => setPriority(e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="rule-peer">Who</FieldLabel>
              <NativeSelect
                id="rule-peer"
                value={peerKind}
                onChange={(e) => {
                  const next = e.target.value as "any" | "id" | "taint"
                  if (next !== peerKind) setPeerValue("")
                  setPeerKind(next)
                }}
              >
                <NativeSelectOption value="any">Any node</NativeSelectOption>
                <NativeSelectOption value="id">Specific node</NativeSelectOption>
                <NativeSelectOption value="taint">Compartment</NativeSelectOption>
              </NativeSelect>
            </Field>
            {peerKind === "id" ? (
              <Field>
                <FieldLabel htmlFor="rule-node">Node</FieldLabel>
                <NativeSelect id="rule-node" value={peerValue} onChange={(e) => setPeerValue(e.target.value)}>
                  <NativeSelectOption value="">Select node…</NativeSelectOption>
                  {nodes.map((n) => (
                    <NativeSelectOption key={n.id} value={n.anchorId}>
                      {n.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            ) : peerKind === "taint" ? (
              <Field>
                <FieldLabel htmlFor="rule-taint">Compartment label</FieldLabel>
                <Input id="rule-taint" value={peerValue} onChange={(e) => setPeerValue(e.target.value)} placeholder="finance-core" />
              </Field>
            ) : null}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="rule-dst">Destination</FieldLabel>
              <NativeSelect id="rule-dst" value={dstKind} onChange={(e) => setDstKind(e.target.value as "any" | "self" | "prefix")}>
                <NativeSelectOption value="prefix">IP prefix (CIDR)</NativeSelectOption>
                <NativeSelectOption value="self">This node</NativeSelectOption>
                <NativeSelectOption value="any">Any destination</NativeSelectOption>
              </NativeSelect>
            </Field>
            {dstKind === "prefix" && (
              <Field>
                <FieldLabel htmlFor="rule-cidr">CIDR prefix</FieldLabel>
                <Input id="rule-cidr" value={dstPrefix} onChange={(e) => setDstPrefix(e.target.value)} placeholder="10.20.0.0/24" />
              </Field>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="rule-proto">Protocol</FieldLabel>
              <NativeSelect id="rule-proto" value={proto} onChange={(e) => setProto(e.target.value)}>
                <NativeSelectOption value="6">TCP</NativeSelectOption>
                <NativeSelectOption value="17">UDP</NativeSelectOption>
                <NativeSelectOption value="1">ICMP</NativeSelectOption>
                <NativeSelectOption value="0">Any</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="rule-port">Port (blank = any)</FieldLabel>
              <Input id="rule-port" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} placeholder="443" />
            </Field>
          </div>
          {error && <ProblemText>{error}</ProblemText>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              if (dstKind === "prefix" && !isValidCidr(dstPrefix.trim())) {
                setError("Enter a valid CIDR prefix (e.g. 10.20.0.0/24).")
                return
              }
              if (peerKind === "id" && !peerValue) {
                setError("Select a specific node.")
                return
              }
              if (peerKind === "taint" && !peerValue.trim()) {
                setError("Enter a compartment label.")
                return
              }
              setPending(true)
              setError("")
              void onSave({
                id: editing?.id ?? `rule-${Date.now()}`,
                name: name.trim() || "Access rule",
                enabled: editing?.enabled ?? true,
                action,
                peerKind,
                ...(peerKind === "id" ? { peerId: peerValue } : {}),
                ...(peerKind === "taint" ? { taint: peerValue.trim() } : {}),
                dstKind,
                ...(dstKind === "prefix" ? { dstPrefix: dstPrefix.trim() } : {}),
                proto: Number(proto),
                portMin: parsedPort,
                portMax: parsedPort,
                priority: Number(priority) || 0,
              })
                .catch((e) => setError(e instanceof Error ? e.message : "Could not save rule"))
                .finally(() => setPending(false))
            }}
          >
            Save rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteRuleDialog({
  rule,
  onClose,
  onConfirm,
}: {
  rule: ApiRuleSpec | null
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState("")
  return (
    <Dialog open={Boolean(rule)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Remove access rule</DialogTitle>
          <DialogDescription>
            Remove <span className="font-medium text-foreground">{rule?.name ?? rule?.id}</span> from this realm&apos;s published rule list?
          </DialogDescription>
        </DialogHeader>
        {isIdpRuleId(rule?.id) && (
          <Callout tone="warn" className="text-xs">
            This rule was compiled from an IdP group mapping (<code className="font-mono">{rule?.id}</code>). Removing it manually will be overwritten the next time the mapping compiles; delete or disable the mapping instead.
          </Callout>
        )}
        {error && <ProblemText>{error}</ProblemText>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              setPending(true)
              setError("")
              void onConfirm()
                .catch((e) => setError(e instanceof Error ? e.message : "Could not remove rule"))
                .finally(() => setPending(false))
            }}
          >
            Remove rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SimulateDialog({
  open,
  onOpenChange,
  canTaint,
  nodes,
  simulate,
  pending,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  canTaint: boolean
  nodes: Array<{ id: string; name: string; anchorId: string }>
  simulate: (body: {
    sourceKind: "any" | "id" | "realm" | "taint"
    sourceValue?: string
    dstIp: string
    proto: number
    port: number
  }) => Promise<ApiSimulationResult>
  pending: boolean
}) {
  const [sourceKind, setSourceKind] = React.useState<"any" | "id" | "taint">("any")
  const [sourceValue, setSourceValue] = React.useState("")
  const [dstIp, setDstIp] = React.useState("10.20.0.12")
  const [proto, setProto] = React.useState("6")
  const [port, setPort] = React.useState("443")
  const [result, setResult] = React.useState<ApiSimulationResult | null>(null)
  const [error, setError] = React.useState("")

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Test access</DialogTitle>
          <DialogDescription>Simulate how the realm evaluates a connection before changing rules.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sim-src">Source</FieldLabel>
              <NativeSelect
                id="sim-src"
                value={sourceKind}
                onChange={(e) => {
                  const next = e.target.value as "any" | "id" | "taint"
                  if (next !== sourceKind) setSourceValue("")
                  setSourceKind(next)
                }}
              >
                <NativeSelectOption value="any">Any node</NativeSelectOption>
                <NativeSelectOption value="id">Specific node</NativeSelectOption>
                {canTaint && <NativeSelectOption value="taint">Compartment</NativeSelectOption>}
              </NativeSelect>
            </Field>
            {sourceKind === "id" ? (
              <Field>
                <FieldLabel htmlFor="sim-node">Node</FieldLabel>
                <NativeSelect id="sim-node" value={sourceValue} onChange={(e) => setSourceValue(e.target.value)}>
                  <NativeSelectOption value="">Select…</NativeSelectOption>
                  {nodes.map((n) => (
                    <NativeSelectOption key={n.id} value={n.anchorId}>
                      {n.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            ) : sourceKind === "taint" ? (
              <Field>
                <FieldLabel htmlFor="sim-taint">Compartment</FieldLabel>
                <Input id="sim-taint" value={sourceValue} onChange={(e) => setSourceValue(e.target.value)} />
              </Field>
            ) : null}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field className="col-span-1">
              <FieldLabel htmlFor="sim-dst">Destination IP</FieldLabel>
              <Input id="sim-dst" value={dstIp} onChange={(e) => setDstIp(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="sim-proto">Protocol</FieldLabel>
              <NativeSelect id="sim-proto" value={proto} onChange={(e) => setProto(e.target.value)}>
                <NativeSelectOption value="6">TCP</NativeSelectOption>
                <NativeSelectOption value="17">UDP</NativeSelectOption>
                <NativeSelectOption value="1">ICMP</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="sim-port">Port</FieldLabel>
              <Input id="sim-port" type="number" min={0} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
            </Field>
          </div>

          {error && <ProblemText>{error}</ProblemText>}

          {result && (
            <div className="space-y-2 border bg-muted/40 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">Verdict</span>
                <Badge variant="outline" className={result.verdict === "allow" ? toneBadge.ok : toneBadge.bad}>
                  {result.verdict === "allow" ? "Allow" : "Block"}
                </Badge>
              </div>
              <p className="text-foreground/60">{result.reason}</p>
              {result.shadowedRules.length > 0 && (
                <div className={cn("flex items-center gap-1.5", toneText.warn)}>
                  <ShieldAlertIcon className="size-3.5" />
                  <span>{result.shadowedRules.length} shadowed rule(s) detected in this realm.</span>
                </div>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            disabled={pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              setError("")
              void simulate({
                sourceKind,
                ...(sourceKind !== "any" ? { sourceValue } : {}),
                dstIp: dstIp.trim(),
                proto: Number(proto),
                port: Number(port),
              })
                .then(setResult)
                .catch((e) => setError(e instanceof Error ? e.message : "Simulation failed"))
            }}
          >
            Run test
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DnsAddDialog({
  open,
  onOpenChange,
  policy,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  policy: ApiPolicy | undefined
  onSave: (spec: Record<string, unknown>) => Promise<void>
}) {
  const [domain, setDomain] = React.useState("")
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState("")
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Block domain (sinkhole)</DialogTitle>
          <DialogDescription>Return NXDOMAIN across this realm for the specified hostname.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field>
            <FieldLabel htmlFor="dns-domain">Domain</FieldLabel>
            <Input id="dns-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="bad.example" />
          </Field>
          {error && <ProblemText>{error}</ProblemText>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!domain.trim() || pending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              setPending(true)
              setError("")
              const existing = (Array.isArray(policy?.spec.sinkholes) ? policy.spec.sinkholes : []) as Array<Record<string, unknown>>
              void onSave({
                id: String(policy?.spec.id ?? "dns-realm"),
                records: Array.isArray(policy?.spec.records) ? policy.spec.records : [],
                splitZones: Array.isArray(policy?.spec.splitZones) ? policy.spec.splitZones : [],
                sinkholes: [...existing, { id: `sink-${Date.now()}`, domain: domain.trim().toLowerCase(), action: "nxdomain" }],
              })
                .then(() => setDomain(""))
                .catch((e) => setError(e instanceof Error ? e.message : "Could not add domain rule"))
                .finally(() => setPending(false))
            }}
          >
            Add domain rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
