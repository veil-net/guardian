"use client"

import * as React from "react"
import Link from "next/link"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { planOf, type Change } from "@/components/console/discover/plan"
import {
  ExportMenu,
  NeedsAuditor,
  PolicyChoice,
  ScopeControls,
  useRealmName,
  useScopeRealms,
} from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { InfoTip } from "@/components/console/info-tip"
import { Deadlines, TrendChart } from "@/components/console/inventory/charts"
import { NothingAssessed } from "@/components/console/inventory/empty"
import {
  discoverHref,
  inventoryHref,
  keyExchangeLabel,
  POLICY_LABEL,
  protocolLabel,
  RiskBadge,
  scopeFrom,
  serviceName,
  WHO_LABEL,
  WINDOW_WORDS,
  type DiscoverScope,
} from "@/components/console/inventory/vocabulary"
import { collapse } from "@/components/console/motion"
import { Eyebrow, KeyFigure, Loading, Meter, Note, Page, PageHeader, PanelHeader, softBadge } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { useScopedInventory, type ScopedInventory } from "@/hooks/use-inventory"
import type { InventoryPolicy } from "@/lib/guardian/api-types"
import { plural } from "@/lib/guardian/format"

/**
 * The migration plan: the changes that make the most at-risk traffic
 * quantum-safe, in the order to make them, worked out from the inventory. The
 * side that must change for each, how much it fixes, and what a stricter
 * policy would add. Auditors and up.
 */
export function PlanView() {
  return (
    <RequireCredential>
      <Plan />
    </RequireCredential>
  )
}

const SHOWN = 6
const share = (n: number, of: number) => {
  if (!of || !n) return "0%"
  const p = Math.round((n / of) * 100)
  return p === 0 ? "<1%" : `${p}%`
}

function Plan() {
  const g = useConsole()
  const ids = g.realms.map((r) => r.id)
  // The realm is the scope's.
  const [scope, set] = useScopedParams(
    (sp, realm) => ({ ...scopeFrom(sp, ids, realm), realm, source: "all" as const }),
    (p) => discoverHref("/discover/plan", p)
  )
  const realms = useScopeRealms(scope.realm)
  const filters = { window: scope.window, source: scope.source, policy: scope.policy }
  const other: InventoryPolicy = scope.policy === "nist" ? "cnsa" : "nist"
  const inv = useScopedInventory(realms, filters, { enabled: g.can.audit, poll: g.live })
  const alt = useScopedInventory(realms, { ...filters, policy: other }, { enabled: g.can.audit })

  const header = (
    <PageHeader
      title="Migration plan"
      description="Remediation steps ranked by the at-risk traffic each makes quantum-safe."
      scope={g.can.audit && <RealmScope place="page" />}
    >
      {g.can.audit && (
        <ScopeControls>
          <PolicyChoice value={scope.policy} onChange={(policy) => set({ policy })} />
          <ExportMenu scope={scope} />
        </ScopeControls>
      )}
    </PageHeader>
  )

  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="The migration plan is available to the Auditor, Manager and Admin roles."
      />
    )

  const data = inv.data
  const body = (() => {
    if (inv.pending) return <Loading label="Loading plan…" lines={8} />
    if (inv.error || !data) return <Note>{inv.error?.message ?? "The inventory could not be loaded."}</Note>
    if (data.summary.pairs === 0) return <NothingAssessed observers={inventoryHref({ realm: scope.realm, window: scope.window, tab: "observers" })} />
    const plan = planOf(data.services)
    const firstThree = plan.changes.slice(0, 3).reduce((n, c) => n + c.flows, 0)
    const quickWins = plan.changes.filter((c) => c.quickWin).length
    return (
      <>
        <section aria-label="Plan summary">
          <Card className="grid gap-px bg-border py-0 sm:grid-cols-2 xl:grid-cols-4">
            <div className="bg-card p-4">
              <KeyFigure
                label="At risk"
                value={plan.atRisk.length}
                note={`${plan.atRisk.length === 1 ? "pair" : "pairs"} across ${plural(plan.changes.length, "change")}`}
              />
            </div>
            <div className="bg-card p-4">
              <KeyFigure label="First three changes" value={share(firstThree, plan.flows)} tone="ok" note="of at-risk flows remediated" />
            </div>
            <div className="bg-card p-4">
              <KeyFigure label="Server ready" value={quickWins} note={quickWins === 1 ? "client-only change" : "client-only changes"} />
            </div>
            <div className="bg-card p-4">
              <KeyFigure
                label={`Remediated in ${WINDOW_WORDS[data.window]}`}
                value={data.changes.becameSafe.length}
                tone={data.changes.becameSafe.length ? "ok" : "default"}
                note={data.changes.becameSafe.length === 1 ? "pair became quantum-safe" : "pairs became quantum-safe"}
              />
            </div>
          </Card>
        </section>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <Changes changes={plan.changes} flows={plan.flows} scope={scope} />
          <div className="flex flex-col gap-4">
            <OtherPolicy inv={data} alt={alt.data} policy={scope.policy} onSwitch={() => set({ policy: other })} />
            <Card className="gap-0 py-0">
              <PanelHeader title="Progress" meta="Quantum-safe share by day" />
              <div className="flex flex-col gap-4 p-4">
                <TrendChart trend={data.trend} />
                <div className="flex flex-col gap-2">
                  <span className="flex items-center gap-1.5">
                    <Eyebrow>Deadlines</Eyebrow>
                    <InfoTip label="About these dates">
                      US federal dates, for reference: OMB M-26-15 for TLS 1.3, EO 14412 for post-quantum key establishment
                      and signatures.
                    </InfoTip>
                  </span>
                  <Deadlines list />
                </div>
              </div>
            </Card>
          </div>
        </div>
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

/** The changes, highest impact first: the first few, and the rest on request. */
function Changes({ changes, flows, scope }: { changes: Change[]; flows: number; scope: DiscoverScope }) {
  const [all, setAll] = React.useState(false)
  const rest = changes.slice(SHOWN)
  const cols = "md:grid md:grid-cols-[1.5rem_minmax(0,1fr)_8rem_11rem] md:gap-4"
  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Changes by impact" meta="Ranked by the at-risk flows each remediates" />
      {changes.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No changes required: no pair is at critical or high risk.</p>
      ) : (
        <>
          <div aria-hidden className={cn("border-b px-4 py-2.5 text-xs font-medium text-muted-foreground max-md:hidden", cols)}>
            <span />
            <span>Change</span>
            <span>Remediation</span>
            <span>Impact</span>
          </div>
          <ol aria-label="Changes" className="divide-y">
            {changes.slice(0, SHOWN).map((c, i) => (
              <ChangeItem key={c.key} c={c} n={i + 1} flows={flows} scope={scope} cols={cols} />
            ))}
          </ol>
          <AnimatePresence initial={false}>
            {all && rest.length > 0 && (
              <motion.ol key="rest" start={SHOWN + 1} aria-label="More changes" className="divide-y border-t" {...collapse}>
                {rest.map((c, i) => (
                  <ChangeItem key={c.key} c={c} n={SHOWN + i + 1} flows={flows} scope={scope} cols={cols} />
                ))}
              </motion.ol>
            )}
          </AnimatePresence>
          {rest.length > 0 && (
            <div className="flex items-center gap-3 border-t px-4 py-2.5 text-sm text-muted-foreground">
              {!all && (
                <span className="min-w-0 flex-1">
                  {rest.length === 1 ? "1 more change" : `${rest.length} more changes`}, each under{" "}
                  {share(changes[SHOWN - 1].flows, flows)} of at-risk flows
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
  )
}

const mono = (text: string) => <span className="font-mono">{text}</span>

/** What a change asks for, in a few words, its subject in mono. */
function ChangeTitle({ c }: { c: Change }) {
  switch (c.kind) {
    case "upgrade":
      return (
        <>
          Upgrade {mono(c.subject)} to {c.target} with hybrid key exchange
        </>
      )
    case "hybrid":
      return <>Enable hybrid key exchange on {mono(c.subject)}</>
    case "client":
      return (
        <>
          Update {mono(c.subject)} on {plural(c.machines, "node")}
        </>
      )
    default:
      return <>Identify the side blocking post-quantum on {mono(c.subject)}</>
  }
}

/** Under the title: what was seen, in a line. */
function detail(c: Change) {
  const s = c.pairs[0]
  if (c.kind === "client") {
    const ready = c.pairs.find((p) => p.serverReady)
    return ready
      ? `${serviceName(ready)} already negotiates post-quantum with other clients`
      : `Offers no post-quantum group to ${c.pairs.map(serviceName).join(", ")}`
  }
  const apps = [...new Set(c.pairs.map((p) => p.application ?? "Unidentified application"))].join(", ")
  return `${apps} · ${protocolLabel(s)} with ${keyExchangeLabel(s)}`
}

function ChangeItem({ c, n, flows, scope, cols }: { c: Change; n: number; flows: number; scope: DiscoverScope; cols: string }) {
  const name = useRealmName()
  const fixes = flows ? (c.flows / flows) * 100 : 0
  const pairs = inventoryHref({ realm: c.realmId, window: scope.window, policy: scope.policy, q: c.subject })
  return (
    <li className={cn("flex flex-col gap-2 px-4 py-3.5 text-sm", cols)}>
      <span aria-hidden className="flex size-6 items-center justify-center border font-mono text-xs max-md:hidden">
        {n}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {/* In the flow of the title, so a title that wraps keeps its badges beside its last line. */}
        <span className="leading-6">
          <Link href={pairs} className="font-medium underline-offset-4 outline-none hover:underline focus-visible:underline">
            <span className="text-muted-foreground md:hidden">{n}. </span>
            <ChangeTitle c={c} />
          </Link>
          <RiskBadge risk={c.worst} short className="ml-2 align-middle" />
          {c.quickWin && (
            <Badge variant="secondary" className={cn(softBadge, "ml-1.5 align-middle")}>
              Server ready
            </Badge>
          )}
        </span>
        <span className="text-xs text-muted-foreground">
          {detail(c)}
          {scope.realm !== c.realmId && ` · ${name(c.realmId)}`}
        </span>
      </div>
      <div className={cn(c.who === "unclear" && "text-muted-foreground")}>
        <span className="text-xs text-muted-foreground md:hidden">Remediation: </span>
        {WHO_LABEL[c.who]}
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Meter value={fixes} tone="ok" label={`Share of at-risk flows change ${n} fixes`} />
          <span className="w-10 shrink-0 text-right font-mono text-xs">{share(c.flows, flows)}</span>
        </div>
        <span className="text-xs text-muted-foreground">
          {plural(c.pairs.length, "pair")} · {plural(c.machines, "node")}
        </span>
      </div>
    </li>
  )
}

/** What the other policy would change: the pairs one passes and the other does not, by group. */
function OtherPolicy({
  inv,
  alt,
  policy,
  onSwitch,
}: {
  inv: ScopedInventory
  alt: ScopedInventory | undefined
  policy: InventoryPolicy
  onSwitch: () => void
}) {
  const stricter = policy === "nist"
  const title = stricter ? "Under CNSA 2.0" : "Under NIST / OMB"
  if (!alt)
    return (
      <Card className="gap-0 py-0">
        <PanelHeader title={title} />
        <Loading label="Loading the alternative policy…" lines={3} className="p-4" />
      </Card>
    )
  const safeNow = new Set(inv.services.filter((s) => s.risk === "safe").map((s) => s.key))
  const safeThere = new Set(alt.services.filter((s) => s.risk === "safe").map((s) => s.key))
  // Under the stricter policy, what passes now and would not; under the looser, what would pass that does not now.
  const moved = stricter ? inv.services.filter((s) => safeNow.has(s.key) && !safeThere.has(s.key)) : alt.services.filter((s) => safeThere.has(s.key) && !safeNow.has(s.key))
  const groups = [...moved.reduce((m, s) => m.set(keyExchangeLabel(s), (m.get(keyExchangeLabel(s)) ?? 0) + 1), new Map<string, number>())]
    .sort((a, b) => b[1] - a[1])
    .map(([group, n]) => `${n} on ${group}`)
  return (
    <Card className="gap-0 py-0">
      <PanelHeader title={title} />
      <div className="flex flex-col gap-3 p-4">
        <KeyFigure
          value={stricter ? `+${moved.length}` : `−${moved.length}`}
          tone={stricter && moved.length ? "bad" : moved.length ? "ok" : "default"}
          note={stricter ? (moved.length === 1 ? "pair needs a change" : "pairs need a change") : moved.length === 1 ? "pair fewer to change" : "pairs fewer to change"}
        />
        <p className="text-sm">
          {stricter ? "CNSA 2.0 requires ML-KEM-1024." : `${POLICY_LABEL.nist} accepts ML-KEM-768 hybrids.`}{" "}
          {moved.length === 0
            ? stricter
              ? "Every pair that passes now would still pass."
              : "No pair would pass that does not now."
            : `${groups.join(", ")} would ${stricter ? "no longer pass" : "pass"}.`}
        </p>
        <Button variant="outline" size="sm" className="self-start" onClick={onSwitch}>
          View plan under {stricter ? "CNSA 2.0" : "NIST / OMB"}
        </Button>
      </div>
    </Card>
  )
}
