"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon, MoreHorizontalIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  CertExpiry,
  CertStatusMark,
  endpointName,
  expiryText,
  PROFILE_LABEL,
  REASON_LABEL,
  STATUS_LABEL,
} from "@/components/console/certificates/vocabulary"
import { Algorithm } from "@/components/console/class-mark"
import { endpointStatus } from "@/components/console/discover/endpoints"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useAddressParams } from "@/components/console/discover/scope"
import {
  dataPanel,
  dataPanelBody,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { certificateFileHref, useRefreshCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuthority, ApiCertificate, ApiEndpoint, CertStatus } from "@/lib/guardian/api-types"
import { fdate, plural } from "@/lib/guardian/format"

type StatusFilter = "all" | CertStatus
type KeyFilter = "any" | "pqc" | "classical"

const STATUSES: StatusFilter[] = ["all", "valid", "expiring", "expired", "revoked"]
const KEYS: KeyFilter[] = ["any", "pqc", "classical"]

/** What the Certificates page's address holds: its status, key and authority, so a link opens any of them. */
export interface CertificatesParams {
  status: StatusFilter
  key: KeyFilter
  authority: string
}

/** The Certificates page with these choices: what a link to it says. */
export function certificatesHref(p: Partial<CertificatesParams>) {
  const q = new URLSearchParams()
  if (p.status && p.status !== "all") q.set("status", p.status)
  if (p.key && p.key !== "any") q.set("key", p.key)
  if (p.authority && p.authority !== "all") q.set("authority", p.authority)
  const s = q.toString()
  return `/manage/certificates${s ? `?${s}` : ""}`
}

const parse = (sp: URLSearchParams): CertificatesParams => ({
  status: STATUSES.find((s) => s === sp.get("status")) ?? "all",
  key: KEYS.find((k) => k === sp.get("key")) ?? "any",
  authority: sp.get("authority") || "all",
})

/** A filter's test: "valid" counts what has not lapsed or been revoked, expiring among it. */
const inStatus = (f: StatusFilter, c: ApiCertificate) =>
  f === "all" || (f === "valid" ? c.status === "valid" || c.status === "expiring" : c.status === f)

/** What a served-on endpoint's status leads to: TLS endpoints narrowed to that status. */
export const endpointsHref = (e: Pick<ApiEndpoint, "outcome">) =>
  `/discover/endpoints${e.outcome === "fails" ? "?filter=failing" : e.outcome === "holds" ? "?filter=passing" : e.outcome === "unreachable" ? "?filter=unreachable" : ""}`

/** The page's line: how many certificates from how many authorities, and what has lapsed or ends soon. */
export function certificatesSummary(certs: ApiCertificate[], authorities: number) {
  const expired = certs.filter((c) => c.status === "expired").length
  const expiring = certs.filter((c) => c.status === "expiring").length
  const from = `${plural(certs.length, "certificate")} from ${plural(authorities, "authority", "authorities")}`
  if (!expired && !expiring) return `${from}; none expired or expiring within 30 days.`
  return `${from}; ${[expired && `${expired} expired`, expiring && `${expiring} ${expiring === 1 ? "expires" : "expire"} within 30 days`]
    .filter(Boolean)
    .join(" and ")}.`
}

/**
 * Every certificate the authorities here issued, soonest to end first: its
 * names and profile, its key and class, its time left in the time-left colour,
 * its status, and where it is served with how the latest probe went.
 */
export function CertificateTable({
  certs,
  authorities,
  endpoints,
}: {
  certs: ApiCertificate[]
  authorities: ApiAuthority[]
  endpoints: ApiEndpoint[]
}) {
  const g = useConsole()
  const refresh = useRefreshCertificates()
  const [query, setQuery] = React.useState("")
  const [params, set] = useAddressParams(parse, certificatesHref)
  const { status, key } = params
  const authority = authorities.some((a) => a.id === params.authority) ? params.authority : "all"
  const probed = new Map(endpoints.map((e) => [e.id, e]))

  const q = query.trim().toLowerCase()
  const matches = (c: ApiCertificate) =>
    !q ||
    c.commonName.toLowerCase().includes(q) ||
    c.names.some((n) => n.toLowerCase().includes(q)) ||
    c.serial.toLowerCase().replace(/:/g, "").includes(q.replace(/:/g, ""))
  const ofKey = (c: ApiCertificate) => key === "any" || c.keyClass === key
  const ofAuthority = (c: ApiCertificate) => authority === "all" || c.authorityId === authority
  const pool = certs.filter((c) => matches(c) && ofKey(c) && ofAuthority(c))
  const keyPool = certs.filter((c) => matches(c) && ofAuthority(c) && inStatus(status, c))
  const rows = pool.filter((c) => inStatus(status, c))
  const { pageRows, pager } = usePager(rows, 10, `${status}|${key}|${authority}|${q}`)
  const narrowed = status !== "all" || key !== "any" || authority !== "all" || q !== ""
  const clear = () => {
    setQuery("")
    set({ status: "all", key: "any", authority: "all" })
  }

  return (
    <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Name, address or serial" label="Search certificates" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Status"
          value={status}
          onValueChange={(s) => set({ status: s })}
          items={STATUSES.map((s) => ({
            value: s,
            label: s === "all" ? "All" : STATUS_LABEL[s],
            count: pool.filter((c) => inStatus(s, c)).length,
          }))}
        />
        <NativeSelect size="sm" aria-label="Key" className="max-sm:w-full sm:w-40" value={key} onChange={(e) => set({ key: e.target.value as KeyFilter })}>
          <NativeSelectOption value="any">Any key</NativeSelectOption>
          <NativeSelectOption value="pqc">Post-quantum keys · {keyPool.filter((c) => c.keyClass === "pqc").length}</NativeSelectOption>
          <NativeSelectOption value="classical">Classical keys · {keyPool.filter((c) => c.keyClass === "classical").length}</NativeSelectOption>
        </NativeSelect>
        {authorities.length > 1 && (
          <NativeSelect size="sm" aria-label="Authority" className="max-sm:w-full sm:w-48" value={authority} onChange={(e) => set({ authority: e.target.value })}>
            <NativeSelectOption value="all">All authorities</NativeSelectOption>
            {authorities.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {a.issuer}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {narrowed && rows.length > 0 && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear filters
          </Button>
        )}
        <TableRefresh refresh={refresh} label="Refresh certificates" />
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Certificates" className="divide-y md:hidden">
          {pageRows.map((c) => (
            <li key={c.serial}>
              <CertificateListItem c={c} onOpen={() => g.openCertificate(c.serial)} />
            </li>
          ))}
        </ul>

        <Table className="min-w-240 max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Certificate</TableHead>
              <TableHead className={cn(tableHead, "w-34")}>Key</TableHead>
              <TableHead className={cn(tableHead, "w-44")}>Time left</TableHead>
              <TableHead className={cn(tableHead, "w-36")}>Status</TableHead>
              <TableHead className={cn(tableHead, "w-56")}>Served on</TableHead>
              <TableHead className={cn(tableHead, "w-14")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${status}|${key}|${authority}|${pager.page}|${pager.size}`}>
            {pageRows.map((c) => {
              const openIt = () => g.openCertificate(c.serial)
              const open = rowOpenProps(openIt)
              const revoked = c.status === "revoked"
              const others = c.names.filter((n) => n !== c.commonName).length
              return (
                <TableRow key={c.serial} {...open} className={cn(open.className, "hover:bg-muted")}>
                  <TableCell className={tableCell}>
                    <div className="min-w-0">
                      <RowOpenButton name={c.commonName} onOpen={openIt} className={cn("block font-mono font-medium", revoked && "text-foreground/60")}>
                        {c.commonName}
                      </RowOpenButton>
                      <div className="truncate text-xs text-muted-foreground">
                        {PROFILE_LABEL[c.profile]} · {c.issuer}
                        {others > 0 && ` · +${plural(others, "name")}`}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className={tableCell}>
                    <Algorithm name={c.keyAlgorithm} cls={c.keyClass} stack />
                  </TableCell>
                  <TableCell className={tableCell}>
                    <CertExpiry c={c} date />
                  </TableCell>
                  <TableCell className={tableCell}>
                    <span className="flex flex-col gap-0.5">
                      <CertStatusMark c={c} />
                      {revoked && <span className="text-xs text-muted-foreground">{revokedWhy(c)}</span>}
                    </span>
                  </TableCell>
                  <TableCell className={cn(tableCell, "max-w-56")}>
                    {c.servedOn.length ? (
                      c.servedOn.map((ref) => {
                        const e = probed.get(ref.id)
                        const st = e ? endpointStatus(e) : null
                        return (
                          <span key={ref.id} className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate font-mono text-xs" title={endpointName(ref)}>
                              {endpointName(ref)}
                            </span>
                            {e && st && (
                              <Link
                                href={endpointsHref(e)}
                                onClick={(ev) => ev.stopPropagation()}
                                className="flex min-w-0 items-center gap-1.5 text-xs text-foreground/60 underline-offset-4 outline-none hover:underline focus-visible:underline"
                              >
                                <StatusDot tone={st.tone} className="size-2" />
                                <span className="truncate" title={e.outcome === "fails" ? `${st.word}: ${st.why}` : undefined}>
                                  {st.word}
                                  {e.outcome === "fails" ? `: ${st.why.charAt(0).toLowerCase()}${st.why.slice(1)}` : ""}
                                </span>
                                <span className="sr-only"> on {endpointName(ref)}</span>
                              </Link>
                            )}
                          </span>
                        )
                      })
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className={tableCell}>
                    <span className="flex items-center justify-end gap-1">
                      <CertificateActions c={c} />
                      <ChevronRightIcon
                        aria-hidden
                        className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground"
                      />
                    </span>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {rows.length === 0 && <NoMatch onClear={narrowed ? clear : undefined}>No certificate matches.</NoMatch>}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

/** Why a revoked certificate ended: when, and the reason. */
const revokedWhy = (c: ApiCertificate) =>
  `${c.revokedAt ? fdate(c.revokedAt) : "Revoked"}${c.revocationReason ? ` · ${REASON_LABEL[c.revocationReason] ?? c.revocationReason}` : ""}`

/** The row's menu: open it, take a copy, renew or revoke it, as the role may. */
function CertificateActions({ c }: { c: ApiCertificate }) {
  const g = useConsole()
  const changeable = c.status !== "revoked" && c.mayChange
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon" aria-label={`More for ${c.commonName}`} onClick={(e) => e.stopPropagation()} />}
            />
          }
        >
          <MoreHorizontalIcon />
        </TooltipTrigger>
        <TooltipContent>More for {c.commonName}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuItem onClick={() => g.openCertificate(c.serial)}>Open</DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(c.serial, "pem")} download />}>Download PEM</DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(c.serial, "chain")} download />}>Download PEM with chain</DropdownMenuItem>
        {g.can.pkiManage && changeable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => g.openModal({ kind: "renew-certificate", serial: c.serial })}>Renew…</DropdownMenuItem>
          </>
        )}
        {g.can.pkiManage && changeable && (
          <DropdownMenuItem variant="destructive" onClick={() => g.openModal({ kind: "revoke-certificate", serial: c.serial })}>
            Revoke…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One certificate on a phone: the whole row opens it, with its status, key and time left. */
export function CertificateListItem({ c, onOpen }: { c: ApiCertificate; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted"
    >
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 font-mono text-sm font-medium wrap-anywhere">
            <span className="sr-only">Open </span>
            {c.commonName}
          </span>
          <CertStatusMark c={c} className="shrink-0" />
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
          <Algorithm name={c.keyAlgorithm} cls={c.keyClass} />
          <span className="text-muted-foreground">· {expiryText(c)}</span>
          <span className="text-muted-foreground">· {PROFILE_LABEL[c.profile]}</span>
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
