"use client"

/**
 * Access reviews as the API keeps them, its separation of duties said before
 * anyone acts: nobody decides their own row; an admin's row, and closing, are
 * for an admin other than the one who started the review -- unless there is no
 * other enabled admin, when the starter decides and closes, and the review
 * records that there was no independent reviewer. A decision changes nothing:
 * People does that, and records it.
 */
import * as React from "react"
import { useRouter } from "next/navigation"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "cn"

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
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { dayAfter, dayStart, DECISION_WHAT, DECISION_WORD, DECISIONS, reviewsHref, type Decision } from "@/components/console/audit/vocabulary"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { Note } from "@/components/console/primitives"
import { useCloseReview, useDecideReviewItem, useStartReview } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiReviewDetail, ApiReviewItem } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"

/** An enabled admin other than the one who started it, as the review saw them: its starter is among them. */
export const otherAdmins = (r: ApiReviewDetail) => r.rows.filter((x) => x.role === "guardian-admin" && x.enabled).length > 1

/** Why `me` may not decide this row, in the API's words, or null when they may. */
export function refusalToDecide(r: ApiReviewDetail, row: ApiReviewItem, me: string): string | null {
  if (row.username === me) return "That is your own account: another admin reviews it."
  if (row.role === "guardian-admin" && r.startedBy === me && otherAdmins(r))
    return `${row.username} is an admin: an admin other than the one who started the review decides it.`
  return null
}

/**
 * Whether `me` may close the review now: refused by the API's rule, or by rows
 * still undecided; `alone` when the starter closes it with no other admin.
 */
export function closing(r: ApiReviewDetail, me: string): { refused: string | null; alone: boolean; open: number } {
  const alone = r.startedBy === me && !otherAdmins(r)
  if (r.startedBy === me && !alone) return { refused: "An admin other than the one who started the review closes it.", alone, open: 0 }
  const open = r.rows.filter((x) => !x.decision && !(alone && x.username === me)).length
  return { refused: open ? `${open} account${open === 1 ? " is" : "s are"} still to be decided.` : null, alone, open }
}

/** A row's decision, its word and who made it, and for an admin who may the pencil that decides it in place. */
export function DecisionEdit({ review, row, className }: { review: ApiReviewDetail; row: ApiReviewItem; className?: string }) {
  const g = useConsole()
  const decide = useDecideReviewItem()
  const { editing, pencil, open, close } = useEditing()
  const [decision, setDecision] = React.useState<Decision>(row.decision ?? "keep")
  const [note, setNote] = React.useState(row.note ?? "")
  const [error, setError] = React.useState("")
  const editable = g.can.realm && review.status === "open"
  const refused = refusalToDecide(review, row, g.session.username)
  const name = React.useId()
  const label = `decision for ${row.username}`

  const cancel = () => {
    setError("")
    close()
  }
  async function save() {
    if (decision === row.decision && note.trim() === (row.note ?? "")) return cancel()
    try {
      await decide.mutateAsync({ id: review.id, accountId: row.accountId, decision, ...(note.trim() ? { note: note.trim() } : {}) })
      g.flash(`${row.username}: ${DECISION_WORD[decision].toLowerCase()}, on the review’s record.`)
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
          pending={decide.isPending}
          error={error}
          saveLabel="Save decision"
          className={cn("min-w-56", className)}
        >
          <fieldset aria-describedby={`${name}-what`} className="flex flex-wrap gap-x-3 gap-y-1">
            <legend className="sr-only">Decision for {row.username}</legend>
            <span className="sr-only" id={`${name}-what`}>
              {DECISIONS.map((d) => `${DECISION_WORD[d]}: ${DECISION_WHAT[d]}`).join(" ")}
            </span>
            {DECISIONS.map((d) => (
              <label key={d} className="flex cursor-pointer items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name={name}
                  value={d}
                  checked={decision === d}
                  autoFocus={decision === d}
                  onChange={() => {
                    setDecision(d)
                    setError("")
                  }}
                  className="accent-primary"
                />
                {DECISION_WORD[d]}
              </label>
            ))}
          </fieldset>
          <Input
            aria-label={`Note on ${row.username}`}
            placeholder="Note, optional"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="h-7 text-xs"
          />
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className={cn("flex min-h-7 min-w-0 items-start gap-1.5", className)}>
          <span className="flex min-w-0 flex-col">
            <span className={cn("text-sm", !row.decision && "text-muted-foreground")}>{row.decision ? DECISION_WORD[row.decision] : "Undecided"}</span>
            {row.decision && row.decidedBy && (
              <span className="text-xs text-muted-foreground">
                by {row.decidedBy}
                {row.decidedAt ? `, ${fdate(row.decidedAt)}` : ""}
                {row.note ? ` · ${row.note}` : ""}
              </span>
            )}
            {editable && refused && <span className="text-xs text-muted-foreground">{row.username === g.session.username ? "Yours: another admin decides it" : "Another admin decides it"}</span>}
          </span>
          {editable && (
            <EditButton
              ref={pencil}
              label={label}
              disabled={refused ?? undefined}
              onClick={() => {
                setDecision(row.decision ?? "keep")
                setNote(row.note ?? "")
                open()
              }}
            />
          )}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** Starting a review, an admin's: every account as it stands now, with what bears on keeping it. */
export function StartReviewDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "start-review"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-md">{open && <StartForm />}</DialogContent>
    </Dialog>
  )
}

function StartForm() {
  const g = useConsole()
  const router = useRouter()
  const start = useStartReview()
  const [title, setTitle] = React.useState("")
  const [from, setFrom] = React.useState("")
  const [to, setTo] = React.useState("")
  const [error, setError] = React.useState("")

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (from && to && from > to) return setError("The period ends before it starts.")
    const asked = g.state.modal
    setError("")
    try {
      const review = await start.mutateAsync({
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(from ? { from: dayStart(from) } : {}),
        ...(to ? { to: dayAfter(to) } : {}),
      })
      g.closeModalIf(asked)
      g.flash(`${review.title} started: ${review.rows.length} accounts to decide.`)
      router.push(reviewsHref(review.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Start an access review</DialogTitle>
        <DialogDescription>Every account as it stands now, each to keep, change or remove. Another admin decides yours.</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="start-review-title">
            Title <span className="font-normal text-muted-foreground">optional</span>
          </FieldLabel>
          <Input id="start-review-title" value={title} maxLength={120} placeholder="Access review" onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="start-review-from">From</FieldLabel>
            <Input id="start-review-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="start-review-to">To</FieldLabel>
            <Input id="start-review-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <FieldDescription>The period each row counts access changes and certificates over; empty for all of it.</FieldDescription>
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={start.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {start.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {start.isPending ? "Starting…" : "Start review"}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Closing a review for good, with what that means, and the gap named when no other admin could review. */
export function CloseReviewDialog({ review, open, onOpenChange }: { review: ApiReviewDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">{open && <CloseForm review={review} done={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  )
}

function CloseForm({ review, done }: { review: ApiReviewDetail; done: () => void }) {
  const g = useConsole()
  const closeReview = useCloseReview()
  const [note, setNote] = React.useState("")
  const [error, setError] = React.useState("")
  const { alone } = closing(review, g.session.username)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    try {
      const closed = await closeReview.mutateAsync({ id: review.id, ...(note.trim() ? { note: note.trim() } : {}) })
      done()
      g.flash(closed.noIndependentReviewer ? `${closed.title} is closed, with no independent reviewer on its record.` : `${closed.title} is closed.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Close {review.title}?</DialogTitle>
        <DialogDescription>
          Closed, no row can be decided again, and the review becomes the access-review evidence for its period. Nothing in
          People changes: do what the decisions ask there.
        </DialogDescription>
      </DialogHeader>
      {alone && (
        <Note className="text-foreground">
          No other admin is enabled, so you close it yourself: your own row stays undecided, and the review records that it
          had no independent reviewer.
        </Note>
      )}
      <Field>
        <FieldLabel htmlFor="close-note">
          Note <span className="font-normal text-muted-foreground">optional</span>
        </FieldLabel>
        <Textarea id="close-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={closeReview.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {closeReview.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {closeReview.isPending ? "Closing…" : "Close review"}
        </Button>
      </DialogFooter>
    </form>
  )
}
