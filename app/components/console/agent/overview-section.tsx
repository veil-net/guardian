"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { FindingsPerDay, newTile, openTile } from "@/components/console/agent/figures"
import { AgentSetupCard } from "@/components/console/agent/setup-card"
import { agentHref, findingRef } from "@/components/console/agent/params"
import {
  ACTION_WORD,
  CATEGORY_WORD,
  cadenceWords,
  checkInState,
  FINDING_LEVEL,
  isSettled,
  nodeStep,
  SEVERITIES,
  SeverityBadge,
  STATUS_WORD,
  type FindingMark,
} from "@/components/console/agent/vocabulary"
import { AttentionList, type AttentionItem } from "@/components/console/attention-list"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { linkText, Loading, PanelHeader } from "@/components/console/primitives"
import { ReadError, type Retryable } from "@/components/console/states"
import { useAgentAccount, useAgentTasks } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { OPEN_FINDINGS, useFindings, useFindingSummary, useFlowCoverage, useLatestFindings } from "@/hooks/use-findings"
import type { ApiAgentTask, ApiFinding, FindingSeverity } from "@/lib/guardian/api-types"
import { ago, ftime, listWords } from "@/lib/guardian/format"

const DAYS = 7
const LATEST = 5

export const findingHref = (f: Pick<ApiFinding, "realmId" | "id">) =>
  agentHref({ tab: "findings", finding: findingRef(f.realmId, f.id) })

/** The heading of a section on Protect's overview below the network map, with the page it leads to. */
export function OverviewSection({
  title,
  action,
  children,
}: {
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  const id = React.useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div className="flex items-baseline gap-3">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {action && <span className="ml-auto text-xs">{action}</span>}
      </div>
      {children}
    </section>
  )
}

/**
 * Protect's overview, its AI agent intrusion detection section below the
 * network visualiser: what the person's agent found. Its figures, each day's
 * findings this week beside the steps they suggest, worst first, and the
 * latest findings, each opening its sheet. With no agent, one card that leads
 * to its setup. For admins and managers alone.
 */
/** The page's single read of open findings, shared by the map's marks and the Agent section. */
type OpenFindingsRead = ReturnType<typeof useFindings>

export function AgentOverview({ open }: { open: OpenFindingsRead }) {
  const account = useAgentAccount(true)
  if (account.isPending)
    return (
      <Loading label="Loading your agent…" shape="figures" lines={4} className="bg-card ring-1 ring-foreground/10" />
    )
  if (account.error || !account.data)
    return (
      <ReadError
        title="Your agent could not be loaded"
        error={account.error}
        retry={account}
        className="bg-card ring-1 ring-foreground/10"
      />
    )
  if (!account.data.account)
    return (
      <AgentSetupCard
        title="Link an AI agent"
        text="Your own AI reads the flow records, hunts for intrusions and reports here. It takes a few minutes."
        href={agentHref({ tab: "setup" })}
        heading="h3"
        primary
      />
    )
  return <Linked open={open} />
}

/** The hunt's check-in as the overview's tile says it: off is calm, whatever its last check-in was. */
function checkInTile(hunt: ApiAgentTask | undefined, read: { isPending: boolean; error: Error | null }): Tile {
  const on = !!hunt?.enabled
  const checkIn = hunt && on ? checkInState(hunt) : null
  return {
    key: "check-in",
    area: "Agent",
    label: "Last check-in",
    action: { href: agentHref({ tab: "runs" }), label: "Runs" },
    figure: hunt?.lastCheckIn ? ago(hunt.lastCheckIn.at).replace(" ago", "") : "—",
    context: hunt?.lastCheckIn ? "ago" : undefined,
    state: read.isPending ? "loading" : read.error ? { error: "Could not be read." } : "ready",
    counts: !hunt
      ? undefined
      : checkIn
        ? [
            {
              key: "state",
              tone: checkIn.tone,
              n: hunt.state === "overdue" ? "Overdue" : hunt.state === "never" ? "Not yet" : "On time",
              word: `hunting ${cadenceWords(hunt.cadenceMinutes)}`,
            },
          ]
        : [{ key: "state", tone: "muted", n: "Off", word: "hunting is off" }],
  }
}

function Linked({ open }: { open: OpenFindingsRead }) {
  const g = useConsole()
  // The window is worked out on each render: the same all day, the next day's after midnight.
  const summary = useFindingSummary({ days: DAYS }, true, g.live).read
  // An agent that stops running must turn overdue here too: the API says so when the tasks are read.
  const tasks = useAgentTasks(true, g.live)
  const latest = useLatestFindings(LATEST, true, g.live)
  const coverage = useFlowCoverage(g.realms.map((r) => r.id))
  const hunt = tasks.data?.find((t) => t.task === "hunt")
  const unobserved = coverage.unobserved.map((n) => n.name)

  const tiles: Tile[] = [
    openTile(summary, { href: agentHref({ tab: "findings" }), label: "Findings" }),
    newTile(summary, `New in ${DAYS} days`),
    checkInTile(hunt, tasks),
    {
      key: "coverage",
      area: "Agent",
      label: "Coverage",
      info: {
        label: "About coverage",
        text: "Nodes whose flow records reach guardian: the agent sees nothing of the rest.",
      },
      figure: coverage.pending ? "—" : `${coverage.observing} of ${coverage.nodes}`,
      context: "nodes observed",
      state: coverage.pending ? "loading" : coverage.error ? { error: "Could not be read." } : "ready",
      counts: unobserved.length
        ? [
            {
              key: "off",
              tone: "muted",
              n: unobserved.length <= 2 ? listWords(unobserved) : unobserved.length,
              word: "not observed",
            },
          ]
        : undefined,
    },
  ]

  return (
    <>
      <TileStrip label="The agent at a glance" tiles={tiles} />
      <div className="flex flex-wrap items-start gap-4">
        <Card className="min-w-0 grow basis-100 gap-0 py-0">
          <div className="flex flex-col gap-2 px-4 py-3.5">
            <FindingsPerDay summary={summary} retry={summary} title={`Findings per day · ${DAYS} days`} />
          </div>
        </Card>
        <SuggestedActions findings={open.data} pending={open.isPending} error={open.error} retry={open} />
      </div>
      <LatestFindings findings={latest.data} pending={latest.isPending} error={latest.error} retry={latest} />
    </>
  )
}

/**
 * Up to five steps the open findings suggest, worst first: the console's
 * dialog where the viewer may take it, otherwise the finding. A step the
 * fleet already shows taken (a block on a node blocked already) waits for no
 * one, and gives its place to the next.
 */
function SuggestedActions({
  findings,
  pending,
  error,
  retry,
}: {
  findings: ApiFinding[] | undefined
  pending: boolean
  error: Error | null
  retry: Retryable
}) {
  const g = useConsole()
  const order = (f: ApiFinding) => SEVERITIES.indexOf(f.severity)
  const items: AttentionItem[] = [...(findings ?? [])]
    .sort((a, b) => order(a) - order(b))
    .flatMap((f) => f.actions.map((a, i) => ({ f, a, i, step: nodeStep(g, a, f.realmId) })))
    .filter(({ a, step }) => !a.done && !step?.taken)
    .slice(0, 5)
    .map(({ f, a, i, step }) => {
      const node = a.nodeId ? g.nodeById(a.nodeId) : undefined
      const acts = step && !step.reason
      return {
        key: `${f.id}-${i}`,
        level: FINDING_LEVEL[f.severity],
        area: "Agent",
        aside: <span className="text-xs text-foreground/60">{CATEGORY_WORD[f.category]}</span>,
        title: (
          <>
            {ACTION_WORD[a.kind]}
            {node && <span className="font-mono font-medium"> {node.name}</span>}
          </>
        ),
        sub: f.title,
        action: acts ? ACTION_WORD[a.kind] : "Open finding",
        name: node?.name ?? f.title,
        ...(acts ? { onOpen: step.open } : { href: findingHref(f) }),
      }
    })
  if (pending)
    return (
      <Loading
        label="Loading suggested actions…"
        lines={3}
        className="min-w-0 grow basis-100 bg-card p-4 ring-1 ring-foreground/10"
      />
    )
  if (error)
    return (
      <ReadError
        title="Suggested actions could not be loaded"
        error={error}
        retry={retry}
        className="min-w-0 grow basis-100 bg-card ring-1 ring-foreground/10"
      />
    )
  return (
    <AttentionList
      className="min-w-0 grow basis-100"
      title="Suggested actions"
      noun="action"
      column="Category"
      items={items}
      empty="Nothing the agent suggests is waiting."
    />
  )
}

/** The five findings that changed last, whatever their status, each opening its sheet on the Agent page. */
function LatestFindings({
  findings,
  pending,
  error,
  retry,
}: {
  findings: ApiFinding[] | undefined
  pending: boolean
  error: Error | null
  retry: Retryable
}) {
  const g = useConsole()
  const shown = (findings ?? []).slice(0, LATEST)
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Latest findings"
        action={
          <Link href={agentHref({ tab: "findings", status: "all" })} className={cn(linkText, "text-xs font-medium")}>
            All findings
          </Link>
        }
      />
      {pending ? (
        <Loading label="Loading findings…" shape="rows" lines={3} />
      ) : error ? (
        <ReadError title="Findings could not be loaded" error={error} retry={retry} />
      ) : shown.length === 0 ? (
        <p className="px-4 py-3.5 text-sm text-muted-foreground">The agent has reported nothing yet.</p>
      ) : (
        <ul aria-label="Latest findings" className="divide-y">
          {shown.map((f) => (
            <li key={f.id}>
              <Link
                href={findingHref(f)}
                className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm outline-none hover:bg-muted focus-visible:bg-muted active:bg-muted"
              >
                <SeverityBadge severity={f.severity} />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {f.title}
                  {isSettled(f.status) && (
                    <span className="font-normal text-muted-foreground"> · {STATUS_WORD[f.status]}</span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-foreground/60 max-sm:hidden">
                  <span className="font-mono">{f.nodeIds.map((n) => g.nodeById(n)?.name ?? n).join(", ")}</span> ·{" "}
                  {ftime(f.lastSeen)}
                </span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/**
 * Each node named by an open or acknowledged finding, with the worst of them
 * (the latest where two are as bad): the network map marks it, and Nodes
 * needing attention lists it once, at that finding's level. The page's one
 * read of the open findings, read to its end so an old, bad finding past the
 * first 200 still marks its node, and polled where `poll` says, every page of
 * it. Empty where the role reads no findings.
 */
export function useNodeFindings(
  enabled: boolean,
  poll: boolean
): { marks: ReadonlyMap<string, FindingMark>; open: OpenFindingsRead } {
  const open = useFindings(OPEN_FINDINGS, enabled, poll, true)
  const data = enabled ? open.data : undefined
  const marks = React.useMemo(() => {
    const map = new Map<string, FindingMark>()
    const rank = (s: FindingSeverity) => SEVERITIES.indexOf(s)
    const worstFirst = [...(data ?? [])].sort(
      (a, b) => rank(a.severity) - rank(b.severity) || b.lastSeen.localeCompare(a.lastSeen)
    )
    for (const f of worstFirst)
      for (const id of f.nodeIds)
        if (!map.has(id))
          map.set(id, { severity: f.severity, title: f.title, status: f.status, href: findingHref(f) })
    return map
  }, [data])
  return { marks, open }
}
