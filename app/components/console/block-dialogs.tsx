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
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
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

/** The node a block dialog was opened for, kept through the closing animation and forgotten once closed. */
function useBlockOverlay(kind: "block" | "unblock") {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown, forget] = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return { g, open: mine !== null, forget, n: node ? g.nodeView(node) : undefined }
}

/**
 * Blocks a node: its realm's admin node is given block for the length of this
 * and publishes it, and every member rejects the node. The node itself is not
 * touched and is not notified.
 */
export function BlockDialog() {
  const { g, open, forget, n } = useBlockOverlay("block")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        {n && <BlockForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function BlockForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const [reason, setReason] = React.useState(n.revoked ? `Revoked ${n.name}` : "")
  const [ends, setEnds] = React.useState<(typeof ENDS)[number]["value"]>("never")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const block = useBlockNode()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const why = reason.trim()
    if (!why) {
      return setProblem({ field: "block-reason", message: "Enter a reason. It is distributed with the block to every member." })
    }
    if (new TextEncoder().encode(why).length > REASON_BYTES) {
      return setProblem({ field: "block-reason", message: `The reason can be at most ${REASON_BYTES} bytes.` })
    }
    setProblem(null)
    setError("")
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
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Block {n.name}?</DialogTitle>
        <DialogDescription>
          Every member of {n.realmName} rejects it immediately. The node itself is not stopped or notified.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              {
                key: "now",
                when: "Now",
                what: `The ${n.realmName} admin node publishes the block; every member closes connections and refuses traffic for ${n.name}. Offline members receive it when they reconnect.`,
              },
              {
                key: "expiry",
                when: "Credential",
                what: n.revoked
                  ? "Revocation still ends the credential permanently when it expires."
                  : "A block does not revoke the credential; revoke the node to remove it permanently.",
              },
              { key: "undo", when: "Undo", what: "Unblock the node from its sheet or the realm page." },
            ]}
          />
          {n.genesis && (
            <p className="bg-muted p-3 text-xs/relaxed text-foreground/80">
              {n.name} is a genesis node, and every manifest lists it as a bootstrap node. Nodes that start while it is
              blocked bootstrap from the other genesis nodes.
            </p>
          )}
          <FieldGroup>
            <FormField
              id="block-reason"
              label="Reason"
              hint="Recorded with the block on every member."
              problem={problemOf(problem, "block-reason")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value)
                    setProblem(null)
                    setError("")
                  }}
                  placeholder="Reported lost in transit"
                  autoComplete="off"
                  autoFocus
                />
              )}
            </FormField>
            <FormField id="block-ends" label="Duration">
              {(aria) => (
                <NativeSelect {...aria} value={ends} onChange={(e) => setEnds(e.target.value as typeof ends)}>
                  {ENDS.map((x) => (
                    <NativeSelectOption key={x.value} value={x.value}>
                      {x.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            {error && <ProblemText>{error}</ProblemText>}
          </FieldGroup>
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={block.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {block.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {block.isPending ? "Blocking…" : `Block ${n.name}`}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Lifts a block, whoever issued it: members accept the node again as the unblock propagates. */
export function UnblockDialog() {
  const { g, open, forget, n } = useBlockOverlay("unblock")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {n && <UnblockForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function UnblockForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const unblock = useUnblockNode()
  const [error, setError] = React.useState("")

  async function lift() {
    const asked = g.state.modal
    setError("")
    try {
      const done = await unblock.mutateAsync(n)
      g.closeModalIf(asked)
      g.flash(`${n.name} unblocked · reached ${plural(done.reached, "member")}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Unblock {n.name}?</DialogTitle>
        <DialogDescription>Members of {n.realmName} accept it again as the unblock propagates.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          {n.block && (
            <p className="bg-muted p-3 text-sm/relaxed">
              Blocked {ftime(n.block.since)}: “{n.block.reason}”.
              {n.revoked ? " It is still revoked; its next renewal will be refused." : ""}
            </p>
          )}
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button onClick={() => void lift()} disabled={unblock.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {unblock.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {unblock.isPending ? "Unblocking…" : `Unblock ${n.name}`}
        </Button>
      </DialogFooter>
    </>
  )
}
