"use client"

/**
 * Creating and changing the people who sign in to this console. Every one of
 * these is an admin's, against Keycloak through the API; the API refuses an
 * admin's own account, a protected one, and anything that would leave no
 * enabled admin, in its own words, which are shown as they come.
 */
import * as React from "react"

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
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { ChoiceList } from "@/components/console/choice-list"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { ACCOUNT_STATE, accountState, NO_ROLE, personName, ROLE_ORDER, ROLE_WHAT, roleWord } from "@/components/console/manage/vocabulary"
import { FactList } from "@/components/console/primitives"
import { ShownOnce } from "@/components/console/shown-once"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import {
  useAccounts,
  useCreateAccount,
  useDeleteAccount,
  useResetAccountPassword,
  useUpdateAccount,
} from "@/hooks/use-accounts"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount } from "@/lib/guardian/api-types"
import { SLUG_ID } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

export { NO_ROLE }

export const roleOf = (value: string): ApiAccount["role"] => (value === NO_ROLE ? null : (value as ApiAccount["role"]))

/** The four roles and none, by their words; each option's value is Keycloak's name. `compact` names them alone, for a table cell. */
export function RoleSelect({
  id,
  value,
  onChange,
  compact = false,
  ...props
}: {
  id: string
  value: string
  onChange: (value: string) => void
  compact?: boolean
} & Pick<React.ComponentProps<"select">, "aria-label" | "autoFocus" | "disabled">) {
  return (
    <NativeSelect
      id={id}
      size={compact ? "sm" : "default"}
      className={compact ? undefined : "w-full"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...props}
    >
      {[...ROLE_ORDER, NO_ROLE].map((r) => (
        <NativeSelectOption key={r} value={r}>
          {compact ? roleWord(r) : `${roleWord(r)} — ${ROLE_WHAT[r as keyof typeof ROLE_WHAT]}`}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
}

const NEW_ACCOUNT_STEPS: Step[] = [
  { id: "person", label: "Person" },
  { id: "role", label: "Role" },
  { id: "review", label: "Review" },
]

export function NewAccountDialog() {
  const g = useConsole()
  return (
    <Dialog open={g.state.modal?.kind === "new-account"} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className={stepsDialog}>
        <NewAccountForm />
      </DialogContent>
    </Dialog>
  )
}

/** Creating an account in three steps: who, with which role, then both once more, each problem said under its field. */
function NewAccountForm() {
  const g = useConsole()
  const steps = useSteps(NEW_ACCOUNT_STEPS.length)
  const create = useCreateAccount()
  const accounts = useAccounts(g.can.audit)
  const [f, setF] = React.useState({ username: "", firstName: "", lastName: "", email: "", role: "guardian-user" })
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const set = (k: keyof typeof f) => (value: string) => {
    setF((s) => ({ ...s, [k]: value }))
    setError("")
    setProblem(null)
  }
  const username = f.username.trim().toLowerCase()

  function personProblem(): FieldProblem | null {
    if (!SLUG_ID.test(username) || username.startsWith("service-account-"))
      return {
        field: "a-username",
        message: "Usernames are 2–63 lowercase letters, digits, dots, hyphens or underscores, starting with a letter or digit.",
      }
    if (Object.values(accounts.data ?? {}).some((a) => a.username === username))
      return { field: "a-username", message: `An account named ${username} already exists` }
    if (!f.firstName.trim()) return { field: "a-first", message: "Enter a first and last name." }
    if (!f.lastName.trim()) return { field: "a-last", message: "Enter a first and last name." }
    return null
  }

  async function submit() {
    const found = personProblem()
    if (found) {
      steps.go(0)
      return setProblem(found)
    }
    const asked = g.state.modal
    try {
      const { account, temporaryPassword } = await create.mutateAsync({
        username,
        firstName: f.firstName.trim(),
        lastName: f.lastName.trim(),
        ...(f.email.trim() ? { email: f.email.trim() } : {}),
        role: roleOf(f.role),
      })
      // Shown only in the dialog that asked for it, if it is still open; a
      // password that lands after it closed is dropped, and a reset makes another.
      if (!g.replaceModalIf(asked, { kind: "account-password", username: account.username, password: temporaryPassword, created: true }))
        g.flash(`${account.username} created. The temporary password was not shown; reset the password to issue a new one.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Create account"
      description="Creates a Keycloak account with one role or none, and a temporary password."
      steps={NEW_ACCOUNT_STEPS}
      flow={steps}
      check={(at) => (at === 0 ? personProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Create account"
      pendingLabel="Creating…"
      pending={create.isPending}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <FieldGroup>
          <FormField id="a-username" label="Username" hint="Lowercase. Used to sign in." problem={problemOf(problem, "a-username")}>
            {(aria) => (
              <Input
                {...aria}
                className="font-mono"
                value={f.username}
                onChange={(e) => set("username")(e.target.value)}
                placeholder="j.okafor"
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
            <FormField id="a-first" label="First name" problem={problemOf(problem, "a-first")}>
              {(aria) => <Input {...aria} value={f.firstName} onChange={(e) => set("firstName")(e.target.value)} autoComplete="off" />}
            </FormField>
            <FormField id="a-last" label="Last name" problem={problemOf(problem, "a-last")}>
              {(aria) => <Input {...aria} value={f.lastName} onChange={(e) => set("lastName")(e.target.value)} autoComplete="off" />}
            </FormField>
          </div>
          <FormField id="a-email" label="Email" optional>
            {(aria) => <Input {...aria} type="email" value={f.email} onChange={(e) => set("email")(e.target.value)} autoComplete="off" />}
          </FormField>
        </FieldGroup>
      )}

      {steps.at === 1 && (
        <ChoiceList
          name="a-role"
          legend="Role"
          info={{
            label: "About roles",
            text: "Admin includes Manager and Auditor; Manager includes User; Auditor is read-only for auditing and compliance. Assign the least-privileged role that meets the need.",
          }}
          value={f.role}
          onChange={set("role")}
          choices={[...ROLE_ORDER, NO_ROLE].map((r) => ({
            value: r,
            title: roleWord(r),
            detail: ROLE_WHAT[r as keyof typeof ROLE_WHAT],
          }))}
        />
      )}

      {steps.at === 2 && (
        <StepsReview
          label="What will be created"
          onEdit={(i) => {
            setError("")
            setProblem(null)
            steps.go(i)
          }}
          rows={[
            ["Username", username, 0],
            ["Name", `${f.firstName.trim()} ${f.lastName.trim()}`, 0],
            ["Email", f.email.trim() || "—", 0],
            ["Role", roleWord(f.role), 1],
          ]}
        >
          <p className="bg-muted px-3 py-2.5 text-xs/relaxed text-foreground/60">
            The temporary password is shown once, on the next screen. At first sign-in,{" "}
            <span className="font-mono">{username}</span> must set up a one-time code and choose a new password.
          </p>
        </StepsReview>
      )}
    </StepsForm>
  )
}

type PasswordOverlay = Extract<Overlay, { kind: "account-password" }>

/** The one time a temporary password is shown. Closing this forgets it, once it has animated away. */
export function TemporaryPasswordDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown, forget] = useLatest(modal?.kind === "account-password" ? modal : null)
  return (
    <Dialog
      open={modal?.kind === "account-password"}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {shown && <TemporaryPassword overlay={shown} />}
      </DialogContent>
    </Dialog>
  )
}

/**
 * The temporary password, handed over once: the warning, the password with
 * Copy, and for an account just made what it is now (its name, its role, its
 * state, pending setup), then Done.
 */
function TemporaryPassword({ overlay }: { overlay: PasswordOverlay }) {
  const g = useConsole()
  const accounts = useAccounts(g.can.audit)
  const a = Object.values(accounts.data ?? {}).find((x) => x.username === overlay.username)

  return (
    <>
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>
          {overlay.realmName ? "Scoped account created" : `Temporary password for ${overlay.username}`}
        </DialogTitle>
        <DialogDescription>
          {overlay.realmName ? (
            <>
              <span className="font-mono">{overlay.username}</span> is restricted strictly to{" "}
              <span className="font-medium text-foreground">{overlay.realmName}</span>.
            </>
          ) : overlay.created ? (
            "Account created. Deliver this password to the user over a trusted channel."
          ) : (
            "All sessions for this account have ended. Deliver this password over a trusted channel."
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ShownOnce secret={{ label: "Temporary password", value: overlay.password }}>
            {overlay.created ? (
              <>
                At first sign-in, <span className="font-mono">{overlay.username}</span> must set up a one-time code (TOTP) and choose a new
                password.
              </>
            ) : (
              <>
                At next sign-in, <span className="font-mono">{overlay.username}</span> must choose a new password. Their one-time code is
                unchanged.
              </>
            )}
          </ShownOnce>
          {overlay.created && !overlay.realmName && a && (
            <FactList
              sans
              wrap
              keyClassName="w-24"
              className="[&_dd]:text-xs"
              facts={[
                {
                  k: "Account",
                  v: (
                    <>
                      <span className="font-mono">{a.username}</span> · {personName(a)}
                    </>
                  ),
                },
                { k: "Role", v: roleWord(a.role) },
                { k: "State", v: ACCOUNT_STATE[accountState(a)].word, tone: ACCOUNT_STATE[accountState(a)].tone },
              ]}
            />
          )}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <Button onClick={g.closeModal}>Done</Button>
      </DialogFooter>
    </>
  )
}

type AccountOverlay = Extract<Overlay, { kind: "account-enable" | "account-reset" | "account-delete" }>

/** The account a change dialog is open for, kept while it closes and let go of once it has. */
function useAccountOverlay(kind: AccountOverlay["kind"]) {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown, forget] = useLatest(mine)
  // Read only while one is open: the dialogs are mounted on every page, most of which show no people.
  const accounts = useAccounts(g.can.audit && shown !== null)
  const account = shown ? accounts.data?.[shown.accountId] : undefined
  return {
    account,
    dialog: {
      open: mine !== null,
      onOpenChange: (o: boolean) => !o && g.closeModal(),
      onOpenChangeComplete: (o: boolean) => !o && forget(),
    },
  }
}

/** Errors as the API words them, beside a submit that runs one mutation. */
function useSubmit() {
  const [error, setError] = React.useState("")
  const run = async (work: () => Promise<unknown>) => {
    setError("")
    try {
      await work()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
  }
  return { error, run }
}

export function EnableAccountDialog() {
  const { account, dialog } = useAccountOverlay("account-enable")
  return (
    <Dialog {...dialog}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {account && <EnableForm account={account} />}
      </DialogContent>
    </Dialog>
  )
}

function EnableForm({ account }: { account: ApiAccount }) {
  const g = useConsole()
  const update = useUpdateAccount()
  const { error, run } = useSubmit()
  const disabling = account.enabled

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    if (await run(() => update.mutateAsync({ id: account.id, enabled: !disabling }))) {
      g.closeModalIf(asked)
      g.flash(disabling ? `${account.username} disabled. All sessions ended.` : `${account.username} enabled.`)
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>
          {disabling ? "Disable" : "Enable"} {account.username}?
        </DialogTitle>
        <DialogDescription>
          {disabling
            ? "All sessions for this account end immediately, and sign-in is blocked until an admin enables it again. Nothing is deleted."
            : "The account can sign in again with its existing password and one-time code."}
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          {disabling && (
            <ConsequenceList
              items={[
                { key: "now", when: "Now", what: `Every session of ${account.username} ends, and sign-in is refused.` },
                { key: "kept", when: "Kept", what: "The account, its role, its password and one-time code, and the nodes it owns." },
                { key: "undo", when: "Undo", what: "Enable the account; it signs in again as before." },
              ]}
            />
          )}
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          variant={disabling ? "destructive" : "default"}
          disabled={update.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
        >
          {update.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {update.isPending ? (disabling ? "Disabling…" : "Enabling…") : disabling ? "Disable account" : "Enable account"}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function ResetPasswordDialog() {
  const { account, dialog } = useAccountOverlay("account-reset")
  return (
    <Dialog {...dialog}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {account && <ResetForm account={account} />}
      </DialogContent>
    </Dialog>
  )
}

function ResetForm({ account }: { account: ApiAccount }) {
  const g = useConsole()
  const reset = useResetAccountPassword()
  const { error, run } = useSubmit()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    let password = ""
    if (await run(async () => (password = (await reset.mutateAsync(account.id)).temporaryPassword))) {
      if (!g.replaceModalIf(asked, { kind: "account-password", username: account.username, password, created: false }))
        g.flash(`Password for ${account.username} reset. The temporary password was not shown; reset again to issue a new one.`)
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Reset {account.username}’s password?</DialogTitle>
        <DialogDescription>
          The current password stops working and all sessions end immediately. A temporary password is shown once; at
          next sign-in the user must choose a new one. The one-time code is unchanged.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: "The current password stops working, and every session ends." },
              { key: "next", when: "Next sign-in", what: `${account.username} signs in with the temporary password, then chooses a new one.` },
              { key: "undo", when: "Undo", what: "Not possible. The old password cannot be restored." },
            ]}
          />
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={reset.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {reset.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {reset.isPending ? "Resetting…" : "Reset password"}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function DeleteAccountDialog() {
  const { account, dialog } = useAccountOverlay("account-delete")
  return (
    <Dialog {...dialog}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        {account && <DeleteForm account={account} />}
      </DialogContent>
    </Dialog>
  )
}

function DeleteForm({ account }: { account: ApiAccount }) {
  const g = useConsole()
  const remove = useDeleteAccount()
  const { error, run } = useSubmit()
  const [typed, setTyped] = React.useState("")
  const matches = typed === account.username

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    if (!matches) return
    if (await run(() => remove.mutateAsync(account.id))) {
      g.closeModalIf(asked)
      g.flash(`${account.username} deleted. Its activity remains in the log.`)
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Delete {account.username}?</DialogTitle>
        <DialogDescription>
          The account, its password and one-time code are permanently removed from Keycloak. This cannot be undone. To
          suspend access instead, disable the account.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: "The account, its password and one-time code leave Keycloak, and every session ends." },
              { key: "kept", when: "Kept", what: "Its activity, in the record, under its username." },
              { key: "undo", when: "Undo", what: "Not possible. A new account can be created with the same username." },
            ]}
          />
          <FormField
            id="delete-confirm"
            label={
              <>
                Type <span className="font-mono">{account.username}</span> to confirm
              </>
            }
            hint={typed && !matches ? "Does not match." : undefined}
          >
            {(aria) => (
              <Input {...aria} className="font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus />
            )}
          </FormField>
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 border-t px-4 py-3 sm:px-5">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          variant="destructive"
          disabled={!matches || remove.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
        >
          {remove.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {remove.isPending ? "Deleting…" : "Delete account"}
        </Button>
      </DialogFooter>
    </form>
  )
}
