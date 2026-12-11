"use client"

/**
 * What an admin changes on a person, beside the value it changes (rule 11):
 * the role in place, disabling and enabling beside the state, unlocking beside
 * the lockout, and the rest -- reset, sign out everywhere, delete -- in the
 * row's menu or the person's page. The People table and a person's page use
 * the same controls, so both offer exactly what the API takes.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { LockOpenIcon, MoreHorizontalIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { RoleSelect, roleOf } from "@/components/console/account-dialogs"
import { ConsequenceList } from "@/components/console/consequence-list"
import { InfoTip } from "@/components/console/info-tip"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { NO_ROLE, ROLE_WHAT, roleSaid, roleWord, type Changeable, type RoleId } from "@/components/console/manage/vocabulary"
import { swap } from "@/components/console/motion"
import { StatusDot } from "@/components/console/primitives"
import { useSignOutAccount, useUnlockAccount, useUpdateAccount } from "@/hooks/use-accounts"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount } from "@/lib/guardian/api-types"
import type { AccountRealmScope } from "@/lib/guardian/types"

/** Inline editor for a `guardian-manager`'s realm scope (`all` vs `specific` allocated sub-realms). */
export function RealmScopeEdit({ account: a, editable }: { account: ApiAccount; editable: boolean }) {
  const g = useConsole()
  const update = useUpdateAccount()
  const { editing, pencil, open, close } = useEditing()
  const current: AccountRealmScope = a.realmScope ?? "all"
  const [scope, setScope] = React.useState<AccountRealmScope>(current)
  const [error, setError] = React.useState("")

  const cancel = () => {
    setError("")
    close()
  }
  async function save() {
    if (scope === current) return cancel()
    try {
      await update.mutateAsync({ id: a.id, realmScope: scope })
      g.flash(
        scope === "specific"
          ? `${a.username} is now scoped to allocated sub-realms.`
          : `${a.username} now has access to all realms.`
      )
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
          label={`${a.username}’s realm scope`}
          onSubmit={save}
          onCancel={cancel}
          pending={update.isPending}
          error={error}
          saveLabel="Save"
          pendingLabel="Saving…"
        >
          <NativeSelect
            aria-label={`Realm scope for ${a.username}`}
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as AccountRealmScope)
              setError("")
            }}
            autoFocus
          >
            <NativeSelectOption value="all">All realms</NativeSelectOption>
            <NativeSelectOption value="specific">Allocated sub-realms only</NativeSelectOption>
          </NativeSelect>
          <p className="text-xs text-foreground/60">
            {scope === "specific"
              ? "Sees only active sub-realms allocated on each sub-realm’s Members panel."
              : "Operates all overlay realms and issues certificates."}
          </p>
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className="flex min-h-6 items-center gap-1.5">
          <span>{current === "specific" ? "Allocated sub-realms" : "All realms"}</span>
          {editable && (
            <EditButton
              ref={pencil}
              label={`${a.username}’s realm scope`}
              onClick={() => {
                setScope(current)
                open()
              }}
            />
          )}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** What a role may do, in its words. */
const roleWhat = (role: string) => ROLE_WHAT[role as RoleId | typeof NO_ROLE] ?? ROLE_WHAT[NO_ROLE]

/**
 * A person's role, as its word, and for an admin who may change it the pencil
 * that turns it into a select. `explain` (a person's page) says under the role
 * what it may do, and in the edit what the role chosen would; removing the role
 * says what that takes away before Save.
 */
export function RoleEdit({
  account: a,
  editable,
  explain = false,
  className,
}: {
  account: ApiAccount
  editable: boolean
  explain?: boolean
  className?: string
}) {
  const g = useConsole()
  const update = useUpdateAccount()
  const { editing, pencil, open, close } = useEditing()
  const [role, setRole] = React.useState<string>(a.role ?? NO_ROLE)
  const [error, setError] = React.useState("")
  const now = a.role ?? NO_ROLE

  const cancel = () => {
    setError("")
    close()
  }
  async function save() {
    if (role === now) return cancel()
    try {
      await update.mutateAsync({ id: a.id, role: roleOf(role) })
      g.flash(
        role === NO_ROLE
          ? `Role removed from ${a.username}. Takes effect on their next request.`
          : `${a.username} is now ${roleSaid(role)}. Takes effect on their next request.`
      )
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
          label={`${a.username}’s role`}
          onSubmit={save}
          onCancel={cancel}
          pending={update.isPending}
          error={error}
          saveLabel={explain && role === NO_ROLE && now !== NO_ROLE ? "Remove role" : "Save"}
          pendingLabel={explain && role === NO_ROLE && now !== NO_ROLE ? "Removing…" : "Saving…"}
          className={className}
        >
          <RoleSelect
            id={`role-${a.id}`}
            compact
            aria-label={`Role for ${a.username}`}
            value={role}
            onChange={(v) => {
              setRole(v)
              setError("")
            }}
            autoFocus
          />
          {explain &&
            (role === NO_ROLE && now !== NO_ROLE ? (
              <ConsequenceList
                label={`What removing ${a.username}’s role does`}
                className="text-xs"
                items={[
                  { key: "now", when: "Next request", what: `${a.username} keeps signing in, with no access to anything.` },
                  { key: "undo", when: "Undo", what: "Choose a role again here." },
                ]}
              />
            ) : (
              <p className="text-xs text-foreground/60">{roleWhat(role)}</p>
            ))}
        </EditForm>
      ) : (
        <motion.span key="view" {...swap} className={cn("flex min-w-0 flex-col gap-0.5", className)}>
          <span className="flex min-h-7 items-center gap-1.5">
            <span className={cn(explain && "font-medium")}>{roleWord(a.role)}</span>
            {editable && (
              <EditButton
                ref={pencil}
                label={`${a.username}’s role`}
                onClick={() => {
                  setRole(now)
                  open()
                }}
              />
            )}
            {explain && (
              <InfoTip label={now === NO_ROLE ? "About having no role" : `About the ${roleWord(now)} role`}>
                Admin includes Manager and Auditor; Manager includes User; Auditor is read-only for auditing and compliance.
              </InfoTip>
            )}
          </span>
          {explain && <span className="text-xs text-foreground/60">{roleWhat(now)}</span>}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/**
 * Disable or Enable, beside the state it changes; either confirms in a dialog
 * that says what happens. `quiet` keeps it out of sight in a table row until
 * the row is under a pointer or keyboard focus, so a column of them does not
 * shout; on touch it always shows.
 */
export function EnableButton({ account: a, quiet = false, size = "sm" }: { account: ApiAccount; quiet?: boolean; size?: "sm" | "default" }) {
  const g = useConsole()
  const open = (e: React.MouseEvent) => {
    // In a row that opens the person: the button is the row's exception.
    e.stopPropagation()
    g.openModal({ kind: "account-enable", accountId: a.id })
  }
  return a.enabled ? (
    <Button size={size} variant="destructive" className={cn(quiet && rowAction)} onClick={open}>
      Disable
    </Button>
  ) : (
    <Button size={size} variant="outline" className={cn(quiet && rowAction)} onClick={open}>
      Enable
    </Button>
  )
}

/**
 * A row's own action beside its value: shown with the row under a pointer or
 * keyboard focus, and always on touch.
 */
export const rowAction =
  "ml-auto pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:focus-visible:opacity-100"

/**
 * Unlock, for an admin who may: it clears Keycloak's failed attempts, takes
 * nothing away, and so asks nothing first. Named for whom it lets in.
 */
export function UnlockButton({ account: a, className }: { account: ApiAccount; className?: string }) {
  const g = useConsole()
  const unlock = useUnlockAccount()
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={unlock.isPending}
      focusableWhenDisabled
      className={cn("data-disabled:opacity-50", className)}
      onClick={(e) => {
        // In a row that opens the person: the button is the row's exception.
        e.stopPropagation()
        unlock.mutate(a.id, {
          onSuccess: () => g.flash(`${a.username} unlocked. Failed sign-in attempts cleared.`),
          onError: (err) => g.flash(err.message),
        })
      }}
    >
      {unlock.isPending ? <Spinner data-icon="inline-start" aria-hidden /> : <LockOpenIcon data-icon="inline-start" />}
      {unlock.isPending ? "Unlocking…" : "Unlock"}
    </Button>
  )
}

/**
 * Locked out by Keycloak's brute-force detection, as the dot (High) and the
 * word, and for an admin who may the button that lets them in.
 */
export function Lockout({ account: a, canUnlock, className }: { account: ApiAccount; canUnlock: boolean; className?: string }) {
  if (!a.lockedOut) return null
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-2", className)}>
      <span className="inline-flex items-center gap-1.5 font-medium">
        <StatusDot tone="warn" className="size-2" />
        Locked out
      </span>
      {canUnlock && <UnlockButton account={a} />}
    </span>
  )
}

/** Sign out everywhere: no confirmation, as it takes nothing away; they sign in again to go on. */
export function useSignOutEverywhere(a: ApiAccount) {
  const g = useConsole()
  const signOut = useSignOutAccount()
  return {
    pending: signOut.isPending,
    run: () =>
      signOut.mutate(a.id, {
        onSuccess: () => g.flash(`All sessions for ${a.username} ended.`),
        onError: (err) => g.flash(err.message),
      }),
  }
}

/** The rest of what an admin may do to this account, in its row's menu. */
export function AccountActions({ account: a, may }: { account: ApiAccount; may: Changeable }) {
  const g = useConsole()
  const signOut = useSignOutEverywhere(a)
  const open = (kind: "account-reset" | "account-delete") => g.openModal({ kind, accountId: a.id })

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon" aria-label={`More for ${a.username}`} onClick={(e) => e.stopPropagation()} />}
            />
          }
        >
          <MoreHorizontalIcon />
        </TooltipTrigger>
        <TooltipContent>More for {a.username}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-52" onClick={(e) => e.stopPropagation()}>
        {may.reset && <DropdownMenuItem onClick={() => open("account-reset")}>Reset password…</DropdownMenuItem>}
        {may.signOut && <DropdownMenuItem onClick={signOut.run}>Sign out everywhere</DropdownMenuItem>}
        {may.remove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => open("account-delete")}>
              Delete account…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
