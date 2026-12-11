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
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConsequenceList } from "@/components/console/consequence-list"
import { ProblemText } from "@/components/console/form-field"
import { Eyebrow } from "@/components/console/primitives"
import { useLatest } from "@/hooks/use-latest"
import { useDeleteNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { daysLeft, fdate } from "@/lib/guardian/format"
import type { ConfluxNode } from "@/lib/guardian/types"

/** Permanently deletes a revoked (retired) node after typing its name to confirm. */
export function DeleteNodeDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "delete-node" ? modal : null
  const [shown, forget] = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="sm:max-w-lg">{node && <DeleteNodeForm key={node.id} n={node} />}</DialogContent>
    </Dialog>
  )
}

function DeleteNodeForm({ n }: { n: ConfluxNode }) {
  const g = useConsole()
  const [typed, setTyped] = React.useState("")
  const [error, setError] = React.useState("")
  const remove = useDeleteNode()
  const realm = g.realmById(n.realm)
  const realmName = realm ? g.realmLabel(realm) : n.realm
  const matches = typed === n.name
  const off = typed.length > 0 && !n.name.startsWith(typed)
  const unexpired = daysLeft(n.notAfter) >= 0

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    if (!matches) return
    setError("")
    try {
      await remove.mutateAsync(n)
      g.closeModalIf(asked)
      if (g.state.drawer === n.id) g.closeNode()
      g.flash(`${n.name} deleted.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <Eyebrow>Revoked node · {realmName}</Eyebrow>
        <DialogTitle>
          Delete <span className="font-mono">{n.name}</span>?
        </DialogTitle>
        <DialogDescription>
          Permanently removes this revoked node and its local records from Guardian.
        </DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          {
            key: "removed",
            when: "Removed",
            what: "The node record, its renewal history, and its PQC inventory flows are deleted.",
          },
          {
            key: "kept",
            when: "Audit log",
            what: `Control activity, including this deletion, stays on ${realmName}’s record.`,
          },
          ...(unexpired
            ? [
                {
                  key: "cred",
                  when: fdate(n.notAfter),
                  what: "Its revoked credential still verifies until this date unless the node is blocked.",
                },
              ]
            : []),
          {
            key: "undo",
            when: "Undo",
            what: "Not possible. This permanently removes the retired node.",
          },
        ]}
      />
      <Field>
        <FieldLabel htmlFor="delete-node-confirm">
          Type <span className="font-mono">{n.name}</span> to confirm
        </FieldLabel>
        <Input
          id="delete-node-confirm"
          className="font-mono"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value)
            setError("")
          }}
          aria-describedby="delete-node-hint"
          autoComplete="off"
          autoFocus
        />
        <p id="delete-node-hint" className="flex min-h-4 items-center gap-1.5 text-xs text-muted-foreground">
          {matches && <CheckIcon aria-hidden className="size-3.5 text-primary dark:text-sidebar-primary" />}
          {matches
            ? "Matches."
            : off
              ? `Does not match ${n.name}. The name is case-sensitive.`
              : "Case-sensitive. The button is enabled when the name matches."}
        </p>
      </Field>
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          variant="destructive"
          disabled={!matches || remove.isPending}
          focusableWhenDisabled
          aria-describedby="delete-node-hint"
          className="data-disabled:opacity-50"
        >
          {remove.isPending ? "Deleting…" : "Delete node"}
        </Button>
      </DialogFooter>
    </form>
  )
}
