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
import { CheckIcon, DownloadIcon, MessageSquareIcon, XIcon } from "lucide-react"
import { cn } from "cn"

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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import {
  auditHref,
  dayAfter,
  dayStart,
  FRAMEWORK_IDS,
  frameworksWords,
  frameworkWord,
  KIND_WORD,
  Mark,
  periodWords,
  REACH_WORD,
  reachOf,
  REQUEST_SAID,
} from "@/components/console/audit/vocabulary"
import { ConsequenceList } from "@/components/console/consequence-list"
import { EndSection } from "@/components/console/end-section"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { EditForm } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { Blocked, Loading, Note } from "@/components/console/primitives"
import { ReadError } from "@/components/console/states"
import { Thread, type ThreadEntry } from "@/components/console/thread"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useAccounts } from "@/hooks/use-accounts"
import {
  auditEvidenceHref,
  useAuditCatalogue,
  useAuditEvidence,
  useAuditMember,
  useAuditRequest,
  useCloseAudit,
  useCreateAudit,
} from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import type { ApiAuditDetail, ApiAuditEvidenceItem, ApiAuditRequest } from "@/lib/guardian/api-types"
import { fdate, ftime, plural } from "@/lib/guardian/format"
import type { ById } from "@/lib/query"
import { useUiStore } from "@/stores/ui"
import { NoMatch } from "@/components/console/data-toolbar"

/** An evidence item by the name the audit's own list gives it (`useAuditEvidence`): its id only until that list is in. */
const itemName = (items: ById<ApiAuditEvidenceItem> | undefined, id: string) => items?.[id]?.name ?? id

/** Whether this operator is one of the audit's own auditors: an outside auditor admitted to it, and not removed. */
export const auditorOf = (a: ApiAuditDetail, op: { externalAuditor: boolean; session: { username: string } }) =>
  op.externalAuditor && a.members.some((m) => !m.removedAt && m.username === op.session.username)

/** Why nothing may be written to an audit just now, or null. */
export const closedReason = (a: ApiAuditDetail) => (a.status === "open" ? null : "This audit is closed and read-only.")

// --- opening an audit -------------------------------------------------------

const AUDIT_STEPS: Step[] = [
  { id: "audit", label: "Details" },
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

/** The fields Create audit's problems belong to, by id. */
const AUDIT_FIELD = { name: "audit-name", frameworks: "audit-frameworks", from: "audit-from", to: "audit-to" } as const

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
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const known = catalogue.data?.frameworks.map((f) => f.id) ?? [...FRAMEWORK_IDS]
  const change = () => {
    setError("")
    setProblem(null)
  }

  function check(at: number): FieldProblem | null {
    if (at === 0 && !name.trim()) return { field: AUDIT_FIELD.name, message: "Enter a name for the audit." }
    if (at === 0 && !frameworks.length) return { field: AUDIT_FIELD.frameworks, message: "Select at least one framework." }
    if (at === 1 && !from) return { field: AUDIT_FIELD.from, message: "Enter the start and end dates of the audit period." }
    if (at === 1 && !to) return { field: AUDIT_FIELD.to, message: "Enter the start and end dates of the audit period." }
    if (at === 1 && from > to) return { field: AUDIT_FIELD.to, message: "The end date is before the start date." }
    return null
  }

  async function submit() {
    const wrong = check(0) ?? check(1)
    if (wrong) {
      steps.go(check(0) ? 0 : 1)
      return setProblem(wrong)
    }
    const asked = useUiStore.getState().modal
    try {
      const audit = await create.mutateAsync({ name: name.trim(), frameworks, from: dayStart(from)!, to: dayAfter(to)! })
      // Taken to it only from the dialog that opened it: an answer that lands
      // after that was closed leaves the operator where they went since.
      if (closeModalIf(asked)) router.push(auditHref(audit.id))
      op.flash(`${audit.name} created. Admit external auditors from the audit page.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Create audit"
      description="A workspace where external auditors review evidence and raise requests, limited to its frameworks and period."
      steps={AUDIT_STEPS}
      flow={steps}
      check={check}
      onSubmit={() => void submit()}
      submitLabel="Create audit"
      pendingLabel="Creating…"
      pending={create.isPending}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <>
          <FormField id={AUDIT_FIELD.name} label="Name" problem={problemOf(problem, AUDIT_FIELD.name)}>
            {(aria) => (
              <Input
                {...aria}
                value={name}
                maxLength={120}
                placeholder="SOC 2 Type II · FY2026"
                onChange={(e) => {
                  setName(e.target.value)
                  change()
                }}
                autoFocus
              />
            )}
          </FormField>
          <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={problemOf(problem, AUDIT_FIELD.frameworks) ? `${AUDIT_FIELD.frameworks}-problem` : undefined}>
            <legend className="mb-2 text-sm font-medium">Frameworks</legend>
            <div id={AUDIT_FIELD.frameworks} className="divide-y border">
              {known.map((f) => (
                <label key={f} htmlFor={`audit-${f}`} className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-muted/50">
                  <Checkbox
                    id={`audit-${f}`}
                    className="mt-0.5"
                    checked={frameworks.includes(f)}
                    onCheckedChange={(v) => {
                      setFrameworks((now) => (v === true ? known.filter((x) => x === f || now.includes(x)) : now.filter((x) => x !== f)))
                      change()
                    }}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium">{frameworkWord(f)}</span>
                    <span className="text-xs text-muted-foreground">{catalogue.data?.frameworks.find((x) => x.id === f)?.edition}</span>
                  </span>
                </label>
              ))}
            </div>
            {problemOf(problem, AUDIT_FIELD.frameworks) && (
              <ProblemText id={`${AUDIT_FIELD.frameworks}-problem`}>{problemOf(problem, AUDIT_FIELD.frameworks)}</ProblemText>
            )}
          </fieldset>
        </>
      )}
      {steps.at === 1 && (
        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2">
          <FormField id={AUDIT_FIELD.from} label="From" problem={problemOf(problem, AUDIT_FIELD.from)}>
            {(aria) => (
              <Input
                {...aria}
                type="date"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value)
                  change()
                }}
              />
            )}
          </FormField>
          <FormField id={AUDIT_FIELD.to} label="To" hint="Last day included" problem={problemOf(problem, AUDIT_FIELD.to)}>
            {(aria) => (
              <Input
                {...aria}
                type="date"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value)
                  change()
                }}
              />
            )}
          </FormField>
          <p className="text-xs text-muted-foreground sm:col-span-2">Evidence downloaded in the audit is limited to this period.</p>
        </div>
      )}
      {steps.at === 2 && (
        <StepsReview
          label="Audit details"
          onEdit={(i) => {
            change()
            steps.go(i)
          }}
          rows={[
            ["Name", name.trim(), 0],
            ["Frameworks", frameworksWords(frameworks), 0],
            ["Period", periodWords({ from: dayStart(from), to: dayAfter(to) }), 1],
          ]}
        >
          <Note className="text-xs">
            External auditors have no access until admitted. Their accounts must hold the guardian-external-auditor role in
            Keycloak.
          </Note>
        </StepsReview>
      )}
    </StepsForm>
  )
}

// --- members ---------------------------------------------------------------

/** Why no outside auditor can be admitted just now. */
const NONE_ELIGIBLE = "No enabled account holds the guardian-external-auditor role. Grant it in Keycloak first."

/** Who works in an audit: its auditors now, and those removed, as the record keeps them; an admin admits and removes. */
export function AuditMembers({ audit }: { audit: ApiAuditDetail }) {
  const op = useOperator()
  const admin = op.can.realm
  const accounts = useAccounts(admin)
  const member = useAuditMember()
  const [adding, setAdding] = React.useState("")
  const [removing, setRemoving] = React.useState<string | null>(null)
  const [error, setError] = React.useState("")
  const why = React.useId()
  const current = audit.members.filter((m) => !m.removedAt)
  const removed = audit.members.filter((m) => m.removedAt)
  const candidates = Object.values(accounts.data ?? {})
    .filter((a) => a.externalAuditor && a.enabled && !current.some((m) => m.subject === a.id))
    .sort((a, b) => a.username.localeCompare(b.username))
  const closed = closedReason(audit)
  const leaving = current.find((m) => m.subject === removing)
  const blocked = closed ?? (accounts.data && !candidates.length ? NONE_ELIGIBLE : null)

  async function admit(e: React.FormEvent) {
    e.preventDefault()
    if (!adding) return
    setError("")
    try {
      const after = await member.mutateAsync({ id: audit.id, account: adding })
      const added = after.members.find((m) => m.subject === adding)
      op.flash(`${added?.username ?? "Auditor"} admitted to ${audit.name}.`)
      setAdding("")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="flex flex-col">
      {current.length === 0 ? (
        <NoMatch className="border-b py-6">No external auditors admitted.</NoMatch>
      ) : (
        <ul aria-label="Members" className="divide-y border-b">
          {current.map((m) => (
            <li key={m.subject} className="flex items-center gap-3 px-4 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-mono text-sm font-medium">{m.username}</span>
                <span className="text-xs text-muted-foreground">
                  Admitted by <span className="font-mono">{m.addedBy}</span>, {fdate(m.addedAt)}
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
        <ul aria-label="Removed" className="divide-y border-b">
          {removed.map((m) => (
            <li key={`${m.subject}-${m.removedAt}`} className="px-4 py-2 text-xs text-muted-foreground">
              <span className="font-mono">{m.username}</span> · removed by {m.removedBy}, {fdate(m.removedAt!)}
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <form onSubmit={admit} className="flex flex-col gap-1.5 px-4 py-3">
          <label htmlFor={`admit-${audit.id}`} className="text-xs font-medium">
            Admit external auditor
          </label>
          <div className="flex gap-2">
            <NativeSelect
              id={`admit-${audit.id}`}
              className="min-w-0 flex-1"
              value={adding}
              disabled={!!blocked}
              aria-describedby={blocked ? why : undefined}
              onChange={(e) => {
                setAdding(e.target.value)
                setError("")
              }}
            >
              <NativeSelectOption value="">{candidates.length ? "Select an account" : "No eligible accounts"}</NativeSelectOption>
              {candidates.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {a.username}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {blocked ? (
              <Blocked reason={blocked}>
                <Button type="submit" variant="outline" disabled aria-describedby={why}>
                  Admit
                </Button>
              </Blocked>
            ) : (
              <Button type="submit" variant="outline" disabled={!adding || member.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
                {member.isPending ? "Admitting…" : "Admit"}
              </Button>
            )}
          </div>
          {blocked && (
            <span id={why} className="text-xs text-muted-foreground">
              {blocked}
            </span>
          )}
          {error && <ProblemText>{error}</ProblemText>}
        </form>
      )}
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent className="sm:max-w-lg">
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
      op.flash(`${username} removed from ${audit.name}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>
          Remove <span className="font-mono">{username}</span> from {audit.name}?
        </DialogTitle>
        <DialogDescription>An external auditor works in an audit only while admitted.</DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: `${username} loses access to the audit's requests, evidence and pack.` },
          { key: "kept", when: "Kept", what: "The audit record keeps their membership, and who removed them and when." },
          { key: "undo", when: "Undo", what: "An admin can admit them again." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={member.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          Remove from audit
        </Button>
      </DialogFooter>
    </form>
  )
}

// --- closing an audit -------------------------------------------------------

/** Closing an audit for good, an admin's, as the last thing on its page: read from then on, never written. */
export function CloseAudit({ audit }: { audit: ApiAuditDetail }) {
  const op = useOperator()
  const [open, setOpen] = React.useState(false)
  if (!op.can.realm || audit.status !== "open") return null
  return (
    <>
      <EndSection title={`Close ${audit.name}`} action="Close audit" onAction={() => setOpen(true)}>
        Nothing more is raised, answered, admitted or removed. Its requests, members and evidence stay as they are, to read.
      </EndSection>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">{open && <CloseAuditForm audit={audit} done={() => setOpen(false)} />}</DialogContent>
      </Dialog>
    </>
  )
}

function CloseAuditForm({ audit, done }: { audit: ApiAuditDetail; done: () => void }) {
  const op = useOperator()
  const closeAudit = useCloseAudit()
  const [error, setError] = React.useState("")
  const asking = audit.requests.filter((r) => r.status === "open" || r.status === "answered").length
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    try {
      await closeAudit.mutateAsync(audit.id)
      done()
      op.flash(`${audit.name} closed. It is read-only from now on.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Close {audit.name}?</DialogTitle>
        <DialogDescription>
          {asking
            ? `${plural(asking, "request")} ${asking === 1 ? "is" : "are"} still open or awaiting a decision, and will stay so.`
            : "Every request in it is settled."}
        </DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          {
            key: "now",
            when: "Now",
            what: "No request can be raised, answered, accepted, rejected or commented on, and no auditor admitted or removed.",
          },
          { key: "kept", when: "Kept", what: "Its requests, answers, comments and members stay on record, and its evidence and pack can still be downloaded." },
          { key: "undo", when: "Undo", what: "A closed audit cannot be opened again." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={closeAudit.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {closeAudit.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {closeAudit.isPending ? "Closing…" : "Close audit"}
        </Button>
      </DialogFooter>
    </form>
  )
}

// --- the audit's evidence ---------------------------------------------------

/**
 * What an audit's auditors download, for its period whatever is asked: each
 * item its frameworks call on, as the audit's own list names it -- the same
 * for an outside auditor, who reads no catalogue, as for the console's own
 * roles. The pack is the page's.
 */
export function AuditEvidence({ audit }: { audit: ApiAuditDetail }) {
  const evidence = useAuditEvidence(audit.id)
  if (evidence.isPending) return <Loading label="Loading evidence…" lines={4} className="p-4" />
  if (evidence.error) return <ReadError title="Evidence could not be loaded" error={evidence.error} retry={evidence} />
  return (
    <ul aria-label="Audit evidence" className="divide-y">
      {Object.values(evidence.data).map((e) => (
        <li key={e.id} className="flex items-center gap-3 py-1.5 pr-2 pl-4 transition-colors hover:bg-muted/50">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm">{e.name}</span>
            <span className="text-xs text-muted-foreground">
              {KIND_WORD[e.kind]} · {REACH_WORD[reachOf(e)]}
            </span>
          </span>
          <a
            href={auditEvidenceHref(audit.id, e.id)}
            download
            aria-label={`Download ${e.name} for ${audit.name}`}
            className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
          >
            <DownloadIcon />
          </a>
        </li>
      ))}
    </ul>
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
    if (!title.trim() || !body.trim()) return setError("Enter a title and a description.")
    setError("")
    try {
      await request.mutateAsync({ id: audit.id, raise: { title: title.trim(), body: body.trim() } })
      done()
      op.flash("Request raised. A manager will answer it here.")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Raise request</DialogTitle>
        <DialogDescription>A manager answers with supporting evidence. You then accept or reject the answer.</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="request-title">Title</FieldLabel>
          <Input id="request-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field>
          <FieldLabel htmlFor="request-body">Description</FieldLabel>
          <Textarea id="request-body" rows={4} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
      </FieldGroup>
      {error && <ProblemText>{error}</ProblemText>}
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

/** What a request waits on next, while its audit is open. */
const WAITING: Partial<Record<ApiAuditRequest["status"], string>> = {
  open: "Awaiting an answer from a manager",
  answered: "Awaiting a decision by the audit's external auditors",
  rejected: "Awaiting an answer from a manager",
}

/**
 * One request and its conversation: what was asked, then what happened to it
 * in order (comments, the answer with the evidence it points at, the
 * auditor's decision) as a `Thread`, what it waits on next, and what this
 * operator may do to it, in place. The one the address names (`addressed`)
 * opens there: in view and focused, and for a manager who may answer it, its
 * answer already open.
 */
export function RequestItem({ audit, request: r, addressed = false }: { audit: ApiAuditDetail; request: ApiAuditRequest; addressed?: boolean }) {
  const op = useOperator()
  const evidence = useAuditEvidence(audit.id)
  const act = useAuditRequest()
  const closed = closedReason(audit)
  const answers = op.can.commission
  const decides = auditorOf(audit, op)
  const comments = answers || decides
  const [form, setForm] = React.useState<"answer" | "comment" | null>(addressed && answers && !closed ? "answer" : null)
  const id = React.useId()
  const item = React.useRef<HTMLLIElement>(null)
  // Opened from a link that names it: brought into view under the console's header and the page's own (its
  // scroll margin), and focused, so the keyboard and a screen reader start there. Two frames on, since the
  // page's header measures itself (`--page-header`, which the margin reads) only as a frame lays out: after
  // this effect, when the header has just mounted or grown with the audit.
  React.useEffect(() => {
    if (!addressed) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        item.current?.scrollIntoView({ block: "start" })
        item.current?.focus({ preventScroll: true })
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [addressed])

  const decide = (decision: "accepted" | "rejected") =>
    act.mutate(
      { id: audit.id, request: r.id, decision },
      {
        onSuccess: () => op.flash(decision === "accepted" ? `“${r.title}” accepted.` : `“${r.title}” rejected. A manager can answer again.`),
        onError: (err) => op.flash(err.message),
      }
    )

  const when = (at: string | null) => (at ? `${ftime(at)} UTC` : "")
  const entries: (ThreadEntry & { sort: string })[] = [
    ...r.comments.map((c, n) => ({ key: `comment-${n}`, sort: c.at, kind: "Comment", who: c.author, at: when(c.at), body: c.body, quote: true })),
    ...(r.answer !== null
      ? [
          {
            key: "answer",
            sort: r.answeredAt ?? "",
            kind: "Answer",
            who: r.answeredBy ?? "",
            at: when(r.answeredAt),
            body: r.answer,
            children: r.evidence.length > 0 && (
              <ul aria-label={`Evidence for ${r.title}`} className="flex flex-wrap gap-1.5">
                {r.evidence.map((e) => (
                  <li key={e}>
                    <a
                      href={auditEvidenceHref(audit.id, e)}
                      download
                      className={cn(buttonVariants({ variant: "outline", size: "xs" }), "font-normal")}
                      aria-label={`Download ${itemName(evidence.data, e)} for ${audit.name}`}
                    >
                      <DownloadIcon data-icon="inline-start" />
                      {itemName(evidence.data, e)}
                    </a>
                  </li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
    ...((r.status === "accepted" || r.status === "rejected") && r.decidedBy
      ? [
          {
            key: "decision",
            sort: r.decidedAt ?? "",
            kind: r.status === "accepted" ? "Accepted" : "Rejected",
            tone: REQUEST_SAID[r.status].tone,
            who: r.decidedBy,
            at: when(r.decidedAt),
          },
        ]
      : []),
  ].sort((a, b) => a.sort.localeCompare(b.sort))

  return (
    <li
      ref={item}
      id={`request-${r.id}`}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-[calc(4.5rem+var(--page-header,0px))] flex-col gap-3 px-4 py-4 outline-none focus-visible:bg-muted/50"
    >
      <div className="flex items-start gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 id={`${id}-title`} className="text-sm font-semibold">
            {r.title}
          </h3>
          <span className="text-xs text-muted-foreground">
            Raised by <span className="font-mono">{r.raisedBy}</span>, {when(r.raisedAt)}
          </span>
        </span>
        <Mark said={REQUEST_SAID[r.status]} className="shrink-0 text-sm" />
      </div>
      <p className="text-sm whitespace-pre-line">{r.body}</p>

      <Thread label={`Activity on ${r.title}`} entries={entries} pending={!closed && WAITING[r.status]} />

      <AnimatePresence mode="wait" initial={false}>
        {form === "answer" ? (
          <AnswerForm key="answer" audit={audit} request={r} items={evidence.data} done={() => setForm(null)} />
        ) : form === "comment" ? (
          <CommentForm key="comment" audit={audit} request={r} done={() => setForm(null)} />
        ) : (
          (answers || decides || comments) && (
            <motion.div key="actions" {...swap} className="flex flex-wrap items-center gap-2">
              {decides &&
                r.status !== "accepted" &&
                r.status !== "rejected" &&
                (r.status !== "answered" || closed ? (
                  <Blocked reason={closed ?? "Available once a manager has answered."}>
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
              {comments && !closed && (
                <Button size="sm" variant="ghost" onClick={() => setForm("comment")} aria-label={`Comment on ${r.title}`}>
                  <MessageSquareIcon data-icon="inline-start" />
                  Comment
                </Button>
              )}
            </motion.div>
          )
        )}
      </AnimatePresence>
    </li>
  )
}

/** An answer, pointing at evidence: only the items the audit's frameworks call on, as the API accepts no other. */
function AnswerForm({
  audit,
  request: r,
  items,
  done,
}: {
  audit: ApiAuditDetail
  request: ApiAuditRequest
  items: ById<ApiAuditEvidenceItem> | undefined
  done: () => void
}) {
  const op = useOperator()
  const act = useAuditRequest()
  const [answer, setAnswer] = React.useState(r.answer ?? "")
  const [evidence, setEvidence] = React.useState<string[]>(r.evidence)
  const [error, setError] = React.useState("")

  async function save() {
    if (!answer.trim()) return setError("Enter an answer.")
    try {
      await act.mutateAsync({ id: audit.id, request: r.id, answer: answer.trim(), evidence })
      op.flash(`Answer sent for “${r.title}”. The auditor can accept or reject it.`)
      done()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm
      label={`answer to ${r.title}`}
      onSubmit={save}
      onCancel={done}
      pending={act.isPending}
      error={error}
      saveLabel="Send answer"
      pendingLabel="Sending…"
      aside="The audit's external auditors accept or reject the answer."
      className="border p-3"
    >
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
        <legend className="mb-1 text-xs font-medium">
          Supporting evidence <span className="font-normal text-muted-foreground tabular-nums">· {evidence.length} selected</span>
        </legend>
        <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          {Object.values(items ?? {}).map((e) => (
            <label key={e.id} className="flex cursor-pointer items-center gap-2 text-xs">
              <Checkbox
                checked={evidence.includes(e.id)}
                onCheckedChange={(v) => setEvidence((now) => (v === true ? [...now, e.id] : now.filter((x) => x !== e.id)))}
              />
              <span>{e.name}</span>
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
    if (!body.trim()) return setError("Enter a comment.")
    try {
      await act.mutateAsync({ id: audit.id, request: r.id, comment: body.trim() })
      op.flash("Comment added.")
      done()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <EditForm
      label={`comment on ${r.title}`}
      onSubmit={save}
      onCancel={done}
      pending={act.isPending}
      error={error}
      saveLabel="Comment"
      pendingLabel="Adding…"
      className="border p-3"
    >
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
