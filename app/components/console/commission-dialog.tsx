"use client"

import * as React from "react"
import { TriangleAlertIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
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
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InfoTip } from "@/components/console/info-tip"
import { Note } from "@/components/console/primitives"
import { StepBody, StepsHeader, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import type { OverlayRealm } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

type CommissionOverlay = Extract<Overlay, { kind: "commission" }>

const NAME = /^[A-Za-z0-9 _-]{1,64}$/

const toInt = (ip: string) => ip.split(".").reduce((a, o) => a * 256 + Number(o), 0)

function inRange(ip: string, cidr: string) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false
  const [base, bits] = cidr.split("/")
  const mask = bits === "0" ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0
  return ((toInt(ip) & mask) >>> 0) === ((toInt(base) & mask) >>> 0)
}

const STEPS: Step[] = [
  { id: "realm", label: "Realm" },
  { id: "identity", label: "Identity" },
  { id: "options", label: "Options" },
  { id: "review", label: "Review" },
]

export function CommissionDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown] = useLatest(modal?.kind === "commission" ? modal : null)
  return (
    <Dialog open={modal?.kind === "commission"} onOpenChange={(open) => !open && g.closeModal()}>
      <DialogContent className="max-h-[calc(100dvh-3rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-xl">
        {shown && <CommissionForm overlay={shown} />}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Commissioning, one group of decisions at a time: where the node goes, what
 * it is called and where it sits, what it exports, then every choice once more
 * before anything is signed. Each step is checked before the next, with the
 * API's own rules, so the last one fails only on what only the API can say.
 */
function CommissionForm({ overlay }: { overlay: CommissionOverlay }) {
  const g = useConsole()
  const steps = useSteps(STEPS.length)
  // The compartment offered is the realm's own, named for it — none in the
  // guardian realm, whose nodes carry no data — and it follows the realm picked
  // until the operator writes their own.
  const offered = (realmId: string) => {
    const r = g.realmById(realmId)
    return r && r.depth > 0 ? r.name : ""
  }
  const [ownTaints, setOwnTaints] = React.useState(false)
  const [f, setF] = React.useState({
    realm: overlay.realmId,
    name: "",
    pub: "",
    taints: offered(overlay.realmId),
    addr: "",
    desc: "",
  })
  // On by default: every node guardian commissions exports its flows unless the
  // operator says otherwise here. The block is seeded at enrolment, so this is
  // the one place it is decided without editing the machine.
  const [flows, setFlows] = React.useState(true)
  const [error, setError] = React.useState("")
  const commission = useCommissionNode()
  const set = (k: keyof typeof f) => (v: string) => {
    if (k === "taints") setOwnTaints(true)
    setF((s) => ({ ...s, [k]: v, ...(k === "realm" && !ownTaints ? { taints: offered(v) } : {}) }))
    setError("")
  }
  const field = (k: keyof typeof f) => ({
    value: f[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k)(e.target.value),
  })

  const cr = g.realms.find((r) => r.id === f.realm) ?? g.realms[0]
  const genesis = cr.depth === 0
  const taken = g.nodes.filter((n) => n.realm === cr.id && n.address).map((n) => Number(n.address!.split(".").pop()))
  let free = 1
  while (taken.includes(free)) free++
  const nextAddr = `${cr.cidr.split("/")[0].split(".").slice(0, 3).join(".")}.${free}`
  const addr = f.addr.trim() || nextAddr

  /** What is wrong with the identity step, or null: the API's rules, before anything is asked. */
  function identityProblem(): string | null {
    const name = f.name.trim()
    const sameRealm = g.nodes.filter((n) => n.realm === cr.id && n.status === "active")
    if (!name) return "Give the node a name."
    if (!NAME.test(name)) return "Names take letters, numbers, spaces, hyphens and underscores — up to 64."
    if (sameRealm.some((n) => n.name.toLowerCase() === name.toLowerCase())) return `An active node in this realm is already called ${name}.`
    if (genesis && !f.pub.trim()) return "A genesis node needs the public address it will listen on."
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return bad
      if (f.addr.trim() && !inRange(f.addr.trim(), cr.cidr)) return `${f.addr.trim()} is not inside ${cr.name}’s range ${cr.cidr}.`
      if (sameRealm.some((n) => n.address === addr)) return `${addr} is taken in ${cr.name}. The same address in another sub-realm would be fine.`
    }
    return null
  }

  function next() {
    if (steps.at === 1) {
      const problem = identityProblem()
      if (problem) return setError(problem)
    }
    setError("")
    steps.next()
  }

  async function submit() {
    if (g.signerDown) return setError("The signer has stopped, so nothing can be signed. Restart the api container first.")
    const problem = identityProblem()
    if (problem) {
      steps.go(1)
      return setError(problem)
    }
    const taints = splitList(f.taints)
    const asked = g.state.modal
    try {
      // The API allocates the lowest free address when none is given.
      const res = await commission.mutateAsync({
        realmId: cr.id,
        body: {
          name: f.name.trim(),
          description: f.desc.trim() || undefined,
          publicAddr: genesis ? f.pub.trim() : undefined,
          address: f.addr.trim() || undefined,
          taints: genesis || !taints.length ? undefined : taints,
          flows,
        },
      })
      // The manifest goes to the dialog that asked for it, if it is still open.
      // Otherwise it is dropped unseen: the node is commissioned all the same,
      // and its sheet fetches the manifest again, on the record.
      if (g.replaceModalIf(asked, { kind: "manifest", nodeId: res.node.id, reissue: false, manifest: res.manifest })) g.closeNode()
      else g.flash(`${res.node.name} is commissioned — download its manifest from its sheet.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const go = (i: number) => {
    setError("")
    steps.go(i)
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (steps.last) void submit()
        else next()
      }}
      className="contents"
    >
      <DialogHeader>
        <DialogTitle>Commission a node</DialogTitle>
        <DialogDescription>Its identity is drawn and signed here. You get one file to hand over.</DialogDescription>
      </DialogHeader>

      <StepsHeader steps={STEPS} at={steps.at} onGo={go} />

      <div className="-mx-4 overflow-y-auto px-4 py-1">
        {g.signerDown && (
          <Note role="alert" className="mb-4 flex gap-2 text-foreground">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
            The signer has stopped, so nothing can be signed. Restart the api container first.
          </Note>
        )}
        <StepBody at={steps.at} dir={steps.dir}>
          {steps.at === 0 && <RealmStep realms={g.realms} value={f.realm} onChange={set("realm")} label={g.realmLabel} />}

          {steps.at === 1 && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="c-name">Name</FieldLabel>
                <Input id="c-name" {...field("name")} placeholder={genesis ? "genesis-4" : "gateway-3"} autoComplete="off" autoFocus />
                <FieldDescription>Letters, numbers, spaces, - and _. Up to 64.</FieldDescription>
              </Field>
              {genesis ? (
                <Field>
                  <LabelRow
                    htmlFor="c-pub"
                    info={
                      <InfoTip label="About the public address">
                        Every manifest this guardian writes lists it as a bootstrap. The UDP listener is on your
                        machine; this stack opens no port for it.
                      </InfoTip>
                    }
                  >
                    Public address
                  </LabelRow>
                  <Input id="c-pub" className="font-mono" {...field("pub")} placeholder="genesis-4.example.gov:4700" />
                  <FieldDescription>host:port, reachable over UDP.</FieldDescription>
                </Field>
              ) : (
                <>
                  <Field>
                    <LabelRow
                      htmlFor="c-taints"
                      info={
                        <InfoTip label="About compartments">
                          Machines exchange data only if one carries every compartment the other does. Leave it
                          empty and conflux mints its own: fine for one machine, wrong for a fleet.
                        </InfoTip>
                      }
                    >
                      Compartments
                    </LabelRow>
                    <Input id="c-taints" className="font-mono" {...field("taints")} placeholder={cr.name} />
                    <FieldDescription>Comma-separated. Defaults to the realm’s name.</FieldDescription>
                  </Field>
                  <Field>
                    <LabelRow
                      htmlFor="c-addr"
                      info={
                        <InfoTip label="About the overlay address">
                          Set one for a machine already written into a firewall.
                        </InfoTip>
                      }
                    >
                      Overlay address <span className="font-normal text-muted-foreground">optional</span>
                    </LabelRow>
                    <Input id="c-addr" className="font-mono" {...field("addr")} placeholder={`lowest free: ${nextAddr}`} />
                    <FieldDescription>Leave empty for the lowest free address.</FieldDescription>
                  </Field>
                </>
              )}
            </FieldGroup>
          )}

          {steps.at === 2 && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="c-desc">
                  Description <span className="font-normal text-muted-foreground">optional</span>
                </FieldLabel>
                <Input id="c-desc" {...field("desc")} placeholder="Where it lives, who looks after it" autoFocus />
              </Field>
              <Field orientation="horizontal">
                <Checkbox id="c-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
                <FieldContent>
                  <LabelRow
                    htmlFor="c-flows"
                    info={
                      <InfoTip label="About flow records">
                        Turning it off later is an edit to the machine’s conflux.json and a restart.
                      </InfoTip>
                    }
                  >
                    Export flow records
                  </LabelRow>
                  <FieldDescription>Auditors see who it talks to, on which port, and how much.</FieldDescription>
                </FieldContent>
              </Field>
            </FieldGroup>
          )}

          {steps.at === 3 && (
            <div className="flex flex-col gap-4">
              <dl aria-label="What will be signed" className="flex flex-col text-xs">
                {(
                  [
                    ["Realm", `${g.realmLabel(cr)} · ${genesis ? "genesis" : "member"}`, 0],
                    ["Name", f.name.trim(), 1],
                    ...(genesis
                      ? [["Public address", f.pub.trim(), 1]]
                      : [
                          ["Compartments", splitList(f.taints).join(", ") || "minted by conflux", 1],
                          ["Overlay address", f.addr.trim() || `${nextAddr} · lowest free`, 1],
                        ]),
                    ["Description", f.desc.trim() || "—", 2],
                    ["Flow records", flows ? "exported" : "not exported", 2],
                  ] as [string, string, number][]
                ).map(([k, v, step]) => (
                  <div key={k} className="flex items-baseline gap-2.5 border-b py-2">
                    <dt className="w-28 shrink-0 text-muted-foreground">{k}</dt>
                    <dd className="flex min-w-0 flex-1 items-baseline gap-2.5">
                      <span className="min-w-0 flex-1 font-mono wrap-anywhere">{v}</span>
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="h-auto px-0 dark:text-sidebar-primary"
                        onClick={() => go(step)}
                        aria-label={`Edit ${k.toLowerCase()}`}
                      >
                        Edit
                      </Button>
                    </dd>
                  </div>
                ))}
              </dl>
              <Note className="text-xs">The manifest holds the node’s secret. It is shown once, after signing.</Note>
            </div>
          )}

          {error && <FieldError>{error}</FieldError>}
        </StepBody>
      </div>

      <DialogFooter>
        <DialogClose render={<Button variant="ghost" className="sm:mr-auto" />}>Cancel</DialogClose>
        {!steps.first && (
          <Button type="button" variant="outline" onClick={() => go(steps.at - 1)}>
            Back
          </Button>
        )}
        {steps.last ? (
          <Button
            type="submit"
            disabled={g.signerDown || commission.isPending}
            title={g.signerDown ? "The signer has stopped — nothing can be minted" : undefined}
          >
            {commission.isPending ? "Signing…" : "Commission and sign"}
          </Button>
        ) : (
          <Button type="submit" disabled={g.signerDown}>
            Next
          </Button>
        )}
      </DialogFooter>
    </form>
  )
}

/** A field's label with the mark for its why beside it, outside the label so the field's name stays the label's. */
function LabelRow({ htmlFor, info, children }: { htmlFor: string; info: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <FieldLabel htmlFor={htmlFor}>{children}</FieldLabel>
      {info}
    </div>
  )
}

/** Where the node goes, as one choice among the realms the chain allows. Its role follows from the pick. */
function RealmStep({
  realms,
  value,
  onChange,
  label,
}: {
  realms: OverlayRealm[]
  value: string
  onChange: (id: string) => void
  label: (r: OverlayRealm) => string
}) {
  const g = useConsole()
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-3 flex items-center gap-1.5 text-sm font-medium">
        Which realm does it join?
        <InfoTip label="About realms and roles">
          The guardian realm holds genesis nodes: publicly reachable, relaying for everything beneath, carrying no user
          data. A sub-realm holds members, which exchange data only within it.
        </InfoTip>
      </legend>
      <div className="flex flex-col gap-2">
        {realms.map((r) => {
          const checked = r.id === value
          const count = g.nodeCount(r.id)
          return (
            <label
              key={r.id}
              className={cn(
                "flex cursor-pointer items-center gap-3 border p-3 hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                checked && "border-primary ring-1 ring-primary dark:border-sidebar-primary dark:ring-sidebar-primary"
              )}
            >
              <input
                type="radio"
                name="c-realm"
                value={r.id}
                checked={checked}
                onChange={() => onChange(r.id)}
                className="size-4 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{label(r)}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {r.cidr} · {count} {count === 1 ? "node" : "nodes"}
                </span>
              </span>
              {r.depth === 0 ? <Badge>genesis</Badge> : <Badge variant="outline">member</Badge>}
            </label>
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground">Moving a node to another realm later means commissioning it again.</p>
    </fieldset>
  )
}
