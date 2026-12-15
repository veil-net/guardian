"use client"

/**
 * Creating (minting), renaming and archiving an overlay realm. Only
 * sub-realms are ever created, renamed or archived here; the guardian realm is
 * the credential this deployment was given.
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
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { StatusDot } from "@/components/console/primitives"
import { SIGNER_DOWN } from "@/components/console/protect/vocabulary"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useArchiveRealm, useMintRealm } from "@/hooks/use-realms"
import { useConsole } from "@/hooks/use-console"
import { plural, tierLabel } from "@/lib/guardian/format"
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
        {open && <NewRealmForm />}
      </DialogContent>
    </Dialog>
  )
}

/** A range as the form reads it: its first address, its size and whether its host bits are clear. */
function parseRange(cidr: string) {
  const m = cidr.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/)
  if (!m) return null
  const octets = [m[1], m[2], m[3], m[4]].map(Number)
  const bits = Number(m[5])
  if (octets.some((o) => o > 255) || bits > 32) return null
  const size = 2 ** (32 - bits)
  const ip = octets.reduce((a, o) => a * 256 + o, 0)
  return { ip, bits, size, net: Math.floor(ip / size) * size }
}

const dotted = (n: number) => [16777216, 65536, 256, 1].map((d) => Math.floor(n / d) % 256).join(".")

/**
 * Creating a sub-realm in three steps: what it is called, the range its nodes
 * draw addresses from (with the addresses it gives and what it overlaps, as it
 * is typed), then both once more beside what creating it spends.
 */
function NewRealmForm() {
  const g = useConsole()
  const router = useRouter()
  const steps = useSteps(NEW_REALM_STEPS.length)
  const [f, setF] = React.useState({ name: "", cidr: "", desc: "" })
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const mint = useMintRealm()
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value
    setF((s) => ({ ...s, [k]: v }))
    setError("")
    setProblem(null)
  }
  const name = f.name.trim().toLowerCase()
  const cidr = f.cidr.trim()
  const root = g.rootRealm

  function nameProblem(): FieldProblem | null {
    const at = (message: string) => ({ field: "r-name", message })
    if (!name) return at("Enter a name for the sub-realm.")
    if (g.realms.some((x) => x.name === name)) return at(`An active realm named ${name} already exists.`)
    if (!REALM_NAME.test(name)) return at("Use letters, numbers, spaces, hyphens and underscores (up to 64 characters).")
    return null
  }
  function rangeProblem(): FieldProblem | null {
    const at = (message: string) => ({ field: "r-cidr", message })
    const p = parseRange(cidr)
    if (!p) return at("Enter the range in CIDR notation, for example 10.40.0.0/24.")
    if (p.bits > 30) return at(`${cidr} must have at least two host addresses (an IPv4 /30 or larger).`)
    if (p.ip !== p.net) return at(`Host bits are set. Use ${dotted(p.net)}/${p.bits}.`)
    return null
  }

  // What the range gives, and what it overlaps, as it is typed.
  const range = cidr && !rangeProblem() ? parseRange(cidr) : null
  const hosts = range ? range.size - 2 : 0
  const overlapping = range
    ? g.realms.filter((x) => {
        const q = parseRange(x.cidr)
        return q && range.net < q.net + q.size && q.net < range.net + range.size
      })
    : []
  // Every range in use, with the realms that use it.
  const inUse = [...new Set(g.realms.map((x) => x.cidr))].map((c) => ({ cidr: c, who: g.realms.filter((x) => x.cidr === c).map(g.realmLabel) }))

  async function submit() {
    const found = nameProblem() ?? rangeProblem()
    if (found) {
      steps.go(found.field === "r-name" ? 0 : 1)
      return setProblem(found)
    }
    const asked = g.state.modal
    try {
      const realm = await mint.mutateAsync({ name, cidr, description: f.desc.trim() || undefined })
      // Taken to it only from the dialog that created it: an answer that lands
      // after that was closed leaves the operator where they went since.
      // With no Protect in this console, there is no realm page to go to.
      if (g.closeModalIf(asked) && g.can.protect) router.push(`/protect/realms/${encodeURIComponent(realm.id)}`)
      g.flash(`Sub-realm ${name} created.`)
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
      submitLabel="Create sub-realm"
      pendingLabel="Creating…"
      pending={mint.isPending}
      blocked={g.signerDown ? SIGNER_DOWN : undefined}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <FieldGroup>
          <FormField id="r-name" label="Name" hint="Lowercase letters, numbers, spaces, - and _. Up to 64." problem={problemOf(problem, "r-name")}>
            {(aria) => <Input {...aria} value={f.name} onChange={set("name")} placeholder="depot" autoComplete="off" autoFocus />}
          </FormField>
          <FormField id="r-desc" label="Description" optional hint="Shown on the realm’s page. An admin can change it later.">
            {(aria) => <Input {...aria} value={f.desc} onChange={set("desc")} placeholder="Forward depot gateways and handsets" />}
          </FormField>
        </FieldGroup>
      )}

      {steps.at === 1 && (
        <FieldGroup>
          <FormField
            id="r-cidr"
            label="Address range"
            info={{
              label: "About the address range",
              text: "It can reuse another sub-realm’s range, because an address resolves only among nodes that can exchange data. It cannot be changed once nodes hold addresses from it.",
            }}
            hint="CIDR notation, /30 or larger. Cannot be changed once nodes hold addresses from it."
            problem={problemOf(problem, "r-cidr")}
            after={
              <>
                {range && (
                  <p aria-live="polite" className="flex items-center gap-1.5 text-xs">
                    <StatusDot tone="ok" className="size-2" />
                    <span className="font-mono tabular-nums">
                      {dotted(range.net + 1)} – {dotted(range.net + range.size - 2)} · {plural(hosts, "node address", "node addresses")}
                    </span>
                  </p>
                )}
                {overlapping.length > 0 && (
                  <p className="flex items-start gap-1.5 text-xs text-foreground/60">
                    <StatusDot tone="muted" className="mt-1 size-2" />
                    Overlaps {overlapping.map(g.realmLabel).join(" and ")}. Allowed: an address resolves only among nodes that can
                    exchange data.
                  </p>
                )}
              </>
            }
          >
            {(aria) => <Input {...aria} className="font-mono" value={f.cidr} onChange={set("cidr")} placeholder="10.40.0.0/24" autoComplete="off" autoFocus />}
          </FormField>
          <section aria-labelledby="ranges-in-use" className="flex flex-col gap-1.5">
            <h3 id="ranges-in-use" className="text-xs font-semibold text-foreground/60">
              Ranges in use
            </h3>
            <dl className="border-t text-xs">
              {inUse.map((u) => (
                <div key={u.cidr} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 border-b py-2">
                  <dt className="font-mono">{u.cidr}</dt>
                  <dd className="text-foreground/60">{u.who.join(", ")}</dd>
                </div>
              ))}
            </dl>
          </section>
        </FieldGroup>
      )}

      {steps.at === 2 && (
        <div className="flex flex-col gap-4">
          <p className="flex items-baseline gap-2.5 border-y py-2 text-xs">
            <span className="w-28 shrink-0 text-muted-foreground">Delegated from</span>
            <span>
              {root ? g.realmLabel(root) : "guardian realm"}{" "}
              <span className="text-muted-foreground">
                · {tierLabel(g.deployment.tier)} · pathLen {g.pathLen}
              </span>
            </span>
          </p>
          <StepsReview
            label="What will be created"
            onEdit={(i) => {
              setError("")
              setProblem(null)
              steps.go(i)
            }}
            rows={[
              ["Name", name, 0],
              ["Description", f.desc.trim() || "—", 0],
              [
                "Address range",
                <>
                  {cidr}
                  {range && <span className="font-sans text-muted-foreground"> · {plural(hosts, "node address", "node addresses")}</span>}
                </>,
                1,
              ],
            ]}
          >
            <div className="flex gap-2.5 bg-muted p-3 text-xs/relaxed">
              <StatusDot tone="warn" className="mt-1.5" />
              <p>
                Creating a sub-realm uses a delegation level that archiving does not restore. A gateway and every device that
                reaches its network must be in the same sub-realm.
              </p>
            </div>
          </StepsReview>
        </div>
      )}
    </StepsForm>
  )
}

type RealmOverlay = Extract<Overlay, { kind: "archive-realm" }>

function useRealmOverlay(kind: RealmOverlay["kind"]) {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown, forget] = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  return { g, open: mine !== null, forget, realm }
}

export function ArchiveRealmDialog() {
  const { g, open, forget, realm } = useRealmOverlay("archive-realm")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        {realm && <ArchiveRealmForm key={realm.id} realm={realm} />}
      </DialogContent>
    </Dialog>
  )
}

function ArchiveRealmForm({ realm }: { realm: NonNullable<ReturnType<ReturnType<typeof useConsole>["realmById"]>> }) {
  const g = useConsole()
  const router = useRouter()
  const archiveRealm = useArchiveRealm()
  const [error, setError] = React.useState("")

  async function archive() {
    const asked = g.state.modal
    setError("")
    try {
      await archiveRealm.mutateAsync(realm.id)
      g.closeModalIf(asked)
      router.push("/protect/realms")
      g.flash(`Realm ${realm.name} archived.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Archive {realm.name}?</DialogTitle>
        <DialogDescription>It is removed from the active list, and no further nodes can be commissioned into it.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: "It leaves the active list; nothing more can be commissioned into it." },
              { key: "kept", when: "Kept", what: "Its record and every node’s renewal history, listed as archived." },
              { key: "undo", when: "Undo", what: "Not possible. The delegation level it used is not restored." },
            ]}
          />
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button variant="destructive" onClick={() => void archive()} disabled={archiveRealm.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {archiveRealm.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {archiveRealm.isPending ? "Archiving…" : "Archive realm"}
        </Button>
      </DialogFooter>
    </>
  )
}
