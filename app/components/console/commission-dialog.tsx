"use client"

import * as React from "react"

import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ChoiceList } from "@/components/console/choice-list"
import { LabelWithInfo } from "@/components/console/info-tip"
import { Note, softBadge } from "@/components/console/primitives"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { lowestFree } from "@/lib/guardian/address"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import { toneBadge } from "@/lib/guardian/tone"
import type { OverlayRealm } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

type CommissionOverlay = Extract<Overlay, { kind: "commission" }>

const NAME = /^[A-Za-z0-9 _-]{1,64}$/

const SIGNER_DOWN = "The signer is down, so nothing can be signed. Restart the api container."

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
      <DialogContent className={stepsDialog}>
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
  // On by default: every node guardian commissions observes its traffic — its
  // flow records and the PQC inventory, the API's `flows` — unless the operator
  // says otherwise here. The block is seeded at enrolment, so this is the one
  // place it is decided without editing the machine.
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
  // As the API will allocate it: active nodes only, within the realm's range.
  const nextAddr =
    lowestFree(
      cr.cidr,
      g.nodes.filter((n) => n.realm === cr.id && n.status === "active" && n.address).map((n) => n.address!)
    ) ?? "none free"
  const addr = f.addr.trim() || nextAddr

  /** What is wrong with the identity step, or null: the API's rules, before anything is asked. */
  function identityProblem(): string | null {
    const name = f.name.trim()
    const sameRealm = g.nodes.filter((n) => n.realm === cr.id && n.status === "active")
    if (!name) return "Enter a name for the node."
    if (!NAME.test(name)) return "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters)."
    if (sameRealm.some((n) => n.name.toLowerCase() === name.toLowerCase())) return `An active node named ${name} already exists in this realm.`
    if (genesis && !f.pub.trim()) return "Enter the public address the genesis node will listen on."
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return bad
      if (f.addr.trim() && !inRange(f.addr.trim(), cr.cidr)) return `${f.addr.trim()} is outside the ${cr.name} range ${cr.cidr}.`
      if (sameRealm.some((n) => n.address === addr)) return `${addr} is already in use in ${cr.name}. It can be reused in another sub-realm.`
    }
    return null
  }

  async function submit() {
    if (g.signerDown) return setError(SIGNER_DOWN)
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
      else g.flash(`${res.node.name} commissioned. Download its manifest from the node details.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Commission a node"
      description="The node's identity is generated and signed here, and delivered as one manifest file."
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
    >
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
              <LabelWithInfo
                htmlFor="c-pub"
                infoLabel="About the public address"
                info="Every manifest from this guardian lists it as a bootstrap node. The UDP listener runs on the node; this stack opens no port for it."
              >
                Public address
              </LabelWithInfo>
              <Input id="c-pub" className="font-mono" {...field("pub")} placeholder="genesis-4.example.gov:4700" />
              <FieldDescription>host:port, reachable over UDP.</FieldDescription>
            </Field>
          ) : (
            <>
              <Field>
                <LabelWithInfo
                  htmlFor="c-taints"
                  infoLabel="About compartments"
                  info="Nodes exchange data only when one carries every compartment the other carries. Left empty, conflux generates its own, which suits a single node but not a fleet."
                >
                  Compartments
                </LabelWithInfo>
                <Input id="c-taints" className="font-mono" {...field("taints")} placeholder={cr.name} />
                <FieldDescription>Comma-separated. Defaults to the realm’s name.</FieldDescription>
              </Field>
              <Field>
                <LabelWithInfo
                  htmlFor="c-addr"
                  infoLabel="About the overlay address"
                  info="Set one for a node already referenced in firewall rules."
                >
                  Overlay address <span className="font-normal text-muted-foreground">optional</span>
                </LabelWithInfo>
                <Input id="c-addr" className="font-mono" {...field("addr")} placeholder={`Lowest free: ${nextAddr}`} />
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
            <Input id="c-desc" {...field("desc")} placeholder="Location and responsible team" autoFocus />
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="c-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
            <FieldContent>
              <LabelWithInfo
                htmlFor="c-flows"
                infoLabel="About observing traffic"
                info="The node starts with conflux up --observe. It records which services and applications the node reaches, on the host network and the overlay, never their content: flow records and the PQC inventory. To turn it off later, run conflux up --no-observe on the node; to turn it on later, use the command the PQC inventory shows."
              >
                Observe traffic
              </LabelWithInfo>
              <FieldDescription>Auditors can see its connections, traffic volume and quantum risk.</FieldDescription>
            </FieldContent>
          </Field>
        </FieldGroup>
      )}

      {steps.at === 3 && (
        <StepsReview
          label="What will be signed"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Realm", `${g.realmLabel(cr)} · ${genesis ? "Genesis" : "Member"}`, 0],
            ["Name", f.name.trim(), 1],
            ...(genesis
              ? ([["Public address", f.pub.trim(), 1]] as [string, string, number][])
              : ([
                  ["Compartments", splitList(f.taints).join(", ") || "Generated by conflux", 1],
                  ["Overlay address", f.addr.trim() || `${nextAddr} · lowest free`, 1],
                ] as [string, string, number][])),
            ["Description", f.desc.trim() || "—", 2],
            ["Observe traffic", flows ? "On · flow records and PQC inventory" : "Off", 2],
          ]}
        >
          <Note className="text-xs">The manifest contains the node’s secret. It is shown after signing; later downloads are logged.</Note>
        </StepsReview>
      )}
    </StepsForm>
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
    <ChoiceList
      name="c-realm"
      legend="Choose a realm"
      info={{
        label: "About realms and roles",
        text: "The guardian realm holds genesis nodes: publicly reachable, relaying for every sub-realm, carrying no user data. A sub-realm holds member nodes, which exchange data only within it.",
      }}
      value={value}
      onChange={onChange}
      choices={realms.map((r) => {
        const count = g.nodeCount(r.id)
        return {
          value: r.id,
          title: label(r),
          detail: (
            <span className="font-mono">
              {r.cidr} · {count} {count === 1 ? "node" : "nodes"}
            </span>
          ),
          aside:
            r.depth === 0 ? (
              <Badge variant="secondary" className={softBadge}>
                Genesis
              </Badge>
            ) : (
              <Badge variant="outline" className={toneBadge.muted}>
                Member
              </Badge>
            ),
        }
      })}
      note="Moving a node to another realm later requires commissioning it again."
    />
  )
}
