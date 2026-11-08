"use client"

/**
 * Minting, renaming and archiving an overlay realm. Only sub-realms are ever
 * minted, renamed or archived here; the guardian realm is the credential this
 * deployment was given.
 */
import * as React from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { LabelWithInfo } from "@/components/console/info-tip"
import { StatusDot } from "@/components/console/primitives"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useArchiveRealm, useMintRealm } from "@/hooks/use-realms"
import { useConsole } from "@/hooks/use-console"
import type { Overlay } from "@/stores/ui"

const REALM_NAME = /^[a-z0-9 _-]{1,64}$/

const NEW_REALM_STEPS: Step[] = [
  { id: "name", label: "Name" },
  { id: "range", label: "Range" },
  { id: "review", label: "Review" },
]

export function NewRealmDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "new-realm"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className={stepsDialog}>
        <NewRealmForm />
      </DialogContent>
    </Dialog>
  )
}

/**
 * Minting a sub-realm in three steps: what it is called, the range its nodes
 * draw addresses from, then both once more beside what minting spends.
 */
function NewRealmForm() {
  const g = useConsole()
  const router = useRouter()
  const steps = useSteps(NEW_REALM_STEPS.length)
  const [f, setF] = React.useState({ name: "", cidr: "", desc: "" })
  const [error, setError] = React.useState("")
  const mint = useMintRealm()
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value
    setF((s) => ({ ...s, [k]: v }))
    setError("")
  }
  const name = f.name.trim().toLowerCase()
  const cidr = f.cidr.trim()

  function nameProblem(): string | null {
    if (!name) return "Enter a name for the sub-realm."
    if (g.realms.some((x) => x.name === name)) return `An active realm named ${name} already exists.`
    if (!REALM_NAME.test(name)) return "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)."
    return null
  }
  function rangeProblem(): string | null {
    const m = cidr.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/)
    if (!m) return "Enter the range in CIDR notation, for example 10.40.0.0/24."
    if (Number(m[5]) === 24 && Number(m[4]) !== 0) return `Host bits are set. Use ${m[1]}.${m[2]}.${m[3]}.0/24.`
    return null
  }

  async function submit() {
    const problem = nameProblem() ?? rangeProblem()
    if (problem) {
      steps.go(nameProblem() ? 0 : 1)
      return setError(problem)
    }
    const asked = g.state.modal
    try {
      const realm = await mint.mutateAsync({ name, cidr, description: f.desc.trim() || undefined })
      // Taken to it only from the dialog that minted it: an answer that lands
      // after that was closed leaves the operator where they went since.
      if (g.closeModalIf(asked)) router.push(`/protect/realms/${encodeURIComponent(realm.id)}`)
      g.flash(`Sub-realm ${name} minted.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="New sub-realm"
      description="Delegated from the guardian realm, with its own address range."
      steps={NEW_REALM_STEPS}
      flow={steps}
      check={(at) => (at === 0 ? nameProblem() : at === 1 ? rangeProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Mint sub-realm"
      pendingLabel="Minting…"
      pending={mint.isPending}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="r-name">Name</FieldLabel>
            <Input id="r-name" value={f.name} onChange={set("name")} placeholder="depot" autoComplete="off" autoFocus />
            <FieldDescription>Lowercase letters, numbers, spaces, - and _.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="r-desc">
              Description <span className="font-normal text-muted-foreground">optional</span>
            </FieldLabel>
            <Input id="r-desc" value={f.desc} onChange={set("desc")} placeholder="Forward depot gateways and handsets" />
          </Field>
        </FieldGroup>
      )}

      {steps.at === 1 && (
        <FieldGroup>
          <Field>
            <LabelWithInfo
              htmlFor="r-cidr"
              infoLabel="About the address range"
              info="It can reuse another sub-realm’s range, because an address resolves only among nodes that can exchange data. It cannot be changed once nodes hold addresses from it."
            >
              Address range
            </LabelWithInfo>
            <Input id="r-cidr" className="font-mono" value={f.cidr} onChange={set("cidr")} placeholder="10.40.0.0/24" autoFocus />
            <FieldDescription>CIDR notation, for example 10.40.0.0/24.</FieldDescription>
          </Field>
        </FieldGroup>
      )}

      {steps.at === 2 && (
        <StepsReview
          label="What will be minted"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Name", name, 0],
            ["Description", f.desc.trim() || "—", 0],
            ["Address range", cidr, 1],
          ]}
        >
          <div className="flex gap-2.5 bg-muted p-3 text-xs/relaxed">
            <StatusDot tone="warn" className="mt-1.5" />
            <p>
              Minting uses a delegation level that archiving does not restore. A gateway and every device that reaches
              its network must be in the same sub-realm.
            </p>
          </div>
        </StepsReview>
      )}
    </StepsForm>
  )
}

type RealmOverlay = Extract<Overlay, { kind: "archive-realm" }>

function useRealmOverlay(kind: RealmOverlay["kind"]) {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown] = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  return { g, open: mine !== null, realm }
}

export function ArchiveRealmDialog() {
  const { g, open, realm } = useRealmOverlay("archive-realm")
  const router = useRouter()
  const archiveRealm = useArchiveRealm()

  async function archive() {
    const asked = g.state.modal
    if (!realm) return
    try {
      await archiveRealm.mutateAsync(realm.id)
      g.closeModalIf(asked)
      router.push("/protect/realms")
      g.flash(`Realm ${realm.name} archived.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Archive {realm?.name}?</DialogTitle>
          <DialogDescription>It is removed from the active list, and no further nodes can be commissioned into it.</DialogDescription>
        </DialogHeader>
        <p className="bg-muted p-3 text-sm/relaxed">
          The delegation level it used is not restored: archiving does not reverse minting. Its record and every
          node&apos;s renewal history are retained, and it remains listed as archived.
        </p>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button variant="destructive" onClick={archive} disabled={archiveRealm.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
            Archive realm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
