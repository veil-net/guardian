"use client"

import * as React from "react"
import { ExternalLinkIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { linkText, StatusDot } from "@/components/console/primitives"
import type { ApiAgentPlan, ApiAgentPlanStep, ApiNarrative } from "@/lib/guardian/api-types"
import { fdate, plural } from "@/lib/guardian/format"

/**
 * What an AI agent adds to Discover's plan and report: its analysis over the
 * computed facts, which stay as they are. Each shows when it was written and
 * how much of the inventory changed since, and the computed version stands
 * one click away. Without an agent, an admin is offered the way to set one up
 * with the plan's task chosen (`AgentSetupCard`).
 */

/** "3 services changed since", or nothing when none did. */
export const changedWords = (n: number, since = "since") => (n ? `${plural(n, "service")} changed ${since}` : null)

/**
 * Over the plan's steps: which version is shown, when the agent wrote it, how
 * much changed since, and the other version one click away. Only over the
 * plan the agent analysed: NIST's, over the window it wrote for.
 */
export function AgentPlanBanner({
  plans,
  showing,
  onShow,
}: {
  plans: ApiAgentPlan[]
  showing: "agent" | "computed"
  onShow: (next: "agent" | "computed") => void
}) {
  const newest = plans.reduce((a, b) => (b.writtenAt > a.writtenAt ? b : a))
  const changed = changedWords(plans.reduce((n, p) => n + p.changedSince, 0))
  return (
    <div
      role="note"
      aria-label="The AI agent's analysis"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-card px-4 py-3 ring-1 ring-foreground/10"
    >
      <span className="text-sm">
        {showing === "agent" ? "With the AI agent's analysis" : "The computed plan"}
        <span className="text-muted-foreground">
          {showing === "agent"
            ? `, written ${fdate(newest.writtenAt)}`
            : `; the agent's is from ${fdate(newest.writtenAt)}`}
        </span>
      </span>
      {changed && (
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground/60">
          <StatusDot tone="warn" className="size-2" />
          {changed}
        </span>
      )}
      <Button
        variant="outline"
        size="sm"
        className="ml-auto max-sm:w-full"
        onClick={() => onShow(showing === "agent" ? "computed" : "agent")}
      >
        {showing === "agent" ? "Show the computed plan" : "Show the agent's analysis"}
      </Button>
    </div>
  )
}

/** The agent's summary of each plan it wrote, named by its realm where the scope holds several. */
export function AgentPlanSummaries({
  plans,
  realmName,
}: {
  plans: ApiAgentPlan[]
  realmName?: (id: string) => string
}) {
  return (
    <>
      {plans.map((p) => (
        <Card key={p.id} className="gap-1.5 px-4 py-3">
          <h2 className="text-sm font-semibold">
            Summary <span className="font-normal text-muted-foreground">· AI agent</span>
            {realmName && <span className="font-normal text-muted-foreground"> · {realmName(p.realmId)}</span>}
          </h2>
          <p className="text-sm">{p.summary}</p>
        </Card>
      ))}
    </>
  )
}

/** What the agent says of one step: why it is where it is, who and by when, its guidance and sources. */
export function AgentStepNotes({ s }: { s: ApiAgentPlanStep }) {
  return (
    <div className="flex flex-col gap-1 text-xs">
      <p className="text-foreground/60">{s.reason}</p>
      {s.guidance && <p>{s.guidance}</p>}
      {s.blocked && (
        <p className="inline-flex items-start gap-1.5">
          <StatusDot tone="warn" className="mt-1 size-2" />
          <span>Blocked: {s.blocked}</span>
        </p>
      )}
      {(() => {
        const safeSources = s.sources.filter(isHttpsUrl)
        if (safeSources.length === 0) return null
        return (
          <ul aria-label="Sources" className="flex flex-wrap gap-x-3">
            {safeSources.map((u) => (
              <li key={u}>
                <a
                  href={u}
                  target="_blank"
                  rel="noreferrer noopener"
                  className={cn(linkText, "inline-flex items-center gap-1 text-xs")}
                >
                  {hostOf(u)}
                  <ExternalLinkIcon aria-hidden className="size-3" />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
        )
      })()}
    </div>
  )
}

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:"
  } catch {
    return false
  }
}

/** "vendor.example/releases/4.2": a source as a person reads it. */
function hostOf(url: string) {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`
  } catch {
    return url
  }
}

/** "31 Jan 2027": a target day. */
export const targetWords = (day: string | null) => (day ? fdate(`${day}T00:00:00Z`) : null)

const SECTIONS: { key: "summary" | "changes" | "risks" | "recommendations"; title: string }[] = [
  { key: "summary", title: "Summary" },
  { key: "changes", title: "What changed" },
  { key: "risks", title: "Top risks" },
  { key: "recommendations", title: "Recommendations" },
]

/**
 * The agent's sections for a readiness report, beside its computed figures:
 * labelled with when the agent wrote them, and how much changed since.
 */
export function NarrativeSections({
  narrative: n,
  className,
  heading: Heading = "h3",
}: {
  narrative: Omit<ApiNarrative, "realmId">
  className?: string
  heading?: "h3" | "h4"
}) {
  const changed = changedWords(n.changedSince, "since it was written")
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>Written by the AI agent on {fdate(n.writtenAt)}</span>
        {changed && (
          <span className="inline-flex items-center gap-1.5 text-foreground/60">
            <StatusDot tone="warn" className="size-2" />
            {changed}
          </span>
        )}
      </p>
      <div className="flex flex-col gap-1.5 text-sm">
        {SECTIONS.map((s) => (
          <div key={s.key}>
            <Heading className="inline font-semibold">{s.title}.</Heading> <p className="inline">{n[s.key]}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
