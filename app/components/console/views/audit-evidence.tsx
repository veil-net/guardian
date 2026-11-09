"use client"

import * as React from "react"
import { DownloadIcon, KeyRoundIcon, PackageIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  dayAfter,
  dayStart,
  evidencePageHref,
  FRAMEWORK_IDS,
  frameworksWords,
  frameworkWord,
  KIND_WORD,
  Mark,
  PACK_SAID,
  periodWords,
  REACH_WORD,
  reachOf,
  requirementsFor,
  type EvidenceParams,
} from "@/components/console/audit/vocabulary"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor, useAddressParams } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
  Loading,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  Segmented,
  softBadge,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { ProductPages } from "@/components/product-pages"
import {
  evidenceHref,
  packManifestHref,
  packSignatureHref,
  useAuditCatalogue,
  useEvidenceItems,
  usePacks,
  useRefreshPacks,
  useSigningKeys,
} from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiCatalogue, ApiEvidenceItem, ApiPack } from "@/lib/guardian/api-types"
import { fdate, ftime } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

const DAY = /^\d{4}-\d{2}-\d{2}$/
const KINDS: { value: EvidenceParams["kind"]; label: string }[] = [
  { value: "all", label: "All" },
  { value: "log", label: "Logs" },
  { value: "snapshot", label: "Snapshots" },
  { value: "document", label: "Documents" },
]

const parse = (sp: URLSearchParams): EvidenceParams => ({
  from: DAY.test(sp.get("from") ?? "") ? sp.get("from")! : "",
  to: DAY.test(sp.get("to") ?? "") ? sp.get("to")! : "",
  realm: sp.get("realm") || ALL_REALMS,
  kind: KINDS.find((k) => k.value === sp.get("kind"))?.value ?? "all",
  framework: FRAMEWORK_IDS.find((f) => f === sp.get("framework")) ?? "",
})

const head = tableHead
const cell = tableCell

/**
 * Everything guardian can hand an auditor: each item with how far it reaches,
 * downloaded on its own for a period and realm; a signed pack of them, built in
 * steps; the packs built, each with its manifest and signatures; and the keys
 * that sign them, which an admin rotates. Auditor and up.
 */
export function AuditEvidenceView() {
  const g = useConsole()
  const [params] = useAddressParams(parse, evidencePageHref)
  const header = (
    <PageHeader
      title="Evidence"
      description="Evidence items to download individually or as a signed evidence pack."
      info={{
        label: "About evidence",
        text: "Every download is logged with the user, time, item and period. Evidence contains personal information, including accounts, roles and sign-in locations.",
      }}
    >
      {g.can.audit && (
        <Button
          onClick={() =>
            g.openModal({
              kind: "evidence-pack",
              frameworks: params.framework ? [params.framework] : undefined,
              from: params.from || undefined,
              to: params.to || undefined,
              realm: params.realm,
            })
          }
        >
          <PackageIcon data-icon="inline-start" />
          Build evidence pack
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Evidence contains personal information and is available to the Auditor, Manager and Admin roles."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <ProductPages product="audit" />
      <Library />
      <Packs />
      <SigningKeys />
    </Page>
  )
}

/** The frameworks an item bears on, each with how many of its requirements. */
function frameworkCounts(catalogue: ApiCatalogue | undefined, id: string) {
  const bears = requirementsFor(catalogue, id)
  return [...new Set(bears.map((b) => b.framework.id))].map((f) => ({ f, n: bears.filter((b) => b.framework.id === f).length }))
}

function Library() {
  const g = useConsole()
  const items = useEvidenceItems(g.can.audit)
  const catalogue = useAuditCatalogue(g.can.audit)
  const [params, set] = useAddressParams(parse, evidencePageHref)
  const [query, setQuery] = React.useState("")
  // The days as typed, held here: the address follows a moment behind, and a
  // date input given its stale value back would lose what was typed.
  const [days, setDays] = React.useState({ from: params.from, to: params.to })
  const setDay = (which: "from" | "to", day: string) => {
    setDays((d) => ({ ...d, [which]: day }))
    set({ [which]: day })
  }
  const { kind, framework, realm } = params
  const period = { from: dayStart(params.from), to: dayAfter(params.to) }
  const realmName = realm === ALL_REALMS ? "all realms" : (g.realmById(realm) ? g.realmLabel(g.realmById(realm)!) : realm)

  const all = Object.values(items.data ?? {})
  const ofFramework = all.filter((e) => !framework || requirementsFor(catalogue.data, e.id).some((r) => r.framework.id === framework))
  const q = query.trim().toLowerCase()
  const rows = ofFramework
    .filter((e) => kind === "all" || e.kind === kind)
    .filter(
      (e) =>
        !q ||
        `${e.name} ${e.description} ${requirementsFor(catalogue.data, e.id)
          .map((r) => r.control.id)
          .join(" ")}`
          .toLowerCase()
          .includes(q)
    )
  const { pageRows, pager } = usePager(rows, 20, `${kind}|${framework}|${q}`)
  const narrowed = kind !== "all" || framework !== "" || q !== ""
  const clear = () => {
    set({ kind: "all", framework: "" })
    setQuery("")
  }
  const href = (e: ApiEvidenceItem) =>
    evidenceHref(e.id, {
      ...(period.from ? { from: period.from } : {}),
      ...(period.to ? { to: period.to } : {}),
      ...(realm !== ALL_REALMS ? { realms: [realm] } : {}),
    })

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            Evidence items
            <InfoTip label="About download scope">
              A log contains every record in the period. A snapshot reflects the state at download; the cryptographic
              inventory covers the last 90 days observed, and the TLS endpoint tests each endpoint&apos;s latest probe.
            </InfoTip>
          </span>
        }
        meta={`Scope: ${periodWords(period)} · ${realmName}`}
      />
      {/* What every download is for: the period and the realm, in the address so a link keeps them. */}
      <div role="group" aria-label="Download scope" className="flex flex-wrap items-end gap-3 border-b px-4 py-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground max-sm:flex-1">
          From
          <Input
            type="date"
            value={days.from}
            max={days.to || undefined}
            onChange={(e) => setDay("from", e.target.value)}
            className="h-8 w-40 font-normal text-foreground max-sm:w-full"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground max-sm:flex-1">
          To
          <Input
            type="date"
            value={days.to}
            min={days.from || undefined}
            onChange={(e) => setDay("to", e.target.value)}
            className="h-8 w-40 font-normal text-foreground max-sm:w-full"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground max-sm:w-full">
          Realm
          <NativeSelect value={realm} onChange={(e) => set({ realm: e.target.value })} className="w-48 font-normal text-foreground max-sm:w-full">
            <NativeSelectOption value={ALL_REALMS}>All realms</NativeSelectOption>
            {g.realms.map((r) => (
              <NativeSelectOption key={r.id} value={r.id}>
                {g.realmLabel(r)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        {(days.from || days.to) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDays({ from: "", to: "" })
              set({ from: "", to: "" })
            }}
          >
            Clear dates
          </Button>
        )}
      </div>
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Evidence or requirement" label="Search evidence" />
        <Segmented
          className="max-w-full overflow-x-auto"
          label="Filter evidence"
          value={kind}
          onValueChange={(k) => set({ kind: k })}
          items={KINDS.map((k) => ({ value: k.value, label: k.label, count: ofFramework.filter((e) => k.value === "all" || e.kind === k.value).length }))}
        />
        <NativeSelect size="sm" aria-label="Framework" value={framework} onChange={(e) => set({ framework: e.target.value })}>
          <NativeSelectOption value="">All frameworks</NativeSelectOption>
          {FRAMEWORK_IDS.map((f) => (
            <NativeSelectOption key={f} value={f}>
              {frameworkWord(f)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </DataToolbar>

      <div className={cn("flex-1", dataPanelBody)}>
        {/* A phone lists the items with their download; nothing opens from them. */}
        <ul aria-label="Evidence" className="divide-y md:hidden">
          {pageRows.map((e) => (
            <li key={e.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{e.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {KIND_WORD[e.kind]} · {REACH_WORD[reachOf(e)]}
                </span>
              </span>
              <ItemDownload item={e} href={href(e)} />
            </li>
          ))}
        </ul>

        <Table className="min-w-250 text-sm max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={head}>Evidence</TableHead>
              <TableHead className={cn(head, "w-28")}>Type</TableHead>
              <TableHead className={cn(head, "w-56")}>Scope</TableHead>
              <TableHead className={cn(head, "w-64")}>Requirements</TableHead>
              <TableHead className={cn(head, "w-32 text-right")}>
                <span className="sr-only">Download</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${kind}|${framework}|${pager.page}|${pager.size}`}>
            {pageRows.map((e) => {
              const counts = frameworkCounts(catalogue.data, e.id)
              return (
                <TableRow key={e.id} className="hover:bg-muted/50">
                  <TableCell className={cn(cell, "whitespace-normal")}>
                    <span className="block font-medium">{e.name}</span>
                    <span className="block text-xs text-muted-foreground">{e.description}</span>
                  </TableCell>
                  <TableCell className={cn(cell, "text-xs")}>{KIND_WORD[e.kind]}</TableCell>
                  <TableCell className={cn(cell, "text-xs whitespace-normal")}>{REACH_WORD[reachOf(e)]}</TableCell>
                  <TableCell className={cn(cell, "whitespace-normal")}>
                    {counts.length ? (
                      <span className="flex flex-wrap gap-1">
                        {counts.map(({ f, n }) => (
                          <Badge key={f} variant="secondary" className="gap-1.5">
                            {frameworkWord(f)}
                            <span className="font-mono">{n}</span>
                          </Badge>
                        ))}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">Included in every pack</span>
                    )}
                  </TableCell>
                  <TableCell className={cn(cell, "text-right")}>
                    <ItemDownload item={e} href={href(e)} />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        {items.isPending && <Loading label="Loading evidence…" lines={5} className="p-4" />}
        {!items.isPending && rows.length === 0 && (
          <NoMatch onClear={narrowed ? clear : undefined}>
            {items.error ? items.error.message : narrowed ? "No evidence items match." : "No evidence items available."}
          </NoMatch>
        )}
      </div>
      <DataPager pager={pager} />
    </Card>
  )
}

/** One item's file, a link the browser saves; an item this guardian does not make says so instead. */
function ItemDownload({ item, href }: { item: ApiEvidenceItem; href: string }) {
  if (!item.available)
    return (
      <Blocked reason="Not available in this version of guardian.">
        <Button variant="outline" size="sm" disabled aria-label={`Download ${item.name}`}>
          <DownloadIcon data-icon="inline-start" />
          Download
        </Button>
      </Blocked>
    )
  return (
    <a href={href} download aria-label={`Download ${item.name}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0")}>
      <DownloadIcon data-icon="inline-start" />
      Download
    </a>
  )
}

/** A pack's signature algorithm as the file names it. */
const SIG_WORD: Record<string, string> = { ES384: "ES384", "ML-DSA-87": "ML-DSA-87" }

/** Every pack built, newest first: who built it, for what, how it settled, and its manifest and signatures as signed. */
function Packs() {
  const g = useConsole()
  const packs = usePacks(g.can.audit)
  const refresh = useRefreshPacks()
  const [query, setQuery] = React.useState("")
  const realmName = (id: string) => (g.realmById(id) ? g.realmLabel(g.realmById(id)!) : id)
  const q = query.trim().toLowerCase()
  const all = Object.values(packs.data ?? {}).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const rows = all.filter(
    (p) => !q || `${p.builtBy} ${p.status} ${p.frameworks.map(frameworkWord).join(" ")} ${p.realms.join(" ")}`.toLowerCase().includes(q)
  )
  const { pageRows, pager } = usePager(rows, 10, q)
  const forWhat = (p: ApiPack) =>
    `${frameworksWords(p.frameworks)} · ${periodWords(p.period)}${p.realms.length ? ` · ${p.realms.map(realmName).join(", ")}` : ""}`

  return (
    <Card id="packs" className={cn("min-w-0 gap-0 py-0", dataPanel)}>
      <PanelHeader title="Evidence packs" meta="Newest first, each with its signed manifest" />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="User, framework or status" label="Search packs" />
        <TableRefresh refresh={refresh} label="Refresh packs" />
      </DataToolbar>
      <div className={cn("flex-1", dataPanelBody)}>
        <ul aria-label="Evidence packs" className="divide-y md:hidden">
          {pageRows.map((p) => (
            <li key={p.id} className="flex flex-col gap-1.5 px-4 py-2.5">
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{fdate(p.startedAt)}</span>
                <Mark said={PACK_SAID[p.status]} className="text-xs" />
              </span>
              <span className="text-xs text-muted-foreground">
                {forWhat(p)} · built by {p.builtBy}
              </span>
              {p.error && <span className="text-xs text-muted-foreground">{p.error}</span>}
              <PackFiles p={p} />
            </li>
          ))}
        </ul>
        <Table className="min-w-200 text-sm max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={cn(head, "w-36")}>Built</TableHead>
              <TableHead className={head}>Scope</TableHead>
              <TableHead className={cn(head, "w-32")}>Status</TableHead>
              <TableHead className={cn(head, "w-32")}>Signatures</TableHead>
              <TableHead className={cn(head, "w-44")}>Downloads</TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${pager.page}|${pager.size}`}>
            {pageRows.map((p) => (
              <TableRow key={p.id} className="hover:bg-muted/50">
                <TableCell className={cell}>
                  <span className="block font-mono text-xs">{ftime(p.startedAt)}</span>
                  <span className="block text-xs text-muted-foreground">by {p.builtBy}</span>
                </TableCell>
                <TableCell className={cn(cell, "text-xs whitespace-normal")}>{forWhat(p)}</TableCell>
                <TableCell className={cell}>
                  <span className="flex items-center gap-1.5">
                    <Mark said={PACK_SAID[p.status]} />
                    {p.error && <InfoTip label={`Why the pack of ${fdate(p.startedAt)} was aborted`}>{p.error}</InfoTip>}
                  </span>
                </TableCell>
                <TableCell className={cn(cell, "font-mono text-xs", !p.signatures.length && "text-muted-foreground")}>
                  {p.signatures.length ? p.signatures.map((s) => SIG_WORD[s.algorithm] ?? s.algorithm).join(", ") : "None"}
                </TableCell>
                <TableCell className={cell}>
                  <PackFiles p={p} />
                </TableCell>
              </TableRow>
            ))}
          </TableRows>
        </Table>
        {packs.isPending && <Loading label="Loading evidence packs…" lines={3} className="p-4" />}
        {!packs.isPending && rows.length === 0 && (
          <NoMatch onClear={q ? () => setQuery("") : undefined}>
            {packs.error ? packs.error.message : q ? "No evidence packs match." : "No evidence packs built."}
          </NoMatch>
        )}
      </div>
      {all.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}

/** A pack's manifest and each signature over it, as links; a pack that did not complete has none. */
function PackFiles({ p }: { p: ApiPack }) {
  if (p.status !== "complete")
    return <span className="text-xs text-muted-foreground">{p.status === "building" ? "Available on completion" : "None (aborted)"}</span>
  const link = cn(buttonVariants({ variant: "outline", size: "xs" }), "font-normal")
  const when = fdate(p.startedAt)
  return (
    <span className="flex flex-wrap gap-1.5">
      <a href={packManifestHref(p.id)} download className={link} aria-label={`Manifest for the pack built ${when}`}>
        Manifest
      </a>
      {p.signatures.map((s) => (
        <a key={s.algorithm} href={packSignatureHref(p.id, s.algorithm)} download className={link} aria-label={`${s.algorithm} signature for the pack built ${when}`}>
          {s.algorithm}
        </a>
      ))}
    </span>
  )
}

/** The keys packs are signed with, retired ones too: what a pack's key is checked against. */
function SigningKeys() {
  const g = useConsole()
  const keys = useSigningKeys(g.can.audit)
  const sorted = Object.values(keys.data ?? {}).sort((a, b) => Number(!!a.retiredAt) - Number(!!b.retiredAt) || b.createdAt.localeCompare(a.createdAt))
  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            Signing keys
            <InfoTip label="About the signing keys">
              Verify a pack&apos;s signing key against this list, retrieved with your own account, not only against the copy
              in the pack. Each fingerprint is the SHA-256 of the key.
            </InfoTip>
          </span>
        }
        action={
          g.can.realm && (
            <Button variant="outline" size="sm" onClick={() => g.openModal({ kind: "rotate-keys" })}>
              <KeyRoundIcon data-icon="inline-start" />
              Rotate keys
            </Button>
          )
        }
      />
      {keys.isPending ? (
        <Loading label="Loading signing keys…" lines={3} className="p-4" />
      ) : keys.error ? (
        <Note>{keys.error.message}</Note>
      ) : (
        <ul aria-label="Signing keys" className="grid md:grid-cols-2">
          {sorted.map((k) => (
            <li key={`${k.id}-${k.createdAt}`} className="flex min-w-0 flex-col gap-1.5 border-t px-4 py-3 first:border-t-0 md:odd:border-r md:nth-2:border-t-0">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{k.algorithm}</span>
                {k.retiredAt ? (
                  <Badge variant="outline" className={toneBadge.muted}>
                    Retired {fdate(k.retiredAt)}
                  </Badge>
                ) : (
                  <Badge variant="secondary" className={softBadge}>
                    Active
                  </Badge>
                )}
                <span className="ml-auto text-xs text-muted-foreground">Created {fdate(k.createdAt)}</span>
              </span>
              <span className="flex items-start gap-1">
                <code aria-label={`${k.algorithm} key fingerprint`} className="min-w-0 flex-1 font-mono text-xs wrap-anywhere text-muted-foreground">
                  {k.id}
                </code>
                <CopyButton value={k.id} label={`Copy ${k.algorithm} key fingerprint`} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
