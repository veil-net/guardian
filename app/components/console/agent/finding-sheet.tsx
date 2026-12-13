"use client"

import * as React from "react"
import { CheckIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  ACTION_WORD,
  CATEGORY_WORD,
  CONFIDENCE_WORD,
  eventWords,
  SEVERITY_TONE,
  SeverityBadge,
  STATUS_TONE,
  STATUS_WORD,
} from "@/components/console/agent/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { FindingCallout } from "@/components/console/finding-callout"
import { Blocked, Loading, SheetSection, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { StateMark } from "@/components/console/protect/vocabulary"
import { ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useFinding, useFindingActionDone, useRerunQuery, useSetFindingStatus } from "@/hooks/use-findings"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type {
  ApiFindingDetail,
  ApiFlowPage,
  ApiFlowRecord,
  ApiFlowSummary,
  ApiSavedQuery,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { ftime, p2, plural } from "@/lib/guardian/format"

/** A finding as the address names it: `realmId:id`. */
export const findingRef = (realmId: string, id: string) => `${realmId}:${id}`

const parseRef = (ref: string) => {
  const at = ref.indexOf(":")
  return at > 0 ? { realmId: ref.slice(0, at), id: ref.slice(at + 1) } : null
}

/**
 * One finding: its level, category, confidence and status, where and when;
 * what it comes to; the steps it suggests, each a person's to take; the
 * records that show it; the agent's queries, to run again; and its timeline.
 * A manager's or admin's decision at its foot. 672 wide from the right; from
 * the bottom on a phone.
 */
export function FindingSheet({ open, onClose }: { open: string | null; onClose: () => void }) {
  const [shown, forget] = useLatest(open)
  const ref = shown ? parseRef(shown) : null
  const detail = useFinding(ref?.realmId ?? "", ref?.id ?? "", !!ref)
  const phone = useIsMobile()
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet open={open !== null} onOpenChange={(o) => !o && onClose()} onOpenChangeComplete={(o) => !o && forget()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        initialFocus={body}
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {detail.data ? (
            <FindingBody finding={detail.data} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">Finding</SheetTitle>
                <SheetDescription>
                  {detail.error ? "The finding could not be loaded." : "Loading the finding…"}
                </SheetDescription>
              </SheetHeader>
              {detail.error ? (
                <ReadError title="The finding could not be loaded" error={detail.error} retry={detail} />
              ) : (
                <Loading label="Loading the finding…" shape="facts" lines={6} className="p-4" />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** The summary's first sentence, said as the verdict; the rest after it. */
function verdictOf(summary: string) {
  const m = /^(.+?[.!?])(\s+|$)/.exec(summary)
  return m ? { verdict: m[1], rest: summary.slice(m[0].length) } : { verdict: summary, rest: "" }
}

function FindingBody({ finding: f }: { finding: ApiFindingDetail }) {
  const g = useConsole()
  const id = React.useId()
  const realm = g.realmById(f.realmId)
  const nodes = f.nodeIds.map((n) => g.nodeById(n)?.name ?? n)
  const { verdict, rest } = verdictOf(f.summary)

  return (
    <>
      <SheetHeader className="gap-1.5 px-4 pt-3.5 pb-3 pr-12 sm:px-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <SeverityBadge severity={f.severity} />
          <span>{CATEGORY_WORD[f.category]}</span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span className="text-muted-foreground">Confidence {CONFIDENCE_WORD[f.confidence].toLowerCase()}</span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <StateMark state={{ tone: STATUS_TONE[f.status], word: STATUS_WORD[f.status] }} />
        </div>
        <SheetTitle className="text-xl font-semibold">{f.title}</SheetTitle>
        <SheetDescription className="text-xs tabular-nums">
          <span className="font-mono">{nodes.join(", ") || "No node named"}</span>
          {realm ? ` in ${g.realmLabel(realm)}` : ""} · first seen {ftime(f.firstSeen)} · last {ftime(f.lastSeen)} ·
          reported by <span className="font-mono">{f.reportedBy}</span>
        </SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto border-t px-4 pt-4 pb-6 sm:px-5">
        <FindingCallout tone={SEVERITY_TONE[f.severity]} verdict={verdict}>
          {rest}
        </FindingCallout>

        {f.actions.length > 0 && <SuggestedActions id={`${id}-actions`} finding={f} />}

        <Evidence id={`${id}-evidence`} finding={f} />

        {f.queries.length > 0 && (
          <SheetSection
            id={`${id}-queries`}
            title="The agent's queries"
            info={{
              label: "About the agent's queries",
              text: "Run one again to see the records as they stand now, as the agent asked for them.",
            }}
          >
            <ul aria-label="The agent's queries" className="flex flex-col gap-3">
              {f.queries.map((q, i) => (
                <SavedQuery key={i} realmId={f.realmId} query={q} />
              ))}
            </ul>
          </SheetSection>
        )}

        <SheetSection id={`${id}-timeline`} title="Timeline" meta={plural(f.timeline.length, "change")}>
          <ol aria-label="Timeline" className="flex flex-col gap-2 text-sm">
            {f.timeline.map((e, i) => (
              <li
                key={`${e.at}-${i}`}
                className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 max-sm:grid-cols-[5.5rem_minmax(0,1fr)]"
              >
                <span className="font-mono text-xs/5 text-muted-foreground tabular-nums">{ftime(e.at)}</span>
                <span className="min-w-0">
                  <span className="font-medium">{e.actor === "agent" ? "Agent" : e.actorName}</span> {eventWords(e)}
                </span>
              </li>
            ))}
          </ol>
        </SheetSection>
      </div>

      <Decision finding={f} />
    </>
  )
}

/** The steps the agent suggests: none runs by itself; a person takes it, or marks it done. */
function SuggestedActions({ id, finding: f }: { id: string; finding: ApiFindingDetail }) {
  const g = useConsole()
  const done = useFindingActionDone()
  const [error, setError] = React.useState("")
  const [marking, setMarking] = React.useState<number | null>(null)

  async function markDone(index: number) {
    setError("")
    setMarking(index)
    try {
      await done.mutateAsync({ realmId: f.realmId, id: f.id, index })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setMarking(null)
    }
  }

  return (
    <SheetSection
      id={id}
      title="Suggested actions"
      info={{
        label: "About suggested actions",
        text: "The agent suggests; nothing here runs by itself. Take a step, then mark it done.",
      }}
    >
      <ul aria-label="Suggested actions" className="divide-y border">
        {f.actions.map((a, i) => {
          const node = a.nodeId ? g.nodeById(a.nodeId) : undefined
          const nodeName = node?.name ?? a.nodeId ?? ""
          const act = a.kind === "block_node" || a.kind === "unblock_node" || a.kind === "revoke_node" ? a.kind : null
          return (
            <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {ACTION_WORD[a.kind]}
                  {act && nodeName ? <span className="font-mono"> {nodeName}</span> : null}
                </span>
                <span className="text-xs text-foreground/60">{a.reason}</span>
                {a.done && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <CheckIcon aria-hidden className="size-3" />
                    Done by {a.done.by}, {ftime(a.done.at)}
                  </span>
                )}
              </span>
              {!a.done && act && node && <ActButton kind={act} nodeId={node.id} realmId={f.realmId} />}
              {!a.done && g.isManager && (
                <Button variant="ghost" size="sm" disabled={marking !== null} onClick={() => void markDone(i)}>
                  {marking === i && <Spinner data-icon="inline-start" aria-hidden />}
                  {marking === i ? "Marking…" : "Mark done"}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </SheetSection>
  )
}

/** Block, unblock or revoke: the console's own dialogs, where the role may; disabled with who may, where not. */
function ActButton({
  kind,
  nodeId,
  realmId,
}: {
  kind: "block_node" | "unblock_node" | "revoke_node"
  nodeId: string
  realmId: string
}) {
  const g = useConsole()
  const may = kind === "revoke_node" ? g.canOperateRealm(realmId) : g.isAdmin
  const open = () =>
    g.openModal(
      kind === "revoke_node"
        ? { kind: "revoke", nodeId }
        : { kind: kind === "block_node" ? "block" : "unblock", nodeId }
    )
  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={!may}
      focusableWhenDisabled
      className="data-disabled:opacity-50"
      onClick={open}
    >
      {ACTION_WORD[kind]}
    </Button>
  )
  if (may) return button
  return (
    <Blocked
      reason={
        kind === "revoke_node" ? "Revoking a node is for an operator of its realm." : "Blocking a node is an admin's."
      }
    >
      {button}
    </Blocked>
  )
}

const num = (v: unknown) => (typeof v === "number" ? v : 0)
const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "—")

/** A byte count in the console's short form: 312 B, 1.2 kB, 2.4 GB. */
function bytes(n: number) {
  if (n < 1000) return `${n} B`
  const units = ["kB", "MB", "GB", "TB"]
  let v = n
  let u = -1
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000
    u++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}

/** A record's time to the second: scans and beacons are told apart by it. */
const withSeconds = (iso: string) => `${ftime(iso)}:${p2(new Date(iso).getUTCSeconds())}`

const serverOf = (r: ApiFlowRecord) =>
  `${text(r.server ?? r.serverIp)}${r.serverPort !== undefined ? `:${text(r.serverPort)}` : ""}`

/** The records that show it, kept with it, a page at a time. */
function Evidence({ id, finding: f }: { id: string; finding: ApiFindingDetail }) {
  const rows = React.useMemo(
    () => [...(f.evidence ?? [])].sort((a, b) => b.record.endTime.localeCompare(a.record.endTime)),
    [f.evidence]
  )
  const { pageRows, pager } = usePager(rows, 10, f.id)
  return (
    <SheetSection
      id={id}
      title="Evidence"
      meta={plural(f.evidenceCount, "flow record")}
      info={{
        label: "About the evidence",
        text: "The records the agent cited, kept with the finding for 90 days after the flow records themselves are gone.",
      }}
    >
      {f.evidence === null ? (
        <p className="text-sm text-muted-foreground">Flow records are not part of your role.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No records cited.</p>
      ) : (
        <div className="border">
          <Table className="text-xs">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={tableHead}>Time</TableHead>
                <TableHead className={tableHead}>Server</TableHead>
                <TableHead className={tableHead}>Process</TableHead>
                <TableHead className={cn(tableHead, "max-sm:hidden")}>User</TableHead>
                <TableHead className={cn(tableHead, "text-right")}>Bytes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map(({ recordId, record: r }) => (
                <TableRow key={recordId} className="hover:bg-transparent">
                  <TableCell className={cn(tableCell, "font-mono text-foreground/60 tabular-nums")}>
                    {withSeconds(r.endTime)}
                  </TableCell>
                  <TableCell className={cn(tableCell, "font-mono")}>{serverOf(r)}</TableCell>
                  <TableCell className={cn(tableCell, "font-mono")}>{text(r.process)}</TableCell>
                  <TableCell className={cn(tableCell, "font-mono max-sm:hidden")}>{text(r.userName)}</TableCell>
                  <TableCell className={cn(tableCell, "text-right font-mono tabular-nums")}>
                    {bytes(num(r.bytesToServer) + num(r.bytesToClient))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <DataPager pager={pager} />
        </div>
      )}
    </SheetSection>
  )
}

/** One of the agent's queries, and once asked, what it finds now. */
function SavedQuery({ realmId, query }: { realmId: string; query: ApiSavedQuery }) {
  const [asked, setAsked] = React.useState(false)
  const label = query.label ?? query.tool.replaceAll("_", " ")
  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 text-sm">{label}</span>
        <Button variant="outline" size="sm" onClick={() => setAsked(true)} disabled={asked}>
          Rerun query
        </Button>
      </div>
      {asked && <Rerun realmId={realmId} query={query} />}
    </li>
  )
}

function Rerun({ realmId, query }: { realmId: string; query: ApiSavedQuery }) {
  const run = useRerunQuery(realmId, query, true)
  if (run.isPending) return <Loading label="Running the query…" lines={2} />
  if (run.error) return <ReadError title="The query could not be run" error={run.error} retry={run} />
  const data = run.data
  if ("records" in data) return <RerunRecords page={data} />
  return <RerunGroups summary={data} />
}

function RerunRecords({ page }: { page: ApiFlowPage }) {
  const shown = page.records.slice(0, 10)
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-muted-foreground tabular-nums">
        {plural(page.records.length, "record")} now{page.next ? ", and more" : ""}
        {shown.length < page.records.length ? `; the newest ${shown.length}` : ""}
      </p>
      {shown.length > 0 && (
        <ul aria-label="Records now" className="divide-y border font-mono text-xs">
          {shown.map((r) => (
            <li key={r.id} className="flex flex-wrap gap-x-3 px-3 py-1.5">
              <span className="text-foreground/60 tabular-nums">{ftime(r.endTime)}</span>
              <span>{serverOf(r)}</span>
              <span>{text(r.process)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function RerunGroups({ summary }: { summary: ApiFlowSummary }) {
  const shown = summary.groups.slice(0, 10)
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-muted-foreground tabular-nums">
        {plural(summary.groups.length, "group")} now{summary.truncated ? ", and more" : ""}
      </p>
      {shown.length > 0 && (
        <ul aria-label="Groups now" className="divide-y border font-mono text-xs">
          {shown.map((grp, i) => (
            <li key={i} className="flex flex-wrap gap-x-3 px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate">
                {Object.values(grp.key)
                  .map((v) => text(v))
                  .join(" · ")}
              </span>
              <span className="tabular-nums">{plural(grp.flows, "flow")}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** What a person decides, by where it stands: acknowledge, not a threat, resolve; a settled one opened again. */
function Decision({ finding: f }: { finding: ApiFindingDetail }) {
  const g = useConsole()
  const set = useSetFindingStatus()
  const [error, setError] = React.useState("")
  const [asking, setAsking] = React.useState<FindingStatus | null>(null)
  if (!g.isManager) return null

  async function decide(status: FindingStatus) {
    setError("")
    setAsking(status)
    try {
      await set.mutateAsync({ realmId: f.realmId, id: f.id, status })
      g.flash(`${f.title}: ${STATUS_WORD[status].toLowerCase()}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAsking(null)
    }
  }

  const settled = f.status === "not-a-threat" || f.status === "resolved"
  const button = (status: FindingStatus, label: string, pending: string, variant: "default" | "outline") => (
    <Button key={status} variant={variant} disabled={asking !== null} onClick={() => void decide(status)}>
      {asking === status && <Spinner data-icon="inline-start" aria-hidden />}
      {asking === status ? pending : label}
    </Button>
  )

  return (
    <SheetFooter className="mt-0 flex-row flex-wrap items-center border-t bg-muted/50 px-4 py-3 sm:px-5">
      {error ? (
        <span role="alert" className="mr-auto text-xs text-destructive">
          {error}
        </span>
      ) : (
        <span className="mr-auto text-xs text-foreground/60">
          Shared with everyone who can see {g.realmById(f.realmId)?.name ?? "this realm"}.
        </span>
      )}
      {settled ? (
        button("open", "Open again", "Opening…", "outline")
      ) : (
        <>
          {button("not-a-threat", "Not a threat", "Marking…", "outline")}
          {button("resolved", "Resolve", "Resolving…", "outline")}
          {f.status === "open" && button("acknowledged", "Acknowledge", "Acknowledging…", "default")}
        </>
      )}
    </SheetFooter>
  )
}
