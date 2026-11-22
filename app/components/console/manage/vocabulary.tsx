"use client"

/**
 * How every Manage page says a person: their name and initials, their role in
 * a word, their state as the dot and the word, their last sign-in and lockout,
 * what an admin may change on them, and what they look after. One place, so the
 * overview, People, a person's page and the activity agree.
 */
import { cn } from "cn"

import { StatusDot } from "@/components/console/primitives"
import { personName } from "@/components/console/protect/vocabulary"
import type { ApiAccount, ApiCertificate } from "@/lib/guardian/api-types"
import { fdate, ftime } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"
import type { ConfluxNode } from "@/lib/guardian/types"

export { personName }

/** A role's value when there is none: the select's and the address's word for it. */
export const NO_ROLE = "none"

export type RoleId = NonNullable<ApiAccount["role"]>

/** The roles, highest first: each includes the ones below it. */
export const ROLE_ORDER: RoleId[] = ["guardian-admin", "guardian-manager", "guardian-auditor", "guardian-user"]

/** A role as a person reads it; Keycloak's own name is in the role's tip. */
export const ROLE_WORD: Record<RoleId | typeof NO_ROLE, string> = {
  "guardian-admin": "Admin",
  "guardian-manager": "Manager",
  "guardian-auditor": "Auditor",
  "guardian-user": "User",
  none: "No role",
}

export const roleWord = (role: string | null | undefined) => ROLE_WORD[(role ?? NO_ROLE) as RoleId] ?? role ?? "No role"

/** The same in running text: "is now a manager", "created as an auditor". */
const ROLE_SAID: Record<RoleId, string> = {
  "guardian-admin": "an admin",
  "guardian-manager": "a manager",
  "guardian-auditor": "an auditor",
  "guardian-user": "a user",
}

export const roleSaid = (role: string | null | undefined) =>
  !role || role === NO_ROLE ? "without a role" : (ROLE_SAID[role as RoleId] ?? role)

/** What a role may do, beside its name. */
export const ROLE_WHAT: Record<RoleId | typeof NO_ROLE, string> = {
  "guardian-admin": "Manages realms, accounts and certificate authorities.",
  "guardian-manager": "Commissions and revokes nodes, and issues certificates.",
  "guardian-auditor": "Read-only access to all records.",
  "guardian-user": "Deploys nodes with the credentials issued to them.",
  none: "Can sign in, with no access.",
}

/** What Keycloak still asks of someone at their first sign-in. */
export function pendingWord(action: string) {
  return action === "CONFIGURE_TOTP" ? "set up TOTP" : action === "UPDATE_PASSWORD" ? "choose a password" : action.toLowerCase()
}

export interface PersonState {
  tone: Tone
  word: string
}

/**
 * An account's one state, as every Manage page says it: disabled, locked out
 * by Keycloak's brute-force detection, setup still to finish, or active. A
 * lockout blocks sign-in, so it outranks pending setup; a disabled account is
 * disabled whatever else holds.
 */
export type AccountState = "active" | "pending" | "locked" | "disabled"

export const ACCOUNT_STATE: Record<AccountState, PersonState> = {
  active: { tone: "ok", word: "Active" },
  pending: { tone: "default", word: "Pending setup" },
  locked: { tone: "warn", word: "Locked out" },
  disabled: { tone: "muted", word: "Disabled" },
}

/** The states in the order a filter lists them. */
export const ACCOUNT_STATES: AccountState[] = ["active", "pending", "locked", "disabled"]

export function accountState(a: Pick<ApiAccount, "enabled" | "pending" | "lockedOut">): AccountState {
  if (!a.enabled) return "disabled"
  if (a.lockedOut) return "locked"
  if (a.pending.length) return "pending"
  return "active"
}

/**
 * Why an account needs someone, as Manage's overview and the Overview both say
 * it: locked out is High (Keycloak's brute-force detection), setup still to
 * finish Medium (what Keycloak still asks), a disabled account still holding a
 * role Low. Anything else needs nobody.
 */
export function accountNeed(
  a: Pick<ApiAccount, "enabled" | "pending" | "lockedOut" | "role">
): { level: "high" | "medium" | "low"; said: string; why: string } | null {
  const state = accountState(a)
  if (state === "locked") return { level: "high", said: "locked out", why: "Keycloak brute-force detection" }
  if (state === "pending") return { level: "medium", said: "pending setup", why: a.pending.map(pendingWord).join(", ") }
  if (state === "disabled" && a.role) return { level: "low", said: "disabled, still holds a role", why: `Holds the ${roleWord(a.role)} role` }
  return null
}

/** Its state's dot and word. */
export const personState = (a: Pick<ApiAccount, "enabled" | "pending" | "lockedOut">): PersonState => ACCOUNT_STATE[accountState(a)]

/** The account state mark: the dot and the word, as a person's state always reads. */
export function PersonStateMark({ state, className }: { state: PersonState; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <StatusDot tone={state.tone} className="size-2" />
      <span className="truncate">{state.word}</span>
    </span>
  )
}

/** Two letters for a person's square: their initials, else their username's first two. */
export const initialsOf = (a: Pick<ApiAccount, "firstName" | "lastName" | "username">) =>
  (`${a.firstName.charAt(0)}${a.lastName.charAt(0)}`.trim() || a.username.slice(0, 2)).toUpperCase()

/** A person's square of initials, beside their name. Decorative: the name says who. */
export function Initials({
  a,
  size = "default",
  className,
}: {
  a: Pick<ApiAccount, "firstName" | "lastName" | "username">
  size?: "default" | "lg"
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center bg-muted font-semibold text-foreground",
        size === "lg" ? "size-12 text-base" : "size-7 text-xs",
        className
      )}
    >
      {initialsOf(a)}
    </span>
  )
}

/** A person's own page. */
export const personHref = (id: string) => `/manage/people/${encodeURIComponent(id)}`

/** Their last sign-in as a table says it: the date, or that none is recorded. */
export const lastSignInDate = (a: Pick<ApiAccount, "lastSignInAt">) => (a.lastSignInAt ? fdate(a.lastSignInAt) : null)

/** And to the minute, as their page says it. */
export const lastSignInTime = (a: Pick<ApiAccount, "lastSignInAt">) => (a.lastSignInAt ? `${ftime(a.lastSignInAt)} UTC` : null)

/**
 * What an admin may change on this account here: nothing on their own or a
 * protected one. Brokered, the identity provider holds the rest, and only
 * disabling and signing out a federated account remain; a lockout is
 * Keycloak's whoever holds the account, so unlocking stays.
 */
export function changeable(a: Pick<ApiAccount, "self" | "protected" | "federated">, isAdmin: boolean, brokered: boolean) {
  const open = isAdmin && !a.self && !a.protected
  const federatedOrLocal = open && (!brokered || a.federated)
  return {
    role: open && !brokered,
    enabled: federatedOrLocal,
    reset: open && !brokered,
    signOut: federatedOrLocal,
    remove: open && !brokered,
    unlock: open,
    /** Anything at all: the row's menu shows. */
    any: federatedOrLocal,
  }
}

export type Changeable = ReturnType<typeof changeable>

/** The nodes a person owns. */
export const ownedBy = <N extends Pick<ConfluxNode, "owner">>(nodes: N[], a: Pick<ApiAccount, "id">) =>
  nodes.filter((n) => n.owner.subject === a.id)

/**
 * The nodes a person commissioned. The API names the commissioner by their
 * Keycloak id; a record may carry the username, so either matches.
 */
export const commissionedBy = <N extends Pick<ConfluxNode, "issuedBy">>(nodes: N[], a: Pick<ApiAccount, "id" | "username">) =>
  nodes.filter((n) => n.issuedBy === a.id || n.issuedBy === a.username)

/** The certificates a person issued: the API names them by username, or by id when Keycloak gave none. */
export const issuedBy = (certs: ApiCertificate[], a: Pick<ApiAccount, "id" | "username">) =>
  certs.filter((c) => c.issuedBy === a.username || c.issuedBy === a.id)

/** A first name for running text: "issued by Morgan". */
export const firstName = (a: Pick<ApiAccount, "firstName" | "username">) => a.firstName.trim() || a.username

/** The People page's address: its filter and role, so a link opens either. */
export type PeopleFilter = "all" | AccountState

export interface PeopleParams {
  filter: PeopleFilter
  role: string
}

export function peopleHref(p: Partial<PeopleParams>) {
  const q = new URLSearchParams()
  if (p.filter && p.filter !== "all") q.set("filter", p.filter)
  if (p.role) q.set("role", p.role)
  const s = q.toString()
  return `/manage/people${s ? `?${s}` : ""}`
}
