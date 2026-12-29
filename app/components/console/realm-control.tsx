"use client"

import * as React from "react"
import { DownloadIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, narrowedBy, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { dataPanel, dataPanelBody, Loading, LoadOlder, PanelHeader, StatusDot, tableCell, tableHead, tableHeadRow, TableRows } from "@/components/console/primitives"
import { controlEventsCsvHref, useControlEvents, useRefreshControl } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import type { ApiControlAction, ApiControlEvent } from "@/lib/guardian/api-types"
import { formatQuarantineAllows } from "@/lib/guardian/control"
import { describeFallback } from "@/lib/guardian/fallback"
import { ftime, plural, short } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"
import { ReadError } from "@/components/console/states"

/**
 * The blocks in force in a realm, as its admin node holds them: which node,
 * why, since when and until when — and, for an admin, the way to lift one.
 */
export function BlocksCard({ r, title = "Blocks", className }: { r: RealmView; title?: string; className?: string }) {
  const g = useConsole()
  const { blocks, unreadable, pending } = g.blocksOf(r.id)

  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader title={title} meta={unreadable ? undefined : title === "Blocks" ? `${blocks.length} in force` : `${blocks.length} in ${r.label}`} />
      {unreadable ? (
        <p className="p-4 text-xs/relaxed text-muted-foreground">{unreadable}</p>
      ) : blocks.length === 0 ? (
        pending ? (
          <Loading label="Loading blocks…" lines={2} className="p-4" />
        ) : (
          <div className="flex flex-col gap-1 p-4">
            <p className="flex items-center gap-2 text-sm">
              <StatusDot tone="ok" className="size-2" />
              No nodes are blocked in {r.label}.
            </p>
            <p className="pl-4 text-xs text-muted-foreground">
              A node is blocked from its sheet; each block in force is listed here with its reason, its length and Unblock.
            </p>
          </div>
        )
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

/**
 * The soft quarantines in force in a realm, as its admin node holds them:
 * which node, why, since when, until when, and exemption counts.
 */
export function QuarantinesCard({ r, title = "Quarantines", className }: { r: RealmView; title?: string; className?: string }) {
  const g = useConsole()
  const { quarantines, unreadable, pending } = g.quarantinesOf(r.id)

  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader
        title={title}
        meta={unreadable ? undefined : title === "Quarantines" ? `${quarantines.length} in force` : `${quarantines.length} in ${r.label}`}
      />
      {unreadable ? (
        <p className="p-4 text-xs/relaxed text-muted-foreground">{unreadable}</p>
      ) : quarantines.length === 0 ? (
        pending ? (
          <Loading label="Loading quarantines…" lines={2} className="p-4" />
        ) : (
          <div className="flex flex-col gap-1 p-4">
            <p className="flex items-center gap-2 text-sm">
              <StatusDot tone="ok" className="size-2" />
              No nodes are quarantined in {r.label}.
            </p>
            <p className="pl-4 text-xs text-muted-foreground">
              Soft quarantine isolates data traffic while keeping control sync alive; active quarantines appear here with Unquarantine.
            </p>
          </div>
        )
      ) : (
        <ul className="divide-y">
          {quarantines.map((q) => {
            const node = q.nodeId ? g.nodeById(q.nodeId) : undefined
            return (
              <li key={q.anchorId} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{q.nodeName ?? short(q.anchorId)}</div>
                  <div className="text-xs/relaxed wrap-anywhere text-foreground/60">“{q.reason}”</div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {ftime(q.since)} · {q.until ? `until ${ftime(q.until)}` : "until lifted"} ·{" "}
                    {formatQuarantineAllows(q) || "no exemptions"}
                  </div>
                </div>
                {g.can.incidentOrder && !g.cliControl && node && (
                  <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "unquarantine", nodeId: node.id })}>
                    Unquarantine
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
  quarantined: "quarantined",
  unquarantined: "unquarantined",
  "flows-killed": "killed flows on",
  rekeyed: "rekeyed",
  "snapshot-collected": "collected a snapshot from",
  "taints-moved": "moved the compartments of",
  "subnets-set": "set the networks served by",
  "credential-issued": "issued a control credential",
  "owner-changed": "transferred ownership of",
  "fallback-changed": "updated stream fallback on",
  "storage-changed": "updated storage settings on",
  "node-deleted": "deleted revoked node",
  "policy-published": "published a policy",
  "policy-updated": "updated a policy",
  "policy-paused": "paused a policy",
  "policy-resumed": "resumed a policy",
  "policy-deleted": "removed a policy",
  "policy-expired": "expired a policy",
  "jit-requested": "requested temporary access on",
  "jit-granted": "granted temporary access on",
  "jit-approved": "approved temporary access on",
  "jit-denied": "denied temporary access on",
  "jit-extended": "extended temporary access on",
  "jit-revoked": "revoked temporary access on",
  "jit-expired": "expired temporary access on",
  "data-acl-published": "published a data ACL",
  "data-acl-deleted": "removed a data ACL",
  "data-freeze-published": "froze data bucket writes",
  "data-freeze-deleted": "lifted a data bucket freeze",
  "data-bucket-registered": "registered a data bucket",
  "data-bucket-updated": "updated a data bucket",
  "data-bucket-deleted": "removed a data bucket",
  "idp-synced": "synchronized IdP directory",
  "idp-policy-compiled": "compiled IdP policy mapping",
  "idp-posture-action": "acted on non-compliant device posture",
  "idp-cae-action": "acted on IdP revocation",
  "idp-pim-action": "acted on PIM elevation revocation",
  "idp-key-rotation-required": "flagged bucket key rotation",
  "siem-exported": "exported audit batch to SIEM",
}

export const OUTCOME: Record<ApiControlEvent["outcome"], Tone> = {
  done: "ok",
  refused: "warn",
  failed: "bad",
}

const OUTCOME_WORD: Record<ApiControlEvent["outcome"], string> = { done: "Done", refused: "Refused", failed: "Failed" }

/** How an order went, as the dot and the word: the dot carries the level, the word is the page's colour. */
export function ControlOutcome({ outcome, className }: { outcome: ApiControlEvent["outcome"]; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs whitespace-nowrap", className)}>
      <StatusDot tone={OUTCOME[outcome]} className="size-2" />
      {OUTCOME_WORD[outcome]}
    </span>
  )
}

/** What it came to: anchor's answer when it went through, anchor's words when it did not. */
export function detailOf(e: ApiControlEvent) {
  if (e.outcome !== "done") return e.message ?? ""
  const d = e.details
  if (e.action === "blocked") return `“${String(d.reason ?? "")}” · reached ${String(d.reached ?? 0)}`
  if (e.action === "unblocked") return `reached ${String(d.reached ?? 0)}`
  if (e.action === "quarantined")
    return `“${String(d.reason ?? "")}” · ${plural(Number(d.allowTaintCount ?? 0), "compartment")} · reached ${String(d.reached ?? 0)}`
  if (e.action === "unquarantined") return `reached ${String(d.reached ?? 0)}`
  if (e.action === "flows-killed") return `killed ${String(d.flowsKilled ?? 0)} · ${String(d.rstsSent ?? 0)} RSTs`
  if (e.action === "rekeyed")
    return `${plural(Number(d.sessionsRotated ?? 0), "session")} rotated${d.certRotated ? " · KEM epoch" : ""}`
  if (e.action === "snapshot-collected")
    return `${String(d.entryCount ?? 0)} entries · ${String(d.activeFlows ?? 0)} active flows${d.cbomBytes ? ` · CBOM ${String(d.cbomBytes)} B` : ""}`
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
  if (e.action === "fallback-changed") {
    const to = d.to as Parameters<typeof describeFallback>[0]
    return describeFallback(to)
  }
  if (e.action === "node-deleted") {
    return `${String(d.name ?? "")}${d.anchorId ? ` · ${short(String(d.anchorId))}` : ""}`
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
  { value: "quarantines", label: "Quarantines", actions: ["quarantined", "unquarantined"] },
  { value: "incident", label: "Incident response", actions: ["flows-killed", "rekeyed", "snapshot-collected"] },
  { value: "moves", label: "Compartment moves", actions: ["taints-moved"] },
  { value: "networks", label: "Networks", actions: ["subnets-set"] },
  { value: "owners", label: "Ownership", actions: ["owner-changed"] },
  { value: "fallback", label: "Stream fallback", actions: ["fallback-changed"] },
  { value: "deletions", label: "Deletions", actions: ["node-deleted"] },
  { value: "credentials", label: "Control credentials", actions: ["credential-issued"] },
]

/**
 * Every action an operator took in a realm, newest first, refusals included:
 * who, to which node, from where, and how it went. Narrowed by kind or
 * searched; the whole record is the API's CSV. Auditors and above.
 */
export function ControlActivity({ r }: { r: RealmView }) {
  const g = useConsole()
  const events = useControlEvents(r.id, g.can.realmAudit)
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
      <PanelHeader title="Control activity" meta={`Operator actions on nodes in ${r.label} · newest first, refusals included`} />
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
        events.isPending ? (
          <Loading label="Loading activity…" shape="rows" lines={3} />
        ) : events.error ? (
          <ReadError title="Control activity could not be loaded" error={events.error} retry={events} />
        ) : (
          <NoMatch className="py-6">
            No control actions recorded in {r.label}.
          </NoMatch>
        )
      ) : rows.length === 0 ? (
        <NoMatch
          detail={narrowedBy(query, [kind !== "all" && `Action: ${ACTION_FILTERS.find((f) => f.value === kind)?.label}`])}
          onClear={() => {
            setQuery("")
            setKind("all")
          }}
        >
          {events.hasNextPage ? "No matching action in the pages loaded so far. Load older entries below." : "No action matches."}
        </NoMatch>
      ) : (
        <>
          <div className={cn("flex-1", dataPanelBody)}>
            <ul aria-label="Control activity" className="divide-y md:hidden">
              {pageRows.map((e) => {
                const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
                return (
                  <li key={e.id} className={cn("flex flex-col gap-1 px-4 py-3 text-xs", e.outcome !== "done" && "bg-destructive/4")}>
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="font-mono font-medium">{e.actor}</span> {ACTION[e.action]}
                        {node && (
                          <>
                            {" "}
                            <span className="font-mono font-medium">{node.name}</span>
                          </>
                        )}
                      </span>
                      <ControlOutcome outcome={e.outcome} className="shrink-0" />
                    </span>
                    {detailOf(e) && <span className="wrap-anywhere text-muted-foreground">{detailOf(e)}</span>}
                    <span className="font-mono text-muted-foreground">
                      {ftime(e.at)}
                      {e.sourceAddr ? ` · ${e.sourceAddr}` : ""}
                    </span>
                  </li>
                )
              })}
            </ul>
            <Table className="text-xs max-md:hidden">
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
                    <TableRow key={e.id} className={cn("hover:bg-muted", e.outcome !== "done" && "bg-destructive/4")}>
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
                        <ControlOutcome outcome={e.outcome} className="align-middle" />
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
      {events.hasNextPage && <LoadOlder framed reading={events.isFetchingNextPage} onLoad={() => void events.fetchNextPage()} />}
    </Card>
  )
}
