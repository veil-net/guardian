"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { findingRef } from "@/components/console/agent/finding-sheet"
import { agentHref } from "@/components/console/agent/params"
import {
  ACTION_WORD,
  CATEGORY_WORD,
  cadenceWords,
  checkInState,
  SEVERITIES,
  SEVERITY_TONE,
  SEVERITY_WORD,
  SeverityBadge,
  STATUS_WORD,
  type FindingMark,
} from "@/components/console/agent/vocabulary"
import { AttentionList, type AttentionItem, type AttentionLevel } from "@/components/console/attention-list"
import { HourBars } from "@/components/console/compact-strip"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { linkText, Loading, PanelHeader } from "@/components/console/primitives"
import { CredentialMeter } from "@/components/console/protect/vocabulary"
import { ReadError } from "@/components/console/states"
import { useAgentAccount, useAgentTasks } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { useFindings, useFindingSummary, useFlowCoverage, windowStart } from "@/hooks/use-findings"
import type { ApiFinding, FindingSeverity } from "@/lib/guardian/api-types"
import { ago, fday, ftime, getNow, listWords, plural } from "@/lib/guardian/format"

const DAYS = 7

/** The open findings, as the Agent page reads them by default: one entry in the cache for both. */
const OPEN = { status: ["open", "acknowledged"] as ApiFinding["status"][] }

/** A finding's level on an attention list: info sits with low. */
const LEVEL: Record<FindingSeverity, AttentionLevel> = {
  critical: "critical",
  high: "high",
  medium: "medium",
  low: "low",
  info: "low",
}

const findingHref = (f: ApiFinding) => agentHref({ tab: "findings", finding: findingRef(f.realmId, f.id) })

/** The heading of one of the overview's two sections, with the page it leads to. */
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
 * Protect's overview, its first section: what the person's agent found. Its
 * figures, each day's findings this week beside the steps they suggest,
 * worst first, and the latest findings, each opening its sheet. With no agent,
 * one card that leads to its setup. For admins and managers alone.
 */
export function AgentOverview() {
  const g = useConsole()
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
      <Card className="flex-row flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-sm font-semibold">Link an AI agent</h3>
          <p className="text-sm text-muted-foreground">
            Your own AI reads the flow records, hunts for intrusions and reports here. It takes a few minutes.
          </p>
        </div>
        <Link href={agentHref({ tab: "setup" })} className={cn(buttonVariants(), "max-sm:w-full")}>
          Set up the agent
        </Link>
      </Card>
    )
  return <Linked live={g.live} />
}

function Linked({ live }: { live: boolean }) {
  const g = useConsole()
  const from = React.useMemo(() => windowStart(DAYS, new Date(getNow())), [])
  const summary = useFindingSummary({ from, days: DAYS }, true, live)
  const tasks = useAgentTasks(true)
  const open = useFindings(OPEN, true, live)
  const latest = useFindings({}, true, live)
  const coverage = useFlowCoverage(
    g.realms.map((r) => r.id),
    true
  )
  const hunt = tasks.data?.find((t) => t.task === "hunt")
  const s = summary.data
  const openCount = s ? SEVERITIES.reduce((n, k) => n + s.open[k], 0) : 0
  const state: Tile["state"] = summary.isPending
    ? "loading"
    : summary.error || !s
      ? { error: "Could not be read." }
      : "ready"
  const checkIn = hunt ? checkInState(hunt) : null
  const unobserved = coverage.unobserved.map((n) => n.name)

  const tiles: Tile[] = [
    {
      key: "open",
      area: "Findings",
      label: "Open",
      action: { href: agentHref({ tab: "findings" }), label: "Findings" },
      figure: openCount,
      state,
      bar:
        s && openCount
          ? {
              label: SEVERITIES.map((k) => `${s.open[k]} ${SEVERITY_WORD[k].toLowerCase()}`).join(", "),
              parts: SEVERITIES.map((k) => ({ key: k, value: s.open[k], tone: SEVERITY_TONE[k] })),
            }
          : undefined,
      counts: s
        ? SEVERITIES.filter((k) => s.open[k]).map((k) => ({
            key: k,
            tone: SEVERITY_TONE[k],
            n: s.open[k],
            word: SEVERITY_WORD[k].toLowerCase(),
          }))
        : undefined,
    },
    {
      key: "new",
      area: "Findings",
      label: `New in ${DAYS} days`,
      figure: s?.newLastWeek ?? 0,
      state,
      counts: s ? [{ key: "benign", n: s.closedByAgentLastWeek, word: "closed by the agent as benign" }] : undefined,
    },
    {
      key: "check-in",
      area: "Agent",
      label: "Last check-in",
      action: { href: agentHref({ tab: "runs" }), label: "Runs" },
      figure: hunt?.lastCheckIn ? ago(hunt.lastCheckIn.at).replace(" ago", "") : "—",
      context: hunt?.lastCheckIn ? "ago" : undefined,
      state: tasks.isPending ? "loading" : "ready",
      counts:
        hunt && checkIn
          ? [
              {
                key: "state",
                tone: checkIn.tone,
                n: hunt.state === "overdue" ? "Overdue" : hunt.state === "never" ? "Not yet" : "On time",
                word: hunt.enabled ? `hunting ${cadenceWords(hunt.cadenceMinutes)}` : "hunting is off",
              },
            ]
          : undefined,
    },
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

  const days = s?.perDay ?? []
  const dayOf = (i: number) => (s ? new Date(new Date(s.from).getTime() + i * 864e5 + 12 * 36e5).toISOString() : "")
  const total = (d: (typeof days)[number]) => SEVERITIES.reduce((n, k) => n + d[k], 0)

  return (
    <>
      <TileStrip label="The agent at a glance" tiles={tiles} />
      <div className="flex flex-wrap items-start gap-4">
        <Card className="min-w-0 grow basis-100 gap-0 py-0">
          <div className="flex flex-col gap-2 px-4 py-3.5">
            {summary.isPending || !s ? (
              <Loading label="Loading findings per day…" lines={3} />
            ) : (
              <HourBars
                title={`Findings per day · ${DAYS} days`}
                label={`${plural(
                  days.reduce((n, d) => n + total(d), 0),
                  "finding"
                )} reported over the last ${DAYS} days: ${days.map(total).join(", ")}`}
                legend={[
                  { key: "critical", label: "Critical", tone: SEVERITY_TONE.critical },
                  { key: "high", label: "High", tone: SEVERITY_TONE.high },
                  { key: "medium", label: "Medium", tone: SEVERITY_TONE.medium },
                  { key: "low", label: "Low", tone: SEVERITY_TONE.low },
                ]}
                barsClassName="h-24"
                slots={days.map((d, i) => ({
                  key: String(i),
                  parts: [
                    { key: "low", value: d.low + d.info, tone: SEVERITY_TONE.low },
                    { key: "medium", value: d.medium, tone: SEVERITY_TONE.medium },
                    { key: "high", value: d.high, tone: SEVERITY_TONE.high },
                    { key: "critical", value: d.critical, tone: SEVERITY_TONE.critical },
                  ],
                }))}
                ticks={[fday(dayOf(0)), fday(dayOf(days.length - 1))]}
              />
            )}
          </div>
        </Card>
        <SuggestedActions findings={open.data} pending={open.isPending} error={open.error} />
      </div>
      <LatestFindings findings={latest.data} pending={latest.isPending} error={latest.error} />
    </>
  )
}

/** Up to five steps the open findings suggest, worst first: a block where the viewer may, otherwise the finding. */
function SuggestedActions({
  findings,
  pending,
  error,
}: {
  findings: ApiFinding[] | undefined
  pending: boolean
  error: Error | null
}) {
  const g = useConsole()
  const order = (f: ApiFinding) => SEVERITIES.indexOf(f.severity)
  const items: AttentionItem[] = [...(findings ?? [])]
    .sort((a, b) => order(a) - order(b))
    .flatMap((f) => f.actions.map((a, i) => ({ f, a, i })))
    .filter(({ a }) => !a.done)
    .slice(0, 5)
    .map(({ f, a, i }) => {
      const node = a.nodeId ? g.nodeById(a.nodeId) : undefined
      const acts =
        node &&
        (a.kind === "block_node" || a.kind === "unblock_node"
          ? g.isAdmin
          : a.kind === "revoke_node" && g.canOperateRealm(f.realmId))
      const kind = a.kind === "block_node" ? "block" : a.kind === "unblock_node" ? "unblock" : "revoke"
      return {
        key: `${f.id}-${i}`,
        level: LEVEL[f.severity],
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
        ...(acts && node
          ? {
              onOpen: () =>
                g.openModal(kind === "revoke" ? { kind: "revoke", nodeId: node.id } : { kind, nodeId: node.id }),
            }
          : { href: findingHref(f) }),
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
}: {
  findings: ApiFinding[] | undefined
  pending: boolean
  error: Error | null
}) {
  const g = useConsole()
  const shown = (findings ?? []).slice(0, 5)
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
        <ReadError title="Findings could not be loaded" error={error} />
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
                  {f.status !== "open" && f.status !== "acknowledged" && (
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
 * Each node an open finding names, at the finding's level, for Nodes needing
 * attention: the overview's own read of the open findings, shared with the
 * Agent page's.
 */
export function useFindingAttention(enabled: boolean): AttentionItem[] {
  const g = useConsole()
  const open = useFindings(OPEN, enabled)
  if (!enabled) return []
  return (open.data ?? []).flatMap((f) =>
    f.nodeIds.flatMap((id) => {
      const node = g.nodeById(id)
      if (!node) return []
      const n = g.nodeView(node)
      return [
        {
          key: `finding-${f.id}-${id}`,
          level: LEVEL[f.severity],
          area: "Agent",
          title: (
            <>
              <span className="font-mono font-medium">{n.name}</span>{" "}
              <span className="text-muted-foreground">· {n.realmName}</span>
            </>
          ),
          sub: `Open finding: ${f.title}`,
          action: "Open finding",
          name: n.name,
          href: findingHref(f),
          aside: <CredentialMeter n={n} />,
        },
      ]
    })
  )
}

/**
 * Each node named by an open finding, with the worst of them (the latest
 * where two are as bad), for the network map's list and node panel. Empty
 * where the role reads no findings.
 */
export function useFindingMarks(enabled: boolean): ReadonlyMap<string, FindingMark> {
  const open = useFindings(OPEN, enabled)
  const data = enabled ? open.data : undefined
  return React.useMemo(() => {
    const marks = new Map<string, FindingMark>()
    const rank = (s: FindingSeverity) => SEVERITIES.indexOf(s)
    const worstFirst = [...(data ?? [])].sort(
      (a, b) => rank(a.severity) - rank(b.severity) || b.lastSeen.localeCompare(a.lastSeen)
    )
    for (const f of worstFirst)
      for (const id of f.nodeIds) if (!marks.has(id)) marks.set(id, { severity: f.severity, title: f.title })
    return marks
  }, [data])
}
