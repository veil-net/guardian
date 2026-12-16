"use client"

import * as React from "react"
import { KeyRoundIcon, ScanEyeIcon } from "lucide-react"

import { Dialog, DialogContent } from "@/components/ui/dialog"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ChoiceList } from "@/components/console/choice-list"
import { FormField, problemOf, type FieldProblem } from "@/components/console/form-field"
import { StatusDot } from "@/components/console/primitives"
import { SIGNER_DOWN } from "@/components/console/protect/vocabulary"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { daysLeft } from "@/lib/guardian/format"
import { timeLeftTone } from "@/lib/guardian/tone"
import type { Overlay } from "@/stores/ui"

type ObserverOverlay = Extract<Overlay, { kind: "commission-observer" }>

const NAME = /^[A-Za-z0-9 _-]{1,64}$/

const STEPS: Step[] = [
  { id: "realm", label: "Realm" },
  { id: "identity", label: "Identity" },
  { id: "review", label: "Review" },
]

/** Discover's own commissioning: an observer, whatever else this guardian runs. Protect's dialog is unchanged. */
export function CommissionObserverDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown, forget] = useLatest(modal?.kind === "commission-observer" ? modal : null)
  return (
    <Dialog
      open={modal?.kind === "commission-observer"}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <DialogContent className={stepsDialog}>{shown && <ObserverForm key={shown.realmId} overlay={shown} />}</DialogContent>
    </Dialog>
  )
}

/**
 * An observer: a sub-realm, a name, then both once more. There is nothing to
 * decide about the overlay, since it joins none: no address, no gateway, no
 * compartments, and flows always on, which is what it is for.
 */
function ObserverForm({ overlay }: { overlay: ObserverOverlay }) {
  const g = useConsole()
  // A genesis node seeds the tree and runs an anchor: an observer goes in a sub-realm.
  const realms = g.realms.filter((r) => r.depth > 0 && g.canOperateRealm(r.id))
  const [f, setF] = React.useState({
    realm: realms.some((r) => r.id === overlay.realmId) ? overlay.realmId : (realms[0]?.id ?? ""),
    name: "",
    desc: "",
  })
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const steps = useSteps(STEPS.length)
  const commission = useCommissionNode()
  const cr = g.realmById(f.realm)
  const set = (k: keyof typeof f) => (v: string) => {
    setF((s) => ({ ...s, [k]: v }))
    setProblem(null)
    setError("")
  }

  function identityProblem(): FieldProblem | null {
    const name = f.name.trim()
    if (!name) return { field: "o-name", message: "Enter a name for the observer." }
    if (!NAME.test(name)) return { field: "o-name", message: "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)." }
    const taken = g.nodes.some((n) => n.realm === f.realm && n.status === "active" && n.name.toLowerCase() === name.toLowerCase())
    if (taken) return { field: "o-name", message: `An active node named ${name} already exists in this realm.` }
    return null
  }

  async function submit() {
    if (g.signerDown) return setError(SIGNER_DOWN)
    const idProblem = identityProblem()
    if (idProblem) {
      steps.go(1)
      return setProblem(idProblem)
    }
    const asked = g.state.modal
    try {
      const res = await commission.mutateAsync({
        realmId: f.realm,
        body: { name: f.name.trim(), description: f.desc.trim() || undefined, observer: true, flows: true },
      })
      // As Protect's dialog hands over: only to the dialog that asked, if it is still open.
      if (g.replaceModalIf(asked, { kind: "manifest", nodeId: res.node.id, reissue: false, manifest: res.manifest })) g.closeNode()
      else g.flash(`${res.node.name} commissioned. Download its manifest from the node details.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Commission observer"
      description="Signs an identity for a machine that only observes its traffic, delivered as one manifest file."
      steps={STEPS}
      flow={steps}
      check={(at) => (at === 1 ? identityProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Commission and sign"
      pendingLabel="Signing…"
      pending={commission.isPending}
      blocked={g.signerDown ? SIGNER_DOWN : undefined}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <ChoiceList
          name="o-realm"
          legend="Realm"
          info={{ label: "About realms", text: "Its flow records, and the PQC inventory they make, are read in this realm." }}
          value={f.realm}
          onChange={set("realm")}
          choices={realms.map((r) => {
            const days = daysLeft(r.notAfter)
            const count = g.nodeCount(r.id)
            return {
              value: r.id,
              title: g.realmLabel(r),
              detail: (
                <span className="font-mono">
                  {count} {count === 1 ? "node" : "nodes"}
                </span>
              ),
              aside: (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <StatusDot tone={timeLeftTone(days)} className="size-2" />
                  Delegation {days < 0 ? "expired" : `${days} d`}
                </span>
              ),
            }
          })}
        />
      )}
      {steps.at === 1 && (
        <FieldGroup>
          <FormField id="o-name" label="Name" hint="Letters, numbers, spaces, - and _. Up to 64." problem={problemOf(problem, "o-name")}>
            {(aria) => (
              <Input {...aria} value={f.name} onChange={(e) => set("name")(e.target.value)} placeholder="scan-02" autoComplete="off" autoFocus />
            )}
          </FormField>
          <FormField id="o-desc" label="Description" optional>
            {(aria) => (
              <Input
                {...aria}
                value={f.desc}
                onChange={(e) => set("desc")(e.target.value)}
                placeholder="Where it sits and what it sees"
                autoComplete="off"
              />
            )}
          </FormField>
        </FieldGroup>
      )}
      {steps.at === 2 && (
        <StepsReview
          label="What will be signed"
          onEdit={(i) => steps.go(i)}
          rows={[
            ["Realm", cr ? g.realmLabel(cr) : "—", 0],
            ["Name", f.name.trim(), 1],
            ["Runs as", "Observer only", 1],
            ["Description", f.desc.trim() || "—", 1],
          ]}
        >
          <div className="flex gap-2.5 bg-muted px-3 py-2.5 text-xs/relaxed">
            <ScanEyeIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>It joins no overlay and carries no traffic: it records which services its host reaches, never their content.</span>
          </div>
          <div className="flex gap-2.5 bg-muted px-3 py-2.5 text-xs/relaxed">
            <KeyRoundIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>The manifest contains the observer’s secret. It is shown once after signing; later downloads are logged.</span>
          </div>
        </StepsReview>
      )}
    </StepsForm>
  )
}
