"use client"

/**
 * Where each node sits and who it can reach, as one grid: a row a node, its
 * compartments edited in place, and a cell for every other node saying whether
 * the two exchange data (one carries every compartment the other carries).
 * While a row's compartments are being edited the grid already shows what the
 * typed set would do, cell by cell and in its summary, before Move sends it.
 * A grid that must stay a grid: on a narrow screen it scrolls in its own box.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { InfoTip } from "@/components/console/info-tip"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { currentTaints } from "@/components/console/node-controls"
import { PanelHeader, StatusDot } from "@/components/console/primitives"
import { useMoveTaints } from "@/hooks/use-control"
import { useConsole, type NodeView, type RealmView } from "@/hooks/use-console"
import type { ApiRealmCompartments } from "@/lib/guardian/api-types"
import { ago, plural } from "@/lib/guardian/format"
import { splitList, taintsProblem } from "@/lib/guardian/taints"

/** Whether two nodes exchange data: one must carry every compartment the other does. */
export function exchange(a: string[], b: string[]) {
  return a.every((x) => b.includes(x)) || b.every((x) => a.includes(x))
}

/** The most nodes the grid draws: past it, a grid is no longer read at a glance. */
const GRID_MAX = 16

/** The pairs of nodes that cannot exchange data, each counted once. */
function apartPairs(sets: string[][]) {
  let n = 0
  for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) if (!exchange(sets[i], sets[j])) n++
  return n
}

interface Draft {
  nodeId: string
  typed: string
}

export function ReachGrid({ r, rows }: { r: RealmView; rows: ApiRealmCompartments[] }) {
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const drawn = rows.slice(0, GRID_MAX)
  // Where each node sits, with the row being edited where its typed set would put it.
  const setOf = (c: ApiRealmCompartments) => (draft?.nodeId === c.nodeId ? splitList(draft.typed) : currentTaints(c))
  const now = rows.map(currentTaints)
  const shown = rows.map(setOf)
  const groups = new Set(now.flat())
  const apartNow = apartPairs(now)
  const apartThen = apartPairs(shown)
  const summary = draft
    ? apartThen > apartNow
      ? `Preview: ${plural(apartThen - apartNow, "pair")} could no longer exchange data`
      : apartThen < apartNow
        ? `Preview: ${plural(apartNow - apartThen, "pair")} could exchange data again`
        : apartThen
          ? "Preview: no change to who can reach whom"
          : `Preview: all ${rows.length} nodes can still reach each other`
    : `${plural(rows.length, "node")} in ${groups.size || "the default"} ${groups.size > 1 ? "compartments" : "compartment"} · ${
        apartNow ? `${plural(apartNow, "pair")} cannot exchange data` : "all can reach each other"
      }`

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Compartments and reachability
            <InfoTip label="How compartments control reachability">
              Signed by the realm&apos;s admin node and enforced by every member. Two nodes exchange data only when one
              carries every compartment the other carries. Moving a node requires no restart.
            </InfoTip>
          </span>
        }
        meta={
          <span className="flex items-center gap-1.5">
            <StatusDot tone={(draft ? apartThen : apartNow) ? "muted" : "ok"} className="size-2" />
            {summary}
          </span>
        }
      />
      {/* Relative, so the words for a screen reader stay inside the box that scrolls; focusable, so a keyboard can scroll it too. */}
      <div
        role="region"
        aria-label={`Compartments and reachability in ${r.label}`}
        tabIndex={0}
        className="relative overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <table aria-label={`Nodes in ${r.label} that can exchange data`} className="w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th scope="col" className="w-32 border-b px-1.5 pt-3 pb-2 pl-4 text-left align-bottom font-medium text-muted-foreground">
                Node
              </th>
              <th scope="col" className="min-w-64 border-b px-1.5 pt-3 pb-2 text-left align-bottom font-medium text-muted-foreground">
                Compartments
              </th>
              {drawn.map((c, i) => (
                <th
                  key={c.nodeId}
                  scope="col"
                  className={cn("w-19 border-b px-1 pt-3 pb-2 text-center align-bottom font-mono font-normal whitespace-nowrap text-muted-foreground", i === drawn.length - 1 && "pr-4")}
                >
                  <span className="sr-only">Can exchange data with </span>
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {drawn.map((a) => (
              <GridRow
                key={a.nodeId}
                r={r}
                c={a}
                drawn={drawn}
                setOf={setOf}
                draft={draft?.nodeId === a.nodeId ? draft : null}
                onDraft={setDraft}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-4.5 gap-y-2 px-4 py-2.5 text-xs text-foreground/60">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-3.5 bg-sidebar-primary/12 ring-1 ring-border ring-inset" />
          Can exchange data
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-3.5 ring-1 ring-border ring-inset" />
          Cannot exchange data
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-3.5 bg-muted ring-1 ring-border ring-inset" />
          Same node
        </span>
        <span className="ml-auto">
          Two nodes exchange data when one carries every compartment the other carries.
          {rows.length > GRID_MAX && ` First ${GRID_MAX} of ${rows.length} nodes shown.`}
        </span>
      </div>
    </Card>
  )
}

function GridRow({
  r,
  c,
  drawn,
  setOf,
  draft,
  onDraft,
}: {
  r: RealmView
  c: ApiRealmCompartments
  drawn: ApiRealmCompartments[]
  setOf: (c: ApiRealmCompartments) => string[]
  draft: Draft | null
  onDraft: (d: Draft | null) => void
}) {
  const g = useConsole()
  const node = g.nodeById(c.nodeId)
  const n = node ? g.nodeView(node) : undefined
  const canMove = g.can.realm && !g.cliControl && !!n && !n.revoked
  const { pencil, open, close } = useEditing()
  const mine = setOf(c)
  const taints = currentTaints(c)

  return (
    <tr className={cn("[&>*]:border-b", draft ? "bg-muted/70" : "hover:bg-muted/50")}>
      <th scope="row" className="px-1.5 py-1.5 pl-4 text-left align-middle font-normal">
        {n ? (
          <button
            type="button"
            onClick={() => g.openNode(n.id)}
            className="cursor-pointer truncate font-mono text-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:underline"
          >
            <span className="sr-only">Open </span>
            {c.name}
          </button>
        ) : (
          <span className="font-mono text-sm font-medium">{c.name}</span>
        )}
      </th>
      <td className="px-1.5 py-1.5 align-middle">
        <AnimatePresence mode="wait" initial={false}>
          {draft && n ? (
            <MoveForm
              key="edit"
              r={r}
              n={n}
              c={c}
              typed={draft.typed}
              onType={(typed) => onDraft({ nodeId: c.nodeId, typed })}
              onDone={() => {
                onDraft(null)
                close()
              }}
            />
          ) : (
            <motion.span key="view" {...swap} className="flex min-h-8 flex-wrap items-center gap-1.5">
              {taints.length ? (
                taints.map((t) => (
                  <span key={t} className="bg-muted px-2 py-0.5 font-mono text-foreground">
                    {t}
                  </span>
                ))
              ) : (
                <span>Default compartment</span>
              )}
              <span className="text-muted-foreground">{c.moved ? `moved ${ago(c.moved.at)}` : "as commissioned"}</span>
              {canMove && (
                <EditButton
                  ref={pencil}
                  label={`compartments of ${c.name}`}
                  onClick={() => {
                    onDraft({ nodeId: c.nodeId, typed: taints.join(", ") })
                    open()
                  }}
                />
              )}
            </motion.span>
          )}
        </AnimatePresence>
      </td>
      {drawn.map((b, i) => {
        const self = b.nodeId === c.nodeId
        const yes = !self && exchange(mine, setOf(b))
        return (
          <td key={b.nodeId} className={cn("px-1 py-1.5 align-middle", i === drawn.length - 1 && "pr-4")}>
            <span
              className={cn(
                "flex h-8 items-center justify-center ring-1 ring-border ring-inset",
                self ? "bg-muted" : yes && "bg-sidebar-primary/12"
              )}
            >
              {self ? (
                <span className="sr-only">Same node</span>
              ) : (
                <>
                  {yes ? (
                    <CheckIcon aria-hidden className="size-3.5 text-primary dark:text-sidebar-primary" />
                  ) : (
                    <span aria-hidden className="text-muted-foreground">
                      –
                    </span>
                  )}
                  <span className="sr-only">{yes ? "can exchange data" : "cannot exchange data"}</span>
                </>
              )}
            </span>
          </td>
        )
      })}
    </tr>
  )
}

/**
 * The row's compartments as an input, its set lifted to the grid so every cell
 * previews it; Move sends it through the realm's admin node.
 */
function MoveForm({
  r,
  n,
  c,
  typed,
  onType,
  onDone,
}: {
  r: RealmView
  n: NodeView
  c: ApiRealmCompartments
  typed: string
  onType: (typed: string) => void
  onDone: () => void
}) {
  const g = useConsole()
  const [error, setError] = React.useState("")
  const move = useMoveTaints()

  async function save() {
    const taints = splitList(typed)
    const problem = taintsProblem(taints)
    if (problem) return setError(problem)
    try {
      await move.mutateAsync({ node: n, taints })
      g.flash(`${n.name} moved to ${taints.length ? taints.join(", ") : "the default compartment"}. The change propagates to every member of ${r.label}.`)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm
      label={`compartments of ${c.name}`}
      onSubmit={save}
      onCancel={onDone}
      pending={move.isPending}
      error={error}
      saveLabel="Move"
      pendingLabel="Moving…"
      className="py-1"
      aside={
        c.moved && (
          <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => onType(c.commissioned.join(", "))}>
            Use commissioned set
          </button>
        )
      }
    >
      <Input
        aria-label="Compartments"
        aria-invalid={error ? true : undefined}
        className="h-7 w-56 max-w-full font-mono text-xs"
        value={typed}
        onChange={(e) => {
          onType(e.target.value)
          setError("")
        }}
        placeholder="Empty for the default compartment"
        autoComplete="off"
        autoFocus
      />
      <span className="text-muted-foreground">
        Comma-separated · commissioned in <span className="font-mono">{c.commissioned.join(", ") || "the default compartment"}</span> · the
        grid shows the result before the move
      </span>
    </EditForm>
  )
}
