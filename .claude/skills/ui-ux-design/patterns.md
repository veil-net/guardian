# Patterns

The composites every page shares. Each lives once in `app/components/console/`
and is reused; none touches `components/ui/`. The code is the shape to build,
written in the codebase's idiom (`cn` from `"cn"`, Base UI's `render` prop);
adapt names to what is already there before adding a file.

## Button roles

| Role | Variant | Size | Examples |
| --- | --- | --- | --- |
| The one main action of a page, dialog, sheet or step | `default` | `default`; `lg` as a phone's main action | Commission node, Next, Save, Commission and sign |
| A secondary action beside it | `outline` | same as its primary | Cancel, Back, Download manifest again, Unblock, Enable |
| An icon-only or in-row action | `ghost` | `icon-xs` (inline edit), `icon-sm` (toolbar), `icon` (row menu) | edit pencil, refresh, more |
| Cuts something off or removes it | `destructive` | `default` | Revoke, Block, Disable, Archive, Delete |
| Navigation inside text or a panel header | `link`, or a `Link` with `text-primary dark:text-sidebar-primary` | — | All nodes, Details |

- One `default` per region. Two primaries side by side means one of them is
  `outline`.
- A destructive button sits apart from the primary (the far end of a footer, or
  its own "Danger" group) and opens a confirmation that names the consequence.
- Icons lead the label (`data-icon="inline-start"`) for create and download
  actions; a pure verb ("Save", "Cancel") has none.
- Pending: `<Spinner data-icon="inline-start" />` and a present-tense label
  ("Saving…"); the button stays the same width class so nothing jumps.

## InfoTip: helper text on demand

`components/console/info-tip.tsx`. Opens on hover and keyboard focus, and on
tap, since a Base UI tooltip alone does not open on touch.

```tsx
"use client"

import * as React from "react"
import { InfoIcon } from "lucide-react"
import { cn } from "cn"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/** A short explanation behind an info icon: hover or focus on a desktop, a tap on a phone. */
export function InfoTip({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        type="button"
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          // A 16 px mark with a 32 px hit area, so a thumb finds it.
          "relative inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground outline-none after:absolute after:-inset-2 hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          className
        )}
      >
        <InfoIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-pretty">{children}</TooltipContent>
    </Tooltip>
  )
}
```

Use it beside a label, a panel title, a stat tile's label or a table head:

```tsx
<FieldLabel htmlFor="c-taints">
  Compartments
  <InfoTip label="About compartments">Machines exchange data only if one carries every compartment the other does.</InfoTip>
</FieldLabel>
```

On a control itself (an icon button, a disabled button, a truncated value) use
`Tooltip` directly with the control as the trigger.

## InlineEdit: edit where it shows

`components/console/inline-edit.tsx`. A value with a ghost pencil beside it;
the pencil swaps the value for its input, with Save and Cancel. Enter saves,
Escape cancels, focus returns to the pencil, an error stays in edit mode under
the input. The save is the mutation's `mutateAsync` from a hook, so the cache
write stays in the hook (`app/CLAUDE.md`, Mutations).

```tsx
"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon, PencilIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { swap } from "@/components/console/motion"

export function InlineEdit({
  label,
  value,
  canEdit,
  onSave,
  validate,
  children,
  className,
}: {
  /** What the value is, for the pencil's name: "Edit name". */
  label: string
  value: string
  /** The operator's role and the state allow it; otherwise no pencil at all. */
  canEdit: boolean
  onSave: (next: string) => Promise<unknown>
  /** A problem in words, or null. */
  validate?: (next: string) => string | null
  /** The value as it reads at rest. */
  children: React.ReactNode
  className?: string
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value)
  const [error, setError] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const pencil = React.useRef<HTMLButtonElement>(null)

  const close = () => {
    setEditing(false)
    setError("")
    // Back to where the operator was, once the pencil is mounted again.
    requestAnimationFrame(() => pencil.current?.focus())
  }
  const save = async () => {
    const next = draft.trim()
    if (next === value) return close()
    const problem = validate?.(next) ?? null
    if (problem) return setError(problem)
    setSaving(true)
    try {
      await onSave(next)
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <motion.form
          key="edit"
          {...swap}
          onSubmit={(e) => (e.preventDefault(), save())}
          onKeyDown={(e) => e.key === "Escape" && close()}
          className={cn("flex flex-col gap-1.5", className)}
        >
          <div className="flex items-center gap-1.5">
            <Input
              autoFocus
              aria-label={label}
              aria-invalid={!!error || undefined}
              value={draft}
              onChange={(e) => (setDraft(e.target.value), setError(""))}
              className="min-w-0 flex-1"
            />
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
              {saving ? "Saving…" : "Save"}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={close} disabled={saving}>
              Cancel
            </Button>
          </div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </motion.form>
      ) : (
        <motion.div key="view" {...swap} className={cn("group/edit flex min-w-0 items-center gap-1.5", className)}>
          {children}
          {canEdit && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    ref={pencil}
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Edit ${label}`}
                    onClick={() => (setDraft(value), setEditing(true))}
                    // At rest on a desktop it waits for hover or focus; a touch screen always shows it.
                    className="text-muted-foreground pointer-fine:opacity-0 pointer-fine:group-hover/edit:opacity-100 pointer-fine:focus-visible:opacity-100"
                  />
                }
              >
                <PencilIcon />
              </TooltipTrigger>
              <TooltipContent>Edit {label}</TooltipContent>
            </Tooltip>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
```

- A textarea, a select or a chip group takes the same shape: swap `Input` for
  `Textarea`, `NativeSelect`, or a `ChipsEdit` (compartments, networks) that
  edits a list and saves it once.
- A section edited as a group (Compartments, Networks in the node sheet) puts
  its pencil in the section's header row, beside the title, and swaps the whole
  section.
- After a save, the toast (`g.flash`) says what happened in a few words:
  "office renamed to hq".

## Steps: complex flows one group at a time

`components/console/steps.tsx`. A header that shows where the operator is, one
step's fields, and a footer that moves.

```tsx
"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon } from "lucide-react"
import { cn } from "cn"

import { Progress } from "@/components/ui/progress"
import { stepMotion } from "@/components/console/motion"

export interface Step {
  id: string
  label: string
}

/** Where the operator is: numbered steps on a wide screen, "Step 2 of 4 · Identity" on a phone. */
export function StepsHeader({ steps, at, onGo }: { steps: Step[]; at: number; onGo: (i: number) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <ol className="hidden items-center gap-2 sm:flex">
        {steps.map((s, i) => (
          <li key={s.id} className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              disabled={i > at}
              aria-current={i === at ? "step" : undefined}
              onClick={() => onGo(i)}
              className={cn(
                "flex min-w-0 items-center gap-2 text-xs outline-none focus-visible:underline disabled:cursor-default",
                i === at ? "font-semibold text-foreground" : i < at ? "text-foreground" : "text-muted-foreground"
              )}
            >
              <span
                className={cn(
                  "inline-flex size-5 shrink-0 items-center justify-center font-mono",
                  i < at ? "bg-primary text-primary-foreground" : i === at ? "ring-1 ring-primary" : "ring-1 ring-border"
                )}
              >
                {i < at ? <CheckIcon className="size-3" /> : i + 1}
              </span>
              <span className="truncate">{s.label}</span>
            </button>
            {i < steps.length - 1 && <span aria-hidden className="h-px min-w-3 flex-1 bg-border" />}
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground sm:hidden">
        Step {at + 1} of {steps.length} · <span className="font-medium text-foreground">{steps[at].label}</span>
      </p>
      <Progress value={((at + 1) / steps.length) * 100} aria-label="Progress" />
    </div>
  )
}

/** One step's body, sliding the way the operator moved. */
export function StepBody({ at, dir, children }: { at: number; dir: 1 | -1; children: React.ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false} custom={dir}>
      <motion.div key={at} custom={dir} {...stepMotion} className="flex flex-col gap-4">
        {children}
      </motion.div>
    </AnimatePresence>
  )
}
```

The dialog that uses it keeps `at`, `dir` and the form in `useState`:

- Footer: `Back` (`outline`, hidden on the first step), `Next` (`default`), and
  on the last step the action named for what it does (`default`). `Cancel` is
  the dialog's close (`ghost`), left of the rest.
- `Next` runs the step's own check and shows the problem under its fields;
  it never moves on with an error.
- The last step is a review: every choice as a `FactList`, each group with an
  "Edit" link that jumps back to its step.
- The dialog keeps `max-h-[calc(100dvh-3rem)]` with the body scrolling and
  header and footer pinned; on a phone it fills the width.

Today's flows as steps:

| Flow | Steps |
| --- | --- |
| Commission a node | Realm · Identity (name; public address or compartments and address) · Options (description, flow records) · Review |
| New sub-realm | Name and description · Range · Review |
| Create account | Person (username, name, email) · Role · Review → the one-time password |
| Control credential | Realm and lifetime · Review → the credential |

## Table toolbar: search, filters, refresh, pager

`components/console/data-toolbar.tsx`, over every table rule 9 covers, with
`DataPager` (already in `data-pager.tsx`) under it.

```tsx
<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
  <InputGroup className="w-full sm:w-64">
    <InputGroupAddon><SearchIcon className="size-3.5" /></InputGroupAddon>
    <InputGroupInput type="search" value={query} onChange={…} placeholder="Name, address or AnchorID" aria-label="Search nodes" />
  </InputGroup>
  <Segmented label="Filter nodes" value={filter} onValueChange={setFilter} items={…counts} className="max-w-full overflow-x-auto" />
  {/* Column filters a Segmented cannot hold: a NativeSelect each, labelled. */}
  <NativeSelect size="sm" aria-label="Realm" value={realm} onChange={…}>…</NativeSelect>
  <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
    <span aria-live="polite">Updated {ago}</span>
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Refresh" onClick={refresh} disabled={pending} />}>
        <RefreshCwIcon className={cn(pending && "animate-spin")} />
      </TooltipTrigger>
      <TooltipContent>Refresh</TooltipContent>
    </Tooltip>
  </div>
</div>
```

The refresh is a hook in `hooks/` (components may not hold the query client).
It refetches exactly the queries the table reads, never the whole cache:

```ts
/** Reads `keys` again now, for a refresh button: pending while they are in flight. */
function useRefresh(keys: QueryKey[]) {
  const client = useQueryClient()
  const [pending, setPending] = React.useState(false)
  const refresh = async () => {
    setPending(true)
    try {
      await Promise.all(keys.map((queryKey) => client.refetchQueries({ queryKey, exact: true })))
    } finally {
      setPending(false)
    }
  }
  return { refresh, pending }
}
```

"Updated" reads the newest `dataUpdatedAt` of those queries, which the same
hook can return. Polling still comes only from `FleetPoller`.

## Phone list

A table rule 10 turns into cards below `md`. Both render; CSS shows one, and
e2e locators skip the hidden one (`display: none` leaves the accessibility
tree).

```tsx
<ul className="divide-y md:hidden">
  {pageRows.map((n) => (
    <li key={n.id}>
      <button type="button" onClick={() => g.openNode(n.id)} aria-label={`Open ${n.name}`}
        className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left outline-none active:bg-muted focus-visible:bg-muted">
        <StatusDot tone={n.dotTone} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{n.name}</span>
          <span className="block truncate font-mono text-xs text-muted-foreground">{n.realmName} · {n.addrShown ?? "—"}</span>
        </span>
        <span className={cn("shrink-0 text-xs font-medium", toneText[n.credTone])}>{n.credLabel}</span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  ))}
</ul>
<Table className="max-md:hidden">…</Table>
```

The card shows the name, the state, one or two key facts and the one figure
that needs attention; the rest is in the sheet it opens.

## Motion

`components/console/motion.tsx`, the one place durations and easings live.

```tsx
"use client"

import { MotionConfig, type Transition } from "motion/react"

const ease: Transition["ease"] = [0.2, 0, 0, 1]

/** Mounted once around the console: a reader who asked for less motion gets fades only. */
export function ConsoleMotion({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user" transition={{ duration: 0.2, ease }}>{children}</MotionConfig>
}

/** A page or panel arriving. */
export const enter = { initial: { opacity: 0, y: 4 }, animate: { opacity: 1, y: 0 } }

/** One state giving way to another in place: view and edit, a value and its spinner. */
export const swap = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.15 },
}

/** A step sliding in from the side the operator moved to. */
export const stepMotion = {
  variants: {
    from: (dir: 1 | -1) => ({ opacity: 0, x: 16 * dir }),
    at: { opacity: 1, x: 0 },
    to: (dir: 1 | -1) => ({ opacity: 0, x: -16 * dir }),
  },
  initial: "from",
  animate: "at",
  exit: "to",
  transition: { duration: 0.18, ease },
}

/** A section opening and closing. */
export const reveal = {
  initial: { height: 0, opacity: 0 },
  animate: { height: "auto", opacity: 1 },
  exit: { height: 0, opacity: 0 },
}
```

- `Page` in `primitives.tsx` swaps its `animate-in` classes for
  `<motion.div {...enter}>`.
- `ConsoleMotion` wraps the console inside `app/(console)/layout.tsx`.
- Never animate a row or figure because a poll changed it; never use `layout`
  on table rows that re-render every poll.
