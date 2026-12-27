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
  periodDays,
  periodWords,
  REACH_WORD,
  reachOf,
  requirementsFor,
  SIGNING_KEY,
  type EvidenceParams,
} from "@/components/console/audit/vocabulary"
import { ClassMark } from "@/components/console/class-mark"
import { CopyButton } from "@/components/console/copy-button"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { FilterChip } from "@/components/console/facets"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
  Loading,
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
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { ProductPages } from "@/components/product-pages"
import {
  evidenceHref,
  packManifestHref,
  packSignatureHref,
  useAuditCatalogue,
  useEvidenceItems,
  usePacks,
  useRefreshEvidenceItems,
  useRefreshPacks,
  useSigningKeys,
} from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiCatalogue, ApiEvidenceItem, ApiPack } from "@/lib/guardian/api-types"
import { fdate, ftime, plural } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"
import { ReadError } from "@/components/console/states"

const DAY = /^\d{4}-\d{2}-\d{2}$/
const KINDS: { value: EvidenceParams["kind"]; label: string }[] = [
  { value: "all", label: "All" },
  { value: "log", label: "Logs" },
  { value: "snapshot", label: "Snapshots" },
  { value: "document", label: "Documents" },
]

/** The address's period, kind and framework; the realm is the scope's. */
const parse = (sp: URLSearchParams, realm: string): EvidenceParams => ({
  from: DAY.test(sp.get("from") ?? "") ? sp.get("from")! : "",
  to: DAY.test(sp.get("to") ?? "") ? sp.get("to")! : "",
  realm,
  kind: KINDS.find((k) => k.value === sp.get("kind"))?.value ?? "all",
  framework: FRAMEWORK_IDS.find((f) => f === sp.get("framework")) ?? "",
})

const head = tableHead
const cell = tableCell

/**
 * Everything guardian can hand an auditor: the period every download covers in
 * the header, beside Build evidence pack; the packs built, each with how it
 * settled, its manifest and signatures, or a way to build it again; the keys
 * that sign them, which an admin rotates; and each evidence item with how far
 * it reaches and the requirements it bears on, downloaded on its own for the
 * period and the realm scope. Auditor and up.
 */
export function AuditEvidenceView() {
  const g = useConsole()
  const [params, set] = useScopedParams(parse, evidencePageHref)
  // The days as typed, held here: the address follows a moment behind, and a
  // date input given its stale value back would lose what was typed.
  const [days, setDays] = React.useState({ from: params.from, to: params.to })
  const setDay = (which: "from" | "to", day: string) => {
    setDays((d) => ({ ...d, [which]: day }))
    set({ [which]: day })
  }
  const header = (
    <PageHeader
      title="Evidence"
      scope={g.can.audit && <RealmScope place="page" />}
      description="Evidence items to download individually or as a signed evidence pack."
      info={{
        label: "About evidence",
        text: "Every download is logged with the user, time, item and period. Evidence contains personal information, including accounts, roles and sign-in locations.",
      }}
    >
      {g.can.audit && (
        <>
          {/* What every download is for, in the address so a link keeps it: the realm is the scope's. */}
          <div role="group" aria-label="Download period" className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-1">
            <label className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              From
              <Input
                type="date"
                value={days.from}
                onChange={(e) => setDay("from", e.target.value)}
                className="h-8 w-36 font-normal text-foreground tabular-nums max-sm:w-full"
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              To
              <Input
                type="date"
                value={days.to}
                onChange={(e) => setDay("to", e.target.value)}
                className="h-8 w-36 font-normal text-foreground tabular-nums max-sm:w-full"
              />
            </label>
            {(days.from || days.to) && (
              <Button
                variant="ghost"
                size="sm"
                className="max-sm:flex-none"
                onClick={() => {
                  setDays({ from: "", to: "" })
                  set({ from: "", to: "" })
                }}
              >
                Clear dates
              </Button>
            )}
          </div>
          <Button
            onClick={() =>
              g.openModal({
                kind: "evidence-pack",
                frameworks: params.framework ? [params.framework] : undefined,
                from: params.from || undefined,
                to: params.to || undefined,
                realms: params.realm !== ALL_REALMS ? [params.realm] : undefined,
              })
            }
          >
            <PackageIcon data-icon="inline-start" />
            Build evidence pack
          </Button>
        </>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Evidence contains personal information and is available to the Auditor and Admin roles."
      />
    )
  return (
    <Page className="flex-1">
      {header}
      <ProductPages product="audit" />
      <div className="flex flex-wrap items-start gap-4">
        <Packs className="min-w-0 grow-999 basis-160" />
        <SigningKeys className="min-w-0 grow basis-84" />
      </div>
      <Library params={params} set={set} />
    </Page>
  )
}

/** The frameworks an item bears on, each with its requirements by id. */
function bearsOn(catalogue: ApiCatalogue | undefined, id: string) {
  const bears = requirementsFor(catalogue, id)
  return [...new Set(bears.map((b) => b.framework.id))].map((f) => ({ f, ids: bears.filter((b) => b.framework.id === f).map((b) => b.control.id) }))
}

function Library({ params, set }: { params: EvidenceParams; set: (p: Partial<EvidenceParams>) => void }) {
  const g = useConsole()
  const items = useEvidenceItems(g.can.audit)
  const catalogue = useAuditCatalogue(g.can.audit)
  const [query, setQuery] = React.useState("")
  const { kind, framework, realm } = params
  const period = { from: dayStart(params.from), to: dayAfter(params.to) }
  const realmName = realm === ALL_REALMS ? "all realms" : g.realmById(realm) ? g.realmLabel(g.realmById(realm)!) : realm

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
  const refreshItems = useRefreshEvidenceItems()
  const words = periodWords(period)

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
      <PanelHeader title="Evidence items" meta={`Downloads cover ${words.charAt(0).toLowerCase()}${words.slice(1)}, ${realmName}`} />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="Evidence item or requirement" label="Search evidence" />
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
        {framework && <FilterChip title="Framework" words={[frameworkWord(framework)]} onClear={() => set({ framework: "" })} />}
        {narrowed && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear filters
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{plural(rows.length, "item")}</span>
        <TableRefresh refresh={refreshItems} label="Refresh evidence items" className="ml-0" />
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
              <TableHead className={head}>Evidence item</TableHead>
              <TableHead className={cn(head, "w-24")}>Kind</TableHead>
              <TableHead className={cn(head, "w-46")}>
                <span className="inline-flex items-center gap-1.5">
                  Reach
                  <InfoTip label="About reach">
                    A log holds every record in the period. A snapshot is the state at download; the cryptographic inventory covers the
                    last 90 days observed, and the TLS endpoint tests each endpoint&apos;s latest probe.
                  </InfoTip>
                </span>
              </TableHead>
              <TableHead className={cn(head, "w-62")}>{framework ? `${frameworkWord(framework)} requirements` : "Requirements"}</TableHead>
              <TableHead className={cn(head, "w-32 text-right")}>
                <span className="sr-only">Download</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${kind}|${framework}|${pager.page}|${pager.size}`}>
            {pageRows.map((e) => {
              const bears = bearsOn(catalogue.data, e.id)
              const count = bears.reduce((n, b) => n + b.ids.length, 0)
              const one = bears.find((b) => b.f === framework)
              return (
                <TableRow key={e.id} className="hover:bg-muted/50">
                  <TableCell className={cn(cell, "whitespace-normal")}>
                    <span className="block font-medium">{e.name}</span>
                    <span className="block text-xs text-muted-foreground">{e.description}</span>
                  </TableCell>
                  <TableCell className={cell}>{KIND_WORD[e.kind]}</TableCell>
                  <TableCell className={cn(cell, "text-xs whitespace-normal text-foreground/60")}>{REACH_WORD[reachOf(e)]}</TableCell>
                  <TableCell className={cn(cell, "text-xs whitespace-normal")}>
                    {framework ? (
                      <span className="font-mono">{one?.ids.join(", ") ?? "—"}</span>
                    ) : count ? (
                      <span className="text-foreground/60 tabular-nums" title={bears.map((b) => `${frameworkWord(b.f)}: ${b.ids.join(", ")}`).join(" · ")}>
                        {count} in {plural(bears.length, "framework")}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Included in every pack</span>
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
        {items.isPending && <Loading label="Loading evidence…" shape="rows" lines={5} />}
        {!items.isPending && items.error && <ReadError title="Evidence items could not be loaded" error={items.error} retry={items} />}
        {!items.isPending && !items.error && rows.length === 0 && (
          <NoMatch onClear={narrowed ? clear : undefined}>{narrowed ? "No evidence items match." : "No evidence items available."}</NoMatch>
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

/** Every pack built, newest first: for what, when and by whom, how it settled, and its manifest and signatures or a way to build it again. */
function Packs({ className }: { className?: string }) {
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
  const scope = (p: ApiPack) => `${periodWords(p.period)} · ${p.realms.length ? p.realms.map(realmName).join(", ") : "All realms"}`
  const again = (p: ApiPack) => {
    const d = periodDays(p.period)
    g.openModal({
      kind: "evidence-pack",
      frameworks: p.frameworks.length ? p.frameworks : undefined,
      from: d.from || undefined,
      to: d.to || undefined,
      realms: p.realms.length ? p.realms : undefined,
    })
  }

  return (
    <Card id="packs" className={cn("min-h-70 gap-0 py-0", dataPanel, className)}>
      <PanelHeader title="Evidence packs" meta="Newest first · each built as it downloads" />
      <DataToolbar>
        <TableSearch value={query} onChange={setQuery} placeholder="User, framework or status" label="Search packs" />
        {q && (
          <Button variant="ghost" size="sm" onClick={() => setQuery("")}>
            Clear filters
          </Button>
        )}
        <TableRefresh refresh={refresh} label="Refresh evidence packs" />
      </DataToolbar>
      <div className={cn("flex-1", dataPanelBody)}>
      <ul aria-label="Evidence packs" className="divide-y md:hidden">
        {pageRows.map((p) => (
          <li key={p.id} className="flex flex-col gap-1.5 px-4 py-3">
            <span className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{frameworksWords(p.frameworks)}</span>
              <Mark said={PACK_SAID[p.status]} className="text-xs" />
            </span>
            <span className="text-xs text-muted-foreground">
              {scope(p)} · {ftime(p.startedAt)} UTC by <span className="font-mono">{p.builtBy}</span>
            </span>
            <PackNote p={p} />
            <PackFiles p={p} onAgain={() => again(p)} />
          </li>
        ))}
      </ul>
      <Table className="text-sm max-md:hidden">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={head}>Pack</TableHead>
            <TableHead className={cn(head, "w-30")}>Built</TableHead>
            <TableHead className={cn(head, "w-50")}>Status</TableHead>
            <TableHead className={cn(head, "w-38")}>Manifest and signatures</TableHead>
          </TableRow>
        </TableHeader>
        <TableRows animateKey={`${pager.page}|${pager.size}`}>
          {pageRows.map((p) => (
            <TableRow key={p.id} className="align-top hover:bg-muted/50">
              <TableCell className={cn(cell, "whitespace-normal")}>
                <span className="block font-medium">{frameworksWords(p.frameworks)}</span>
                <span className="block text-xs text-muted-foreground">{scope(p)}</span>
              </TableCell>
              <TableCell className={cell}>
                <span className="block text-xs/5 tabular-nums">{ftime(p.startedAt)} UTC</span>
                <span className="block text-xs text-muted-foreground">
                  by <span className="font-mono">{p.builtBy}</span>
                </span>
              </TableCell>
              <TableCell className={cn(cell, "whitespace-normal")}>
                <Mark said={PACK_SAID[p.status]} />
                <PackNote p={p} />
              </TableCell>
              <TableCell className={cell}>
                <PackFiles p={p} onAgain={() => again(p)} />
              </TableCell>
            </TableRow>
          ))}
        </TableRows>
      </Table>
      {packs.isPending && <Loading label="Loading evidence packs…" shape="rows" lines={3} />}
      {!packs.isPending && packs.error && <ReadError title="Evidence packs could not be loaded" error={packs.error} retry={packs} />}
      {!packs.isPending && !packs.error && rows.length === 0 && (
        <NoMatch onClear={q ? () => setQuery("") : undefined}>{q ? "No evidence packs match." : "No evidence packs built."}</NoMatch>
      )}
      </div>
      {all.length > 0 && <DataPager pager={pager} />}
    </Card>
  )
}

/** Under a pack's status: what signed it, why it stopped, or that it is still being built. */
function PackNote({ p }: { p: ApiPack }) {
  const note =
    p.status === "complete"
      ? p.signatures.length
        ? `Signed with ${p.signatures.map((s) => s.algorithm).join(" and ")}`
        : "Not signed"
      : p.status === "aborted"
        ? (p.error ?? "The pack was not completed.")
        : "Available on completion"
  return <span className="block text-xs text-muted-foreground">{note}</span>
}

/** A pack's manifest and each signature over it, as links; one that did not complete has none, and may be built again. */
function PackFiles({ p, onAgain }: { p: ApiPack; onAgain: () => void }) {
  if (p.status === "building") return <span className="text-xs/5 text-muted-foreground">None yet</span>
  if (p.status === "aborted")
    return (
      <span className="flex flex-col items-start gap-1">
        <span className="text-xs/5 text-muted-foreground">None</span>
        <Button variant="outline" size="xs" onClick={onAgain}>
          Build again
          <span className="sr-only">
             for {frameworksWords(p.frameworks)}, {periodWords(p.period)}
          </span>
        </Button>
      </span>
    )
  // Each at least 24 px tall, a target a pointer and a thumb find.
  const link = "inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
  const when = fdate(p.startedAt)
  return (
    <span className="flex flex-wrap gap-x-2.5">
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

/** A fingerprint in groups of four for the eye; its text stays the hex alone, as it is copied and compared. */
function Fingerprint({ hex, label }: { hex: string; label: string }) {
  const groups = hex.match(/.{1,4}/g) ?? [hex]
  return (
    <code aria-label={label} className="min-w-0 flex-1 font-mono text-xs/5 wrap-anywhere text-foreground/60">
      {groups.map((x, n) => (
        <span key={n} className="mr-1 inline-block">
          {x}
        </span>
      ))}
    </code>
  )
}

/** The keys packs are signed with, retired ones too: what a pack's key is checked against. */
function SigningKeys({ className }: { className?: string }) {
  const g = useConsole()
  const keys = useSigningKeys(g.can.audit)
  const sorted = Object.values(keys.data ?? {}).sort((a, b) => Number(!!a.retiredAt) - Number(!!b.retiredAt) || b.createdAt.localeCompare(a.createdAt))
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            Signing keys
            <InfoTip label="About the signing keys">
              Verify a pack&apos;s signing key against this list, read with your own account, not only against the copy in the pack.
              Each fingerprint is the SHA-256 of the key.
            </InfoTip>
          </span>
        }
        meta="SHA-256"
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
        <ReadError title="Signing keys could not be loaded" error={keys.error} retry={keys} />
      ) : (
        <ul aria-label="Signing keys" className="divide-y">
          {sorted.map((k) => (
            <li key={`${k.id}-${k.createdAt}`} className="flex min-w-0 flex-col gap-1.5 px-4 py-3">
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
              {SIGNING_KEY[k.algorithm] && (
                <span className="flex items-center gap-1.5 text-xs text-foreground/60">
                  {SIGNING_KEY[k.algorithm].family}
                  <span aria-hidden>·</span>
                  <ClassMark cls={SIGNING_KEY[k.algorithm].cls} />
                </span>
              )}
              <span className="flex items-start gap-1">
                <Fingerprint hex={k.id} label={`${k.algorithm} key fingerprint`} />
                <CopyButton value={k.id} label={`Copy ${k.algorithm} key fingerprint`} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

