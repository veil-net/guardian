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
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { ProblemText } from "@/components/console/form-field"
import { useBlockNode, useUnblockNode } from "@/hooks/use-control"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { ftime, getNow, plural } from "@/lib/guardian/format"

/** How long a block lasts: until somebody lifts it, or for a while. */
const ENDS = [
  { value: "never", label: "Until unblocked", ms: null },
  { value: "1h", label: "1 hour", ms: 3_600_000 },
  { value: "1d", label: "1 day", ms: 86_400_000 },
  { value: "7d", label: "7 days", ms: 7 * 86_400_000 },
  { value: "30d", label: "30 days", ms: 30 * 86_400_000 },
] as const

/** anchor carries a block's reason as at most 256 bytes of UTF-8. */
const REASON_BYTES = 256

/** The node a block dialog was opened for, kept through the closing animation. */
function useBlockOverlay(kind: "block" | "unblock") {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown] = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return { g, open: mine !== null, n: node ? g.nodeView(node) : undefined }
}

/**
 * Blocks a node: its realm's admin node is given block for the length of this
 * and publishes it, and every member rejects the node. The node itself is not
 * touched and is not notified.
 */
export function BlockDialog() {
  const { g, open, n } = useBlockOverlay("block")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">{n && <BlockForm n={n} />}</DialogContent>
    </Dialog>
  )
}

function BlockForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const [reason, setReason] = React.useState(n.revoked ? `Revoked ${n.name}` : "")
  const [ends, setEnds] = React.useState<(typeof ENDS)[number]["value"]>("never")
  const [error, setError] = React.useState("")
  const block = useBlockNode()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const why = reason.trim()
    if (!why) return setError("Enter a reason. It is distributed with the block to every member.")
    if (new TextEncoder().encode(why).length > REASON_BYTES)
      return setError(`The reason can be at most ${REASON_BYTES} bytes.`)
    const ms = ENDS.find((x) => x.value === ends)?.ms ?? null
    try {
      const done = await block.mutateAsync({
        node: n,
        reason: why,
        notAfter: ms === null ? null : new Date(getNow() + ms).toISOString(),
      })
      g.closeModalIf(asked)
      g.flash(`${n.name} blocked · reached ${plural(done.reached, "member")}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Block {n.name}?</DialogTitle>
        <DialogDescription>
          Every member of {n.realmName} rejects it: its connections close and no traffic is relayed for it. The node
          itself is not stopped or notified.
        </DialogDescription>
      </DialogHeader>
      <p className="bg-destructive/10 p-3 text-sm/relaxed">
        The {n.realmName} admin node is granted block permission for this action only, and publishes the block to the
        realm. Offline members receive it when they reconnect. A block does not affect the credential:
        {n.revoked ? " revocation ends it permanently when the credential expires." : " revoke the node to remove it permanently."}
      </p>
      {n.genesis && (
        <p className="bg-muted p-3 text-sm/relaxed">
          {n.name} is a genesis node, and every manifest lists it as a bootstrap node. Blocking it removes it from the
          guardian realm; nodes that start while it is blocked bootstrap from the other genesis nodes.
        </p>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="block-reason">Reason</FieldLabel>
          <Input
            id="block-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              setError("")
            }}
            placeholder="Reported lost in transit"
            autoComplete="off"
            autoFocus
          />
          <FieldDescription>Recorded with the block on every member.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="block-ends">Duration</FieldLabel>
          <NativeSelect id="block-ends" value={ends} onChange={(e) => setEnds(e.target.value as typeof ends)}>
            {ENDS.map((x) => (
              <NativeSelectOption key={x.value} value={x.value}>
                {x.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {error && <ProblemText>{error}</ProblemText>}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={block.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {block.isPending ? "Blocking…" : `Block ${n.name}`}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Lifts a block, whoever issued it: members accept the node again as the unblock propagates. */
export function UnblockDialog() {
  const { g, open, n } = useBlockOverlay("unblock")
  const unblock = useUnblockNode()

  async function lift() {
    const asked = g.state.modal
    if (!n) return
    try {
      const done = await unblock.mutateAsync(n)
      g.closeModalIf(asked)
      g.flash(`${n.name} unblocked · reached ${plural(done.reached, "member")}.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Unblock {n?.name}?</DialogTitle>
          <DialogDescription>Members of {n?.realmName} accept it again as the unblock propagates.</DialogDescription>
        </DialogHeader>
        {n?.block && (
          <p className="bg-muted p-3 text-sm/relaxed">
            Blocked {ftime(n.block.since)}: “{n.block.reason}”.
            {n.revoked ? " It is still revoked; its next renewal will be refused." : ""}
          </p>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={lift} disabled={unblock.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
            {unblock.isPending ? "Unblocking…" : `Unblock ${n?.name ?? ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
