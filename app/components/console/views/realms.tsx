"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableSearch } from "@/components/console/data-toolbar"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { InfoTip } from "@/components/console/info-tip"
import {
  Blocked,
  dataPanel,
  dataPanelBody,
  Eyebrow,
  FactList,
  Meter,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  rowOpenProps,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { realmHref } from "@/components/console/protect/vocabulary"
import { TreeCell, treeIndent, treeRows } from "@/components/console/tree-table"
import { fdate, plural } from "@/lib/guardian/format"
import { RoleRequired } from "@/components/console/states"
import { useConsole, type RealmView } from "@/hooks/use-console"
import { meterTone, timeLeftTone, toneBadge, type Tone } from "@/lib/guardian/tone"

export function RealmsView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.protect ? (
        <Page>
          <PageHeader title="Realms" description="Overlay realms and delegated sub-realms." />
          <RoleRequired title="Manager or User role required">
            Network fleet operations are not part of the Auditor role.
          </RoleRequired>
        </Page>
      ) : g.isUserOnly ? (
        <Page>
          <PageHeader title="Realms" description="Overlay realms and delegated sub-realms." />
          <RoleRequired title="Manager role required">Your nodes are under Nodes.</RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <Realms />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function Realms() {
  const g = useConsole()
  const views = g.realms.map(g.realmView)
  const subs = views.filter((r) => !r.isRoot)
  const levelsUsed = Math.max(0, ...g.realms.map((r) => r.depth))
  const levelsLeft = Math.max(0, g.pathLen - levelsUsed)
  const scopedView = g.scopedManager || g.isUserOnly
  const noDelegation = !scopedView && g.pathLen === 0
  const credentialDays = g.credential.notAfter ? g.credential.days : null
  const daysOf = (r: RealmView) => (r.isRoot && credentialDays !== null ? credentialDays : r.days)
  const notAfterOf = (r: RealmView) => (r.isRoot && g.credential.notAfter ? g.credential.notAfterLabel : r.notAfterLabel)

  // Who is connected, realm by realm.
  const activeIn = (r: RealmView) => g.active.filter((n) => n.realm === r.id)
  const heardIn = (r: RealmView) => activeIn(r).filter((n) => !g.telemetryOf(n).silent).length
  const heard = views.reduce((sum, r) => sum + heardIn(r), 0)
  const shared = new Set(subs.filter((r) => r.sharesRangeWith.length).map((r) => r.cidr)).size

  // The delegation that ends first, and every realm's on the time-left scale.
  const soonest = [...views].sort((a, b) => daysOf(a) - daysOf(b))[0]
  const tones = views.map((r) => timeLeftTone(daysOf(r)))
  const tally = (t: Tone) => tones.filter((x) => x === t).length

  const tiles: Tile[] = [
    {
      key: "tree",
      area: "Realms",
      label: "Tree",
      figure: views.length,
      context: `${views.length === 1 ? "realm" : "realms"} · ${plural(g.active.length, "active node")}`,
      counts: [
        ...(g.rootRealm ? [{ key: "root", n: 1, word: "guardian realm" }] : []),
        { key: "subs", n: subs.length, word: subs.length === 1 ? "sub-realm" : "sub-realms" },
        ...(shared ? [{ key: "shared", n: shared, word: shared === 1 ? "shared range" : "shared ranges" }] : []),
      ],
    },
    {
      key: "connected",
      area: "Nodes",
      label: "Connected",
      action: { href: "/network/nodes", label: "Nodes" },
      figure: heard,
      context: `of ${plural(g.active.length, "node")} reporting`,
      bar: {
        label: `${heard} connected, ${g.active.length - heard} not reporting`,
        parts: [
          { key: "connected", value: heard, tone: "ok" },
          { key: "silent", value: g.active.length - heard, tone: "muted" },
        ],
      },
      counts: [
        { key: "connected", tone: "ok", n: heard, word: "connected" },
        { key: "silent", tone: "muted", n: g.active.length - heard, word: "not reporting" },
      ],
    },
    ...(soonest
      ? [
          {
            key: "delegation",
            area: "Delegation",
            label: "Soonest to end",
            action: { href: realmHref(soonest.id), label: `Open ${soonest.isRoot ? "guardian realm" : soonest.name}` },
            figure: daysOf(soonest) < 0 ? "Expired" : `${daysOf(soonest)} d`,
            context: `${soonest.label}, until ${notAfterOf(soonest)}`,
            bar: {
              label: `${tally("bad") + tally("warn")} within 7 days, ${tally("default")} within 30 days, ${tally("ok")} longer`,
              parts: [
                { key: "bad", value: tally("bad"), tone: "bad" as const },
                { key: "warn", value: tally("warn"), tone: "warn" as const },
                { key: "default", value: tally("default"), tone: "default" as const },
                { key: "ok", value: tally("ok"), tone: "ok" as const },
              ],
            },
            counts: [
              ...(tally("bad") ? [{ key: "bad", tone: "bad" as const, n: tally("bad"), word: "expired" }] : []),
              { key: "warn", tone: "warn" as const, n: tally("warn"), word: "within 7 days" },
              { key: "default", tone: "default" as const, n: tally("default"), word: "within 30 days" },
              { key: "ok", tone: "ok" as const, n: tally("ok"), word: "longer" },
            ],
          },
        ]
      : []),
  ]

  return (
    <Page>
      <PageHeader
        title="Realms"
        description="The guardian realm and its sub-realms, with ranges, nodes and delegation."
        info={{
          label: "About realms",
          text: "Overlay realms, separate from the Keycloak realm used for sign-in. Each sub-realm is delegated from the guardian realm, and its nodes exchange data only with each other.",
        }}
      >
        {g.can.realm && (
          <Blocked reason={noDelegation && "This credential cannot delegate: its pathLen is 0."}>
            <Button disabled={noDelegation} onClick={() => g.openModal({ kind: "new-realm" })}>
              <PlusIcon data-icon="inline-start" />
              New sub-realm
            </Button>
          </Blocked>
        )}
      </PageHeader>

      <TileStrip label="Realms at a glance" tiles={tiles} />

      {/* After a downgrade the sub-realms are still here, and nothing renews them:
          they run cut at their dates (conflux-node.credential.ts, the run cut). */}
      {noDelegation && subs.length > 0 && (
        <Note className="flex items-center gap-2 text-sm/relaxed text-foreground">
          <b className="font-semibold">
            {subs.length === 1 ? "This sub-realm" : `These ${subs.length} sub-realms`} can no longer be renewed.
          </b>
          <InfoTip label="What happens when they expire">
            This guardian&apos;s delegation now has pathLen 0, so it cannot re-sign them. Each remains valid until the
            date in its row; after that, the sub-realm is cut from the guardian realm and its nodes continue to work
            with each other. A credential that grants a delegation level renews them again.
          </InfoTip>
        </Note>
      )}

      {noDelegation && subs.length === 0 && (
        <Note className="flex items-center gap-2 text-sm/relaxed text-foreground">
          <b className="font-semibold">Sub-realms are not available on this credential.</b>
          <InfoTip label="Why there are no sub-realms">
            This guardian&apos;s chain has pathLen 0, so every node is in the guardian realm and can exchange data
            with every other. Separating nodes requires a delegation level.
          </InfoTip>
        </Note>
      )}

      <div className="flex flex-wrap items-start gap-4">
        <RealmTree className="min-w-0 grow-999 basis-160" views={views} heardIn={heardIn} activeIn={activeIn} />

        {!scopedView && (
          <Card className="min-w-0 grow basis-75 gap-0 py-0">
            <PanelHeader title="Delegation chain" meta="From the verified chain" />
            <div className="flex flex-col gap-3.5 p-4">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-3xl font-semibold tracking-tight tabular-nums">{levelsLeft}</span>
                <span className="text-sm text-muted-foreground">{levelsLeft === 1 ? "level left" : "levels left"}</span>
                <Badge
                  variant="outline"
                  className={cn(noDelegation ? toneBadge.muted : softBadge, "ml-auto self-center")}
                >
                  {noDelegation ? "No sub-realms" : "New sub-realms allowed"}
                </Badge>
              </div>
              <p className="text-xs text-foreground/60">
                {noDelegation
                  ? subs.length > 0
                    ? "No new sub-realms; the ones here are no longer renewed."
                    : "Every node is in the guardian realm."
                  : levelsUsed >= g.pathLen
                    ? "Sub-realms allowed, without nesting."
                    : "Nested sub-realms allowed."}
              </p>
              <FactList
                className="border-t pt-3"
                keyClassName="w-26"
                wrap
                facts={[
                  { k: "pathLen", v: g.pathLen },
                  { k: "Levels used", v: <span>{levelsUsed} <span className="font-sans">· sub-realms at depth {levelsUsed}</span></span> },
                  { k: "Guardian ID", v: g.deployment.guardianId },
                  { k: "Parent", v: g.deployment.parent },
                ]}
              />
              <p className="text-xs text-muted-foreground">Creating a sub-realm uses a delegation level that archiving does not restore.</p>
            </div>
          </Card>
        )}
      </div>

      {g.archived.length > 0 && (
        <div className="flex flex-col gap-2">
          <Eyebrow>Archived</Eyebrow>
          <ul className="flex flex-wrap gap-2">
            {g.archived.map((r) => (
              <li
                key={`${r.id}:${r.archivedAt}`}
                className="inline-flex h-7 items-center gap-2 border border-dashed px-2.5 text-sm text-muted-foreground"
              >
                {r.name}
                <span className="font-mono text-xs">
                  {r.cidr} · archived {r.archivedAt ? fdate(r.archivedAt) : "—"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Page>
  )
}

/**
 * The realms as a tree table: the guardian realm over its sub-realms (and
 * theirs), each with its range, its nodes connected as a meter and its
 * delegation left on the time-left scale. A row opens its realm's page; on a
 * phone the rows are an indented list.
 */
function RealmTree({
  views,
  heardIn,
  activeIn,
  className,
}: {
  views: RealmView[]
  heardIn: (r: RealmView) => number
  activeIn: (r: RealmView) => unknown[]
  className?: string
}) {
  const g = useConsole()
  const router = useRouter()
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const rows = treeRows(
    views,
    (r) => r.id,
    (r) => r.parent
  ).filter((row) => !q || [row.item.name, row.item.title, row.item.cidr, row.item.desc].join(" ").toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, 20, q)
  const subs = views.filter((r) => !r.isRoot).length
  const facts = (r: RealmView) => {
    const of = activeIn(r).length
    const heard = heardIn(r)
    const hasRootCred = r.isRoot && !!g.credential.notAfter
    const days = hasRootCred ? g.credential.days : r.days
    return {
      of,
      heard,
      days,
      tone: timeLeftTone(days),
      until: hasRootCred ? `${g.credential.notAfterLabel} · ${g.renewal.source}` : r.notAfterLabel,
      pct: hasRootCred ? g.credential.pct : r.pct,
      connected: of ? `of ${of}${of - heard ? ` · ${of - heard} not reporting` : ""}` : "No nodes",
    }
  }

  return (
    <section aria-labelledby="realm-tree" className={className}>
      <Card className={cn("min-h-70 gap-0 py-0", dataPanel)}>
        <PanelHeader
          title={<span id="realm-tree">Realm tree</span>}
          meta={g.rootRealm ? `1 guardian realm · ${plural(subs, "sub-realm")}` : plural(subs, "sub-realm")}
          action={<span className="text-xs text-muted-foreground max-lg:hidden">Sub-realm nodes exchange data only with each other</span>}
        />
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Realm name or CIDR range" label="Search realms" />
          {q && (
            <Button variant="ghost" size="sm" onClick={() => setQuery("")}>
              Clear filters
            </Button>
          )}
        </DataToolbar>

        <div className={cn("flex-1", dataPanelBody)}>
        {rows.length === 0 ? (
          <NoMatch onClear={q ? () => setQuery("") : undefined}>No realms match.</NoMatch>
        ) : (
        <>
        {/* A phone: each realm a whole-row link, indented under its parent. */}
        <ul aria-label="Realm tree" className="divide-y md:hidden">
          {pageRows.map(({ item: r, depth }) => {
            const f = facts(r)
            return (
              <li key={r.id}>
                <Link
                  href={realmHref(r.id)}
                  className="flex min-h-16 items-center gap-3 py-3 pr-2 outline-none active:bg-muted focus-visible:bg-muted"
                  style={{ paddingLeft: `calc(1rem + ${treeIndent(depth)})` }}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-semibold">{r.isRoot ? r.title : r.name}</span>
                      <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{r.cidr}</span>
                    </span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      <StatusDot tone={f.of && f.heard === f.of ? "ok" : "muted"} />
                      {f.heard} {f.connected}
                      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-foreground">
                        {f.tone !== "ok" && <StatusDot tone={f.tone} className="size-2" />}
                        <span className="font-mono">{f.days < 0 ? "Expired" : `${f.days} d`}</span>
                      </span>
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            )
          })}
        </ul>

        {/* Fixed columns: the realm's column takes the rest, its description cut to it. */}
        <Table className="min-w-160 table-fixed max-md:hidden">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Realm</TableHead>
              <TableHead className={cn(tableHead, "w-36")}>Range</TableHead>
              <TableHead className={cn(tableHead, "w-42")}>Nodes connected</TableHead>
              <TableHead className={cn(tableHead, "w-50")}>Delegation left</TableHead>
              <TableHead className={cn(tableHead, "w-6")}>
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableRows animateKey={`${pager.page}|${pager.size}`}>
            {pageRows.map((row) => {
              const r = row.item
              const f = facts(r)
              const open = rowOpenProps(() => router.push(realmHref(r.id)))
              return (
                <TableRow key={r.id} {...open} className={cn(open.className, "hover:bg-muted/50")}>
                  <TreeCell row={row} className="py-3 whitespace-normal">
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <Link
                          href={realmHref(r.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="font-semibold whitespace-nowrap underline-offset-4 outline-none hover:underline focus-visible:underline"
                        >
                          {r.isRoot ? r.title : r.name}
                        </Link>
                        {r.isRoot && (
                          <Badge variant="secondary" className={softBadge}>
                            Root key held here
                          </Badge>
                        )}
                        <span className="truncate text-xs text-muted-foreground">{r.isRoot ? "depth 0" : `Sub-realm · depth ${r.depth}`}</span>
                      </span>
                      <span className="truncate text-xs text-muted-foreground" title={r.isRoot ? undefined : r.desc}>
                        {r.isRoot ? "Genesis nodes: publicly reachable, relay for every sub-realm, carry no user data." : r.desc || "No description"}
                      </span>
                    </span>
                  </TreeCell>
                  <TableCell className={tableCell}>
                    <span className="flex flex-col gap-0.5">
                      <span className="font-mono text-xs">{r.cidr}</span>
                      {r.sharesRangeWith.length > 0 && (
                        <span className="text-xs text-muted-foreground">Shared with {r.sharesRangeWith.join(", ")}</span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className={tableCell}>
                    <span className="flex flex-col gap-1.5">
                      <span className="flex items-baseline gap-1.5">
                        <b className="font-semibold tabular-nums">{f.heard}</b>
                        <span className="text-xs text-muted-foreground">{r.isRoot && f.of ? `of ${f.of} genesis ${f.of === 1 ? "node" : "nodes"}` : f.connected}</span>
                      </span>
                      <Meter value={f.of ? (100 * f.heard) / f.of : 0} tone="ok" label={`${f.heard} of ${f.of} nodes connected in ${r.label}`} />
                    </span>
                  </TableCell>
                  <TableCell className={tableCell}>
                    <span className="flex flex-col gap-1.5">
                      <span className="flex items-center gap-1.5">
                        {f.tone !== "ok" && <StatusDot tone={f.tone} className="size-2" />}
                        <b className="font-mono font-medium tabular-nums">{f.days < 0 ? "Expired" : `${f.days} d`}</b>
                        <span className="truncate text-xs text-muted-foreground">{f.until}</span>
                      </span>
                      <Meter value={f.pct} tone={meterTone(f.tone)} label={`${r.label} delegation remaining`} />
                    </span>
                  </TableCell>
                  <TableCell className={tableCell}>
                    <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground" />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableRows>
        </Table>
        </>
        )}
        </div>
        {rows.length > 0 && <DataPager pager={pager} />}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t px-4 py-2.5 text-xs text-foreground/60">
          <span>The guardian realm renews with {g.renewal.with}; each sub-realm renews here, with the root key held on this guardian.</span>
          <span className="ml-auto flex gap-3.5">
            <span className="flex items-center gap-1.5">
              <StatusDot tone="warn" />
              Within 7 days
            </span>
            <span className="flex items-center gap-1.5">
              <StatusDot tone="default" />
              Within 30 days
            </span>
          </span>
        </div>
      </Card>
    </section>
  )
}
