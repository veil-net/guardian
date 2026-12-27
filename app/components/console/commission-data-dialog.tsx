"use client"

import * as React from "react"
import { DatabaseIcon, KeyRoundIcon } from "lucide-react"

import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { COMMISSION_NAME, CommissionRealmStep, storageFieldsProblem } from "@/components/console/commission-shared"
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

type DataOverlay = Extract<Overlay, { kind: "commission-data" }>

const STEPS: Step[] = [
  { id: "realm", label: "Realm" },
  { id: "identity", label: "Identity" },
  { id: "storage", label: "Storage" },
  { id: "review", label: "Review" },
]

/**
 * Self-sufficient commissioning dialog under Data: commissions a PQC RAID
 * storage node (`dataNode: true`) with optional failure-domain zone and
 * display-only S3 endpoint hint.
 */
export function CommissionDataNodeDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown, forget] = useLatest(modal?.kind === "commission-data" ? modal : null)
  return (
    <Dialog
      open={modal?.kind === "commission-data"}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <DialogContent className={stepsDialog}>
        {shown && <DataNodeForm key={shown.realmId} overlay={shown} />}
      </DialogContent>
    </Dialog>
  )
}

function DataNodeForm({ overlay }: { overlay: DataOverlay }) {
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
    zone: "",
    s3: "",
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
    if (!cr) return { field: "dn-name", message: "No realm available for commissioning." }
    const name = f.name.trim()
    if (!name) return { field: "dn-name", message: "Enter a name for the storage node." }
    if (!COMMISSION_NAME.test(name)) return { field: "dn-name", message: "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)." }
    const taken = g.nodes.some((n) => n.realm === cr.id && n.status === "active" && n.name.toLowerCase() === name.toLowerCase())
    if (taken) return { field: "dn-name", message: `An active node named ${name} already exists in this realm.` }
    if (genesis && !f.pub.trim()) return { field: "dn-pub", message: "Enter the public address this genesis node will listen on." }
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return { field: "dn-taints", message: bad }
    }
    return null
  }

  function storageProblem(): FieldProblem | null {
    return storageFieldsProblem(f.zone, f.s3, { zone: "dn-zone", s3: "dn-s3" })
  }

  async function submit() {
    if (!cr) return setError("No realm available for commissioning.")
    if (g.signerDown) return setError(SIGNER_DOWN)
    const idProblem = identityProblem()
    if (idProblem) {
      steps.go(1)
      return setProblem(idProblem)
    }
    const stProblem = storageProblem()
    if (stProblem) {
      steps.go(2)
      return setProblem(stProblem)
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
          dataNode: true,
          ...(f.zone.trim() ? { dataZone: f.zone.trim() } : {}),
          ...(f.s3.trim() ? { dataS3Endpoint: f.s3.trim() } : {}),
        },
      })
      if (g.replaceModalIf(asked, { kind: "manifest", nodeId: res.node.id, reissue: false, manifest: res.manifest })) g.closeNode()
      else g.flash(`${res.node.name} commissioned as a storage node. Download its manifest from node details.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Commission storage node"
      description="Signs a PQC RAID storage node identity for erasure-coded, encrypted object storage."
      steps={STEPS}
      flow={steps}
      check={(at) => (at === 1 ? identityProblem() : at === 2 ? storageProblem() : null)}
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
          name="dn-realm"
          realms={realms}
          value={f.realm}
          onChange={set("realm")}
          label={g.realmLabel}
          info={{
            label: "About storage realms",
            text: "Storage nodes store encrypted shards only for buckets registered in their realm.",
          }}
        />
      )}

      {steps.at === 1 && (
        <FieldGroup>
          <FormField
            id="dn-name"
            label="Node name"
            hint="Letters, numbers, spaces, - and _. Up to 64."
            problem={problemOf(problem, "dn-name")}
          >
            {(aria) => (
              <Input
                {...aria}
                value={f.name}
                onChange={(e) => set("name")(e.target.value)}
                placeholder="store-rack-a1"
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          {genesis ? (
            <FormField
              id="dn-pub"
              label="Public address"
              hint="host:port, reachable over UDP."
              problem={problemOf(problem, "dn-pub")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={f.pub}
                  onChange={(e) => set("pub")(e.target.value)}
                  placeholder="store-1.example.gov:4700"
                />
              )}
            </FormField>
          ) : (
            <FormField
              id="dn-taints"
              label="Compartments"
              hint={`Comma-separated. Defaults to ${cr?.name ?? "realm name"}.`}
              problem={problemOf(problem, "dn-taints")}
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
            <FieldLabel htmlFor="dn-desc">
              Description <span className="font-normal text-muted-foreground">optional</span>
            </FieldLabel>
            <Input
              id="dn-desc"
              value={f.desc}
              onChange={(e) => set("desc")(e.target.value)}
              placeholder="NVMe array location and rack owner"
            />
          </Field>
        </FieldGroup>
      )}

      {steps.at === 2 && (
        <FieldGroup>
          <div className="flex gap-2.5 border bg-muted/30 px-3 py-3 text-xs/relaxed">
            <DatabaseIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary dark:text-sidebar-primary" />
            <span>
              S3 credentials remain exclusively on the node host. Guardian stores only failure-domain labels and an
              optional display endpoint hint.
            </span>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField
              id="dn-zone"
              label="Site / zone"
              optional
              hint="Failure-domain label (max 64 bytes)."
              problem={problemOf(problem, "dn-zone")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={f.zone}
                  onChange={(e) => set("zone")(e.target.value)}
                  placeholder="hq-rack-a"
                />
              )}
            </FormField>
            <FormField
              id="dn-s3"
              label="S3 endpoint hint"
              optional
              hint="overlay:<port> or <ip>:<port>. Never credentials."
              problem={problemOf(problem, "dn-s3")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={f.s3}
                  onChange={(e) => set("s3")(e.target.value)}
                  placeholder="overlay:9000"
                />
              )}
            </FormField>
          </div>
          <Field orientation="horizontal">
            <Checkbox id="dn-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
            <FieldContent>
              <LabelWithInfo
                htmlFor="dn-flows"
                infoLabel="About telemetry export"
                info="Exports storage metrics, shard health, and flow metadata over OTLP."
              >
                Export telemetry and flow records
              </LabelWithInfo>
              <FieldDescription>Enables capacity, stream, and repair reporting in Data.</FieldDescription>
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
            ["Purpose", "PQC RAID storage node", 2],
            ...(genesis
              ? ([["Public address", f.pub.trim(), 1]] as [string, string, number][])
              : ([
                  ["Overlay address", `${nextAddr} · lowest free`, 0],
                  ["Compartments", splitList(f.taints).join(", ") || "Generated by conflux", 1],
                ] as [string, string, number][])),
            ["Zone", f.zone.trim() || "Unassigned", 2],
            ["S3 hint", f.s3.trim() || "—", 2],
            ["Telemetry", flows ? "On · OTLP export enabled" : "Off", 2],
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
