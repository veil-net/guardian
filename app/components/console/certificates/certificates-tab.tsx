"use client"

import * as React from "react"
import { cn } from "cn"
import { ChevronRightIcon, DownloadIcon, MoreHorizontalIcon } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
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
import {
  CertStatusMark,
  endpointName,
  expiryNote,
  expiryText,
  PROFILE_LABEL,
  STATUS_LABEL,
} from "@/components/console/certificates/vocabulary"
import { ClassMark } from "@/components/console/class-mark"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { useAddressParams } from "@/components/console/discover/scope"
import {
  dataPanel,
  dataPanelBody,
  FigureStrip,
  Meter,
  RowOpenButton,
  rowOpenProps,
  Segmented,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { certificateFileHref, certificatesCsvHref, useRefreshCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuthority, ApiCertificate, ApiEndpoint, CertStatus } from "@/lib/guardian/api-types"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"

type StatusFilter = "all" | CertStatus
type KeyFilter = "any" | "pqc" | "classical"

const STATUSES: StatusFilter[] = ["all", "valid", "expiring", "revoked", "expired"]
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

/** The figures over the table: what is valid, what ends soon, how much is quantum-safe, and what fails. */
export function CertificateStats({
  certs,
  authorities,
  endpoints,
  onEndpoints,
}: {
  certs: ApiCertificate[]
  authorities: ApiAuthority[]
  endpoints: ApiEndpoint[]
  onEndpoints: string
}) {
  const live = certs.filter((c) => c.status === "valid" || c.status === "expiring")
  const expiring = certs.filter((c) => c.status === "expiring").sort((a, b) => a.notAfter.localeCompare(b.notAfter))
  const safe = certs.filter((c) => c.authentication === "pqc").length
  const probed = endpoints.filter((e) => e.outcome !== null)
  const failing = probed.filter((e) => e.outcome !== "holds").length
  const soonest = expiring[0]
  return (
    <FigureStrip
      label="At a glance"
      className="sm:grid-cols-2 lg:grid-cols-4"
      figures={[
        {
          key: "valid",
          label: "Issued and valid",
          value: live.length,
          of: `of ${certs.length}`,
          note: `Across ${authorities.length} authorit${authorities.length === 1 ? "y" : "ies"}`,
          href: certificatesHref({ status: "valid" }),
        },
        {
          key: "expiring",
          label: "Expiring in 30 days",
          value: expiring.length,
          tone: expiring.length ? "warn" : "default",
          note: soonest ? `Soonest: ${soonest.commonName.split(".").slice(0, 2).join(".")}, in ${plural(daysLeft(soonest.notAfter), "day")}` : "None",
          href: certificatesHref({ status: "expiring" }),
        },
        {
          key: "safe",
          label: "Quantum-safe authentication",
          info: {
            label: "About quantum-safe authentication",
            text: "Signed with ML-DSA from root to leaf, so no certificate in the chain can be forged by a quantum computer.",
          },
          value: safe,
          of: `of ${certs.length}`,
          children: <Meter value={certs.length ? (safe / certs.length) * 100 : 0} tone="ok" label="Quantum-safe share" className="mt-1" />,
        },
        {
          key: "endpoints",
          label: "Endpoints failing post-quantum",
          value: failing,
          of: `of ${probed.length}`,
          tone: failing ? "bad" : "default",
          note: "Of the endpoints probed",
          href: onEndpoints,
        },
      ]}
    />
  )
}

/** Every certificate the authorities here issued, soonest to end first. */
export function CertificateTable({ certs, authorities }: { certs: ApiCertificate[]; authorities: ApiAuthority[] }) {
  const g = useConsole()
  const refresh = useRefreshCertificates()
  const [query, setQuery] = React.useState("")
  const [params, set] = useAddressParams(parse, certificatesHref)
  const { status, key } = params
  const authority = authorities.some((a) => a.id === params.authority) ? params.authority : "all"

  const q = query.trim().toLowerCase()
  const narrowedBy = (c: ApiCertificate) =>
    (key === "any" || c.keyClass === key) &&
    (authority === "all" || c.authorityId === authority) &&
    (!q ||
      c.commonName.toLowerCase().includes(q) ||
      c.names.some((n) => n.toLowerCase().includes(q)) ||
      c.serial.toLowerCase().replace(/:/g, "").includes(q.replace(/:/g, "")))
  const pool = certs.filter(narrowedBy)
  const rows = pool.filter((c) => inStatus(status, c))
  const { pageRows, pager } = usePager(rows, 10, `${status}|${key}|${authority}|${q}`)
  const narrowed = status !== "all" || key !== "any" || authority !== "all" || q !== ""
  const clear = () => {
    setQuery("")
    set({ status: "all", key: "any", authority: "all" })
  }

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Name, address or serial" label="Search certificates" />
        <Segmented
          className="max-w-full overflow-x-auto"
          listClassName="max-sm:w-full"
          label="Status"
          value={status}
          onValueChange={(s) => set({ status: s })}
          items={STATUSES.map((s) => ({
            value: s,
            label: s === "all" ? "All" : STATUS_LABEL[s],
            count: pool.filter((c) => inStatus(s, c)).length,
          }))}
        />
        <NativeSelect size="sm" aria-label="Key" value={key} onChange={(e) => set({ key: e.target.value as KeyFilter })}>
          <NativeSelectOption value="any">Any key</NativeSelectOption>
          <NativeSelectOption value="pqc">Quantum-safe keys</NativeSelectOption>
          <NativeSelectOption value="classical">Classical keys</NativeSelectOption>
        </NativeSelect>
        {authorities.length > 1 && (
          <NativeSelect size="sm" aria-label="Authority" value={authority} onChange={(e) => set({ authority: e.target.value })}>
            <NativeSelectOption value="all">All authorities</NativeSelectOption>
            {authorities.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {a.issuer}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        <TableRefresh refresh={refresh} label="Refresh certificates" />
        <a href={certificatesCsvHref} download className={buttonVariants({ variant: "outline", size: "sm" })}>
          <DownloadIcon data-icon="inline-start" />
          Export CSV
        </a>
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Certificates" className="divide-y md:hidden">
          {pageRows.map((c) => (
            <li key={c.serial}>
              <CertificateListItem c={c} onOpen={() => g.openCertificate(c.serial)} />
            </li>
          ))}
        </ul>

        <Table className="min-w-230 max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Name</TableHead>
              <TableHead className={cn(tableHead, "w-24")}>Profile</TableHead>
              <TableHead className={cn(tableHead, "w-38")}>Key</TableHead>
              <TableHead className={cn(tableHead, "w-44")}>Authority</TableHead>
              <TableHead className={cn(tableHead, "w-28")}>Expires</TableHead>
              <TableHead className={cn(tableHead, "w-24")}>Status</TableHead>
              <TableHead className={cn(tableHead, "w-44")}>Served on</TableHead>
              <TableHead className={cn(tableHead, "w-12")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${status}|${key}|${authority}|${pager.page}|${pager.size}`}>
            {pageRows.map((c) => {
              const openIt = () => g.openCertificate(c.serial)
              const open = rowOpenProps(openIt)
              const quiet = c.status === "revoked" || c.status === "expired"
              const others = c.names.filter((n) => n !== c.commonName).length
              return (
                <TableRow key={c.serial} {...open} className={cn(open.className, quiet && "text-muted-foreground")}>
                  <TableCell className={tableCell}>
                    <div className="min-w-0">
                      <RowOpenButton name={c.commonName} onOpen={openIt} className="font-mono text-sm font-medium">
                        {c.commonName}
                      </RowOpenButton>
                      {others > 0 && (
                        <div className="text-xs text-muted-foreground">
                          +{others} more name{others === 1 ? "" : "s"}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className={cn(tableCell, "text-xs")}>{PROFILE_LABEL[c.profile]}</TableCell>
                  <TableCell className={tableCell}>
                    <span className="inline-flex items-center gap-1.5 text-xs">
                      <span className="font-mono">{c.keyAlgorithm}</span>
                      <ClassMark cls={c.keyClass} />
                    </span>
                  </TableCell>
                  <TableCell className={cn(tableCell, "text-xs")}>{c.issuer}</TableCell>
                  <TableCell className={tableCell}>
                    <div className="font-mono text-xs">{fdate(c.status === "revoked" ? c.revokedAt! : c.notAfter)}</div>
                    <div className={cn("text-xs", c.status === "expiring" ? toneText.warn : "text-muted-foreground")}>{expiryNote(c)}</div>
                  </TableCell>
                  <TableCell className={tableCell}>
                    <CertStatusMark c={c} />
                  </TableCell>
                  <TableCell className={cn(tableCell, "max-w-44 font-mono text-xs")}>
                    {c.servedOn.length ? (
                      c.servedOn.map((e) => (
                        <div key={e.id} className="truncate" title={endpointName(e)}>
                          {endpointName(e)}
                        </div>
                      ))
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className={tableCell}>
                    <CertificateActions c={c} />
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

/** The row's menu: open it, take a copy, renew or revoke it, as the role may. */
function CertificateActions({ c }: { c: ApiCertificate }) {
  const g = useConsole()
  const live = c.status !== "revoked"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon" aria-label={`More for ${c.commonName}`} onClick={(e) => e.stopPropagation()} />}
      >
        <MoreHorizontalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuItem onClick={() => g.openCertificate(c.serial)}>Open</DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(c.serial, "pem")} download />}>Download PEM</DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(c.serial, "chain")} download />}>Download PEM with chain</DropdownMenuItem>
        {g.can.commission && live && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => g.openModal({ kind: "renew-certificate", serial: c.serial })}>Renew…</DropdownMenuItem>
          </>
        )}
        {g.can.realm && live && (
          <DropdownMenuItem variant="destructive" onClick={() => g.openModal({ kind: "revoke-certificate", serial: c.serial })}>
            Revoke…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One certificate on a phone: the whole row opens it. */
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
          <span className="font-mono">{c.keyAlgorithm}</span>
          <ClassMark cls={c.keyClass} />
          <span className={c.status === "expiring" ? toneText.warn : "text-muted-foreground"}>· {expiryText(c)}</span>
          <span className="text-muted-foreground">· {PROFILE_LABEL[c.profile]}</span>
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
