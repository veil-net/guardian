"use client"

import * as React from "react"
import { KeyRoundIcon, ShieldAlertIcon } from "lucide-react"

import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { COMMISSION_NAME, CommissionRealmStep } from "@/components/console/commission-shared"
import { FormField, problemOf, type FieldProblem } from "@/components/console/form-field"
import { LabelWithInfo } from "@/components/console/info-tip"
import { SIGNER_DOWN } from "@/components/console/protect/vocabulary"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { lowestFree } from "@/lib/guardian/address"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import type { Overlay } from "@/stores/ui"

type DefenceOverlay = Extract<Overlay, { kind: "commission-defence" }>

const STEPS: Step[] = [
  { id: "realm", label: "Realm" },
  { id: "identity", label: "Identity" },
  { id: "options", label: "Telemetry" },
  { id: "review", label: "Review" },
]

/**
 * Self-sufficient commissioning dialog under Defence: commissions a member or
 * genesis node with active host-defence enabled (`defense: true`) so operators
 * never need to leave Defence to deploy a sensor.
 */
export function CommissionDefenceDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown, forget] = useLatest(modal?.kind === "commission-defence" ? modal : null)
  return (
    <Dialog
      open={modal?.kind === "commission-defence"}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <DialogContent className={stepsDialog}>
        {shown && <DefenceNodeForm key={shown.realmId} overlay={shown} />}
      </DialogContent>
    </Dialog>
  )
}

function DefenceNodeForm({ overlay }: { overlay: DefenceOverlay }) {
  const g = useConsole()
  const realms = g.realms.filter((r) => g.canOperateRealm(r.id))
  const defaultRealm =
    realms.find((r) => r.id === overlay.realmId)?.id ??
    realms.find((r) => r.depth > 0)?.id ??
    realms[0]?.id ??
    ""
  const offered = (realmId: string) => {
    const r = g.realmById(realmId)
    return r && r.depth > 0 ? r.name : ""
  }

  const [ownTaints, setOwnTaints] = React.useState(false)
  const [f, setF] = React.useState({
    realm: defaultRealm,
    name: "",
    pub: "",
    taints: offered(defaultRealm),
    desc: "",
  })
  const [flows, setFlows] = React.useState(true)
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const steps = useSteps(STEPS.length)
  const commission = useCommissionNode()

  const cr = g.realms.find((r) => r.id === f.realm) ?? realms[0]
  const genesis = cr?.depth === 0
  const nextAddr = cr
    ? (lowestFree(
        cr.cidr,
        g.nodes.filter((n) => n.realm === cr.id && n.status === "active" && n.address).map((n) => n.address!)
      ) ?? "none free")
    : "—"

  const set = (k: keyof typeof f) => (v: string) => {
    if (k === "taints") setOwnTaints(true)
    setF((s) => ({ ...s, [k]: v, ...(k === "realm" && !ownTaints ? { taints: offered(v) } : {}) }))
    setProblem(null)
    setError("")
  }

  function identityProblem(): FieldProblem | null {
    if (!cr) return { field: "d-name", message: "No realm available for commissioning." }
    const name = f.name.trim()
    if (!name) return { field: "d-name", message: "Enter a name for the defence node." }
    if (!COMMISSION_NAME.test(name)) return { field: "d-name", message: "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)." }
    const taken = g.nodes.some((n) => n.realm === cr.id && n.status === "active" && n.name.toLowerCase() === name.toLowerCase())
    if (taken) return { field: "d-name", message: `An active node named ${name} already exists in this realm.` }
    if (genesis && !f.pub.trim()) return { field: "d-pub", message: "Enter the public address this genesis node will listen on." }
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return { field: "d-taints", message: bad }
    }
    return null
  }

  async function submit() {
    if (!cr) return setError("No realm available for commissioning.")
    if (g.signerDown) return setError(SIGNER_DOWN)
    const idProblem = identityProblem()
    if (idProblem) {
      steps.go(1)
      return setProblem(idProblem)
    }
    const taints = splitList(f.taints)
    const asked = g.state.modal
    try {
      const res = await commission.mutateAsync({
        realmId: cr.id,
        body: {
          name: f.name.trim(),
          description: f.desc.trim() || undefined,
          publicAddr: genesis ? f.pub.trim() : undefined,
          taints: genesis || !taints.length ? undefined : taints,
          flows,
          defense: true,
        },
      })
      if (g.replaceModalIf(asked, { kind: "manifest", nodeId: res.node.id, reissue: false, manifest: res.manifest })) g.closeNode()
      else g.flash(`${res.node.name} commissioned as a defence node. Download its manifest from node details.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Commission defence node"
      description="Signs a node identity pre-configured for active deception, canary monitoring, and host-defence reporting."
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
        <CommissionRealmStep
          name="d-realm"
          realms={realms}
          value={f.realm}
          onChange={set("realm")}
          label={g.realmLabel}
          info={{
            label: "About defence realms",
            text: "Defence nodes join the realm you select so they can enforce tarpit, mirage, redirect, and canary policies scoped to that realm.",
          }}
        />
      )}

      {steps.at === 1 && (
        <FieldGroup>
          <FormField
            id="d-name"
            label="Node name"
            hint="Letters, numbers, spaces, - and _. Up to 64."
            problem={problemOf(problem, "d-name")}
          >
            {(aria) => (
              <Input
                {...aria}
                value={f.name}
                onChange={(e) => set("name")(e.target.value)}
                placeholder={genesis ? "defence-genesis-1" : "sensor-edge-01"}
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          {genesis ? (
            <FormField
              id="d-pub"
              label="Public address"
              hint="host:port, reachable over UDP."
              problem={problemOf(problem, "d-pub")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={f.pub}
                  onChange={(e) => set("pub")(e.target.value)}
                  placeholder="defence-1.example.gov:4700"
                />
              )}
            </FormField>
          ) : (
            <FormField
              id="d-taints"
              label="Compartments"
              hint={`Comma-separated. Defaults to ${cr?.name ?? "realm name"}.`}
              problem={problemOf(problem, "d-taints")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={f.taints}
                  onChange={(e) => set("taints")(e.target.value)}
                  placeholder={cr?.name}
                />
              )}
            </FormField>
          )}
          <Field>
            <FieldLabel htmlFor="d-desc">
              Description <span className="font-normal text-muted-foreground">optional</span>
            </FieldLabel>
            <Input
              id="d-desc"
              value={f.desc}
              onChange={(e) => set("desc")(e.target.value)}
              placeholder="DMZ decoy sensor or edge gateway"
            />
          </Field>
        </FieldGroup>
      )}

      {steps.at === 2 && (
        <FieldGroup>
          <div className="flex gap-2.5 border bg-muted/30 px-3 py-3 text-xs/relaxed">
            <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary dark:text-sidebar-primary" />
            <span>
              Active host-defence is enabled on this node. After enrolment, bind tarpit, mirage, canary, redirect, or
              egress-freeze protections directly from Defence.
            </span>
          </div>
          <Field orientation="horizontal">
            <Checkbox id="d-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
            <FieldContent>
              <LabelWithInfo
                htmlFor="d-flows"
                infoLabel="About flow telemetry"
                info="Streams connection metadata and defence catch events over OTLP so catches appear in Defence and the Intrusion Detection Agent can correlate them."
              >
                Export flow and catch telemetry
              </LabelWithInfo>
              <FieldDescription>Recommended so catches and alerts appear in real time.</FieldDescription>
            </FieldContent>
          </Field>
        </FieldGroup>
      )}

      {steps.at === 3 && cr && (
        <StepsReview
          label="What will be signed"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Realm", `${g.realmLabel(cr)} · ${genesis ? "Genesis" : "Member"}`, 0],
            ["Name", f.name.trim(), 1],
            ["Purpose", "Defence sensor · Active deception enabled", 2],
            ...(genesis
              ? ([["Public address", f.pub.trim(), 1]] as [string, string, number][])
              : ([
                  ["Overlay address", `${nextAddr} · lowest free`, 0],
                  ["Compartments", splitList(f.taints).join(", ") || "Generated by conflux", 1],
                ] as [string, string, number][])),
            ["Flow telemetry", flows ? "On · OTLP export enabled" : "Off", 2],
            ["Description", f.desc.trim() || "—", 1],
          ]}
        >
          <div className="flex gap-2.5 bg-muted px-3 py-2.5 text-xs/relaxed">
            <KeyRoundIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>The manifest contains the node&apos;s secret. It is shown once after signing; later downloads are logged.</span>
          </div>
        </StepsReview>
      )}
    </StepsForm>
  )
}
