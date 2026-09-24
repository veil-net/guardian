"use client"

import * as React from "react"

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
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLatest } from "@/hooks/use-latest"
import { daysLeft, fdate } from "@/lib/guardian/format"
import { useRevokeNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import type { ConfluxNode } from "@/lib/guardian/types"

/** Revocation is this guardian refusing to renew; typing the name is the confirmation. */
export function RevokeDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "revoke" ? modal : null
  const shown = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-md">{node && <RevokeForm n={node} />}</DialogContent>
    </Dialog>
  )
}

function RevokeForm({ n }: { n: ConfluxNode }) {
  const g = useConsole()
  const [typed, setTyped] = React.useState("")
  const d = daysLeft(n.notAfter)
  const [error, setError] = React.useState("")
  const revoke = useRevokeNode()
  const matches = typed === n.name

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!matches) return
    try {
      await revoke.mutateAsync(n)
      g.closeModal()
      g.flash(`${n.name} revoked · collector credential removed · next renewal will be refused.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Revoke {n.name}?</DialogTitle>
        <DialogDescription>
          Revocation is this guardian refusing to renew. Nothing is pushed and there is no list to distribute.
        </DialogDescription>
      </DialogHeader>
      <p className="bg-destructive/10 p-3 text-sm/relaxed">
        {n.name} keeps its current credential until {fdate(n.notAfter)}
        {d >= 0 ? ` — ${d} days from now` : ""}. Its collector credential is removed at once, so its telemetry stops
        now. The credential window is the revocation latency; anchor&apos;s faster realm-wide stop order is one this
        guardian deliberately never issues.
      </p>
      <Field>
        <FieldLabel htmlFor="revoke-confirm">
          Type <span className="font-mono">{n.name}</span> to confirm
        </FieldLabel>
        <Input
          id="revoke-confirm"
          className="font-mono"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          autoFocus
        />
      </Field>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={!matches || revoke.isPending}>
          Stop renewing
        </Button>
      </DialogFooter>
    </form>
  )
}
