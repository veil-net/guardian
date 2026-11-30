"use client"

import * as React from "react"
import { KeyRoundIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ChoiceList } from "@/components/console/choice-list"
import { FormField, problemOf, type FieldProblem } from "@/components/console/form-field"
import { LabelWithInfo } from "@/components/console/info-tip"
import { softBadge, StatusDot } from "@/components/console/primitives"
import { DEVICE_WORD } from "@/components/console/protect/vocabulary"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { lowestFree } from "@/lib/guardian/address"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import { timeLeftTone, toneBadge } from "@/lib/guardian/tone"
import type { NodeKind, OverlayRealm } from "@/lib/guardian/types"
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

/** What each device is, in the line under its name: the choice a sub-realm's node is given. */
const DEVICES: { value: NodeKind; detail: string }[] = [
  { value: "machine", detail: "A server, gateway, workstation or container running conflux." },
  { value: "phone", detail: "A phone running KyberSpace." },
]

/**
 * Commissioning, one group of decisions at a time: where the node goes, what
 * it is called and where it sits, what device it is and what it exports, then
 * every choice once more before anything is signed. Each step is checked
 * before the next, with the API's own rules, so the last one fails only on
 * what only the API can say.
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
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  // What the device is: a computer running conflux unless a phone, which only
  // a sub-realm takes (a genesis node is dialled by the whole tree). A phone's
  // observer cannot yet run beside its tunnel, so its Observe traffic starts
  // off; and a phone alone may be commissioned with no telemetry at all.
  const [device, setDevice] = React.useState<NodeKind>("machine")
  const [telemetry, setTelemetry] = React.useState(true)
  const chooseDevice = (next: NodeKind) => {
    setDevice(next)
    setFlows(next === "machine")
    setTelemetry(true)
    setError("")
  }
  const commission = useCommissionNode()
  const set = (k: keyof typeof f) => (v: string) => {
    if (k === "taints") setOwnTaints(true)
    // The guardian realm takes no phone: back to a computer, as it is offered.
    if (k === "realm" && device === "phone" && g.realmById(v)?.depth === 0) chooseDevice("machine")
    setF((s) => ({ ...s, [k]: v, ...(k === "realm" && !ownTaints ? { taints: offered(v) } : {}) }))
    setError("")
    setProblem(null)
  }
  const field = (k: keyof typeof f) => ({
    value: f[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k)(e.target.value),
  })

  const cr = g.realms.find((r) => r.id === f.realm) ?? g.realms[0]
  const genesis = cr.depth === 0
  const phone = device === "phone" && !genesis
  // Flow records travel with telemetry: none without it.
  const observes = flows && (!phone || telemetry)
  // As the API will allocate it: active nodes only, within the realm's range.
  const nextAddr =
    lowestFree(
      cr.cidr,
      g.nodes.filter((n) => n.realm === cr.id && n.status === "active" && n.address).map((n) => n.address!)
    ) ?? "none free"
  const addr = f.addr.trim() || nextAddr
  const delegation = daysLeft(cr.notAfter)

  /** What is wrong with the identity step, and in which field, or null: the API's rules, before anything is asked. */
  function identityProblem(): FieldProblem | null {
    const name = f.name.trim()
    const sameRealm = g.nodes.filter((n) => n.realm === cr.id && n.status === "active")
    const at = (field: string, message: string) => ({ field, message })
    if (!name) return at("c-name", "Enter a name for the node.")
    if (!NAME.test(name)) return at("c-name", "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters).")
    if (sameRealm.some((n) => n.name.toLowerCase() === name.toLowerCase())) return at("c-name", `An active node named ${name} already exists in this realm.`)
    if (genesis && !f.pub.trim()) return at("c-pub", "Enter the public address the genesis node will listen on.")
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return at("c-taints", bad)
      if (f.addr.trim() && !inRange(f.addr.trim(), cr.cidr)) return at("c-addr", `${f.addr.trim()} is outside the ${cr.name} range ${cr.cidr}.`)
      if (sameRealm.some((n) => n.address === addr)) return at("c-addr", `${addr} is already in use in ${cr.name}. It can be reused in another sub-realm.`)
    }
    return null
  }

  async function submit() {
    if (g.signerDown) return setError(SIGNER_DOWN)
    const problem = identityProblem()
    if (problem) {
      steps.go(1)
      return setProblem(problem)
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
          // A computer is the API's default, and says nothing; a phone says so,
          // and that it carries no export block only when Send telemetry is off.
          ...(phone ? { kind: "phone" as const } : {}),
          ...(phone && !telemetry ? { exports: false } : {}),
          flows: observes,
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
      title="Commission node"
      description="Generates and signs the node’s identity, delivered as one manifest file."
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
      {steps.at === 0 && <RealmStep realms={g.realms} value={f.realm} onChange={set("realm")} label={g.realmLabel} />}

      {steps.at === 1 && (
        <FieldGroup>
          <FormField id="c-name" label="Name" hint="Letters, numbers, spaces, - and _. Up to 64." problem={problemOf(problem, "c-name")}>
            {(aria) => <Input {...aria} {...field("name")} placeholder={genesis ? "genesis-4" : "gateway-3"} autoComplete="off" autoFocus />}
          </FormField>
          {genesis ? (
            <FormField
              id="c-pub"
              label="Public address"
              info={{
                label: "About the public address",
                text: "Every manifest from this guardian lists it as a bootstrap node. The UDP listener runs on the node; this stack opens no port for it.",
              }}
              hint="host:port, reachable over UDP."
              problem={problemOf(problem, "c-pub")}
            >
              {(aria) => <Input {...aria} className="font-mono" {...field("pub")} placeholder="genesis-4.example.gov:4700" />}
            </FormField>
          ) : (
            <>
              <FormField
                id="c-taints"
                label="Compartments"
                info={{
                  label: "About compartments",
                  text: "Nodes exchange data only when one carries every compartment the other carries. Left empty, conflux generates its own, which suits a single node but not a fleet.",
                }}
                hint="Comma-separated. Defaults to the realm’s name."
                problem={problemOf(problem, "c-taints")}
              >
                {(aria) => <Input {...aria} className="font-mono" {...field("taints")} placeholder={cr.name} />}
              </FormField>
              <FormField
                id="c-addr"
                label="Overlay address"
                optional
                info={{ label: "About the overlay address", text: "Set one for a node already referenced in firewall rules." }}
                hint={`Leave empty for the lowest free address in ${cr.cidr}.`}
                problem={problemOf(problem, "c-addr")}
              >
                {(aria) => <Input {...aria} className="font-mono" {...field("addr")} placeholder={`Lowest free: ${nextAddr}`} />}
              </FormField>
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
          {!genesis && (
            <ChoiceList
              name="c-device"
              legend="Device"
              info={{
                label: "About devices",
                text: "A phone sleeps, changes networks and is switched off for days. It renews whenever KyberSpace next starts, so one that is away is not reported as failing.",
              }}
              value={device}
              onChange={(v) => chooseDevice(v as NodeKind)}
              choices={DEVICES.map((d) => ({ value: d.value, title: DEVICE_WORD[d.value], detail: d.detail }))}
            />
          )}
          <Field orientation="horizontal">
            <Checkbox id="c-flows" checked={observes} disabled={phone && !telemetry} onCheckedChange={(v) => setFlows(v === true)} />
            <FieldContent>
              <LabelWithInfo
                htmlFor="c-flows"
                infoLabel="About observing traffic"
                info={
                  phone
                    ? "The observer records which services and applications the phone reaches, never their content: flow records and the PQC inventory. On a phone it runs only in a KyberSpace build that can observe beside its tunnel."
                    : "The node starts with conflux up --observe. It records which services and applications the node reaches, on the host network and the overlay, never their content: flow records and the PQC inventory. To turn it off later, run conflux up --no-observe on the node; to turn it on later, use the command the PQC inventory shows."
                }
              >
                Observe traffic
              </LabelWithInfo>
              <FieldDescription>
                {!phone
                  ? "Auditors see its connections, traffic volume and quantum risk, never the content."
                  : telemetry
                    ? "A phone’s observer cannot yet run beside its tunnel. Tick it only for a KyberSpace build that can."
                    : "Off while Send telemetry is off: flow records travel with telemetry."}
              </FieldDescription>
            </FieldContent>
          </Field>
          {phone && (
            <Field orientation="horizontal">
              <Checkbox id="c-telemetry" checked={telemetry} onCheckedChange={(v) => setTelemetry(v === true)} />
              <FieldContent>
                <LabelWithInfo
                  htmlFor="c-telemetry"
                  infoLabel="About sending telemetry"
                  info="The phone’s manifest carries its export block, so it reports its connections and peers to this guardian while it is in use. Unticked, the manifest has no export block and the phone sends nothing."
                >
                  Send telemetry
                </LabelWithInfo>
                <FieldDescription>Its readings reach this guardian while the phone is in use.</FieldDescription>
              </FieldContent>
            </Field>
          )}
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
            // A genesis node is always a computer: nothing was chosen, so nothing to change.
            ...(genesis ? [] : ([["Device", `${DEVICE_WORD[device]} · runs ${phone ? "KyberSpace" : "conflux"}`, 2]] as [string, string, number][])),
            ["Observe traffic", observes ? "On · flow records and PQC inventory" : "Off", 2],
            ...(phone ? ([["Send telemetry", telemetry ? "On" : "Off · no export block in its manifest", 2]] as [string, string, number][]) : []),
          ]}
        >
          {!genesis && delegation <= 30 && (
            <div className="flex gap-2.5 bg-foreground/8 px-3 py-2.5 text-xs/relaxed">
              <StatusDot tone={timeLeftTone(delegation)} className="mt-1 size-2" />
              <span>
                Its credential is capped by the {cr.name} delegation, which ends on {fdate(cr.notAfter)} (in {plural(Math.max(0, delegation), "day")}).
              </span>
            </div>
          )}
          <div className="flex gap-2.5 bg-muted px-3 py-2.5 text-xs/relaxed">
            <KeyRoundIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>The manifest contains the node’s secret. It is shown once after signing; later downloads are logged.</span>
          </div>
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
      legend="Realm"
      info={{
        label: "About realms and roles",
        text: "The guardian realm holds genesis nodes: publicly reachable, relaying for every sub-realm, carrying no user data. A sub-realm holds member nodes, which exchange data only within it.",
      }}
      value={value}
      onChange={onChange}
      choices={realms.map((r) => {
        const count = g.nodeCount(r.id)
        // The guardian realm's genesis nodes renew under the realm credential; a sub-realm's under its delegation.
        const days = r.depth === 0 ? g.credential.days : daysLeft(r.notAfter)
        return {
          value: r.id,
          title: label(r),
          detail: (
            <span className="font-mono">
              {r.cidr} · {count} {count === 1 ? "node" : "nodes"}
            </span>
          ),
          aside: (
            <span className="flex flex-col items-end gap-1">
              {r.depth === 0 ? (
                <Badge variant="secondary" className={softBadge}>
                  Genesis
                </Badge>
              ) : (
                <Badge variant="outline" className={toneBadge.muted}>
                  Member
                </Badge>
              )}
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <StatusDot tone={timeLeftTone(days)} className="size-2" />
                {r.depth === 0 ? "Credential" : "Delegation"} {days < 0 ? "expired" : `${days} d`}
              </span>
            </span>
          ),
        }
      })}
      note="Moving a node to another realm later requires commissioning it again."
    />
  )
}
