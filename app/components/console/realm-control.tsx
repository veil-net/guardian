"use client"

import * as React from "react"
import { DownloadIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { dataPanel, dataPanelBody, PanelHeader, TableRows, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { controlEventsCsvHref, useControlEvents, useRefreshControl } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import type { ApiControlAction, ApiControlEvent } from "@/lib/guardian/api-types"
import { ftime, short } from "@/lib/guardian/format"
import { toneText, type Tone } from "@/lib/guardian/tone"

/**
 * The blocks in force in a realm, as its admin node holds them: which node,
 * why, since when and until when — and, for an admin, the way to lift one.
 */
export function BlocksCard({ r }: { r: RealmView }) {
  const g = useConsole()
  const { blocks, unreadable, pending } = g.blocksOf(r.id)

  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Blocks" meta={unreadable ? undefined : `${blocks.length} in force`} />
      {unreadable ? (
        <p className="p-4 text-xs/relaxed text-muted-foreground">{unreadable}</p>
      ) : blocks.length === 0 ? (
        <p className="p-4 text-xs/relaxed text-muted-foreground">
          {pending ? "Querying the realm's admin node…" : "No nodes are blocked in this realm."}
        </p>
      ) : (
        <ul className="divide-y">
          {blocks.map((b) => {
            const node = b.nodeId ? g.nodeById(b.nodeId) : undefined
            return (
              <li key={b.anchorId} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{b.nodeName ?? short(b.anchorId)}</div>
                  <div className="text-xs/relaxed wrap-anywhere text-foreground/60">“{b.reason}”</div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {ftime(b.since)} · {b.until ? `until ${ftime(b.until)}` : "until unblocked"}
                  </div>
                </div>
                {g.can.realm && !g.cliControl && node && (
                  <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "unblock", nodeId: node.id })}>
                    Unblock
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

export const ACTION: Record<ApiControlEvent["action"], string> = {
  blocked: "blocked",
  unblocked: "unblocked",
  "taints-moved": "moved the compartments of",
  "subnets-set": "set the networks served by",
  "credential-issued": "issued a control credential",
  "owner-changed": "transferred ownership of",
}

export const OUTCOME: Record<ApiControlEvent["outcome"], Tone> = {
  done: "ok",
  refused: "warn",
  failed: "bad",
}

/** What it came to: anchor's answer when it went through, anchor's words when it did not. */
export function detailOf(e: ApiControlEvent) {
  if (e.outcome !== "done") return e.message ?? ""
  const d = e.details
  if (e.action === "blocked") return `“${String(d.reason ?? "")}” · reached ${String(d.reached ?? 0)}`
  if (e.action === "unblocked") return `reached ${String(d.reached ?? 0)}`
  // Never the names: a move is recorded by how many and at what generation.
  if (e.action === "taints-moved") {
    const count = Number(d.count ?? 0)
    return count ? `${count} compartment${count === 1 ? "" : "s"} · generation ${String(d.gen)}` : `default compartment · generation ${String(d.gen)}`
  }
  if (e.action === "credential-issued") {
    const powers = (d.powers as string[] | undefined) ?? []
    return `${powers.join(", ")} for ${short(String(d.anchorId ?? ""))} · ${String(d.hours ?? 1)} h`
  }
  if (e.action === "owner-changed") {
    const to = d.to as { subject?: string; username?: string | null } | undefined
    return `to ${to?.username ?? to?.subject ?? "another account"}`
  }
  if (e.action === "subnets-set") {
    const offered = (d.offered as string[] | undefined) ?? []
    const withheld = (d.withheld as string[] | undefined) ?? []
    return `serves ${offered.join(", ") || "nothing"}${withheld.length ? ` · withheld ${withheld.join(", ")}` : ""}`
  }
  return ""
}

/** The kinds of action the record can be narrowed to. */
const ACTION_FILTERS: { value: string; label: string; actions: ApiControlAction[] }[] = [
  { value: "all", label: "All actions", actions: [] },
  { value: "blocks", label: "Blocks", actions: ["blocked", "unblocked"] },
  { value: "moves", label: "Compartment moves", actions: ["taints-moved"] },
  { value: "networks", label: "Networks", actions: ["subnets-set"] },
  { value: "owners", label: "Ownership", actions: ["owner-changed"] },
  { value: "credentials", label: "Control credentials", actions: ["credential-issued"] },
]

/**
 * Every action an operator took in a realm, newest first, refusals included:
 * who, to which node, from where, and how it went. Narrowed by kind or
 * searched; the whole record is the API's CSV. Auditors and above.
 */
export function ControlActivity({ r }: { r: RealmView }) {
  const g = useConsole()
  const events = useControlEvents(r.id, g.can.audit)
  const refresh = useRefreshControl(r.id)
  const [query, setQuery] = React.useState("")
  const [kind, setKind] = React.useState("all")
  const q = query.trim().toLowerCase()
  const all = events.data ?? []
  const actions = ACTION_FILTERS.find((f) => f.value === kind)?.actions ?? []
  const ofKind = all.filter((e) => !actions.length || actions.includes(e.action))
  const rows = ofKind.filter((e) => {
    if (!q) return true
    const node = e.nodeId ? g.nodeById(e.nodeId)?.name : ""
    return `${e.actor} ${ACTION[e.action]} ${node} ${e.outcome} ${detailOf(e)} ${e.sourceAddr ?? ""}`.toLowerCase().includes(q)
  })
  const { pageRows, pager } = usePager(rows, 10, `${r.id}|${kind}|${q}`)
  const head = tableHead
  const cell = tableCell

  return (
    <Card className={cn("gap-0 py-0", dataPanel)}>
      <PanelHeader title="Control activity" meta="Operator actions on nodes in this realm · newest first, including refusals" />
      {all.length > 0 && (
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Operator, node or action" label="Search control activity" />
          <NativeSelect size="sm" aria-label="Action" value={kind} onChange={(e) => setKind(e.target.value)}>
            {ACTION_FILTERS.map((f) => (
              <NativeSelectOption key={f.value} value={f.value}>
                {f.label} · {f.actions.length ? all.filter((e) => f.actions.includes(e.action)).length : all.length}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="ml-auto flex items-center gap-2">
            {/* The whole record, as the API writes it: a link the browser saves. */}
            <a href={controlEventsCsvHref(r.id)} download className={buttonVariants({ variant: "outline", size: "sm" })}>
              <DownloadIcon data-icon="inline-start" />
              Export CSV
            </a>
            <TableRefresh refresh={refresh} label="Refresh control activity" className="ml-0" />
          </div>
        </DataToolbar>
      )}
      {all.length === 0 ? (
        <p className="p-4 text-xs/relaxed text-muted-foreground">
          {events.isPending
            ? "Loading activity…"
            : events.error
              ? events.error.message
              : "No control actions recorded."}
        </p>
      ) : rows.length === 0 ? (
        <NoMatch
          onClear={() => {
            setQuery("")
            setKind("all")
          }}
        >
          No action matches.
        </NoMatch>
      ) : (
        <>
          {/* As the accounts activity: no minimum width, since nothing in it is
              focusable and a table that scrolled sideways on a phone would be one
              a keyboard could not scroll. From md up the rows scroll under the
              header row inside the panel. */}
          <div className={cn("flex-1", dataPanelBody)}>
            <Table className="text-xs">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={cn(head, "w-28")}>When (UTC)</TableHead>
                  <TableHead className={head}>Action</TableHead>
                  <TableHead className={head}>Detail</TableHead>
                  <TableHead className={cn(head, "w-28")}>Source</TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${r.id}|${kind}|${pager.page}|${pager.size}`}>
                {pageRows.map((e) => {
                  const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
                  return (
                    <TableRow key={e.id} className="hover:bg-muted">
                      <TableCell className={cn(cell, "font-mono text-muted-foreground")}>{ftime(e.at)}</TableCell>
                      <TableCell className={cn(cell, "whitespace-normal")}>
                        <span className="font-mono">{e.actor}</span> {ACTION[e.action]}
                        {node && (
                          <>
                            {" "}
                            <span className="font-mono">{node.name}</span>
                          </>
                        )}
                        {" · "}
                        <span className={cn("font-medium", toneText[OUTCOME[e.outcome]])}>{e.outcome}</span>
                      </TableCell>
                      <TableCell className={cn(cell, "whitespace-normal wrap-anywhere text-muted-foreground")}>
                        {detailOf(e) || "—"}
                      </TableCell>
                      <TableCell className={cn(cell, "font-mono")}>{e.sourceAddr ?? "—"}</TableCell>
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>
          </div>
          <DataPager pager={pager} />
        </>
      )}
    </Card>
  )
}
