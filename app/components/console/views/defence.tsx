"use client"

import * as React from "react"
import Link from "next/link"
import {
  ActivityIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BotIcon,
  ChevronRightIcon,
  PlusIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
  SheetFooter,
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager, type Pager } from "@/components/console/data-pager"
import { DataPanel, narrowedBy, NoMatch, SearchRefreshToolbar } from "@/components/console/data-toolbar"
import { MECH_LABEL } from "@/components/console/defence-vocabulary"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { ProblemText } from "@/components/console/form-field"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  dataPanelBody,
  linkText,
  Loading,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  SheetSection,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
  toPageTop,
  UnderlineTabs,
} from "@/components/console/primitives"
import { RealmScope, useRealmChoice, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"
import { ProductPages } from "@/components/product-pages"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useIsMobile } from "@/hooks/use-mobile"
import {
  defenceKeys,
  useDefenceCatches,
  useDefenceOverview,
  useDefenceProtections,
  type ApiDefenceBinding,
  type ApiDefenceCatch,
  type DefenceLayer,
  type DefenceMechanism,
  type DefenceProtectionSort,
  type DefenceSourceFilter,
} from "@/hooks/use-defence"
import { useRefresh } from "@/hooks/use-refresh"
import { useCreatePolicy, useDeletePolicy, useExtendPolicy } from "@/hooks/use-policies"
import type { ApiPolicy } from "@/lib/guardian/api-types"
import { isValidCidr, SAFE_BINDING_ID } from "@/lib/guardian/control"
import { ago, ftime, getNow, plural } from "@/lib/guardian/format"
import { computeBindingTtl } from "@/lib/guardian/policies"
import { riskTone, toneBadge } from "@/lib/guardian/tone"

const MECH_DESC: Record<DefenceMechanism, string> = {
  tarpit: "Holds scanners in slow TCP banner trickles",
  mirage: "Advertises realistic fake services on decoy ranges",
  canary: "Decoy port or share that triggers immediate alerts",
  "host-defense": "Underlay listener detecting lateral probing",
  redirect: "Steers suspect traffic into an isolated honeypot",
  "freeze-egress": "Blocks outbound data exfiltration while investigating",
}

const ALL_MECHANISMS: DefenceMechanism[] = [
  "tarpit",
  "mirage",
  "canary",
  "redirect",
  "freeze-egress",
  "host-defense",
]

const ACTIVE_MECHANISMS: DefenceMechanism[] = [
  "tarpit",
  "mirage",
  "canary",
  "redirect",
  "freeze-egress",
]

const HOST_MECHANISMS: DefenceMechanism[] = [
  "canary",
  "tarpit",
  "mirage",
  "redirect",
  "host-defense",
]

const NODE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const utf8Bytes = (s: string) => new TextEncoder().encode(s).length

function isRealmWideBinding(b: ApiDefenceBinding): boolean {
  return !b.nodeId && b.scope === "realm"
}

function isUnresolvedNodeBinding(b: ApiDefenceBinding): boolean {
  return !b.nodeId && !isRealmWideBinding(b)
}

function defenceNodesOf(nodes: NodeView[]): NodeView[] {
  return nodes.filter((n) => n.defense && !n.revoked)
}

function defaultDefenceRealmId(g: ReturnType<typeof useConsole>): string {
  return (
    g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id))?.id ??
    g.realms.find((r) => g.canOperateRealm(r.id))?.id ??
    g.realms[0]?.id ??
    ""
  )
}

function parseProtectionsParams(sp: URLSearchParams, realm: string) {
  const rawTab = sp.get("tab") ?? "active"
  const tab: DefenceLayer = rawTab === "host" ? "host" : "active"
  const rawKind = sp.get("kind") ?? ""
  const kind: DefenceMechanism | "" = ALL_MECHANISMS.includes(rawKind as DefenceMechanism)
    ? (rawKind as DefenceMechanism)
    : ""
  const rawSource = sp.get("source") ?? "all"
  const source: DefenceSourceFilter =
    rawSource === "guardian" || rawSource === "cli" ? rawSource : "all"
  const rawSort = sp.get("sort") ?? "catches_desc"
  const sort: DefenceProtectionSort =
    rawSort === "catches_asc" || rawSort === "title_asc" || rawSort === "title_desc"
      ? rawSort
      : "catches_desc"
  return {
    realm: sp.get("realm") ?? realm,
    tab,
    q: sp.get("q") ?? "",
    kind,
    source,
    node: sp.get("node") ?? "",
    sort,
  }
}

function protectionsHref(p: {
  realm: string
  tab: DefenceLayer
  q: string
  kind: DefenceMechanism | ""
  source: DefenceSourceFilter
  node: string
  sort: DefenceProtectionSort
}) {
  const qs = new URLSearchParams()
  if (p.realm && p.realm !== ALL_REALMS) qs.set("realm", p.realm)
  if (p.tab === "host") qs.set("tab", "host")
  if (p.q.trim()) qs.set("q", p.q.trim())
  if (p.kind) qs.set("kind", p.kind)
  if (p.tab !== "host" && p.source && p.source !== "all") qs.set("source", p.source)
  if (p.node) qs.set("node", p.node)
  if (p.sort && p.sort !== "catches_desc") qs.set("sort", p.sort)
  const s = qs.toString()
  return s ? `/defence/protections?${s}` : "/defence/protections"
}

function parseDefenceNodesParams(sp: URLSearchParams, realm: string) {
  const rawStatus = sp.get("status") ?? "all"
  const status: "all" | "reporting" | "silent" =
    rawStatus === "reporting" || rawStatus === "silent" ? rawStatus : "all"
  return {
    realm: sp.get("realm") ?? realm,
    q: sp.get("q") ?? "",
    status,
  }
}

function defenceNodesHref(p: { realm: string; q: string; status: "all" | "reporting" | "silent" }) {
  const qs = new URLSearchParams()
  if (p.realm && p.realm !== ALL_REALMS) qs.set("realm", p.realm)
  if (p.q.trim()) qs.set("q", p.q.trim())
  if (p.status !== "all") qs.set("status", p.status)
  const s = qs.toString()
  return s ? `/defence/nodes?${s}` : "/defence/nodes"
}

/**
 * Defence overview: active protections, defence sensor fleet, recent catches,
 * and quick link to the Intrusion Detection Agent.
 */
export function DefenceOverviewView() {
  return (
    <RequireCapability capability="defense">
      <RequireCredential>
        <DefenceOverviewInner />
      </RequireCredential>
    </RequireCapability>
  )
}

function DefenceOverviewInner() {
  const g = useConsole()
  const { realm: scopeRealm } = useRealmChoice()
  const overview = useDefenceOverview(g.can.defenseRead)
  const [addOpen, setAddOpen] = React.useState(false)
  const [selectedCatchId, setSelectedCatchId] = React.useState<string | null>(null)
  const [selectedCatchSnapshot, setSelectedCatchSnapshot] = React.useState<ApiDefenceCatch | null>(null)
  const [prevScopeRealm, setPrevScopeRealm] = React.useState(scopeRealm)
  if (prevScopeRealm !== scopeRealm) {
    setPrevScopeRealm(scopeRealm)
    setSelectedCatchId(null)
    setSelectedCatchSnapshot(null)
  }
  const openCatch = (c: ApiDefenceCatch) => {
    setSelectedCatchId(c.id)
    setSelectedCatchSnapshot(c)
  }
  const closeCatch = () => {
    setSelectedCatchId(null)
    setSelectedCatchSnapshot(null)
  }
  const [catchQuery, setCatchQuery] = React.useState("")
  const [catchSeverity, setCatchSeverity] = React.useState<"all" | ApiDefenceCatch["severity"]>("all")
  const [catchMech, setCatchMech] = React.useState<"all" | DefenceMechanism>("all")

  const bindings = overview.data?.bindings ?? []
  const catches = React.useMemo(() => overview.data?.catches ?? [], [overview.data?.catches])
  const hostDefenseByNode = overview.data?.hostDefenseByNode ?? {}
  const totalCatches = overview.data?.totalCatches24h ?? catches.length
  const catchesByNode = overview.data?.catchesByNode24h ?? {}
  const sensors = defenceNodesOf(g.active.map(g.nodeView))
  const criticalCatches = catches.filter((c) => c.severity === "critical").length
  const guardianCount = bindings.filter((b) => b.source === "guardian").length
  const cliCount = bindings.filter((b) => b.source === "cli").length
  const realmId = defaultDefenceRealmId(g)

  const filteredCatches = React.useMemo(() => {
    const q = catchQuery.trim().toLowerCase()
    return catches.filter((c) => {
      if (catchSeverity !== "all" && c.severity !== catchSeverity) return false
      if (catchMech !== "all" && c.mechanism !== catchMech) return false
      if (
        q &&
        ![c.summary, c.nodeName, c.sourceAddr, c.dst, MECH_LABEL[c.mechanism], c.actionTaken]
          .join(" ")
          .toLowerCase()
          .includes(q)
      ) {
        return false
      }
      return true
    })
  }, [catches, catchQuery, catchSeverity, catchMech])

  const hasCatchFilters = Boolean(catchQuery.trim()) || catchSeverity !== "all" || catchMech !== "all"
  const clearCatchFilters = () => {
    setCatchQuery("")
    setCatchSeverity("all")
    setCatchMech("all")
  }
  const { pageRows: catchRows, pager: catchPager } = usePager(
    filteredCatches,
    20,
    `${catchQuery}|${catchSeverity}|${catchMech}`,
  )
  const overviewRefresh = useRefresh([defenceKeys.overview])

  if (!g.can.defenseRead) {
    return (
      <Page>
        <PageHeader title="Defence" description="Active deception, sensor fleet, and caught probes." />
        <RoleRequired title="Manager or Auditor role required">
          Defence overview and sensor management require the Manager, Auditor, or Admin role. Open Intrusion Agent to view findings for your nodes.
        </RoleRequired>
      </Page>
    )
  }

  const tiles: Tile[] = [
    {
      key: "protections",
      area: "Active",
      label: "Protections",
      state: overview.error ? { error: overview.error.message } : overview.isPending ? "loading" : "ready",
      figure: bindings.length,
      context: cliCount ? `${plural(cliCount, "CLI binding")} discovered` : "Active until deleted",
      counts: [
        { key: "guardian", tone: "ok", n: guardianCount, word: "guardian" },
        { key: "cli", tone: cliCount ? "default" : "muted", n: cliCount, word: "CLI" },
      ],
      action: { href: "/defence/protections", label: "Manage", name: "Protections" },
    },
    {
      key: "sensors",
      area: "Fleet",
      label: "Defence nodes",
      figure: sensors.length,
      context: `${sensors.filter((n) => !g.telemetryOf(n).silent).length} reporting telemetry`,
      counts: [
        { key: "active", tone: "ok", n: sensors.length, word: "deployed" },
        { key: "realms", tone: "muted", n: new Set(sensors.map((n) => n.realm)).size, word: "realms" },
      ],
      action: { href: "/defence/nodes", label: "Nodes", name: "Defence nodes" },
    },
    {
      key: "catches",
      area: "24 h",
      label: "Caught probes",
      state: overview.error ? { error: overview.error.message } : overview.isPending ? "loading" : "ready",
      figure: totalCatches,
      context: criticalCatches ? `${plural(criticalCatches, "critical event")} caught` : "All probes contained",
      counts: [
        { key: "critical", tone: criticalCatches ? "bad" : "muted", n: criticalCatches, word: "critical" },
        {
          key: "high",
          tone: catches.some((c) => c.severity === "high") ? "warn" : "muted",
          n: catches.filter((c) => c.severity === "high").length,
          word: "high",
        },
      ],
    },
    {
      key: "agent",
      area: "AI",
      label: "Intrusion agent",
      figure: "MCP",
      context: "Correlates flows and catches",
      action: { href: "/defence/agent", label: "Open", name: "Intrusion Agent" },
    },
  ]

  const openCatchItem =
    selectedCatchId !== null
      ? (catches.find((c) => c.id === selectedCatchId) ??
        (selectedCatchSnapshot?.id === selectedCatchId ? selectedCatchSnapshot : null))
      : null

  return (
    <Page className="flex-1">
      <PageHeader
        title="Defence"
        description="Active deception, persistent protections, defence sensor configuration, and caught probes."
      >
        {g.can.defenseWrite && realmId && (
          <>
            <Button variant="outline" onClick={() => setAddOpen(true)}>
              <ShieldAlertIcon data-icon="inline-start" />
              Add protection
            </Button>
            <Button onClick={() => g.openModal({ kind: "commission-defence", realmId })}>
              <PlusIcon data-icon="inline-start" />
              Commission defence node
            </Button>
          </>
        )}
      </PageHeader>

      <ProductPages product="defence" />

      <TileStrip label="Defence posture" tiles={tiles} />

      <div className="flex min-h-0 flex-1 flex-wrap items-start gap-4">
        <DataPanel className="min-w-0 grow-999 basis-140">
          <PanelHeader
            title="Recent catches"
            meta={totalCatches ? `${plural(totalCatches, "catch", "catches")} in the last 24 h` : "No probes caught"}
            action={
              <Link href="/defence/agent" className={cn(linkText, "inline-flex items-center gap-1 text-xs font-medium")}>
                <BotIcon aria-hidden className="size-3.5" />
                Intrusion Agent
              </Link>
            }
          />
          <SearchRefreshToolbar
            searchValue={catchQuery}
            onSearchChange={setCatchQuery}
            searchPlaceholder="Summary, node, source or target"
            searchLabel="Search catches"
            hasFilters={hasCatchFilters}
            onClearFilters={clearCatchFilters}
            refresh={overviewRefresh}
            refreshLabel="Refresh catches"
          >
            <NativeSelect
              size="sm"
              aria-label="Filter by severity"
              value={catchSeverity}
              onChange={(e) => setCatchSeverity(e.target.value as "all" | ApiDefenceCatch["severity"])}
            >
              <NativeSelectOption value="all">All severities</NativeSelectOption>
              <NativeSelectOption value="critical">Critical</NativeSelectOption>
              <NativeSelectOption value="high">High</NativeSelectOption>
              <NativeSelectOption value="medium">Medium</NativeSelectOption>
            </NativeSelect>
            <NativeSelect
              size="sm"
              aria-label="Filter by mechanism"
              value={catchMech}
              onChange={(e) => setCatchMech(e.target.value as "all" | DefenceMechanism)}
            >
              <NativeSelectOption value="all">All mechanisms</NativeSelectOption>
              {ALL_MECHANISMS.map((m) => (
                <NativeSelectOption key={m} value={m}>
                  {MECH_LABEL[m]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </SearchRefreshToolbar>
          <div className={cn("flex-1", dataPanelBody)}>
            {overview.error ? (
              <div className="p-4">
                <ReadError title="Could not load catches" error={overview.error} retry={overview} />
              </div>
            ) : overview.isPending ? (
              <Loading label="Loading catches…" shape="rows" lines={4} />
            ) : catches.length === 0 ? (
              <EmptyState icon={<ShieldCheckIcon />} title="No probes caught yet" className="py-10">
                Add a tarpit, mirage, or canary protection to capture reconnaissance and lateral probes.
              </EmptyState>
            ) : filteredCatches.length === 0 ? (
              <NoMatch
                onClear={clearCatchFilters}
                detail={narrowedBy(catchQuery, [
                  catchSeverity !== "all" && catchSeverity,
                  catchMech !== "all" && MECH_LABEL[catchMech],
                ])}
              >
                No catches match these filters.
              </NoMatch>
            ) : (
              <>
                <ul aria-label="Recent catches" className="divide-y md:hidden">
                  {catchRows.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => openCatch(c)}
                        className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                          <span className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className={toneBadge[riskTone[c.severity]]}>
                              <span className="capitalize">{c.severity}</span>
                            </Badge>
                            <Badge variant="outline" className={toneBadge.muted}>
                              {MECH_LABEL[c.mechanism]}
                            </Badge>
                            <span className="font-mono text-xs text-muted-foreground">{c.nodeName}</span>
                            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{ago(c.at)}</span>
                          </span>
                          <span className="text-sm font-medium">
                            <span className="sr-only">Open </span>
                            {c.summary}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {c.sourceAddr} → {c.dst} ({c.proto}) · {c.actionTaken}
                          </span>
                        </span>
                        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
                <Table className="min-w-200 text-xs max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Event</TableHead>
                      <TableHead className={tableHead}>Severity</TableHead>
                      <TableHead className={tableHead}>Mechanism</TableHead>
                      <TableHead className={tableHead}>Node</TableHead>
                      <TableHead className={tableHead}>Source → Target</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableRows animateKey={`${catchPager.page}|${catchPager.size}|${catchSeverity}|${catchMech}`}>
                    {catchRows.map((c) => {
                      const open = rowOpenProps(() => openCatch(c))
                      return (
                        <TableRow key={c.id} {...open} className={cn(open.className, "hover:bg-muted/40")}>
                          <TableCell className={cn(tableCell, "max-w-72 whitespace-normal")}>
                            <RowOpenButton
                              name={c.summary}
                              onOpen={() => openCatch(c)}
                              className="block whitespace-normal text-left font-medium text-foreground"
                            >
                              {c.summary}
                            </RowOpenButton>
                            <p className="text-xs text-muted-foreground">{c.actionTaken}</p>
                          </TableCell>
                          <TableCell className={tableCell}>
                            <Badge variant="outline" className={toneBadge[riskTone[c.severity]]}>
                              <span className="capitalize">{c.severity}</span>
                            </Badge>
                          </TableCell>
                          <TableCell className={tableCell}>
                            <Badge variant="outline" className={toneBadge.muted}>
                              {MECH_LABEL[c.mechanism]}
                            </Badge>
                          </TableCell>
                          <TableCell className={cn(tableCell, "font-mono")}>{c.nodeName}</TableCell>
                          <TableCell className={cn(tableCell, "font-mono text-muted-foreground")}>
                            {c.sourceAddr} → {c.dst}
                          </TableCell>
                          <TableCell className={cn(tableCell, "text-right text-muted-foreground tabular-nums")}>
                            {ago(c.at)}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableRows>
                </Table>
              </>
            )}
          </div>
          {!overview.error && !overview.isPending && filteredCatches.length > 0 && <DataPager pager={catchPager} />}
        </DataPanel>

        <DataPanel className="min-w-0 grow basis-80">
          <PanelHeader
            title="Defence nodes"
            meta={`${sensors.length} active`}
            action={
              <Link href="/defence/nodes" className={cn(linkText, "text-xs font-medium")}>
                All nodes
              </Link>
            }
          />
          <div className={cn("flex-1", dataPanelBody)}>
            {sensors.length === 0 ? (
              <EmptyState icon={<ActivityIcon />} title="No defence nodes yet" className="py-8">
                Commission a defence node to deploy host-defence and deception policies.
              </EmptyState>
            ) : (
              <ul aria-label="Defence nodes" className="divide-y">
                {sensors.map((n) => {
                  const nodeBindings = bindings.filter((b) => b.nodeId === n.id)
                  const liveCli = hostDefenseByNode[n.id]?.bindings ?? 0
                  const nodeCatchCount = catchesByNode[n.id] ?? catches.filter((c) => c.nodeId === n.id).length
                  const silent = g.telemetryOf(n).silent
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => g.openNode(n.id, "defence")}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-none"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <StatusDot tone={silent ? "muted" : "ok"} className="size-2 shrink-0" />
                            <span className="truncate font-mono text-sm font-medium">{n.name}</span>
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {nodeBindings.length
                              ? [...new Set(nodeBindings.map((b) => MECH_LABEL[b.kind]))].join(" · ")
                              : liveCli > 0
                                ? `${plural(liveCli, "CLI binding")} live`
                                : "No active protections bound"}
                          </p>
                        </div>
                        <Badge variant="outline" className={cn("shrink-0 tabular-nums", toneBadge[nodeCatchCount ? "warn" : "muted"])}>
                          {plural(nodeCatchCount, "catch", "catches")}
                        </Badge>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </DataPanel>
      </div>

      {openCatchItem && (
        <CatchDetailSheet catchItem={openCatchItem} bindings={bindings} onClose={closeCatch} />
      )}

      {addOpen && realmId && (
        <AddProtectionDialog open={addOpen} defaultRealmId={realmId} onClose={() => setAddOpen(false)} />
      )}
    </Page>
  )
}

function isDnsCanaryBinding(b: ApiDefenceBinding): boolean {
  return (
    b.id.includes(":dns-canary:") ||
    b.cliInspectCmd === "conflux dns" ||
    b.config.some((kv) => kv.k === "Reason" && kv.v === "dns-canary")
  )
}

function bindingMatchesRuleId(b: ApiDefenceBinding, ruleId: string): boolean {
  return (
    b.id === ruleId ||
    b.bindingId === ruleId ||
    b.ruleIds?.includes(ruleId) === true ||
    b.config.some(
      (kv) => (kv.k === "Rule ID" || kv.k === "Binding ID") && kv.v === ruleId,
    )
  )
}

function relatedBindingsForCatch(
  c: ApiDefenceCatch,
  bindings: ApiDefenceBinding[],
): ApiDefenceBinding[] {
  const isDnsCanary = c.reason === "dns-canary"
  const targetMech: DefenceMechanism = c.reason?.startsWith("redirect-fallback-")
    ? "redirect"
    : c.mechanism
  const sameKindAndRealm = bindings.filter(
    (b) =>
      b.kind === targetMech &&
      b.realmId === c.realmId &&
      (isDnsCanary ? isDnsCanaryBinding(b) : !isDnsCanaryBinding(b)),
  )

  // Non-DNS canary and host-defense catches are keyed by reporting node.
  if ((targetMech === "canary" && !isDnsCanary) || targetMech === "host-defense") {
    return sameKindAndRealm.filter(
      (b) => isRealmWideBinding(b) || b.nodeId === c.nodeId,
    )
  }

  // DNS canary and non-canary overlay active-defense catches (tarpit, mirage, redirect,
  // freeze-egress) are keyed by suspect peer rather than reporting node: match by ruleId
  // first when present so unrelated policies on the reporting node are never stolen.
  if (c.ruleId) {
    const byRule = sameKindAndRealm.filter((b) => bindingMatchesRuleId(b, c.ruleId!))
    if (byRule.length > 0) return byRule
    return sameKindAndRealm.filter(
      (b) =>
        (isRealmWideBinding(b) &&
          !b.bindingId &&
          !b.ruleIds?.length &&
          b.source !== "guardian" &&
          !b.id.startsWith("cli-wire:")) ||
        (b.nodeId === c.nodeId &&
          !b.bindingId &&
          !b.ruleIds?.length &&
          b.source !== "guardian"),
    )
  }

  return sameKindAndRealm.filter(
    (b) => isRealmWideBinding(b) || b.nodeId === c.nodeId,
  )
}

function CatchDetailSheet({
  catchItem: c,
  bindings,
  onClose,
}: {
  catchItem: ApiDefenceCatch
  bindings: ApiDefenceBinding[]
  onClose: () => void
}) {
  const g = useConsole()
  const phone = useIsMobile()
  const relatedBindings = relatedBindingsForCatch(c, bindings)
  const stageReason = [c.stage, c.reason].filter(Boolean).join(" · ")
  const realmName = g.realmById(c.realmId)?.name ?? c.realmId
  const canOpenNode = Boolean(g.nodeById(c.nodeId))
  const copyableSource = Boolean(c.sourceAddr && c.sourceAddr !== "unknown" && c.sourceAddr !== "—")
  const copyableDst = Boolean(c.dst && c.dst !== "—")

  const rows: { k: string; v: React.ReactNode }[] = [
    {
      k: "What they tried to do",
      v: c.probeDetail ? (
        <span className="font-mono font-medium text-foreground">{c.probeDetail}</span>
      ) : (
        <span className="text-muted-foreground">No probe detail captured — {c.actionTaken}</span>
      ),
    },
    {
      k: "What they sent",
      v: c.payloadSample ? (
        <div className="relative flex items-start gap-2">
          <pre className="max-h-48 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-muted/40 px-2.5 py-2 font-mono text-xs text-foreground">
            {c.payloadSample}
          </pre>
          <CopyButton value={c.payloadSample} label="Copy attacker payload" className="shrink-0" />
        </div>
      ) : (
        <span className="text-muted-foreground">No payload captured</span>
      ),
    },
    {
      k: "Source",
      v: (
        <span className="inline-flex items-center gap-1 font-mono">
          <span>{c.sourceAddr}</span>
          {copyableSource && <CopyButton value={c.sourceAddr} label="Copy source address" />}
        </span>
      ),
    },
    {
      k: "Target",
      v: (
        <span className="inline-flex items-center gap-1 font-mono">
          <span>{c.dst}</span>
          {copyableDst && <CopyButton value={c.dst} label="Copy target" />}
        </span>
      ),
    },
    { k: "Protocol", v: <span className="font-mono">{c.proto}</span> },
    { k: "Mechanism", v: MECH_LABEL[c.mechanism] },
    {
      k: "Severity",
      v: (
        <Badge variant="outline" className={toneBadge[riskTone[c.severity]]}>
          <span className="capitalize">{c.severity}</span>
        </Badge>
      ),
    },
    { k: "Action taken", v: c.actionTaken },
    ...(stageReason ? [{ k: "Stage / Reason", v: <span className="font-mono">{stageReason}</span> }] : []),
    ...(c.count !== undefined
      ? [{ k: "Hits", v: <span className="font-mono tabular-nums">{c.count}</span> }]
      : []),
    ...(c.ruleId ? [{ k: "Rule / Binding", v: <span className="font-mono">{c.ruleId}</span> }] : []),
    { k: "Node", v: <span className="font-mono">{c.nodeName}</span> },
    { k: "Realm", v: realmName },
    {
      k: "Observed at",
      v: (
        <span className="tabular-nums">
          {ftime(c.at)} · {ago(c.at)}
        </span>
      ),
    },
  ]

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="flex flex-col gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <SheetHeader className="gap-1.5 border-b px-4 py-3.5 pr-12 sm:px-5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className={toneBadge[riskTone[c.severity]]}>
              <span className="capitalize">{c.severity}</span>
            </Badge>
            <Badge variant="outline" className={toneBadge.muted}>
              {MECH_LABEL[c.mechanism]}
            </Badge>
          </div>
          <SheetTitle className="text-lg font-semibold">{c.summary}</SheetTitle>
          <SheetDescription>
            <span className="font-mono">{c.nodeName}</span> · {ftime(c.at)} ({ago(c.at)})
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-5 pb-6 sm:px-5">
          <SheetSection id={`${c.id}-activity`} title="Attacker activity" meta={c.detail}>
            <Table className="text-xs ring-1 ring-foreground/10">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={cn(tableHead, "w-44")}>Field</TableHead>
                  <TableHead className={tableHead}>Observed value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.k} className="hover:bg-transparent">
                    <TableCell className={cn(tableCell, "align-top font-medium whitespace-normal text-muted-foreground")}>
                      {r.k}
                    </TableCell>
                    <TableCell className={cn(tableCell, "align-top whitespace-normal wrap-anywhere")}>
                      {r.v}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SheetSection>

          {relatedBindings.length > 0 && (
            <SheetSection
              id={`${c.id}-bindings`}
              title="Related active protections"
              meta={plural(relatedBindings.length, "protection")}
            >
              <div className="flex flex-col gap-2">
                {relatedBindings.map((b) => (
                  <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium text-foreground">{b.title}</p>
                      <p className="font-mono text-muted-foreground">{b.target}</p>
                    </div>
                    <Badge variant="outline" className={toneBadge[b.source === "guardian" ? "ok" : "muted"]}>
                      {b.source === "guardian" ? "Guardian" : "Node CLI"}
                    </Badge>
                  </div>
                ))}
              </div>
            </SheetSection>
          )}

          {c.findingId && (
            <div className="flex items-center justify-between border px-3 py-2.5 text-xs">
              <span className="text-muted-foreground">Correlated with an Intrusion Agent finding</span>
              <Link href="/defence/agent" onClick={onClose} className={cn(linkText, "inline-flex items-center gap-1 font-medium")}>
                <BotIcon aria-hidden className="size-3.5" />
                Open Intrusion Agent
              </Link>
            </div>
          )}
        </div>

        {canOpenNode && (
          <SheetFooter className="mt-0 flex-row justify-end border-t bg-muted/50 px-4 py-3 sm:px-5">
            <Button
              variant="outline"
              onClick={() => {
                onClose()
                g.openNode(c.nodeId, "defence")
              }}
            >
              Open node details
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}

/**
 * Protections & traps table backed by `GET /defence/protections`, combining
 * persistent Guardian-managed realm policies and auto-discovered CLI rules
 * (`host-defense`, `active-defense`, `canary`, and `dns`).
 */
export function DefenceProtectionsView() {
  return (
    <RequireCapability capability="defense">
      <RequireCredential>
        <DefenceProtectionsInner />
      </RequireCredential>
    </RequireCapability>
  )
}

function DefenceProtectionsInner() {
  const g = useConsole()
  const [params, set, scope] = useScopedParams(parseProtectionsParams, protectionsHref)
  const [page, setPage] = React.useState(1)
  const [pageSize, setPageSize] = React.useState(20)
  const [addOpen, setAddOpen] = React.useState(false)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [selectedSnapshot, setSelectedSnapshot] = React.useState<ApiDefenceBinding | null>(null)
  const [deleteTarget, setDeleteTarget] = React.useState<ApiDefenceBinding | null>(null)

  const realmScope = scope !== ALL_REALMS ? scope : undefined
  const selectionResetKey = `${realmScope ?? ""}\0${params.tab}`
  const [prevSelectionResetKey, setPrevSelectionResetKey] = React.useState(selectionResetKey)
  if (prevSelectionResetKey !== selectionResetKey) {
    setPrevSelectionResetKey(selectionResetKey)
    setSelectedId(null)
    setSelectedSnapshot(null)
    setDeleteTarget(null)
  }
  const selectBinding = (b: ApiDefenceBinding) => {
    setSelectedId(b.id)
    setSelectedSnapshot(b)
  }
  const clearSelected = () => {
    setSelectedId(null)
    setSelectedSnapshot(null)
  }
  const [searchDraft, setSearchDraft] = React.useState(params.q)
  const [lastSentQ, setLastSentQ] = React.useState<string | null>(null)
  const [prevParamQ, setPrevParamQ] = React.useState(params.q)
  const searchTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSentQRef = React.useRef<string | null>(null)
  const prevEffectQRef = React.useRef(params.q)
  const cancelSearchTimer = () => {
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
  }
  if (params.q !== prevParamQ) {
    setPrevParamQ(params.q)
    if (lastSentQ !== null && params.q === lastSentQ) {
      setLastSentQ(null)
    } else {
      setLastSentQ(null)
      setSearchDraft(params.q)
    }
  }
  React.useEffect(() => {
    const prevQ = prevEffectQRef.current
    prevEffectQRef.current = params.q
    if (params.q === prevQ) return
    if (lastSentQRef.current !== null && params.q === lastSentQRef.current) {
      lastSentQRef.current = null
      return
    }
    lastSentQRef.current = null
    cancelSearchTimer()
  }, [params.q])
  React.useEffect(() => {
    const onPopState = () => {
      cancelSearchTimer()
      lastSentQRef.current = null
      setLastSentQ(null)
      const urlQ = new URLSearchParams(window.location.search).get("q") ?? ""
      setSearchDraft(urlQ)
    }
    window.addEventListener("popstate", onPopState)
    return () => {
      window.removeEventListener("popstate", onPopState)
      cancelSearchTimer()
    }
  }, [])
  const flushSearch = (next: string) => {
    cancelSearchTimer()
    setSearchDraft(next)
    const trimmed = next.trim()
    if (trimmed !== params.q.trim() || lastSentQRef.current !== null) {
      lastSentQRef.current = trimmed
      setLastSentQ(trimmed)
      set({ q: next })
    }
  }
  const handleSearchChange = (next: string) => {
    setSearchDraft(next)
    cancelSearchTimer()
    if (next === "") {
      if (params.q !== "" || lastSentQRef.current !== null) {
        lastSentQRef.current = ""
        setLastSentQ("")
        set({ q: "" })
      }
      return
    }
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null
      const trimmed = next.trim()
      if (trimmed !== params.q.trim() || lastSentQRef.current !== null) {
        lastSentQRef.current = trimmed
        setLastSentQ(trimmed)
        set({ q: next })
      }
    }, 250)
  }
  const nodeOptions = g.active
    .filter((n) => !realmScope || n.realm === realmScope)
    .sort((a, b) => a.name.localeCompare(b.name))
  const validNode = !params.node
    ? ""
    : g.active.length === 0
      ? NODE_UUID_RE.test(params.node)
        ? params.node
        : ""
      : nodeOptions.some((n) => n.id === params.node)
        ? params.node
        : ""
  const tab = params.tab
  const isHostTab = tab === "host"
  const tabMechanisms = isHostTab ? HOST_MECHANISMS : ACTIVE_MECHANISMS
  const effectiveKind: DefenceMechanism | "" =
    params.kind && tabMechanisms.includes(params.kind) ? params.kind : ""
  const effectiveSource: DefenceSourceFilter = isHostTab ? "all" : params.source

  React.useEffect(() => {
    if (g.active.length > 0 && params.node && validNode === "") {
      set({ node: "" })
    }
  }, [g.active.length, params.node, validNode, set])
  const resetKey = `${realmScope ?? "all"}|${tab}|${params.q}|${effectiveKind}|${effectiveSource}|${validNode}|${params.sort}`
  const animateKey = `${realmScope ?? "all"}|${tab}|${effectiveKind}|${effectiveSource}|${validNode}|${params.sort}`
  const [prevResetKey, setPrevResetKey] = React.useState(resetKey)
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey)
    setPage(1)
  }

  const effectivePage = prevResetKey !== resetKey ? 1 : page
  const queryParams = {
    q: params.q,
    realm: realmScope,
    layer: tab,
    kind: effectiveKind,
    source: effectiveSource,
    node: validNode,
    sort: params.sort,
    page: effectivePage,
    pageSize,
  }
  const query = useDefenceProtections(queryParams, g.can.defenseRead)
  const refresh = useRefresh([defenceKeys.protections(queryParams)])
  const items = query.data?.items ?? []
  const openBinding =
    selectedId !== null
      ? (items.find((b) => b.id === selectedId) ?? (selectedSnapshot?.id === selectedId ? selectedSnapshot : null))
      : null
  const openUnresolvedNode = openBinding !== null && isUnresolvedNodeBinding(openBinding)
  const catchesQuery = useDefenceCatches(
    { realm: openBinding?.realmId, node: openBinding?.nodeId || undefined },
    g.can.defenseRead && openBinding !== null && !openUnresolvedNode,
  )
  const realmId = defaultDefenceRealmId(g)

  const loadedTotal = query.data?.total
  const loadedPages = loadedTotal !== undefined ? Math.max(1, Math.ceil(loadedTotal / pageSize)) : null
  if (loadedPages !== null && effectivePage > loadedPages) {
    setPage(loadedPages)
  }

  if (!g.can.defenseRead) {
    return (
      <Page>
        <PageHeader title="Protections" description="Active deception and containment rules across your fleet." />
        <RoleRequired title="Manager or Auditor role required">
          Viewing active protections requires the Manager, Auditor, or Admin role.
        </RoleRequired>
      </Page>
    )
  }

  const total = query.data?.total ?? 0
  const counts = query.data?.counts ?? { all: total, guardian: 0, cli: 0 }
  const layerCounts = query.data?.layerCounts
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const currentPage = Math.min(effectivePage, pages)
  const pager: Pager = {
    page: currentPage - 1,
    pages,
    size: pageSize,
    total,
    from: total ? (currentPage - 1) * pageSize + 1 : 0,
    to: Math.min(total, currentPage * pageSize),
    go: (p) => setPage(Math.max(1, Math.min(pages, p + 1))),
    setSize: (s) => {
      setPageSize(s)
      setPage(1)
    },
  }

  const hasActiveFilters =
    Boolean(params.q.trim()) ||
    Boolean(effectiveKind) ||
    (!isHostTab && effectiveSource !== "all") ||
    Boolean(validNode)
  const hasFilters = hasActiveFilters || Boolean(searchDraft.trim())
  const clearFilters = () => {
    cancelSearchTimer()
    setSearchDraft("")
    if (params.q !== "" || lastSentQRef.current !== null) {
      lastSentQRef.current = ""
      setLastSentQ("")
    }
    set({ q: "", kind: "", source: "all", node: "" })
    setPage(1)
  }
  const switchTab = (next: string) => {
    const nextTab: DefenceLayer = next === "host" ? "host" : "active"
    if (nextTab === tab) return
    clearSelected()
    setDeleteTarget(null)
    setPage(1)
    toPageTop()
    const nextMechanisms = nextTab === "host" ? HOST_MECHANISMS : ACTIVE_MECHANISMS
    const nextKind: DefenceMechanism | "" =
      params.kind && nextMechanisms.includes(params.kind) ? params.kind : ""
    set({
      tab: nextTab,
      kind: nextKind,
      source: nextTab === "host" ? "all" : params.source,
    })
  }
  const toggleCatchesSort = () => {
    set({ sort: params.sort === "catches_desc" ? "catches_asc" : "catches_desc" })
    setPage(1)
  }
  const canDeleteBinding = (b: ApiDefenceBinding) =>
    b.source === "guardian" &&
    b.managed &&
    g.can.defenseWrite &&
    g.canOperateRealm(b.realmId) &&
    (b.kind !== "redirect" || g.can.redirect)
  const realmNameOf = (id: string) => g.realms.find((r) => r.id === id)?.name ?? id

  const panel = (
    <DataPanel>
      <SearchRefreshToolbar
        searchValue={searchDraft}
        onSearchChange={handleSearchChange}
        onSearchKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            flushSearch(searchDraft)
          }
        }}
        searchPlaceholder={isHostTab ? "Binding ID, node or listener" : "Policy, binding ID, node or target"}
        searchLabel={isHostTab ? "Search host defence bindings" : "Search active defence policies"}
        hasFilters={hasFilters}
        onClearFilters={clearFilters}
        refresh={refresh}
        refreshLabel={isHostTab ? "Refresh host defence" : "Refresh active defence"}
      >
        {!isHostTab && (
          <Segmented
            label="Filter by source"
            value={effectiveSource}
            onValueChange={(source) => set({ source })}
            items={[
              { value: "all", label: "All", count: counts.all },
              { value: "guardian", label: "Guardian", count: counts.guardian },
              { value: "cli", label: "Node CLI", count: counts.cli },
            ]}
          />
        )}
        <NativeSelect
          size="sm"
          aria-label="Filter by mechanism"
          value={effectiveKind}
          onChange={(e) => set({ kind: e.target.value as DefenceMechanism | "" })}
        >
          <NativeSelectOption value="">All mechanisms</NativeSelectOption>
          {tabMechanisms.map((k) => (
            <NativeSelectOption key={k} value={k}>
              {MECH_LABEL[k]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          aria-label="Filter by node"
          value={validNode}
          onChange={(e) => set({ node: e.target.value })}
        >
          <NativeSelectOption value="">All nodes</NativeSelectOption>
          {nodeOptions.map((n) => (
            <NativeSelectOption key={n.id} value={n.id}>
              {n.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </SearchRefreshToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {query.error ? (
          <div className="p-4">
            <ReadError
              title={isHostTab ? "Could not load host defence bindings" : "Could not load active defence policies"}
              error={query.error}
              retry={query}
            />
          </div>
        ) : query.isPending ? (
          <Loading label={isHostTab ? "Loading host defence…" : "Loading active defence…"} shape="rows" lines={5} />
        ) : items.length === 0 && !hasActiveFilters ? (
          isHostTab ? (
            <EmptyState icon={<TerminalIcon />} title="No local host-defence bindings" className="py-12">
              Run <span className="font-mono text-foreground">conflux host-defense</span> on a node host to configure underlay listeners. Bindings are discovered automatically as read-only entries here.
            </EmptyState>
          ) : (
            <EmptyState icon={<ShieldAlertIcon />} title="No active defence policies" className="py-12">
              Add a tarpit, mirage, canary, redirect, or freeze-egress policy to start catching and slowing probes.
            </EmptyState>
          )
        ) : items.length === 0 ? (
          <NoMatch
            onClear={clearFilters}
            detail={narrowedBy(params.q, [
              !isHostTab && effectiveSource !== "all" && (effectiveSource === "cli" ? "Node CLI" : "Guardian"),
              effectiveKind && MECH_LABEL[effectiveKind],
              validNode && (nodeOptions.find((n) => n.id === validNode)?.name ?? validNode),
            ])}
          >
            {isHostTab
              ? "No host-defence bindings match these filters."
              : "No active-defence policies match these filters."}
          </NoMatch>
        ) : (
          <>
            <ul aria-label={isHostTab ? "Host defence bindings" : "Active defence policies"} className="divide-y md:hidden">
              {items.map((b) => {
                const deletable = canDeleteBinding(b)
                return (
                  <li key={b.id} className="flex items-center gap-2 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => selectBinding(b)}
                      className="flex min-h-11 min-w-0 flex-1 flex-col gap-1 text-left outline-none focus-visible:underline"
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium">
                          <span className="sr-only">Open </span>
                          {b.title}
                        </span>
                        <Badge variant="outline" className={toneBadge.muted}>
                          {MECH_LABEL[b.kind]}
                        </Badge>
                        {!isHostTab && (
                          <Badge variant="outline" className={toneBadge[b.source === "guardian" ? "ok" : "muted"]}>
                            {b.source === "guardian" ? "Guardian" : "Node CLI"}
                          </Badge>
                        )}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-muted-foreground">
                        <span>{b.nodeName}</span>
                        <span>·</span>
                        <span className="truncate">{b.target}</span>
                        <span>·</span>
                        <span className="tabular-nums">{plural(b.catches24h, "catch", "catches")}</span>
                      </span>
                    </button>
                    {deletable && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-lg"
                              className="size-11"
                              aria-label={`Delete ${b.title}`}
                              onClick={() => setDeleteTarget(b)}
                            />
                          }
                        >
                          <Trash2Icon />
                        </TooltipTrigger>
                        <TooltipContent>Delete protection</TooltipContent>
                      </Tooltip>
                    )}
                  </li>
                )
              })}
            </ul>
            <Table className="min-w-240 max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>{isHostTab ? "Binding" : "Policy"}</TableHead>
                  {!isHostTab && <TableHead className={tableHead}>Source</TableHead>}
                  <TableHead className={tableHead}>Node</TableHead>
                  <TableHead className={tableHead}>{isHostTab ? "Listen / Target" : "Target"}</TableHead>
                  <TableHead className={tableHead}>Status</TableHead>
                  <TableHead
                    className={cn(tableHead, "text-right")}
                    aria-sort={
                      params.sort === "catches_asc"
                        ? "ascending"
                        : params.sort === "catches_desc"
                          ? "descending"
                          : "none"
                    }
                  >
                    <button
                      type="button"
                      onClick={toggleCatchesSort}
                      className="inline-flex items-center gap-1 hover:text-foreground focus-visible:underline focus-visible:outline-none"
                    >
                      Catches (24h)
                      {params.sort === "catches_asc" ? (
                        <ArrowUpIcon aria-hidden className="size-3" />
                      ) : params.sort === "catches_desc" ? (
                        <ArrowDownIcon aria-hidden className="size-3" />
                      ) : null}
                    </button>
                  </TableHead>
                  <TableHead className={cn(tableHead, "text-right")}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${currentPage}|${pageSize}|${animateKey}`}>
                {items.map((b) => {
                  const deletable = canDeleteBinding(b)
                  const hasExpiry = b.notAfter !== null
                  return (
                    <TableRow key={b.id} {...rowOpenProps(() => selectBinding(b))}>
                      <TableCell className={tableCell}>
                        <div className="flex flex-wrap items-center gap-2">
                          <RowOpenButton name={b.title} onOpen={() => selectBinding(b)} className="font-medium">
                            {b.title}
                          </RowOpenButton>
                          <Badge variant="outline" className={toneBadge.muted}>
                            {MECH_LABEL[b.kind]}
                          </Badge>
                        </div>
                        {b.bindingId && (
                          <p className="font-mono text-xs text-muted-foreground">{b.bindingId}</p>
                        )}
                      </TableCell>
                      {!isHostTab && (
                        <TableCell className={tableCell}>
                          <Badge variant="outline" className={toneBadge[b.source === "guardian" ? "ok" : "muted"]}>
                            {b.source === "guardian" ? "Guardian" : "Node CLI"}
                          </Badge>
                        </TableCell>
                      )}
                      <TableCell className={tableCell}>
                        <div className="font-mono text-xs font-medium">{b.nodeName}</div>
                        <div className="text-xs text-muted-foreground">{realmNameOf(b.realmId)}</div>
                      </TableCell>
                      <TableCell className={cn(tableCell, "font-mono text-xs")}>{b.target}</TableCell>
                      <TableCell className={tableCell}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className={toneBadge[hasExpiry && b.status === "expiring" ? "warn" : "ok"]}>
                            {hasExpiry && b.status === "expiring" ? "Expiring" : "Active"}
                          </Badge>
                          {hasExpiry && (
                            <span className="text-xs text-muted-foreground">{b.ttlLabel}</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                        {b.catches24h}
                      </TableCell>
                      <TableCell className={cn(tableCell, "text-right")}>
                        {deletable ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`Delete ${b.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setDeleteTarget(b)
                                  }}
                                />
                              }
                            >
                              <Trash2Icon />
                            </TooltipTrigger>
                            <TooltipContent>Delete protection</TooltipContent>
                          </Tooltip>
                        ) : b.source === "cli" ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    selectBinding(b)
                                  }}
                                />
                              }
                            >
                              <TerminalIcon data-icon="inline-start" />
                              CLI
                            </TooltipTrigger>
                            <TooltipContent>View CLI inspect and remove commands</TooltipContent>
                          </Tooltip>
                        ) : (
                          <span className="text-xs text-muted-foreground">Read-only</span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>
          </>
        )}
      </div>

      {!query.error && !query.isPending && items.length > 0 && <DataPager pager={pager} />}
    </DataPanel>
  )

  const tabs = (
    <UnderlineTabs
      label="Defence layer"
      value={tab}
      onValueChange={switchTab}
      items={[
        { value: "active", label: "Active defence", count: layerCounts?.active },
        { value: "host", label: "Host defence", count: layerCounts?.host },
      ]}
    />
  )

  return (
    <Page className="flex-1">
      <PageHeader
        title="Protections"
        description="Replicated active-defence policies and node-local host-defence listeners."
        info={{
          label: "About defence layers",
          text: isHostTab ? (
            <>
              Node-local underlay listeners configured via <span className="font-mono">conflux host-defense</span> — read-only in Guardian and not replicated realm policies.
            </>
          ) : (
            <>
              Replicated overlay policies managed by Guardian or published via CLI (<span className="font-mono">conflux active-defense</span>, <span className="font-mono">canary</span>, <span className="font-mono">dns</span>).
            </>
          ),
        }}
        scope={<RealmScope place="page" />}
        below={tabs}
      >
        {g.can.defenseWrite && realmId && (
          <Button onClick={() => setAddOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            Add protection
          </Button>
        )}
      </PageHeader>

      <ProductPages product="defence" />

      {panel}

      {openBinding && (
        <ProtectionDetailSheet
          binding={openBinding}
          realmName={realmNameOf(openBinding.realmId)}
          catches={catchesQuery.data?.catches ?? []}
          catchesPending={catchesQuery.isPending}
          catchesFetching={catchesQuery.isFetching}
          catchesError={catchesQuery.error}
          onRetryCatches={() => void catchesQuery.refetch()}
          onExtended={(policy) => {
            const ttl = computeBindingTtl(policy.notAfter, policy.createdAt, getNow())
            setSelectedSnapshot((prev) =>
              prev && prev.id === policy.id
                ? {
                    ...prev,
                    notAfter: policy.notAfter,
                    status: ttl.status,
                    ttlLabel: ttl.ttlLabel,
                    ttlPct: ttl.ttlPct,
                  }
                : prev,
            )
          }}
          canDelete={canDeleteBinding(openBinding)}
          onDelete={() => setDeleteTarget(openBinding)}
          onClose={clearSelected}
        />
      )}

      {deleteTarget && (
        <DeleteProtectionDialog
          binding={deleteTarget}
          onDeleted={() => {
            if (selectedId === deleteTarget.id) clearSelected()
            setDeleteTarget(null)
          }}
          onClose={() => setDeleteTarget(null)}
        />
      )}

      {addOpen && realmId && (
        <AddProtectionDialog open={addOpen} defaultRealmId={realmId} onClose={() => setAddOpen(false)} />
      )}
    </Page>
  )
}

function DeleteProtectionDialog({
  binding,
  onDeleted,
  onClose,
}: {
  binding: ApiDefenceBinding
  onDeleted: () => void
  onClose: () => void
}) {
  const g = useConsole()
  const remove = useDeletePolicy(binding.realmId)
  const [error, setError] = React.useState("")

  async function onConfirm() {
    setError("")
    try {
      await remove.mutateAsync(binding.id)
      g.flash(`Deleted ${binding.title}.`)
      onDeleted()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete protection.")
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete protection</DialogTitle>
          <DialogDescription>
            This stops and removes <span className="font-medium text-foreground">{binding.title}</span> from{" "}
            <span className="font-mono text-foreground">{binding.nodeName}</span> immediately.
          </DialogDescription>
        </DialogHeader>
        {error && <ProblemText>{error}</ProblemText>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => void onConfirm()}
            disabled={remove.isPending}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
          >
            {remove.isPending ? "Deleting…" : "Delete protection"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ProtectionDetailSheet({
  binding,
  realmName,
  catches,
  catchesPending,
  catchesFetching,
  catchesError,
  onRetryCatches,
  onExtended,
  canDelete,
  onDelete,
  onClose,
}: {
  binding: ApiDefenceBinding
  realmName: string
  catches: ApiDefenceCatch[]
  catchesPending: boolean
  catchesFetching: boolean
  catchesError: Error | null
  onRetryCatches: () => void
  onExtended: (policy: ApiPolicy) => void
  canDelete: boolean
  onDelete: () => void
  onClose: () => void
}) {
  const g = useConsole()
  const extend = useExtendPolicy(binding.realmId)
  const [extendError, setExtendError] = React.useState("")
  const [prevCatchesError, setPrevCatchesError] = React.useState<{ bindingId: string; error: Error } | null>(null)
  if (catchesError && (prevCatchesError?.bindingId !== binding.id || prevCatchesError.error !== catchesError)) {
    setPrevCatchesError({ bindingId: binding.id, error: catchesError })
  } else if (!catchesFetching && !catchesError && prevCatchesError !== null) {
    setPrevCatchesError(null)
  }
  const displayedCatchesError =
    catchesError ?? (catchesFetching && prevCatchesError?.bindingId === binding.id ? prevCatchesError.error : null)
  const isCli = binding.source === "cli"
  const isOverlayCli = isCli && binding.cliScope === "overlay"
  const isRealmWide = isRealmWideBinding(binding)
  const isUnresolvedNode = isUnresolvedNodeBinding(binding)
  const inspectCmd = binding.cliInspectCmd ?? "conflux host-defense"
  const removeCmd =
    binding.cliRemoveCmd ??
    (!isOverlayCli && binding.bindingId && SAFE_BINDING_ID.test(binding.bindingId)
      ? `conflux host-defense -remove ${binding.bindingId}`
      : null)
  const hasExpiry = binding.notAfter !== null
  const canExtend = canDelete && !isCli && hasExpiry

  async function onExtend() {
    if (!binding.notAfter) return
    setExtendError("")
    const parsed = Date.parse(binding.notAfter)
    if (!Number.isFinite(parsed)) {
      setExtendError("Current expiry timestamp is invalid.")
      return
    }
    try {
      const next = new Date(Math.max(getNow(), parsed) + 3_600_000).toISOString()
      const updated = await extend.mutateAsync({ policyId: binding.id, notAfter: next })
      onExtended(updated)
      g.flash(`Extended ${binding.title} by 1 hour.`)
    } catch (err) {
      setExtendError(err instanceof Error ? err.message : "Could not extend protection.")
    }
  }

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span>{binding.title}</span>
            <Badge variant="outline" className={toneBadge.muted}>
              {MECH_LABEL[binding.kind]}
            </Badge>
            <Badge variant="outline" className={toneBadge[binding.layer === "host" ? "muted" : "ok"]}>
              {binding.layer === "host" ? "Local host defence" : "Active defence policy"}
            </Badge>
            {!isCli && (
              <Badge variant="outline" className={toneBadge.ok}>
                Guardian
              </Badge>
            )}
            {isCli && (
              <Badge variant="outline" className={toneBadge.muted}>
                Node CLI
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription>
            <span className="font-mono">{binding.nodeName}</span> · {realmName} · {plural(binding.catches24h, "catch", "catches")} (24 h)
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-6">
          <dl className="grid grid-cols-1 gap-x-4 gap-y-3 border bg-muted/20 p-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Layer</dt>
              <dd className="mt-0.5 font-medium">
                {binding.layer === "host" ? "Local host defence" : "Active defence policy"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Status</dt>
              <dd className="mt-0.5 flex items-center gap-2">
                <Badge variant="outline" className={toneBadge[hasExpiry && binding.status === "expiring" ? "warn" : "ok"]}>
                  {hasExpiry && binding.status === "expiring" ? "Expiring" : "Active"}
                </Badge>
                {hasExpiry && <span className="text-muted-foreground">{binding.ttlLabel}</span>}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Target</dt>
              <dd className="mt-0.5 font-mono">{binding.target}</dd>
            </div>
            {binding.lastSeenAt && (
              <div>
                <dt className="text-muted-foreground">Last hit seen</dt>
                <dd className="mt-0.5 tabular-nums">{ftime(binding.lastSeenAt)}</dd>
              </div>
            )}
            {binding.config.map((item) => (
              <div key={item.k} className="min-w-0">
                <dt className="text-muted-foreground">{item.k}</dt>
                <dd className="mt-0.5 truncate font-mono">{item.v}</dd>
              </div>
            ))}
          </dl>

          {isCli && (
            <div className="flex flex-col gap-2.5 border p-3">
              <p className="text-xs/relaxed text-muted-foreground">
                {isOverlayCli ? (
                  <>
                    This active-defence policy was published directly on the overlay via CLI and is read-only in Guardian.
                    Run these commands with a control credential to inspect or remove it.
                  </>
                ) : (
                  <>
                    This binding is configured directly on the node host via CLI and is read-only in Guardian. Run these commands on{" "}
                    <span className="font-mono text-foreground">{binding.nodeName}</span> to inspect or remove it.
                  </>
                )}
              </p>
              <div className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {isOverlayCli ? "Inspect policy" : "Inspect bindings"}
                </span>
                <div className="relative">
                  <CodeBlock lines={[inspectCmd]} className="pr-10 text-xs" />
                  <CopyButton value={inspectCmd} label="Copy inspect command" className="absolute top-1.5 right-1.5 dark" />
                </div>
              </div>
              {removeCmd && (
                <div className="space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    {isOverlayCli ? "Delete policy" : "Remove binding"}
                  </span>
                  <div className="relative">
                    <CodeBlock lines={[removeCmd]} className="pr-10 text-xs" />
                    <CopyButton value={removeCmd} label="Copy remove command" className="absolute top-1.5 right-1.5 dark" />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {isRealmWide ? "Recent catches in realm" : "Recent catches on node"}
              {!isUnresolvedNode && !catchesPending && !displayedCatchesError ? ` (${catches.length})` : ""}
            </h3>
            {isUnresolvedNode ? (
              <p className="border bg-muted/20 p-3 text-xs text-muted-foreground">
                Node is no longer active; per-node catches are unavailable.
              </p>
            ) : displayedCatchesError ? (
              <ReadError
                title="Could not load catches"
                error={displayedCatchesError}
                retry={{ refetch: onRetryCatches, isFetching: catchesFetching }}
              />
            ) : catchesPending ? (
              <Loading label="Loading catches…" shape="rows" lines={2} />
            ) : catches.length === 0 ? (
              <p className="border bg-muted/20 p-3 text-xs text-muted-foreground">
                {isRealmWide
                  ? "No recent probe catches recorded in this realm in the last 24 hours."
                  : "No recent probe catches recorded for this node in the last 24 hours."}
              </p>
            ) : (
              catches.map((c) => (
                <div key={c.id} className="space-y-1 border p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className={toneBadge[riskTone[c.severity]]}>
                        <span className="capitalize">{c.severity}</span>
                      </Badge>
                      <span className="text-muted-foreground">{MECH_LABEL[c.mechanism]}</span>
                    </div>
                    <span className="text-muted-foreground tabular-nums">{ftime(c.at)}</span>
                  </div>
                  <p className="text-sm font-medium">{c.summary}</p>
                  <p className="font-mono text-muted-foreground">
                    {c.sourceAddr} → {c.dst} · {c.actionTaken}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>

        {canDelete && (
          <SheetFooter className="flex-col gap-2 border-t pt-3">
            {extendError && <ProblemText>{extendError}</ProblemText>}
            <div className="flex w-full justify-end gap-2">
              {canExtend && (
                <Button
                  variant="outline"
                  onClick={() => void onExtend()}
                  disabled={extend.isPending}
                  focusableWhenDisabled
                  className="data-disabled:opacity-50"
                >
                  {extend.isPending ? "Extending…" : "Extend +1h"}
                </Button>
              )}
              <Button variant="destructive" onClick={onDelete}>
                <Trash2Icon data-icon="inline-start" />
                Delete protection
              </Button>
            </div>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}

/**
 * Full list of defence sensor nodes showing what each node is doing, its
 * active config (including live CLI host-defence bindings), and catches.
 */
export function DefenceNodesView() {
  return (
    <RequireCapability capability="defense">
      <RequireCredential>
        <DefenceNodesInner />
      </RequireCredential>
    </RequireCapability>
  )
}

function groupNodeBindings(
  nodeBindings: ApiDefenceBinding[],
): { key: string; kind: DefenceMechanism; source: ApiDefenceBinding["source"]; count: number }[] {
  const groups = new Map<
    string,
    { key: string; kind: DefenceMechanism; source: ApiDefenceBinding["source"]; count: number }
  >()
  for (const b of nodeBindings) {
    const key = `${b.kind}:${b.source}`
    const weight = b.cliBindingCount && b.cliBindingCount > 0 ? b.cliBindingCount : 1
    const existing = groups.get(key)
    if (existing) {
      existing.count += weight
    } else {
      groups.set(key, { key, kind: b.kind, source: b.source, count: weight })
    }
  }
  return [...groups.values()]
}

function DefenceNodesInner() {
  const g = useConsole()
  const [params, set, scope] = useScopedParams(parseDefenceNodesParams, defenceNodesHref)
  const overview = useDefenceOverview(g.can.defenseRead)
  const realmId = defaultDefenceRealmId(g)

  const realmFilter = scope !== ALL_REALMS ? scope : undefined
  const bindings = overview.data?.bindings ?? []
  const catches = overview.data?.catches ?? []
  const catchesByNode = overview.data?.catchesByNode24h ?? {}
  const hostDefenseByNode = overview.data?.hostDefenseByNode ?? {}
  const sensors = defenceNodesOf(g.active.map(g.nodeView)).filter(
    (n) => !realmFilter || n.realm === realmFilter,
  )
  const q = params.q.trim().toLowerCase()
  const filteredSensors = sensors.filter((n) => {
    const silent = g.telemetryOf(n).silent
    if (params.status === "reporting" && silent) return false
    if (params.status === "silent" && !silent) return false
    if (q && ![n.name, n.realmName].join(" ").toLowerCase().includes(q)) return false
    return true
  })

  const hasFilters = Boolean(params.q.trim()) || params.status !== "all"
  const clearFilters = () => set({ q: "", status: "all" })
  const { pageRows, pager } = usePager(filteredSensors, 20, `${realmFilter ?? "all"}|${params.q.trim()}|${params.status}`)
  const refresh = useRefresh([defenceKeys.overview])

  if (!g.can.defenseRead) {
    return (
      <Page>
        <PageHeader title="Defence nodes" description="Deployed sensors, active bindings, and catches." />
        <RoleRequired title="Manager or Auditor role required">
          Viewing defence nodes requires the Manager, Auditor, or Admin role.
        </RoleRequired>
      </Page>
    )
  }

  return (
    <Page className="flex-1">
      <PageHeader
        title="Defence nodes"
        description="Inspect what each defence node is doing, its active configuration, and what it has caught."
        scope={<RealmScope place="page" />}
      >
        {g.can.defenseWrite && realmId && (
          <Button onClick={() => g.openModal({ kind: "commission-defence", realmId })}>
            <PlusIcon data-icon="inline-start" />
            Commission defence node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="defence" />

      <DataPanel>
        <SearchRefreshToolbar
          searchValue={params.q}
          onSearchChange={(q) => set({ q })}
          searchPlaceholder="Node name or realm"
          searchLabel="Search defence nodes"
          hasFilters={hasFilters}
          onClearFilters={clearFilters}
          refresh={refresh}
          refreshLabel="Refresh defence nodes"
        >
          <Segmented
            label="Filter by telemetry status"
            value={params.status}
            onValueChange={(status) => set({ status })}
            items={[
              { value: "all", label: "All", count: sensors.length },
              {
                value: "reporting",
                label: "Reporting",
                count: sensors.filter((n) => !g.telemetryOf(n).silent).length,
              },
              {
                value: "silent",
                label: "Silent",
                count: sensors.filter((n) => g.telemetryOf(n).silent).length,
              },
            ]}
          />
        </SearchRefreshToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
          {sensors.length === 0 ? (
            <EmptyState icon={<ShieldAlertIcon />} title="No defence nodes commissioned" className="py-12">
              Commission a defence node to deploy host-defence monitoring, tarpits, mirages, and canaries.
            </EmptyState>
          ) : filteredSensors.length === 0 ? (
            <NoMatch
              onClear={clearFilters}
              detail={narrowedBy(params.q, [params.status !== "all" && params.status])}
            >
              No defence nodes match these filters.
            </NoMatch>
          ) : (
            <>
              <ul aria-label="Defence nodes" className="divide-y md:hidden">
                {pageRows.map((n) => {
                  const nodeBindings = bindings.filter((b) => b.nodeId === n.id)
                  const liveCli = hostDefenseByNode[n.id]?.bindings ?? 0
                  const nodeCatchCount = catchesByNode[n.id] ?? catches.filter((c) => c.nodeId === n.id).length
                  const silent = g.telemetryOf(n).silent
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => g.openNode(n.id, "defence")}
                        className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                      >
                        <StatusDot tone={silent ? "muted" : "ok"} className="size-2 shrink-0" />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block truncate font-mono text-sm font-medium">
                            <span className="sr-only">Open </span>
                            {n.name}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {n.realmName} ·{" "}
                            {nodeBindings.length
                              ? [...new Set(nodeBindings.map((b) => MECH_LABEL[b.kind]))].join(", ")
                              : liveCli > 0
                                ? `${plural(liveCli, "CLI binding")} live`
                                : "Standby"}
                          </span>
                        </span>
                        <Badge variant="outline" className={cn("shrink-0 tabular-nums", toneBadge[nodeCatchCount ? "warn" : "muted"])}>
                          {plural(nodeCatchCount, "catch", "catches")}
                        </Badge>
                        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  )
                })}
              </ul>
              <Table className="min-w-200 max-md:hidden">
                <TableHeader>
                  <TableRow className={tableHeadRow}>
                    <TableHead className={tableHead}>Node</TableHead>
                    <TableHead className={tableHead}>Realm</TableHead>
                    <TableHead className={tableHead}>What it is doing</TableHead>
                    <TableHead className={tableHead}>Status</TableHead>
                    <TableHead className={cn(tableHead, "text-right")}>Caught (24 h)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableRows animateKey={`${pager.page}|${pager.size}|${params.status}`}>
                  {pageRows.map((n) => {
                    const nodeBindings = bindings.filter((b) => b.nodeId === n.id)
                    const liveCli = hostDefenseByNode[n.id]?.bindings ?? 0
                    const nodeCatchCount = catchesByNode[n.id] ?? catches.filter((c) => c.nodeId === n.id).length
                    const silent = g.telemetryOf(n).silent
                    const open = rowOpenProps(() => g.openNode(n.id, "defence"))
                    return (
                      <TableRow
                        key={n.id}
                        {...open}
                        className={cn(open.className, "hover:bg-muted/50")}
                      >
                        <TableCell className={tableCell}>
                          <RowOpenButton name={n.name} onOpen={() => g.openNode(n.id, "defence")} className="font-mono font-medium">
                            {n.name}
                          </RowOpenButton>
                        </TableCell>
                        <TableCell className={tableCell}>{n.realmName}</TableCell>
                        <TableCell className={tableCell}>
                          {nodeBindings.length || liveCli > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {groupNodeBindings(nodeBindings).map((gItem) => (
                                <Badge key={gItem.key} variant="outline" className={toneBadge.muted}>
                                  {MECH_LABEL[gItem.kind]}
                                  {gItem.source === "cli" ? " · CLI" : ""}
                                  {gItem.count > 1 && <span className="tabular-nums"> ×{gItem.count}</span>}
                                </Badge>
                              ))}
                              {liveCli > 0 && !nodeBindings.some((b) => b.source === "cli" && b.layer === "host") && (
                                <Badge variant="outline" className={toneBadge.muted}>
                                  {plural(liveCli, "CLI binding")}
                                </Badge>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">Standby · host defence ready</span>
                          )}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <StatusDot tone={silent ? "muted" : "ok"} className="size-2" />
                            {silent ? "Silent" : "Reporting"}
                          </span>
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                          {nodeCatchCount}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableRows>
              </Table>
            </>
          )}
        </div>
        {filteredSensors.length > 0 && <DataPager pager={pager} />}
      </DataPanel>
    </Page>
  )
}

type ProtectionKind = "tarpit" | "mirage" | "canary" | "freeze-egress" | "redirect"

function AddProtectionDialog({
  open,
  defaultRealmId,
  onClose,
}: {
  open: boolean
  defaultRealmId: string
  onClose: () => void
}) {
  const g = useConsole()
  const realms = g.realms.filter((r) => g.canOperateRealm(r.id))
  const [realmId, setRealmId] = React.useState(defaultRealmId)
  const [kind, setKind] = React.useState<ProtectionKind>("tarpit")
  const [targetNodeId, setTargetNodeId] = React.useState("")
  const [honeypotNodeId, setHoneypotNodeId] = React.useState("")
  const [honeypotPort, setHoneypotPort] = React.useState("2222")
  const [dstPrefix, setDstPrefix] = React.useState("")
  const [port, setPort] = React.useState("")
  const [detail, setDetail] = React.useState("")
  const [duration, setDuration] = React.useState("permanent")
  const [error, setError] = React.useState("")

  const closeDialog = () => {
    setDuration("permanent")
    setError("")
    onClose()
  }

  const create = useCreatePolicy(realmId)
  const selectedRealm = realms.find((r) => r.id === realmId)
  const realmCidr = selectedRealm?.cidr ?? ""
  const realmNodes = g.active.filter((n) => n.realm === realmId && !n.observer && n.defense)
  const effectiveNodeId = kind === "canary" ? targetNodeId : targetNodeId || realmNodes[0]?.id || ""
  const honeypotOptions = realmNodes.filter((n) => n.id !== effectiveNodeId)
  const effectiveHoneypotId = honeypotOptions.some((n) => n.id === honeypotNodeId)
    ? honeypotNodeId
    : (honeypotOptions[0]?.id ?? "")

  const allowedKinds: ProtectionKind[] = g.can.redirect
    ? ["tarpit", "mirage", "canary", "freeze-egress", "redirect"]
    : ["tarpit", "mirage", "canary", "freeze-egress"]

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    const value = detail.trim()
    const prefix = dstPrefix.trim()
    const parsedPort = port.trim() ? Number(port.trim()) : 0
    const parsedHpPort = Number(honeypotPort.trim())

    if (kind !== "canary" && realmNodes.length === 0) {
      return setError("Commission a node with the defence capability in this realm first.")
    }
    if (kind !== "canary" && !effectiveNodeId) {
      return setError("Select a target node for this protection.")
    }
    if (kind === "tarpit") {
      if (prefix && !isValidCidr(prefix)) return setError("Enter a valid destination CIDR prefix.")
      if (port.trim() && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535)) {
        return setError("Port must be between 1 and 65535.")
      }
      if (value && utf8Bytes(value) > 256) return setError("Tarpit banner must be at most 256 bytes of UTF-8.")
    }
    if (kind === "freeze-egress" && value && utf8Bytes(value) > 256) {
      return setError("Freeze reason must be at most 256 bytes of UTF-8.")
    }
    if (kind === "mirage") {
      if (!value || !isValidCidr(value)) return setError("Enter an explicit decoy CIDR prefix (e.g. 10.20.0.240/28).")
    }
    if (kind === "canary") {
      if (!value || !isValidCidr(value)) return setError("Enter an explicit decoy CIDR prefix (e.g. 10.20.0.250/32).")
      if (port.trim() && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535)) {
        return setError("Port must be between 1 and 65535.")
      }
    }
    if (kind === "redirect") {
      if (!effectiveHoneypotId) return setError("Select a separate honeypot node in this realm.")
      if (effectiveHoneypotId === effectiveNodeId) return setError("Honeypot node must differ from the target node.")
      if (!Number.isInteger(parsedHpPort) || parsedHpPort < 1 || parsedHpPort > 65_535) {
        return setError("Honeypot port must be between 1 and 65535.")
      }
      if (prefix && !isValidCidr(prefix)) return setError("Enter a valid destination CIDR prefix.")
      if (port.trim() && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535)) {
        return setError("Port must be between 1 and 65535.")
      }
    }

    const ruleId = `${kind.replace(/[^a-z]/g, "")}-${getNow().toString(36).slice(-6)}`
    const spec: Record<string, unknown> =
      kind === "tarpit"
        ? {
            id: ruleId,
            dstPrefix: prefix || realmCidr,
            portMin: parsedPort || 22,
            portMax: parsedPort || 22,
            windowSize: 16,
            trickleIntervalMs: 2500,
            banner: value || "SSH-2.0-OpenSSH_8.9",
          }
        : kind === "mirage"
          ? { id: ruleId, prefixes: [value] }
          : kind === "freeze-egress"
            ? {
                id: ruleId,
                reason: value || "Contained via Defence console",
                sendIcmp: false,
                allowPrefixes: [],
              }
            : kind === "redirect"
              ? {
                  id: ruleId,
                  honeypotNodeId: effectiveHoneypotId,
                  honeypotPort: parsedHpPort,
                  dstPrefix: prefix,
                  proto: 6,
                  portMin: parsedPort,
                  portMax: parsedPort,
                }
              : {
                  rules: [
                    {
                      id: ruleId,
                      dstPrefix: value,
                      proto: 6,
                      portMin: parsedPort || 445,
                      portMax: parsedPort || 445,
                      action: "banner",
                      banner: "SMB decoy",
                      autoQuarantine: true,
                      autoQuarantineTtlSec: 1800,
                    },
                  ],
                }
    const label = MECH_LABEL[kind]
    const policyName =
      kind === "redirect"
        ? `${label} → ${honeypotOptions.find((n) => n.id === effectiveHoneypotId)?.name ?? "honeypot"}`
        : value
          ? `${label} — ${value.slice(0, 48)}`
          : `${label} protection`
    const notAfter =
      duration === "permanent"
        ? null
        : new Date(getNow() + Number(duration) * 60_000).toISOString()
    try {
      await create.mutateAsync({
        kind,
        name: policyName,
        targetNodeId: effectiveNodeId || undefined,
        notAfter,
        spec,
      })
      g.flash(`${label} protection added.`)
      closeDialog()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add protection.")
    }
  }

  const detailLabel =
    kind === "tarpit"
      ? "Banner text"
      : kind === "mirage"
        ? "Decoy CIDR prefix"
        : kind === "freeze-egress"
          ? "Reason"
          : "Decoy CIDR prefix"

  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add active protection</DialogTitle>
          <DialogDescription>
            Active until deleted by default. Optionally set a duration to expire automatically.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="dp-realm">Realm</FieldLabel>
            <NativeSelect
              id="dp-realm"
              value={realmId}
              onChange={(e) => {
                setRealmId(e.target.value)
                setTargetNodeId("")
                setHoneypotNodeId("")
                setError("")
              }}
              className="w-full"
            >
              {realms.map((r) => (
                <NativeSelectOption key={r.id} value={r.id}>
                  {g.realmLabel(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="dp-kind">Mechanism</FieldLabel>
            <NativeSelect
              id="dp-kind"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as ProtectionKind)
                setDetail("")
                setError("")
              }}
              className="w-full"
            >
              {allowedKinds.map((k) => (
                <NativeSelectOption key={k} value={k}>
                  {MECH_LABEL[k]} — {MECH_DESC[k]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="dp-node">
              {kind === "canary" ? "Target node (optional)" : "Target node"}
            </FieldLabel>
            <NativeSelect
              id="dp-node"
              value={effectiveNodeId}
              onChange={(e) => {
                setTargetNodeId(e.target.value)
                setError("")
              }}
              className="w-full"
            >
              {kind === "canary" ? (
                <NativeSelectOption value="">All nodes in realm</NativeSelectOption>
              ) : realmNodes.length === 0 ? (
                <NativeSelectOption value="">No defence nodes in this realm</NativeSelectOption>
              ) : null}
              {realmNodes.map((n) => (
                <NativeSelectOption key={n.id} value={n.id}>
                  {n.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {kind === "redirect" ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="dp-honeypot">Honeypot node</FieldLabel>
                  <NativeSelect
                    id="dp-honeypot"
                    value={effectiveHoneypotId}
                    onChange={(e) => {
                      setHoneypotNodeId(e.target.value)
                      setError("")
                    }}
                    className="w-full"
                  >
                    {honeypotOptions.length === 0 ? (
                      <NativeSelectOption value="">No other defence node in realm</NativeSelectOption>
                    ) : (
                      honeypotOptions.map((n) => (
                        <NativeSelectOption key={n.id} value={n.id}>
                          {n.name}
                        </NativeSelectOption>
                      ))
                    )}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="dp-hp-port">Honeypot port</FieldLabel>
                  <Input
                    id="dp-hp-port"
                    className="font-mono"
                    inputMode="numeric"
                    value={honeypotPort}
                    onChange={(e) => {
                      setHoneypotPort(e.target.value)
                      setError("")
                    }}
                    placeholder="2222"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="dp-prefix">Destination CIDR (optional)</FieldLabel>
                  <Input
                    id="dp-prefix"
                    className="font-mono"
                    value={dstPrefix}
                    onChange={(e) => {
                      setDstPrefix(e.target.value)
                      setError("")
                    }}
                    placeholder={realmCidr || "Any"}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="dp-port">Match port (optional)</FieldLabel>
                  <Input
                    id="dp-port"
                    className="font-mono"
                    inputMode="numeric"
                    value={port}
                    onChange={(e) => {
                      setPort(e.target.value)
                      setError("")
                    }}
                    placeholder="Any"
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              {(kind === "tarpit" || kind === "canary") && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {kind === "tarpit" && (
                    <Field>
                      <FieldLabel htmlFor="dp-prefix">Target CIDR (optional)</FieldLabel>
                      <Input
                        id="dp-prefix"
                        className="font-mono"
                        value={dstPrefix}
                        onChange={(e) => {
                          setDstPrefix(e.target.value)
                          setError("")
                        }}
                        placeholder={realmCidr}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor="dp-port">Port (optional)</FieldLabel>
                    <Input
                      id="dp-port"
                      className="font-mono"
                      inputMode="numeric"
                      value={port}
                      onChange={(e) => {
                        setPort(e.target.value)
                        setError("")
                      }}
                      placeholder={kind === "tarpit" ? "22" : "445"}
                    />
                  </Field>
                </div>
              )}
              <Field>
                <FieldLabel htmlFor="dp-detail">{detailLabel}</FieldLabel>
                <Input
                  id="dp-detail"
                  className="font-mono"
                  value={detail}
                  onChange={(e) => {
                    setDetail(e.target.value)
                    setError("")
                  }}
                  placeholder={
                    kind === "tarpit"
                      ? "SSH-2.0-OpenSSH_8.9"
                      : kind === "mirage"
                        ? "10.20.0.240/28"
                        : kind === "canary"
                          ? "10.20.0.250/32"
                          : "Investigating anomalous egress"
                  }
                />
              </Field>
            </>
          )}
          <Field>
            <FieldLabel htmlFor="dp-duration">Duration</FieldLabel>
            <NativeSelect
              id="dp-duration"
              value={duration}
              onChange={(e) => {
                setDuration(e.target.value)
                setError("")
              }}
              className="w-full"
            >
              <NativeSelectOption value="permanent">Permanent (until deleted)</NativeSelectOption>
              <NativeSelectOption value="60">1 hour</NativeSelectOption>
              <NativeSelectOption value="240">4 hours</NativeSelectOption>
              <NativeSelectOption value="1440">24 hours</NativeSelectOption>
              <NativeSelectOption value="10080">7 days</NativeSelectOption>
              <NativeSelectOption value="43200">30 days</NativeSelectOption>
            </NativeSelect>
          </Field>
          {error && <ProblemText>{error}</ProblemText>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeDialog}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Adding…" : "Add protection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
