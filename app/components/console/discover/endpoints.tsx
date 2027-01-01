"use client"

import * as React from "react"
import { cn } from "cn"
import { GlobeIcon, MoreHorizontalIcon, RefreshCwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { cnOf, endpointName, OUTCOME_LABEL, OUTCOME_TONE, PROBE_RESULT } from "@/components/console/certificates/vocabulary"

/** The probes' outcomes in severity order, with what has not been probed yet. */
export function endpointParts(endpoints: { outcome: "holds" | "fails" | "unreachable" | null }[]) {
  const count = (o: "holds" | "fails" | "unreachable" | null) => endpoints.filter((e) => e.outcome === o).length
  return [
    { key: "holds", word: OUTCOME_LABEL.holds, n: count("holds"), tone: OUTCOME_TONE.holds },
    { key: "fails", word: OUTCOME_LABEL.fails, n: count("fails"), tone: OUTCOME_TONE.fails },
    { key: "unreachable", word: OUTCOME_LABEL.unreachable, n: count("unreachable"), tone: OUTCOME_TONE.unreachable },
    ...(count(null) ? [{ key: "new", word: "Pending", n: count(null), tone: "muted" as const }] : []),
  ]
}
import { ConsequenceList } from "@/components/console/consequence-list"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import { personName } from "@/components/console/protect/vocabulary"
import {
  dataPanel,
  dataPanelBody,
  Meter,
  ReasonTooltip,
  Segmented,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { emptyCard, EmptyState } from "@/components/console/states"
import { useLatest, useMountedRef } from "@/hooks/use-latest"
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

/** The span of the certificate an endpoint serves, and whether it was revoked. */
export interface ServedTerm {
  notBefore: string
  notAfter: string
  revoked: boolean
  /** What its meter is called: the certificate's name, or the endpoint's for one from elsewhere. */
  name: string
}

/**
 * When the certificate an endpoint serves runs out. One issued here is read
 * from its record, which also knows a revocation; any other from the probe,
 * which dates the leaf the server sent whether or not its chain verified
 * (conflux 1.1.0 and later). Null where neither says: an endpoint not reached
 * or not probed yet, or probed by an older conflux.
 */
export function servedTerm(e: ApiEndpoint, certificates: Record<string, ApiCertificate> | undefined): ServedTerm | null {
  const cert = e.served ? certificates?.[e.served.serial] : undefined
  if (cert) return { notBefore: cert.notBefore, notAfter: cert.notAfter, revoked: cert.status === "revoked", name: cert.commonName }
  const r = e.report
  if (r?.leafNotBefore && r.leafNotAfter) return { notBefore: r.leafNotBefore, notAfter: r.leafNotAfter, revoked: false, name: `${endpointName(e)} certificate` }
  return null
}

/**
 * Who issued the certificate an endpoint serves from elsewhere, as the probe
 * named them, the way an issued certificate's issuer is named: its CN, else its
 * whole DN. Null for one from here, which its own name stands for.
 */
const issuerOf = (e: ApiEndpoint) => (!e.served && e.report?.leafIssuer ? cnOf(e.report.leafIssuer) : null)

/**
 * Every TLS endpoint this guardian probes: its status as a dot and a word with
 * the reason, the key exchange it agreed and its class, the certificate it
 * serves with how it authenticates, and that certificate's time left: one
 * issued here joined from the certificates, any other named by its issuer and
 * dated from the probe (`servedTerm`). A manager probes one now and stops
 * watching one, on the row.
 */
export function EndpointTable({
  endpoints,
  certificates,
  people,
  filter,
  onFilter,
  unavailable,
}: {
  endpoints: ApiEndpoint[]
  /** The certificates this guardian issued, by serial: what a served one's time left is read from, before the probe's. */
  certificates: Record<string, ApiCertificate> | undefined
  /** The people a role may read, for who added an endpoint. */
  people: Record<string, ApiAccount> | undefined
  filter: EndpointFilter
  onFilter: (filter: EndpointFilter) => void
  unavailable?: string | null
}) {
  const g = useConsole()
  const refresh = useRefreshEndpoints()
  const [query, setQuery] = React.useState("")
  const [stoppingState, setStoppingState] = React.useState<ApiEndpoint | null>(null)
  const [stopping, forgetStopping] = useLatest(stoppingState)
  const q = query.trim().toLowerCase()
  const pool = endpoints.filter(
    (e) =>
      !q ||
      endpointName(e).toLowerCase().includes(q) ||
      (e.served?.commonName.toLowerCase().includes(q) ?? false) ||
      (issuerOf(e)?.toLowerCase().includes(q) ?? false)
  )
  const rows = pool.filter((e) => passes(filter, e)).sort(byStatus)
  const { pageRows, pager } = usePager(rows, 10, `${filter}|${q}`)
  const added = (e: ApiEndpoint) => {
    if (e.origin === "issued") return "Added when issued"
    const person = Object.values(people ?? {}).find((p) => p.username === e.addedBy || p.id === e.addedBy)
    return `Added by ${person ? personName(person) : e.addedBy}`
  }

  if (endpoints.length === 0) {
    return (
      <EmptyState icon={<GlobeIcon />} title="No endpoints watched" className={emptyCard}>
        Watch a TLS endpoint to probe its post-quantum key exchange and served certificate every 6 hours.
      </EmptyState>
    )
  }

  return (
    <>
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
              <li key={e.id} className="flex flex-col gap-1.5 px-4 py-3 text-xs">
                <span className="flex items-start gap-2">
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
                {(e.served || g.can.pkiManage) && (
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    {e.served ? (
                      <button
                        type="button"
                        className="min-w-0 truncate font-mono text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
                        onClick={() => g.openCertificate(e.served!.serial)}
                      >
                        {e.served.commonName}
                      </button>
                    ) : (
                      <span />
                    )}
                    {g.can.pkiManage && (
                      <EndpointActions e={e} unavailable={unavailable} onStop={() => setStoppingState(e)} touch />
                    )}
                  </div>
                )}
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
              const term = servedTerm(e, certificates)
              const issuer = issuerOf(e)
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
                      ) : issuer ? (
                        <span className="max-w-full truncate text-xs" title={e.report?.leafIssuer}>
                          <span className="text-foreground/60">Issued by </span>
                          <span className="font-mono font-medium">{issuer}</span>
                        </span>
                      ) : (
                        <span className="text-xs text-foreground/60">{e.outcome && e.outcome !== "unreachable" ? "Issued externally" : "—"}</span>
                      )}
                      {e.report?.signature && <Algorithm name={e.report.signature} cls={authClass(e)} />}
                    </span>
                  </TableCell>
                  <TableCell className={tableCell}>
                    {term ? <Expiry term={term} /> : <span className="text-xs text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className={cn(tableCell, "text-xs text-muted-foreground tabular-nums")}>{ago(e.probedAt)}</TableCell>
                  <TableCell className={tableCell}>
                    {g.can.pkiManage && <EndpointActions e={e} unavailable={unavailable} onStop={() => setStoppingState(e)} />}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {rows.length === 0 && (
          <NoMatch
            detail={narrowedBy(query, [filter !== "all" && `Status: ${sentence(filter)}`])}
            onClear={
              filter !== "all" || q
                ? () => {
                    onFilter("all")
                    setQuery("")
                  }
                : undefined
            }
          >
            No endpoint matches.
          </NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
    <Dialog
      open={stoppingState !== null}
      onOpenChange={(o) => !o && setStoppingState(null)}
      onOpenChangeComplete={(o) => !o && forgetStopping()}
    >
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {stopping && (
          <StopWatchingForm
            key={stopping.id}
            e={stopping}
            onDone={() => setStoppingState((cur) => (cur?.id === stopping.id ? null : cur))}
          />
        )}
      </DialogContent>
    </Dialog>
    </>
  )
}

/**
 * A served certificate's time left, issued here or not: the meter in its
 * level's colour (`timeLeftTone`), the days beside it, the date in its tip.
 */
function Expiry({ term }: { term: ServedTerm }) {
  const d = daysLeft(term.notAfter)
  const life = Math.max(1, ms(term.notAfter) - ms(term.notBefore))
  const left = Math.max(0, ms(term.notAfter) - getNow())
  if (term.revoked) return <span className="text-xs text-muted-foreground">Revoked</span>
  return (
    <span className="flex items-center gap-2" title={`${d < 0 ? "Expired" : "Expires"} ${fdate(term.notAfter)}`}>
      <span className="min-w-10 flex-1">
        <Meter value={(left / life) * 100} tone={timeLeftTone(d)} label={`${term.name} time left`} />
      </span>
      <span className="w-12 shrink-0 text-right font-mono text-xs">{d < 0 ? "Expired" : `${d} d`}</span>
    </span>
  )
}

function EndpointActions({
  e,
  unavailable,
  onStop,
  touch = false,
}: {
  e: ApiEndpoint
  unavailable?: string | null
  onStop: () => void
  touch?: boolean
}) {
  const g = useConsole()
  const probe = useProbeEndpoint()
  const mounted = useMountedRef()
  const probeInFlightRef = React.useRef(false)
  const btnSize = touch ? "icon" : "icon-sm"

  async function runProbe() {
    if (probe.isPending || probeInFlightRef.current || !!unavailable) return
    probeInFlightRef.current = true
    try {
      const x = await probe.mutateAsync(e.id)
      if (mounted.current) g.flash(`${endpointName(x)} probed: ${x.outcome ? PROBE_RESULT[x.outcome] : "no result"}.`)
    } catch (err) {
      if (mounted.current) g.flash(err instanceof Error ? err.message : String(err))
    } finally {
      probeInFlightRef.current = false
    }
  }

  const probeBtn = (
    <Button
      size={btnSize}
      variant="ghost"
      disabled={probe.isPending || !!unavailable}
      focusableWhenDisabled
      className="data-disabled:opacity-50"
      aria-label={`Probe ${endpointName(e)} now`}
      onClick={() => void runProbe()}
    >
      {probe.isPending ? <Spinner aria-hidden /> : <RefreshCwIcon />}
    </Button>
  )
  return (
    <div className="flex items-center justify-end gap-1">
      <ReasonTooltip reason={unavailable ?? "Probe now"}>{probeBtn}</ReasonTooltip>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={<Button variant="ghost" size={btnSize} aria-label={`More actions for ${endpointName(e)}`} />}
              />
            }
          >
            <MoreHorizontalIcon />
          </TooltipTrigger>
          <TooltipContent>More actions</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onClick={onStop}>
            Stop watching…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function StopWatchingForm({ e, onDone }: { e: ApiEndpoint; onDone: () => void }) {
  const g = useConsole()
  const unwatch = useUnwatchEndpoint()
  const [error, setError] = React.useState("")
  const mounted = useMountedRef()
  const confirmInFlightRef = React.useRef(false)

  async function confirm() {
    if (unwatch.isPending || confirmInFlightRef.current) return
    confirmInFlightRef.current = true
    setError("")
    try {
      await unwatch.mutateAsync(e.id)
      if (mounted.current) {
        g.flash(`Stopped watching ${endpointName(e)}.`)
        onDone()
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      confirmInFlightRef.current = false
    }
  }

  return (
    <>
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Stop watching {endpointName(e)}?</DialogTitle>
        <DialogDescription>Removes this endpoint from periodic post-quantum TLS probing.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: `${endpointName(e)} is no longer probed and its probe history is removed.` },
              { key: "kept", when: "Kept", what: "Any certificate issued by this guardian remains untouched in Manage." },
              { key: "undo", when: "Undo", what: "Watch the endpoint again at any time from TLS endpoints." },
            ]}
          />
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <PendingButton
          variant="destructive"
          pending={unwatch.isPending}
          pendingLabel="Stopping…"
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          Stop watching
        </PendingButton>
      </DialogFooter>
    </>
  )
}
