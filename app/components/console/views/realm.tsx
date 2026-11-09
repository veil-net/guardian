"use client"

import * as React from "react"
import Link from "next/link"
import { BoxIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { InfoTip } from "@/components/console/info-tip"
import { InlineEdit } from "@/components/console/inline-edit"
import { NodeListItem } from "@/components/console/node-list"
import { RequireCredential } from "@/components/console/first-run"
import { BlocksCard, ControlActivity } from "@/components/console/realm-control"
import { ControlCredentialCard } from "@/components/console/control-credential"
import {
  dataPanel,
  dataPanelBody,
  FactList,
  FigureStrip,
  HeaderFold,
  Meter,
  Page,
  PanelHeader,
  RowOpenButton,
  StickyHeader,
  TableRows,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { OwnerEdit, usePeople } from "@/components/console/protect/owner"
import { CredentialMeter, machinesHref, machineState, ownerName, StateMark } from "@/components/console/protect/vocabulary"
import { fdate } from "@/lib/guardian/format"
import { useConsole, useRefreshFleet, type RealmView as OverlayRealmView } from "@/hooks/use-console"
import { useRenameRealm } from "@/hooks/use-realms"
import { meterTone, toneText } from "@/lib/guardian/tone"

/** One overlay realm: its nodes and its delegation. `realmId` is the decoded route segment. */
export function RealmView({ realmId }: { realmId: string }) {
  return (
    <RequireCredential>
      <Realm realmId={realmId} />
    </RequireCredential>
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
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BoxIcon />
          </EmptyMedia>
          <EmptyTitle role="heading" aria-level={1}>
            Realm not found
          </EmptyTitle>
          <EmptyDescription>
            It may have been archived, or this guardian&apos;s chain does not allow sub-realms.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link href="/protect/realms" className={buttonVariants({ variant: "outline" })}>
            <ChevronLeftIcon data-icon="inline-start" />
            Realms
          </Link>
        </EmptyContent>
      </Empty>
    </Page>
  )
}

/** A realm's name, as the API holds it. */
const DISPLAY_NAME = /^[A-Za-z0-9 _-]{1,64}$/

function RealmDetail({ r }: { r: OverlayRealmView }) {
  const g = useConsole()
  const refresh = useRefreshFleet([r.id])
  const rename = useRenameRealm()
  const [query, setQuery] = React.useState("")
  const q = query.trim().toLowerCase()
  const people = usePeople()
  const all = g.nodes.filter((n) => n.realm === r.id).map(g.nodeView)
  const rows = all.filter(
    (n) => !q || `${n.name} ${n.address ?? ""} ${n.publicAddr ?? ""} ${n.anchor} ${ownerName(n.owner, people)}`.toLowerCase().includes(q)
  )
  const active = all.filter((n) => !n.revoked)
  const heard = active.filter((n) => !g.telemetryOf(n).silent).length
  const care = active.filter((n) => n.days <= 7).length
  const blocks = g.blocksOf(r.id).blocks.length
  const { pageRows, pager } = usePager(rows, 10, `${r.id}|${q}`)
  const cell = tableCell
  // Name and description only: the range is fixed, as nodes already hold addresses from it.
  const editable = g.can.realm && !r.isRoot

  return (
    <Page>
      {/* Pinned as the page scrolls; on a phone the realm ID and the description fold away once it has. */}
      <StickyHeader className="flex flex-wrap items-start gap-3.5">
        <Link href="/protect/realms" aria-label="Back to Realms" className={cn(buttonVariants({ variant: "outline", size: "icon" }), "mt-0.5")}>
          <ChevronLeftIcon />
        </Link>
        <div className="flex min-w-0 max-w-160 grow basis-80 flex-col gap-1">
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
              <h1 className="text-xl font-semibold tracking-tight">{r.title}</h1>
            </InlineEdit>
            <Badge variant="secondary">{r.isRoot ? "Genesis tier · depth 0" : `Sub-realm · depth ${r.depth}`}</Badge>
          </div>
          <HeaderFold>
            <div className="font-mono text-xs wrap-anywhere text-muted-foreground">{r.realmIdFull}</div>
          </HeaderFold>
          {(r.desc || editable) && (
            <HeaderFold>
              <InlineEdit
                label="description"
                value={r.desc}
                canEdit={editable}
                multiline
                maxLength={256}
                className="mt-1"
                onSave={async (description) => {
                  await rename.mutateAsync({ realmId: r.id, name: r.name, description })
                  g.flash("Description saved.")
                }}
              >
                <p className={cn("text-sm text-muted-foreground", !r.desc && "italic")}>
                  {r.desc || "No description"}
                </p>
              </InlineEdit>
            </HeaderFold>
          )}
        </div>
        {/* On a phone the actions take the width, pinned at the top. */}
        <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-1">
          {editable && (
            <Button variant="destructive" onClick={() => g.openModal({ kind: "archive-realm", realmId: r.id })}>
              Archive
            </Button>
          )}
          {g.can.commission && (
            <Button onClick={() => g.openModal({ kind: "commission", realmId: r.id })}>
              <PlusIcon data-icon="inline-start" />
              {r.isRoot ? "Commission genesis node" : `Commission into ${r.name}`}
            </Button>
          )}
        </div>
      </StickyHeader>

      <FigureStrip
        label={`${r.label} at a glance`}
        className="lg:grid-cols-4"
        figures={[
          {
            key: "connected",
            label: "Connected",
            value: heard,
            of: `of ${active.length}`,
            note: active.length - heard ? `${active.length - heard} not reporting` : active.length ? "All reporting" : "No nodes",
            href: machinesHref({ realm: r.id, filter: active.length - heard ? "silent" : "all" }),
          },
          {
            key: "care",
            label: "Credentials needing attention",
            value: care,
            tone: care ? "warn" : "default",
            note: "Expired or expiring within 7 days",
            href: machinesHref({ realm: r.id, filter: "expiring" }),
          },
          {
            key: "delegation",
            label: "Delegation",
            value: r.days,
            of: r.days === 1 ? "day" : "days",
            tone: r.tone,
            children: <Meter value={r.pct} tone={meterTone(r.tone)} label={`${r.label} delegation remaining`} />,
          },
          { key: "blocks", label: "Blocks in force", value: blocks, href: `/protect/access?realm=${encodeURIComponent(r.id)}` },
        ]}
      />

      <div className="flex flex-wrap items-stretch gap-4">
        <Card className={cn("min-h-80 min-w-0 grow-2 basis-140 gap-0 py-0", dataPanel)}>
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
              <Link href={machinesHref({ realm: r.id })} className="text-sm text-primary underline-offset-4 hover:underline dark:text-sidebar-primary">
                View in Nodes
              </Link>
            }
          />
          {all.length === 0 ? (
            <Empty className="py-10">
              <EmptyHeader className="max-w-100">
                <EmptyTitle className="font-semibold">No nodes commissioned</EmptyTitle>
                <EmptyDescription>
                  A gateway and every device that reaches its network must be in the same sub-realm. Plan membership
                  before commissioning.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <DataToolbar>
                <TableSearch value={query} onChange={setQuery} placeholder="Name, address or owner" label={`Search nodes in ${r.label}`} />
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
                <Table className="min-w-175 max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Node</TableHead>
                      <TableHead className={tableHead}>{r.isRoot ? "Public address" : "Overlay address"}</TableHead>
                      <TableHead className={cn(tableHead, "w-30")}>Status</TableHead>
                      <TableHead className={cn(tableHead, "w-32")}>Credential</TableHead>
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
                        <TableRow
                          key={n.id}
                          {...open}
                          className={cn(open.className, "hover:bg-muted", n.revoked && "text-muted-foreground")}
                        >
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

        <div className="flex min-w-0 grow basis-75 flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader
              title={
                <span className="flex items-center gap-1.5">
                  Delegation
                  <InfoTip label="About the delegation">
                    {r.isRoot
                      ? "Renewed automatically with Traveller."
                      : "Renewed here with the root key held on this guardian. No node credential in this realm can outlast it."}
                  </InfoTip>
                </span>
              }
            />
            <div className="flex flex-col gap-2.5 p-4">
              <div className="flex items-baseline gap-2">
                <span className={cn("font-mono text-2xl font-semibold", toneText[r.tone])}>{r.days}</span>
                <span className="text-sm text-muted-foreground">days left</span>
              </div>
              <Meter value={r.pct} tone={meterTone(r.tone)} label="Delegation remaining" />
              <FactList
                className="border-t pt-2.5"
                keyClassName="w-21"
                facts={[
                  { k: "Range", v: r.cidr },
                  { k: "Not after", v: r.notAfterLabel },
                  { k: "Created", v: `${fdate(r.createdAt)} · ${r.createdBy}` },
                  { k: "Root key", v: "Sealed · AES-256-GCM" },
                  { k: "Compartment", v: r.isRoot ? "—" : r.name },
                ]}
              />
            </div>
          </Card>
          <BlocksCard r={r} />
          {g.cliControl && g.can.commission && <ControlCredentialCard r={r} />}
        </div>
      </div>

      {g.can.audit && <ControlActivity r={r} />}
    </Page>
  )
}
