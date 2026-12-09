"use client"

import * as React from "react"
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
import { Loading, PanelHeader } from "@/components/console/primitives"
import { ShownOnce } from "@/components/console/shown-once"
import { ReadError } from "@/components/console/states"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useAccounts } from "@/hooks/use-accounts"
import { useConsole, type RealmView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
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

const USERNAME = /^[a-z0-9][a-z0-9._-]{1,62}$/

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
 * both standalone and brokered modes), adjust access, or remove allocation.
 */
export function RealmMembersPanel({ r }: { r: RealmView }) {
  const g = useConsole()
  const members = useRealmMembers(r.id, !r.isRoot && g.can.audit)
  const update = useUpdateRealmMember(r.id)
  const brokered = g.deployment.identityMode === "brokered"
  const writable = g.can.realm && r.status !== "archived"
  const [provisionOpen, setProvisionOpen] = React.useState(false)
  const [addOpen, setAddOpen] = React.useState(false)
  const [removingState, setRemovingState] = React.useState<ApiRealmMember | null>(null)
  const [removing, forgetRemoving] = useLatest(removingState)
  const [provisionedState, setProvisionedState] = React.useState<{ username: string; password: string } | null>(null)
  const [provisioned, forgetProvisioned] = useLatest(provisionedState)

  const list = Object.values(members.data ?? {})

  async function changeAccess(member: ApiRealmMember, access: "viewer" | "operator") {
    try {
      await update.mutateAsync({ subject: member.subject, access })
      g.flash(`${member.username} is now ${access === "operator" ? "an operator" : "a viewer"} in ${r.name}.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={
            <span className="flex items-center gap-1.5">
              Members
              <InfoTip label="About sub-realm members">
                Scoped manager accounts (guardian-manager with allocated sub-realm scope) see only their assigned
                sub-realms and cannot view other realms, Manage, Audit, or stack settings.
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
                  <Button variant="outline" size="sm" onClick={() => setProvisionOpen(true)}>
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
                    {writable ? (
                      <NativeSelect
                        size="sm"
                        aria-label={`Access for ${m.username}`}
                        value={m.access}
                        disabled={update.isPending}
                        onChange={(e) => void changeAccess(m, e.target.value as "viewer" | "operator")}
                      >
                        <NativeSelectOption value="operator">Operator</NativeSelectOption>
                        <NativeSelectOption value="viewer">Viewer</NativeSelectOption>
                      </NativeSelect>
                    ) : (
                      <Badge variant="outline" className={cn(m.access === "operator" ? toneBadge.ok : toneBadge.muted)}>
                        {m.access === "operator" ? "Operator" : "Viewer"}
                      </Badge>
                    )}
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

      <Dialog open={provisionOpen} onOpenChange={setProvisionOpen}>
        <DialogContent className={stepsDialog}>
          {provisionOpen && (
            <ProvisionScopedAccountForm
              realm={r}
              onProvisioned={(res) => {
                setProvisionOpen(false)
                setProvisionedState(res)
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!provisionedState}
        onOpenChange={(o) => !o && setProvisionedState(null)}
        onOpenChangeComplete={(o) => !o && forgetProvisioned()}
      >
        <DialogContent>
          {provisioned && (
            <>
              <DialogHeader>
                <DialogTitle>Scoped account created</DialogTitle>
                <DialogDescription>
                  <span className="font-mono">{provisioned.username}</span> is restricted strictly to{" "}
                  <span className="font-medium text-foreground">{r.name}</span>.
                </DialogDescription>
              </DialogHeader>
              <ShownOnce secret={{ label: "Temporary password", value: provisioned.password }}>
                At first sign-in, <span className="font-mono">{provisioned.username}</span> must choose a new password
                and set up a one-time code (TOTP).
              </ShownOnce>
              <DialogFooter>
                <DialogClose render={<Button />}>Done</DialogClose>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!removingState}
        onOpenChange={(o) => !o && setRemovingState(null)}
        onOpenChangeComplete={(o) => !o && forgetRemoving()}
      >
        <DialogContent>
          {removing && (
            <RemoveMemberForm
              key={removing.id}
              realm={r}
              member={removing}
              onDone={() => {
                setRemovingState(null)
                g.flash(`Removed ${removing.username} from ${r.name}.`)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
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

  async function confirm() {
    setError("")
    try {
      await remove.mutateAsync(member.subject)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Remove {member.username} from {realm.name}?
        </DialogTitle>
        <DialogDescription>Revokes this account&apos;s access to the sub-realm immediately.</DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: `${member.username} will no longer see ${realm.name} or its nodes.` },
          { key: "acct", when: "Account", what: "The Keycloak user account itself remains until deleted separately." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={remove.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {remove.isPending ? "Removing…" : "Remove member"}
        </Button>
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
      <DialogContent>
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
  const existingSubjects = new Set(existing.map((m) => m.subject))
  const eligible = Object.values(accounts.data ?? {}).filter(
    (a) => a.role === "guardian-manager" && !a.externalAuditor && !a.protected && !existingSubjects.has(a.id)
  )
  const [subject, setSubject] = React.useState("")
  const [access, setAccess] = React.useState<"viewer" | "operator">("operator")
  const [error, setError] = React.useState("")

  const chosen = subject || eligible[0]?.id || ""

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!chosen) return setError("Select an account to add.")
    setError("")
    try {
      const added = await add.mutateAsync({ subject: chosen, access })
      onClose()
      g.flash(`Added ${added.username} to ${realm.name}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Add member to {realm.name}</DialogTitle>
        <DialogDescription>
          Allocates an existing <span className="font-mono">guardian-manager</span> account to this sub-realm and sets
          its realm scope to allocated sub-realms.
        </DialogDescription>
      </DialogHeader>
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
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          disabled={add.isPending || eligible.length === 0}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
        >
          {add.isPending ? "Adding…" : "Add member"}
        </Button>
      </DialogFooter>
    </form>
  )
}

function ProvisionScopedAccountForm({
  realm,
  onProvisioned,
}: {
  realm: RealmView
  onProvisioned: (res: { username: string; password: string }) => void
}) {
  const steps = useSteps(PROVISION_STEPS.length)
  const provision = useProvisionScopedAccount(realm.id)
  const [username, setUsername] = React.useState("")
  const [firstName, setFirstName] = React.useState("")
  const [lastName, setLastName] = React.useState("")
  const [email, setEmail] = React.useState("")
  const [access, setAccess] = React.useState<"viewer" | "operator">("operator")
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  const cleanUser = username.trim().toLowerCase()

  function personProblem(): FieldProblem | null {
    if (cleanUser.startsWith("service-account-")) {
      return {
        field: "rm-username",
        message: 'Usernames starting with "service-account-" are reserved by Keycloak.',
      }
    }
    if (!USERNAME.test(cleanUser)) {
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
    const p0 = personProblem()
    if (p0) {
      steps.go(0)
      return setProblem(p0)
    }
    try {
      const res = await provision.mutateAsync({
        username: cleanUser,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        access,
      })
      onProvisioned({ username: res.member.username, password: res.temporaryPassword })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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
              detail: "Read-only access to nodes, telemetry, blocks, and Conflux downloads in this sub-realm.",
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
