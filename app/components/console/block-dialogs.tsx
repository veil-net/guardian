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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useBlockNode, useUnblockNode } from "@/hooks/use-control"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { ftime, getNow } from "@/lib/guardian/format"

/** How long a block lasts: until somebody lifts it, or for a while. */
const ENDS = [
  { value: "never", label: "Until it is unblocked", ms: null },
  { value: "1h", label: "For an hour", ms: 3_600_000 },
  { value: "1d", label: "For a day", ms: 86_400_000 },
  { value: "7d", label: "For seven days", ms: 7 * 86_400_000 },
  { value: "30d", label: "For thirty days", ms: 30 * 86_400_000 },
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
 * and publishes it, and every member treats the node as an outsider. The
 * machine is not touched and is told nothing.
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
    if (!why) return setError("Say why. The reason travels with the block to every member, for whoever lists it.")
    if (new TextEncoder().encode(why).length > REASON_BYTES)
      return setError(`A reason is at most ${REASON_BYTES} bytes — anchor carries no more.`)
    const ms = ENDS.find((x) => x.value === ends)?.ms ?? null
    try {
      const done = await block.mutateAsync({
        node: n,
        reason: why,
        notAfter: ms === null ? null : new Date(getNow() + ms).toISOString(),
      })
      g.closeModalIf(asked)
      g.flash(`${n.name} blocked · reached ${done.reached} member${done.reached === 1 ? "" : "s"} as it spread.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Block {n.name}?</DialogTitle>
        <DialogDescription>
          Every member of {n.realmName} treats it as an outsider: its connections close and nothing is carried for it.
          The machine is not stopped and is told nothing.
        </DialogDescription>
      </DialogHeader>
      <p className="bg-destructive/10 p-3 text-sm/relaxed">
        {n.realmName}&apos;s admin node is given the block power for this action alone, and publishes the block to the
        realm. A member that is away is handed it when it is back, and a block does not touch the credential —
        {n.revoked ? " revocation still ends it for good when its window runs out." : " revoke it to stop it for good."}
      </p>
      {n.genesis && (
        <p className="bg-muted p-3 text-sm/relaxed">
          {n.name} is a genesis node: every manifest lists it to bootstrap from. Blocking it shuts it out of the guardian
          realm, and machines that start while it is blocked bootstrap from the others.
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
          <FieldDescription>Listed with the block on every member, so whoever lifts it knows why.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="block-ends">Ends</FieldLabel>
          <NativeSelect id="block-ends" value={ends} onChange={(e) => setEnds(e.target.value as typeof ends)}>
            {ENDS.map((x) => (
              <NativeSelectOption key={x.value} value={x.value}>
                {x.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {error && <FieldError>{error}</FieldError>}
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

/** Lifts a block, whoever issued it: the node is a member again as the unblock spreads. */
export function UnblockDialog() {
  const { g, open, n } = useBlockOverlay("unblock")
  const unblock = useUnblockNode()

  async function lift() {
    const asked = g.state.modal
    if (!n) return
    try {
      const done = await unblock.mutateAsync(n)
      g.closeModalIf(asked)
      g.flash(`${n.name} unblocked · reached ${done.reached} member${done.reached === 1 ? "" : "s"} as it spread.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Unblock {n?.name}?</DialogTitle>
          <DialogDescription>It is a member of {n?.realmName} again on each member as the unblock reaches it.</DialogDescription>
        </DialogHeader>
        {n?.block && (
          <p className="bg-muted p-3 text-sm/relaxed">
            Blocked {ftime(n.block.since)} — “{n.block.reason}”.
            {n.revoked ? " It is still revoked: its next renewal will be refused." : ""}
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
