"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { ChangeRow, changesOf, shortDay } from "@/components/console/discover/overview-panels"
import { PHASES } from "@/components/console/discover/plan"
import { AgentSetupCard } from "@/components/console/agent/setup-card"
import { ChangeTitle } from "@/components/console/discover/change-title"
import {
  AgentPlanBanner,
  AgentPlanSummaries,
  AgentStepNotes,
  targetWords,
} from "@/components/console/discover/agent-analysis"
import {
  ExportMenu,
  NeedsAuditor,
  PolicyChoice,
  ScopeControls,
  ScopeSheet,
  useRealmName,
  useScopeRealms,
  WindowChoice,
} from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { useScopedParams } from "@/components/console/realm-scope"
import { InfoTip } from "@/components/console/info-tip"
import { Deadlines, safePct, TrendChart } from "@/components/console/inventory/charts"
import { NothingAssessed } from "@/components/console/inventory/empty"
import {
  appProtocolLabel,
  cryptographicPairs,
  discoverHref,
  inventoryHref,
  keyExchangeLabel,
  POLICY_LABEL,
  protocolLabel,
  scopeFrom,
  serviceName,
  WHO_LABEL,
  WINDOW_WORDS,
  type DiscoverScope,
} from "@/components/console/inventory/vocabulary"
import { collapse } from "@/components/console/motion"
import { linkText, Loading, Meter, Page, PageHeader, PanelHeader, Segmented, softBadge, StatusDot } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import {
  useScopedAgentPlans,
  useScopedInventory,
  useScopedPlan,
  type ScopedInventory,
  type ScopedPlan,
  type ScopedStep,
} from "@/hooks/use-inventory"
import type { ApiAgentPlan, ApiAgentPlanStep, InventoryBlocker, InventoryPolicy, PlanPhase } from "@/lib/guardian/api-types"
import { pct, plural } from "@/lib/guardian/format"
import { EmptyState, ReadError } from "@/components/console/states"
import { NoMatch } from "@/components/console/data-toolbar"

/**
 * The migration plan: the changes that make the at-risk traffic quantum-safe,
 * in the order to make them: what is exposed now first, then what harvest now,
 * decrypt later threatens, each by the at-risk flows its change fixes, as the
 * API works it out from the inventory. The side that must change for each,
 * how much it fixes, the running total, and what a stricter policy would add.
 * Where an AI agent has written its analysis of a realm's plan, over the NIST
 * plan and the window it wrote for, the steps it named come first in its
 * order (across realms, within that realm's places in each phase of the
 * computed order), with its owners, dates and guidance, and the computed plan
 * is one click away. Auditors and up.
 */
export function PlanView() {
  return (
    <RequireCapability capability="discovery">
      <RequireCredential>
        <Plan />
      </RequireCredential>
    </RequireCapability>
  )
}

/** Whose changes the steps list: every one, or one side's. */
type Who = "all" | InventoryBlocker
interface PlanParams extends DiscoverScope {
  who: Who
}

const WHO: Who[] = ["all", "server", "client", "replace", "unclear"]

/** The plan's address: the scope's, and the side its steps are narrowed to. */
function planHref(p: PlanParams) {
  const href = discoverHref("/discover/plan", p)
  if (p.who === "all") return href
  return `${href}${href.includes("?") ? "&" : "?"}who=${p.who}`
}

/** A share of the at-risk flows: "<1%" for one too small to round to a whole one. */
const share = (n: number, of: number) => {
  if (!of || !n) return "0%"
  const p = Math.round((n / of) * 100)
  return p === 0 ? "<1%" : `${p}%`
}

/** Below this share of the at-risk flows, a harvest-now change waits behind Show all. */
const MINOR = 0.01

function Plan() {
  const g = useConsole()
  const ids = g.realms.map((r) => r.id)
  // The realm is the scope's.
  const [params, set] = useScopedParams(
    (sp, realm): PlanParams => {
      const who = sp.get("who") as Who
      return { ...scopeFrom(sp, ids, realm), realm, source: "all", who: WHO.includes(who) ? who : "all" }
    },
    planHref
  )
  const realms = useScopeRealms(params.realm)
  const filters = { window: params.window, source: params.source, policy: params.policy }
  const other: InventoryPolicy = params.policy === "nist" ? "cnsa" : "nist"
  // The inventory for its figures, trend and changes; the plan for its steps and the other policy.
  const inv = useScopedInventory(realms, filters, { enabled: g.can.realmAudit, poll: g.live })
  const planned = useScopedPlan(realms, filters, { enabled: g.can.realmAudit, poll: g.live })
  // The agent's analyses, where it wrote one; the computed plan stands without them.
  const agent = useScopedAgentPlans(realms, { enabled: g.can.realmAudit })
  const [showing, setShowing] = React.useState<"agent" | "computed">("agent")
  const name = useRealmName()

  const header = (
    <PageHeader
      title="Migration plan"
      description="Changes to make, in order: exposed now first, then by at-risk traffic."
      scope={g.can.realmAudit && <ScopeSheet scope={params} set={set} />}
    >
      {g.can.realmAudit && (
        <>
          <ScopeControls className="max-md:hidden">
            <PolicyChoice value={params.policy} onChange={(policy) => set({ policy })} />
            <WindowChoice value={params.window} onChange={(window) => set({ window })} />
          </ScopeControls>
          <ExportMenu scope={params} />
        </>
      )}
    </PageHeader>
  )

  if (!g.can.realmAudit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="The migration plan is available to the Auditor, Manager and Admin roles."
      />
    )

  const data = inv.data
  const body = (() => {
    if (g.realms.length === 0)
      return (
        <EmptyState title="No realms allocated" className="bg-card ring-1 ring-foreground/10">
          No active sub-realms are currently allocated to your account.
        </EmptyState>
      )
    // The agent's analysis too, so the computed layout does not show first and then give way to it.
    if (inv.pending || planned.pending || agent.pending) return <Loading label="Loading plan…" shape="figures" lines={4} className="bg-card ring-1 ring-foreground/10" />
    if (inv.error || !data)
      return <ReadError title="The inventory could not be loaded" error={inv.error} retry={inv} className="bg-card ring-1 ring-foreground/10" />
    if (data.summary.pairs === 0) return <NothingAssessed observers={inventoryHref({ realm: params.realm, window: params.window, tab: "observers" })} realm={params.realm} />
    const plan = planned.data
    if (planned.error || !plan)
      return <ReadError title="The plan could not be loaded" error={planned.error} retry={planned} className="bg-card ring-1 ring-foreground/10" />
    const step = new Map(plan.steps.map((c, i) => [c.key, i + 1]))
    const of = (who: InventoryBlocker) => plan.steps.filter((c) => c.who === who)
    const count = (list: ScopedStep[], phase: PlanPhase) => list.filter((c) => c.phase === phase).length
    const toggle = (who: InventoryBlocker) => ({
      label: params.who === who ? "Show all" : "Show",
      pressed: params.who === who,
      name: params.who === who ? undefined : `${WHO_LABEL[who].toLowerCase()} changes`,
      onClick: () => set({ who: params.who === who ? "all" : who }),
    })
    const server = of("server")
    const client = of("client")
    const now = count(plan.steps, "now")
    const tiles: Tile[] = [
      {
        key: "steps",
        area: "Plan",
        label: "Steps",
        figure: plan.steps.length,
        context: `${plan.steps.length === 1 ? "change" : "changes"} for ${plural(plan.atRisk, "pair")} at risk`,
        bar: {
          label: `${now} exposed now, ${plan.steps.length - now} harvest now, decrypt later`,
          parts: [
            { key: "now", value: now, tone: "bad" },
            { key: "later", value: plan.steps.length - now, tone: "warn" },
          ],
        },
        counts: [
          { key: "now", tone: "bad", n: now, word: "exposed now" },
          { key: "later", tone: "warn", n: plan.steps.length - now, word: "harvest now, decrypt later" },
        ],
        action: { href: inventoryHref({ realm: params.realm, window: params.window, policy: params.policy, risk: ["critical", "high"] }), label: "View pairs" },
      },
      {
        key: "server",
        area: "Remediation",
        label: "Server",
        figure: server.length,
        context: "changes on servers",
        bar: {
          label: `${count(server, "now")} critical, ${count(server, "later")} high`,
          parts: [
            { key: "now", value: count(server, "now"), tone: "bad" },
            { key: "later", value: count(server, "later"), tone: "warn" },
          ],
        },
        counts: [
          { key: "now", tone: "bad", n: count(server, "now"), word: "critical" },
          { key: "later", tone: "warn", n: count(server, "later"), word: "high" },
        ],
        action: toggle("server"),
      },
      {
        key: "client",
        area: "Remediation",
        label: "Client",
        figure: client.length,
        context: "application updates on nodes",
        bar: {
          label: `${count(client, "now")} critical, ${count(client, "later")} high`,
          parts: [
            { key: "now", value: count(client, "now"), tone: "bad" },
            { key: "later", value: count(client, "later"), tone: "warn" },
          ],
        },
        counts: [
          ...(count(client, "now") ? [{ key: "now", tone: "bad" as const, n: count(client, "now"), word: "critical" }] : []),
          { key: "later", tone: "warn", n: count(client, "later"), word: "high" },
          { key: "ready", tone: "muted", n: client.filter((c) => c.quickWin).length, word: "server ready (update client)" },
        ],
        action: toggle("client"),
      },
    ]
    // The agent analyses the NIST plan over one window: shown only over that plan, the computed one elsewhere.
    const written = params.policy === "nist" ? agent.plans.filter((p) => p.window === params.window) : []
    const analysed = written.length > 0
    const agentShown = analysed && showing === "agent"
    return (
      <>
        {analysed && <AgentPlanBanner plans={written} showing={showing} onShow={setShowing} />}
        {agentShown && <AgentPlanSummaries plans={written} realmName={realms.length > 1 ? name : undefined} />}
        <TileStrip label="Plan summary" tiles={tiles} />
        <div className="flex flex-wrap items-start gap-4">
          <Steps
            plan={plan}
            step={step}
            inv={data}
            scope={params}
            who={params.who}
            onWho={(who) => set({ who })}
            agent={agentShown ? written : undefined}
            className="min-w-0 grow-999 basis-150"
          />
          <div className="flex min-w-0 grow basis-80 flex-col gap-4">
            <Progress inv={data} plan={plan} scope={params} />
            <OtherPolicy other={plan.other} policy={params.policy} onSwitch={() => set({ policy: other })} />
            <Card className="gap-0 py-0">
              <PanelHeader
                title="Deadlines"
                meta={`${g.deployment.profile} profile`}
                action={
                  <InfoTip label="About these dates">
                    {plan.deadlines.map((d) => `${d.source}: ${d.label.toLowerCase()} by ${d.text}`).join(". ")}.
                  </InfoTip>
                }
              />
              <Deadlines deadlines={plan.deadlines} list className="p-4" />
            </Card>
          </div>
        </div>
        {g.isAdmin && agent.plans.length === 0 && !agent.error && (
          <AgentSetupCard
            title="Keep this plan current with an AI agent"
            text="It adds an order, owners, dates and vendor guidance to each step, every week."
          />
        )}
      </>
    )
  })()

  return (
    <Page>
      {header}
      {body}
    </Page>
  )
}

/** Columns from `md` up: the step, the change, its side, what it remediates, what it covers. */
const cols = "md:grid md:grid-cols-[1.5rem_minmax(0,1fr)_5rem_10.5rem_5rem] md:items-start md:gap-4"

/**
 * The steps, in two phases: exposed now, every one; then harvest now, decrypt
 * later, its smallest changes behind Show all. Narrowed to one side, the
 * running total counts that side's alone.
 */
function Steps({
  plan,
  step,
  inv,
  scope,
  who,
  onWho,
  agent,
  className,
}: {
  plan: ScopedPlan
  step: Map<string, number>
  inv: ScopedInventory
  scope: PlanParams
  who: Who
  onWho: (who: Who) => void
  /** The agent's analyses, when its order is shown. */
  agent?: ApiAgentPlan[]
  className?: string
}) {
  const minor = (c: ScopedStep) => c.phase === "later" && c.flows / plan.flows < MINOR
  // A link to a step behind Show all (a finding's "Open plan step 16") arrives with them all shown. The steps
  // are drawn once the inventory has been read, in the browser, so the address is there to ask.
  const [all, setAll] = React.useState(() => {
    const n = typeof window === "undefined" ? 0 : Number(/^#step-(\d+)$/.exec(window.location.hash)?.[1])
    return !!n && !!plan.steps[n - 1] && minor(plan.steps[n - 1])
  })
  const shown = plan.steps.filter((c) => who === "all" || c.who === who)
  const flows = shown.reduce((n, c) => n + c.flows, 0)
  const hidden = shown.filter(minor)
  // Each step's running total: the flows of every step shown up to it.
  const total = new Map(shown.map((c, i) => [c.key, shown.slice(0, i + 1).reduce((n, x) => n + x.flows, 0)]))
  const items: { value: Who; label: string; count: number }[] = [
    { value: "all", label: "All", count: plan.steps.length },
    { value: "server", label: WHO_LABEL.server, count: plan.steps.filter((c) => c.who === "server").length },
    { value: "client", label: WHO_LABEL.client, count: plan.steps.filter((c) => c.who === "client").length },
  ]
  // A protocol to replace, and a side undetermined, only where there is one.
  for (const w of ["replace", "unclear"] as const) {
    const count = plan.steps.filter((c) => c.who === w).length
    if (count) items.push({ value: w, label: WHO_LABEL[w], count })
  }

  return (
    <section aria-labelledby="plan-steps" className={className}>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={<span id="plan-steps">Steps</span>}
          meta={`${plural(shown.length, "change")} · ${flows.toLocaleString("en-US")} at-risk flows in ${WINDOW_WORDS[inv.window]}`}
          action={<Segmented label="Remediation" value={who} onValueChange={onWho} items={items} />}
        />
        {shown.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {plan.steps.length ? "No change on this side." : "No changes required: no pair is at critical or high risk."}
          </p>
        ) : agent ? (
          <AgentSteps plans={agent} shown={shown} step={step} flows={flows} inv={inv} scope={scope} />
        ) : (
          <>
            <div aria-hidden className={cn("border-b px-4 py-2.5 text-xs font-medium text-muted-foreground max-md:hidden", cols)}>
              <span>#</span>
              <span>Change</span>
              <span>Remediation</span>
              <span>Remediates</span>
              <span>Covers</span>
            </div>
            {PHASES.map((p) => {
              const list = shown.filter((c) => c.phase === p.key)
              if (!list.length) return null
              const phaseFlows = list.reduce((n, c) => n + c.flows, 0)
              const visible = all ? list : list.filter((c) => !minor(c))
              const rest = list.filter((c) => !visible.includes(c))
              return (
                <div key={p.key}>
                  <h3 id={`plan-${p.key}`} className="flex min-h-9 flex-wrap items-center gap-x-2 border-b bg-muted px-4 py-1.5 text-xs font-semibold">
                    <StatusDot tone={p.tone} className="size-2" />
                    {p.name}
                    <span className="font-normal text-foreground/60 tabular-nums">
                      {plural(list.length, "change")} · {share(phaseFlows, flows)} of at-risk flows
                    </span>
                    <InfoTip label={`About ${p.name.toLowerCase()}`}>{p.about}</InfoTip>
                  </h3>
                  <ol aria-labelledby={`plan-${p.key}`} className="divide-y border-b">
                    {visible.map((c) => (
                      <StepItem key={c.key} c={c} n={step.get(c.key)!} flows={flows} total={total.get(c.key)!} inv={inv} scope={scope} />
                    ))}
                    <AnimatePresence initial={false}>
                      {all &&
                        rest.map((c) => (
                          <motion.li key={c.key} {...collapse} className="list-none">
                            <StepBody c={c} n={step.get(c.key)!} flows={flows} total={total.get(c.key)!} inv={inv} scope={scope} />
                          </motion.li>
                        ))}
                    </AnimatePresence>
                  </ol>
                </div>
              )
            })}
            {hidden.length > 0 && (
              <div className="flex items-center gap-3 px-4 py-2 text-xs text-muted-foreground">
                {!all && (
                  <span className="min-w-0 flex-1 tabular-nums">
                    {plural(hidden.length, "more change")}, each under 1% of at-risk flows
                  </span>
                )}
                <Button variant="ghost" size="sm" className="ml-auto" aria-expanded={all} onClick={() => setAll((x) => !x)}>
                  {all ? "Show fewer" : "Show all"}
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </section>
  )
}

/**
 * Columns from `md` up, in the agent's order: the computed step's number, the
 * change, its phase, its share, who and by when. The order is the row's place;
 * the number stays the computed step's, which every "step N" link names.
 */
const agentCols = "md:grid md:grid-cols-[1.5rem_minmax(0,1fr)_7rem_3rem_7.5rem] md:items-start md:gap-4"

/**
 * The steps in the agent's order, each with what it said of it; then the
 * computed steps it named none of (the inventory moved on, or it left them),
 * in the plan's order. Across realms the computed phase order holds, so a
 * realm with no analysis keeps its urgent steps ahead of another's later ones:
 * each analysed realm's steps of a phase take that realm's places in that
 * phase, those its agent named first, in its order, then the rest in the
 * plan's. Each row the agent did not name says so.
 */
function AgentSteps({
  plans,
  shown,
  step,
  flows,
  inv,
  scope,
}: {
  plans: ApiAgentPlan[]
  shown: ScopedStep[]
  step: Map<string, number>
  flows: number
  inv: ScopedInventory
  scope: PlanParams
}) {
  const byKey = new Map(shown.map((c) => [c.key, c]))
  // The API keeps a plan's steps in its order.
  const ordered = plans.flatMap((p) =>
    p.steps.flatMap((s) => {
      const c = byKey.get(`${p.realmId}|${s.key}`)
      return c ? [{ c, s }] : []
    })
  )
  const named = new Set(ordered.map((o) => o.c.key))
  const rest = shown.filter((c) => !named.has(c.key))
  if (new Set(shown.map((c) => c.realmId)).size > 1) {
    // Each realm's steps of a phase, in the order they take its places in that phase: its agent's, then the plan's.
    const place = (c: ScopedStep) => `${c.realmId}|${c.phase}`
    const queue = new Map<string, { c: ScopedStep; s: ApiAgentPlanStep | null }[]>()
    for (const o of [...ordered, ...rest.map((c) => ({ c, s: null }))]) {
      const q = queue.get(place(o.c))
      if (q) q.push(o)
      else queue.set(place(o.c), [o])
    }
    const across = shown.map((c) => queue.get(place(c))!.shift()!)
    return (
      <>
        <AgentHeader />
        <ol aria-label="By phase across realms, each realm's in its agent's order" className="divide-y">
          {across.map(({ c, s }) => (
            <li key={c.key}>
              <AgentStep c={c} s={s} computed={step.get(c.key)!} flows={flows} inv={inv} scope={scope} unnamed />
            </li>
          ))}
        </ol>
      </>
    )
  }
  return (
    <>
      <AgentHeader />
      {ordered.length > 0 && (
        <ol aria-label="In the agent's order" className="divide-y border-b">
          {ordered.map(({ c, s }) => (
            <li key={c.key}>
              <AgentStep c={c} s={s} computed={step.get(c.key)!} flows={flows} inv={inv} scope={scope} />
            </li>
          ))}
        </ol>
      )}
      {rest.length > 0 && (
        <div>
          <h3 id="plan-unordered" className="flex min-h-9 flex-wrap items-center gap-x-2 border-b bg-muted px-4 py-1.5 text-xs font-semibold">
            Not in the agent&apos;s analysis
            <span className="font-normal text-foreground/60 tabular-nums">{plural(rest.length, "change")}, in the computed order</span>
          </h3>
          <ol aria-labelledby="plan-unordered" className="divide-y">
            {rest.map((c) => (
              <li key={c.key}>
                <AgentStep c={c} s={null} computed={step.get(c.key)!} flows={flows} inv={inv} scope={scope} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  )
}

function AgentHeader() {
  return (
    <div aria-hidden className={cn("border-b px-4 py-2.5 text-xs font-medium text-muted-foreground max-md:hidden", agentCols)}>
      <span>Step</span>
      <span>Change</span>
      <span>Phase</span>
      <span>Share</span>
      <span>Owner · Target</span>
    </div>
  )
}

function AgentStep({
  c,
  s,
  computed,
  flows,
  inv,
  scope,
  unnamed = false,
}: {
  c: ScopedStep
  s: ApiAgentPlanStep | null
  computed: number
  flows: number
  inv: ScopedInventory
  scope: PlanParams
  /** Say, at every width, that a step it did not name is not in its analysis: no heading says so here. */
  unnamed?: boolean
}) {
  const phase = PHASES.find((p) => p.key === c.phase)!
  const pairs = inventoryHref({ realm: c.realmId, window: scope.window, policy: scope.policy, q: c.subject })
  const target = s && targetWords(s.targetDate)
  return (
    // A finding's "Open plan step N" names the computed step, and lands here.
    <StepRow anchor={computed} className={agentCols}>
      <StepNumber n={computed} />
      <div className="flex min-w-0 flex-col gap-1">
        <StepTitle c={c} n={computed}>
          {s?.group && (
            <Badge variant="outline" className="ml-2 align-middle font-normal">
              {s.group}
            </Badge>
          )}
        </StepTitle>
        <StepLine c={c} inv={inv} scope={scope}>
          <span aria-hidden>·</span>
          <Link href={pairs} className={cn(linkText, "text-xs")}>
            {plural(c.pairs.length, "pair")}
            <span className="sr-only"> of step {computed}</span>
          </Link>
        </StepLine>
        {s && <AgentStepNotes s={s} />}
      </div>
      <div className="flex items-start gap-1.5 text-xs md:leading-6">
        <StatusDot tone={phase.tone} className="mt-1 size-2 shrink-0 md:mt-2" />
        {phase.name}
      </div>
      <div className="font-mono text-xs md:leading-6">
        <span className="font-sans text-muted-foreground md:hidden">Share of at-risk flows: </span>
        {share(c.flows, flows)}
      </div>
      <div className="flex flex-col text-xs md:leading-6">
        {s ? (
          <>
            <span>
              <span className="text-muted-foreground md:hidden">Owner: </span>
              {s.owner ?? "No owner named"}
            </span>
            {target && <span className="text-muted-foreground">by {target}</span>}
          </>
        ) : unnamed ? (
          <span className="text-muted-foreground">Not in the agent&apos;s analysis</span>
        ) : (
          <span className="text-muted-foreground max-md:hidden">—</span>
        )}
      </div>
    </StepRow>
  )
}

/** Under the title: what was seen, in a line. */
function detail(c: ScopedStep) {
  const s = c.pairs[0]
  if (c.kind === "client") {
    const ready = c.pairs.find((p) => p.serverReady)
    return ready
      ? `${serviceName(ready)} already negotiates post-quantum with other clients`
      : `Offers no post-quantum group to ${c.pairs.map(serviceName).join(", ")}`
  }
  const apps = [...new Set(c.pairs.map((p) => p.application ?? "Unidentified application"))].join(", ")
  const app = appProtocolLabel(s)
  const said = `${apps} · ${protocolLabel(s)}${app ? ` · ${app}` : ""} with ${keyExchangeLabel(s)}`
  return c.kind === "replace" ? `${said}, which cannot be upgraded` : said
}

/** A step's row, in either view, anchored for a finding's "Open plan step N", clear of the pinned headers. */
function StepRow({ anchor, className, children }: { anchor: number; className?: string; children: React.ReactNode }) {
  return (
    <div id={`step-${anchor}`} className={cn("flex scroll-mt-[calc(4.5rem+var(--page-header,0px))] flex-col gap-2 px-4 py-2.5 text-sm", className)}>
      {children}
    </div>
  )
}

/** The step's number in its box, from `md` up. */
function StepNumber({ n }: { n: number }) {
  return (
    <span aria-hidden className="flex size-6 items-center justify-center border font-mono text-xs max-md:hidden">
      {n}
    </span>
  )
}

/** The step's title, its number before it on a phone, with its badges in the flow of the title, so one that wraps keeps them beside its last line. */
function StepTitle({ c, n, children }: { c: ScopedStep; n: number; children?: React.ReactNode }) {
  return (
    <span className="leading-6 font-medium">
      <span className="text-muted-foreground md:hidden">{n}. </span>
      <ChangeTitle c={c} />
      <ServerReady c={c} />
      {children}
    </span>
  )
}

/** "Server ready": a client update alone fixes the step, since its server already negotiates post-quantum. */
function ServerReady({ c }: { c: ScopedStep }) {
  if (!c.quickWin) return null
  return (
    <Badge variant="secondary" className={cn(softBadge, "ml-2 align-middle font-normal")}>
      Server ready
    </Badge>
  )
}

/** Under a step's title, in either view: what was seen, its realm where the scope holds several, and what changed for it since. */
function StepLine({ c, inv, scope, children }: { c: ScopedStep; inv: ScopedInventory; scope: PlanParams; children?: React.ReactNode }) {
  const name = useRealmName()
  const note = noteOf(c, inv)
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <span>
        {detail(c)}
        {scope.realm !== c.realmId && ` · ${name(c.realmId)}`}
      </span>
      {note && (
        <span className="inline-flex items-center gap-1.5 text-foreground/60">
          <span aria-hidden>·</span>
          <StatusDot tone={note.tone} className="size-2" />
          {note.text}
        </span>
      )}
      {children}
    </span>
  )
}

/** What changed for a step's pairs in the window: regressed, or no longer observed. */
function noteOf(c: ScopedStep, inv: ScopedInventory) {
  const keys = new Set(c.pairs.map((p) => p.key))
  const regressed = inv.changes.regressed.find((x) => keys.has(x.key))
  if (regressed) return { tone: "bad" as const, text: `Regressed ${shortDay(regressed.at)}` }
  const gone = inv.changes.noLongerObserved.find((x) => keys.has(x.key))
  if (gone) return { tone: "muted" as const, text: `No longer observed since ${shortDay(gone.at)}` }
  return null
}

interface StepProps {
  c: ScopedStep
  n: number
  flows: number
  total: number
  inv: ScopedInventory
  scope: PlanParams
}

function StepItem(props: StepProps) {
  return (
    <li>
      <StepBody {...props} />
    </li>
  )
}

function StepBody({ c, n, flows, total, inv, scope }: StepProps) {
  const pairs = inventoryHref({ realm: c.realmId, window: scope.window, policy: scope.policy, q: c.subject })
  const running = flows ? (total / flows) * 100 : 0
  return (
    // A finding's "Open plan step N" lands here, clear of the pinned headers.
    <StepRow anchor={n} className={cn("hover:bg-muted/50", cols)}>
      <StepNumber n={n} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <StepTitle c={c} n={n} />
        <StepLine c={c} inv={inv} scope={scope} />
      </div>
      <div className={cn("md:leading-6", c.who === "unclear" && "text-muted-foreground")}>
        <span className="text-xs text-muted-foreground md:hidden">Remediation: </span>
        {WHO_LABEL[c.who]}
      </div>
      <div className="flex flex-col gap-1 md:pt-1">
        <div className="flex items-center gap-2">
          <Meter value={flows ? Math.max(1.5, (c.flows / flows) * 100) : 0} tone="ok" label={`Share of at-risk flows step ${n} remediates`} />
          <span className="w-9 shrink-0 text-right font-mono text-xs">{share(c.flows, flows)}</span>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          Running total {running > 99.5 && total < flows ? ">99" : Math.round(running)}%
        </span>
      </div>
      <div className="flex flex-col gap-0.5">
        <Link href={pairs} className={cn(linkText, "inline-flex items-center gap-0.5 font-medium md:leading-6")}>
          <span>
            <span className="sr-only">View </span>
            {plural(c.pairs.length, "pair")}
            <span className="sr-only"> of step {n}</span>
          </span>
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </Link>
        <span className="text-xs text-muted-foreground">{plural(c.machines, "node")}</span>
      </div>
    </StepRow>
  )
}

/** How the share has moved, and what changed in the window, each change placed in the plan. */
function Progress({ inv, plan, scope }: { inv: ScopedInventory; plan: ScopedPlan; scope: DiscoverScope }) {
  const s = inv.summary
  const cryptographic = cryptographicPairs(s)
  const points = inv.trend.map(safePct).filter((x): x is number => x !== null)
  const moved = points.length > 1 ? points.at(-1)! - points[0] : null
  const rows = changesOf(inv).slice(0, 4)
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Progress"
        meta="Quantum-safe share by day"
        action={
          <Link href={discoverHref("/discover", { realm: scope.realm, window: scope.window, policy: scope.policy })} className={cn(linkText, "text-xs font-medium")}>
            Overview
          </Link>
        }
      />
      <div className="flex flex-col gap-3 border-b p-4">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{pct(s.safe, cryptographic)}%</span>
          <span className="text-sm text-muted-foreground">
            {s.safe} of {plural(cryptographic, "pair")}
          </span>
          {moved !== null && (
            <span className="ml-auto font-mono text-xs text-muted-foreground">
              {moved >= 0 ? "+" : "−"}
              {Math.abs(moved)} pts in {WINDOW_WORDS[inv.window]}
            </span>
          )}
        </div>
        <TrendChart trend={inv.trend} />
      </div>
      {rows.length === 0 ? (
        <NoMatch className="py-6">No changes in this window.</NoMatch>
      ) : (
        <ul aria-label={`Changes in ${WINDOW_WORDS[inv.window]}`} className="divide-y">
          {rows.map(({ c, kind }) => {
            const n = kind === "regressed" ? plan.stepByPair[c.key] : undefined
            return <ChangeRow key={`${kind}${c.key}`} c={c} kind={kind} said={n ? `Regressed: now step ${n}` : undefined} />
          })}
        </ul>
      )}
    </Card>
  )
}

/** What the other policy would change: the pairs one passes and the other does not, by group, as the API compared them. */
function OtherPolicy({ other, policy, onSwitch }: { other: ScopedPlan["other"]; policy: InventoryPolicy; onSwitch: () => void }) {
  const stricter = policy === "nist"
  const title = stricter ? "Under CNSA 2.0" : `Under ${POLICY_LABEL.nist}`
  const header = (
    <PanelHeader
      title={title}
      meta={stricter ? "Requires ML-KEM-1024" : "Accepts ML-KEM-768 hybrids"}
      action={
        <Button variant="link" size="sm" className="h-auto px-0 text-xs dark:text-sidebar-primary" onClick={onSwitch}>
          Switch to {stricter ? "CNSA 2.0" : POLICY_LABEL.nist}
        </Button>
      }
    />
  )
  // Under the stricter policy, what passes now and would not; under the looser, what would pass that does not now:
  // the same pairs either way, each realm's groups named and summed here.
  const moved = other.pairs
  const groups = [
    ...other.groups.reduce((m, x) => m.set(keyExchangeLabel(x), (m.get(keyExchangeLabel(x)) ?? 0) + x.pairs), new Map<string, number>()),
  ].sort((a, b) => b[1] - a[1])
  return (
    <Card className="gap-0 py-0">
      {header}
      <div className="flex flex-col gap-2.5 p-4">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{stricter ? `+${moved}` : `−${moved}`}</span>
          <span className="text-sm text-muted-foreground">
            {stricter
              ? moved === 1
                ? "pair would need a change"
                : "pairs would need a change"
              : moved === 1
                ? "pair fewer to change"
                : "pairs fewer to change"}
          </span>
        </div>
        {groups.length > 0 && (
          <ul className="flex flex-col gap-2 text-xs">
            {groups.map(([group, n]) => (
              <li key={group} className="flex items-center gap-2">
                <StatusDot tone={stricter ? "default" : "ok"} className="size-2" />
                <span className="min-w-0 truncate font-mono text-foreground/60">{group}</span>
                <b className="ml-auto font-semibold tabular-nums">{n}</b>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          {moved === 0
            ? stricter
              ? "Every pair that passes now would still pass."
              : "No pair would pass that does not now."
            : stricter
              ? "Quantum-safe today; Medium under CNSA 2.0."
              : `Medium today; quantum-safe under ${POLICY_LABEL.nist}.`}
        </p>
      </div>
    </Card>
  )
}
