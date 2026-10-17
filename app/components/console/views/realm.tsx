"use client"

import Link from "next/link"
import { BoxIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { RequireCredential } from "@/components/console/first-run"
import { BlocksCard, ControlActivity } from "@/components/console/realm-control"
import { ControlCredentialCard } from "@/components/console/control-credential"
import {
  FactList,
  Meter,
  Note,
  Page,
  PanelHeader,
  StatusDot,
  RowOpenButton,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { fdate } from "@/lib/guardian/format"
import { useConsole, type RealmView as OverlayRealmView } from "@/hooks/use-console"
import { toneText } from "@/lib/guardian/tone"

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
            Overlay realm not found
          </EmptyTitle>
          <EmptyDescription>
            It may have been archived, or the chain this guardian was given does not allow sub-realms.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link href="/realms" className={buttonVariants({ variant: "outline" })}>
            <ChevronLeftIcon data-icon="inline-start" />
            Realms
          </Link>
        </EmptyContent>
      </Empty>
    </Page>
  )
}

function RealmDetail({ r }: { r: OverlayRealmView }) {
  const g = useConsole()
  const rows = g.nodes.filter((n) => n.realm === r.id).map(g.nodeView)
  const { pageRows, pager } = usePager(rows, 10, r.id)
  const cell = tableCell

  return (
    <Page>
      <div className="flex flex-wrap items-start gap-3.5">
        <Link href="/realms" aria-label="Back to Realms" className={cn(buttonVariants({ variant: "outline", size: "icon" }), "mt-0.5")}>
          <ChevronLeftIcon />
        </Link>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight">{r.title}</h1>
            <Badge variant="secondary">{r.isRoot ? "genesis tier · depth 0" : `sub-realm · depth ${r.depth}`}</Badge>
          </div>
          <div className="mt-0.5 font-mono text-xs wrap-anywhere text-muted-foreground">{r.realmIdFull}</div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {g.can.realm && !r.isRoot && (
            <>
              <Button variant="outline" onClick={() => g.openModal({ kind: "rename-realm", realmId: r.id })}>
                Rename
              </Button>
              <Button variant="outline" onClick={() => g.openModal({ kind: "archive-realm", realmId: r.id })}>
                Archive
              </Button>
            </>
          )}
          {g.can.commission && (
            <Button onClick={() => g.openModal({ kind: "commission", realmId: r.id })}>
              <PlusIcon data-icon="inline-start" />
              {r.isRoot ? "Commission genesis node" : `Commission into ${r.name}`}
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-stretch gap-4">
        <Card className="min-h-80 min-w-0 grow-2 basis-140 gap-0 py-0">
          <PanelHeader
            title="Nodes"
            meta={`${r.nodeCount} commissioned · role ${r.isRoot ? "genesis" : "member"}, derived from where it sits`}
          />
          {rows.length === 0 ? (
            <Empty className="py-10">
              <EmptyHeader className="max-w-100">
                <EmptyTitle className="font-semibold">Nothing commissioned yet</EmptyTitle>
                <EmptyDescription>
                  A gateway and every device that reaches its network must share this sub-realm. Decide that before
                  commissioning — moving a machine is a re-commission.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <div className="flex-1">
                <Table className="min-w-155">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Node</TableHead>
                      <TableHead className={tableHead}>{r.isRoot ? "Public address" : "Overlay address"}</TableHead>
                      <TableHead className={cn(tableHead, "w-28")}>Credential</TableHead>
                      <TableHead className={cn(tableHead, "w-28")}>Last renewed</TableHead>
                      <TableHead className={cn(tableHead, "w-6")}>
                        <span className="sr-only">Open</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pageRows.map((n) => {
                      const openIt = () => g.openNode(n.id)
                      const open = rowOpenProps(openIt)
                      return (
                        <TableRow
                          key={n.id}
                          {...open}
                          className={cn(open.className, "hover:bg-muted", n.revoked && "text-muted-foreground")}
                        >
                          <TableCell className={cn(cell, "py-2.5")}>
                            <div className="flex min-w-0 items-center gap-2.5">
                              <StatusDot tone={n.dotTone} />
                              <div className="min-w-0">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <RowOpenButton name={n.name} onOpen={openIt} className="font-medium">
                                    {n.name}
                                  </RowOpenButton>
                                  {n.block && <Badge variant="destructive">blocked</Badge>}
                                </div>
                                <div className="truncate font-mono text-xs text-muted-foreground">{n.anchorShort}</div>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className={cn(cell, "font-mono text-xs")}>{n.addrShown ?? "—"}</TableCell>
                          <TableCell className={cn(cell, "text-xs font-medium", toneText[n.credTone])}>
                            {n.credLabel}
                          </TableCell>
                          <TableCell className={cn(cell, "text-xs text-muted-foreground")}>{n.renewedAgo}</TableCell>
                          <TableCell className={cell}>
                            <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
              <DataPager pager={pager} />
            </>
          )}
        </Card>

        <div className="flex min-w-0 grow basis-75 flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader title="Delegation" />
            <div className="flex flex-col gap-2.5 p-4">
              <div className="flex items-baseline gap-2">
                <span className={cn("font-mono text-2xl font-semibold", toneText[r.tone])}>{r.days}</span>
                <span className="text-sm text-muted-foreground">
                  days ·{" "}
                  {r.isRoot ? "renewed automatically with Traveller" : "renewed here, from the root key this host holds"}
                </span>
              </div>
              <Meter value={r.pct} tone={r.tone} label="Delegation remaining" />
              <FactList
                className="border-t pt-2.5"
                keyClassName="w-21"
                facts={[
                  { k: "Range", v: r.cidr },
                  { k: "Not after", v: r.notAfterLabel },
                  { k: "Created", v: `${fdate(r.createdAt)} · ${r.createdBy}` },
                  { k: "Root key", v: "sealed · AES-256-GCM" },
                  { k: "Taint", v: r.isRoot ? "—" : r.name },
                ]}
              />
            </div>
          </Card>
          <BlocksCard r={r} />
          {g.cliControl && g.can.commission && <ControlCredentialCard r={r} />}
          <Note>
            {r.isRoot
              ? "Nodes here relay for and collect from everything beneath, and are in the bootstrap list of every manifest. They can exchange data only with each other — and nothing else is in this realm, so they carry no user data."
              : "Every sub-realm is flat. A subnet gateway and every device that reaches its network must be here together — MayExchangeData allows nothing else. A lapse above this guardian does not stop this realm."}
          </Note>
        </div>
      </div>

      {g.can.audit && <ControlActivity r={r} />}
    </Page>
  )
}
