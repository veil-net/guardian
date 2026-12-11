"use client"

/**
 * Access reviews as the API keeps them, its separation of duties said before
 * anyone acts: nobody decides their own row, and the admin who started the
 * review decides no admin's. Closing is for an admin other than the starter,
 * or the starter when no other admin is enabled now, once every row some admin
 * may decide is decided. A row nobody may decide stays undecided, and a review
 * closed by its starter or with such a row records that it had no independent
 * reviewer. A decision changes nothing: People does that, and records it.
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { dayAfter, dayStart, DECISION_WHAT, DECISION_WORD, DECISIONS, reviewsHref, type Decision } from "@/components/console/audit/vocabulary"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText } from "@/components/console/form-field"
import { StatusDot } from "@/components/console/primitives"
import { useAccounts } from "@/hooks/use-accounts"
import { useCloseReview, useDecideReviewItem, useStartReview } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import type { ApiReviewDetail, ApiReviewItem } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"

/**
 * The enabled admins there are now, by username, as the API counts them: one
 * disabled since the review began decides nothing, and one made since may.
 * The review's own rows until the people are read.
 */
export function useAdminsNow(r: ApiReviewDetail): string[] {
  const g = useConsole()
  const accounts = useAccounts(g.can.realm && r.status === "open")
  const people: Pick<ApiReviewItem, "username" | "role" | "enabled">[] = accounts.data ? Object.values(accounts.data) : r.rows
  return people.filter((a) => a.enabled && a.role === "guardian-admin").map((a) => a.username)
}

/** Why `me` may not decide this row, in the API's words, or null when they may. */
export function refusalToDecide(r: ApiReviewDetail, row: ApiReviewItem, me: string): string | null {
  if (row.username === me) return "You cannot review your own account. Another admin must decide it."
  if (row.role === "guardian-admin" && r.startedBy === me)
    return `${row.username} is an admin. An admin other than the one who started the review must decide it.`
  return null
}

/** Whether any of `admins` may decide this row: not its holder, and for an admin's row not the starter. */
export const decidable = (r: ApiReviewDetail, row: ApiReviewItem, admins: string[]) =>
  admins.some((a) => a !== row.username && !(row.role === "guardian-admin" && a === r.startedBy))

/**
 * Whether `me` may close the review now, in the API's words: refused when
 * another admin could close it instead, or while a row some admin may decide
 * is undecided. `undecided` is what would stay so, and `noIndependentReviewer`
 * whether the review would record that.
 */
export function closing(r: ApiReviewDetail, me: string, admins: string[]) {
  const undecided = r.rows.filter((x) => !x.decision)
  const noIndependentReviewer = r.startedBy === me || undecided.length > 0
  if (r.startedBy === me && admins.some((a) => a !== r.startedBy))
    return { refused: "An admin other than the one who started the review must close it.", undecided: undecided.length, noIndependentReviewer }
  const open = undecided.filter((x) => decidable(r, x, admins)).length
  return { refused: open ? `${open} account${open === 1 ? " is" : "s are"} still undecided.` : null, undecided: undecided.length, noIndependentReviewer }
}

/** A row's decision, its word and who made it, and for an admin who may the pencil that decides it in place. */
export function DecisionEdit({
  review,
  row,
  admins,
  className,
}: {
  review: ApiReviewDetail
  row: ApiReviewItem
  /** The enabled admins now (`useAdminsNow`): whether anyone may decide this row. */
  admins: string[]
  className?: string
}) {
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
      g.flash(`Decision recorded for ${row.username}: ${DECISION_WORD[decision]}.`)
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
            placeholder="Note (optional)"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="h-7 text-xs"
          />
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className={cn("flex min-w-0 flex-col", className)}>
          {/* The pencil sits beside the decision itself, wherever the line under it ends. */}
          <span className="flex min-h-7 items-center gap-1.5">
            <span className={cn("text-sm", !row.decision && "text-muted-foreground")}>{row.decision ? DECISION_WORD[row.decision] : "Undecided"}</span>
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
          </span>
          {row.decision && row.decidedBy && (
            <span className="text-xs text-muted-foreground">
              by {row.decidedBy}
              {row.decidedAt ? `, ${fdate(row.decidedAt)}` : ""}
              {row.note ? ` · ${row.note}` : ""}
            </span>
          )}
          {editable && refused && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <StatusDot tone="default" className="size-1.5" />
              {whoDecides(review, row, admins, g.session.username)}
            </span>
          )}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** Who decides a row this admin may not: another admin, or nobody, when it stays undecided. */
function whoDecides(r: ApiReviewDetail, row: ApiReviewItem, admins: string[], me: string) {
  const who = decidable(r, row, admins) ? "requires another admin" : "no eligible admin; stays undecided"
  return row.username === me ? `Your account: ${who}` : `${who.charAt(0).toUpperCase()}${who.slice(1)}`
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
  const [late, setLate] = React.useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (from && to && from > to) return setLate("The end date is before the start date.")
    const asked = g.state.modal
    setError("")
    try {
      const review = await start.mutateAsync({
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(from ? { from: dayStart(from) } : {}),
        ...(to ? { to: dayAfter(to) } : {}),
      })
      g.closeModalIf(asked)
      g.flash(`${review.title} started with ${review.rows.length} accounts to review.`)
      router.push(reviewsHref(review.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Start access review</DialogTitle>
        <DialogDescription>Records every account&apos;s current access for a keep, change or remove decision. Another admin decides your own account.</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="start-review-title">
            Title <span className="font-normal text-muted-foreground">optional</span>
          </FieldLabel>
          <Input id="start-review-title" value={title} maxLength={120} placeholder="Access review" onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField id="start-review-from" label="From">
            {(aria) => (
              <Input
                {...aria}
                type="date"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value)
                  setLate(null)
                }}
              />
            )}
          </FormField>
          <FormField id="start-review-to" label="To" problem={late}>
            {(aria) => (
              <Input
                {...aria}
                type="date"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value)
                  setLate(null)
                }}
              />
            )}
          </FormField>
        </div>
        <FieldDescription>Activity period for each account&apos;s access changes and certificates. Leave empty for all records.</FieldDescription>
      </FieldGroup>
      {error && <ProblemText>{error}</ProblemText>}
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

/** Closing a review for good, with what that means, and the gap named when it will have had no independent reviewer. */
export function CloseReviewDialog({
  review,
  admins,
  open,
  onOpenChange,
}: {
  review: ApiReviewDetail
  admins: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">{open && <CloseForm review={review} admins={admins} done={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  )
}

function CloseForm({ review, admins, done }: { review: ApiReviewDetail; admins: string[]; done: () => void }) {
  const g = useConsole()
  const closeReview = useCloseReview()
  const [note, setNote] = React.useState("")
  const [error, setError] = React.useState("")
  const me = g.session.username
  const { noIndependentReviewer, undecided } = closing(review, me, admins)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    try {
      const closed = await closeReview.mutateAsync({ id: review.id, ...(note.trim() ? { note: note.trim() } : {}) })
      done()
      g.flash(closed.noIndependentReviewer ? `${closed.title} closed. No independent reviewer is recorded.` : `${closed.title} closed.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Close {review.title}?</DialogTitle>
        <DialogDescription>It becomes the access review evidence for its period.</DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: "Once closed, no decision can be changed, and nothing more is decided in it." },
          { key: "kept", when: "Kept", what: "Access in People is not changed; apply the decisions there." },
          { key: "undo", when: "Undo", what: "This cannot be undone." },
        ]}
      />
      {noIndependentReviewer && (
        <p role="note" className="flex gap-2.5 bg-foreground/24 px-3 py-2.5 text-xs dark:bg-foreground/16">
          <StatusDot tone="default" className="mt-1 size-2" />
          <span>
            {`${
              review.startedBy === me
                ? "No other admin is enabled, so you are closing the review yourself."
                : `${undecided === 1 ? "1 account no other admin can decide stays" : `${undecided} accounts no other admin can decide stay`} undecided.`
            } The review records that it had no independent reviewer.`}
          </span>
        </p>
      )}
      <Field>
        <FieldLabel htmlFor="close-note">
          Note <span className="font-normal text-muted-foreground">optional</span>
        </FieldLabel>
        <Textarea id="close-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {error && <ProblemText>{error}</ProblemText>}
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
