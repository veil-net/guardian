"use client"

import * as React from "react"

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
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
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

export function CommissionDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown] = useLatest(modal?.kind === "commission" ? modal : null)
  return (
    <Dialog open={modal?.kind === "commission"} onOpenChange={(open) => !open && g.closeModal()}>
      <DialogContent className="max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg">
        {shown && <CommissionForm overlay={shown} />}
      </DialogContent>
    </Dialog>
  )
}

function CommissionForm({ overlay }: { overlay: CommissionOverlay }) {
  const g = useConsole()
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
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const v = e.target.value
    if (k === "taints") setOwnTaints(true)
    setF((s) => ({ ...s, [k]: v, ...(k === "realm" && !ownTaints ? { taints: offered(v) } : {}) }))
    setError("")
  }

  const cr = g.realms.find((r) => r.id === f.realm) ?? g.realms[0]
  const genesis = cr.depth === 0
  const taken = g.nodes.filter((n) => n.realm === cr.id && n.address).map((n) => Number(n.address!.split(".").pop()))
  let free = 1
  while (taken.includes(free)) free++
  const nextAddr = `${cr.cidr.split("/")[0].split(".").slice(0, 3).join(".")}.${free}`

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const name = f.name.trim()
    const addr = f.addr.trim() || nextAddr
    const taints = splitList(f.taints)
    const badTaints = taintsProblem(taints)
    const sameRealm = g.nodes.filter((n) => n.realm === cr.id && n.status === "active")

    if (g.signerDown) return setError("The signer has stopped, so nothing can be signed. Restart the api container first.")
    if (!name) return setError("Give the node a name.")
    if (!NAME.test(name)) return setError("Names take letters, numbers, spaces, hyphens and underscores — up to 64.")
    if (!genesis && badTaints) return setError(badTaints)
    if (f.addr.trim() && !inRange(f.addr.trim(), cr.cidr)) return setError(`${f.addr.trim()} is not inside ${cr.name}’s range ${cr.cidr}.`)
    if (sameRealm.some((n) => n.name.toLowerCase() === name.toLowerCase())) return setError(`An active node in this realm is already called ${name}.`)
    if (genesis && !f.pub.trim()) return setError("A genesis node needs the public address it will listen on.")
    if (sameRealm.some((n) => n.address === addr)) return setError(`${addr} is taken in ${cr.name}. The same address in another sub-realm would be fine.`)

    const asked = g.state.modal
    try {
      // The API allocates the lowest free address when none is given.
      const res = await commission.mutateAsync({
        realmId: cr.id,
        body: {
          name,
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

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Commission a node</DialogTitle>
        <DialogDescription>
          Its identity is drawn here and its credential signed here. Its operator is handed one file.
        </DialogDescription>
      </DialogHeader>

      <FieldGroup className="-mx-4 overflow-y-auto px-4">
        <Field>
          <FieldLabel htmlFor="c-realm">Realm</FieldLabel>
          <NativeSelect id="c-realm" className="w-full" value={f.realm} onChange={set("realm")}>
            {g.realms.map((r) => (
              <NativeSelectOption key={r.id} value={r.id}>
                {r.depth === 0 ? "guardian realm — genesis tier" : `${r.name} · ${r.cidr}`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="flex gap-2 bg-muted px-3 py-2.5 text-sm">
            {genesis ? <Badge>genesis</Badge> : <Badge variant="outline">member</Badge>}
            <span className="text-foreground/60">
              {genesis
                ? "Derived from the guardian realm: publicly reachable, relays for everything beneath, carries no user data."
                : "Derived from a sub-realm: exchanges data only with its own realm. A public address is refused."}
            </span>
          </div>
        </Field>

        <Field>
          <FieldLabel htmlFor="c-name">Name</FieldLabel>
          <Input id="c-name" value={f.name} onChange={set("name")} placeholder={genesis ? "genesis-4" : "gateway-3"} autoFocus />
        </Field>

        {genesis ? (
          <Field>
            <FieldLabel htmlFor="c-pub">Public address</FieldLabel>
            <Input id="c-pub" className="font-mono" value={f.pub} onChange={set("pub")} placeholder="genesis-4.example.gov:4700" />
            <FieldDescription>
              Required. Every manifest this guardian writes lists it as a bootstrap. The UDP listener is on your machine
              — this stack opens no port for it.
            </FieldDescription>
          </Field>
        ) : (
          <>
            <Field>
              <FieldLabel htmlFor="c-taints">Taints</FieldLabel>
              <Input id="c-taints" className="font-mono" value={f.taints} onChange={set("taints")} placeholder={cr.name} />
              <FieldDescription>
                Comma-separated. Machines exchange data only if one carries every taint the other does. Leave it empty
                and conflux mints its own — fine for one machine, wrong for a fleet.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="c-addr">
                Overlay address <span className="font-normal text-muted-foreground">— optional</span>
              </FieldLabel>
              <Input id="c-addr" className="font-mono" value={f.addr} onChange={set("addr")} placeholder={`lowest free: ${nextAddr}`} />
              <FieldDescription>
                For a machine already written into a firewall. Omit it and the realm&apos;s range allocates the lowest
                free one.
              </FieldDescription>
            </Field>
          </>
        )}

        <Field>
          <FieldLabel htmlFor="c-desc">
            Description <span className="font-normal text-muted-foreground">— optional</span>
          </FieldLabel>
          <Input id="c-desc" value={f.desc} onChange={set("desc")} placeholder="Where it lives, who looks after it" />
        </Field>

        <Field orientation="horizontal">
          <Checkbox id="c-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
          <FieldContent>
            <FieldLabel htmlFor="c-flows">Export flow records</FieldLabel>
            <FieldDescription>
              Who this machine talks to, on what port, and how much — shown to auditors in its telemetry. Turning it off
              later is an edit to the machine&apos;s conflux.json and a restart.
            </FieldDescription>
          </FieldContent>
        </Field>

        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>

      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          disabled={g.signerDown || commission.isPending}
          title={g.signerDown ? "The signer has stopped — nothing can be minted" : undefined}
        >
          {commission.isPending ? "Signing…" : "Commission and sign"}
        </Button>
      </DialogFooter>
    </form>
  )
}
