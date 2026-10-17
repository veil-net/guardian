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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { StatusDot } from "@/components/console/primitives"
import { useLatest } from "@/hooks/use-latest"
import { useArchiveRealm, useMintRealm, useRenameRealm } from "@/hooks/use-realms"
import { useConsole } from "@/hooks/use-console"
import type { Overlay } from "@/stores/ui"

const REALM_NAME = /^[a-z0-9 _-]{1,64}$/
const DISPLAY_NAME = /^[A-Za-z0-9 _-]{1,64}$/

export function NewRealmDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "new-realm"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">
        <NewRealmForm />
      </DialogContent>
    </Dialog>
  )
}

function NewRealmForm() {
  const g = useConsole()
  const router = useRouter()
  const [f, setF] = React.useState({ name: "", cidr: "", desc: "" })
  const [error, setError] = React.useState("")
  const mint = useMintRealm()
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value
    setF((s) => ({ ...s, [k]: v }))
    setError("")
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const name = f.name.trim().toLowerCase()
    const cidr = f.cidr.trim()
    const m = cidr.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/)
    if (!name) return setError("Name the sub-realm.")
    if (g.realms.some((x) => x.name === name)) return setError(`An active realm is already called ${name}.`)
    if (!m) return setError("Give the range as CIDR, e.g. 10.40.0.0/24.")
    if (Number(m[5]) === 24 && Number(m[4]) !== 0) return setError(`Host bits are set — change the last octet to 0 (${m[1]}.${m[2]}.${m[3]}.0/24).`)
    if (!REALM_NAME.test(name)) return setError("Names take letters, numbers, spaces, hyphens and underscores — up to 64.")

    try {
      const realm = await mint.mutateAsync({ name, cidr, description: f.desc.trim() || undefined })
      // Taken to it only from the dialog that minted it: an answer that lands
      // after that was closed leaves the operator where they went since.
      if (g.closeModalIf(asked)) router.push(`/realms/${encodeURIComponent(realm.id)}`)
      g.flash(`Minted ${name} · one signature against the pinned genesis.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>New sub-realm</DialogTitle>
        <DialogDescription>
          Delegated from the guardian realm — the only place a sub-realm can come from. Every sub-realm is flat.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="r-name">Name</FieldLabel>
          <Input id="r-name" value={f.name} onChange={set("name")} placeholder="depot" autoFocus />
        </Field>
        <Field>
          <FieldLabel htmlFor="r-cidr">Address range</FieldLabel>
          <Input id="r-cidr" className="font-mono" value={f.cidr} onChange={set("cidr")} placeholder="10.40.0.0/24" />
          <FieldDescription>
            May reuse another sub-realm&apos;s range — an address only resolves among anchors that may exchange data.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="r-desc">Description</FieldLabel>
          <Input id="r-desc" value={f.desc} onChange={set("desc")} placeholder="Forward depot gateways and handsets" />
        </Field>
        <div className="flex gap-2.5 bg-muted p-3 text-sm/normal">
          <StatusDot tone="warn" className="mt-1.5" />
          <p>
            Minting spends a pathLen level that archiving does not give back. A gateway and every device reaching its
            network must share one sub-realm — moving a machine later is a re-commission.
          </p>
        </div>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={mint.isPending}>
          {mint.isPending ? "Minting…" : "Mint sub-realm"}
        </Button>
      </DialogFooter>
    </form>
  )
}

type RealmOverlay = Extract<Overlay, { kind: "rename-realm" | "archive-realm" }>

function useRealmOverlay(kind: RealmOverlay["kind"]) {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown] = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  return { g, open: mine !== null, realm }
}

export function RenameRealmDialog() {
  const { g, open, realm } = useRealmOverlay("rename-realm")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">
        {realm && <RenameForm realmId={realm.id} name={realm.name} desc={realm.desc} />}
      </DialogContent>
    </Dialog>
  )
}

function RenameForm({ realmId, name: initialName, desc: initialDesc }: { realmId: string; name: string; desc: string }) {
  const g = useConsole()
  const [name, setName] = React.useState(initialName)
  const [desc, setDesc] = React.useState(initialDesc)
  const [error, setError] = React.useState("")
  const rename = useRenameRealm()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const nm = name.trim()
    if (!DISPLAY_NAME.test(nm)) return setError("Letters, numbers, spaces, hyphens and underscores; up to 64.")
    if (g.realms.some((x) => x.id !== realmId && x.name.toLowerCase() === nm.toLowerCase()))
      return setError(`An active realm is already called ${nm}.`)
    try {
      await rename.mutateAsync({ realmId, name: nm, description: desc.trim() })
      g.closeModalIf(asked)
      g.flash("Renamed. Its realm ID and range are unchanged.")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Rename {initialName}</DialogTitle>
        <DialogDescription>
          Name and description only. The range cannot change — nodes already hold addresses from it.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="e-name">Name</FieldLabel>
          <Input
            id="e-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError("")
            }}
            autoFocus
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="e-desc">Description</FieldLabel>
          <Input id="e-desc" value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={rename.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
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
      router.push("/realms")
      g.flash(`${realm.name} archived.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Archive {realm?.name}?</DialogTitle>
          <DialogDescription>It leaves the active list and nothing more can be commissioned into it.</DialogDescription>
        </DialogHeader>
        <p className="bg-muted p-3 text-sm/relaxed">
          The pathLen level it spent is not given back — archiving is not the undo of minting. Its record and every
          node&apos;s renewal history are kept, and it can still be listed as archived.
        </p>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button variant="destructive" onClick={archive} disabled={archiveRealm.isPending}>
            Archive realm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
