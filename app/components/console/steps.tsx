"use client"

/**
 * A flow with more than one group of decisions, one group at a time: a header
 * that says where the operator is, the step's own fields, and a footer that
 * moves. The dialog that uses it keeps the step and the form in its own state
 * and checks each step before letting the operator on.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon } from "lucide-react"
import { cn } from "cn"

import { Meter } from "@/components/console/primitives"
import { stepMotion } from "@/components/console/motion"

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
