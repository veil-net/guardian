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
import { Algorithm } from "@/components/console/class-mark"
import { endpointName, OUTCOME_LABEL, OUTCOME_TONE, PROBE_RESULT } from "@/components/console/certificates/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { InfoTip } from "@/components/console/info-tip"
import { personName } from "@/components/console/protect/vocabulary"
import { dataPanel, dataPanelBody, Meter, Segmented, StatusDot, tableCell, tableHead, tableHeadRow, TableRows } from "@/components/console/primitives"
import { useProbeEndpoint, useRefreshEndpoints, useUnwatchEndpoint } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount, ApiCertificate, ApiEndpoint } from "@/lib/guardian/api-types"
import { ago, daysLeft, fdate, getNow, ms } from "@/lib/guardian/format"
import { timeLeftTone, type Tone } from "@/lib/guardian/tone"

/** The endpoints' status filter: every one, or one status. */
export type EndpointFilter = "all" | "failing" | "passing" | "unreachable"

export const ENDPOINT_FILTERS: EndpointFilter[] = ["all", "failing", "passing", "unreachable"]

const passes = (f: EndpointFilter, e: ApiEndpoint) =>
  f === "all" || (f === "passing" ? e.outcome === "holds" : f === "failing" ? e.outcome === "fails" : e.outcome === "unreachable")

/** What needs someone first: failing, then not answering, then not probed yet, then passing; by name within each. */
const ORDER: (ApiEndpoint["outcome"])[] = ["fails", "unreachable", null, "holds"]
export const byStatus = (a: ApiEndpoint, b: ApiEndpoint) =>
  ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome) || a.host.localeCompare(b.host) || a.port - b.port

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** An endpoint's status as its dot and word, and why, in a few words. */
export function endpointStatus(e: ApiEndpoint): { word: string; tone: Tone; why: string } {
  if (!e.outcome) return { word: "Pending", tone: "muted", why: "Not probed yet" }
  const why =
    e.outcome === "holds"
      ? e.report?.chainValid && e.report.authentication === "pqc"
        ? "Post-quantum key exchange and authentication"
        : "Post-quantum key exchange"
      : sentence(e.report?.problem ?? (e.outcome === "unreachable" ? "No response" : OUTCOME_LABEL[e.outcome]))
  return { word: OUTCOME_LABEL[e.outcome], tone: OUTCOME_TONE[e.outcome], why }
}

/** The class an endpoint authenticates with: the verified chain's, else what it presented. */
export const authClass = (e: ApiEndpoint) => (e.report?.chainValid ? e.report.authentication : e.report?.presentedClass) ?? null

/**
 * Every TLS endpoint this guardian probes: its status as a dot and a word with
 * the reason, the key exchange it agreed and its class, the certificate it
 * serves with how it authenticates, and that certificate's time left (one
 * issued here, joined from the certificates). A manager probes one now and
 * stops watching one, on the row.
 */
export function EndpointTable({
  endpoints,
  certificates,
  people,
  filter,
  onFilter,
}: {
  endpoints: ApiEndpoint[]
  /** The certificates this guardian issued, by serial: what a served one's time left is read from. */
  certificates: Record<string, ApiCertificate> | undefined
  /** The people a role may read, for who added an endpoint. */
  people: Record<string, ApiAccount> | undefined
  filter: EndpointFilter
  onFilter: (filter: EndpointFilter) => void
}) {
  const g = useConsole()
  const refresh = useRefreshEndpoints()
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const pool = endpoints.filter(
    (e) => !q || endpointName(e).toLowerCase().includes(q) || (e.served?.commonName.toLowerCase().includes(q) ?? false)
  )
  const rows = pool.filter((e) => passes(filter, e)).sort(byStatus)
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${q}`)
  const added = (e: ApiEndpoint) => {
    if (e.origin === "issued") return "Added when issued"
    const person = Object.values(people ?? {}).find((p) => p.username === e.addedBy || p.id === e.addedBy)
    return `Added by ${person ? personName(person) : e.addedBy}`
  }

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Host or certificate" label="Search endpoints" />
        <Segmented
          label="Filter endpoints"
          className="max-w-full overflow-x-auto"
          value={filter}
          onValueChange={onFilter}
          items={[
            { value: "all", label: "All", count: pool.length },
            { value: "failing", label: "Failing", count: pool.filter((e) => passes("failing", e)).length },
            { value: "passing", label: "Passing", count: pool.filter((e) => passes("passing", e)).length },
            { value: "unreachable", label: "Unreachable", count: pool.filter((e) => passes("unreachable", e)).length },
          ]}
        />
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          Probed every 6 hours
          <InfoTip label="About probing">
            This guardian performs a TLS handshake every 6 hours and sends no application data. An endpoint passes when its
            key exchange uses ML-KEM, alone or in a hybrid.
          </InfoTip>
        </span>
        <TableRefresh refresh={refresh} label="Refresh endpoints" />
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Endpoints" className="divide-y md:hidden">
          {pageRows.map((e) => {
            const st = endpointStatus(e)
            return (
              <li key={e.id} className="flex flex-col gap-1 px-4 py-3 text-xs">
                <span className="flex items-start gap-3">
                  <span className="min-w-0 flex-1 font-mono text-sm font-medium wrap-anywhere">{endpointName(e)}</span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
                    <StatusDot tone={st.tone} className="size-2" />
                    {st.word}
                  </span>
                </span>
                {e.outcome !== "holds" && <span className="text-muted-foreground">{st.why}</span>}
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  {e.report?.group && <Algorithm name={e.report.group} cls={e.report.groupClass} />}
                  <span className="text-muted-foreground">· probed {ago(e.probedAt)}</span>
                </span>
              </li>
            )
          })}
        </ul>

        <Table className="min-w-260 max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Endpoint</TableHead>
              <TableHead className={cn(tableHead, "w-50")}>Status</TableHead>
              <TableHead className={cn(tableHead, "w-40")}>Key exchange</TableHead>
              <TableHead className={cn(tableHead, "w-56")}>Certificate served</TableHead>
              <TableHead className={cn(tableHead, "w-30")}>Expires</TableHead>
              <TableHead className={cn(tableHead, "w-22")}>Last probed</TableHead>
              <TableHead className={cn(tableHead, "w-18")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${filter}|${pager.page}|${pager.size}`}>
            {pageRows.map((e) => {
              const st = endpointStatus(e)
              const cert = e.served ? certificates?.[e.served.serial] : undefined
              return (
                <TableRow key={e.id} className="hover:bg-muted/50">
                  <TableCell className={cn(tableCell, "whitespace-normal")}>
                    <div className="max-w-80 truncate font-mono text-sm font-medium" title={endpointName(e)}>
                      {endpointName(e)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {added(e)}
                      {e.serverName && (
                        <>
                          {" "}
                          · SNI <span className="font-mono">{e.serverName}</span>
                        </>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className={cn(tableCell, "whitespace-normal")}>
                    <span className="flex flex-col gap-0.5">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <StatusDot tone={st.tone} className="size-2" />
                        {st.word}
                      </span>
                      <span className="text-xs text-muted-foreground">{st.why}</span>
                    </span>
                  </TableCell>
                  <TableCell className={cn(tableCell, "whitespace-normal")}>
                    {e.report?.group ? (
                      <Algorithm stack name={e.report.group} cls={e.report.groupClass} lead={e.report.version && <>{e.report.version} ·</>} />
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className={cn(tableCell, "max-w-56 whitespace-normal")}>
                    <span className="flex min-w-0 flex-col items-start gap-0.5">
                      {e.served ? (
                        <button
                          type="button"
                          title={e.served.commonName}
                          className="max-w-full truncate font-mono text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
                          onClick={() => g.openCertificate(e.served!.serial)}
                        >
                          {e.served.commonName}
                        </button>
                      ) : (
                        <span className="text-xs text-foreground/60">{e.outcome && e.outcome !== "unreachable" ? "Issued externally" : "—"}</span>
                      )}
                      {e.report?.signature && <Algorithm name={e.report.signature} cls={authClass(e)} />}
                    </span>
                  </TableCell>
                  <TableCell className={tableCell}>
                    {cert ? <Expiry c={cert} /> : <span className="text-xs text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className={cn(tableCell, "text-xs text-muted-foreground tabular-nums")}>{ago(e.probedAt)}</TableCell>
                  <TableCell className={tableCell}>{g.can.commission && <EndpointActions e={e} />}</TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {rows.length === 0 && (
          <NoMatch
            onClear={
              filter !== "all" || q
                ? () => {
                    onFilter("all")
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

/** A served certificate's time left: the meter in its level's colour (`timeLeftTone`), the days beside it, the date in its tip. */
function Expiry({ c }: { c: ApiCertificate }) {
  const d = daysLeft(c.notAfter)
  const life = Math.max(1, ms(c.notAfter) - ms(c.notBefore))
  const left = Math.max(0, ms(c.notAfter) - getNow())
  if (c.status === "revoked") return <span className="text-xs text-muted-foreground">Revoked</span>
  return (
    <span className="flex items-center gap-2" title={`${d < 0 ? "Expired" : "Expires"} ${fdate(c.notAfter)}`}>
      <span className="min-w-10 flex-1">
        <Meter value={(left / life) * 100} tone={timeLeftTone(d)} label={`${c.commonName} time left`} />
      </span>
      <span className="w-10 shrink-0 text-right font-mono text-xs">{d < 0 ? "expired" : `${d} d`}</span>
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
              size="icon-sm"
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
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`More actions for ${endpointName(e)}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            variant="destructive"
            onClick={() =>
              // Its row goes with it, and a mutation's own callbacks go with the row: the promise says what happened.
              unwatch.mutateAsync(e.id).then(
                () => g.flash(`Stopped watching ${endpointName(e)}.`),
                (err: Error) => g.flash(err.message)
              )
            }
          >
            Stop watching
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
