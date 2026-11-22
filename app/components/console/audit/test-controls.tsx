"use client"

/**
 * What changes on a test, beside the value it changes (rule 11): who answers
 * for it and how many days it may stay wrong, an admin's, in place; and
 * running every test now, a manager's.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { PlayIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { testSaid } from "@/components/console/audit/vocabulary"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { personName } from "@/components/console/manage/vocabulary"
import { swap } from "@/components/console/motion"
import { StatusDot } from "@/components/console/primitives"
import { useAccounts } from "@/hooks/use-accounts"
import { useConfigureAuditTest, useRunAuditTests } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import type { ApiAuditTest } from "@/lib/guardian/api-types"
import { fdate, until } from "@/lib/guardian/format"

/** Who answers for a test: their username, and for an admin the pencil that turns it into the enabled people. */
export function TestOwnerEdit({ test, className }: { test: ApiAuditTest; className?: string }) {
  const op = useOperator()
  const accounts = useAccounts(op.can.realm)
  const configure = useConfigureAuditTest()
  const { editing, pencil, open, close } = useEditing()
  const people = Object.values(accounts.data ?? {})
    .filter((a) => a.enabled)
    .sort((a, b) => personName(a).localeCompare(personName(b)))
  const current = people.find((a) => a.username === test.owner)?.id ?? ""
  const [owner, setOwner] = React.useState(current)
  const [error, setError] = React.useState("")
  const label = `owner of ${test.title}`

  const cancel = () => {
    setError("")
    close()
  }
  async function save() {
    if (owner === current) return cancel()
    try {
      const saved = await configure.mutateAsync({ id: test.id, owner: owner || null })
      op.flash(saved.owner ? `Owner of “${test.title}” set to ${saved.owner}.` : `Owner of “${test.title}” cleared.`)
      cancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <EditForm key="edit" label={label} onSubmit={save} onCancel={cancel} pending={configure.isPending} error={error} className={className}>
          <NativeSelect
            size="sm"
            aria-label={`Owner of ${test.title}`}
            value={owner}
            autoFocus
            onChange={(e) => {
              setOwner(e.target.value)
              setError("")
            }}
          >
            <NativeSelectOption value="">Unassigned</NativeSelectOption>
            {people.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {personName(a)} ({a.username})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className={cn("flex min-h-7 min-w-0 items-center gap-1.5", className)}>
          <span className={cn("truncate", test.owner ? "font-mono" : "text-muted-foreground")}>{test.owner ?? "Unassigned"}</span>
          {op.can.realm && (
            <EditButton
              ref={pencil}
              label={label}
              onClick={() => {
                setOwner(current)
                open()
              }}
            />
          )}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/**
 * How many days a test may stay wrong, past which it reads overdue; an
 * admin's pencil beside it. `stack` puts Overdue under the value, as a
 * table's narrow column has it.
 */
export function TestDeadlineEdit({ test, stack = false, className }: { test: ApiAuditTest; stack?: boolean; className?: string }) {
  const op = useOperator()
  const configure = useConfigureAuditTest()
  const { editing, pencil, open, close } = useEditing()
  const current = test.deadlineDays === null ? "" : String(test.deadlineDays)
  const [days, setDays] = React.useState(current)
  const [error, setError] = React.useState("")
  const label = `deadline of ${test.title}`

  const cancel = () => {
    setError("")
    close()
  }
  async function save() {
    const next = days.trim()
    if (next === current) return cancel()
    const n = Number(next)
    if (next && (!Number.isInteger(n) || n < 1 || n > 365)) return setError("Enter a whole number of days from 1 to 365, or leave empty.")
    try {
      await configure.mutateAsync({ id: test.id, deadlineDays: next ? n : null })
      op.flash(next ? `Deadline of “${test.title}” set to ${n} day${n === 1 ? "" : "s"}.` : `Deadline of “${test.title}” cleared.`)
      cancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <EditForm
          key="edit"
          label={label}
          onSubmit={save}
          onCancel={cancel}
          pending={configure.isPending}
          error={error}
          aside="Empty for none"
          className={className}
        >
          <div className="flex items-center gap-2">
            <Input
              type="number"
              inputMode="numeric"
              aria-label={`Deadline in days for ${test.title}`}
              aria-invalid={error ? true : undefined}
              value={days}
              autoFocus
              onChange={(e) => {
                setDays(e.target.value)
                setError("")
              }}
              className="h-7 w-20 font-mono"
            />
            <span className="text-xs text-muted-foreground">days</span>
          </div>
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className={cn("flex min-h-7 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5", className)}>
          <span className={cn(test.deadlineDays === null ? "text-muted-foreground" : "font-mono tabular-nums")}>
            {test.deadlineDays === null ? "None" : `${test.deadlineDays} day${test.deadlineDays === 1 ? "" : "s"}`}
          </span>
          {op.can.realm && (
            <EditButton
              ref={pencil}
              label={label}
              onClick={() => {
                setDays(current)
                open()
              }}
            />
          )}
          {test.overdue && <Overdue className={cn(stack ? "basis-full" : "ml-1")} />}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** Wrong for longer than its deadline allows: the dot and the word, the word in the page's colour. */
export function Overdue({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", className)}>
      <StatusDot tone="bad" className="size-2" />
      Overdue
    </span>
  )
}

/** Every test now, a manager's: the record follows, and each requirement's status with it. */
export function RunTestsButton({ size = "default" }: { size?: "default" | "sm" }) {
  const op = useOperator()
  const run = useRunAuditTests()
  if (!op.can.commission) return null
  return (
    <Button
      size={size}
      disabled={run.isPending}
      focusableWhenDisabled
      className="data-disabled:opacity-50"
      onClick={() =>
        run.mutate(undefined, {
          onSuccess: (tests) => {
            const failing = tests.filter((t) => t.status === "failing").length
            const attention = tests.filter((t) => t.status === "attention").length
            op.flash(`Tests complete: ${failing} failing, ${attention} ${attention === 1 ? "needs" : "need"} attention.`)
          },
          onError: (err) => op.flash(err.message),
        })
      }
    >
      {run.isPending ? <Spinner data-icon="inline-start" aria-hidden /> : <PlayIcon data-icon="inline-start" />}
      {run.isPending ? "Running…" : "Run tests"}
    </Button>
  )
}

/** When the tests last ran, as the Tests page's header and the overview say it. */
export const lastRun = (tests: Pick<ApiAuditTest, "checkedAt">[]) =>
  tests
    .map((t) => t.checkedAt)
    .filter((x): x is string => !!x)
    .sort()
    .at(-1) ?? null

/** When the tests run by themselves, as the API schedules them: how often, and when next. Null before they are read. */
export const nextRun = (tests: Pick<ApiAuditTest, "nextRunAt" | "everySeconds">[]) => {
  const [first] = tests
  if (!first) return null
  const at = tests
    .map((t) => t.nextRunAt)
    .filter((x): x is string => !!x)
    .sort()[0]
  return { at: at ?? null, everySeconds: first.everySeconds }
}

/** "every hour", "every 2 hours", "every 30 minutes": how often scheduled runs come. */
export function everyWords(seconds: number) {
  const [n, unit] = seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"]
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`
}

/** The schedule as a line says it: "every hour, next run in 12m". */
export const scheduleWords = (schedule: { at: string | null; everySeconds: number }) =>
  schedule.at ? `${everyWords(schedule.everySeconds)}, next run ${until(schedule.at)}` : everyWords(schedule.everySeconds)

/** A test's status as it reads in a row: the dot and the word, and since when. */
export function TestStatusCell({ test }: { test: ApiAuditTest }) {
  const said = testSaid(test.status)
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="inline-flex items-center gap-1.5">
        <StatusDot tone={said.tone} className="size-2" />
        <span>{said.word}</span>
      </span>
      {test.since && test.status !== "passing" && (
        <span className="text-xs text-muted-foreground">since {fdate(test.since)}</span>
      )}
    </span>
  )
}
