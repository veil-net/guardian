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
import { useMoveTaints, useNodeCompartments, useNodeSubnets, useSetSubnets } from "@/hooks/use-control"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import type { ApiCompartments, ApiSubnets } from "@/lib/guardian/api-types"
import { ftime, short } from "@/lib/guardian/format"
import { splitList, taintsProblem } from "@/lib/guardian/taints"

/** The node a dialog here was opened for, kept through the closing animation. */
function useNodeOverlay(kind: "taints" | "subnets") {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown] = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return { g, open: mine !== null, n: node ? g.nodeView(node) : undefined }
}

/** A set of compartments as a person reads it. */
export function describeTaints(taints: string[]) {
  return taints.length ? taints.join(", ") : "the realm’s default compartment"
}

/** Where a node sits now: where it was moved, or else where it was commissioned. */
export function currentTaints(c: ApiCompartments) {
  return c.moved ? c.moved.taints : c.commissioned
}

/**
 * Moves a node to other compartments: its realm's admin node is given taint
 * for the length of it and sends a Taints order, which the machine writes down,
 * moves to and publishes. Its credential, and every renewal, keep the set it
 * was commissioned with.
 */
export function CompartmentsDialog() {
  const { g, open, n } = useNodeOverlay("taints")
  const compartments = useNodeCompartments(n, open && g.can.realm)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">
        {n &&
          (compartments.data ? (
            <CompartmentsForm key={compartments.data.moved?.gen ?? "0"} n={n} c={compartments.data} />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Compartments of {n.name}</DialogTitle>
                <DialogDescription>
                  {compartments.error ? compartments.error.message : "Reading where it sits…"}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
              </DialogFooter>
            </>
          ))}
      </DialogContent>
    </Dialog>
  )
}

function CompartmentsForm({ n, c }: { n: NodeView; c: ApiCompartments }) {
  const g = useConsole()
  const now = currentTaints(c)
  const [typed, setTyped] = React.useState(now.join(", "))
  const [error, setError] = React.useState("")
  const move = useMoveTaints()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const taints = splitList(typed)
    const problem = taintsProblem(taints)
    if (problem) return setError(problem)
    try {
      await move.mutateAsync({ node: n, taints })
      g.closeModalIf(asked)
      g.flash(`${n.name} moved to ${describeTaints(taints)} · every member of ${n.realmName} holds it there as the move spreads.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Compartments of {n.name}</DialogTitle>
        <DialogDescription>
          Machines in {n.realmName} exchange data only if one carries every taint the other does. A move takes effect on
          {` ${n.name}`} and on every member as it spreads, without a restart.
        </DialogDescription>
      </DialogHeader>
      <dl className="grid gap-1.5 bg-muted p-3 text-xs">
        <div className="flex gap-2.5">
          <dt className="w-28 shrink-0 text-foreground/60">Now in</dt>
          <dd className="min-w-0 font-mono wrap-anywhere">{describeTaints(now)}</dd>
        </div>
        {c.moved && (
          <div className="flex gap-2.5">
            <dt className="w-28 shrink-0 text-foreground/60">Moved</dt>
            <dd className="min-w-0 font-mono wrap-anywhere">
              {ftime(c.moved.at)} · {c.moved.by} · generation {c.moved.gen}
            </dd>
          </div>
        )}
        <div className="flex gap-2.5">
          <dt className="w-28 shrink-0 text-foreground/60">Commissioned in</dt>
          <dd className="min-w-0 font-mono wrap-anywhere">{describeTaints(c.commissioned)}</dd>
        </div>
      </dl>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="move-taints">Taints</FieldLabel>
          <Input
            id="move-taints"
            className="font-mono"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              setError("")
            }}
            placeholder="empty: the realm’s default compartment"
            autoComplete="off"
            autoFocus
          />
          <FieldDescription>
            Comma-separated, the whole set. Its credential is untouched and renews with what it was commissioned in; a
            machine rebuilt from its manifest starts there again.
            {c.moved && (
              <>
                {" "}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => setTyped(c.commissioned.join(", "))}
                >
                  Use the commissioned set
                </button>
              </>
            )}
          </FieldDescription>
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={move.isPending}>
          {move.isPending ? "Moving…" : `Move ${n.name}`}
        </Button>
      </DialogFooter>
    </form>
  )
}

const SOURCE: Record<ApiSubnets["source"], string> = {
  machine: "its own configuration",
  console: "this console",
  cli: "an operator’s CLI",
}

/** Whose list a node serves, and since when. */
function sourceOf(s: ApiSubnets) {
  const who = s.source === "cli" && s.by ? `${SOURCE.cli} (${short(s.by)})` : SOURCE[s.source]
  return s.at ? `${who} · ${ftime(s.at)}` : who
}

/**
 * What a node serves to its realm: read from the machine through its realm's
 * admin node when the dialog opens, and overwritten whole by a Subnets order.
 * The machine has the last word — `conflux up --subnet` there replaces it.
 */
export function NetworksDialog() {
  const { g, open, n } = useNodeOverlay("subnets")
  const subnets = useNodeSubnets(n, open && g.can.commission)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-lg">
        {n &&
          (subnets.data ? (
            <NetworksForm key={subnets.data.at ?? "machine"} n={n} s={subnets.data} />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Networks {n.name} serves</DialogTitle>
                <DialogDescription>
                  {subnets.error ? subnets.error.message : `Asking ${n.name} through ${n.realmName}’s admin node…`}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
              </DialogFooter>
            </>
          ))}
      </DialogContent>
    </Dialog>
  )
}

function NetworksForm({ n, s }: { n: NodeView; s: ApiSubnets }) {
  const g = useConsole()
  const [typed, setTyped] = React.useState(s.entries.join(", "))
  const [error, setError] = React.useState("")
  const set = useSetSubnets()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const subnets = splitList(typed)
    if (subnets.length > 64) return setError("A machine serves at most 64 entries.")
    if (new Set(subnets).size !== subnets.length) return setError("An entry is named twice.")
    try {
      const done = await set.mutateAsync({ node: n, subnets })
      g.closeModalIf(asked)
      const offered = done.offered.length ? done.offered.join(", ") : "nothing"
      g.flash(`${n.name} serves ${offered} to ${n.realmName}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Networks {n.name} serves</DialogTitle>
        <DialogDescription>
          Every member of {n.realmName} reaches these networks through {n.name}, which forwards for them onto the
          networks the machine is on.
        </DialogDescription>
      </DialogHeader>
      <dl className="grid gap-1.5 bg-muted p-3 text-xs">
        <div className="flex gap-2.5">
          <dt className="w-24 shrink-0 text-foreground/60">Serving now</dt>
          <dd className="min-w-0 font-mono wrap-anywhere">{s.offered.length ? s.offered.join(", ") : "nothing"}</dd>
        </div>
        {s.withheld.length > 0 && (
          <div className="flex gap-2.5">
            <dt className="w-24 shrink-0 text-foreground/60">Withheld</dt>
            <dd className="min-w-0 font-mono wrap-anywhere">
              {s.withheld.join(", ")} · the machine was on none of these when it started
            </dd>
          </div>
        )}
        <div className="flex gap-2.5">
          <dt className="w-24 shrink-0 text-foreground/60">List from</dt>
          <dd className="min-w-0 font-mono wrap-anywhere">{sourceOf(s)}</dd>
        </div>
      </dl>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="serve-subnets">Serve</FieldLabel>
          <Input
            id="serve-subnets"
            className="font-mono"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              setError("")
            }}
            placeholder="empty: serve nothing"
            autoComplete="off"
            autoFocus
          />
          <FieldDescription>
            Comma-separated: interface names, private networks the machine is on, or{" "}
            <span className="font-mono">*</span> for every one. Bind one to compartments as{" "}
            <span className="font-mono">lan0@finance</span>. Replaces the whole list and is kept across restarts.
          </FieldDescription>
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={set.isPending}>
          {set.isPending ? "Sending…" : splitList(typed).length ? "Serve these" : "Serve nothing"}
        </Button>
      </DialogFooter>
    </form>
  )
}
