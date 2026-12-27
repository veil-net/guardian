"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowRightIcon, BotIcon, CheckCircle2Icon, KeyRoundIcon, PlugIcon, TerminalIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { linkText, PanelHeader } from "@/components/console/primitives"
import { useMcpUrl } from "@/components/console/service-account-dialogs"
import { toneBadge } from "@/lib/guardian/tone"

export type McpAgentMode = "pqc" | "intrusion"

interface GuideStep {
  num: string
  title: string
  summary: string
  icon: React.ReactNode
  command?: string
  note?: string
}

const MODE_COPY: Record<
  McpAgentMode,
  {
    heading: string
    subtitle: string
    badge: string
    taskLabel: string
    outputLabel: string
    outputHref: string
    outputCta: string
    schedule: string
    clientSnippet: (mcpUrl: string) => string
    verifyHint: string
  }
> = {
  pqc: {
    heading: "Deploy the PQC Migration Agent",
    subtitle:
      "Run an AI client over MCP to inspect cryptographic inventories, prioritize classical-to-PQC upgrades, and draft migration plans inside Discovery.",
    badge: "Discovery · PQC migration",
    taskLabel: "quantum-safety",
    outputLabel: "Open Migration plan",
    outputHref: "/discover/plan",
    outputCta: "Migration plan",
    schedule: "Daily or weekly review",
    clientSnippet: (mcpUrl) =>
      `# Copy the authenticated client command from Setup below\n# Endpoint: ${mcpUrl}`,
    verifyHint:
      "After your client completes its first run, the check-in badge turns healthy and drafted recommendations appear in Discovery's plan and readiness reports.",
  },
  intrusion: {
    heading: "Deploy the Intrusion Detection Agent",
    subtitle:
      "Connect an AI client over MCP to hunt overlay flow records, correlate canary and deception hits, and file prioritized findings inside Defence.",
    badge: "Defence · Intrusion detection",
    taskLabel: "hunt",
    outputLabel: "Review Findings",
    outputHref: "/defence/agent?tab=findings",
    outputCta: "Findings",
    schedule: "Every 15–60 minutes",
    clientSnippet: (mcpUrl) =>
      `# Copy the authenticated client command from Setup below\n# Endpoint: ${mcpUrl}`,
    verifyHint:
      "Once the client checks in, run history populates under Runs and any anomalous sessions appear in Findings for operator review.",
  },
}

/**
 * Concise 4-step deployment guide for each split MCP agent. Shows only
 * deployment steps, endpoint configuration, and verification — never internal
 * tool catalogues or capability bit names.
 */
export function McpDeployGuide({ mode, className }: { mode: McpAgentMode; className?: string }) {
  const mcpUrl = useMcpUrl()
  const copy = MODE_COPY[mode]
  const resolvedUrl = mcpUrl || "https://guardian.example.gov/mcp"

  const steps: GuideStep[] = [
    {
      num: "01",
      title: "Turn on the agent account",
      summary: `Create or enable the scoped service account below for the ${copy.taskLabel} task. Guardian scopes it strictly to the realms and permissions you already hold.`,
      icon: <KeyRoundIcon aria-hidden className="size-4" />,
      note: "The client secret is shown once at creation. Rotate it anytime from Setup below to revoke existing tokens.",
    },
    {
      num: "02",
      title: "Copy the MCP endpoint URL",
      summary: "Configure your client to connect over Streamable HTTP using this Guardian's MCP endpoint and OAuth or bearer credentials.",
      icon: <PlugIcon aria-hidden className="size-4" />,
      command: resolvedUrl,
    },
    {
      num: "03",
      title: "Connect and schedule your AI client",
      summary: `Register Guardian in Claude, Claude Code, ChatGPT, or any Streamable HTTP MCP client and schedule runs (${copy.schedule}).`,
      icon: <TerminalIcon aria-hidden className="size-4" />,
      command: copy.clientSnippet(resolvedUrl),
    },
    {
      num: "04",
      title: "Verify check-in and review results",
      summary: copy.verifyHint,
      icon: <CheckCircle2Icon aria-hidden className="size-4" />,
      note: "Every recommendation requires human approval — the agent never executes blocking or policy changes on its own.",
    },
  ]

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <BotIcon aria-hidden className="size-4 text-primary dark:text-sidebar-primary" />
            <span>{copy.heading}</span>
            <Badge variant="outline" className={toneBadge.muted}>
              {copy.badge}
            </Badge>
          </span>
        }
        action={
          <Link href={copy.outputHref} className={cn(linkText, "inline-flex items-center gap-1 text-xs font-medium")}>
            {copy.outputCta}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        }
      />
      <div className="flex flex-col gap-4 p-4">
        <p className="max-w-3xl text-sm text-muted-foreground">{copy.subtitle}</p>
        <ol aria-label="Deployment steps" className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {steps.map((step) => (
            <li key={step.num} className="flex min-w-0 flex-col gap-2.5 border bg-muted/20 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center border bg-card font-mono text-xs font-semibold tabular-nums">
                    {step.num}
                  </span>
                  <h3 className="text-sm font-semibold">{step.title}</h3>
                </div>
                <span className="shrink-0 text-muted-foreground">{step.icon}</span>
              </div>
              <p className="text-xs/relaxed text-muted-foreground">{step.summary}</p>
              {step.command && (
                <div className="relative min-w-0">
                  <CodeBlock lines={step.command.split("\n")} className="pr-10 text-xs" />
                  <CopyButton
                    value={step.command}
                    label={`Copy step ${step.num} command`}
                    className="absolute top-1.5 right-1.5 dark"
                  />
                </div>
              )}
              {step.note && <p className="text-xs text-muted-foreground">{step.note}</p>}
            </li>
          ))}
        </ol>
      </div>
    </Card>
  )
}
