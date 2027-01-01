"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderOpenIcon,
  KeyRoundIcon,
  PlugIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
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
import { CopyButton } from "@/components/console/copy-button"
import { ConnectS3Sheet, s3ExplorerHref } from "@/components/console/data/connect-s3-sheet"
import { ConnectNodeS3Dialog } from "@/components/console/data/connect-node-s3-dialog"
import { DataFreezeWizard } from "@/components/console/data/wizards"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { FormField, ProblemText, type FieldProblem, problemOf } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { InlineEdit } from "@/components/console/inline-edit"
import { PendingButton } from "@/components/console/pending-button"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { SeriesChart } from "@/components/console/node-telemetry/charts"
import {
  dataPanel,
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
  UnderlineTabs,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError } from "@/components/console/states"
import { ActiveFreezesPanel, CopyCodeBlock, dataRealmLabel, LiftFreezeDialog } from "@/components/console/views/data-shared"
import { ProductPages } from "@/components/product-pages"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
import {
  dataKeys,
  useDataCluster,
  useRealmsDataBuckets,
  useRealmsDataFreezes,
} from "@/hooks/use-data"
import {
  closeS3SessionKeepalive,
  useClearNodeS3Credentials,
  useSaveNodeS3Credentials,
} from "@/hooks/use-data-s3"
import { useRefresh } from "@/hooks/use-refresh"
import { useNodeHistory, type HistoryRange } from "@/hooks/use-node-metrics"
import { useSetNodeStorage } from "@/hooks/use-nodes"
import {
  cliS3Export,
  cliS3Rotate,
  cliScrubDataNode,
  cliStartS3GatewayLines,
  cliWatchDataNode,
  formatBytes,
  resolveS3Endpoint,
  type ApiDataClusterNode,
  type ApiDataFreeze,
} from "@/lib/guardian/data"
import { ftime, plural, short } from "@/lib/guardian/format"
import { rsProfileForEligibleCount, type RsProfile } from "@/lib/guardian/residency"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
})
const hrefOf = (p: { realm: string }) =>
  p.realm && p.realm !== ALL_REALMS ? `/data?realm=${encodeURIComponent(p.realm)}` : "/data"

type ClusterHealth = "bad" | "warn" | "ok"
type ClusterRiskFilter = "all" | "at-risk" | "healthy"
type LivenessFilter = "all" | "online" | "offline"

interface ZoneCount {
  zone: string
  count: number
}

interface ClusterSummary {
  realmId: string
  name: string
  nodes: ApiDataClusterNode[]
  nodeCount: number
  onlineCount: number
  offlineCount: number
  unknownCount: number
  zones: ZoneCount[]
  rsProfile: RsProfile | null
  storedBytes: number | null
  maxBytes: number | null
  hasUnlimitedQuota: boolean
  activeFreezes: number
  health: ClusterHealth
  healthLabel: string
  reason: string | null
}

const HEALTH_RANK: Record<ClusterHealth, number> = { bad: 0, warn: 1, ok: 2 }

function sumOptional(values: readonly (number | null | undefined)[]): number | null {
  let seen = false
  let total = 0
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) {
      seen = true
      total += v
    }
  }
  return seen ? total : null
}

function zoneCountsOf(nodes: readonly ApiDataClusterNode[]): ZoneCount[] {
  const counts = new Map<string, number>()
  for (const n of nodes) {
    const z = n.dataZone?.trim() || "unassigned"
    counts.set(z, (counts.get(z) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([zone, count]) => ({ zone, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.zone.localeCompare(b.zone)))
}

function evaluateClusterHealth(
  nodeCount: number,
  onlineCount: number,
  offlineCount: number,
  zoneCount: number,
  activeFreezes: number
): { health: ClusterHealth; healthLabel: string; reason: string | null } {
  if (nodeCount > 0 && onlineCount === 0 && offlineCount > 0) {
    return { health: "bad", healthLabel: "Offline", reason: "No storage nodes online" }
  }
  if (nodeCount === 1) {
    return { health: "bad", healthLabel: "At risk", reason: "Single node · zero failure tolerance" }
  }
  if (offlineCount > 0) {
    return { health: "warn", healthLabel: "Attention", reason: `${plural(offlineCount, "node")} offline` }
  }
  if (zoneCount === 1 && nodeCount >= 2) {
    return { health: "warn", healthLabel: "Attention", reason: "Single zone" }
  }
  if (activeFreezes > 0) {
    return { health: "warn", healthLabel: "Attention", reason: `${plural(activeFreezes, "active freeze")}` }
  }
  return { health: "ok", healthLabel: "Healthy", reason: null }
}

function buildClusterSummaries(
  nodes: readonly ApiDataClusterNode[],
  freezes: readonly ApiDataFreeze[],
  realmLabel: (id: string) => string
): ClusterSummary[] {
  const byRealm = new Map<string, ApiDataClusterNode[]>()
  for (const n of nodes) {
    const cur = byRealm.get(n.realmId)
    if (cur) cur.push(n)
    else byRealm.set(n.realmId, [n])
  }
  const freezeCountByRealm = new Map<string, number>()
  for (const f of freezes) {
    freezeCountByRealm.set(f.realmId, (freezeCountByRealm.get(f.realmId) ?? 0) + 1)
  }
  const out: ClusterSummary[] = []
  for (const [realmId, group] of byRealm.entries()) {
    const onlineCount = group.filter((n) => n.online === true).length
    const offlineCount = group.filter((n) => n.online === false).length
    const unknownCount = group.length - onlineCount - offlineCount
    const zones = zoneCountsOf(group)
    const activeFreezes = freezeCountByRealm.get(realmId) ?? 0
    const { health, healthLabel, reason } = evaluateClusterHealth(
      group.length,
      onlineCount,
      offlineCount,
      zones.length,
      activeFreezes
    )
    out.push({
      realmId,
      name: realmLabel(realmId),
      nodes: group,
      nodeCount: group.length,
      onlineCount,
      offlineCount,
      unknownCount,
      zones,
      rsProfile: rsProfileForEligibleCount(group.length),
      storedBytes: sumOptional(group.map((n) => n.storedBytes)),
      maxBytes: sumOptional(group.map((n) => n.maxBytes)),
      hasUnlimitedQuota: group.some((n) => n.maxBytes === 0),
      activeFreezes,
      health,
      healthLabel,
      reason,
    })
  }
  return out.sort((a, b) => {
    const diff = HEALTH_RANK[a.health] - HEALTH_RANK[b.health]
    return diff !== 0 ? diff : a.name.localeCompare(b.name)
  })
}

function livenessMeta(online: boolean | null | undefined): { tone: Tone; label: string } {
  if (online === true) return { tone: "ok", label: "Online" }
  if (online === false) return { tone: "bad", label: "Offline" }
  return { tone: "muted", label: "Unknown" }
}

export function DataOverviewView() {
  const g = useConsole()
  const router = useRouter()
  React.useEffect(() => {
    if (g.isUserOnly && g.caps.data) router.replace("/data/audit")
  }, [g.isUserOnly, g.caps.data, router])
  return (
    <RequireCapability capability="data">
      {g.isUserOnly ? null : (
        <RequireCredential>
          <DataOverview />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function DataOverview() {
  const g = useConsole()
  const [, , scope] = useScopedParams(parse, hrefOf)
  const realmId = scope === ALL_REALMS ? "all" : scope
  const cluster = useDataCluster(realmId, g.can.dataRead)
  const [selectedClusterId, setSelectedClusterId] = React.useState("all")
  const [clusterQuery, setClusterQuery] = React.useState("")
  const [clusterFilter, setClusterFilter] = React.useState<ClusterRiskFilter>("all")
  const [selectedNodeId, setSelectedNodeId] = React.useState<string | null>(null)
  const [lifting, setLifting] = React.useState<ApiDataFreeze | null>(null)
  const [connectOpen, setConnectOpen] = React.useState(false)
  const [connectNodeId, setConnectNodeId] = React.useState<string | null>(null)
  const [manageKeyNode, setManageKeyNode] = React.useState<ApiDataClusterNode | null>(null)
  const [freezeOpen, setFreezeOpen] = React.useState(false)
  const [nodeQuery, setNodeQuery] = React.useState("")
  const [zoneFilter, setZoneFilter] = React.useState("all")
  const [livenessFilter, setLivenessFilter] = React.useState<LivenessFilter>("all")
  const [showAllZones, setShowAllZones] = React.useState(false)
  const stripRef = React.useRef<HTMLDivElement>(null)

  const [prevRealmId, setPrevRealmId] = React.useState(realmId)
  if (prevRealmId !== realmId) {
    setPrevRealmId(realmId)
    setSelectedClusterId("all")
    setZoneFilter("all")
    setLivenessFilter("all")
    setShowAllZones(false)
  }

  const mountedRef = useMountedRef()
  const activeManageNodeIdRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    activeManageNodeIdRef.current = manageKeyNode?.id ?? null
  })
  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)

  const d = cluster.data
  const list = d?.nodes ?? []
  const freezeRealmIds = realmId === "all" ? g.realms.map((r) => r.id) : [realmId]
  const freezesQuery = useRealmsDataFreezes(freezeRealmIds, g.can.dataRead)

  const clusters = buildClusterSummaries(list, freezesQuery.freezes, realmLabel)
  const activeClusterRealmId =
    selectedClusterId !== "all" && clusters.some((c) => c.realmId === selectedClusterId)
      ? selectedClusterId
      : null
  const activeCluster = activeClusterRealmId
    ? (clusters.find((c) => c.realmId === activeClusterRealmId) ?? null)
    : null
  const activityCluster = useDataCluster(
    activeClusterRealmId ?? "all",
    g.can.dataRead && Boolean(activeClusterRealmId)
  )
  const activityData = activeClusterRealmId ? activityCluster.data : d
  const refresh = useRefresh([
    dataKeys.cluster(realmId),
    ...(activeClusterRealmId
      ? [dataKeys.cluster(activeClusterRealmId), dataKeys.buckets(activeClusterRealmId)]
      : []),
    ...freezeRealmIds.map((id) => dataKeys.freezes(id)),
  ])

  const selectCluster = (nextId: string) => {
    setSelectedClusterId(nextId)
    setZoneFilter("all")
    setLivenessFilter("all")
    setShowAllZones(false)
  }

  const commissionRealm =
    (activeClusterRealmId && g.canOperateRealm(activeClusterRealmId)
      ? g.realms.find((r) => r.id === activeClusterRealmId)
      : undefined) ??
    (realmId !== "all" && g.canOperateRealm(realmId)
      ? g.realms.find((r) => r.id === realmId)
      : undefined) ??
    g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id)) ??
    g.realms.find((r) => g.canOperateRealm(r.id))

  const freezeTargetRealmId = activeClusterRealmId ?? commissionRealm?.id ?? null
  const canApplyFreeze = Boolean(
    g.can.dataWrite && freezeTargetRealmId && g.canOperateRealm(freezeTargetRealmId)
  )

  const singleBucketRealmId = !connectOpen
    ? freezeOpen
      ? freezeTargetRealmId
      : activeClusterRealmId
    : null
  const bucketRealmIds = singleBucketRealmId
    ? [singleBucketRealmId]
    : connectOpen
      ? realmId !== "all"
        ? [realmId]
        : [
            ...new Set([
              ...list.map((n) => n.realmId),
              ...(commissionRealm ? [commissionRealm.id] : []),
            ]),
          ]
      : []
  const bucketsQuery = useRealmsDataBuckets(
    bucketRealmIds,
    g.can.dataRead && (connectOpen || freezeOpen || activeClusterRealmId !== null) && bucketRealmIds.length > 0
  )

  const scopedNodes = activeCluster ? activeCluster.nodes : list
  const scopedFreezes = activeClusterRealmId
    ? freezesQuery.freezes.filter((f) => f.realmId === activeClusterRealmId)
    : freezesQuery.freezes
  const scopedZones = activeCluster ? activeCluster.zones : zoneCountsOf(list)
  const scopedRsProfile = rsProfileForEligibleCount(scopedNodes.length)

  let totalOnline = 0
  let totalOffline = 0
  let totalUnknown = 0
  let atRiskCount = 0
  let healthyCount = 0
  let allClustersHealth: ClusterHealth = "ok"
  for (const c of clusters) {
    totalOnline += c.onlineCount
    totalOffline += c.offlineCount
    totalUnknown += c.unknownCount
    if (c.health === "bad") {
      atRiskCount += 1
      allClustersHealth = "bad"
    } else if (c.health === "warn") {
      atRiskCount += 1
      if (allClustersHealth !== "bad") allClustersHealth = "warn"
    } else {
      healthyCount += 1
    }
  }
  const allClustersHealthLabel =
    allClustersHealth === "bad" ? "At risk" : allClustersHealth === "warn" ? "Attention" : "Healthy"

  const onlineInScope = activeCluster ? activeCluster.onlineCount : totalOnline
  const offlineInScope = activeCluster ? activeCluster.offlineCount : totalOffline
  const unknownInScope = activeCluster ? activeCluster.unknownCount : totalUnknown

  const cq = clusterQuery.trim().toLowerCase()
  const visibleClusters = clusters.filter((c) => {
    if (clusterFilter === "at-risk" && c.health === "ok") return false
    if (clusterFilter === "healthy" && c.health !== "ok") return false
    if (cq) {
      const hay = [c.name, c.realmId, c.healthLabel, c.reason ?? "", ...c.zones.map((z) => z.zone)]
        .join(" ")
        .toLowerCase()
      if (!hay.includes(cq)) return false
    }
    return true
  })

  const selectedNode = selectedNodeId ? (list.find((n) => n.id === selectedNodeId) ?? null) : null
  const q = nodeQuery.trim().toLowerCase()
  const filteredNodes = scopedNodes.filter((n) => {
    if (zoneFilter !== "all" && (n.dataZone?.trim() || "unassigned") !== zoneFilter) return false
    if (livenessFilter === "online" && n.online !== true) return false
    if (livenessFilter === "offline" && n.online !== false) return false
    if (q) {
      const hay = [
        n.name,
        n.dataZone ?? "",
        n.dataS3Endpoint ?? "",
        n.overlayIpv6 ?? "",
        n.address ?? "",
        realmLabel(n.realmId),
        ...(n.compartmentsRedacted ? [] : (n.compartments ?? [])),
      ]
        .join(" ")
        .toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  const nodeResetKey = `${realmId}|${activeClusterRealmId ?? "all"}|${zoneFilter}|${livenessFilter}|${q}`
  const { pageRows: nodeRows, pager: nodePager } = usePager(filteredNodes, 10, nodeResetKey)

  const promOk = d?.prometheus === "ok"
  const hasNodes = (d?.dataNodes ?? 0) > 0
  const hasS3Hint = list.some((n) => Boolean(n.dataS3Endpoint))
  const hasBuckets = (d?.buckets ?? 0) > 0
  const showSetupGuide = !cluster.isPending && !cluster.error && (!hasNodes || !hasS3Hint || !hasBuckets)

  const scopedStoredBytes = activeCluster
    ? activeCluster.storedBytes
    : promOk && d?.metrics.storedBytes !== null && d?.metrics.storedBytes !== undefined
      ? d.metrics.storedBytes
      : sumOptional(list.map((n) => n.storedBytes))
  const scopedAvailableBytes = activeCluster
    ? sumOptional(scopedNodes.map((n) => n.availableBytes))
    : promOk && d?.metrics.availableBytes !== null && d?.metrics.availableBytes !== undefined
      ? d.metrics.availableBytes
      : sumOptional(list.map((n) => n.availableBytes))
  const scopedMaxBytes = activeCluster
    ? activeCluster.maxBytes
    : promOk && d?.metrics.maxBytes !== null && d?.metrics.maxBytes !== undefined
      ? d.metrics.maxBytes
      : sumOptional(list.map((n) => n.maxBytes))
  const scopedHasUnlimitedQuota = activeCluster
    ? activeCluster.hasUnlimitedQuota
    : scopedMaxBytes === 0 || list.some((n) => n.maxBytes === 0)
  const scopedObjects = activeCluster
    ? sumOptional(scopedNodes.map((n) => n.objects))
    : promOk && d?.metrics.objects !== null && d?.metrics.objects !== undefined
      ? d.metrics.objects
      : sumOptional(list.map((n) => n.objects))
  const scopedShards = activeCluster
    ? sumOptional(scopedNodes.map((n) => n.shards))
    : promOk && d?.metrics.shards !== null && d?.metrics.shards !== undefined
      ? d.metrics.shards
      : sumOptional(list.map((n) => n.shards))
  const scopedStreams = activeCluster
    ? sumOptional(scopedNodes.map((n) => n.activeStreams))
    : promOk && d?.metrics.activeStreams !== null && d?.metrics.activeStreams !== undefined
      ? d.metrics.activeStreams
      : sumOptional(list.map((n) => n.activeStreams))

  const activeBucketsResult = activeClusterRealmId
    ? bucketsQuery.byRealm.get(activeClusterRealmId)
    : undefined
  const activeBucketsPending = activeBucketsResult?.isPending ?? false
  const activeBucketsError = activeBucketsResult?.error ?? null
  const scopedBucketsLoaded =
    activeClusterRealmId !== null &&
    activeBucketsResult !== undefined &&
    !activeBucketsPending &&
    !activeBucketsError
  const scopedBuckets = activeClusterRealmId ? (activeBucketsResult?.data ?? []) : []
  const tileBucketsFigure = activeClusterRealmId
    ? scopedBucketsLoaded
      ? scopedBuckets.length
      : "—"
    : (d?.buckets ?? 0)
  const tileWormCount = activeClusterRealmId
    ? scopedBucketsLoaded
      ? scopedBuckets.filter((b) => b.wormLocked).length
      : new Set(scopedFreezes.filter((f) => Boolean(f.bucket) && !f.suspect).map((f) => f.bucket)).size
    : (d?.wormBuckets ?? 0)
  const tileFreezeCount = activeClusterRealmId ? scopedFreezes.length : (d?.activeFreezes ?? 0)

  const tiles: Tile[] = [
    {
      key: "nodes",
      area: activeCluster ? activeCluster.name : "Cluster",
      label: "Storage nodes",
      info: {
        label: "About storage nodes",
        text: "Nodes commissioned with the storage role participate in Reed-Solomon shard placement. Zones reflect operator-assigned dataZone labels.",
      },
      state: cluster.error ? { error: cluster.error.message } : cluster.isPending ? "loading" : "ready",
      figure: scopedNodes.length,
      context: scopedRsProfile
        ? `${scopedRsProfile.label} · ${plural(scopedZones.length, "zone")}`
        : `across ${plural(scopedZones.length, "zone")}`,
      counts: [
        { key: "online", tone: onlineInScope > 0 ? "ok" : "muted", n: onlineInScope, word: "online" },
        ...(offlineInScope > 0
          ? [{ key: "offline", tone: "bad" as const, n: offlineInScope, word: "offline" }]
          : []),
        ...(unknownInScope > 0
          ? [{ key: "unknown", tone: "muted" as const, n: unknownInScope, word: "unknown" }]
          : []),
      ],
    },
    {
      key: "buckets",
      area: "Buckets",
      label: activeCluster ? activeCluster.name : "Registered",
      state: cluster.error
        ? { error: cluster.error.message }
        : cluster.isPending
          ? "loading"
          : activeClusterRealmId
            ? activeBucketsError
              ? { error: activeBucketsError.message }
              : activeBucketsPending
                ? "loading"
                : "ready"
            : "ready",
      figure: tileBucketsFigure,
      context: `${tileWormCount} WORM-locked · ${plural(tileFreezeCount, "freeze")}`,
      counts: [
        { key: "worm", tone: tileWormCount > 0 ? "ok" : "muted", n: tileWormCount, word: "WORM" },
        { key: "freezes", tone: tileFreezeCount > 0 ? "warn" : "muted", n: tileFreezeCount, word: "freezes" },
      ],
      action: {
        href: activeClusterRealmId
          ? `/data/buckets?realm=${encodeURIComponent(activeClusterRealmId)}`
          : realmId === "all"
            ? "/data/buckets"
            : `/data/buckets?realm=${encodeURIComponent(realmId)}`,
        label: "Open",
        name: "Buckets",
      },
    },
    {
      key: "capacity",
      area: "Metrics",
      label: "Stored bytes",
      state: cluster.error ? { error: cluster.error.message } : cluster.isPending ? "loading" : "ready",
      figure: scopedStoredBytes !== null ? formatBytes(scopedStoredBytes) : "—",
      context:
        scopedStoredBytes !== null || promOk
          ? scopedMaxBytes === 0 || scopedHasUnlimitedQuota
            ? `Unlimited · ${(scopedObjects ?? 0).toLocaleString()} objects`
            : scopedAvailableBytes !== null
              ? `${formatBytes(scopedAvailableBytes)} available · ${(scopedObjects ?? 0).toLocaleString()} objects`
              : scopedMaxBytes !== null
                ? `of ${formatBytes(scopedMaxBytes)} · ${(scopedObjects ?? 0).toLocaleString()} objects`
                : `${(scopedObjects ?? 0).toLocaleString()} objects · ${(scopedShards ?? 0).toLocaleString()} shards`
          : d?.prometheus === "none"
            ? "Prometheus not configured"
            : "Prometheus unavailable",
      counts:
        scopedStreams !== null || promOk
          ? [
              { key: "streams", tone: "ok" as const, n: scopedStreams ?? 0, word: "active streams" },
              ...(activeCluster
                ? [{ key: "shards", tone: "muted" as const, n: (scopedShards ?? 0).toLocaleString(), word: "shards" }]
                : [
                    {
                      key: "repairs",
                      tone: (d?.metrics.repairsTotal ?? 0) > 0 ? ("warn" as const) : ("muted" as const),
                      n: d?.metrics.repairsTotal ?? 0,
                      word: "repairs",
                    },
                  ]),
            ]
          : [],
    },
    {
      key: "events",
      area: "Activity",
      label: "Last 24 h",
      state: activeClusterRealmId
        ? activityCluster.error
          ? { error: activityCluster.error.message }
          : activityCluster.isPending
            ? "loading"
            : "ready"
        : cluster.error
          ? { error: cluster.error.message }
          : cluster.isPending
            ? "loading"
            : "ready",
      figure: activityData?.events24h.ops ?? 0,
      context: activityData
        ? `${plural(activityData.events24h.refused, "refused")} · ${plural(activityData.events24h.bitrot, "bitrot event")}`
        : "",
      counts: [
        { key: "canary", tone: (activityData?.events24h.canaryHits ?? 0) > 0 ? "bad" : "muted", n: activityData?.events24h.canaryHits ?? 0, word: "canary" },
        { key: "bitrot", tone: (activityData?.events24h.bitrot ?? 0) > 0 ? "warn" : "muted", n: activityData?.events24h.bitrot ?? 0, word: "bitrot" },
      ],
      action: {
        href: activeClusterRealmId
          ? `/data/audit?realm=${encodeURIComponent(activeClusterRealmId)}`
          : realmId === "all"
            ? "/data/audit"
            : `/data/audit?realm=${encodeURIComponent(realmId)}`,
        label: "Open",
        name: "Activity",
      },
    },
  ]

  const headerExplorerHref = s3ExplorerHref({ realmId: activeClusterRealmId ?? realmId })
  const hasActiveNodeFilters = Boolean(q) || zoneFilter !== "all" || livenessFilter !== "all"
  const overflowZoneCount = Math.max(0, scopedZones.length - 6)
  const visibleZones = showAllZones
    ? scopedZones
    : scopedZones.filter((z, idx) => idx < 6 || z.zone === zoneFilter)

  return (
    <Page>
      <PageHeader
        title="Data"
        description="Encrypted object storage nodes, S3 endpoints, buckets, and access policies."
        info={{
          label: "About VeilNet Data",
          text: "Guardian manages bucket metadata, ACL policies, WORM holds, endpoint hints, and optional sealed S3 credentials. Object payloads stay strictly on storage node hosts.",
        }}
        scope={<RealmScope place="page" />}
      >
        {g.can.dataRead && (
          <Link href={headerExplorerHref} className={buttonVariants({ variant: "outline" })}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden />
            Open S3 browser
          </Link>
        )}
        <Button
          variant="outline"
          onClick={() => {
            setConnectNodeId(scopedNodes[0]?.id ?? list[0]?.id ?? null)
            setConnectOpen(true)
          }}
        >
          <PlugIcon data-icon="inline-start" />
          External S3 client
        </Button>
        {g.can.commission && commissionRealm && (
          <Button onClick={() => g.openModal({ kind: "commission-data", realmId: commissionRealm.id })}>
            <PlusIcon data-icon="inline-start" />
            Commission storage node
          </Button>
        )}
      </PageHeader>

      <ProductPages product="data" />

      {showSetupGuide && (
        <StorageSetupChecklist
          hasNodes={hasNodes}
          hasS3Hint={hasS3Hint}
          hasBuckets={hasBuckets}
          canRead={g.can.dataRead}
          explorerHref={headerExplorerHref}
          onCommission={
            g.can.commission && commissionRealm
              ? () => g.openModal({ kind: "commission-data", realmId: commissionRealm.id })
              : undefined
          }
          onConfigureEndpoint={
            g.can.dataWrite && commissionRealm
              ? () => {
                  const firstUnset = list.find((n) => !n.dataS3Endpoint) ?? list[0]
                  if (firstUnset) setSelectedNodeId(firstUnset.id)
                }
              : undefined
          }
          bucketsHref={realmId === "all" ? "/data/buckets" : `/data/buckets?realm=${encodeURIComponent(realmId)}`}
          onConnect={() => {
            setConnectNodeId(list[0]?.id ?? null)
            setConnectOpen(true)
          }}
        />
      )}

      {!cluster.error && !cluster.isPending && clusters.length > 0 && (
        <section className="flex min-w-0 flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <Eyebrow className="text-foreground">Storage clusters</Eyebrow>
              <span className="font-mono text-xs text-muted-foreground">{clusters.length}</span>
              <InfoTip label="About storage zones and placement">
                Zones reflect operator-assigned dataZone labels. Anchor&apos;s locked placement engine currently hashes on sub-realm and node ID rather than Peer.Zone.
              </InfoTip>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <TableSearch
                value={clusterQuery}
                onChange={setClusterQuery}
                placeholder="Search clusters"
                label="Search storage clusters"
              />
              <Segmented
                label="Filter storage clusters"
                value={clusterFilter}
                onValueChange={setClusterFilter}
                items={[
                  { value: "all", label: "All", count: clusters.length },
                  { value: "at-risk", label: "At risk", count: atRiskCount },
                  { value: "healthy", label: "Healthy", count: healthyCount },
                ]}
              />
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="Scroll clusters left"
                  onClick={() => stripRef.current?.scrollBy({ left: -320, behavior: "smooth" })}
                >
                  <ChevronLeftIcon aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="Scroll clusters right"
                  onClick={() => stripRef.current?.scrollBy({ left: 320, behavior: "smooth" })}
                >
                  <ChevronRightIcon aria-hidden />
                </Button>
              </div>
            </div>
          </div>

          <div
            ref={stripRef}
            role="region"
            aria-label="Storage cluster cards"
            className="flex min-w-0 gap-3 overflow-x-auto snap-x snap-mandatory pb-2"
          >
            <button
              type="button"
              aria-pressed={activeClusterRealmId === null}
              onClick={() => selectCluster("all")}
              className={cn(
                "flex min-w-64 shrink-0 snap-start flex-col gap-2 border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                activeClusterRealmId === null
                  ? "border-primary bg-muted/40 ring-1 ring-primary"
                  : "border-border bg-card hover:bg-muted/30"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold">All clusters</span>
                <Badge variant="outline" className={toneBadge[allClustersHealth]}>
                  {allClustersHealthLabel}
                </Badge>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="text-lg font-semibold tabular-nums">{list.length}</span>
                <span className="text-foreground/60">
                  {plural(clusters.length, "cluster")} · {plural(activeCluster ? zoneCountsOf(list).length : scopedZones.length, "zone")}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/60">
                <span className="font-mono">{rsProfileForEligibleCount(list.length)?.label ?? "No RS"}</span>
                <span>
                  {totalOnline} online
                  {totalOffline > 0 ? ` · ${totalOffline} offline` : ""}
                  {totalUnknown > 0 ? ` · ${totalUnknown} unknown` : ""}
                </span>
                {freezesQuery.freezes.length > 0 && (
                  <span>{plural(freezesQuery.freezes.length, "freeze")}</span>
                )}
              </div>
            </button>

            {visibleClusters.map((c) => {
              const selected = activeClusterRealmId === c.realmId
              return (
                <button
                  key={c.realmId}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => selectCluster(c.realmId)}
                  className={cn(
                    "flex min-w-64 shrink-0 snap-start flex-col gap-2 border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-muted/40 ring-1 ring-primary"
                      : "border-border bg-card hover:bg-muted/30"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{c.name}</span>
                    <Badge variant="outline" className={toneBadge[c.health]}>
                      {c.healthLabel}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                    <span className="text-lg font-semibold tabular-nums">{c.nodeCount}</span>
                    <span className="text-foreground/60">
                      {plural(c.zones.length, "zone")} · {c.rsProfile?.label ?? "No RS"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/60">
                    <span>
                      {c.onlineCount} online
                      {c.offlineCount > 0 ? ` · ${c.offlineCount} offline` : ""}
                      {c.unknownCount > 0 ? ` · ${c.unknownCount} unknown` : ""}
                    </span>
                    {c.storedBytes !== null && (
                      <span className="font-mono">
                        {formatBytes(c.storedBytes)}
                        {c.hasUnlimitedQuota || c.maxBytes === 0
                          ? " / Unlimited"
                          : c.maxBytes !== null
                            ? ` / ${formatBytes(c.maxBytes)}`
                            : ""}
                      </span>
                    )}
                    {c.activeFreezes > 0 && <span>{plural(c.activeFreezes, "freeze")}</span>}
                  </div>
                  {c.reason && <span className="truncate text-xs text-foreground/60">{c.reason}</span>}
                </button>
              )
            })}

            {visibleClusters.length === 0 && (
              <div className="flex min-w-64 shrink-0 items-center justify-between gap-3 border border-border bg-muted/40 px-4 py-3 text-xs text-foreground/60">
                <span>No clusters match.</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setClusterQuery("")
                    setClusterFilter("all")
                  }}
                >
                  Clear
                </Button>
              </div>
            )}
          </div>
        </section>
      )}

      {cluster.error ? (
        <ReadError title="Could not load storage cluster" error={cluster.error} retry={cluster} />
      ) : (
        <TileStrip label="Data posture" tiles={tiles} />
      )}

      <Card className={cn("min-h-70 gap-0 p-0", dataPanel)}>
        <PanelHeader
          title={activeCluster ? `Storage nodes · ${activeCluster.name}` : "Storage nodes"}
          meta="Overlay IPv6 and IPv4 S3 endpoints resolve automatically from each node's AnchorID and static address."
          action={
            activeCluster && (
              <Button variant="ghost" size="sm" onClick={() => selectCluster("all")}>
                Show all clusters
              </Button>
            )
          }
        />
        <DataToolbar>
          <TableSearch
            value={nodeQuery}
            onChange={setNodeQuery}
            placeholder="Node, zone, endpoint or IPv6"
            label="Search storage nodes"
          />
          <Segmented
            label="Filter by liveness"
            value={livenessFilter}
            onValueChange={setLivenessFilter}
            items={[
              { value: "all", label: "All", count: scopedNodes.length },
              { value: "online", label: "Online", count: onlineInScope },
              { value: "offline", label: "Offline", count: offlineInScope },
            ]}
          />
          {hasActiveNodeFilters && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setNodeQuery("")
                setZoneFilter("all")
                setLivenessFilter("all")
              }}
            >
              Clear filters
            </Button>
          )}
          <TableRefresh refresh={refresh} label="Refresh storage overview" />
        </DataToolbar>

        {!cluster.error && !cluster.isPending && scopedZones.length > 0 && (
          <div
            role="group"
            aria-label="Filter by zone"
            className="flex flex-wrap items-center gap-1.5 border-b px-4 py-2 text-xs"
          >
            <span className="mr-1 font-medium text-muted-foreground">Zones:</span>
            <button
              type="button"
              aria-pressed={zoneFilter === "all"}
              onClick={() => setZoneFilter("all")}
              className={cn(
                "inline-flex items-center gap-1.5 border px-2 py-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                zoneFilter === "all"
                  ? "border-primary bg-muted/50 font-medium text-foreground"
                  : "border-border bg-card text-foreground/80 hover:bg-muted/30"
              )}
            >
              <span>All zones</span>
              <span className="font-mono text-muted-foreground">{scopedNodes.length}</span>
            </button>
            {visibleZones.map((z) => {
              const singleZoneRisk = scopedZones.length === 1 && scopedNodes.length >= 2
              const thinZoneRisk = scopedZones.length > 1 && z.count < 2
              const selected = zoneFilter === z.zone
              return (
                <button
                  key={z.zone}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setZoneFilter(selected ? "all" : z.zone)}
                  className={cn(
                    "inline-flex items-center gap-1.5 border px-2 py-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-muted/50 font-medium text-foreground"
                      : "border-border bg-card text-foreground/80 hover:bg-muted/30"
                  )}
                >
                  <span className="font-mono">{z.zone}</span>
                  <span className="font-mono text-muted-foreground">{z.count}</span>
                  {(singleZoneRisk || thinZoneRisk) && (
                    <Badge variant="outline" className={cn(toneBadge.warn, "px-1.5 py-0 text-xs")}>
                      {singleZoneRisk ? "Single zone" : "< 2 nodes"}
                    </Badge>
                  )}
                </button>
              )
            })}
            {overflowZoneCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setShowAllZones((v) => !v)}
              >
                {showAllZones ? "Show fewer" : `+${overflowZoneCount} more`}
              </Button>
            )}
          </div>
        )}

        <div className={cn("flex-1", dataPanelBody)}>
          {cluster.error ? (
            <EmptyState title="Storage nodes unavailable">
              Retry the cluster read above once the storage control API responds.
            </EmptyState>
          ) : cluster.isPending ? (
            <div className="p-6">
              <Loading label="Loading storage nodes" />
            </div>
          ) : list.length === 0 ? (
            <EmptyState title="No storage nodes commissioned">
              Commission a storage node to enable erasure-coded buckets and S3 gateway access.
            </EmptyState>
          ) : filteredNodes.length === 0 ? (
            <NoMatch
              onClear={() => {
                setNodeQuery("")
                setZoneFilter("all")
                setLivenessFilter("all")
              }}
            >
              No storage nodes match.
            </NoMatch>
          ) : (
            <>
              <ul aria-label="Storage nodes" className="divide-y md:hidden">
                {nodeRows.map((n) => {
                  const live = livenessMeta(n.online)
                  const ep = resolveS3Endpoint(n.dataS3Endpoint, n.overlayIpv6, n.address)
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(n.id)}
                        className="flex min-h-14 w-full flex-col gap-1 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                      >
                        <span className="flex items-center gap-2">
                          <StatusDot tone={live.tone} />
                          <span className="truncate font-medium">
                            <span className="sr-only">Open </span>
                            {n.name}
                          </span>
                          {n.hasSavedS3Credentials && (
                            <Badge variant="secondary" className={softBadge}>
                              Key saved
                            </Badge>
                          )}
                          <span className="ml-auto text-xs text-foreground/60">{live.label}</span>
                        </span>
                        <span className="truncate font-mono text-xs text-foreground/60">
                          {realmLabel(n.realmId)} · {n.dataZone ?? "Unassigned"}
                          {n.maxBytes != null && n.maxBytes > 0
                            ? ` · ${formatBytes(n.maxBytes)}${n.dataMaxSize ? ` (${n.dataMaxSize})` : ""}`
                            : n.dataMaxSize
                              ? ` · ${n.dataMaxSize}`
                              : n.maxBytes === 0
                                ? " · Unlimited"
                                : ""}
                          {n.storedBytes != null ? ` · ${formatBytes(n.storedBytes)}` : ""}
                          {n.compartmentsRedacted
                            ? " · Redacted"
                            : (n.compartments?.length ?? 0) > 0
                              ? ` · ${n.compartments.join(", ")}`
                              : ""}
                          {" · "}
                          {ep.configured ? (ep.directUrl ?? ep.overlayUrl ?? n.dataS3Endpoint) : "No S3 hint"}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <Table className="max-md:hidden">
                <TableHeader>
                  <TableRow className={tableHeadRow}>
                    <TableHead className={tableHead}>Node</TableHead>
                    <TableHead className={tableHead}>Cluster</TableHead>
                    <TableHead className={tableHead}>Zone</TableHead>
                    <TableHead className={tableHead}>Compartments</TableHead>
                    <TableHead className={tableHead}>Capacity / Used</TableHead>
                    <TableHead className={tableHead}>Shards / Objects</TableHead>
                    <TableHead className={tableHead}>S3 key</TableHead>
                    <TableHead className={cn(tableHead, "w-10 text-right")}>
                      <span className="sr-only">Open</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableRows animateKey={`${nodeResetKey}|${nodePager.page}|${nodePager.size}`}>
                  {nodeRows.map((n) => {
                    const live = livenessMeta(n.online)
                    const ep = resolveS3Endpoint(n.dataS3Endpoint, n.overlayIpv6, n.address)
                    return (
                      <TableRow key={n.id} {...rowOpenProps(() => setSelectedNodeId(n.id))}>
                        <TableCell className={tableCell}>
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex items-center gap-2">
                              <StatusDot tone={live.tone} />
                              <RowOpenButton
                                name={n.name}
                                onOpen={() => setSelectedNodeId(n.id)}
                                className={cn(linkText, "font-medium")}
                              >
                                {n.name}
                              </RowOpenButton>
                            </span>
                            <span className="pl-4 text-xs text-muted-foreground">
                              {live.label}
                              {ep.configured && ep.mode === "overlay" && ep.overlayUrl
                                ? ` · ${ep.overlayUrl}`
                                : ep.configured && ep.directUrl
                                  ? ` · ${ep.directUrl}`
                                  : ""}
                            </span>
                            {ep.overlayIpv4Url && ep.mode === "overlay" && (
                              <span className="pl-4 font-mono text-xs text-muted-foreground">
                                {ep.overlayIpv4Url}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className={tableCell}>{realmLabel(n.realmId)}</TableCell>
                        <TableCell className={tableCell}>
                          <span>{n.dataZone ?? "Unassigned"}</span>
                        </TableCell>
                        <TableCell className={tableCell}>
                          {n.compartmentsRedacted ? (
                            <span className="text-xs text-muted-foreground">Redacted</span>
                          ) : (n.compartments?.length ?? 0) > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {n.compartments.slice(0, 2).map((c) => (
                                <Badge key={c} variant="secondary" className="font-mono text-xs">
                                  {c}
                                </Badge>
                              ))}
                              {n.compartments.length > 2 && (
                                <Badge variant="outline" className="font-mono text-xs">
                                  +{n.compartments.length - 2}
                                </Badge>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">Default</span>
                          )}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <div className="flex flex-col font-mono text-xs">
                            <span>
                              {n.storedBytes != null ? formatBytes(n.storedBytes) : "—"}
                              {n.maxBytes != null
                                ? n.maxBytes === 0
                                  ? n.dataMaxSize
                                    ? ` / ${n.dataMaxSize}`
                                    : " / Unlimited"
                                  : ` / ${formatBytes(n.maxBytes)}`
                                : n.dataMaxSize
                                  ? ` / ${n.dataMaxSize}`
                                  : ""}
                            </span>
                            {n.maxBytes != null && n.maxBytes > 0 && n.dataMaxSize && (
                              <span className="text-muted-foreground">{n.dataMaxSize}</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className={cn(tableCell, "font-mono text-xs")}>
                          {n.shards != null || n.objects != null
                            ? `${n.shards != null ? n.shards.toLocaleString() : "—"} / ${n.objects != null ? n.objects.toLocaleString() : "—"}`
                            : "—"}
                        </TableCell>
                        <TableCell className={tableCell}>
                          {n.hasSavedS3Credentials ? (
                            <Badge variant="secondary" className={softBadge}>
                              Key saved
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right")}>
                          <ChevronRightIcon aria-hidden className="ml-auto size-4 text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableRows>
              </Table>
            </>
          )}
        </div>
        {!cluster.error && !cluster.isPending && filteredNodes.length > 0 && <DataPager pager={nodePager} />}
      </Card>

      <ActiveFreezesPanel
        realmId={activeClusterRealmId ?? realmId}
        freezes={scopedFreezes}
        pending={freezesQuery.isPending}
        error={freezesQuery.error}
        refetchAll={freezesQuery.refetchAll}
        refresh={refresh}
        realmLabel={realmLabel}
        onLift={setLifting}
        onApplyFreeze={canApplyFreeze ? () => setFreezeOpen(true) : undefined}
      />

      <StorageNodeSheet
        node={selectedNode}
        realmLabel={realmLabel}
        onClose={() => setSelectedNodeId(null)}
        onConnectS3={(n) => {
          setConnectNodeId(n.id)
          setConnectOpen(true)
        }}
        onManageKey={(n) => setManageKeyNode(n)}
      />

      {manageKeyNode && (
        <ConnectNodeS3Dialog
          key={manageKeyNode.id}
          realmId={manageKeyNode.realmId}
          node={manageKeyNode}
          onConnected={(s) => {
            g.flash(
              s.saved
                ? `Verified and sealed S3 key on ${manageKeyNode.name}`
                : `Verified S3 key on ${manageKeyNode.name}`
            )
            closeS3SessionKeepalive(s.realmId, s.sessionId)
            if (mountedRef.current && activeManageNodeIdRef.current === manageKeyNode.id) {
              setManageKeyNode(null)
            }
          }}
          onCleared={() => {
            if (!mountedRef.current || activeManageNodeIdRef.current !== manageKeyNode.id) return
            setManageKeyNode(null)
          }}
          onClose={() => setManageKeyNode(null)}
        />
      )}

      <ConnectS3Sheet
        open={connectOpen}
        onOpenChange={setConnectOpen}
        nodes={list}
        buckets={bucketsQuery.buckets}
        initialNodeId={connectNodeId}
        realmLabel={realmLabel}
      />

      {freezeOpen && canApplyFreeze && freezeTargetRealmId && (
        <DataFreezeWizard
          realmId={freezeTargetRealmId}
          buckets={bucketsQuery.buckets.filter((b) => b.realmId === freezeTargetRealmId)}
          canDecoy={g.can.dataDecoy}
          onClose={() => setFreezeOpen(false)}
        />
      )}

      {lifting && <LiftFreezeDialog key={lifting.id} freeze={lifting} onClose={() => setLifting(null)} />}
    </Page>
  )
}

function StorageSetupChecklist({
  hasNodes,
  hasS3Hint,
  hasBuckets,
  canRead,
  explorerHref,
  onCommission,
  onConfigureEndpoint,
  bucketsHref,
  onConnect,
}: {
  hasNodes: boolean
  hasS3Hint: boolean
  hasBuckets: boolean
  canRead: boolean
  explorerHref: string
  onCommission?: () => void
  onConfigureEndpoint?: () => void
  bucketsHref: string
  onConnect: () => void
}) {
  const steps = [
    {
      key: "node",
      done: hasNodes,
      title: "1. Storage node",
      detail: hasNodes ? "Commissioned" : "Commission a data node",
      action: !hasNodes && onCommission ? (
        <Button size="xs" onClick={onCommission}>
          Commission
        </Button>
      ) : null,
    },
    {
      key: "s3",
      done: hasS3Hint,
      title: "2. S3 listener",
      detail: hasS3Hint ? "Endpoint hint recorded" : "Set overlay:9000 or host IP",
      action: hasNodes && !hasS3Hint && onConfigureEndpoint ? (
        <Button size="xs" variant="outline" onClick={onConfigureEndpoint}>
          Set endpoint
        </Button>
      ) : null,
    },
    {
      key: "bucket",
      done: hasBuckets,
      title: "3. Bucket & policy",
      detail: hasBuckets ? "Registered" : "Register bucket and ACL",
      action: !hasBuckets ? (
        <Link href={bucketsHref} className={cn(linkText, "text-xs font-medium")}>
          Open buckets
        </Link>
      ) : null,
    },
    {
      key: "client",
      done: false,
      title: "4. Browse or connect S3",
      detail: "Browse objects inside Guardian or copy external client config",
      action: (
        <div className="flex flex-wrap items-center gap-1.5">
          {canRead && (
            <Link href={explorerHref} className={buttonVariants({ variant: "outline", size: "xs" })}>
              Open S3 browser
            </Link>
          )}
          <Button size="xs" variant="outline" onClick={onConnect}>
            External S3 client
          </Button>
        </div>
      ),
    },
  ]

  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Storage setup guide"
        meta="Four steps to stand up encrypted S3 access. Credentials can stay host-local or be saved sealed for Explorer and MCP; object payloads remain on storage nodes."
      />
      <div className="grid grid-cols-1 divide-y sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        {steps.map((s) => (
          <div key={s.key} className="flex flex-col justify-between gap-2 px-4 py-3 text-xs">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-1.5 font-medium">
                {s.done ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary dark:text-sidebar-primary" />
                ) : (
                  <StatusDot tone="muted" />
                )}
                <span>{s.title}</span>
              </span>
              <span className="text-muted-foreground">{s.detail}</span>
            </div>
            {s.action && <div className="shrink-0">{s.action}</div>}
          </div>
        ))}
      </div>
    </Card>
  )
}

function NodeS3CredentialsSection({
  node,
  canVerify,
  onManageKey,
}: {
  node: ApiDataClusterNode
  canVerify: boolean
  onManageKey: (node: ApiDataClusterNode) => void
}) {
  const g = useConsole()
  const save = useSaveNodeS3Credentials(node.realmId, node.id)
  const clear = useClearNodeS3Credentials(node.realmId, node.id)

  const [mode, setMode] = React.useState<"view" | "save" | "clear">("view")
  const [accessKeyId, setAccessKeyId] = React.useState("")
  const [secretAccessKey, setSecretAccessKey] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const actionRef = React.useRef<"save" | "clear" | null>(null)
  const busy = save.isPending || clear.isPending
  const isBusy = () => actionRef.current !== null || save.isPending || clear.isPending

  const clearInputs = () => {
    setAccessKeyId("")
    setSecretAccessKey("")
    setProblem(null)
    setError("")
  }

  React.useEffect(() => {
    return () => {
      setSecretAccessKey("")
    }
  }, [])

  function submitSave(e: React.FormEvent) {
    e.preventDefault()
    if (isBusy()) return
    const ak = accessKeyId.trim()
    const sk = secretAccessKey.trim()
    if (!ak) return setProblem({ field: `node-s3-ak-${node.id}`, message: "Access key ID is required." })
    if (!sk) return setProblem({ field: `node-s3-sk-${node.id}`, message: "Secret access key is required." })
    setProblem(null)
    setError("")
    // Clear secret immediately before dispatching so it is never retained in component state.
    setSecretAccessKey("")
    actionRef.current = "save"
    save.mutate(
      { accessKeyId: ak, secretAccessKey: sk },
      {
        onSuccess: () => {
          g.flash(`Saved sealed S3 key on ${node.name}`)
          clearInputs()
          setMode("view")
        },
        onError: (err) => {
          setError(err instanceof Error ? err.message : String(err))
        },
        onSettled: () => {
          if (actionRef.current === "save") actionRef.current = null
        },
      }
    )
  }

  return (
    <div className="flex flex-col gap-3 border border-border bg-muted/40 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRoundIcon aria-hidden className="size-3.5 shrink-0 text-foreground/60" />
          <span className="font-medium text-foreground">Saved S3 credentials</span>
        </div>
        {node.hasSavedS3Credentials ? (
          <Badge variant="outline" className={toneBadge.ok}>
            Saved ({node.dataS3AccessKeyId ? short(node.dataS3AccessKeyId) : "sealed"})
          </Badge>
        ) : (
          <span className="text-foreground/60">Not saved</span>
        )}
      </div>

      {mode === "view" && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setAccessKeyId(node.dataS3AccessKeyId ?? "")
              setSecretAccessKey("")
              setProblem(null)
              setError("")
              setMode("save")
            }}
          >
            {node.hasSavedS3Credentials ? "Replace S3 key" : "Save S3 key"}
          </Button>
          {canVerify && (
            <Button type="button" size="sm" variant="outline" onClick={() => onManageKey(node)}>
              Manage S3 key
            </Button>
          )}
          {node.hasSavedS3Credentials && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => {
                setError("")
                setMode("clear")
              }}
            >
              <Trash2Icon data-icon="inline-start" aria-hidden />
              Clear saved key
            </Button>
          )}
        </div>
      )}

      {mode === "save" && (
        <form onSubmit={submitSave} className="flex flex-col gap-3">
          <FormField
            id={`node-s3-ak-${node.id}`}
            label="Access key ID"
            hint="Starts with VN…"
            problem={problemOf(problem, `node-s3-ak-${node.id}`)}
          >
            {(aria) => (
              <Input
                autoComplete="off"
                className="bg-background font-mono"
                value={accessKeyId}
                onChange={(e) => setAccessKeyId(e.target.value)}
                {...aria}
              />
            )}
          </FormField>
          <FormField
            id={`node-s3-sk-${node.id}`}
            label="Secret access key"
            problem={problemOf(problem, `node-s3-sk-${node.id}`)}
          >
            {(aria) => (
              <Input
                type="password"
                autoComplete="off"
                className="bg-background font-mono"
                value={secretAccessKey}
                onChange={(e) => setSecretAccessKey(e.target.value)}
                {...aria}
              />
            )}
          </FormField>
          {error && <ProblemText>{error}</ProblemText>}
          <div className="flex flex-wrap items-center gap-2">
            <PendingButton
              type="submit"
              size="sm"
              pending={save.isPending}
              pendingLabel="Saving…"
              focusableWhenDisabled
              className="data-disabled:opacity-50"
            >
              Save sealed key
            </PendingButton>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => {
                if (isBusy()) return
                clearInputs()
                setMode("view")
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}

      {mode === "clear" && (
        <div className="flex flex-col gap-3">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: `Deletes the sealed S3 keypair stored for ${node.name} in Postgres.` },
              { key: "host", when: "Host", what: "The node's own S3 gateway credentials on disk are unchanged." },
            ]}
          />
          {clear.error && <ProblemText>{clear.error.message}</ProblemText>}
          <div className="flex flex-wrap items-center gap-2">
            <PendingButton
              type="button"
              size="sm"
              variant="destructive"
              pending={clear.isPending}
              pendingLabel="Clearing…"
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => {
                if (isBusy()) return
                actionRef.current = "clear"
                clear.mutate(undefined, {
                  onSuccess: () => {
                    g.flash(`Cleared saved S3 key on ${node.name}`)
                    setMode("view")
                  },
                  onSettled: () => {
                    if (actionRef.current === "clear") actionRef.current = null
                  },
                })
              }}
            >
              Confirm clear key
            </PendingButton>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => {
                if (isBusy()) return
                clear.reset()
                setMode("view")
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function StorageNodeSheet({
  node,
  realmLabel,
  onClose,
  onConnectS3,
  onManageKey,
}: {
  node: ApiDataClusterNode | null
  realmLabel: (id: string) => string
  onClose: () => void
  onConnectS3: (node: ApiDataClusterNode) => void
  onManageKey: (node: ApiDataClusterNode) => void
}) {
  const g = useConsole()
  const [tab, setTab] = React.useState<"overview" | "telemetry" | "commands">("overview")
  const [range, setRange] = React.useState<HistoryRange>("1h")
  const setStorage = useSetNodeStorage()
  const history = useNodeHistory(node?.realmId ?? "", node?.id ?? "", range, {
    enabled: Boolean(node) && tab === "telemetry",
    poll: g.live,
  })

  if (!node) return null
  const live = livenessMeta(node.online)
  const ep = resolveS3Endpoint(node.dataS3Endpoint, node.overlayIpv6, node.address)
  const canOperate = g.canOperateRealm(node.realmId)
  const canEdit = g.can.dataWrite && canOperate && node.status === "active"
  const startLines = cliStartS3GatewayLines({
    zone: node.dataZone,
    s3Listen: node.dataS3Endpoint ?? "overlay:9000",
    maxSize: node.dataMaxSize,
    genesis: node.role === "genesis",
  })
  const dataCharts = (history.data?.charts ?? []).filter((c) => c.group === "Data")
  const drawnCharts = dataCharts.filter((c) => c.series.some((s) => s.points.length > 0))
  const emptyCharts = dataCharts.filter((c) => !c.series.some((s) => s.points.length > 0))
  const explorerHref = s3ExplorerHref({ realmId: node.realmId, nodeId: node.id })

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{node.name}</span>
            <Badge variant="outline" className={toneBadge[live.tone]}>
              {live.label}
            </Badge>
            <Badge variant="secondary" className={softBadge}>
              {node.role || "Storage node"}
            </Badge>
          </SheetTitle>
          <SheetDescription>
            {realmLabel(node.realmId)}
            {node.lastSeen ? ` · Last seen ${ftime(node.lastSeen)}` : ""}
          </SheetDescription>
        </SheetHeader>

        <UnderlineTabs
          label="Storage node details"
          value={tab}
          onValueChange={setTab}
          className="px-4"
          items={[
            { value: "overview", label: "Overview" },
            { value: "telemetry", label: "Storage telemetry" },
            { value: "commands", label: "Host commands" },
          ]}
          panels={
            <div className="px-4 pt-4 pb-8 text-sm">
              <TabsContent value="overview" className="mt-0 flex flex-col gap-5">
                <div className="flex flex-col gap-1.5">
                  <Eyebrow>Compartments</Eyebrow>
                  {node.compartmentsRedacted ? (
                    <p className="border border-border bg-muted/40 px-3 py-2 text-xs text-foreground/60">
                      Compartments redacted for this role
                    </p>
                  ) : (node.compartments?.length ?? 0) > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {node.compartments.map((c) => (
                        <Badge key={c} variant="secondary" className="font-mono text-xs">
                          {c}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">Default compartment</p>
                  )}
                </div>

                <FactList
                  ruled
                  wrap
                  keyClassName="w-36"
                  facts={[
                    {
                      k: "Status",
                      v: (
                        <span className="inline-flex items-center gap-2">
                          <StatusDot tone={live.tone} />
                          <span className="capitalize">
                            {node.status} · {live.label}
                          </span>
                        </span>
                      ),
                    },
                    {
                      k: "Stored",
                      v: formatBytes(node.storedBytes),
                    },
                    {
                      k: "Available",
                      v: formatBytes(node.availableBytes),
                    },
                    {
                      k: "Quota",
                      v: (
                        <div className="flex flex-wrap items-center gap-2">
                          <InlineEdit
                            label="storage quota hint"
                            value={node.dataMaxSize ?? ""}
                            canEdit={canEdit}
                            maxLength={32}
                            onSave={async (next) => {
                              await setStorage.mutateAsync({
                                node: { id: node.id, realm: node.realmId },
                                dataMaxSize: next.trim() || null,
                              })
                              g.flash("Storage quota hint updated")
                            }}
                          >
                            <span className="font-mono">
                              {node.dataMaxSize ??
                                (node.maxBytes === 0
                                  ? "Unlimited"
                                  : node.maxBytes !== null
                                    ? formatBytes(node.maxBytes)
                                    : "Unbounded (free disk)")}
                            </span>
                          </InlineEdit>
                        </div>
                      ),
                    },
                    {
                      k: "Disk free / total",
                      v:
                        node.diskFreeBytes != null || node.diskTotalBytes != null
                          ? `${formatBytes(node.diskFreeBytes)} / ${formatBytes(node.diskTotalBytes)}`
                          : "—",
                    },
                    {
                      k: "Objects",
                      v: node.objects != null ? node.objects.toLocaleString() : "—",
                    },
                    {
                      k: "Shards",
                      v: node.shards != null ? node.shards.toLocaleString() : "—",
                    },
                    {
                      k: "Buckets",
                      v: node.buckets != null ? node.buckets.toLocaleString() : "—",
                    },
                    {
                      k: "Active streams",
                      v: node.activeStreams != null ? node.activeStreams.toLocaleString() : "—",
                    },
                    {
                      k: "Zone",
                      v: (
                        <InlineEdit
                          label="zone"
                          value={node.dataZone ?? ""}
                          canEdit={canEdit}
                          maxLength={64}
                          onSave={async (next) => {
                            await setStorage.mutateAsync({
                              node: { id: node.id, realm: node.realmId },
                              dataZone: next.trim() || null,
                            })
                            g.flash("Storage zone updated")
                          }}
                        >
                          <span>{node.dataZone ?? "Unassigned"}</span>
                        </InlineEdit>
                      ),
                    },
                    {
                      k: "S3 endpoint hint",
                      v: (
                        <InlineEdit
                          label="S3 endpoint hint"
                          value={node.dataS3Endpoint ?? ""}
                          canEdit={canEdit}
                          maxLength={128}
                          onSave={async (next) => {
                            await setStorage.mutateAsync({
                              node: { id: node.id, realm: node.realmId },
                              dataS3Endpoint: next.trim() || null,
                            })
                            g.flash("S3 endpoint hint updated")
                          }}
                        >
                          <span>{node.dataS3Endpoint ?? "Not configured"}</span>
                        </InlineEdit>
                      ),
                    },
                    {
                      k: "Resolved S3 URL",
                      v: (
                        <span className="flex items-center gap-1.5">
                          <span className="min-w-0 flex-1 wrap-anywhere">
                            {ep.mode === "host" ? ep.directUrl : (ep.overlayUrl ?? ep.loopbackUrl)}
                          </span>
                          <CopyButton
                            value={ep.mode === "host" ? (ep.directUrl ?? ep.loopbackUrl) : (ep.overlayUrl ?? ep.loopbackUrl)}
                            label="Copy S3 endpoint URL"
                          />
                        </span>
                      ),
                    },
                    ...(ep.overlayIpv4Url
                      ? [
                          {
                            k: "Overlay IPv4 URL",
                            v: (
                              <span className="flex items-center gap-1.5">
                                <span className="min-w-0 flex-1 wrap-anywhere">{ep.overlayIpv4Url}</span>
                                <CopyButton value={ep.overlayIpv4Url} label="Copy overlay IPv4 S3 URL" />
                              </span>
                            ),
                          },
                        ]
                      : []),
                    {
                      k: "Overlay IPv6",
                      v: node.overlayIpv6 ? (
                        <span className="flex items-center gap-1.5">
                          <span className="min-w-0 flex-1 wrap-anywhere">{node.overlayIpv6}</span>
                          <CopyButton value={node.overlayIpv6} label="Copy overlay IPv6" />
                        </span>
                      ) : (
                        "—"
                      ),
                    },
                    ...(node.address
                      ? [
                          {
                            k: "Address",
                            v: (
                              <span className="flex items-center gap-1.5">
                                <span className="min-w-0 flex-1 wrap-anywhere">{node.address}</span>
                                <CopyButton value={node.address} label="Copy node address" />
                              </span>
                            ),
                          },
                        ]
                      : []),
                    {
                      k: "Anchor ID",
                      v: (
                        <span className="flex items-center gap-1.5">
                          <span>{short(node.anchorId)}</span>
                          <CopyButton value={node.anchorId} label="Copy Anchor ID" />
                        </span>
                      ),
                    },
                  ]}
                />

                {canOperate && (
                  <NodeS3CredentialsSection
                    key={node.id}
                    node={node}
                    canVerify={canEdit}
                    onManageKey={onManageKey}
                  />
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Link href={explorerHref} className={buttonVariants({ variant: "default" })}>
                    <FolderOpenIcon data-icon="inline-start" aria-hidden />
                    Open S3 browser
                  </Link>
                  <Button variant="outline" onClick={() => onConnectS3(node)}>
                    <PlugIcon data-icon="inline-start" />
                    External S3 client
                  </Button>
                  {g.caps.network && (
                    <Link
                      href={`/network/telemetry?realm=${encodeURIComponent(node.realmId)}`}
                      className={cn(linkText, "ml-1 text-sm")}
                    >
                      Network telemetry
                    </Link>
                  )}
                </div>
              </TabsContent>

              <TabsContent value="telemetry" className="mt-0 flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-foreground/60">Data-node metrics from Prometheus</span>
                  <Segmented
                    label="Storage telemetry range"
                    value={range}
                    onValueChange={setRange}
                    items={[
                      { value: "1h", label: "1h" },
                      { value: "6h", label: "6h" },
                      { value: "24h", label: "24h" },
                      { value: "7d", label: "7d" },
                    ]}
                  />
                </div>
                {history.isPending ? (
                  <Loading label="Loading storage metrics" lines={4} />
                ) : history.error ? (
                  <ReadError title="Storage metrics could not be loaded" error={history.error} retry={history} className="p-0" />
                ) : (
                  <>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {drawnCharts.map((chart) => (
                        <Card key={chart.id} className="gap-1.5 p-3">
                          <div className="text-xs font-medium">{chart.title}</div>
                          <SeriesChart chart={chart} start={history.data.start!} end={history.data.end!} />
                        </Card>
                      ))}
                    </div>
                    {emptyCharts.length > 0 && (
                      <p className="text-xs text-foreground/60">
                        No data in this range: {emptyCharts.map((c) => c.title).join(", ")}.
                      </p>
                    )}
                  </>
                )}
              </TabsContent>

              <TabsContent value="commands" className="mt-0 flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Eyebrow>Start S3 gateway on host</Eyebrow>
                  <CopyCodeBlock prompt lines={startLines} label="Copy start gateway command" />
                </div>
                <div className="flex flex-col gap-2">
                  <Eyebrow>Export persistent S3 credentials</Eyebrow>
                  <CopyCodeBlock prompt lines={[cliS3Export()]} label="Copy export S3 credentials command" />
                </div>
                <div className="flex flex-col gap-2">
                  <Eyebrow>Rotate S3 credentials on host</Eyebrow>
                  <CopyCodeBlock prompt lines={[cliS3Rotate()]} label="Copy rotate S3 credentials command" />
                </div>
                <div className="flex flex-col gap-2">
                  <Eyebrow>Verify local shards</Eyebrow>
                  <CopyCodeBlock prompt lines={[cliScrubDataNode()]} label="Copy scrub command" />
                </div>
                <div className="flex flex-col gap-2">
                  <Eyebrow>Stream live storage operations</Eyebrow>
                  <CopyCodeBlock prompt lines={[cliWatchDataNode()]} label="Copy watch command" />
                </div>
              </TabsContent>
            </div>
          }
        />
      </SheetContent>
    </Sheet>
  )
}
