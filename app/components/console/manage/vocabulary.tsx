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
  "guardian-admin": "Shapes the realm tree, changes people and makes authorities.",
  "guardian-manager": "Commissions and revokes machines, and issues certificates.",
  "guardian-auditor": "Reads everything, acts on nothing.",
  "guardian-user": "Deploys the machines it is handed.",
  none: "May sign in, and sees nothing.",
}

/** What Keycloak still asks of someone at their first sign-in. */
export function pendingWord(action: string) {
  return action === "CONFIGURE_TOTP" ? "set up TOTP" : action === "UPDATE_PASSWORD" ? "choose a password" : action.toLowerCase()
}

export interface PersonState {
  tone: Tone
  word: string
}

/** Whether they may sign in: disabled, setup still to finish, or active. A lockout is said beside it. */
export function personState(a: Pick<ApiAccount, "enabled" | "pending">): PersonState {
  if (!a.enabled) return { tone: "muted", word: "Disabled" }
  if (a.pending.length) return { tone: "warn", word: "Pending setup" }
  return { tone: "ok", word: "Active" }
}

/** The dot and the word, as a person's state always reads. */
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

/** The machines a person answers for. */
export const ownedBy = <N extends Pick<ConfluxNode, "owner">>(nodes: N[], a: Pick<ApiAccount, "id">) =>
  nodes.filter((n) => n.owner.subject === a.id)

/**
 * The machines a person commissioned. The API names the commissioner by their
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
export type PeopleFilter = "all" | "active" | "pending" | "disabled"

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
