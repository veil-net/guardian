"use client"

import * as React from "react"
import Link from "next/link"
import { CheckIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { agentHref, findingRef, parseRef } from "@/components/console/agent/params"
import {
  ACTION_WORD,
  CATEGORY_WORD,
  CONFIDENCE_WORD,
  DECIDER,
  eventWords,
  isNodeStep,
  isSettled,
  nodeStep,
  SEVERITY_TONE,
  SeverityBadge,
  STATUS_TONE,
  STATUS_WORD,
} from "@/components/console/agent/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { FindingCallout } from "@/components/console/finding-callout"
import { ProblemText } from "@/components/console/form-field"
import { PendingButton } from "@/components/console/pending-button"
import {
  linkText,
  Loading,
  ReasonTooltip,
  SheetSection,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { StateMark } from "@/components/console/protect/vocabulary"
import { ReadError } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useFinding, useFindingActionDone, useRerunQuery, useSetFindingStatus } from "@/hooks/use-findings"
import { useLatest, useMountedRef } from "@/hooks/use-latest"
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
import { bytes } from "@/lib/guardian/metric-format"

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
            <FindingBody key={`${detail.data.realmId}:${detail.data.id}`} finding={detail.data} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">Finding</SheetTitle>
                <SheetDescription>
                  {detail.error || !ref ? "The finding could not be loaded." : "Loading the finding…"}
                </SheetDescription>
              </SheetHeader>
              {/* A hand-edited or cut-short link names no finding: nothing is asked, so nothing would ever load. */}
              {shown && !ref ? (
                <ReadError title="The finding could not be loaded" error="This link does not name a finding." />
              ) : detail.error ? (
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
  // Newest first: the API answers oldest first. Entries of the same millisecond come in no set order (its tie-break is a random id).
  const timeline = React.useMemo(() => [...f.timeline].reverse(), [f.timeline])
  // The API answers the latest 500 entries and counts them all.
  const timelineTotal = Math.max(f.timelineTotal ?? 0, f.timeline.length)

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
          {f.previousId && (
            <>
              {" · "}
              <Link
                href={agentHref({ tab: "findings", status: "all", finding: findingRef(f.realmId, f.previousId) })}
                className={cn(linkText, "text-xs")}
              >
                Follows a resolved finding
              </Link>
            </>
          )}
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

        <SheetSection id={`${id}-timeline`} title="Timeline" meta={plural(timelineTotal, "change")}>
          <ol aria-label="Timeline" className="flex flex-col gap-2 text-sm">
            {timeline.map((e, i) => (
              <li
                key={`${e.at}-${i}`}
                className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 max-sm:grid-cols-[5.5rem_minmax(0,1fr)]"
              >
                <span className="font-mono text-xs/5 text-muted-foreground tabular-nums">{ftime(e.at)}</span>
                <span className="min-w-0">
                  {/* Each person has an agent of their own: which one wrote it is said. */}
                  {e.actor === "agent" ? (
                    <span className="font-medium">
                      Agent <span className="font-mono">{e.actorName}</span>
                    </span>
                  ) : (
                    <span className="font-medium">{e.actorName}</span>
                  )}{" "}
                  {eventWords(e)}
                </span>
              </li>
            ))}
          </ol>
          {timelineTotal > timeline.length && (
            <p className="mt-2 text-xs text-muted-foreground">
              The latest {timeline.length.toLocaleString("en")} of {timelineTotal.toLocaleString("en")} changes are
              shown; earlier ones are not.
            </p>
          )}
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
  const mounted = useMountedRef()
  const markInFlightRef = React.useRef(false)
  const decides = g.canOperateRealm(f.realmId)

  async function markDone(index: number) {
    if (!decides || done.isPending || markInFlightRef.current) return
    markInFlightRef.current = true
    setError("")
    setMarking(index)
    try {
      await done.mutateAsync({ realmId: f.realmId, id: f.id, index })
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      markInFlightRef.current = false
      if (mounted.current) setMarking(null)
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
          const step = nodeStep(g, a, f.realmId)
          const named = isNodeStep(a.kind)
          const nodeName = step?.node.name ?? a.nodeId ?? ""
          const mark = (
            <PendingButton
              variant="ghost"
              size="sm"
              pending={marking === i}
              pendingLabel="Marking…"
              disabled={!decides || marking !== null}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => void markDone(i)}
            >
              Mark done
            </PendingButton>
          )
          return (
            <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {ACTION_WORD[a.kind]}
                  {named && nodeName ? <span className="font-mono"> {nodeName}</span> : null}
                </span>
                <span className="text-xs text-foreground/60">{a.reason}</span>
                {a.done && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <CheckIcon aria-hidden className="size-3" />
                    Done by {a.done.by}, {ftime(a.done.at)}
                  </span>
                )}
              </span>
              {!a.done && step && <ActButton step={step} />}
              {!a.done && g.isManager && <ReasonTooltip reason={decides ? null : DECIDER}>{mark}</ReasonTooltip>}
            </li>
          )
        })}
      </ul>
      {error && <ProblemText>{error}</ProblemText>}
    </SheetSection>
  )
}

/**
 * Block, unblock or revoke: the console's own dialog, where the person may
 * take it now; disabled with why, where not; where the fleet already shows it
 * done (the node blocked already), that, with no button.
 */
function ActButton({ step }: { step: NonNullable<ReturnType<typeof nodeStep>> }) {
  if (step.taken) return <span className="text-xs text-muted-foreground">{step.taken}</span>
  return (
    <ReasonTooltip reason={step.reason}>
      <Button
        variant="outline"
        size="sm"
        disabled={!!step.reason}
        focusableWhenDisabled
        className="data-disabled:opacity-50"
        onClick={step.open}
      >
        {ACTION_WORD[step.kind]}
      </Button>
    </ReasonTooltip>
  )
}

const num = (v: unknown) => (typeof v === "number" ? v : 0)
const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "—")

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
  // The timeline still counts what the agent cited once the copies have passed their 90 days. It is
  // the latest entries alone where it has more: then an older one may have cited records, and neither is said.
  const cited = f.timeline.some((e) => typeof e.details.records === "number" && e.details.records > 0)
  const partial = (f.timelineTotal ?? 0) > f.timeline.length
  return (
    <SheetSection
      id={id}
      title="Evidence"
      meta={plural(f.evidenceCount, "flow record")}
      info={{
        label: "About the evidence",
        text: "The records the agent cited, copied when it cited them and kept with the finding for 90 days from then, however long the flow store keeps its own.",
      }}
    >
      {f.evidence === null ? (
        <p className="text-sm text-muted-foreground">Flow records are not part of your role.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {cited
            ? "The records it cited have passed their 90 days."
            : partial
              ? "No records are held with it now."
              : "No records cited."}
        </p>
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
  const run = useRerunQuery(realmId, query)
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
        {shown.length < page.records.length ? `; the first ${shown.length}` : ""}
      </p>
      {shown.length > 0 && (
        <ul aria-label="Records now" className="divide-y border font-mono text-xs">
          {shown.map((r) => (
            <li key={r.id} className="flex flex-wrap gap-x-3 px-3 py-1.5">
              <span className="text-foreground/60 tabular-nums">{ftime(r.endTime)}</span>
              {page.kind === "probes" ? (
                <ProbeRow r={r} />
              ) : page.kind === "refusals" ? (
                <RefusalRow r={r} />
              ) : (
                <>
                  <span>{serverOf(r)}</span>
                  <span>{text(r.process)}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const isNumber = (v: unknown): v is number => typeof v === "number"
const isText = (v: unknown): v is string => typeof v === "string"
/** A count anchor estimated past its sample reads "about", where the query answered whether it was. */
const counted = (n: unknown, estimated: unknown, one: string, many?: string) =>
  isNumber(n) ? `${estimated === true ? "about " : ""}${plural(n, one, many)}` : null

/**
 * A probe summary as a rerun found it: only what the query asked for (a search
 * saved with `fields` answers those alone), and an overflow named as one.
 */
function ProbeRow({ r }: { r: ApiFlowRecord }) {
  const who = r.overflow === true ? "overflow" : isText(r.prober) ? r.prober : null
  const way = r.direction === "inbound" ? "in" : r.direction === "outbound" ? "out" : null
  const addresses = counted(r.targetAddresses, r.targetAddressesEstimated, "address", "addresses")
  const ports = counted(r.targetPorts, r.targetPortsEstimated, "port")
  const size = [
    isNumber(r.probes) ? plural(r.probes, "probe") : null,
    addresses && `${isNumber(r.probes) ? "to " : ""}${addresses}`,
  ]
    .filter(Boolean)
    .join(" ")
  return (
    <>
      {(who || way) && <span>{[who, way].filter(Boolean).join(" ")}</span>}
      {isText(r.process) && <span>{r.process}</span>}
      {(size || ports) && <span className="tabular-nums">{[size, ports].filter(Boolean).join(", ")}</span>}
    </>
  )
}

/** A minute of refusals as a rerun found it: only the fields it holds, and an overflow row named as one. */
function RefusalRow({ r }: { r: ApiFlowRecord }) {
  const why = [r.stage, r.reason].filter(isText).join(" · ")
  return (
    <>
      {(why || r.overflow === true) && (
        <span>{[why, r.overflow === true ? "overflow" : null].filter(Boolean).join(" · ")}</span>
      )}
      {isText(r.sourceAddress) && <span>{r.sourceAddress}</span>}
      {isText(r.peer) && <span>peer {r.peer}</span>}
      {isText(r.destination) && <span>to {r.destination}</span>}
      {isNumber(r.count) && <span className="tabular-nums">{r.count} refused</span>}
    </>
  )
}

/** What a group adds up to, in its kind's own count. */
const groupSize = (grp: ApiFlowSummary["groups"][number]) =>
  "probes" in grp
    ? plural(grp.probes, "probe")
    : "refusals" in grp
      ? `${grp.refusals} refused`
      : plural(grp.flows, "flow")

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
              <span className="tabular-nums">{groupSize(grp)}</span>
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
  const mounted = useMountedRef()
  const decideInFlightRef = React.useRef(false)
  if (!g.isManager) return null
  // A manager who only views the finding's realm reads it, and sees who may decide.
  const decides = g.canOperateRealm(f.realmId)

  async function decide(status: FindingStatus) {
    if (!decides || set.isPending || decideInFlightRef.current) return
    decideInFlightRef.current = true
    setError("")
    setAsking(status)
    try {
      await set.mutateAsync({ realmId: f.realmId, id: f.id, status })
      if (mounted.current) g.flash(`${f.title}: ${STATUS_WORD[status].toLowerCase()}.`)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      decideInFlightRef.current = false
      if (mounted.current) setAsking(null)
    }
  }

  const settled = isSettled(f.status)
  const button = (status: FindingStatus, label: string, pending: string, variant: "default" | "outline") => (
    <ReasonTooltip key={status} reason={decides ? null : DECIDER}>
      <PendingButton
        variant={variant}
        pending={asking === status}
        pendingLabel={pending}
        disabled={!decides || asking !== null}
        focusableWhenDisabled
        className="data-disabled:opacity-50"
        onClick={() => void decide(status)}
      >
        {label}
      </PendingButton>
    </ReasonTooltip>
  )

  return (
    <SheetFooter className="mt-0 flex-row flex-wrap items-center border-t bg-muted/50 px-4 py-3 sm:px-5">
      {error ? (
        <ProblemText className="mr-auto">{error}</ProblemText>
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
