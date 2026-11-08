"use client"

/**
 * The auditor workspace: an audit an outside auditor works in. Opening one
 * and admitting its auditors are an admin's; its auditors raise requests and
 * accept or reject the answers; managers and up answer them, pointing at
 * evidence; both comment. Who may do which is the API's, and this offers
 * exactly that. A closed audit is read, not written.
 *
 * Read by an outside auditor as much as by the console's own roles, so
 * nothing here reads the fleet: who the operator is comes from `useOperator`.
 */
import * as React from "react"
import { useRouter } from "next/navigation"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon, DownloadIcon, MessageSquareIcon, PackageIcon, XIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  auditHref,
  dayAfter,
  dayStart,
  FRAMEWORK_IDS,
  frameworksWords,
  frameworkWord,
  Mark,
  packItems,
  periodWords,
  REQUEST_SAID,
} from "@/components/console/audit/vocabulary"
import { EditForm } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { Note } from "@/components/console/primitives"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useAccounts } from "@/hooks/use-accounts"
import { auditEvidenceHref, auditPackHref, useAuditCatalogue, useAuditMember, useAuditRequest, useCreateAudit } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import type { ApiAuditDetail, ApiAuditRequest, ApiCatalogue } from "@/lib/guardian/api-types"
import { fdate, ftime } from "@/lib/guardian/format"
import { useUiStore } from "@/stores/ui"

/** The initialisms in an item's id, as its name says them. */
const INITIALISMS: Record<string, string> = { cbom: "CBOM", tls: "TLS", ism: "ISM" }

/** An evidence item by its name, or its id said plainly where the catalogue is not this reader's to read: `tls-probes` is "TLS probes". */
export const itemName = (catalogue: ApiCatalogue | undefined, id: string) =>
  catalogue?.evidence.find((e) => e.id === id)?.name ??
  id
    .split("-")
    .map((w, i) => INITIALISMS[w] ?? (i === 0 ? `${w.charAt(0).toUpperCase()}${w.slice(1)}` : w))
    .join(" ")

/** Whether this operator is one of the audit's own auditors: an outside auditor admitted to it, and not removed. */
export const auditorOf = (a: ApiAuditDetail, op: { externalAuditor: boolean; session: { username: string } }) =>
  op.externalAuditor && a.members.some((m) => !m.removedAt && m.username === op.session.username)

/** Why nothing may be written to an audit just now, or null. */
export const closedReason = (a: ApiAuditDetail) => (a.status === "open" ? null : "That audit is closed: it is read, not written.")

/** A button the state forbids, with the reason in its tooltip on a wrapper that takes focus. */
export function Blocked({ reason, children }: { reason: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>{children}</TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  )
}

// --- opening an audit -------------------------------------------------------

const AUDIT_STEPS: Step[] = [
  { id: "audit", label: "Audit" },
  { id: "period", label: "Period" },
  { id: "review", label: "Review" },
]

/** Opening an audit, an admin's, in steps: its name and frameworks, its period, then both once more. */
export function NewAuditDialog() {
  const open = useUiStore((s) => s.modal?.kind === "new-audit")
  const closeModal = useUiStore((s) => s.closeModal)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeModal()}>
      <DialogContent className={stepsDialog}>{open && <NewAuditForm />}</DialogContent>
    </Dialog>
  )
}

function NewAuditForm() {
  const op = useOperator()
  const router = useRouter()
  const closeModalIf = useUiStore((s) => s.closeModalIf)
  const steps = useSteps(AUDIT_STEPS.length)
  const catalogue = useAuditCatalogue(op.can.audit)
  const create = useCreateAudit()
  const [name, setName] = React.useState("")
  const [frameworks, setFrameworks] = React.useState<string[]>([])
  const [from, setFrom] = React.useState("")
  const [to, setTo] = React.useState("")
  const [error, setError] = React.useState("")
  const known = catalogue.data?.frameworks.map((f) => f.id) ?? [...FRAMEWORK_IDS]

  function problem(at: number): string | null {
    if (at === 0 && !name.trim()) return "Give the audit a name."
    if (at === 0 && !frameworks.length) return "Choose at least one framework."
    if (at === 1 && (!from || !to)) return "An audit covers a period: give its first and last days."
    if (at === 1 && from > to) return "The period ends before it starts."
    return null
  }

  async function submit() {
    const wrong = problem(0) ?? problem(1)
    if (wrong) {
      steps.go(problem(0) ? 0 : 1)
      return setError(wrong)
    }
    const asked = useUiStore.getState().modal
    try {
      const audit = await create.mutateAsync({ name: name.trim(), frameworks, from: dayStart(from)!, to: dayAfter(to)! })
      closeModalIf(asked)
      op.flash(`${audit.name} is open: admit its auditors from its page.`)
      router.push(auditHref(audit.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Open an audit"
      description="A workspace an outside auditor reads and asks in, for its frameworks and period alone."
      steps={AUDIT_STEPS}
      flow={steps}
      check={problem}
      onSubmit={() => void submit()}
      submitLabel="Open audit"
      pendingLabel="Opening…"
      pending={create.isPending}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="audit-name">Name</FieldLabel>
            <Input id="audit-name" value={name} maxLength={120} placeholder="SOC 2 Type II · FY2026" onChange={(e) => {
              setName(e.target.value)
              setError("")
            }} autoFocus />
          </Field>
          <FieldSet>
            <FieldLegend variant="label">Frameworks</FieldLegend>
            <FieldGroup className="gap-3">
              {known.map((f) => (
                <Field key={f} orientation="horizontal">
                  <Checkbox
                    id={`audit-${f}`}
                    checked={frameworks.includes(f)}
                    onCheckedChange={(v) => {
                      setFrameworks((now) => (v === true ? known.filter((x) => x === f || now.includes(x)) : now.filter((x) => x !== f)))
                      setError("")
                    }}
                  />
                  <FieldContent>
                    <FieldLabel htmlFor={`audit-${f}`}>{frameworkWord(f)}</FieldLabel>
                    <FieldDescription>{catalogue.data?.frameworks.find((x) => x.id === f)?.edition}</FieldDescription>
                  </FieldContent>
                </Field>
              ))}
            </FieldGroup>
          </FieldSet>
        </FieldGroup>
      )}
      {steps.at === 1 && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="audit-from">From</FieldLabel>
            <Input id="audit-from" type="date" value={from} onChange={(e) => {
              setFrom(e.target.value)
              setError("")
            }} />
          </Field>
          <Field>
            <FieldLabel htmlFor="audit-to">To</FieldLabel>
            <Input id="audit-to" type="date" value={to} onChange={(e) => {
              setTo(e.target.value)
              setError("")
            }} />
            <FieldDescription>The last day it covers. Whatever its auditors download is for this period.</FieldDescription>
          </Field>
        </FieldGroup>
      )}
      {steps.at === 2 && (
        <StepsReview
          label="The audit to open"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Name", name.trim(), 0],
            ["Frameworks", frameworksWords(frameworks), 0],
            ["Period", periodWords({ from: dayStart(from), to: dayAfter(to) }), 1],
          ]}
        >
          <Note className="text-xs">
            Nobody outside reads it until you admit their account, which must hold guardian-external-auditor in Keycloak.
          </Note>
        </StepsReview>
      )}
    </StepsForm>
  )
}

// --- members ---------------------------------------------------------------

/** Who works in an audit: its auditors now, and those removed, as the record keeps them; an admin admits and removes. */
export function AuditMembers({ audit }: { audit: ApiAuditDetail }) {
  const op = useOperator()
  const admin = op.can.realm
  const accounts = useAccounts(admin)
  const member = useAuditMember()
  const [adding, setAdding] = React.useState("")
  const [removing, setRemoving] = React.useState<string | null>(null)
  const [error, setError] = React.useState("")
  const current = audit.members.filter((m) => !m.removedAt)
  const removed = audit.members.filter((m) => m.removedAt)
  const candidates = Object.values(accounts.data ?? {})
    .filter((a) => a.externalAuditor && a.enabled && !current.some((m) => m.subject === a.id))
    .sort((a, b) => a.username.localeCompare(b.username))
  const closed = closedReason(audit)
  const leaving = current.find((m) => m.subject === removing)

  async function admit(e: React.FormEvent) {
    e.preventDefault()
    if (!adding) return
    setError("")
    try {
      const after = await member.mutateAsync({ id: audit.id, account: adding })
      const added = after.members.find((m) => m.subject === adding)
      op.flash(`${added?.username ?? "They"} may read ${audit.name} now.`)
      setAdding("")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="flex flex-col">
      {current.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">Nobody from outside is admitted yet.</p>
      ) : (
        <ul aria-label="Members" className="divide-y">
          {current.map((m) => (
            <li key={m.subject} className="flex items-center gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block font-mono text-sm font-medium">{m.username}</span>
                <span className="block text-xs text-muted-foreground">
                  Admitted by {m.addedBy}, {fdate(m.addedAt)}
                </span>
              </span>
              {admin &&
                (closed ? (
                  <Blocked reason={closed}>
                    <Button variant="destructive" size="sm" disabled>
                      Remove
                    </Button>
                  </Blocked>
                ) : (
                  <Button variant="destructive" size="sm" aria-label={`Remove ${m.username}`} onClick={() => setRemoving(m.subject)}>
                    Remove
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {removed.length > 0 && (
        <ul aria-label="Removed" className="divide-y border-t">
          {removed.map((m) => (
            <li key={`${m.subject}-${m.removedAt}`} className="px-4 py-2 text-xs text-muted-foreground">
              <span className="font-mono">{m.username}</span> · removed by {m.removedBy}, {fdate(m.removedAt!)}
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <form onSubmit={admit} className="flex flex-col gap-2 border-t px-4 py-3">
          <label htmlFor={`admit-${audit.id}`} className="text-xs font-medium text-muted-foreground">
            Admit an auditor
          </label>
          <div className="flex flex-wrap gap-2">
            <NativeSelect
              id={`admit-${audit.id}`}
              className="min-w-0 flex-1"
              value={adding}
              disabled={!candidates.length || !!closed}
              onChange={(e) => {
                setAdding(e.target.value)
                setError("")
              }}
            >
              <NativeSelectOption value="">{candidates.length ? "Choose an account" : "No account to admit"}</NativeSelectOption>
              {candidates.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {a.username}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {closed || !candidates.length ? (
              <Blocked reason={closed ?? "No enabled account holds guardian-external-auditor: grant it in Keycloak first."}>
                <Button type="submit" variant="outline" disabled>
                  Admit
                </Button>
              </Blocked>
            ) : (
              <Button type="submit" variant="outline" disabled={!adding || member.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
                {member.isPending ? "Admitting…" : "Admit"}
              </Button>
            )}
          </div>
          {error && <FieldError>{error}</FieldError>}
        </form>
      )}
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent className="sm:max-w-md">
          {leaving && <RemoveMember audit={audit} subject={leaving.subject} username={leaving.username} done={() => setRemoving(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function RemoveMember({ audit, subject, username, done }: { audit: ApiAuditDetail; subject: string; username: string; done: () => void }) {
  const op = useOperator()
  const member = useAuditMember()
  const [error, setError] = React.useState("")
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    try {
      await member.mutateAsync({ id: audit.id, account: subject, remove: true })
      done()
      op.flash(`${username} reads nothing of ${audit.name} now.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Remove {username} from {audit.name}?</DialogTitle>
        <DialogDescription>
          They read nothing of it from now on: its requests, its evidence, its pack. The record keeps that they were a
          member, and who removed them and when.
        </DialogDescription>
      </DialogHeader>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={member.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          Remove from audit
        </Button>
      </DialogFooter>
    </form>
  )
}

// --- the audit's evidence ---------------------------------------------------

/**
 * What an audit's auditors download, for its period whatever is asked: the
 * pack for its frameworks, and each item its frameworks call on -- or, for an
 * outside auditor, who may not read the catalogue, each item an answer pointed at.
 */
export function AuditEvidence({ audit }: { audit: ApiAuditDetail }) {
  const op = useOperator()
  const catalogue = useAuditCatalogue(op.can.audit)
  const ids = op.can.audit
    ? packItems(catalogue.data, audit.frameworks).map((e) => e.id)
    : [...new Set(audit.requests.flatMap((r) => r.evidence))]
  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-2 px-4 py-3">
        <a href={auditPackHref(audit.id)} download className={cn(buttonVariants({ variant: "outline" }), "w-full")}>
          <PackageIcon data-icon="inline-start" />
          Download the audit&apos;s pack
        </a>
        <span className="text-xs text-muted-foreground">
          {frameworksWords(audit.frameworks)} · {periodWords(audit.period)}, signed
        </span>
      </div>
      {ids.length > 0 && (
        <ul aria-label="The audit's evidence" className="divide-y border-t">
          {ids.map((id) => (
            <li key={id} className="flex items-center gap-3 px-4 py-2">
              <span className="min-w-0 flex-1 text-sm">{itemName(catalogue.data, id)}</span>
              <a
                href={auditEvidenceHref(audit.id, id)}
                download
                aria-label={`Download ${itemName(catalogue.data, id)} for ${audit.name}`}
                className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
              >
                <DownloadIcon />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// --- requests ---------------------------------------------------------------

/** Raising a request, an audit auditor's: what they ask for, in a title and a line or two. */
export function RaiseRequestDialog({ audit, open, onOpenChange }: { audit: ApiAuditDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">{open && <RaiseForm audit={audit} done={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  )
}

function RaiseForm({ audit, done }: { audit: ApiAuditDetail; done: () => void }) {
  const op = useOperator()
  const request = useAuditRequest()
  const [title, setTitle] = React.useState("")
  const [body, setBody] = React.useState("")
  const [error, setError] = React.useState("")
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim() || !body.trim()) return setError("Say what you ask for, in a title and a line or two.")
    setError("")
    try {
      await request.mutateAsync({ id: audit.id, raise: { title: title.trim(), body: body.trim() } })
      done()
      op.flash("Your request is raised: a manager answers it here.")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Raise a request</DialogTitle>
        <DialogDescription>A manager answers it here, pointing at the evidence. You accept or reject the answer.</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="request-title">Title</FieldLabel>
          <Input id="request-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field>
          <FieldLabel htmlFor="request-body">What you ask for</FieldLabel>
          <Textarea id="request-body" rows={4} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={request.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {request.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {request.isPending ? "Raising…" : "Raise request"}
        </Button>
      </DialogFooter>
    </form>
  )
}

/**
 * One request and its conversation: what was asked, the answer and the
 * evidence it points at, the auditor's decision, the comments; and what this
 * operator may do to it, in place.
 */
export function RequestItem({ audit, request: r }: { audit: ApiAuditDetail; request: ApiAuditRequest }) {
  const op = useOperator()
  const catalogue = useAuditCatalogue(op.can.audit)
  const act = useAuditRequest()
  const [form, setForm] = React.useState<"answer" | "comment" | null>(null)
  const closed = closedReason(audit)
  const answers = op.can.commission
  const decides = auditorOf(audit, op)
  const comments = answers || decides
  const id = React.useId()

  const decide = (decision: "accepted" | "rejected") =>
    act.mutate(
      { id: audit.id, request: r.id, decision },
      {
        onSuccess: () => op.flash(decision === "accepted" ? `“${r.title}” is accepted.` : `“${r.title}” is rejected: a manager answers again.`),
        onError: (err) => op.flash(err.message),
      }
    )

  return (
    <li aria-labelledby={`${id}-title`} className="flex flex-col gap-3 px-4 py-4">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <h3 id={`${id}-title`} className="text-sm font-semibold">
            {r.title}
          </h3>
          <span className="block text-xs text-muted-foreground">
            Raised by {r.raisedBy}, {ftime(r.raisedAt)} UTC
          </span>
        </span>
        <Mark said={REQUEST_SAID[r.status]} className="shrink-0 text-sm" />
      </div>
      <p className="text-sm whitespace-pre-line">{r.body}</p>

      {r.answer !== null && (
        <div className="flex flex-col gap-2 border-l-2 border-primary/40 pl-3 dark:border-sidebar-primary/40">
          <span className="text-xs text-muted-foreground">
            Answered by {r.answeredBy}
            {r.answeredAt ? `, ${ftime(r.answeredAt)} UTC` : ""}
          </span>
          <p className="text-sm whitespace-pre-line">{r.answer}</p>
          {r.evidence.length > 0 && (
            <ul aria-label={`Evidence for ${r.title}`} className="flex flex-wrap gap-1.5">
              {r.evidence.map((e) => (
                <li key={e}>
                  <a
                    href={auditEvidenceHref(audit.id, e)}
                    download
                    className={cn(buttonVariants({ variant: "outline", size: "xs" }), "font-normal")}
                    aria-label={`Download ${itemName(catalogue.data, e)} for ${audit.name}`}
                  >
                    <DownloadIcon data-icon="inline-start" />
                    {itemName(catalogue.data, e)}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {(r.status === "accepted" || r.status === "rejected") && r.decidedBy && (
            <span className="text-xs text-muted-foreground">
              {r.status === "accepted" ? "Accepted" : "Rejected"} by {r.decidedBy}
              {r.decidedAt ? `, ${ftime(r.decidedAt)} UTC` : ""}
            </span>
          )}
        </div>
      )}

      {r.comments.length > 0 && (
        <ol aria-label={`Comments on ${r.title}`} className="flex flex-col gap-2">
          {r.comments.map((c, n) => (
            <li key={`${c.at}-${n}`} className="bg-muted px-3 py-2 text-sm">
              <span className="block text-xs text-foreground/60">
                {c.author}, {ftime(c.at)} UTC
              </span>
              <span className="whitespace-pre-line">{c.body}</span>
            </li>
          ))}
        </ol>
      )}

      <AnimatePresence mode="wait" initial={false}>
        {form === "answer" ? (
          <AnswerForm key="answer" audit={audit} request={r} catalogue={catalogue.data} done={() => setForm(null)} />
        ) : form === "comment" ? (
          <CommentForm key="comment" audit={audit} request={r} done={() => setForm(null)} />
        ) : (
          (answers || decides || comments) && (
            <motion.div key="actions" {...swap} className="flex flex-wrap items-center gap-2">
              {decides &&
                r.status !== "accepted" &&
                r.status !== "rejected" &&
                (r.status !== "answered" || closed ? (
                  <Blocked reason={closed ?? "Nothing to accept or reject until a manager answers."}>
                    <Button size="sm" disabled>
                      Accept
                    </Button>
                  </Blocked>
                ) : (
                  <>
                    <Button size="sm" disabled={act.isPending} focusableWhenDisabled className="data-disabled:opacity-50" onClick={() => decide("accepted")}>
                      <CheckIcon data-icon="inline-start" />
                      Accept
                    </Button>
                    <Button size="sm" variant="outline" disabled={act.isPending} focusableWhenDisabled className="data-disabled:opacity-50" onClick={() => decide("rejected")}>
                      <XIcon data-icon="inline-start" />
                      Reject
                    </Button>
                  </>
                ))}
              {answers &&
                (closed ? (
                  <Blocked reason={closed}>
                    <Button size="sm" variant={r.status === "open" ? "default" : "outline"} disabled>
                      {r.status === "open" ? "Answer" : "Answer again"}
                    </Button>
                  </Blocked>
                ) : (
                  <Button size="sm" variant={r.status === "open" ? "default" : "outline"} onClick={() => setForm("answer")}>
                    {r.status === "open" ? "Answer" : "Answer again"}
                  </Button>
                ))}
              {comments &&
                (closed ? null : (
                  <Button size="sm" variant="ghost" onClick={() => setForm("comment")} aria-label={`Comment on ${r.title}`}>
                    <MessageSquareIcon data-icon="inline-start" />
                    Comment
                  </Button>
                ))}
            </motion.div>
          )
        )}
      </AnimatePresence>
    </li>
  )
}

function AnswerForm({
  audit,
  request: r,
  catalogue,
  done,
}: {
  audit: ApiAuditDetail
  request: ApiAuditRequest
  catalogue: ApiCatalogue | undefined
  done: () => void
}) {
  const op = useOperator()
  const act = useAuditRequest()
  const [answer, setAnswer] = React.useState(r.answer ?? "")
  const [evidence, setEvidence] = React.useState<string[]>(r.evidence)
  const [error, setError] = React.useState("")
  // The audit's own frameworks' items first; any other item may be pointed at too.
  const own = new Set(packItems(catalogue, audit.frameworks).map((e) => e.id))
  const items = [...(catalogue?.evidence ?? [])].sort((a, b) => Number(own.has(b.id)) - Number(own.has(a.id)))

  async function save() {
    if (!answer.trim()) return setError("Write the answer.")
    try {
      await act.mutateAsync({ id: audit.id, request: r.id, answer: answer.trim(), evidence })
      op.flash(`“${r.title}” is answered: its auditor accepts or rejects it.`)
      done()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm label={`answer to ${r.title}`} onSubmit={save} onCancel={done} pending={act.isPending} error={error} saveLabel="Send answer" pendingLabel="Sending…">
      <Textarea
        aria-label={`Answer to ${r.title}`}
        rows={3}
        maxLength={4000}
        value={answer}
        autoFocus
        onChange={(e) => {
          setAnswer(e.target.value)
          setError("")
        }}
      />
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium text-muted-foreground">The evidence it points at</legend>
        <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          {items.map((e) => (
            <label key={e.id} className="flex cursor-pointer items-center gap-2 text-xs">
              <Checkbox
                checked={evidence.includes(e.id)}
                onCheckedChange={(v) => setEvidence((now) => (v === true ? [...now, e.id] : now.filter((x) => x !== e.id)))}
              />
              <span className={cn(!own.has(e.id) && "text-muted-foreground")}>{e.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </EditForm>
  )
}

function CommentForm({ audit, request: r, done }: { audit: ApiAuditDetail; request: ApiAuditRequest; done: () => void }) {
  const op = useOperator()
  const act = useAuditRequest()
  const [body, setBody] = React.useState("")
  const [error, setError] = React.useState("")
  async function save() {
    if (!body.trim()) return setError("Write the comment.")
    try {
      await act.mutateAsync({ id: audit.id, request: r.id, comment: body.trim() })
      op.flash("Comment added.")
      done()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <EditForm label={`comment on ${r.title}`} onSubmit={save} onCancel={done} pending={act.isPending} error={error} saveLabel="Comment" pendingLabel="Adding…">
      <Textarea
        aria-label={`Comment on ${r.title}`}
        rows={2}
        maxLength={4000}
        value={body}
        autoFocus
        onChange={(e) => {
          setBody(e.target.value)
          setError("")
        }}
      />
    </EditForm>
  )
}

/** The audit's frameworks, as chips. */
export function FrameworkChips({ ids }: { ids: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {ids.map((f) => (
        <Badge key={f} variant="secondary">
          {frameworkWord(f)}
        </Badge>
      ))}
    </span>
  )
}
