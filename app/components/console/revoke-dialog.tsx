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
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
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
      return g.flash(`${n.name} revoked. Its telemetry credential is removed, and its next renewal will be refused.`)
    }
    try {
      const done = await block.mutateAsync({ node: n, reason: `Revoked ${n.name}`, notAfter: null })
      g.closeModalIf(asked)
      g.flash(`${n.name} revoked and blocked · reached ${plural(done.reached, "member")}.`)
    } catch (err) {
      // Revoked either way, so the dialog has nothing left to do: say so, and
      // why the block did not go out. Block is still in its sheet.
      g.closeModalIf(asked)
      g.flash(`${n.name} revoked but not blocked: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Revoke {n.name}?</DialogTitle>
        <DialogDescription>
          Revocation stops this guardian renewing the node&apos;s credential. Nothing is pushed to the node, and no
          revocation list is distributed.
        </DialogDescription>
      </DialogHeader>
      <p className="bg-destructive/10 p-3 text-sm/relaxed">
        {n.name} keeps its current credential until {fdate(n.notAfter)}
        {d >= 0 ? ` (${plural(d, "day")})` : ""}. Its telemetry credential is removed immediately, so telemetry stops
        now. To cut it off from its realm before the credential expires, also block it.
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
              Every member of its realm rejects it immediately, without waiting for its credential to expire.
              Reversible with Unblock.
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
          {alsoBlock ? "Revoke and block" : "Revoke node"}
        </Button>
      </DialogFooter>
    </form>
  )
}
