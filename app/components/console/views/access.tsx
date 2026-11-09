"use client"

import * as React from "react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ControlCredentialCard } from "@/components/console/control-credential"
import { ScopeControls, useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { CompartmentsEdit, currentTaints, describeTaints } from "@/components/console/node-controls"
import {
  Loading,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  softBadge,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { BlocksCard, ControlActivity } from "@/components/console/realm-control"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { useControlEvents, useRealmCompartments } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import type { ApiRealmCompartments } from "@/lib/guardian/api-types"
import { ago, plural } from "@/lib/guardian/format"
import { toneBadge, toneText } from "@/lib/guardian/tone"

/**
 * Access, one realm at a time: where each node sits and so which nodes can
 * reach each other (an admin's), the nodes blocked, the networks last set from
 * here, and every order an operator gave (an auditor's and up) — with, where
 * console control is off, the credential to act from the CLI.
 */
export function AccessView() {
  return (
    <RequireCredential>
      <Access />
    </RequireCredential>
  )
}

function Access() {
  const g = useConsole()
  // One realm at a time: the scope's, or the first sub-realm while the scope is every realm.
  const fallback = useFallbackRealm()
  const [params] = useScopedParams(
    (_, realm) => ({ realm: realm === ALL_REALMS ? "" : realm }),
    (p) => `/protect/access${p.realm ? `?realm=${encodeURIComponent(p.realm)}` : ""}`
  )
  const realmId = params.realm || fallback
  const realm = g.realms.find((r) => r.id === realmId)
  if (!realm) return null
  const r = g.realmView(realm)

  return (
    <Page>
      <PageHeader
        title="Access"
        scope={<RealmScope place="page" />}
        description={`Compartments, reachability, blocks and control activity in ${r.label}.`}
        info={{
          label: "About access",
          text: "Each realm's admin node issues every control order: it signs node compartments, holds the blocks in force and sets the networks a node serves. Every member enforces them.",
        }}
      >
        <ScopeControls>
          <Badge variant="secondary" className={g.cliControl ? toneBadge.muted : softBadge}>
            {g.cliControl ? "Control from the CLI" : "Control from this console"}
          </Badge>
        </ScopeControls>
      </PageHeader>

      {g.can.realm && <CompartmentsAndReach r={r} />}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <BlocksCard r={r} />
        <div className="flex min-w-0 flex-col gap-4">
          {g.can.audit && <NetworksServed r={r} />}
          {g.cliControl && g.can.commission && <ControlCredentialCard r={r} />}
        </div>
      </div>

      {g.can.audit && <ControlActivity r={r} />}
    </Page>
  )
}

/** Whether two nodes exchange data: one must carry every compartment the other does. */
function exchange(a: string[], b: string[]) {
  return a.every((x) => b.includes(x)) || b.every((x) => a.includes(x))
}

/** The most nodes the grid draws: past it, a grid is no longer read at a glance. */
const GRID_MAX = 16

/** Every active node's compartments, each moved in place by an admin, and the reachability matrix. */
function CompartmentsAndReach({ r }: { r: RealmView }) {
  const g = useConsole()
  const q = useRealmCompartments(r.id, g.can.realm)
  const rows = Object.values(q.data ?? {}).sort((a, b) => a.name.localeCompare(b.name))
  const groups = new Set(rows.flatMap((c) => currentTaints(c)))

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Card className="min-w-0 gap-0 py-0">
        <PanelHeader
          title={
            <span className="flex items-center gap-1.5">
              Compartments
              <InfoTip label="How compartments control reachability">
                Signed by the realm&apos;s admin node and enforced by every member. Two nodes exchange data only when one
                carries every compartment the other carries. Moving a node requires no restart.
              </InfoTip>
            </span>
          }
          meta={q.data ? `${plural(rows.length, "node")} in ${groups.size || "the default"} ${groups.size > 1 ? "compartments" : "compartment"}` : undefined}
        />
        {q.isPending ? (
          <Loading label="Loading compartments…" lines={4} className="p-4" />
        ) : q.error ? (
          <Note className="m-4">{q.error.message}</Note>
        ) : rows.length === 0 ? (
          <p className="p-4 text-xs text-muted-foreground">No active nodes in {r.label}.</p>
        ) : (
          <Table className="text-xs">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={cn(tableHead, "w-32")}>Node</TableHead>
                <TableHead className={tableHead}>Compartments</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
                <CompartmentRow key={c.nodeId} c={c} />
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <ReachGrid r={r} rows={rows} pending={q.isPending} />
    </div>
  )
}

function CompartmentRow({ c }: { c: ApiRealmCompartments }) {
  const g = useConsole()
  const node = g.nodeById(c.nodeId)
  const n = node ? g.nodeView(node) : undefined
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell className={cn(tableCell, "align-top")}>
        {n ? (
          <RowOpenButton name={n.name} onOpen={() => g.openNode(n.id)} className="h-6 font-mono font-medium underline-offset-2 hover:underline">
            {c.name}
          </RowOpenButton>
        ) : (
          <span className="font-mono font-medium">{c.name}</span>
        )}
      </TableCell>
      <TableCell className={cn(tableCell, "whitespace-normal")}>
        {n ? <CompartmentsEdit n={n} c={c} label={`compartments of ${c.name}`} /> : describeTaints(currentTaints(c))}
      </TableCell>
    </TableRow>
  )
}

/** Which nodes can exchange data, worked out from where each node sits. */
function ReachGrid({ r, rows, pending }: { r: RealmView; rows: ApiRealmCompartments[]; pending: boolean }) {
  const drawn = rows.slice(0, GRID_MAX)
  const apart = drawn.some((a) => drawn.some((b) => !exchange(currentTaints(a), currentTaints(b))))
  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Reachability matrix"
        meta={drawn.length ? (apart ? "Some nodes are isolated" : "All nodes can reach each other") : undefined}
      />
      {pending ? (
        <Loading label="Calculating reachability…" lines={4} className="p-4" />
      ) : drawn.length < 2 ? (
        <p className="p-4 text-xs text-muted-foreground">
          The matrix needs at least two active nodes; {r.label} has {drawn.length}.
        </p>
      ) : (
        <div className="flex flex-col gap-2 p-4">
          {/* A table that must stay a table: it scrolls inside its own box on a narrow screen. */}
          {/* Relative, so the words for a screen reader stay inside the box that scrolls;
              focusable, so a keyboard can scroll it too. */}
          <div
            role="region"
            aria-label={`Reachability matrix for ${r.label}`}
            tabIndex={0}
            className="relative overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <table aria-label={`Nodes in ${r.label} that can exchange data`} className="border-collapse text-xs">
              <thead>
                <tr>
                  <td className="p-1" />
                  {drawn.map((c) => (
                    <th key={c.nodeId} scope="col" className="px-1.5 pb-1.5 text-center font-mono font-normal whitespace-nowrap text-muted-foreground">
                      {c.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {drawn.map((a) => (
                  <tr key={a.nodeId}>
                    <th scope="row" className="truncate pr-2 text-left font-mono font-normal whitespace-nowrap">
                      {a.name}
                    </th>
                    {drawn.map((b) => {
                      const self = a.nodeId === b.nodeId
                      const yes = exchange(currentTaints(a), currentTaints(b))
                      return (
                        <td
                          key={b.nodeId}
                          className={cn("relative h-7 border text-center", self ? "bg-muted" : yes ? toneText.ok : "text-muted-foreground")}
                        >
                          {self ? (
                            <span className="sr-only">Same node</span>
                          ) : (
                            <>
                              <span aria-hidden>{yes ? "✓" : "—"}</span>
                              <span className="sr-only">{yes ? "can exchange data" : "cannot exchange data"}</span>
                            </>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            ✓ Can exchange data · — Cannot exchange data
            {rows.length > GRID_MAX && ` · first ${GRID_MAX} of ${rows.length} nodes shown`}
          </p>
        </div>
      )}
    </Card>
  )
}

/** The networks last set for each node from here, from the record: the node's own configuration takes precedence. */
function NetworksServed({ r }: { r: RealmView }) {
  const g = useConsole()
  const events = useControlEvents(r.id, g.can.audit)
  // The newest order to each node that went through, newest first.
  const latest = new Map<string, NonNullable<typeof events.data>[number]>()
  for (const e of events.data ?? []) if (e.action === "subnets-set" && e.outcome === "done" && e.nodeId && !latest.has(e.nodeId)) latest.set(e.nodeId, e)
  const rows = [...latest.values()]

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Networks served
            <InfoTip label="About networks served">
              As last set from this guardian. Querying a node&apos;s current networks sends it an order, so it is queried
              only when its networks are edited in its details. conflux up --subnet on the node takes precedence.
            </InfoTip>
          </span>
        }
        meta="As last set from this guardian"
      />
      {events.isPending ? (
        <Loading label="Loading activity…" lines={2} className="p-4" />
      ) : events.error ? (
        <Note className="m-4">{events.error.message}</Note>
      ) : rows.length === 0 ? (
        <p className="p-4 text-xs text-muted-foreground">No networks have been set for nodes in {r.label} from this guardian.</p>
      ) : (
        <ul className="divide-y">
          {rows.map((e) => {
            const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
            const offered = (e.details.offered as string[] | undefined) ?? []
            return (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-xs">
                <span className="w-28 shrink-0 truncate font-mono font-medium">{node?.name ?? "—"}</span>
                <span className="min-w-0 flex-1 font-mono wrap-anywhere">{offered.length ? offered.join(", ") : "None"}</span>
                <span className="text-muted-foreground">
                  {ago(e.at)} · {e.actor}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
