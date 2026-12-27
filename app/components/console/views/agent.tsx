"use client"

import * as React from "react"
import { CopyIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { FindingSheet } from "@/components/console/agent/finding-sheet"
import { FindingsTab } from "@/components/console/agent/findings-tab"
import { McpDeployGuide } from "@/components/console/agent/mcp-deploy-guide"
import { agentHref, parseAgent, type AgentParams, type AgentTab } from "@/components/console/agent/params"
import { RunsTab } from "@/components/console/agent/runs-tab"
import { AgentSetup } from "@/components/console/agent/setup"
import { agentCheckIn, cadenceWords, hasCheckedIn, severityTotal } from "@/components/console/agent/vocabulary"
import { RequireCredential } from "@/components/console/first-run"
import { Loading, Page, PageHeader, toPageTop, UnderlineTabs } from "@/components/console/primitives"
import { StateMark } from "@/components/console/protect/vocabulary"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { RoleRequired } from "@/components/console/states"
import { useAgentAccount, useAgentTasks } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { useAgentSummary, useFlowCoverage } from "@/hooks/use-findings"
import { AI_SCHEDULE, setupPromptOf } from "@/lib/guardian/agent-clients"
import { listWords } from "@/lib/guardian/format"
import { ProductPages } from "@/components/product-pages"

const INTRUSION_TITLE = "Intrusion Agent"
const INTRUSION_DESC = "Connect an AI client to hunt overlay flow records and surface intrusion findings inside Defence."

const PQC_TITLE = "PQC Agent"
const PQC_DESC = "Connect an AI client to review cryptographic inventories and draft post-quantum migration plans inside Discovery."

/** Intrusion Detection Agent view under Defence (`/defence/agent`). */
export function DefenceAgentView() {
  const g = useConsole()
  return (
    <RequireCapability capability="defense">
      {!g.can.agent ? (
        <Page>
          <PageHeader title={INTRUSION_TITLE} description={INTRUSION_DESC} />
          <ProductPages product="defence" />
          <RoleRequired title="Manager or User role required">
            Each admin, manager, and user links an Intrusion Detection Agent scoped to the realms and nodes they can access.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <IntrusionAgent />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

/** PQC Migration Agent view under Discovery (`/discover/agent`). */
export function DiscoverAgentView() {
  const g = useConsole()
  return (
    <RequireCapability capability="discovery">
      {!g.can.pqcAgent ? (
        <Page>
          <PageHeader title={PQC_TITLE} description={PQC_DESC} />
          <ProductPages product="discover" />
          <RoleRequired title="Admin role required">
            Enabling and managing the PQC Migration Agent requires the Admin role.
          </RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <PqcAgent />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function PqcAgent() {
  const g = useConsole()
  const [params, set] = useScopedParams(
    parseAgent,
    (p) => agentHref(p, "pqc")
  )
  const account = useAgentAccount(true)
  const tasks = useAgentTasks(true, g.live)
  const checkIn = tasks.error ? null : agentCheckIn(tasks.data, "quantum-safety")
  const tab: "setup" | "runs" = params.tab === "runs" ? "runs" : "setup"

  const tabs = (
    <UnderlineTabs
      label="View"
      value={tab}
      onValueChange={(next: "setup" | "runs") => {
        set({ tab: next })
        toPageTop()
      }}
      items={[
        { value: "setup", label: "Deploy & Setup" },
        { value: "runs", label: "Runs" },
      ]}
    />
  )

  return (
    <Page className="flex-1">
      <PageHeader
        title={PQC_TITLE}
        description={PQC_DESC}
        info={{
          label: "About the PQC Migration Agent",
          text: "An AI client of your choosing connects over MCP using a scoped service account to read cryptographic inventories and draft migration plans. It suggests; operators approve.",
        }}
        status={checkIn && <StateMark state={checkIn} />}
        below={tabs}
      >
        {account.data && !account.data.account && tab !== "setup" && (
          <Button onClick={() => g.openModal({ kind: "agent-turn-on", task: "quantum-safety" })}>
            Turn on PQC agent
          </Button>
        )}
      </PageHeader>

      <ProductPages product="discover" />

      {tab === "runs" ? (
        <RunsTab task="quantum-safety" />
      ) : (
        <div className="flex flex-col gap-4">
          <McpDeployGuide mode="pqc" />
          <AgentSetup task="quantum-safety" asked={params.task === "quantum-safety"} />
        </div>
      )}
    </Page>
  )
}

function IntrusionAgent() {
  const g = useConsole()
  const [params, set] = useScopedParams(parseAgent, (p) => agentHref(p, "intrusion"))
  const account = useAgentAccount(true)
  const tasks = useAgentTasks(true, g.live)
  // Every realm's is polled for the nav's badge already; one realm's, here.
  const summary = useAgentSummary(params.realm, true, g.live && !!params.realm)
  // A count or mark from a read that has since failed would be old: it goes, as the panels give their error.
  const checkIn = tasks.error ? null : agentCheckIn(tasks.data, "hunt")
  const hunt = tasks.data?.find((t) => t.task === "hunt")
  // Until the hunt task has checked in, the page opens on Setup.
  const tab: AgentTab | null = params.tab || (tasks.isPending ? null : hasCheckedIn(tasks.data, "hunt") ? "findings" : "setup")
  const sums = summary.read.error ? undefined : summary.read.data
  const open = sums ? severityTotal(sums.open) : undefined

  const tabs = (
    <UnderlineTabs
      label="View"
      value={tab ?? "findings"}
      onValueChange={(next: AgentTab) => {
        set({ tab: next })
        toPageTop()
      }}
      items={[
        { value: "findings", label: "Findings", count: open },
        { value: "runs", label: "Runs" },
        { value: "setup", label: "Deploy & Setup" },
      ]}
    />
  )

  return (
    <Page className="flex-1">
      <PageHeader
        title={INTRUSION_TITLE}
        description={INTRUSION_DESC}
        info={{
          label: "About the Intrusion Detection Agent",
          text: "An AI client of your choosing reads guardian's flow records over MCP, as an account of yours, and writes findings here. It suggests; a person decides, and nothing it suggests runs by itself.",
        }}
        status={checkIn && <StateMark state={checkIn} />}
        // The phone's scope, on every tab as the top bar's is wide: it chooses the findings and their tab's count.
        // Runs and Setup are the agent's, whatever the realm.
        scope={<RealmScope place="page" />}
        below={tabs}
      >
        {/* Setup's first step has the same button: one is enough. */}
        {account.data && !account.data.account
          ? tab !== "setup" && (
              <Button onClick={() => g.openModal({ kind: "agent-turn-on", task: "hunt" })}>Turn on the agent</Button>
            )
          : // Written for the hunt's cadence, so only once the tasks have said it.
            account.data?.tasks.hunt &&
            hunt && (
              <CopyPrompt
                cadence={hunt.cadenceMinutes}
                // On Setup the button would lead nowhere: its step 4 says why there is no setup prompt.
                openSetup={
                  tab === "setup"
                    ? undefined
                    : () => {
                        set({ tab: "setup" })
                        toPageTop()
                      }
                }
              />
            )}
      </PageHeader>
      <ProductPages product="defence" />
      {tab === null ? (
        <Loading label="Loading your agent…" lines={4} />
      ) : tab === "setup" ? (
        <div className="flex flex-col gap-4">
          <McpDeployGuide mode="intrusion" />
          <AgentSetup task="hunt" asked={params.task === "hunt"} />
        </div>
      ) : tab === "runs" ? (
        <RunsTab task="hunt" />
      ) : (
        <>
          <Meta params={params} />
          <FindingsTab
            params={params}
            set={set}
            summary={summary}
            tasks={{ hunt, isPending: tasks.isPending, error: tasks.error }}
          />
        </>
      )}
      <FindingSheet open={params.finding || null} onClose={() => set({ finding: "" })} />
    </Page>
  )
}

/**
 * The hunt's setup prompt for its cadence, copied: what a person pastes into
 * their AI to have it schedule the hunt. A hunt run more often than the AIs'
 * scheduled tasks can run has none, so the button opens Setup, which says why,
 * and on Setup there is no button.
 */
function CopyPrompt({ cadence, openSetup }: { cadence: number; openSetup?: () => void }) {
  const g = useConsole()
  if (!AI_SCHEDULE.can(cadence))
    return (
      openSetup && (
        <Button variant="outline" onClick={openSetup}>
          Open Setup
        </Button>
      )
    )
  async function copy() {
    try {
      await navigator.clipboard.writeText(setupPromptOf("hunt", cadence))
      g.flash("Setup prompt copied.")
    } catch {
      g.flash("Clipboard access was denied. Copy the setup prompt from Setup's step 4.")
    }
  }
  return (
    <Button variant="outline" onClick={() => void copy()}>
      <CopyIcon data-icon="inline-start" />
      Copy the setup prompt
    </Button>
  )
}

/** Over the figures: the account, what it does and how often, and how much of the fleet it can see. */
function Meta({ params }: { params: AgentParams }) {
  const g = useConsole()
  const account = useAgentAccount(true)
  const tasks = useAgentTasks(true)
  const realmIds = params.realm ? [params.realm] : g.realms.map((r) => r.id)
  const coverage = useFlowCoverage(realmIds)
  const sa = account.data?.account
  const doing = (tasks.error ? [] : (tasks.data ?? []))
    .filter((t) => t.task === "hunt" && t.enabled)
    .map((t) => `hunting ${cadenceWords(t.cadenceMinutes)}`)
  const unobserved = coverage.unobserved.map((n) => n.name)
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {sa && (
        <span>
          Account <span className="font-mono text-foreground">{sa.name}</span>
          {doing.length ? ` · ${doing.join(" · ")}` : ""}
        </span>
      )}
      {!coverage.pending && !coverage.error && coverage.nodes > 0 && (
        <span>
          Coverage{" "}
          <span className="text-foreground tabular-nums">
            {coverage.observing} of {coverage.nodes} nodes observed
          </span>
          {unobserved.length > 0 &&
            unobserved.length <= 3 &&
            ` · ${listWords(unobserved)} ${unobserved.length === 1 ? "is" : "are"} not observed`}
        </span>
      )}
    </p>
  )
}
