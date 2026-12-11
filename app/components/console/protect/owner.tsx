"use client"

/**
 * Who owns a node: its commissioner, until a manager transfers it to another
 * enabled person. Shown wherever the node is listed, and edited in place
 * beside it (rule 11): choosing the person and pressing Transfer is the
 * confirmation. Owning a node grants nothing.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "cn"

import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { ownerName, personName } from "@/components/console/protect/vocabulary"
import { useAccounts, useOwnerDirectory } from "@/hooks/use-accounts"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useSetNodeOwner } from "@/hooks/use-nodes"

/** The people a role may read, by id: roles with Manage access, nothing for scoped managers or users. */
export function usePeople() {
  const g = useConsole()
  return useAccounts(g.can.manage).data
}

/** A node's owner at rest, and for a manager (including scoped managers in their sub-realms) the pencil that transfers it. */
export function OwnerEdit({ n, className }: { n: NodeView; className?: string }) {
  const g = useConsole()
  const people = usePeople()
  const { editing, pencil, open, close } = useEditing()
  const name = ownerName(n.owner, people)

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <OwnerForm key="edit" n={n} onDone={close} className={className} />
      ) : (
        <motion.span key="view" {...swap} className={cn("flex min-h-6 min-w-0 items-center gap-1.5", className)}>
          <span className="min-w-0 truncate">{name}</span>
          {g.canOperateRealm(n.realm) && (
            <EditButton
              ref={pencil}
              label={`owner of ${n.name}`}
              onClick={open}
              disabled={n.revoked ? "A revoked node keeps the owner it had when it was revoked." : undefined}
            />
          )}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

function OwnerForm({ n, onDone, className }: { n: NodeView; onDone: () => void; className?: string }) {
  const g = useConsole()
  const owners = useOwnerDirectory(g.canOperateRealm(n.realm))
  const hand = useSetNodeOwner()
  const [picked, setPicked] = React.useState(n.owner.subject)
  const [error, setError] = React.useState("")

  // Only an enabled person can own a node; the current owner is listed whatever their state.
  const people = Object.values(owners.data ?? {})
    .filter((a) => a.enabled || a.id === n.owner.subject)
    .sort((a, b) => personName(a).localeCompare(personName(b)))
  const known = people.some((a) => a.id === n.owner.subject)

  async function save() {
    if (picked === n.owner.subject) return onDone()
    const to = people.find((a) => a.id === picked)
    try {
      await hand.mutateAsync({ node: n, owner: picked })
      g.flash(`Ownership of ${n.name} transferred to ${to ? personName(to) : "the new owner"}.`)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm
      label={`owner of ${n.name}`}
      onSubmit={save}
      onCancel={onDone}
      pending={hand.isPending}
      error={error || owners.error?.message || ""}
      saveLabel="Transfer"
      pendingLabel="Transferring…"
      disabled={!owners.data}
      // Clear of the tip beside its name above it, so neither crowds the other's target.
      className={cn("min-w-48 pt-1.5", className)}
    >
      {owners.data ? (
        <NativeSelect
          aria-label="Owner"
          className="w-full"
          value={picked}
          onChange={(e) => {
            setPicked(e.target.value)
            setError("")
          }}
          autoFocus
        >
          {!known && <NativeSelectOption value={n.owner.subject}>{ownerName(n.owner)}</NativeSelectOption>}
          {people.map((a) => (
            <NativeSelectOption key={a.id} value={a.id}>
              {personName(a)} · {a.username}
              {a.enabled ? "" : " · disabled"}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : (
        <span className="flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner aria-hidden className="size-3.5" />
          Loading accounts…
        </span>
      )}
    </EditForm>
  )
}
