"use client"

import * as React from "react"
import { CheckIcon } from "lucide-react"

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
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConsequenceList } from "@/components/console/consequence-list"
import { ProblemText } from "@/components/console/form-field"
import { Eyebrow } from "@/components/console/primitives"
import { useLatest } from "@/hooks/use-latest"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
import { useBlockNode } from "@/hooks/use-control"
import { useRevokeNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import type { ConfluxNode } from "@/lib/guardian/types"

/** Revocation is this guardian refusing to renew: what it does, in order, then typing the name to confirm. */
export function RevokeDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "revoke" ? modal : null
  const [shown, forget] = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="max-h-[calc(100dvh-3rem)] overflow-y-auto sm:max-w-lg">{node && <RevokeForm key={node.id} n={node} />}</DialogContent>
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
  const realm = g.realmById(n.realm)
  const realmName = realm ? g.realmLabel(realm) : n.realm
  // An admin's: a block shuts it out now, where revocation waits for its window.
  const canBlock = g.can.realm && !g.cliControl
  const [alsoBlock, setAlsoBlock] = React.useState(false)
  const matches = typed === n.name
  const off = typed.length > 0 && !n.name.startsWith(typed)
  const pending = revoke.isPending || block.isPending
  const left = d < 0 ? "it has already expired" : `in ${plural(d, "day")}`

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
        <Eyebrow>
          Node · {realmName}
          {n.address && (
            <>
              {" "}
              · <span className="font-mono">{n.address}</span>
            </>
          )}
        </Eyebrow>
        <DialogTitle>
          Revoke <span className="font-mono">{n.name}</span>?
        </DialogTitle>
        <DialogDescription>
          This guardian stops renewing its credential. Nothing is pushed to the node, and no revocation list is distributed.
        </DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          {
            key: "now",
            when: "Now",
            what: alsoBlock
              ? `Its next renewal is refused, telemetry stops, and every member of ${realmName} rejects it.`
              : "Its next renewal is refused. Its telemetry credential is removed, so telemetry stops.",
          },
          {
            key: "expiry",
            when: fdate(n.notAfter),
            what: alsoBlock
              ? `Its current credential expires${d < 0 ? "; it already has" : `, ${left}`}.`
              : d < 0
                ? "Its current credential has already expired, and it stops working."
                : `Its current credential expires, ${left}, and it stops working. Until then it can still reach ${realmName}.`,
          },
          {
            key: "undo",
            when: "Undo",
            what: alsoBlock
              ? "Revocation cannot be undone; the block can, with Unblock. To return the node to service, commission it again with a new AnchorID."
              : "Not possible. To return the node to service, commission it again; it receives a new AnchorID.",
          },
        ]}
      />
      <Field>
        <FieldLabel htmlFor="revoke-confirm">
          Type <span className="font-mono">{n.name}</span> to confirm
        </FieldLabel>
        <Input
          id="revoke-confirm"
          className="font-mono"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-describedby="revoke-hint"
          autoComplete="off"
          autoFocus
        />
        <p id="revoke-hint" className="flex min-h-4 items-center gap-1.5 text-xs text-muted-foreground">
          {matches && <CheckIcon aria-hidden className="size-3.5 text-primary dark:text-sidebar-primary" />}
          {matches ? "Matches." : off ? `Does not match ${n.name}. The name is case-sensitive.` : "Case-sensitive. The button is enabled when the name matches."}
        </p>
      </Field>
      {canBlock && (
        <Field orientation="horizontal" className="border p-3">
          <Checkbox id="revoke-block" checked={alsoBlock} onCheckedChange={(v) => setAlsoBlock(v === true)} />
          <FieldContent>
            <FieldLabel htmlFor="revoke-block">Also block it now</FieldLabel>
            <FieldDescription>
              Every member of {realmName} rejects it immediately, without waiting for its credential to expire. Reversible with
              Unblock.
            </FieldDescription>
          </FieldContent>
        </Field>
      )}
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          variant="destructive"
          disabled={!matches || pending}
          focusableWhenDisabled
          aria-describedby="revoke-hint"
          className="data-disabled:opacity-50"
        >
          {pending ? "Revoking…" : alsoBlock ? "Revoke and block" : "Revoke node"}
        </Button>
      </DialogFooter>
    </form>
  )
}
