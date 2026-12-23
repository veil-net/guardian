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
import { DataToolbar, NoMatch, TableSearch } from "@/components/console/data-toolbar"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Loading,
  Meter,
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
import { StepsForm, stepsDialog, useSteps } from "@/components/console/steps"
import { useConsole } from "@/hooks/use-console"
import {
  useCreatePolicy,
  useDeletePolicy,
  useExtendPolicy,
  usePromotePolicyToBlock,
  useRealmPolicies,
  useSimulateRules,
  useUpdatePolicy,
} from "@/hooks/use-policies"
import type {
  ApiPolicy,
  ApiPolicyKind,
  ApiRuleSpec,
  ApiSimulationResult,
} from "@/lib/guardian/api-types"
import { getNow } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

type PolicyTab = "rules" | "defense" | "controls"
type RuleFilter = "all" | "allow" | "deny" | "paused"

const ACTIVE_DEFENSE_KINDS = new Set<ApiPolicyKind>([
  "tarpit",
  "mirage",
  "freeze-egress",
  "redirect",
])

const TTL_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: "15m", minutes: 15 },
  { label: "30m", minutes: 30 },
  { label: "1h", minutes: 60 },
  { label: "6h", minutes: 360 },
]

const RATE_PRESETS: Record<
  string,
  { label: string; packetsPerSec: number; synsPerSec: number; newFlowsPerSec: number }
> = {
  relaxed: { label: "Relaxed", packetsPerSec: 100_000, synsPerSec: 5_000, newFlowsPerSec: 5_000 },
  balanced: { label: "Balanced", packetsPerSec: 50_000, synsPerSec: 1_500, newFlowsPerSec: 2_000 },
  strict: { label: "Strict", packetsPerSec: 10_000, synsPerSec: 300, newFlowsPerSec: 500 },
}

const PROTO_LABEL = (proto: number) =>
  proto === 6 ? "TCP" : proto === 17 ? "UDP" : proto === 1 ? "ICMP" : proto === 58 ? "ICMPv6" : proto === 0 ? "Any" : `Proto ${proto}`

function remainingMinutes(notAfter: string | null): number | null {
  if (!notAfter) return null
  return Math.max(0, Math.round((Date.parse(notAfter) - getNow()) / 60_000))
}

function formatRemaining(mins: number | null): string {
  if (mins === null) return "No expiry"
  if (mins <= 0) return "Expiring"
  if (mins < 60) return `Ends in ${mins}m`
  if (mins < 1440) return `Ends in ${Math.round(mins / 60)}h`
  return `Ends in ${Math.round(mins / 1440)}d`
}

function detectShadowed(rules: ApiRuleSpec[]): Map<string, { byIndex: number; byId: string }> {
  const active = rules
    .map((r, idx) => ({ r, idx }))
    .filter(({ r }) => r.enabled !== false)
    .sort((a, b) => {
      if (b.r.priority !== a.r.priority) return b.r.priority - a.r.priority
      if (a.r.action === b.r.action) return a.idx - b.idx
      return a.r.action === "deny" ? -1 : 1
    })

  const out = new Map<string, { byIndex: number; byId: string }>()
  for (let j = 1; j < active.length; j++) {
    const lo = active[j].r
    for (let i = 0; i < j; i++) {
      const hi = active[i].r
      const samePeer =
        hi.peerKind === "any" ||
        (hi.peerKind === lo.peerKind &&
          ((hi.peerKind === "id" && hi.peerId === lo.peerId) ||
            (hi.peerKind === "realm" && hi.realmId === lo.realmId) ||
            (hi.peerKind === "taint" && !hi.taintRedacted && !lo.taintRedacted && hi.taint === lo.taint)))
      const sameDst =
        hi.dstKind === "any" ||
        (hi.dstKind === lo.dstKind && (hi.dstKind !== "prefix" || hi.dstPrefix === lo.dstPrefix))
      const sameProto = hi.proto === 0 || hi.proto === lo.proto
      const samePorts =
        (hi.portMin === 0 && hi.portMax === 0) ||
        (lo.portMin >= hi.portMin && lo.portMax <= hi.portMax)
      if (samePeer && sameDst && sameProto && samePorts) {
        out.set(lo.id, { byIndex: active[i].idx + 1, byId: hi.id })
        break
      }
    }
  }
  return out
}

function asRuleList(policy: ApiPolicy | undefined): ApiRuleSpec[] {
  if (!policy || !Array.isArray(policy.spec.rules)) return []
  return policy.spec.rules as ApiRuleSpec[]
}

function peerLabel(r: ApiRuleSpec): string {
  if (r.peerKind === "any") return "Any node"
  if (r.peerKind === "id") return `Node ${r.peerId?.slice(0, 12) ?? ""}…`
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
  const p = PROTO_LABEL(r.proto)
  if (!r.portMin && !r.portMax) return p
  if (r.portMin === r.portMax) return `${p}/${r.portMin}`
  return `${p}/${r.portMin}-${r.portMax}`
}

/**
 * Protect · Policies: replicated overlay access rules, active defense & traps,
 * routing sovereignty, encryption enforcement, rate limits, and private DNS.
 * Read-only for Auditors and viewer-only Managers.
 */
export function PoliciesView() {
  const g = useConsole()
  if (!g.can.policiesRead) {
    return (
      <Page>
        <PageHeader
          title="Policies"
          description="Control who can reach what, test connections, and enforce encryption across your overlay."
        />
        <RoleRequired title="Manager or Auditor role required">
          Policy management is not part of the User role. You can request temporary access under Temporary access.
        </RoleRequired>
      </Page>
    )
  }
  return (
    <RequireCredential>
      <PoliciesContent />
    </RequireCredential>
  )
}

function PoliciesContent() {
  const g = useConsole()
  const fallback = useFallbackRealm()
  const [params] = useScopedParams(
    (_, realm) => ({ realm: realm === ALL_REALMS ? "" : realm }),
    (p) => `/protect/policies${p.realm ? `?realm=${encodeURIComponent(p.realm)}` : ""}`
  )
  const realmId = params.realm || fallback
  const realm = g.realms.find((r) => r.id === realmId)
  const [tab, setTab] = React.useState<PolicyTab>("rules")
  const [ruleSearch, setRuleSearch] = React.useState("")
  const [ruleFilter, setRuleFilter] = React.useState<RuleFilter>("all")

  const [ruleDialog, setRuleDialog] = React.useState<{ open: boolean; editing: ApiRuleSpec | null }>({
    open: false,
    editing: null,
  })
  const [simOpen, setSimOpen] = React.useState(false)
  const [defenseOpen, setDefenseOpen] = React.useState(false)
  const [blockTarget, setBlockTarget] = React.useState<ApiPolicy | null>(null)
  const [dnsOpen, setDnsOpen] = React.useState(false)

  const policies = useRealmPolicies(realmId, { enabled: Boolean(realm) && g.can.policiesRead })
  const createPolicy = useCreatePolicy(realmId)
  const updatePolicy = useUpdatePolicy(realmId)
  const deletePolicy = useDeletePolicy(realmId)
  const extendPolicy = useExtendPolicy(realmId)
  const promoteToBlock = usePromotePolicyToBlock(realmId)
  const simulate = useSimulateRules(realmId)

  if (!realm) {
    return (
      <Page>
        <PageHeader
          title="Policies"
          description="Control who can reach what, test connections, and enforce encryption across your overlay."
        />
        <EmptyState icon={<BoxIcon />} title="No realms available" className={emptyCard}>
          No active sub-realms are currently allocated to your account.
        </EmptyState>
      </Page>
    )
  }

  const canEdit = g.can.policiesWrite && g.canOperateRealm(realm.id)
  const canRedirect = g.can.redirect && canEdit
  const realmNodes = g.nodes
    .filter((n) => n.realm === realm.id && n.status === "active" && !n.observer)
    .map((n) => ({ id: n.id, name: n.name, anchorId: n.anchor }))
  const nodeName = (id: string | null) => realmNodes.find((n) => n.id === id)?.name ?? (id ? id.slice(0, 8) : "Realm-wide")

  const all = policies.data ?? []
  const rulePolicy = all.find((p) => p.kind === "rules" && p.targetKey === "")
  const rules = asRuleList(rulePolicy)
  const defaultDeny = Boolean(rulePolicy?.spec.defaultDeny)
  const outboundOnly = Boolean(rulePolicy?.spec.outboundOnly)
  const shadowed = detectShadowed(rules)

  const defenses = all.filter((p) => ACTIVE_DEFENSE_KINDS.has(p.kind))
  const canaryPolicy = all.find((p) => p.kind === "canary")
  const traps = (Array.isArray(canaryPolicy?.spec.rules) ? canaryPolicy.spec.rules : []) as Array<
    Record<string, unknown>
  >
  const residencyPolicy = all.find((p) => p.kind === "residency")
  const residencyRules = (Array.isArray(residencyPolicy?.spec.rules) ? residencyPolicy.spec.rules : []) as Array<
    Record<string, unknown>
  >
  const cryptoPolicy = all.find((p) => p.kind === "crypto-gate")
  const ratePolicy = all.find((p) => p.kind === "rate-limit")
  const dnsPolicy = all.find((p) => p.kind === "dns")

  const q = ruleSearch.trim().toLowerCase()
  const filteredRules = rules
    .map((r, i) => ({ r, order: i + 1, conflict: shadowed.get(r.id) ?? null }))
    .filter(({ r }) => {
      if (ruleFilter === "allow" && r.action !== "allow") return false
      if (ruleFilter === "deny" && r.action !== "deny") return false
      if (ruleFilter === "paused" && r.enabled !== false) return false
      if (q) {
        const hay = `${r.name ?? ""} ${r.id} ${peerLabel(r)} ${dstLabel(r)} ${svcLabel(r)}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

  const saveRuleList = async (nextRules: ApiRuleSpec[], nextPosture?: { defaultDeny: boolean; outboundOnly: boolean }) => {
    const spec = {
      defaultDeny: nextPosture?.defaultDeny ?? defaultDeny,
      outboundOnly: nextPosture?.outboundOnly ?? outboundOnly,
      rules: nextRules,
    }
    try {
      if (rulePolicy) {
        await updatePolicy.mutateAsync({ policyId: rulePolicy.id, body: { spec } })
      } else {
        await createPolicy.mutateAsync({ kind: "rules", name: `${realm.name} network rules`, spec })
      }
      g.flash("Rules published across realm")
    } catch (err) {
      g.flash(err instanceof Error ? err.message : "Could not save rules")
    }
  }

  const moveRule = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= rules.length) return
    const next = [...rules]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    // Adjust priorities so evaluation matches displayed top-to-bottom order.
    const prioritized = next.map((r, idx) => ({ ...r, priority: (next.length - idx) * 10 }))
    void saveRuleList(prioritized)
  }

  const moveAbove = (ruleId: string, targetId: string) => {
    const fromIdx = rules.findIndex((r) => r.id === ruleId)
    const toIdx = rules.findIndex((r) => r.id === targetId)
    if (fromIdx < 0 || toIdx < 0 || fromIdx <= toIdx) return
    const next = [...rules]
    const [item] = next.splice(fromIdx, 1)
    next.splice(toIdx, 0, item)
    const prioritized = next.map((r, idx) => ({ ...r, priority: (next.length - idx) * 10 }))
    void saveRuleList(prioritized)
  }

  const actions =
    tab === "rules" ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setSimOpen(true)}>
          Test access
        </Button>
        {canEdit && (
          <Button size="sm" onClick={() => setRuleDialog({ open: true, editing: null })}>
            <PlusIcon data-icon="inline-start" />
            New access rule
          </Button>
        )}
      </div>
    ) : tab === "defense" ? (
      canEdit ? (
        <Button size="sm" onClick={() => setDefenseOpen(true)}>
          <PlusIcon data-icon="inline-start" />
          Add defense or trap
        </Button>
      ) : null
    ) : canEdit ? (
      <Button size="sm" onClick={() => setDnsOpen(true)}>
        <PlusIcon data-icon="inline-start" />
        Add domain rule
      </Button>
    ) : null

  return (
    <Page>
      <PageHeader
        title="Policies"
        description="Rules run top to bottom and apply automatically across the realm."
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
              label: shadowed.size > 0 ? `Network access (${rules.length}) · ${shadowed.size} alert` : `Network access (${rules.length})`,
            },
            { value: "defense", label: `Active defense & traps (${defenses.length + traps.length})` },
            { value: "controls", label: "Routing, limits, encryption & DNS" },
          ]}
          panels={
            <div className="mt-4 space-y-4">
              {tab === "rules" && (
                <>
                  <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
                    <div className="flex flex-wrap items-center gap-5 text-sm">
                      <label className="inline-flex items-center gap-2">
                        <Checkbox
                          checked={defaultDeny}
                          disabled={!canEdit || updatePolicy.isPending}
                          onCheckedChange={(checked) =>
                            void saveRuleList(rules, { defaultDeny: Boolean(checked), outboundOnly })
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
                            void saveRuleList(rules, { defaultDeny, outboundOnly: Boolean(checked) })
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

                  <Card className="gap-0 py-0">
                    <DataToolbar className="px-4 py-3">
                      <TableSearch
                        value={ruleSearch}
                        onChange={setRuleSearch}
                        label="Search rules"
                        placeholder="Search rules, destinations, ports…"
                      />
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
                    </DataToolbar>

                    {/* Desktop table */}
                    <div className="hidden overflow-x-auto md:block">
                      <Table>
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
                          {filteredRules.map(({ r, order, conflict }) => {
                            const active = r.enabled !== false
                            return (
                              <TableRow key={r.id} className={cn(!active && "opacity-60")}>
                                <TableCell className={cn(tableCell, "whitespace-nowrap")}>
                                  <div className="flex items-center gap-1">
                                    <span className="w-6 font-mono text-xs text-muted-foreground">#{order}</span>
                                    {canEdit && (
                                      <>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          aria-label={`Move ${r.name ?? r.id} up`}
                                          disabled={order === 1}
                                          onClick={() => moveRule(order - 1, -1)}
                                        >
                                          <ArrowUpIcon />
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          aria-label={`Move ${r.name ?? r.id} down`}
                                          disabled={order === rules.length}
                                          onClick={() => moveRule(order - 1, 1)}
                                        >
                                          <ArrowDownIcon />
                                        </Button>
                                      </>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className={tableCell}>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{r.name ?? r.id}</span>
                                    {conflict && (
                                      <>
                                        <Badge variant="outline" className={toneBadge.warn}>
                                          Shadowed by #{conflict.byIndex}
                                        </Badge>
                                        {canEdit && (
                                          <button
                                            type="button"
                                            className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline"
                                            onClick={() => moveAbove(r.id, conflict.byId)}
                                          >
                                            Move above #{conflict.byIndex}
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
                                <TableCell className={cn(tableCell, "text-xs")}>{peerLabel(r)}</TableCell>
                                <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>{dstLabel(r)}</TableCell>
                                <TableCell className={cn(tableCell, "font-mono text-xs text-muted-foreground")}>{svcLabel(r)}</TableCell>
                                <TableCell className={tableCell}>
                                  {canEdit ? (
                                    <Button
                                      variant="outline"
                                      size="xs"
                                      aria-label={`${active ? "Pause" : "Resume"} ${r.name ?? r.id}`}
                                      onClick={() => {
                                        const next = rules.map((x) => (x.id === r.id ? { ...x, enabled: !active } : x))
                                        void saveRuleList(next)
                                      }}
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
                                      <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        aria-label={`Edit ${r.name ?? r.id}`}
                                        onClick={() => setRuleDialog({ open: true, editing: r })}
                                      >
                                        <PencilIcon />
                                      </Button>
                                      <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        aria-label={`Remove ${r.name ?? r.id}`}
                                        onClick={() => void saveRuleList(rules.filter((x) => x.id !== r.id))}
                                      >
                                        <Trash2Icon />
                                      </Button>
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
                            <TableCell colSpan={5} className={cn(tableCell, "text-xs text-muted-foreground")}>
                              Controlled by realm posture above
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                    </div>

                    {/* Mobile cards */}
                    <ul className="divide-y md:hidden">
                      {filteredRules.map(({ r, order, conflict }) => {
                        const active = r.enabled !== false
                        return (
                          <li key={r.id} className={cn("space-y-2 p-4", !active && "opacity-60")}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs text-muted-foreground">#{order}</span>
                                  <span className="text-sm font-medium">{r.name ?? r.id}</span>
                                </div>
                                <div className="mt-0.5 text-xs text-muted-foreground">
                                  {peerLabel(r)} → {dstLabel(r)}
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
                            {conflict && (
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className={toneBadge.warn}>
                                  Shadowed by #{conflict.byIndex}
                                </Badge>
                                {canEdit && (
                                  <button
                                    type="button"
                                    className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline"
                                    onClick={() => moveAbove(r.id, conflict.byId)}
                                  >
                                    Move above #{conflict.byIndex}
                                  </button>
                                )}
                              </div>
                            )}
                            {canEdit && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => {
                                    const next = rules.map((x) => (x.id === r.id ? { ...x, enabled: !active } : x))
                                    void saveRuleList(next)
                                  }}
                                >
                                  {active ? "Active" : "Paused"}
                                </Button>
                                <Button variant="outline" size="xs" onClick={() => setRuleDialog({ open: true, editing: r })}>
                                  Edit
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Move ${r.name ?? r.id} up`}
                                  disabled={order === 1}
                                  onClick={() => moveRule(order - 1, -1)}
                                >
                                  <ArrowUpIcon />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Move ${r.name ?? r.id} down`}
                                  disabled={order === rules.length}
                                  onClick={() => moveRule(order - 1, 1)}
                                >
                                  <ArrowDownIcon />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="ml-auto"
                                  onClick={() => void saveRuleList(rules.filter((x) => x.id !== r.id))}
                                >
                                  Remove
                                </Button>
                              </div>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </Card>
                </>
              )}

              {tab === "defense" && (
                <div className="space-y-5">
                  <div>
                    <h2 className="text-sm font-semibold">Temporary protections in force</h2>
                    <p className="text-xs text-muted-foreground">
                      All active defenses turn off automatically when their timer runs out (max 7 days).
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {defenses.map((d) => {
                      const mins = remainingMinutes(d.notAfter)
                      const tone = d.kind === "redirect" ? "bad" : mins !== null && mins < 15 ? "warn" : "ok"
                      const pct = mins === null ? 100 : Math.min(100, Math.max(6, Math.round((mins / 60) * 100)))
                      return (
                        <Card key={d.id} className="space-y-2.5 p-4">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="text-sm font-semibold">{d.name}</div>
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                {d.kind} · <span className="font-mono text-foreground">{nodeName(d.targetNodeId)}</span>
                              </div>
                            </div>
                            <Badge variant="outline" className={toneBadge[tone]}>
                              {formatRemaining(mins)}
                            </Badge>
                          </div>
                          <Meter value={pct} tone={tone} label="Time remaining" />
                          {canEdit && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() => {
                                  const baseMs = d.notAfter ? Math.max(getNow(), Date.parse(d.notAfter)) : getNow()
                                  void extendPolicy
                                    .mutateAsync({
                                      policyId: d.id,
                                      notAfter: new Date(baseMs + 30 * 60_000).toISOString(),
                                    })
                                    .then(() => g.flash("Extended by 30 minutes"))
                                    .catch((e) => g.flash(e instanceof Error ? e.message : "Extend failed"))
                                }}
                              >
                                Add 30 min
                              </Button>
                              {canRedirect && (
                                <Button variant="destructive" size="xs" onClick={() => setBlockTarget(d)}>
                                  Block node
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="xs"
                                className="ml-auto"
                                onClick={() =>
                                  void deletePolicy
                                    .mutateAsync(d.id)
                                    .then(() => g.flash("Protection turned off"))
                                    .catch((e) => g.flash(e instanceof Error ? e.message : "Could not turn off"))
                                }
                              >
                                Turn off
                              </Button>
                            </div>
                          )}
                        </Card>
                      )
                    })}
                    {defenses.length === 0 && (
                      <Card className="col-span-full p-6 text-xs text-muted-foreground">
                        No temporary protections are active in this realm.
                      </Card>
                    )}
                  </div>

                  <div className="space-y-3 pt-2">
                    <div>
                      <h2 className="text-sm font-semibold">Decoy traps</h2>
                      <p className="text-xs text-muted-foreground">
                        Fake addresses that alert when a node probes places it should never visit.
                      </p>
                    </div>
                    <Card className="gap-0 py-0">
                      <Table>
                        <TableHeader>
                          <TableRow className={tableHeadRow}>
                            <TableHead className={tableHead}>Trap</TableHead>
                            <TableHead className={tableHead}>Listening on</TableHead>
                            <TableHead className={tableHead}>Response</TableHead>
                            <TableHead className={tableHead}>Auto-quarantine</TableHead>
                            <TableHead className={cn(tableHead, "text-right")} />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {traps.map((t) => (
                            <TableRow key={String(t.id)}>
                              <TableCell className={cn(tableCell, "font-medium")}>{String(t.id)}</TableCell>
                              <TableCell className={cn(tableCell, "font-mono text-xs")}>
                                {String(t.dstPrefix ?? "")} · {PROTO_LABEL(Number(t.proto ?? 0))}/{String(t.portMin ?? 0)}
                              </TableCell>
                              <TableCell className={cn(tableCell, "text-xs")}>{String(t.action ?? "blackhole")}</TableCell>
                              <TableCell className={tableCell}>
                                <Badge variant="outline" className={t.autoQuarantine ? toneBadge.warn : toneBadge.muted}>
                                  {t.autoQuarantine ? `Yes (${String(t.autoQuarantineTtlSec ?? 0)}s)` : "Alert only"}
                                </Badge>
                              </TableCell>
                              <TableCell className={cn(tableCell, "text-right")}>
                                {canEdit && canaryPolicy && (
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Remove trap ${String(t.id)}`}
                                    onClick={() => {
                                      const next = traps.filter((x) => x.id !== t.id)
                                      if (next.length === 0) void deletePolicy.mutateAsync(canaryPolicy.id)
                                      else void updatePolicy.mutateAsync({ policyId: canaryPolicy.id, body: { spec: { rules: next } } })
                                    }}
                                  >
                                    <XIcon />
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                          {traps.length === 0 && (
                            <TableRow>
                              <TableCell colSpan={5} className="py-6 text-center text-xs text-muted-foreground">
                                No decoy traps configured.
                              </TableCell>
                            </TableRow>
                          )}
                        </TableBody>
                      </Table>
                    </Card>
                  </div>
                </div>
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
                    policy={cryptoPolicy}
                    realmName={realm.name}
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
                    policy={ratePolicy}
                    realmName={realm.name}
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
                        <h3 className="text-sm font-semibold">Private DNS & domain blocking</h3>
                        <p className="text-xs text-muted-foreground">
                          Block malicious domains or map friendly names to nodes.
                        </p>
                      </div>
                      {canEdit && (
                        <Button variant="outline" size="xs" onClick={() => setDnsOpen(true)}>
                          Add
                        </Button>
                      )}
                    </div>
                    <DnsList
                      policy={dnsPolicy}
                      canEdit={canEdit}
                      onUpdate={async (spec) => {
                        if (!dnsPolicy) return
                        await updatePolicy.mutateAsync({ policyId: dnsPolicy.id, body: { spec } })
                        g.flash("DNS policy updated")
                      }}
                    />
                  </Card>
                </div>
              )}
            </div>
          }
        />
      )}

      <RuleEditorDialog
        key={`${ruleDialog.open ? "open" : "closed"}-${ruleDialog.editing?.id ?? "new"}`}
        open={ruleDialog.open}
        editing={ruleDialog.editing}
        nodes={realmNodes}
        onOpenChange={(open) => setRuleDialog((prev) => ({ ...prev, open }))}
        onSave={async (rule) => {
          const exists = rules.some((x) => x.id === rule.id)
          const next = exists ? rules.map((x) => (x.id === rule.id ? rule : x)) : [rule, ...rules]
          await saveRuleList(next)
          setRuleDialog({ open: false, editing: null })
        }}
      />

      <SimulateDialog
        open={simOpen}
        onOpenChange={setSimOpen}
        canTaint={canEdit}
        nodes={realmNodes}
        simulate={simulate.mutateAsync}
        pending={simulate.isPending}
      />

      <DefenseWizardDialog
        key={`${realm.id}-${defenseOpen ? "open" : "closed"}`}
        open={defenseOpen}
        onOpenChange={setDefenseOpen}
        nodes={realmNodes}
        canRedirect={canRedirect}
        onSubmit={async (kind, name, targetNodeId, spec, notAfter) => {
          await createPolicy.mutateAsync({ kind, name, targetNodeId, spec, notAfter })
          g.flash(`${name} published`)
          setDefenseOpen(false)
        }}
      />

      <PromoteBlockDialog
        policy={blockTarget}
        onClose={() => setBlockTarget(null)}
        onConfirm={async (reason) => {
          if (!blockTarget) return
          await promoteToBlock.mutateAsync({ policyId: blockTarget.id, reason })
          g.flash("Node blocked and temporary protection retired")
          setBlockTarget(null)
        }}
      />

      <DnsAddDialog
        open={dnsOpen}
        onOpenChange={setDnsOpen}
        policy={dnsPolicy}
        realmName={realm.name}
        onSave={async (spec) => {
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
          setDnsOpen(false)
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
  realmName: string
  canEdit: boolean
  onSave: (spec: Record<string, unknown>) => Promise<void>
}) {
  const [mode, setMode] = React.useState<"audit" | "enforce">(policy?.spec.mode === "enforce" ? "enforce" : "audit")
  const [minTlsVersion, setMinTlsVersion] = React.useState<number>(Number(policy?.spec.minTlsVersion ?? 13))
  const [denyPlaintext, setDenyPlaintext] = React.useState(Boolean(policy?.spec.denyPlaintext ?? true))
  const [requirePqc, setRequirePqc] = React.useState(Boolean(policy?.spec.requirePqc ?? true))
  const [exemptDns, setExemptDns] = React.useState(Boolean(policy?.spec.exemptDns ?? true))
  const [saving, setSaving] = React.useState(false)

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
          <NativeSelectOption value="13">Require TLS 1.3 or newer</NativeSelectOption>
          <NativeSelectOption value="12">Require TLS 1.2 or newer</NativeSelectOption>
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
      {canEdit && (
        <Button
          size="xs"
          disabled={saving}
          onClick={() => {
            setSaving(true)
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
            }).finally(() => setSaving(false))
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
  realmName: string
  canEdit: boolean
  onSave: (spec: Record<string, unknown>) => Promise<void>
}) {
  const [pps, setPps] = React.useState(String(policy?.spec.packetsPerSec ?? 50000))
  const [syns, setSyns] = React.useState(String(policy?.spec.synsPerSec ?? 1500))
  const [flows, setFlows] = React.useState(String(policy?.spec.newFlowsPerSec ?? 2000))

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
          <div className="text-muted-foreground">Packets/sec</div>
          <Input value={pps} disabled={!canEdit} onChange={(e) => setPps(e.target.value)} className="h-8 font-mono text-xs" />
        </div>
        <div className="space-y-1 border bg-muted/40 p-2.5">
          <div className="text-muted-foreground">New connections</div>
          <Input value={syns} disabled={!canEdit} onChange={(e) => setSyns(e.target.value)} className="h-8 font-mono text-xs" />
        </div>
        <div className="space-y-1 border bg-muted/40 p-2.5">
          <div className="text-muted-foreground">New streams/sec</div>
          <Input value={flows} disabled={!canEdit} onChange={(e) => setFlows(e.target.value)} className="h-8 font-mono text-xs" />
        </div>
      </div>
      {canEdit && (
        <Button
          size="xs"
          onClick={() =>
            void onSave({
              packetsPerSec: Number(pps) || 0,
              packetsBurst: Math.round((Number(pps) || 0) * 0.2),
              synsPerSec: Number(syns) || 0,
              synsBurst: Math.round((Number(syns) || 0) * 0.2),
              newFlowsPerSec: Number(flows) || 0,
              newFlowsBurst: Math.round((Number(flows) || 0) * 0.25),
            })
          }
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
  onUpdate,
}: {
  policy: ApiPolicy | undefined
  canEdit: boolean
  onUpdate: (spec: Record<string, unknown>) => Promise<void>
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
            <span className="text-muted-foreground"> · {String(s.action)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" className={toneBadge.bad}>
              Blocked
            </Badge>
            {canEdit && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${String(s.domain)}`}
                onClick={() =>
                  void onUpdate({
                    ...policy?.spec,
                    sinkholes: sinkholes.filter((x) => x.id !== s.id),
                  })
                }
              >
                <XIcon />
              </Button>
            )}
          </div>
        </div>
      ))}
      {records.map((r) => (
        <div key={String(r.name)} className="flex items-center justify-between gap-2 border bg-muted/40 p-2">
          <div className="min-w-0 truncate">
            <span className="font-mono font-medium">{String(r.name)}</span>
            <span className="text-muted-foreground"> · TTL {String(r.ttl ?? 60)}s</span>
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
            <span className="text-muted-foreground">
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

  const parsedPort = port.trim() ? Number(port) : 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit access rule" : "New access rule"}</DialogTitle>
          <DialogDescription>Higher priority rules run first. On ties, Block beats Allow.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field>
            <FieldLabel htmlFor="rule-name">Name</FieldLabel>
            <Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Allow ops HTTPS" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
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
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="rule-peer">Who</FieldLabel>
              <NativeSelect id="rule-peer" value={peerKind} onChange={(e) => setPeerKind(e.target.value as "any" | "id" | "taint")}>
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
          <div className="grid grid-cols-2 gap-3">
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
          <div className="grid grid-cols-2 gap-3">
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
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() =>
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
            }
          >
            Save rule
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
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="sim-src">Source</FieldLabel>
              <NativeSelect
                id="sim-src"
                value={sourceKind}
                onChange={(e) => setSourceKind(e.target.value as "any" | "id" | "taint")}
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
          <div className="grid grid-cols-3 gap-3">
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

          {error && <p className="text-xs text-destructive">{error}</p>}

          {result && (
            <div className="space-y-2 border bg-muted/40 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">Verdict</span>
                <Badge variant="outline" className={result.verdict === "allow" ? toneBadge.ok : toneBadge.bad}>
                  {result.verdict === "allow" ? "Allow" : "Block"}
                </Badge>
              </div>
              <p className="text-muted-foreground">{result.reason}</p>
              {result.shadowedRules.length > 0 && (
                <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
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

function DefenseWizardDialog({
  open,
  onOpenChange,
  nodes,
  canRedirect,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  nodes: Array<{ id: string; name: string }>
  canRedirect: boolean
  onSubmit: (
    kind: ApiPolicyKind,
    name: string,
    targetNodeId: string | null,
    spec: Record<string, unknown>,
    notAfter: string | null
  ) => Promise<void>
}) {
  const flow = useSteps(2)
  const [kind, setKind] = React.useState<ApiPolicyKind>("tarpit")
  const [targetNodeId, setTargetNodeId] = React.useState(nodes[0]?.id ?? "")
  const [honeypotNodeId, setHoneypotNodeId] = React.useState(nodes[1]?.id ?? "")
  const [ttlMinutes, setTtlMinutes] = React.useState(30)
  const [reason, setReason] = React.useState("")
  const [dstPrefix, setDstPrefix] = React.useState("10.20.0.250/32")
  const [error, setError] = React.useState("")
  const [pending, setPending] = React.useState(false)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={stepsDialog}>
        <StepsForm
          title="Add defense or trap"
          description="Temporary protections automatically expire on their own."
          steps={[
            { id: "kind", label: "Choose protection" },
            { id: "target", label: "Target & timer" },
          ]}
          flow={flow}
          error={error}
          setError={setError}
          pending={pending}
          submitLabel="Publish"
          pendingLabel="Publishing…"
          check={(at) => {
            if (at === 0 && kind === "redirect" && !canRedirect) return "Redirect requires admin permission."
            return null
          }}
          onSubmit={() => {
            setPending(true)
            setError("")
            const notAfter = kind === "canary" ? null : new Date(getNow() + ttlMinutes * 60_000).toISOString()
            const targetName = nodes.find((n) => n.id === targetNodeId)?.name ?? "node"
            const spec: Record<string, unknown> =
              kind === "tarpit"
                ? { id: `tp-${Date.now()}`, dstPrefix: "", portMin: 0, portMax: 0, windowSize: 16, trickleIntervalMs: 1000, banner: "" }
                : kind === "mirage"
                  ? { id: `mg-${Date.now()}`, prefixes: ["10.20.99.0/24"], ports: [22, 443], banners: [] }
                  : kind === "freeze-egress"
                    ? { id: `fe-${Date.now()}`, reason: reason.trim() || "Suspected exfiltration", sendIcmp: false, allowPrefixes: [] }
                    : kind === "redirect"
                      ? { id: `rd-${Date.now()}`, honeypotNodeId, honeypotPort: 2222, dstPrefix: "", proto: 6, portMin: 0, portMax: 0 }
                      : {
                          rules: [
                            {
                              id: `trap-${Date.now()}`,
                              dstPrefix: dstPrefix.trim(),
                              proto: 6,
                              portMin: 5432,
                              portMax: 5432,
                              action: "blackhole",
                              banner: "",
                              autoQuarantine: true,
                              autoQuarantineTtlSec: 1800,
                            },
                          ],
                        }
            void onSubmit(
              kind,
              kind === "canary" ? "Decoy trap" : `${kind} on ${targetName}`,
              kind === "canary" ? null : targetNodeId,
              spec,
              notAfter
            )
              .catch((e) => setError(e instanceof Error ? e.message : "Could not publish"))
              .finally(() => setPending(false))
          }}
        >
          {flow.at === 0 ? (
            <div className="space-y-2 py-2">
              <Field>
                <FieldLabel htmlFor="def-kind">Protection type</FieldLabel>
                <NativeSelect id="def-kind" value={kind} onChange={(e) => setKind(e.target.value as ApiPolicyKind)}>
                  <NativeSelectOption value="tarpit">Tarpit (slow down attacker)</NativeSelectOption>
                  <NativeSelectOption value="mirage">Mirage (fake open ports)</NativeSelectOption>
                  <NativeSelectOption value="freeze-egress">Freeze egress (stop outbound data)</NativeSelectOption>
                  <NativeSelectOption value="canary">Decoy trap (canary address)</NativeSelectOption>
                  {canRedirect && <NativeSelectOption value="redirect">Redirect to honeypot (admin only)</NativeSelectOption>}
                </NativeSelect>
              </Field>
            </div>
          ) : (
            <div className="space-y-3 py-2">
              {kind === "canary" ? (
                <Field>
                  <FieldLabel htmlFor="def-cidr">Decoy CIDR prefix</FieldLabel>
                  <Input id="def-cidr" value={dstPrefix} onChange={(e) => setDstPrefix(e.target.value)} />
                </Field>
              ) : (
                <>
                  <Field>
                    <FieldLabel htmlFor="def-target">Target node</FieldLabel>
                    <NativeSelect id="def-target" value={targetNodeId} onChange={(e) => setTargetNodeId(e.target.value)}>
                      {nodes.map((n) => (
                        <NativeSelectOption key={n.id} value={n.id}>
                          {n.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                  {kind === "redirect" && (
                    <Field>
                      <FieldLabel htmlFor="def-hp">Honeypot node</FieldLabel>
                      <NativeSelect id="def-hp" value={honeypotNodeId} onChange={(e) => setHoneypotNodeId(e.target.value)}>
                        {nodes
                          .filter((n) => n.id !== targetNodeId)
                          .map((n) => (
                            <NativeSelectOption key={n.id} value={n.id}>
                              {n.name}
                            </NativeSelectOption>
                          ))}
                      </NativeSelect>
                    </Field>
                  )}
                  {kind === "freeze-egress" && (
                    <Field>
                      <FieldLabel htmlFor="def-reason">Reason</FieldLabel>
                      <Input id="def-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Suspected exfiltration" />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel>Expires after</FieldLabel>
                    <div className="flex flex-wrap gap-2">
                      {TTL_PRESETS.map((p) => (
                        <Button
                          key={p.minutes}
                          type="button"
                          size="xs"
                          variant={ttlMinutes === p.minutes ? "default" : "outline"}
                          onClick={() => setTtlMinutes(p.minutes)}
                        >
                          {p.label}
                        </Button>
                      ))}
                    </div>
                  </Field>
                </>
              )}
            </div>
          )}
        </StepsForm>
      </DialogContent>
    </Dialog>
  )
}

function PromoteBlockDialog({
  policy,
  onClose,
  onConfirm,
}: {
  policy: ApiPolicy | null
  onClose: () => void
  onConfirm: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = React.useState("")
  const [pending, setPending] = React.useState(false)
  return (
    <Dialog open={Boolean(policy)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Block node</DialogTitle>
          <DialogDescription>
            This promotes the temporary protection into a realm-wide peer block and retires the temporary policy.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="promote-reason">Reason</FieldLabel>
          <Input id="promote-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Confirmed malicious activity" />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!reason.trim() || pending}
            onClick={() => {
              setPending(true)
              void onConfirm(reason.trim()).finally(() => setPending(false))
            }}
          >
            Block node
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
  realmName: string
  onSave: (spec: Record<string, unknown>) => Promise<void>
}) {
  const [domain, setDomain] = React.useState("")
  const [pending, setPending] = React.useState(false)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Block domain (sinkhole)</DialogTitle>
          <DialogDescription>Return NXDOMAIN across this realm for the specified hostname.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="dns-domain">Domain</FieldLabel>
          <Input id="dns-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="bad.example" />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!domain.trim() || pending}
            onClick={() => {
              setPending(true)
              const existing = (Array.isArray(policy?.spec.sinkholes) ? policy.spec.sinkholes : []) as Array<Record<string, unknown>>
              void onSave({
                id: String(policy?.spec.id ?? "dns-realm"),
                records: Array.isArray(policy?.spec.records) ? policy.spec.records : [],
                splitZones: Array.isArray(policy?.spec.splitZones) ? policy.spec.splitZones : [],
                sinkholes: [...existing, { id: `sink-${Date.now()}`, domain: domain.trim().toLowerCase(), action: "nxdomain" }],
              })
                .then(() => setDomain(""))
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
