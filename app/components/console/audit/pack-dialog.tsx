"use client"

/**
 * A signed evidence pack, in steps (rule 8): which frameworks, over which
 * period and realms, then everything that goes in and what cannot be made,
 * once more before the browser follows the pack's link. A pack is a link,
 * never a fetch: it is built as it downloads, and the record lists it.
 *
 * And rotating the keys packs are signed with, an admin's, confirmed with what
 * it does.
 */
import * as React from "react"
import { TriangleAlertIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import {
  dayAfter,
  dayStart,
  FRAMEWORK_IDS,
  frameworksWords,
  frameworkWord,
  periodWords,
  packItems,
  REACH_WORD,
  reachOf,
} from "@/components/console/audit/vocabulary"
import { InfoTip, LabelWithInfo } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { Note } from "@/components/console/primitives"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import {
  packHref,
  useAuditCatalogue,
  useEvidenceItems,
  useFollowPack,
  useReviews,
  useRotateSigningKeys,
  useSigningKeys,
} from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import type { ApiReview } from "@/lib/guardian/api-types"
import type { Overlay } from "@/stores/ui"

type PackOverlay = Extract<Overlay, { kind: "evidence-pack" }>

/** The first step's problem, which sends the review back to that step. */
const SELECT_FRAMEWORK = "Select at least one framework."

const PACK_STEPS: Step[] = [
  { id: "frameworks", label: "Frameworks" },
  { id: "scope", label: "Period and realms" },
  { id: "review", label: "Review" },
]

export function EvidencePackDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "evidence-pack" ? modal : null
  const [shown] = useLatest(mine)
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className={stepsDialog}>{shown && <PackForm overlay={shown} />}</DialogContent>
    </Dialog>
  )
}

/** Whether a closed review falls in the period: the access-review item is the latest one closed in it. */
const closedIn = (r: ApiReview, from?: string, to?: string) =>
  r.status === "closed" && !!r.closedAt && (!from || r.closedAt >= from) && (!to || r.closedAt < to)

function PackForm({ overlay }: { overlay: PackOverlay }) {
  const g = useConsole()
  const steps = useSteps(PACK_STEPS.length)
  const catalogue = useAuditCatalogue(g.can.audit)
  const items = useEvidenceItems(g.can.audit)
  const reviews = useReviews(g.can.audit)
  const keys = useSigningKeys(g.can.audit)
  const follow = useFollowPack()
  const known = catalogue.data?.frameworks.map((f) => f.id) ?? [...FRAMEWORK_IDS]
  const [frameworks, setFrameworks] = React.useState<string[]>(overlay.frameworks?.length ? overlay.frameworks : known)
  const [from, setFrom] = React.useState(overlay.from ?? "")
  const [to, setTo] = React.useState(overlay.to ?? "")
  const [realm, setRealm] = React.useState(overlay.realm && overlay.realm !== ALL_REALMS ? overlay.realm : ALL_REALMS)
  const [error, setError] = React.useState("")

  const realmName = (id: string) => {
    const r = g.realmById(id)
    return r ? g.realmLabel(r) : id
  }
  const period = { from: dayStart(from), to: dayAfter(to) }
  const href = packHref({
    ...(period.from ? { from: period.from } : {}),
    ...(period.to ? { to: period.to } : {}),
    // Every framework is the API's default too, but a pack names what it was asked for.
    frameworks,
    ...(realm !== ALL_REALMS ? { realms: [realm] } : {}),
  })
  const goingIn = packItems(catalogue.data, frameworks)
  const unmade = goingIn.filter((e) => items.data?.[e.id]?.available === false)
  const noReview =
    goingIn.some((e) => e.id === "access-review") && reviews.data && !Object.values(reviews.data).some((r) => closedIn(r, period.from, period.to))
  const signers = Object.values(keys.data ?? {}).filter((k) => !k.retiredAt)

  function problem(at: number): string | null {
    if (at === 0 && !frameworks.length) return SELECT_FRAMEWORK
    if (at === 1 && from && to && from > to) return "The end date is before the start date."
    return null
  }

  return (
    <StepsForm
      title="Build evidence pack"
      description="A signed archive of evidence files, each with its SHA-256 digest and source."
      steps={PACK_STEPS}
      flow={steps}
      check={problem}
      onSubmit={() => {
        const wrong = problem(0) ?? problem(1)
        if (wrong) {
          setError(wrong)
          steps.go(wrong === SELECT_FRAMEWORK ? 0 : 1)
          return false
        }
        const asked = g.state.modal
        follow()
        g.flash("Building evidence pack. The download starts automatically and the pack is listed under Evidence packs.")
        // After the browser has followed the link: closing first would take the link away under it.
        setTimeout(() => g.closeModalIf(asked), 0)
      }}
      submitHref={href}
      submitLabel="Build and download pack"
      pendingLabel="Building…"
      pending={false}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <FieldSet>
          <FieldLegend variant="label" className="flex items-center gap-1.5">
            Frameworks
            <InfoTip label="About frameworks">
              The pack includes every evidence item mapped to the selected frameworks, the known gaps, and guardian&apos;s
              mapping for those frameworks.
            </InfoTip>
          </FieldLegend>
          <FieldGroup className="gap-3">
            {(catalogue.data?.frameworks ?? []).map((f) => (
              <Field key={f.id} orientation="horizontal">
                <Checkbox
                  id={`pack-${f.id}`}
                  checked={frameworks.includes(f.id)}
                  onCheckedChange={(v) => {
                    setFrameworks((now) => (v === true ? known.filter((x) => x === f.id || now.includes(x)) : now.filter((x) => x !== f.id)))
                    setError("")
                  }}
                />
                <FieldContent>
                  <FieldLabel htmlFor={`pack-${f.id}`}>{frameworkWord(f.id)}</FieldLabel>
                  <FieldDescription>
                    {f.edition} · {f.controls.length} requirements
                  </FieldDescription>
                </FieldContent>
              </Field>
            ))}
          </FieldGroup>
        </FieldSet>
      )}

      {steps.at === 1 && (
        <FieldGroup>
          <Field>
            <LabelWithInfo
              htmlFor="pack-from"
              infoLabel="About the period"
              info="Logs include every record in the period. Snapshots reflect the state at build time; the cryptographic inventory covers the last 90 days observed."
            >
              From
            </LabelWithInfo>
            <Input id="pack-from" type="date" value={from} onChange={(e) => {
                setFrom(e.target.value)
                setError("")
              }} />
            <FieldDescription>Leave empty to start from the first record</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="pack-to">To</FieldLabel>
            <Input id="pack-to" type="date" value={to} onChange={(e) => {
                setTo(e.target.value)
                setError("")
              }} />
            <FieldDescription>Last day included; leave empty for up to now</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="pack-realm">Realms</FieldLabel>
            <NativeSelect id="pack-realm" className="w-full" value={realm} onChange={(e) => setRealm(e.target.value)}>
              <NativeSelectOption value={ALL_REALMS}>All realms</NativeSelectOption>
              {g.realms.map((r) => (
                <NativeSelectOption key={r.id} value={r.id}>
                  {g.realmLabel(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>Applies to per-realm items: nodes, blocks and the CBOM</FieldDescription>
          </Field>
        </FieldGroup>
      )}

      {steps.at === 2 && (
        <StepsReview
          label="Pack scope"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Frameworks", frameworksWords(frameworks), 0],
            ["Period", periodWords(period), 1],
            ["Realms", realm === ALL_REALMS ? "All realms" : realmName(realm), 1],
          ]}
        >
          <section aria-labelledby="pack-in" className="flex flex-col gap-1.5">
            <h3 id="pack-in" className="text-xs font-medium text-muted-foreground">
              Contents · {goingIn.length} items
            </h3>
            <ul aria-label="Pack contents" className="flex flex-col divide-y border text-xs">
              {goingIn.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 py-1.5">
                  <span className="font-medium">{e.name}</span>
                  <span className="text-muted-foreground">{REACH_WORD[reachOf(e)]}</span>
                </li>
              ))}
              <li className="px-3 py-1.5 text-muted-foreground">
                Also included: guardian&apos;s mapping, a manifest of every file&apos;s SHA-256 digest, and its signatures:{" "}
                {signers.length ? signers.map((k) => k.algorithm).join(" and ") : "the active keys"}.
              </li>
            </ul>
          </section>
          {(unmade.length > 0 || noReview) && (
            <Note role="note" aria-label="Unavailable items" className="flex gap-2 text-foreground">
              <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
              <span className="flex flex-col gap-1">
                <b className="font-semibold">Unavailable items</b>
                {unmade.map((e) => (
                  <span key={e.id}>{e.name}: not available in this version of guardian.</span>
                ))}
                {noReview && <span>Access review: no review was closed in the period. The manifest records this.</span>}
              </span>
            </Note>
          )}
          <p className="text-xs text-muted-foreground">
            Evidence packs contain personal information, including accounts, roles and sign-in locations. Handle them as you
            handle other audit evidence.
          </p>
        </StepsReview>
      )}
    </StepsForm>
  )
}

/** Retiring the keys in use for new ones, an admin's: a retired key stays listed, so earlier packs still check. */
export function RotateKeysDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "rotate-keys"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-md">{open && <RotateForm />}</DialogContent>
    </Dialog>
  )
}

function RotateForm() {
  const g = useConsole()
  const rotate = useRotateSigningKeys()
  const [error, setError] = React.useState("")

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    setError("")
    try {
      const made = await rotate.mutateAsync()
      g.closeModalIf(asked)
      g.flash(`Signing keys rotated: new ${made.map((k) => k.algorithm).join(" and ")} keys created. Previous keys are retired and remain listed.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Rotate signing keys?</DialogTitle>
        <DialogDescription>
          The active keys are retired and new keys are created. New packs are signed with the new keys. Retired keys remain
          listed, so existing packs can still be verified. Auditors need the new fingerprints to verify new packs.
        </DialogDescription>
      </DialogHeader>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={rotate.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {rotate.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {rotate.isPending ? "Rotating…" : "Rotate keys"}
        </Button>
      </DialogFooter>
    </form>
  )
}
