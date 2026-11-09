"use client"

import * as React from "react"
import { cn } from "cn"
import { MoreHorizontalIcon, RefreshCwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  endpointName,
  OUTCOME_LABEL,
  PROBE_RESULT,
  OUTCOME_TONE,
  requirementText,
} from "@/components/console/certificates/vocabulary"
import { ClassMark } from "@/components/console/class-mark"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { InfoTip } from "@/components/console/info-tip"
import { dataPanel, dataPanelBody, Segmented, StatusDot, tableCell, tableHead, tableHeadRow, TableRows } from "@/components/console/primitives"
import { useProbeAll, useProbeEndpoint, useRefreshEndpoints, useUnwatchEndpoint } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiEndpoint } from "@/lib/guardian/api-types"
import { ago } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"

type Filter = "all" | "failing" | "holding"

const passes = (f: Filter, e: ApiEndpoint) =>
  f === "all" || (f === "holding" ? e.outcome === "holds" : e.outcome !== null && e.outcome !== "holds")

/**
 * Every TLS endpoint this guardian probes, and whether each negotiates
 * post-quantum key exchange. A manager watches one, probes one or all now,
 * and stops watching one.
 */
export function EndpointTable({ endpoints, initial = "all" }: { endpoints: ApiEndpoint[]; initial?: Filter }) {
  const g = useConsole()
  const refresh = useRefreshEndpoints()
  const probeAll = useProbeAll()
  const [query, setQuery] = React.useState("")
  const [filter, setFilter] = React.useState<Filter>(initial)
  const q = query.trim().toLowerCase()
  const pool = endpoints.filter(
    (e) => !q || endpointName(e).toLowerCase().includes(q) || (e.served?.commonName.toLowerCase().includes(q) ?? false)
  )
  const rows = pool.filter((e) => passes(filter, e))
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${q}`)

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Host or certificate" label="Search endpoints" />
        <Segmented
          label="Filter endpoints"
          listClassName="max-sm:w-full"
          value={filter}
          onValueChange={setFilter}
          items={[
            { value: "all", label: "All", count: pool.length },
            { value: "failing", label: "Failing", count: pool.filter((e) => passes("failing", e)).length },
            { value: "holding", label: "Passing", count: pool.filter((e) => passes("holding", e)).length },
          ]}
        />
        <TableRefresh refresh={refresh} label="Refresh endpoints" />
        {g.can.commission && (
          <Button
            size="sm"
            variant="outline"
            disabled={probeAll.isPending || endpoints.length === 0}
            className="data-disabled:opacity-50"
            onClick={() =>
              probeAll.mutate(undefined, {
                onSuccess: (list) => g.flash(`Probed ${list.length} endpoint${list.length === 1 ? "" : "s"}.`),
                onError: (e) => g.flash(e.message),
              })
            }
          >
            {probeAll.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
            {probeAll.isPending ? "Probing…" : "Probe all"}
          </Button>
        )}
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          Requirement: post-quantum key exchange
          <InfoTip label="About probing">
            This guardian performs a TLS handshake every 6 hours and sends no application data. The requirement holds when the
            key exchange uses ML-KEM, alone or in a hybrid.
          </InfoTip>
        </span>
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Endpoints" className="divide-y md:hidden">
          {pageRows.map((e) => (
            <li key={e.id} className="flex items-start gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1 text-xs">
                <span className="block font-mono text-sm font-medium wrap-anywhere">{endpointName(e)}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  {e.report?.group && (
                    <>
                      <span className="font-mono">{e.report.group}</span>
                      <ClassMark cls={e.report.groupClass} />
                    </>
                  )}
                  <span className="text-muted-foreground">· probed {ago(e.probedAt)}</span>
                </span>
              </span>
              <Requirement e={e} short />
            </li>
          ))}
        </ul>

        <Table className="min-w-230 max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Endpoint</TableHead>
              <TableHead className={cn(tableHead, "w-36")}>Certificate</TableHead>
              <TableHead className={cn(tableHead, "w-10")}>TLS</TableHead>
              <TableHead className={cn(tableHead, "w-50")}>Key exchange</TableHead>
              <TableHead className={cn(tableHead, "w-36")}>Authentication</TableHead>
              <TableHead className={cn(tableHead, "w-40")}>Requirement</TableHead>
              <TableHead className={cn(tableHead, "w-18")}>Probed</TableHead>
              <TableHead className={cn(tableHead, "w-20")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${filter}|${pager.page}|${pager.size}`}>
            {pageRows.map((e) => (
              <TableRow key={e.id} className="hover:bg-muted">
                <TableCell className={tableCell}>
                  <div className="font-mono text-sm font-medium">{endpointName(e)}</div>
                  {e.serverName && <div className="font-mono text-xs text-muted-foreground">SNI {e.serverName}</div>}
                </TableCell>
                <TableCell className={cn(tableCell, "max-w-36 text-xs")}>
                  {e.served ? (
                    <button
                      type="button"
                      title={e.served.commonName}
                      className="max-w-full truncate font-mono text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"
                      onClick={() => g.openCertificate(e.served!.serial)}
                    >
                      {e.served.commonName}
                    </button>
                  ) : (
                    <span className="text-muted-foreground">{e.outcome && e.outcome !== "unreachable" ? "Issued externally" : "—"}</span>
                  )}
                </TableCell>
                <TableCell className={cn(tableCell, "font-mono text-xs")}>{e.report?.version?.replace("TLS ", "") ?? "—"}</TableCell>
                <TableCell className={tableCell}>
                  {e.report?.group ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-mono">{e.report.group}</span>
                      <ClassMark cls={e.report.groupClass} />
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className={tableCell}>
                  {e.report?.signature ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-mono">{e.report.signature}</span>
                      <ClassMark cls={e.report.chainValid ? e.report.authentication : e.report.presentedClass} />
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className={tableCell}>
                  <Requirement e={e} />
                </TableCell>
                <TableCell className={cn(tableCell, "text-xs text-muted-foreground")}>{ago(e.probedAt)}</TableCell>
                <TableCell className={tableCell}>
                  {g.can.commission && <EndpointActions e={e} />}
                </TableCell>
              </TableRow>
            ))}
          </TableRows>
        </Table>
        {rows.length === 0 && (
          <NoMatch
            onClear={
              filter !== "all" || q
                ? () => {
                    setFilter("all")
                    setQuery("")
                  }
                : undefined
            }
          >
            {endpoints.length ? "No endpoint matches." : "No endpoint is watched yet."}
          </NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

function Requirement({ e, short = false }: { e: ApiEndpoint; short?: boolean }) {
  if (!e.outcome) return <span className="text-xs text-muted-foreground">Pending</span>
  const tone = OUTCOME_TONE[e.outcome]
  return (
    <span className={cn("flex min-w-0 flex-col text-xs", short && "shrink-0 items-end")}>
      <span className={cn("inline-flex items-center gap-1.5 font-medium", toneText[tone])}>
        <StatusDot tone={tone} />
        {OUTCOME_LABEL[e.outcome]}
      </span>
      {!short && e.outcome !== "holds" && <span className="text-muted-foreground wrap-anywhere">{requirementText(e)}</span>}
    </span>
  )
}

function EndpointActions({ e }: { e: ApiEndpoint }) {
  const g = useConsole()
  const probe = useProbeEndpoint()
  const unwatch = useUnwatchEndpoint()
  return (
    <div className="flex items-center justify-end gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon"
              variant="ghost"
              disabled={probe.isPending}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              aria-label={`Probe ${endpointName(e)} now`}
              onClick={() =>
                probe.mutate(e.id, {
                  onSuccess: (x) =>
                    g.flash(`${endpointName(x)} probed: ${x.outcome ? PROBE_RESULT[x.outcome] : "no result"}.`),
                  onError: (err) => g.flash(err.message),
                })
              }
            />
          }
        >
          {probe.isPending ? <Spinner /> : <RefreshCwIcon />}
        </TooltipTrigger>
        <TooltipContent>Probe now</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More actions for ${endpointName(e)}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            variant="destructive"
            onClick={() =>
              unwatch.mutate(e.id, {
                onSuccess: () => g.flash(`Stopped watching ${endpointName(e)}.`),
                onError: (err) => g.flash(err.message),
              })
            }
          >
            Stop watching
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
