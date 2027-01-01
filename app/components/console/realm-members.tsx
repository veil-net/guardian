"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { PlusIcon, Trash2Icon, UserPlusIcon, UsersIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ChoiceList } from "@/components/console/choice-list"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { PendingButton } from "@/components/console/pending-button"
import { Loading, PanelHeader, ReasonTooltip } from "@/components/console/primitives"
import { ReadError } from "@/components/console/states"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useAccounts } from "@/hooks/use-accounts"
import { useConsole, type RealmView } from "@/hooks/use-console"
import { useLatest, useMountedRef } from "@/hooks/use-latest"
import {
  useAddRealmMember,
  useProvisionScopedAccount,
  useRealmMembers,
  useRemoveRealmMember,
  useUpdateRealmMember,
} from "@/hooks/use-realm-members"
import type { ApiRealmMember } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"
import { SLUG_ID } from "@/lib/guardian/types"

const PROVISION_STEPS: Step[] = [
  { id: "person", label: "Person" },
  { id: "access", label: "Access" },
  { id: "review", label: "Review" },
]

/**
 * Sub-realm allocation panel (`depth > 0` only): lists scoped `guardian-manager`
 * accounts allocated to this sub-realm (`viewer` or `operator`), lets admins
 * provision a new standalone scoped manager (with TOTP + password reset at
 * first sign-in), allocate an existing `guardian-manager` account (works in
 * both standalone and brokered modes), adjust access inline, or remove allocation.
 */
export function RealmMembersPanel({ r }: { r: RealmView }) {
  const g = useConsole()
  const members = useRealmMembers(r.id, !r.isRoot && g.can.readsEveryone)
  const brokered = g.deployment.identityMode === "brokered"
  const writable = g.can.realm && r.status !== "archived"
  const [addOpen, setAddOpen] = React.useState(false)
  const [removingState, setRemovingState] = React.useState<ApiRealmMember | null>(null)
  const [removing, forgetRemoving] = useLatest(removingState)

  const list = Object.values(members.data ?? {})

  return (
    <>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={
            <span className="flex items-center gap-1.5">
              Members
              <InfoTip label="About sub-realm members">
                Scoped manager accounts (guardian-manager with allocated sub-realm scope) operate only their assigned
                sub-realms, manage their own people, agents, and PKI within that scope, and read Audit, but cannot view
                other realms or stack settings.
              </InfoTip>
            </span>
          }
          meta={`${list.length} scoped ${list.length === 1 ? "account" : "accounts"}`}
          action={
            writable ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
                  <UserPlusIcon data-icon="inline-start" />
                  Add member
                </Button>
                {!brokered && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => g.openModal({ kind: "provision-member", realmId: r.id })}
                  >
                    <PlusIcon data-icon="inline-start" />
                    Provision account
                  </Button>
                )}
              </div>
            ) : undefined
          }
        />

        <div className="p-4">
          {members.isPending ? (
            <Loading shape="rows" label="Loading members…" />
          ) : members.isError ? (
            <ReadError title="Could not load sub-realm members" error={members.error} retry={members} />
          ) : list.length === 0 ? (
            <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
              <UsersIcon className="size-4 shrink-0" />
              <span>No scoped accounts assigned to this sub-realm.</span>
            </div>
          ) : (
            <ul aria-label={`Members of ${r.name}`} className="divide-y">
              {list.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-sm font-medium">{m.username}</div>
                    <div className="text-xs text-muted-foreground">
                      Added {fdate(m.addedAt)} by {m.addedBy}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <MemberAccessEdit realm={r} member={m} editable={writable} />
                    {writable && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Remove ${m.username}`}
                              onClick={() => setRemovingState(m)}
                            />
                          }
                        >
                          <Trash2Icon className="size-3.5" />
                        </TooltipTrigger>
                        <TooltipContent>Remove member</TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <AddExistingMemberDialog realm={r} existing={list} open={addOpen} onOpenChange={setAddOpen} />

      <Dialog
        open={!!removingState}
        onOpenChange={(o) => !o && setRemovingState(null)}
        onOpenChangeComplete={(o) => !o && forgetRemoving()}
      >
        <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
          {removing && (
            <RemoveMemberForm
              key={removing.id}
              realm={r}
              member={removing}
              onDone={() => {
                setRemovingState((cur) => (cur?.id === removing.id ? null : cur))
                g.flash(`Removed ${removing.username} from ${r.name}.`)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Inline access editor for a sub-realm member (`Operator` / `Viewer`) with Save/Cancel (Rule 11). */
function MemberAccessEdit({
  realm,
  member,
  editable,
}: {
  realm: RealmView
  member: ApiRealmMember
  editable: boolean
}) {
  const g = useConsole()
  const update = useUpdateRealmMember(realm.id)
  const { editing, pencil, open, close } = useEditing()
  const [access, setAccess] = React.useState<"viewer" | "operator">(member.access)
  const [error, setError] = React.useState("")
  const mounted = useMountedRef()
  const saveInFlightRef = React.useRef(false)

  async function save() {
    if (update.isPending || saveInFlightRef.current) return
    if (access === member.access) return close()
    saveInFlightRef.current = true
    setError("")
    try {
      await update.mutateAsync({ subject: member.subject, access })
      if (!mounted.current) return
      close()
      g.flash(`${member.username} is now ${access === "operator" ? "an operator" : "a viewer"} in ${realm.name}.`)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      saveInFlightRef.current = false
    }
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <EditForm
          key="edit"
          label={`access for ${member.username}`}
          onSubmit={() => void save()}
          onCancel={() => {
            setError("")
            close()
          }}
          pending={update.isPending}
          error={error}
          saveLabel="Save"
          pendingLabel="Saving…"
        >
          <NativeSelect
            size="sm"
            aria-label={`Access for ${member.username}`}
            value={access}
            onChange={(e) => {
              setAccess(e.target.value as "viewer" | "operator")
              setError("")
            }}
            autoFocus
          >
            <NativeSelectOption value="operator">Operator</NativeSelectOption>
            <NativeSelectOption value="viewer">Viewer</NativeSelectOption>
          </NativeSelect>
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className="inline-flex items-center gap-1.5">
          <Badge variant="outline" className={cn(member.access === "operator" ? toneBadge.ok : toneBadge.muted)}>
            {member.access === "operator" ? "Operator" : "Viewer"}
          </Badge>
          {editable && (
            <EditButton
              ref={pencil}
              label={`access for ${member.username}`}
              onClick={() => {
                setAccess(member.access)
                setError("")
                open()
              }}
            />
          )}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** Global store-driven dialog for provisioning a standalone scoped sub-realm manager. */
export function ProvisionMemberDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "provision-member" ? modal : null
  const [shown, forget] = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  const view = realm ? g.realmView(realm) : undefined
  return (
    <Dialog
      open={mine !== null}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className={stepsDialog}>
        {view && <ProvisionScopedAccountForm key={view.id} realm={view} />}
      </DialogContent>
    </Dialog>
  )
}

function RemoveMemberForm({
  realm,
  member,
  onDone,
}: {
  realm: RealmView
  member: ApiRealmMember
  onDone: () => void
}) {
  const remove = useRemoveRealmMember(realm.id)
  const [error, setError] = React.useState("")
  const mounted = useMountedRef()
  const confirmInFlightRef = React.useRef(false)

  async function confirm() {
    if (remove.isPending || confirmInFlightRef.current) return
    confirmInFlightRef.current = true
    setError("")
    try {
      await remove.mutateAsync(member.subject)
      if (mounted.current) onDone()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      confirmInFlightRef.current = false
    }
  }

  return (
    <>
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>
          Remove {member.username} from {realm.name}?
        </DialogTitle>
        <DialogDescription>Revokes this account&apos;s access to the sub-realm immediately.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: `${member.username} will no longer see ${realm.name} or its nodes.` },
              { key: "kept", when: "Kept", what: "The Keycloak user account itself remains until deleted separately." },
            ]}
          />
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <PendingButton
          variant="destructive"
          pending={remove.isPending}
          pendingLabel="Removing…"
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          Remove member
        </PendingButton>
      </DialogFooter>
    </>
  )
}

function AddExistingMemberDialog({
  realm,
  existing,
  open,
  onOpenChange,
}: {
  realm: RealmView
  existing: ApiRealmMember[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {open && <AddExistingMemberForm realm={realm} existing={existing} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function AddExistingMemberForm({
  realm,
  existing,
  onClose,
}: {
  realm: RealmView
  existing: ApiRealmMember[]
  onClose: () => void
}) {
  const g = useConsole()
  const accounts = useAccounts(g.can.manage)
  const add = useAddRealmMember(realm.id)
  const mounted = useMountedRef()
  const existingSubjects = new Set(existing.map((m) => m.subject))
  const eligible = Object.values(accounts.data ?? {}).filter(
    (a) => a.role === "guardian-manager" && !a.externalAuditor && !a.protected && !existingSubjects.has(a.id)
  )
  const [subject, setSubject] = React.useState("")
  const [access, setAccess] = React.useState<"viewer" | "operator">("operator")
  const [error, setError] = React.useState("")

  const chosen = subject || eligible[0]?.id || ""
  const submitInFlightRef = React.useRef(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (add.isPending || submitInFlightRef.current) return
    if (!chosen) return setError("Select an account to add.")
    submitInFlightRef.current = true
    setError("")
    try {
      const added = await add.mutateAsync({ subject: chosen, access })
      if (mounted.current) {
        onClose()
        g.flash(`Added ${added.username} to ${realm.name}.`)
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      submitInFlightRef.current = false
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Add member to {realm.name}</DialogTitle>
        <DialogDescription>
          Allocates an existing <span className="font-mono">guardian-manager</span> account to this sub-realm and sets
          its realm scope to allocated sub-realms.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          {accounts.isPending ? (
            <Loading label="Loading eligible accounts…" />
          ) : accounts.isError ? (
            <ReadError title="Could not load accounts" error={accounts.error} retry={accounts} />
          ) : eligible.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No unassigned <span className="font-mono">guardian-manager</span> accounts are available.
            </p>
          ) : (
            <FieldGroup>
              <FormField id="rm-add-subject" label="Account">
                {(aria) => (
                  <NativeSelect
                    {...aria}
                    className="w-full"
                    value={chosen}
                    onChange={(e) => {
                      setSubject(e.target.value)
                      setError("")
                    }}
                  >
                    {eligible.map((a) => (
                      <NativeSelectOption key={a.id} value={a.id}>
                        {a.username} ({a.firstName} {a.lastName})
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField id="rm-add-access" label="Sub-realm access">
                {(aria) => (
                  <NativeSelect
                    {...aria}
                    className="w-full"
                    value={access}
                    onChange={(e) => {
                      setAccess(e.target.value as "viewer" | "operator")
                      setError("")
                    }}
                  >
                    <NativeSelectOption value="operator">Operator — commission, manifest, revoke, and view telemetry</NativeSelectOption>
                    <NativeSelectOption value="viewer">Viewer — read-only nodes, telemetry, and blocks</NativeSelectOption>
                  </NativeSelect>
                )}
              </FormField>
            </FieldGroup>
          )}
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <ReasonTooltip reason={eligible.length === 0 ? "No unassigned guardian-manager accounts are available." : null}>
          <PendingButton
            type="submit"
            pending={add.isPending}
            pendingLabel="Adding…"
            disabled={eligible.length === 0}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
          >
            Add member
          </PendingButton>
        </ReasonTooltip>
      </DialogFooter>
    </form>
  )
}

function ProvisionScopedAccountForm({ realm }: { realm: RealmView }) {
  const g = useConsole()
  const steps = useSteps(PROVISION_STEPS.length)
  const provision = useProvisionScopedAccount(realm.id)
  const [username, setUsername] = React.useState("")
  const [firstName, setFirstName] = React.useState("")
  const [lastName, setLastName] = React.useState("")
  const [email, setEmail] = React.useState("")
  const [access, setAccess] = React.useState<"viewer" | "operator">("operator")
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const submitInFlightRef = React.useRef(false)

  const cleanUser = username.trim().toLowerCase()

  function personProblem(): FieldProblem | null {
    if (cleanUser.startsWith("service-account-")) {
      return {
        field: "rm-username",
        message: 'Usernames starting with "service-account-" are reserved by Keycloak.',
      }
    }
    if (!SLUG_ID.test(cleanUser)) {
      return {
        field: "rm-username",
        message: "Use 2–63 lowercase letters, digits, dots, hyphens or underscores, starting with a letter or digit.",
      }
    }
    if (!firstName.trim() || firstName.trim().length > 64) {
      return { field: "rm-first", message: "Enter a first name (1–64 characters)." }
    }
    if (!lastName.trim() || lastName.trim().length > 64) {
      return { field: "rm-last", message: "Enter a last name (1–64 characters)." }
    }
    return null
  }

  async function submit() {
    if (provision.isPending || submitInFlightRef.current) return
    const p0 = personProblem()
    if (p0) {
      steps.go(0)
      return setProblem(p0)
    }
    submitInFlightRef.current = true
    const asked = g.state.modal
    try {
      const res = await provision.mutateAsync({
        username: cleanUser,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        access,
      })
      if (
        !g.replaceModalIf(asked, {
          kind: "account-password",
          username: res.member.username,
          password: res.temporaryPassword,
          created: true,
          realmName: realm.name,
        })
      ) {
        g.flash(
          `${res.member.username} created in ${realm.name}. The temporary password was not shown; reset the password on People to issue a new one.`
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      submitInFlightRef.current = false
    }
  }

  return (
    <StepsForm
      title="Provision scoped account"
      description={`Creates a standalone guardian-manager user scoped exclusively to ${realm.name}.`}
      steps={PROVISION_STEPS}
      flow={steps}
      check={(at) => (at === 0 ? personProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Provision account"
      pendingLabel="Provisioning…"
      pending={provision.isPending}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <FieldGroup>
          <FormField id="rm-username" label="Username" hint="Lowercase. Used to sign in." problem={problemOf(problem, "rm-username")}>
            {(aria) => (
              <Input
                {...aria}
                className="font-mono"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value)
                  setProblem(null)
                  setError("")
                }}
                placeholder="t.chen"
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="rm-first" label="First name" problem={problemOf(problem, "rm-first")}>
              {(aria) => (
                <Input
                  {...aria}
                  value={firstName}
                  onChange={(e) => {
                    setFirstName(e.target.value)
                    setProblem(null)
                    setError("")
                  }}
                />
              )}
            </FormField>
            <FormField id="rm-last" label="Last name" problem={problemOf(problem, "rm-last")}>
              {(aria) => (
                <Input
                  {...aria}
                  value={lastName}
                  onChange={(e) => {
                    setLastName(e.target.value)
                    setProblem(null)
                    setError("")
                  }}
                />
              )}
            </FormField>
          </div>
          <FormField id="rm-email" label="Email" optional>
            {(aria) => (
              <Input
                {...aria}
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setError("")
                }}
              />
            )}
          </FormField>
        </FieldGroup>
      )}

      {steps.at === 1 && (
        <ChoiceList
          name="rm-access"
          legend="Sub-realm access"
          value={access}
          onChange={(v) => {
            setAccess(v as "viewer" | "operator")
            setError("")
          }}
          choices={[
            {
              value: "operator",
              title: "Operator",
              detail: "Commission nodes, fetch enrolment manifests, revoke nodes, and view telemetry in this sub-realm.",
            },
            {
              value: "viewer",
              title: "Viewer",
              detail: "Read-only access to nodes, telemetry, blocks, and conflux downloads in this sub-realm.",
            },
          ]}
        />
      )}

      {steps.at === 2 && (
        <StepsReview
          label="Scoped account summary"
          onEdit={(i) => {
            setError("")
            setProblem(null)
            steps.go(i)
          }}
          rows={[
            ["Username", cleanUser, 0],
            ["Name", `${firstName.trim()} ${lastName.trim()}`, 0],
            ["Email", email.trim() || "—", 0],
            ["Sub-realm", realm.name, 1],
            ["Access", access === "operator" ? "Operator" : "Viewer", 1],
          ]}
        >
          <p className="bg-muted px-3 py-2.5 text-xs/relaxed text-foreground/60">
            The temporary password is shown once on the next screen. At first sign-in,{" "}
            <span className="font-mono">{cleanUser}</span> must choose a new password and set up a one-time code (TOTP).
          </p>
        </StepsReview>
      )}
    </StepsForm>
  )
}
