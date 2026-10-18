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
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLatest } from "@/hooks/use-latest"
import { daysLeft, fdate } from "@/lib/guardian/format"
import { useBlockNode } from "@/hooks/use-control"
import { useRevokeNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import type { ConfluxNode } from "@/lib/guardian/types"

/** Revocation is this guardian refusing to renew; typing the name is the confirmation. */
export function RevokeDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "revoke" ? modal : null
  const [shown] = useLatest(mine)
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
  const block = useBlockNode()
  // An admin's: a block shuts it out now, where revocation waits for its window.
  const [alsoBlock, setAlsoBlock] = React.useState(false)
  const matches = typed === n.name

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    if (!matches) return
    try {
      await revoke.mutateAsync(n)
    } catch (err) {
      return setError(err instanceof Error ? err.message : String(err))
    }
    if (!alsoBlock) {
      g.closeModalIf(asked)
      return g.flash(`${n.name} revoked · collector credential removed · next renewal will be refused.`)
    }
    try {
      const done = await block.mutateAsync({ node: n, reason: `Revoked ${n.name}`, notAfter: null })
      g.closeModalIf(asked)
      g.flash(`${n.name} revoked and blocked · reached ${done.reached} member${done.reached === 1 ? "" : "s"}.`)
    } catch (err) {
      // Revoked either way, so the dialog has nothing left to do: say so, and
      // why the block did not go out. Block is still in its sheet.
      g.closeModalIf(asked)
      g.flash(`${n.name} revoked, but not blocked: ${err instanceof Error ? err.message : String(err)}`)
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
        now. The credential window is the revocation latency; a block shuts it out of its realm in minutes instead.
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
      {g.can.realm && !g.cliControl && (
        <Field orientation="horizontal">
          <Checkbox id="revoke-block" checked={alsoBlock} onCheckedChange={(v) => setAlsoBlock(v === true)} />
          <FieldContent>
            <FieldLabel htmlFor="revoke-block">Also block it now</FieldLabel>
            <FieldDescription>
              Every member of its realm treats it as an outsider from now on, without waiting for its credential to
              lapse. Lifted with Unblock.
            </FieldDescription>
          </FieldContent>
        </Field>
      )}
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          variant="destructive"
          disabled={!matches || revoke.isPending || block.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
        >
          {alsoBlock ? "Stop renewing and block" : "Stop renewing"}
        </Button>
      </DialogFooter>
    </form>
  )
}
