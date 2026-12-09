"use client"

/**
 * A signed evidence pack, in steps (rule 8): which frameworks, over which
 * period and realms, each problem said under its field, then everything that
 * goes in by how far it reaches, what cannot be made and how to verify it,
 * once more before the browser follows the pack's link. A pack is a link,
 * never a fetch: it is built as it downloads, and the record lists it.
 *
 * And rotating the keys packs are signed with, an admin's, confirmed with what
 * it does, in order.
 */
import * as React from "react"
import { ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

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
import { Input } from "@/components/ui/input"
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
  type Reach,
} from "@/components/console/audit/vocabulary"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { StatusDot } from "@/components/console/primitives"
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
import { plural } from "@/lib/guardian/format"
import type { Overlay } from "@/stores/ui"

type PackOverlay = Extract<Overlay, { kind: "evidence-pack" }>

const PACK_STEPS: Step[] = [
  { id: "frameworks", label: "Frameworks" },
  { id: "scope", label: "Period and realms" },
  { id: "review", label: "Review" },
]

/** The fields a step's problem belongs to, by id. */
const FIELD = { frameworks: "pack-frameworks", to: "pack-to", realms: "pack-realms" } as const

export function EvidencePackDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "evidence-pack" ? modal : null
  const [shown, forget] = useLatest(mine)
  const key = shown ? `${(shown.frameworks ?? []).join(",")}|${shown.from ?? ""}|${shown.to ?? ""}|${(shown.realms ?? []).join(",")}` : ""
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className={stepsDialog}>{shown && <PackForm key={key} overlay={shown} />}</DialogContent>
    </Dialog>
  )
}

/** Whether a closed review falls in the period: the access-review item is the latest one closed in it. */
const closedIn = (r: ApiReview, from?: string, to?: string) =>
  r.status === "closed" && !!r.closedAt && (!from || r.closedAt >= from) && (!to || r.closedAt < to)

/** The reaches a pack's contents are grouped by, in the order a reader takes them. */
const REACH_ORDER: Reach[] = ["period", "build", "inventory-window", "latest-probe"]

/** A link-styled button inside a step: Select all, Clear. */
const quiet = "cursor-pointer text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"

function PackForm({ overlay }: { overlay: PackOverlay }) {
  const g = useConsole()
  const steps = useSteps(PACK_STEPS.length)
  const catalogue = useAuditCatalogue(g.can.audit)
  const items = useEvidenceItems(g.can.audit)
  const reviews = useReviews(g.can.audit)
  const keys = useSigningKeys(g.can.audit)
  const follow = useFollowPack()
  const known = catalogue.data?.frameworks.map((f) => f.id) ?? [...FRAMEWORK_IDS]
  const realmIds = g.realms.map((r) => r.id)
  const [frameworks, setFrameworks] = React.useState<string[]>(overlay.frameworks?.length ? overlay.frameworks : known)
  const [from, setFrom] = React.useState(overlay.from ?? "")
  const [to, setTo] = React.useState(overlay.to ?? "")
  // Every realm, unless the page that opened it named some.
  const [realms, setRealms] = React.useState<string[]>(
    overlay.realms?.filter((r) => r !== ALL_REALMS).length ? overlay.realms.filter((r) => r !== ALL_REALMS) : realmIds
  )
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  const everyRealm = realmIds.every((r) => realms.includes(r))
  const realmName = (id: string) => g.realms.find((r) => r.id === id)?.name ?? id
  const period = { from: dayStart(from), to: dayAfter(to) }
  const href = packHref({
    ...(period.from ? { from: period.from } : {}),
    ...(period.to ? { to: period.to } : {}),
    // Every framework is the API's default too, but a pack names what it was asked for.
    frameworks,
    ...(everyRealm ? {} : { realms: realmIds.filter((r) => realms.includes(r)) }),
  })
  const goingIn = packItems(catalogue.data, frameworks)
  const unmade = goingIn.filter((e) => items.data?.[e.id]?.available === false)
  const noReview =
    goingIn.some((e) => e.id === "access-review") && reviews.data && !Object.values(reviews.data).some((r) => closedIn(r, period.from, period.to))
  const signers = Object.values(keys.data ?? {}).filter((k) => !k.retiredAt)
  const signed = signers.length ? signers.map((k) => k.algorithm).join(" and ") : "the active keys"

  function check(at: number): FieldProblem | null {
    if (at === 0 && !frameworks.length) return { field: FIELD.frameworks, message: "Select at least one framework." }
    if (at === 1 && from && to && from > to) return { field: FIELD.to, message: "The end date is before the start date." }
    if (at === 1 && !realms.length) return { field: FIELD.realms, message: "Select at least one realm." }
    return null
  }
  const change = () => {
    setProblem(null)
    setError("")
  }

  return (
    <StepsForm
      title="Build evidence pack"
      description="A signed archive of evidence files, each with its SHA-256 digest and source."
      steps={PACK_STEPS}
      flow={steps}
      check={check}
      onSubmit={() => {
        const wrong = check(0) ?? check(1)
        if (wrong) {
          setProblem(wrong)
          steps.go(wrong.field === FIELD.frameworks ? 0 : 1)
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
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={problemOf(problem, FIELD.frameworks) ? `${FIELD.frameworks}-problem` : undefined}>
          <legend className="mb-2 flex w-full flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="text-sm font-semibold">Frameworks</span>
            <InfoTip label="About frameworks">
              The pack includes every evidence item mapped to the selected frameworks, the known gaps, and guardian&apos;s mapping
              for those frameworks.
            </InfoTip>
            <span className="text-xs text-muted-foreground tabular-nums">
              {frameworks.length} of {known.length} selected
            </span>
            <span className="ml-auto flex gap-3">
              <button type="button" className={quiet} onClick={() => (setFrameworks(known), change())}>
                Select all
              </button>
              <button type="button" className={quiet} onClick={() => setFrameworks([])}>
                Clear
              </button>
            </span>
          </legend>
          <div id={FIELD.frameworks} className="divide-y border">
            {(catalogue.data?.frameworks ?? []).map((f) => (
              <label key={f.id} htmlFor={`pack-${f.id}`} className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-muted/50">
                <Checkbox
                  id={`pack-${f.id}`}
                  className="mt-0.5"
                  checked={frameworks.includes(f.id)}
                  onCheckedChange={(v) => {
                    setFrameworks((now) => (v === true ? known.filter((x) => x === f.id || now.includes(x)) : now.filter((x) => x !== f.id)))
                    change()
                  }}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm font-medium">{frameworkWord(f.id)}</span>
                  <span className="text-xs text-muted-foreground">{f.edition}</span>
                </span>
                <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{plural(f.controls.length, "requirement")}</span>
              </label>
            ))}
          </div>
          {problemOf(problem, FIELD.frameworks) && <ProblemText id={`${FIELD.frameworks}-problem`}>{problemOf(problem, FIELD.frameworks)}</ProblemText>}
        </fieldset>
      )}

      {steps.at === 1 && (
        <>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 flex items-center gap-1.5">
              <span className="text-sm font-semibold">Period</span>
              <InfoTip label="About the period">
                Logs include every record in the period. Snapshots reflect the state at build time; the cryptographic inventory
                covers the last 90 days observed.
              </InfoTip>
            </legend>
            <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2">
              <FormField id="pack-from" label="From" hint="Empty: from the first record">
                {(aria) => <Input {...aria} type="date" value={from} onChange={(e) => (setFrom(e.target.value), change())} />}
              </FormField>
              <FormField id={FIELD.to} label="To" hint="Last day included; empty: up to now" problem={problemOf(problem, FIELD.to)}>
                {(aria) => <Input {...aria} type="date" value={to} onChange={(e) => (setTo(e.target.value), change())} />}
              </FormField>
            </div>
          </fieldset>
          <fieldset
            className="flex min-w-0 flex-col gap-2"
            aria-describedby={problemOf(problem, FIELD.realms) ? `${FIELD.realms}-problem` : `${FIELD.realms}-hint`}
          >
            <legend className="mb-2 flex w-full flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-semibold">Realms</span>
              <span id={`${FIELD.realms}-hint`} className="text-xs text-muted-foreground">
                Applies to per-realm items: nodes, blocks and the CBOM
              </span>
              <button type="button" className={cn(quiet, "ml-auto")} onClick={() => (setRealms(realmIds), change())}>
                Select all
              </button>
            </legend>
            <div id={FIELD.realms} className="divide-y border">
              {g.realms.map((r) => (
                <label key={r.id} htmlFor={`pack-realm-${r.id}`} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/50">
                  <Checkbox
                    id={`pack-realm-${r.id}`}
                    checked={realms.includes(r.id)}
                    onCheckedChange={(v) => {
                      setRealms((now) => (v === true ? realmIds.filter((x) => x === r.id || now.includes(x)) : now.filter((x) => x !== r.id)))
                      change()
                    }}
                  />
                  <span className="min-w-0 flex-1 font-mono text-sm font-medium">{r.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{r.cidr}</span>
                </label>
              ))}
            </div>
            {problemOf(problem, FIELD.realms) && <ProblemText id={`${FIELD.realms}-problem`}>{problemOf(problem, FIELD.realms)}</ProblemText>}
          </fieldset>
        </>
      )}

      {steps.at === 2 && (
        <StepsReview
          label="Pack scope"
          onEdit={(i) => {
            change()
            steps.go(i)
          }}
          rows={[
            ["Frameworks", frameworksWords(frameworks), 0],
            ["Period", periodWords(period), 1],
            ["Realms", everyRealm ? "All realms" : realmIds.filter((r) => realms.includes(r)).map(realmName).join(", "), 1],
          ]}
        >
          <section aria-labelledby="pack-in" className="flex flex-col gap-2.5">
            <h3 id="pack-in" className="text-sm font-semibold">
              Contents <span className="font-normal text-muted-foreground tabular-nums">· {plural(goingIn.length, "evidence item")}</span>
            </h3>
            <ul aria-label="Pack contents" className="flex flex-col gap-2">
              {REACH_ORDER.map((reach) => {
                const these = goingIn.filter((e) => reachOf(e) === reach)
                if (!these.length) return null
                return (
                  <li key={reach} className="grid grid-cols-1 gap-x-3 gap-y-0.5 sm:grid-cols-[11.5rem_minmax(0,1fr)] sm:items-baseline">
                    <span className="text-xs font-medium text-foreground/60 tabular-nums">
                      {REACH_WORD[reach]} · {these.length}
                    </span>
                    <span className="text-xs/relaxed">{these.map((e) => e.name).join(", ")}</span>
                  </li>
                )
              })}
            </ul>
            <p className="text-xs text-muted-foreground">
              Also in the archive: <span className="font-mono">catalogue.json</span> (guardian&apos;s mapping for these frameworks),{" "}
              <span className="font-mono">manifest.json</span>, its signatures, the public keys, <span className="font-mono">SHA256SUMS</span> and{" "}
              <span className="font-mono">VERIFY.txt</span>.
            </p>
          </section>
          {(unmade.length > 0 || noReview) && (
            <div role="note" aria-label="Unavailable items" className="flex gap-2.5 bg-foreground/24 px-3 py-2.5 text-xs dark:bg-foreground/16">
              <StatusDot tone="default" className="mt-1 size-2" />
              <span className="flex flex-col gap-1">
                {unmade.map((e) => (
                  <span key={e.id}>
                    <b className="font-semibold">{e.name}:</b> not available in this version of guardian.
                  </span>
                ))}
                {noReview && (
                  <span>
                    <b className="font-semibold">Access review:</b> no review was closed in the period. The manifest records this.
                  </span>
                )}
              </span>
            </div>
          )}
          <section aria-labelledby="pack-sig" className="flex flex-col gap-2 bg-muted px-3.5 py-3">
            <h3 id="pack-sig" className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheckIcon aria-hidden className="size-4" />
              Signed with {signed}
            </h3>
            <p className="text-xs text-foreground/60">
              <span className="font-mono">manifest.json</span> lists every file&apos;s SHA-256 digest; every active signing key signs it. To
              verify the pack:
            </p>
            <ol className="flex list-decimal flex-col gap-0.5 pl-4.5 text-xs/relaxed">
              <li>
                Compare each key in <span className="font-mono">keys/</span> with the fingerprints under Signing keys on Evidence, read with
                your own account.
              </li>
              <li>
                Check each signature over <span className="font-mono">manifest.json</span>; <span className="font-mono">VERIFY.txt</span> lists
                the OpenSSL commands.
              </li>
              <li>
                Run <span className="font-mono">sha256sum -c SHA256SUMS</span> to check every file.
              </li>
            </ol>
          </section>
          <p className="text-xs text-muted-foreground">
            Evidence packs contain personal information, including accounts, roles and sign-in locations. The pack is recorded under
            Evidence packs with your account, the time and its scope.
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
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {open && <RotateForm />}
      </DialogContent>
    </Dialog>
  )
}

function RotateForm() {
  const g = useConsole()
  const rotate = useRotateSigningKeys()
  const keys = useSigningKeys(g.can.audit)
  const [error, setError] = React.useState("")
  const active = Object.values(keys.data ?? {})
    .filter((k) => !k.retiredAt)
    .map((k) => k.algorithm)
  const which = active.length ? `${active.join(" and ")} ` : ""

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
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Rotate signing keys?</DialogTitle>
        <DialogDescription>New packs are signed with new keys. Auditors need the new fingerprints to verify them.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: `The active ${which}keys are retired, and new keys of each algorithm are created.` },
              { key: "kept", when: "Kept", what: "Retired keys remain listed, so existing packs can still be verified." },
              { key: "undo", when: "Undo", what: "A retired key cannot be made active again." },
            ]}
          />
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={rotate.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {rotate.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {rotate.isPending ? "Rotating…" : "Rotate keys"}
        </Button>
      </DialogFooter>
    </form>
  )
}
