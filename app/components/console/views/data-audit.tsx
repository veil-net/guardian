"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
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
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataPanel, NoMatch, SearchRefreshToolbar } from "@/components/console/data-toolbar"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  dataPanelBody,
  Loading,
  LoadOlder,
  Page,
  PageHeader,
  RowOpenButton,
  rowOpenProps,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { ReadError } from "@/components/console/states"
import { dataRealmLabel } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import { dataKeys, useDataAudit } from "@/hooks/use-data"
import { useRefresh } from "@/hooks/use-refresh"
import {
  DATA_AUDIT_OPS,
  DATA_AUDIT_OUTCOMES,
  formatBytes,
  type ApiDataOp,
  type DataAuditFilters,
} from "@/lib/guardian/data"
import { DAY, ftime, short } from "@/lib/guardian/format"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

const WINDOWS = [
  { key: "1h", label: "Last 1 h", ms: 3_600_000 },
  { key: "24h", label: "Last 24 h", ms: DAY },
  { key: "7d", label: "Last 7 d", ms: 7 * DAY },
  { key: "30d", label: "Last 30 d", ms: 30 * DAY },
] as const

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
  op: sp.get("op") ?? "",
  outcome: sp.get("outcome") ?? "",
  bucket: sp.get("bucket") ?? "",
  window: sp.get("window") ?? "7d",
})

const hrefOf = (p: { realm: string; op: string; outcome: string; bucket: string; window: string }) => {
  const qs = new URLSearchParams()
  if (p.realm && p.realm !== ALL_REALMS) qs.set("realm", p.realm)
  if (p.op) qs.set("op", p.op)
  if (p.outcome) qs.set("outcome", p.outcome)
  if (p.bucket) qs.set("bucket", p.bucket)
  if (p.window && p.window !== "7d") qs.set("window", p.window)
  const s = qs.toString()
  return s ? `/data/audit?${s}` : "/data/audit"
}

function outcomeTone(outcome: string): Tone {
  switch (outcome.toLowerCase()) {
    case "ok":
      return "ok"
    case "refused":
    case "corrupt":
      return "bad"
    case "degraded":
      return "warn"
    default:
      return "muted"
  }
}

export function DataAuditView() {
  return (
    <RequireCapability capability="data">
      <RequireCredential>
        <DataAudit />
      </RequireCredential>
    </RequireCapability>
  )
}

function DataAudit() {
  const g = useConsole()
  const sp = useSearchParams()
  const [params, set, scope] = useScopedParams(parse, hrefOf)
  const [cursor, setCursor] = React.useState<string | undefined>(undefined)
  const [extraItems, setExtraItems] = React.useState<ApiDataOp[]>([])
  const [selected, setSelected] = React.useState<ApiDataOp | null>(null)
  const [bucketInput, setBucketInput] = React.useState(() => sp.get("bucket") ?? "")
  const [prevBucketParam, setPrevBucketParam] = React.useState(params.bucket)
  if (params.bucket !== prevBucketParam) {
    setPrevBucketParam(params.bucket)
    setBucketInput(params.bucket)
  }
  const [anchorNow, setAnchorNow] = React.useState(() => Date.now())

  const realmId = g.isUserOnly || scope === ALL_REALMS ? "all" : scope
  const filterKey = `${realmId}\0${params.bucket}\0${params.op}\0${params.outcome}\0${params.window}`
  const [prevFilterKey, setPrevFilterKey] = React.useState(filterKey)
  if (filterKey !== prevFilterKey) {
    setPrevFilterKey(filterKey)
    setCursor(undefined)
    setExtraItems([])
  }
  const win = WINDOWS.find((w) => w.key === params.window) ?? WINDOWS[2]

  const filters: DataAuditFilters = React.useMemo(() => {
    const f: DataAuditFilters = { limit: 50 }
    if (params.bucket) f.bucket = params.bucket
    if (params.op) f.op = params.op
    if (params.outcome) f.outcome = params.outcome
    if (win) f.from = new Date(anchorNow - win.ms).toISOString()
    if (cursor) f.cursor = cursor
    return f
  }, [params.bucket, params.op, params.outcome, win, anchorNow, cursor])

  // Note: fixture mode uses FIXTURE_NOW (2026-09-23), so omit `from` when running on fixtures
  // to avoid filtering out deterministic fixture audit records against wall clock.
  const effectiveFilters: DataAuditFilters = React.useMemo(() => {
    if (!g.live) {
      const { from: _omit, ...rest } = filters
      void _omit
      return rest
    }
    return filters
  }, [filters, g.live])

  const query = useDataAudit(realmId, effectiveFilters, g.can.dataAudit)

  const resetPaging = () => {
    setCursor(undefined)
    setExtraItems([])
  }

  const rows = React.useMemo(() => {
    const first = query.data?.items ?? []
    if (!cursor) return first
    const seen = new Set(extraItems.map((x) => x.id))
    return [...extraItems, ...first.filter((x) => !seen.has(x.id))]
  }, [cursor, extraItems, query.data?.items])

  const nodeNameByAnchor = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const n of g.nodes) map.set(n.anchor, n.name)
    return map
  }, [g.nodes])

  const nodeNameById = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const n of g.nodes) map.set(n.id, n.name)
    return map
  }, [g.nodes])

  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)
  const { pageRows, pager } = usePager(rows, 20, filterKey)
  const hasFilters =
    Boolean(params.bucket) ||
    Boolean(bucketInput.trim()) ||
    Boolean(params.op) ||
    Boolean(params.outcome) ||
    params.window !== "7d"
  const clearFilters = () => {
    resetPaging()
    setBucketInput("")
    set({ bucket: "", op: "", outcome: "", window: "7d" })
  }
  const queryClient = useQueryClient()
  const refreshBase = useRefresh([dataKeys.audit(realmId, effectiveFilters)])
  const auditRefresh = {
    lastUpdated: refreshBase.lastUpdated,
    pending: query.isFetching || refreshBase.pending,
    refresh: async () => {
      const nextNow = Date.now()
      const advancingAnchor = g.live && nextNow !== anchorNow
      const hadCursor = cursor !== undefined
      resetPaging()
      if (advancingAnchor) {
        setAnchorNow(nextNow)
        return
      }
      if (hadCursor) {
        const { cursor: _omit, ...pageOneFilters } = effectiveFilters
        void _omit
        await queryClient.invalidateQueries({
          queryKey: dataKeys.audit(realmId, pageOneFilters),
          exact: true,
        })
        return
      }
      await refreshBase.refresh()
    },
  }

  return (
    <Page className="flex-1">
      <PageHeader
        title="Activity"
        description={
          g.isUserOnly
            ? "Data operations involving nodes you own."
            : "Signed object-storage operations, canary triggers, repairs, and key rotations."
        }
        scope={!g.isUserOnly ? <RealmScope place="page" /> : undefined}
      />

      <DataPanel>
        <SearchRefreshToolbar
          searchValue={bucketInput}
          onSearchChange={(val) => {
            setBucketInput(val)
            if (val === "" && params.bucket !== "") {
              resetPaging()
              set({ bucket: "" })
            }
          }}
          onSearchKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              const next = bucketInput.trim()
              if (next !== params.bucket) {
                resetPaging()
                set({ bucket: next })
              }
            }
          }}
          searchPlaceholder="Exact bucket (Enter)"
          searchLabel="Filter by bucket"
          hasFilters={hasFilters}
          onClearFilters={clearFilters}
          refresh={auditRefresh}
          refreshLabel="Refresh data activity"
        >
          <NativeSelect
            size="sm"
            aria-label="Filter by operation"
            value={params.op}
            onChange={(e) => {
              resetPaging()
              set({ op: e.target.value })
            }}
          >
            <NativeSelectOption value="">All ops</NativeSelectOption>
            {DATA_AUDIT_OPS.map((op) => (
              <NativeSelectOption key={op} value={op}>
                {op}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            aria-label="Filter by outcome"
            value={params.outcome}
            onChange={(e) => {
              resetPaging()
              set({ outcome: e.target.value })
            }}
          >
            <NativeSelectOption value="">All outcomes</NativeSelectOption>
            {DATA_AUDIT_OUTCOMES.map((o) => (
              <NativeSelectOption key={o} value={o}>
                {o}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            aria-label="Time window"
            value={params.window}
            onChange={(e) => {
              resetPaging()
              set({ window: e.target.value })
            }}
          >
            {WINDOWS.map((w) => (
              <NativeSelectOption key={w.key} value={w.key}>
                {w.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SearchRefreshToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
        {query.error ? (
          <div className="p-4">
            <ReadError title="Could not load data activity" error={query.error} retry={query} />
          </div>
        ) : query.isPending && rows.length === 0 ? (
          <div className="p-6">
            <Loading label="Loading data activity" />
          </div>
        ) : rows.length === 0 ? (
          <NoMatch onClear={hasFilters ? clearFilters : undefined}>
            No data operations match.
          </NoMatch>
        ) : (
          <>
            <ul aria-label="Data activity" className="divide-y md:hidden">
              {pageRows.map((op) => (
                <li key={op.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(op)}
                    className="flex min-h-14 w-full flex-col gap-1 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted"
                  >
                    <span className="flex items-center gap-2">
                      <Badge variant="outline" className="font-mono text-xs">{op.op}</Badge>
                      <span className="inline-flex items-center gap-1.5 text-xs">
                        <StatusDot tone={outcomeTone(op.outcome)} />
                        {op.outcome}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground tabular-nums">{ftime(op.observedAt)}</span>
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      <span className="sr-only">Open </span>
                      {op.bucket ?? "—"}{op.objectId ? ` / ${op.objectId}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <Table className="max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Time</TableHead>
                  <TableHead className={tableHead}>Bucket / Object</TableHead>
                  <TableHead className={tableHead}>Op</TableHead>
                  <TableHead className={tableHead}>Outcome</TableHead>
                  <TableHead className={tableHead}>Caller</TableHead>
                  <TableHead className={cn(tableHead, "text-right")}>Bytes</TableHead>
                  <TableHead className={cn(tableHead, "text-right")}>Latency</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.map((op) => {
                    const callerLabel = op.callerAnchorId
                      ? (nodeNameByAnchor.get(op.callerAnchorId) ?? short(op.callerAnchorId))
                      : "—"
                    return (
                      <TableRow
                        key={op.id}
                        {...rowOpenProps(() => setSelected(op))}
                      >
                        <TableCell className={cn(tableCell, "whitespace-nowrap text-xs text-muted-foreground")}>
                          {ftime(op.observedAt)}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <RowOpenButton
                            name={op.bucket ?? op.op}
                            onOpen={() => setSelected(op)}
                            className="block font-medium"
                          >
                            {op.bucket ?? "—"}
                          </RowOpenButton>
                          {op.objectId && (
                            <div className="max-w-xs truncate font-mono text-xs text-muted-foreground">
                              {op.objectId}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={tableCell}>
                          <Badge variant="outline" className="font-mono text-xs">
                            {op.op}
                          </Badge>
                        </TableCell>
                        <TableCell className={tableCell}>
                          <span className="inline-flex items-center gap-2"><StatusDot tone={outcomeTone(op.outcome)} /><span>{op.outcome}</span></span>
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-xs")}>{callerLabel}</TableCell>
                        <TableCell className={cn(tableCell, "text-right tabular-nums")}>
                          {op.bytes > 0 ? formatBytes(op.bytes) : "—"}
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right tabular-nums text-xs")}>
                          {op.latencyMs !== null ? `${op.latencyMs.toFixed(1)} ms` : "—"}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
          </>
        )}
        </div>
        {!query.error && !(query.isPending && rows.length === 0) && rows.length > 0 && <DataPager pager={pager} />}
        {query.data?.nextCursor && (
          <LoadOlder
            what="operations"
            framed
            reading={query.isFetching}
            onLoad={() => {
              setExtraItems(rows)
              setCursor(query.data!.nextCursor!)
            }}
          />
        )}
      </DataPanel>

      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="sm:max-w-md">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <span>{selected.op}</span>
                  <Badge variant="outline" className={toneBadge[outcomeTone(selected.outcome)]}>
                    {selected.outcome}
                  </Badge>
                </SheetTitle>
                <SheetDescription>{ftime(selected.observedAt)}</SheetDescription>
              </SheetHeader>
              <dl className="grid grid-cols-[7.5rem_1fr] gap-y-2.5 px-4 pb-6 text-sm">
                <dt className="text-muted-foreground">Realm</dt>
                <dd>{realmLabel(selected.realmId)}</dd>
                <dt className="text-muted-foreground">Storage node</dt>
                <dd>{selected.nodeId ? (nodeNameById.get(selected.nodeId) ?? short(selected.nodeId)) : "—"}</dd>
                <dt className="text-muted-foreground">Bucket</dt>
                <dd className="font-mono text-xs">{selected.bucket ?? "—"}</dd>
                <dt className="text-muted-foreground">Object</dt>
                <dd className="break-all font-mono text-xs">{selected.objectId ?? "—"}</dd>
                <dt className="text-muted-foreground">Caller</dt>
                <dd className="flex items-center gap-1.5 font-mono text-xs">
                  <span>
                    {selected.callerAnchorId
                      ? (nodeNameByAnchor.get(selected.callerAnchorId) ?? short(selected.callerAnchorId))
                      : "—"}
                  </span>
                  {selected.callerAnchorId && (
                    <CopyButton value={selected.callerAnchorId} label="Copy caller Anchor ID" />
                  )}
                </dd>
                <dt className="text-muted-foreground">Manifest ver.</dt>
                <dd className="font-mono text-xs">{selected.manifestVersion ?? "—"}</dd>
                <dt className="text-muted-foreground">Shard index</dt>
                <dd>{selected.shardIndex !== null ? selected.shardIndex : "—"}</dd>
                <dt className="text-muted-foreground">Bytes</dt>
                <dd>{selected.bytes > 0 ? formatBytes(selected.bytes) : "0 B"}</dd>
                <dt className="text-muted-foreground">Latency</dt>
                <dd>{selected.latencyMs !== null ? `${selected.latencyMs.toFixed(1)} ms` : "—"}</dd>
                <dt className="text-muted-foreground">Rule ID</dt>
                <dd className="break-all font-mono text-xs">{selected.ruleId ?? "—"}</dd>
                <dt className="text-muted-foreground">JIT grant ID</dt>
                <dd className="break-all font-mono text-xs">{selected.grantId ?? "—"}</dd>
                <dt className="text-muted-foreground">PQC suite</dt>
                <dd className="font-mono text-xs">{selected.pqcSuite ?? "—"}</dd>
              </dl>
            </>
          )}
        </SheetContent>
      </Sheet>
    </Page>
  )
}
