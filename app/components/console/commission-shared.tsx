"use client"

import * as React from "react"
import { KeyRoundIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ChoiceList } from "@/components/console/choice-list"
import { FormField, problemOf, type FieldProblem } from "@/components/console/form-field"
import { softBadge, StatusDot } from "@/components/console/primitives"
import { SIGNER_DOWN } from "@/components/console/protect/vocabulary"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { lowestFree } from "@/lib/guardian/address"
import { daysLeft } from "@/lib/guardian/format"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import { timeLeftTone, toneBadge } from "@/lib/guardian/tone"
import type { CommissionBody } from "@/lib/guardian/api-types"
import type { OverlayRealm } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

export const COMMISSION_NAME = /^[A-Za-z0-9 _-]{1,64}$/

/** Validates optional failure-domain zone and display-only S3 endpoint hint fields for storage nodes. */
export function storageFieldsProblem(
  zoneRaw: string,
  s3Raw: string,
  ids: { zone: string; s3: string }
): FieldProblem | null {
  const zone = zoneRaw.trim()
  if (zone && (/[\x00-\x1f\x7f]/.test(zone) || new TextEncoder().encode(zone).length > 64)) {
    return { field: ids.zone, message: "Use up to 64 bytes with no control characters." }
  }
  const s3 = s3Raw.trim()
  if (s3) {
    if (
      s3.length > 128 ||
      /[\x00-\x1f\x7f\s/@?#]/.test(s3) ||
      (!/^overlay:([1-9]\d{0,4})$/i.test(s3) &&
        !/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):([1-9]\d{0,4})$/.test(s3))
    ) {
      return { field: ids.s3, message: "Use overlay:<port> or <ip>:<port> without URLs, credentials, or paths." }
    }
    const port = Number(s3.slice(s3.lastIndexOf(":") + 1))
    if (port < 1 || port > 65535) {
      return { field: ids.s3, message: "Port must be between 1 and 65535." }
    }
  }
  return null
}

/** Shared realm selection step for node commissioning dialogs. */
export function CommissionRealmStep({
  name,
  realms,
  value,
  onChange,
  label,
  info,
  note,
  showCidr = true,
  showRoleBadge = true,
  showDaysPrefix = false,
}: {
  name: string
  realms: OverlayRealm[]
  value: string
  onChange: (id: string) => void
  label: (r: OverlayRealm) => string
  info: { label: string; text: string }
  note?: string
  showCidr?: boolean
  showRoleBadge?: boolean
  showDaysPrefix?: boolean
}) {
  const g = useConsole()
  return (
    <ChoiceList
      name={name}
      legend="Realm"
      info={info}
      value={value}
      onChange={onChange}
      choices={realms.map((r) => {
        const count = g.nodeCount(r.id)
        const days = r.depth === 0 ? (g.credential.notAfter ? g.credential.days : null) : daysLeft(r.notAfter)
        return {
          value: r.id,
          title: label(r),
          detail: (
            <span className="font-mono">
              {showCidr ? `${r.cidr} · ` : ""}
              {count} {count === 1 ? "node" : "nodes"}
            </span>
          ),
          aside: showRoleBadge ? (
            <span className="flex flex-col items-end gap-1">
              <Badge
                variant={r.depth === 0 ? "secondary" : "outline"}
                className={r.depth === 0 ? softBadge : toneBadge.muted}
              >
                {r.depth === 0 ? "Genesis" : "Member"}
              </Badge>
              {days !== null && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <StatusDot tone={timeLeftTone(days)} className="size-2" />
                  {showDaysPrefix ? (r.depth === 0 ? "Credential " : "Delegation ") : ""}
                  {days < 0 ? (showDaysPrefix ? "expired" : "Expired") : `${days} d`}
                </span>
              )}
            </span>
          ) : (
            days !== null && (
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <StatusDot tone={timeLeftTone(days)} className="size-2" />
                {showDaysPrefix ? "Delegation " : ""}
                {days < 0 ? (showDaysPrefix ? "expired" : "Expired") : `${days} d`}
              </span>
            )
          ),
        }
      })}
      note={note}
    />
  )
}

export interface CommissionRoleDialogConfig {
  modalKind: "commission-defence" | "commission-data"
  idPrefix: string
  title: string
  description: string
  realmInfo: { label: string; text: string }
  nameMissing: string
  namePlaceholder: (genesis: boolean) => string
  pubPlaceholder: string
  descPlaceholder: string
  optionsStep: Step
  purposeLine: string
  flashSuffix: string
  onReset?: () => void
  extraBody?: () => Partial<CommissionBody>
  extraReviewRows?: () => [string, string, number][]
  checkExtra?: () => FieldProblem | null
  renderOptions: (ctx: { flows: boolean; setFlows: (v: boolean) => void; problem: FieldProblem | null; clearError: () => void }) => React.ReactNode
}

/** Shared 4-step commissioning dialog for purpose-scoped node dialogs (Defence, Data). */
export function CommissionRoleDialog({ config }: { config: CommissionRoleDialogConfig }) {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === config.modalKind ? modal : null
  const [shown, forget] = useLatest(mine as Extract<Overlay, { kind: "commission-defence" | "commission-data" }> | null)
  return (
    <Dialog
      open={mine !== null}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => {
        if (!open) {
          forget()
          config.onReset?.()
        }
      }}
    >
      <DialogContent className={stepsDialog}>
        {shown && <CommissionRoleForm key={shown.realmId} realmId={shown.realmId} config={config} />}
      </DialogContent>
    </Dialog>
  )
}

function CommissionRoleForm({ realmId, config }: { realmId: string; config: CommissionRoleDialogConfig }) {
  const g = useConsole()
  const realms = g.realms.filter((r) => g.canOperateRealm(r.id))
  const defaultRealm =
    realms.find((r) => r.id === realmId)?.id ??
    realms.find((r) => r.depth > 0)?.id ??
    realms[0]?.id ??
    ""
  const offered = (id: string) => {
    const r = g.realmById(id)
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
  const stepList: Step[] = [
    { id: "realm", label: "Realm" },
    { id: "identity", label: "Identity" },
    config.optionsStep,
    { id: "review", label: "Review" },
  ]
  const steps = useSteps(stepList.length)
  const commission = useCommissionNode()
  const p = config.idPrefix

  const cr = g.realms.find((r) => r.id === f.realm) ?? realms[0]
  const genesis = cr?.depth === 0
  const nextAddr = cr
    ? (lowestFree(
        cr.cidr,
        g.nodes.filter((n) => n.realm === cr.id && n.status === "active" && n.address).map((n) => n.address!)
      ) ?? "none free")
    : "—"

  const clearError = () => {
    setProblem(null)
    setError("")
  }
  const set = (k: keyof typeof f) => (v: string) => {
    if (k === "taints") setOwnTaints(true)
    setF((s) => ({ ...s, [k]: v, ...(k === "realm" && !ownTaints ? { taints: offered(v) } : {}) }))
    clearError()
  }

  function identityProblem(): FieldProblem | null {
    if (!cr) return { field: `${p}-name`, message: "No realm available for commissioning." }
    const name = f.name.trim()
    if (!name) return { field: `${p}-name`, message: config.nameMissing }
    if (!COMMISSION_NAME.test(name)) {
      return { field: `${p}-name`, message: "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)." }
    }
    const taken = g.nodes.some((n) => n.realm === cr.id && n.status === "active" && n.name.toLowerCase() === name.toLowerCase())
    if (taken) return { field: `${p}-name`, message: `An active node named ${name} already exists in this realm.` }
    if (genesis && !f.pub.trim()) return { field: `${p}-pub`, message: "Enter the public address this genesis node will listen on." }
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return { field: `${p}-taints`, message: bad }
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
    const extraProblem = config.checkExtra?.() ?? null
    if (extraProblem) {
      steps.go(2)
      return setProblem(extraProblem)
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
          ...(config.extraBody?.() ?? {}),
        },
      })
      if (g.replaceModalIf(asked, { kind: "manifest", nodeId: res.node.id, reissue: false, manifest: res.manifest })) g.closeNode()
      else g.flash(`${res.node.name} ${config.flashSuffix}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title={config.title}
      description={config.description}
      steps={stepList}
      flow={steps}
      check={(at) => (at === 1 ? identityProblem() : at === 2 ? (config.checkExtra?.() ?? null) : null)}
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
          name={`${p}-realm`}
          realms={realms}
          value={f.realm}
          onChange={set("realm")}
          label={g.realmLabel}
          info={config.realmInfo}
        />
      )}

      {steps.at === 1 && (
        <FieldGroup>
          <FormField
            id={`${p}-name`}
            label="Node name"
            hint="Letters, numbers, spaces, - and _. Up to 64."
            problem={problemOf(problem, `${p}-name`)}
          >
            {(aria) => (
              <Input
                {...aria}
                value={f.name}
                onChange={(e) => set("name")(e.target.value)}
                placeholder={config.namePlaceholder(genesis)}
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          {genesis ? (
            <FormField
              id={`${p}-pub`}
              label="Public address"
              hint="host:port, reachable over UDP."
              problem={problemOf(problem, `${p}-pub`)}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={f.pub}
                  onChange={(e) => set("pub")(e.target.value)}
                  placeholder={config.pubPlaceholder}
                />
              )}
            </FormField>
          ) : (
            <FormField
              id={`${p}-taints`}
              label="Compartments"
              hint={`Comma-separated. Defaults to ${cr?.name ?? "realm name"}.`}
              problem={problemOf(problem, `${p}-taints`)}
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
            <FieldLabel htmlFor={`${p}-desc`}>
              Description <span className="font-normal text-muted-foreground">optional</span>
            </FieldLabel>
            <Input
              id={`${p}-desc`}
              value={f.desc}
              onChange={(e) => set("desc")(e.target.value)}
              placeholder={config.descPlaceholder}
            />
          </Field>
        </FieldGroup>
      )}

      {steps.at === 2 && config.renderOptions({ flows, setFlows, problem, clearError })}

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
            ["Purpose", config.purposeLine, 2],
            ...(genesis
              ? ([["Public address", f.pub.trim(), 1]] as [string, string, number][])
              : ([
                  ["Overlay address", `${nextAddr} · lowest free`, 0],
                  ["Compartments", splitList(f.taints).join(", ") || "Generated by conflux", 1],
                ] as [string, string, number][])),
            ...(config.extraReviewRows?.() ?? []),
            ["Flow telemetry", flows ? "On · OTLP export enabled" : "Off", 2],
            ...(f.desc.trim() ? ([["Description", f.desc.trim(), 1]] as [string, string, number][]) : []),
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
