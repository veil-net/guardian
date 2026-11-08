"use client"

/**
 * A flow with more than one group of decisions, one group at a time: a header
 * that says where the operator is, the step's own fields, and a footer that
 * moves. `StepsForm` is the whole dialog body; the dialog keeps the step
 * (`useSteps`) and the form in its own state, and checks each step before
 * letting the operator on. `StepsReview` is the last step's list of choices.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon, TriangleAlertIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FieldError } from "@/components/ui/field"
import { Meter, Note } from "@/components/console/primitives"
import { stepMotion } from "@/components/console/motion"

/** The `DialogContent` classes of a dialog that holds a `StepsForm`: header, steps, a scrolling body, the footer. */
export const stepsDialog = "max-h-[calc(100dvh-3rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-xl"

export interface Step {
  id: string
  label: string
}

/**
 * Numbered steps on a wide screen, "Step 2 of 4 · Identity" on a phone, and the
 * progress under both. A step already done is a way back to it.
 */
export function StepsHeader({ steps, at, onGo }: { steps: Step[]; at: number; onGo: (i: number) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <ol className="hidden items-center gap-2 sm:flex">
        {steps.map((s, i) => (
          <li key={s.id} className="flex min-w-0 flex-1 items-center gap-2 last:flex-none">
            <button
              type="button"
              disabled={i >= at}
              aria-current={i === at ? "step" : undefined}
              aria-label={i < at ? `Back to ${s.label}` : undefined}
              onClick={() => onGo(i)}
              className={cn(
                "flex min-w-0 items-center gap-2 text-xs outline-none enabled:cursor-pointer enabled:hover:underline focus-visible:underline",
                i === at ? "font-semibold text-foreground" : i < at ? "text-foreground" : "text-muted-foreground"
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "inline-flex size-5 shrink-0 items-center justify-center font-mono",
                  i < at
                    ? "bg-primary text-primary-foreground"
                    : i === at
                      ? "ring-1 ring-primary dark:ring-sidebar-primary"
                      : "ring-1 ring-border"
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
      <Meter value={((at + 1) / steps.length) * 100} tone="ok" label={`Step ${at + 1} of ${steps.length}`} />
    </div>
  )
}

/** One step's fields, sliding in from the side the operator moved to. */
export function StepBody({ at, dir, children, className }: { at: number; dir: 1 | -1; children: React.ReactNode; className?: string }) {
  return (
    <AnimatePresence mode="wait" initial={false} custom={dir}>
      <motion.div key={at} custom={dir} {...stepMotion} className={cn("flex flex-col gap-5", className)}>
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

/** Where a flow is, and which way it last moved, for `StepsHeader` and `StepBody`. */
export function useSteps(count: number) {
  const [state, setState] = React.useState<{ at: number; dir: 1 | -1 }>({ at: 0, dir: 1 })
  return {
    ...state,
    first: state.at === 0,
    last: state.at === count - 1,
    next: () => setState((s) => ({ at: Math.min(count - 1, s.at + 1), dir: 1 })),
    back: () => setState((s) => ({ at: Math.max(0, s.at - 1), dir: -1 })),
    go: (i: number) => setState((s) => ({ at: i, dir: i < s.at ? -1 : 1 })),
  }
}

export type Flow = ReturnType<typeof useSteps>

/**
 * A dialog's body as steps: its title and one line, where the operator is, the
 * step's fields with any problem under them, and Cancel, Back and Next — or,
 * on the last step, the action named for what it does. The form is one: Enter
 * is Next, and on the last step it is the action.
 */
export function StepsForm({
  title,
  description,
  steps,
  flow,
  check,
  onSubmit,
  submitHref,
  submitLabel,
  pendingLabel,
  pending,
  blocked,
  error,
  setError,
  children,
}: {
  title: React.ReactNode
  description: React.ReactNode
  steps: Step[]
  flow: Flow
  /** What is wrong with the step being left, in words, or null to move on. */
  check?: (at: number) => string | null
  /** The last step's action; with `submitHref`, run as its link is followed, and `false` stops the link. */
  onSubmit: () => void | false
  /**
   * The last step's action is a link the browser follows (a file it saves, as
   * a pack is built): its button is that link, and Enter follows it too.
   */
  submitHref?: string
  submitLabel: string
  pendingLabel: string
  pending: boolean
  /** What stops the whole flow (the signer down): said above every step, and Next is off. */
  blocked?: string
  error: string
  setError: (error: string) => void
  /** The step at `flow.at`. */
  children: React.ReactNode
}) {
  const link = React.useRef<HTMLAnchorElement>(null)
  const go = (i: number) => {
    setError("")
    flow.go(i)
  }
  const next = () => {
    const problem = check?.(flow.at) ?? null
    if (problem) return setError(problem)
    setError("")
    flow.next()
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (flow.last && submitHref) link.current?.click()
        else if (flow.last) onSubmit()
        else next()
      }}
      className="contents"
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>

      <StepsHeader steps={steps} at={flow.at} onGo={go} />

      <div className="-mx-4 overflow-y-auto px-4 py-1">
        {blocked && (
          <Note role="alert" className="mb-4 flex gap-2 text-foreground">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
            {blocked}
          </Note>
        )}
        <StepBody at={flow.at} dir={flow.dir}>
          {children}
          {error && <FieldError>{error}</FieldError>}
        </StepBody>
      </div>

      <DialogFooter>
        <DialogClose render={<Button variant="ghost" className="sm:mr-auto" />}>Cancel</DialogClose>
        {!flow.first && (
          <Button type="button" variant="outline" onClick={() => go(flow.at - 1)}>
            Back
          </Button>
        )}
        {flow.last && submitHref ? (
          <a
            ref={link}
            href={submitHref}
            download
            aria-disabled={blocked ? true : undefined}
            onClick={(e) => {
              if (blocked || onSubmit() === false) e.preventDefault()
            }}
            className={cn(buttonVariants(), blocked && "opacity-50")}
          >
            {submitLabel}
          </a>
        ) : flow.last ? (
          <Button type="submit" disabled={!!blocked || pending} focusableWhenDisabled className="data-disabled:opacity-50">
            {pending ? pendingLabel : submitLabel}
          </Button>
        ) : (
          <Button type="submit" disabled={!!blocked}>
            Next
          </Button>
        )}
      </DialogFooter>
    </form>
  )
}

/**
 * The last step: every choice once more, each with the way back to the step
 * that made it, and what the operator must know before acting (`children`).
 */
export function StepsReview({
  label,
  rows,
  onEdit,
  children,
}: {
  /** What the list is, for a screen reader: "What will be signed". */
  label: string
  /** Each choice: what it is, its value, and the step it was made in. */
  rows: [string, React.ReactNode, number][]
  onEdit: (step: number) => void
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-4">
      <dl aria-label={label} className="flex flex-col text-xs">
        {rows.map(([k, v, step]) => (
          <div key={k} className="flex items-baseline gap-2.5 border-b py-2">
            <dt className="w-28 shrink-0 text-muted-foreground">{k}</dt>
            <dd className="flex min-w-0 flex-1 items-baseline gap-2.5">
              <span className="min-w-0 flex-1 font-mono wrap-anywhere">{v}</span>
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto px-0 dark:text-sidebar-primary"
                onClick={() => onEdit(step)}
                aria-label={`Edit ${k.toLowerCase()}`}
              >
                Edit
              </Button>
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </div>
  )
}
