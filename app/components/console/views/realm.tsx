"use client"

import * as React from "react"
import Link from "next/link"
import { BoxIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon, ServerIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ControlCredentialCard } from "@/components/console/control-credential"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { EndSection } from "@/components/console/end-section"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { InfoTip } from "@/components/console/info-tip"
import { InlineEdit } from "@/components/console/inline-edit"
import { currentTaints } from "@/components/console/node-controls"
import { NodeListItem } from "@/components/console/node-list"
import {
  dataPanel,
  dataPanelBody,
  FactList,
  HeaderFold,
  linkText,
  Loading,
  Meter,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  StatusDot,
  StickyHeader,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { OwnerEdit, usePeople } from "@/components/console/protect/owner"
import { CredentialMeter, machinesHref, machineState, ownerName, StateMark } from "@/components/console/protect/vocabulary"
import { exchange } from "@/components/console/reach-grid"
import { ACTION, BlocksCard, ControlOutcome, detailOf, QuarantinesCard } from "@/components/console/realm-control"
import { RealmMembersPanel } from "@/components/console/realm-members"
import { useControlEvents, useRealmCompartments } from "@/hooks/use-control"
import { useConsole, useRefreshFleet, type NodeView, type RealmView as OverlayRealmView } from "@/hooks/use-console"
import { useRenameRealm } from "@/hooks/use-realms"
import { useRenewalHistory, useRenewals } from "@/hooks/use-renewals"
import { ago, fdate, ftime, plural, short } from "@/lib/guardian/format"
import { meterTone, timeLeftTone, toneBadge } from "@/lib/guardian/tone"
import { EmptyState, ReadError, RoleRequired } from "@/components/console/states"

/** One overlay realm: its nodes and its delegation. `realmId` is the decoded route segment. */
export function RealmView({ realmId }: { realmId: string }) {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.protect ? (
        <Page>
          <PageHeader title="Realm" description="Overlay realm details and nodes." />
          <RoleRequired title="Manager or User role required">
            Network fleet operations are not part of the Auditor role.
          </RoleRequired>
        </Page>
      ) : g.isUserOnly ? (
        <Page>
          <PageHeader title="Realm" description="Overlay realm details and nodes." />
          <RoleRequired title="Manager role required">Your nodes are under Nodes.</RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <Realm realmId={realmId} />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function Realm({ realmId }: { realmId: string }) {
  const g = useConsole()
  const realm = g.realms.find((r) => r.id === realmId)
  return realm ? <RealmDetail r={g.realmView(realm)} /> : <RealmMissing />
}

/** An archived overlay realm, one the chain no longer allows, or a mistyped URL. */
function RealmMissing() {
  return (
    <Page>
      <EmptyState
        icon={<BoxIcon />}
        title="Realm not found"
        heading={1}
        action={
          <Link href="/network/realms" className={buttonVariants({ variant: "outline" })}>
            <ChevronLeftIcon data-icon="inline-start" />
            Realms
          </Link>
        }
      >
        It may have been archived, or this guardian&apos;s chain does not allow sub-realms.
      </EmptyState>
    </Page>
  )
}

/** A realm's name, as the API holds it. */
const DISPLAY_NAME = /^[A-Za-z0-9 _-]{1,64}$/

/** How many recent renewals the realm's page lists before it leads to the record. */
const RECENT = 6

function RealmDetail({ r }: { r: OverlayRealmView }) {
  const g = useConsole()
  const rename = useRenameRealm()
  const all = g.nodes.filter((n) => n.realm === r.id).map(g.nodeView)
  const active = all.filter((n) => !n.revoked)
  const heard = active.filter((n) => !g.telemetryOf(n).silent).length
  const expired = active.filter((n) => n.days < 0).length
  const soon = active.filter((n) => n.days >= 0 && n.days <= 7).length
  const renewals = useRenewals([r.id], g.can.realmAudit)
  const renewed = renewals.byHour.reduce((sum, h) => sum + h.renewed, 0)
  const refused = renewals.byHour.reduce((sum, h) => sum + h.refused, 0)
  // Name and description only: the range is fixed, as nodes already hold addresses from it.
  const editable = g.can.realm && !r.isRoot
  const hasRootCred = r.isRoot && !!g.credential.notAfter
  const delegation = hasRootCred ? g.credential.days : r.days
  const delegationPct = hasRootCred ? g.credential.pct : r.pct
  const delegationUntil = hasRootCred ? g.credential.notAfterLabel : r.notAfterLabel
  const level = timeLeftTone(delegation)

  const tiles: Tile[] = [
    {
      key: "connected",
      area: "Nodes",
      label: "Connected",
      action: { href: `/network/telemetry?realm=${encodeURIComponent(r.id)}`, label: "Telemetry" },
      figure: heard,
      context: `of ${plural(active.length, "node")} reporting`,
      bar: {
        label: `${heard} connected, ${active.length - heard} not reporting`,
        parts: [
          { key: "connected", value: heard, tone: "ok" },
          { key: "silent", value: active.length - heard, tone: "muted" },
        ],
      },
      counts: [
        { key: "connected", tone: "ok", n: heard, word: "connected" },
        { key: "silent", tone: "muted", n: active.length - heard, word: "not reporting" },
      ],
    },
    {
      key: "credentials",
      area: "Nodes",
      label: "Credentials",
      action: { href: machinesHref({ realm: r.id, filter: "expiring" }), label: "Expiring", name: `node credentials in ${r.label}` },
      figure: expired + soon,
      context: `of ${active.length} ${expired + soon === 1 ? "needs" : "need"} attention`,
      bar: {
        label: `${expired} expired, ${soon} expire within 7 days, ${active.length - expired - soon} healthy`,
        parts: [
          { key: "expired", value: expired, tone: "bad" },
          { key: "soon", value: soon, tone: "warn" },
          { key: "healthy", value: active.length - expired - soon, tone: "ok" },
        ],
      },
      counts: [
        ...(expired ? [{ key: "expired", tone: "bad" as const, n: expired, word: "expired" }] : []),
        { key: "soon", tone: "warn", n: soon, word: soon === 1 ? "expires within 7 days" : "expire within 7 days" },
        { key: "healthy", tone: "ok", n: active.length - expired - soon, word: "healthy" },
      ],
    },
    {
      key: "delegation",
      area: "Delegation",
      label: "Left",
      action: { href: "/network/realms", label: "Realms" },
      figure: delegation < 0 ? "Expired" : `${delegation} d`,
      context: `until ${delegationUntil}`,
      bar: {
        label: `${r.label} ${r.isRoot ? "realm credential" : "delegation"} remaining`,
        parts: [
          { key: "left", value: delegationPct, tone: meterTone(level) },
          { key: "gone", value: 100 - delegationPct, tone: "muted" },
        ],
      },
      counts: [
        hasRootCred
          ? { key: "renews", n: `Renews with ${g.renewal.with}`, word: "as the realm credential" }
          : { key: "renews", n: r.isRoot ? "Guardian realm" : "Renews here", word: r.isRoot ? "root delegation" : "with the root key on this guardian" },
      ],
    },
    // The renewal record is an auditor's (and scoped sub-realm members' for their own realms): a user sees no figure from it.
    ...(g.can.realmAudit
      ? [
          {
            key: "renewals",
            area: "Renewals",
            label: "Last 24 h",
            action: { href: `/network/renewals?realm=${encodeURIComponent(r.id)}`, label: "Renewals" },
            figure: renewed,
            context: `renewed · ${refused} refused`,
            bar: {
              label: `${renewed} renewed, ${refused} refused`,
              parts: [
                { key: "renewed", value: renewed, tone: "ok" as const },
                { key: "refused", value: refused, tone: "warn" as const },
              ],
            },
            counts: [
              { key: "renewed", tone: "ok" as const, n: renewed, word: "renewed" },
              { key: "refused", tone: "warn" as const, n: refused, word: "refused" },
            ],
          },
        ]
      : []),
  ]

  return (
    <Page>
      {/* Pinned as the page scrolls; on a phone the description folds away once it has. */}
      <StickyHeader className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="flex min-w-0 max-w-200 grow basis-105 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <InlineEdit
              label="name"
              value={r.name}
              canEdit={editable}
              maxLength={64}
              inputClassName="w-64 max-w-full"
              validate={(nm) =>
                !DISPLAY_NAME.test(nm)
                  ? "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)."
                  : g.realms.some((x) => x.id !== r.id && x.name.toLowerCase() === nm.toLowerCase())
                    ? `An active realm named ${nm} already exists.`
                    : null
              }
              onSave={async (name) => {
                await rename.mutateAsync({ realmId: r.id, name, description: r.desc })
                g.flash("Realm renamed. Its realm ID and range are unchanged.")
              }}
            >
              <h1 className="text-2xl font-semibold tracking-tight max-md:group-data-stuck/head:text-xl/8">{r.title}</h1>
            </InlineEdit>
            <Badge variant="outline" className={toneBadge.muted}>
              {r.isRoot ? "Guardian realm · depth 0" : `Sub-realm · depth ${r.depth}`}
            </Badge>
          </div>
          {(r.desc || editable) && (
            <HeaderFold>
              <InlineEdit
                label="description"
                value={r.desc}
                canEdit={editable}
                multiline
                maxLength={256}
                onSave={async (description) => {
                  await rename.mutateAsync({ realmId: r.id, name: r.name, description })
                  g.flash("Description saved.")
                }}
              >
                <p className={cn("text-sm text-muted-foreground", !r.desc && "italic")}>{r.desc || "No description"}</p>
              </InlineEdit>
            </HeaderFold>
          )}
        </div>
        {/* On a phone the action takes the width, pinned at the top. */}
        {g.canOperateRealm(r.id) && (
          <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-1">
            <Button onClick={() => g.openModal({ kind: "commission", realmId: r.id })}>
              <PlusIcon data-icon="inline-start" />
              Commission node
            </Button>
          </div>
        )}
      </StickyHeader>

      <TileStrip label={`${r.label} at a glance`} tiles={tiles} />

      <div className="flex flex-wrap items-start gap-4">
        <RealmNodes r={r} all={all} className="min-w-0 grow-999 basis-160" />
        <div className="flex min-w-0 grow basis-80 flex-col gap-4">
          <RealmFacts r={r} />
          {!r.isRoot && g.can.realm && <RealmMembersPanel r={r} />}
          {g.can.realm && <CompartmentsPanel r={r} />}
          {g.cliControl && g.canOperateRealm(r.id) && <ControlCredentialCard r={r} />}
        </div>
      </div>

      <div className="flex flex-wrap items-start gap-4">
        {g.can.realmAudit && <RecentRenewals r={r} renewed={renewed} refused={refused} className="min-w-0 grow-999 basis-160" />}
        <div className={cn("flex min-w-0 grow basis-80 flex-col gap-4", !g.can.realmAudit && "basis-full")}>
          <BlocksCard r={r} />
          <QuarantinesCard r={r} />
          {g.can.realmAudit && <LatestRealmControl r={r} />}
        </div>
      </div>

      {editable && (
        <EndSection
          title={`Archive ${r.name}`}
          action="Archive realm"
          onAction={() => g.openModal({ kind: "archive-realm", realmId: r.id })}
          reason={active.length ? `Revoke its ${plural(active.length, "active node")} first.` : null}
        >
          Removes it from the active list; no further nodes can be commissioned into it. The delegation level it used is not
          restored. Its record and renewal history are retained.
        </EndSection>
      )}
    </Page>
  )
}

/** The realm's nodes: searched, refreshed and paged, each opening its sheet; a list on a phone. */
function RealmNodes({ r, all, className }: { r: OverlayRealmView; all: NodeView[]; className?: string }) {
  const g = useConsole()
  const refresh = useRefreshFleet([r.id])
  const people = usePeople()
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const rows = all.filter(
    (n) => !q || `${n.name} ${n.address ?? ""} ${n.publicAddr ?? ""} ${n.anchor} ${ownerName(n.owner, people)}`.toLowerCase().includes(q)
  )
  const { pageRows, pager } = usePager(rows, 10, `${r.id}|${q}`)
  const cell = tableCell

  return (
    <Card className={cn("min-h-70 gap-0 py-0", dataPanel, className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Nodes
            <InfoTip label="About nodes in this realm">
              {r.isRoot
                ? "Genesis nodes relay for and collect from every sub-realm, and every manifest lists them as bootstrap nodes. They carry no user data."
                : "A sub-realm is flat: a gateway and every device that reaches its network must be in the same sub-realm. An expired delegation above this guardian does not stop this realm."}
            </InfoTip>
          </span>
        }
        meta={`${r.nodeCount} commissioned · all ${r.isRoot ? "genesis" : "members"}`}
        action={
          <Link href={machinesHref({ realm: r.id })} className={cn(linkText, "text-xs font-medium")}>
            View in Nodes
          </Link>
        }
      />
      {all.length === 0 ? (
        <EmptyState
          icon={<ServerIcon />}
          title="No nodes commissioned"
          info={{
            label: "About sub-realm membership",
            text: "A sub-realm is flat: a gateway and every device that reaches its network must be in the same sub-realm.",
          }}
          action={
            g.canOperateRealm(r.id) && (
              <Button onClick={() => g.openModal({ kind: "commission", realmId: r.id })}>
                <PlusIcon data-icon="inline-start" />
                Commission node
              </Button>
            )
          }
          note="Plan membership before commissioning."
          className="py-10"
        >
          Commission a node to issue its credential and manifest.
        </EmptyState>
      ) : (
        <>
          <DataToolbar>
            <TableSearch value={query} onChange={setQuery} placeholder="Name, address or owner" label={`Search nodes in ${r.label}`} />
            {q && (
              <Button variant="ghost" size="sm" onClick={() => setQuery("")}>
                Clear filters
              </Button>
            )}
            <TableRefresh refresh={refresh} label="Refresh nodes" />
          </DataToolbar>
          <div className={cn("flex-1", dataPanelBody)}>
            <ul aria-label={`Nodes in ${r.label}`} className="divide-y md:hidden">
              {pageRows.map((n) => (
                <li key={n.id}>
                  <NodeListItem n={n} onOpen={() => g.openNode(n.id)} />
                </li>
              ))}
            </ul>
            <Table className="min-w-170 max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Node</TableHead>
                  <TableHead className={cn(tableHead, "w-28")}>{r.isRoot ? "Public address" : "Overlay address"}</TableHead>
                  <TableHead className={cn(tableHead, "w-30")}>Status</TableHead>
                  <TableHead className={cn(tableHead, "w-30")}>Credential</TableHead>
                  <TableHead className={cn(tableHead, "w-36")}>Owner</TableHead>
                  <TableHead className={cn(tableHead, "w-6")}>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${r.id}|${pager.page}|${pager.size}`}>
                {pageRows.map((n) => {
                  const openIt = () => g.openNode(n.id)
                  const open = rowOpenProps(openIt)
                  return (
                    <TableRow key={n.id} {...open} className={cn(open.className, "hover:bg-muted", n.revoked && "text-muted-foreground")}>
                      <TableCell className={cell}>
                        <div className="min-w-0">
                          <RowOpenButton name={n.name} onOpen={openIt} className="block font-mono font-medium">
                            {n.name}
                          </RowOpenButton>
                          <div className="max-w-56 truncate text-xs text-muted-foreground">{n.desc || `Last renewed ${n.renewedAgo}`}</div>
                        </div>
                      </TableCell>
                      <TableCell className={cn(cell, "font-mono text-xs")}>{n.addrShown ?? "—"}</TableCell>
                      <TableCell className={cn(cell, "text-xs")}>
                        <StateMark state={machineState(n, g.telemetryOf(n))} />
                      </TableCell>
                      <TableCell className={cell}>
                        <CredentialMeter n={n} />
                      </TableCell>
                      <TableCell className={cn(cell, "text-xs")}>
                        <OwnerEdit n={n} />
                      </TableCell>
                      <TableCell className={cell}>
                        <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>
            {rows.length === 0 && <NoMatch onClear={() => setQuery("")}>No node matches.</NoMatch>}
          </div>
          <DataPager pager={pager} />
        </>
      )}
    </Card>
  )
}

/** What the realm was minted as, where it renews, and who acts on its nodes. Read-only: set at minting. */
function RealmFacts({ r }: { r: OverlayRealmView }) {
  const g = useConsole()
  const parent = r.parent ? g.realmById(r.parent) : undefined
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Realm
            <InfoTip label="About the delegation">
              {r.isRoot
                ? g.renewal.said
                : "Renewed here with the root key held on this guardian. No node credential in this realm can outlast it."}
            </InfoTip>
          </span>
        }
        meta="Set at minting"
      />
      <FactList
        className="p-4"
        keyClassName="w-24"
        wrap
        facts={[
          { k: "Realm ID", v: r.realmIdFull },
          {
            k: "Range",
            v: (
              <>
                {r.cidr}
                {r.sharesRangeWith.length > 0 && <span className="font-sans"> · shared with {r.sharesRangeWith.join(", ")}</span>}
              </>
            ),
          },
          { k: "Parent", v: <span className="font-sans">{parent ? g.realmView(parent).title : r.isRoot && g.deployment.parent ? g.deployment.parent : "—"}</span> },
          {
            k: "Not after",
            v: (
              <>
                {r.isRoot && g.credential.notAfter ? g.credential.notAfterLabel : r.notAfterLabel}
                {r.isRoot ? (
                  g.credential.notAfter ? <span className="font-sans"> · renews with {g.renewal.with}</span> : null
                ) : (
                  <span className="font-sans"> · renews here</span>
                )}
              </>
            ),
          },
          {
            k: "Created",
            v: (
              <>
                {fdate(r.createdAt)} <span className="font-sans">· {r.createdBy}</span>
              </>
            ),
          },
          { k: "Root key", v: <span className="font-sans">Sealed · AES-256-GCM</span> },
          {
            k: "Control",
            v: <span className="font-sans">{g.cliControl ? "From the conflux CLI" : "From this console"}</span>,
            tone: g.cliControl ? "muted" : "ok",
          },
        ]}
      />
    </Card>
  )
}

/** The realm's compartments: each with how many of its nodes carry it, and whether every node can reach every other. An admin's. */
function CompartmentsPanel({ r }: { r: OverlayRealmView }) {
  const g = useConsole()
  const q = useRealmCompartments(r.id, g.can.realm)
  const rows = Object.values(q.data ?? {})
  const sets = rows.map(currentTaints)
  const names = [...new Set(sets.flat())].sort()
  const apart = sets.some((a) => sets.some((b) => !exchange(a, b)))
  const moved = rows.filter((c) => c.moved).length
  const defaults = sets.filter((s) => !s.length).length
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Compartments"
        meta={q.data ? `${plural(names.length + (defaults ? 1 : 0), "compartment")} · ${plural(rows.length, "node")}` : undefined}
        action={
          <Link href={`/network/access?realm=${encodeURIComponent(r.id)}`} className={cn(linkText, "text-xs font-medium")}>
            {g.cliControl ? "View on Access" : "Edit on Access"}
          </Link>
        }
      />
      {q.isPending ? (
        <Loading label="Loading compartments…" lines={3} className="p-4" />
      ) : q.error ? (
        <ReadError title="Compartments could not be loaded" error={q.error} retry={q} />
      ) : rows.length === 0 ? (
        <NoMatch className="py-6">No active nodes in {r.label}.</NoMatch>
      ) : (
        <div className="flex flex-col gap-2.5 px-4 py-3">
          <ul className="flex flex-col gap-2.5">
            {[...names.map((name) => ({ name, mono: true })), ...(defaults ? [{ name: "Default compartment", mono: false }] : [])].map((c) => {
              const count = c.mono ? sets.filter((s) => s.includes(c.name)).length : defaults
              return (
                <li key={c.name} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 text-xs">
                  <span className={cn("bg-muted px-2 py-0.5", c.mono && "font-mono")}>{c.name}</span>
                  <Meter value={(100 * count) / rows.length} tone="ok" label={`${count} of ${rows.length} nodes in ${c.name}`} />
                  <span className="tabular-nums">
                    <b className="font-semibold">{count}</b> <span className="text-muted-foreground">{moved ? `of ${rows.length}` : "as commissioned"}</span>
                  </span>
                </li>
              )
            })}
          </ul>
          <p className="flex items-center gap-1.5 text-xs">
            <StatusDot tone={apart ? "muted" : "ok"} className="size-2" />
            {apart ? "Some nodes cannot reach each other." : `All ${plural(rows.length, "node")} can reach each other.`}
          </p>
        </div>
      )}
    </Card>
  )
}

/** The realm's latest renewals, newest first, and its last day in a line. An auditor's and up. */
function RecentRenewals({ r, renewed, refused, className }: { r: OverlayRealmView; renewed: number; refused: number; className?: string }) {
  const g = useConsole()
  const record = useRenewalHistory(r.id, {}, g.can.realmAudit)
  const recent = (record.data ?? []).slice(0, RECENT)
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader
        title="Renewals"
        meta="Newest first"
        action={
          <Link href={`/network/renewals?realm=${encodeURIComponent(r.id)}`} className={cn(linkText, "text-xs font-medium")}>
            All renewals
          </Link>
        }
      />
      {record.isPending ? (
        <Loading label="Loading renewals…" shape="rows" lines={4} />
      ) : record.error ? (
        <ReadError title="Renewals could not be loaded" error={record.error} retry={record} />
      ) : recent.length === 0 ? (
        <NoMatch className="py-6">No renewals recorded in {r.label}.</NoMatch>
      ) : (
        <Table className="text-xs">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={cn(tableHead, "w-28")}>When (UTC)</TableHead>
              <TableHead className={tableHead}>Node</TableHead>
              <TableHead className={cn(tableHead, "w-28")}>Outcome</TableHead>
              <TableHead className={cn(tableHead, "w-32 max-sm:hidden")}>Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {recent.map((x, i) => (
              <TableRow key={`${x.at}:${i}`} className={cn("hover:bg-transparent", x.outcome === "refused" && "bg-destructive/4")}>
                <TableCell className={cn(tableCell, "font-mono text-foreground/60 tabular-nums")}>{ftime(x.at)}</TableCell>
                <TableCell className={cn(tableCell, "font-mono text-sm font-medium")}>{g.nodeById(x.nodeId)?.name ?? short(x.nodeId)}</TableCell>
                <TableCell className={tableCell}>
                  <StateMark state={{ tone: x.outcome === "refused" ? "warn" : "ok", word: x.outcome === "refused" ? "Refused" : "Renewed" }} />
                </TableCell>
                <TableCell className={cn(tableCell, "font-mono max-sm:hidden")}>{x.source}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
        Last 24 h: {renewed} renewed, {refused ? `${refused} refused` : "none refused"}.
      </p>
    </Card>
  )
}

/** The latest orders given to the realm's nodes, and the way to the whole record on Access. An auditor's and up. */
function LatestRealmControl({ r }: { r: OverlayRealmView }) {
  const g = useConsole()
  const events = useControlEvents(r.id, g.can.realmAudit)
  const latest = (events.data ?? []).slice(0, 5)
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Control activity"
        meta="Newest first, including refusals"
        action={
          <Link href={`/network/access?realm=${encodeURIComponent(r.id)}`} className={cn(linkText, "text-xs font-medium")}>
            Access
          </Link>
        }
      />
      {events.isPending ? (
        <Loading label="Loading activity…" shape="rows" lines={3} />
      ) : events.error ? (
        <ReadError title="Control activity could not be loaded" error={events.error} retry={events} />
      ) : latest.length === 0 ? (
        <NoMatch className="py-6">No control actions recorded in {r.label}.</NoMatch>
      ) : (
        <ol aria-label={`Latest control activity in ${r.label}`}>
          {latest.map((e) => {
            const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
            return (
              <li key={e.id} className="flex items-start gap-2.5 border-b px-4 py-2.5 last:border-b-0">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm">
                    <span className="font-mono">{e.actor}</span> {ACTION[e.action]}
                    {node && (
                      <>
                        {" "}
                        <b className="font-mono font-medium">{node.name}</b>
                      </>
                    )}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{[detailOf(e), ago(e.at)].filter(Boolean).join(" · ")}</span>
                </span>
                <ControlOutcome outcome={e.outcome} />
              </li>
            )
          })}
        </ol>
      )}
    </Card>
  )
}
