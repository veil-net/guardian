"use client"

/**
 * Manage's record, said one way wherever it shows: what was done to accounts
 * and certificates (the API's two logs), and on a person's page their sign-ins
 * as Keycloak keeps them, changes made around guardian in Keycloak's own
 * console, and the nodes they commissioned or revoked. Each entry names who
 * did it, what, how it ended and where from; a person or a certificate it names
 * leads to them.
 */
import * as React from "react"
import Link from "next/link"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { endpointName, GENERATED_KEY, PROBE_RESULT, PROFILE_LABEL, REASON_LABEL } from "@/components/console/certificates/vocabulary"
import { personHref, personName, roleSaid, roleWord } from "@/components/console/manage/vocabulary"
import { StatusDot, TableRows, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { ACTION, detailOf, OUTCOME } from "@/components/console/realm-control"
import { useAccounts } from "@/hooks/use-accounts"
import { useAuthorities, useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type {
  ApiAccount,
  ApiAccountAction,
  ApiAccountEvent,
  ApiAuthority,
  ApiCertificate,
  ApiControlEvent,
  ApiKeycloakChange,
  ApiPkiEvent,
  ApiRealmControlEvent,
  ApiServiceAccountAction,
  ApiServiceAccountEvent,
  ApiSignIn,
} from "@/lib/guardian/api-types"
import { ftime } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"
import type { ConfluxNode } from "@/lib/guardian/types"

export type RecordKind = "Account" | "Service account" | "Certificate" | "Control" | "Sign-in" | "Keycloak" | "Node"

export interface Outcome {
  word: string
  tone: Tone
}

export interface ActivityEntry {
  key: string
  at: string
  record: RecordKind
  /** Who did it, by username; null when guardian did it itself (a probe, a first serving). */
  actor: string | null
  /** What was done, a sentence starting with its verb; a person or certificate it names is a link. */
  what: React.ReactNode
  /** The same in plain words, for a search. */
  words: string
  outcome: Outcome
  /** Why it failed, in the API's words, under the sentence. */
  problem?: string | null
  /** A quiet line of what it came to: the certificate's profile and authority, a block's reason and reach. */
  detail?: string | null
  from: string | null
}

const DONE: Outcome = { word: "Done", tone: "ok" }
const FAILED: Outcome = { word: "Failed", tone: "bad" }

/** What a record's lines need to name people, certificates and authorities. */
export interface ActivityContext {
  person: (username: string) => ApiAccount | undefined
  cert: (serial: string) => ApiCertificate | undefined
  authority: (id: string) => ApiAuthority | undefined
  openCertificate: (serial: string) => void
  openNode: (id: string) => void
  /** A node's name, by its id, while it is listed. */
  nodeName: (id: string) => string | undefined
  /** A realm's name, by its id. */
  realmName: (id: string) => string
}

/** The people, certificates and authorities the role may read, by what a record names them by. */
export function useActivityContext(): ActivityContext {
  const g = useConsole()
  const accounts = useAccounts(g.can.records)
  const certs = useCertificates({ enabled: g.can.records, poll: false })
  const authorities = useAuthorities({ enabled: g.can.records, poll: false })
  const byUsername = new Map(Object.values(accounts.data ?? {}).map((a) => [a.username, a]))
  return {
    person: (username) => byUsername.get(username),
    cert: (serial) => certs.data?.[serial],
    authority: (id) => authorities.data?.[id],
    openCertificate: g.openCertificate,
    openNode: (id) => g.openNode(id),
    nodeName: (id) => g.nodeById(id)?.name,
    realmName: (id) => {
      const r = g.realmById(id)
      return r ? r.name : id
    },
  }
}

/** A person or a certificate named in a line: underlined, as a link in running text must be to be told apart. */
const link = "text-primary underline underline-offset-4 outline-none focus-visible:decoration-2 dark:text-sidebar-primary"

/** A person a record names: their name, leading to their page, or their username once they are gone. */
function Person({ username, ctx }: { username: string; ctx: ActivityContext }) {
  const a = ctx.person(username)
  if (!a) return <span className="font-mono">{username}</span>
  return (
    <Link href={personHref(a.id)} className={link}>
      {personName(a)}
    </Link>
  )
}

/** Who did it, as a table's Who says it. */
export function Actor({ username, ctx }: { username: string | null; ctx: ActivityContext }) {
  if (!username) return <span className="text-muted-foreground">guardian</span>
  const a = ctx.person(username)
  return a ? <span>{personName(a)}</span> : <span className="font-mono">{username}</span>
}

const actorWords = (username: string | null, ctx: ActivityContext) => {
  if (!username) return "guardian"
  const a = ctx.person(username)
  return a ? `${personName(a)} ${username}` : username
}

/** A thing a record names that opens where it is: a certificate's sheet, a node's. */
function Opens({ name, onOpen, label }: { name: string; onOpen: () => void; label: string }) {
  return (
    <button
      type="button"
      aria-label={`${label} ${name}`}
      onClick={(e) => {
        e.stopPropagation()
        onOpen()
      }}
      className={cn("font-mono", link)}
    >
      {name}
    </button>
  )
}

const ACCOUNT_VERB: Record<ApiAccountAction, string> = {
  created: "Created",
  "role-changed": "Changed the role of",
  disabled: "Disabled",
  enabled: "Enabled",
  "password-reset": "Reset the password of",
  deleted: "Deleted",
  "signed-out": "Signed out",
  unlocked: "Unlocked",
}

/**
 * How Keycloak answered: the record is written before Keycloak is asked, so one
 * it refused stays as failed, and one the API never settled -- it stopped while
 * Keycloak was answering -- as not confirmed.
 */
const ACCOUNT_OUTCOME: Record<ApiAccountEvent["outcome"], Outcome> = {
  done: DONE,
  failed: FAILED,
  pending: { word: "Not confirmed", tone: "muted" },
}

/** What changed beyond the action: the role or manager realm scope before and after. */
function accountDetail(e: ApiAccountEvent) {
  if (e.action === "role-changed") {
    const parts: string[] = []
    if (e.details.from !== undefined || e.details.to !== undefined) {
      parts.push(`${roleWord(e.details.from)} → ${roleWord(e.details.to)}`)
    }
    const scopeWord = (s: unknown) => (s === "specific" ? "Allocated sub-realms" : "All realms")
    const d = e.details as Record<string, unknown>
    if (d.realmScopeFrom !== undefined || d.realmScopeTo !== undefined) {
      parts.push(`scope ${scopeWord(d.realmScopeFrom)} → ${scopeWord(d.realmScopeTo)}`)
    }
    return parts.length ? `: ${parts.join("; ")}` : ""
  }
  if (e.action === "created") return e.details.role ? ` as ${roleSaid(e.details.role)}` : " with no role"
  if (e.action === "deleted") return e.details.role ? ` (${roleWord(e.details.role)})` : ""
  if (e.action === "signed-out") return " everywhere"
  return ""
}

export function accountEntry(e: ApiAccountEvent, ctx: ActivityContext): ActivityEntry {
  const target = ctx.person(e.target)
  const detail = accountDetail(e)
  return {
    key: `account:${e.id}`,
    at: e.at,
    record: "Account",
    actor: e.actor,
    what: (
      <>
        {ACCOUNT_VERB[e.action]} <Person username={e.target} ctx={ctx} />
        {detail}
      </>
    ),
    words: `${actorWords(e.actor, ctx)} ${ACCOUNT_VERB[e.action]} ${e.target} ${target ? personName(target) : ""}${detail} ${ACCOUNT_OUTCOME[e.outcome].word}`,
    outcome: ACCOUNT_OUTCOME[e.outcome],
    from: e.sourceAddr,
  }
}

const SERVICE_ACCOUNT_VERB: Record<ApiServiceAccountAction, string> = {
  created: "Created service account",
  updated: "Updated service account",
  "secret-rotated": "Rotated secret for",
  disabled: "Disabled service account",
  enabled: "Enabled service account",
  revoked: "Revoked service account",
  linked: "Linked an AI client to",
  unlinked: "Unlinked an AI client from",
}

/**
 * A `linked` row, by its detail: the owner's answer at the approval page
 * (`approved`, true or false), or the link a redemption made (`linkId`, under
 * the agent's own account). A failed one with neither is a redemption refused,
 * its `error` saying why.
 */
const linkVerb = (e: ApiServiceAccountEvent) =>
  e.detail?.approved === true
    ? "Approved linking an AI client to"
    : e.detail?.approved === false
      ? "Refused linking an AI client to"
      : SERVICE_ACCOUNT_VERB.linked

export function serviceAccountEntry(e: ApiServiceAccountEvent, ctx: ActivityContext): ActivityEntry {
  const verb = e.action === "linked" ? linkVerb(e) : SERVICE_ACCOUNT_VERB[e.action]
  // A link names the AI client it was: "Claude", "ChatGPT", "A desktop client", or its return address's host.
  const client =
    (e.action === "linked" || e.action === "unlinked") && typeof e.detail?.client === "string" ? e.detail.client : null
  return {
    key: `service-account:${e.id}`,
    at: e.at,
    record: "Service account",
    actor: e.actor,
    what: (
      <>
        {verb} <span className="font-mono">{e.name}</span>{" "}
        <span className="font-mono text-xs text-muted-foreground">({e.clientId})</span>
        {client && `: ${client}`}
      </>
    ),
    words: `${actorWords(e.actor, ctx)} ${verb} ${e.name} ${e.clientId}${client ? `: ${client}` : ""} ${ACCOUNT_OUTCOME[e.outcome].word}`,
    outcome: ACCOUNT_OUTCOME[e.outcome],
    problem: e.error,
    from: e.sourceAddr,
  }
}

/** One line of the certificate service's record, across every certificate and authority. */
export function pkiEntry(e: ApiPkiEvent, ctx: ActivityContext): ActivityEntry {
  const d = e.details as Record<string, string | number | undefined>
  const cert = e.serial ? ctx.cert(e.serial) : undefined
  const certName = cert?.commonName ?? e.serial ?? "a certificate"
  const certNode = cert ? (
    <Opens name={cert.commonName} label="Open certificate" onOpen={() => ctx.openCertificate(cert.serial)} />
  ) : (
    <span className="font-mono">{certName}</span>
  )
  const authority = (e.authorityId ? ctx.authority(e.authorityId)?.name : undefined) ?? (d.name ? String(d.name) : null)
  const where = d.host ? endpointName({ host: String(d.host), port: Number(d.port) }) : "an endpoint"
  const said = (node: React.ReactNode, words: string) => ({ node, words })
  const line = (() => {
    switch (e.action) {
      case "issued":
        return said(
          <>
            Issued {certNode}
            {d.keyOrigin === "generated" ? ` ${GENERATED_KEY}` : ""}
          </>,
          `Issued ${certName}${d.keyOrigin === "generated" ? ` ${GENERATED_KEY}` : ""}`
        )
      case "renewed":
        return said(<>Renewed {certNode}</>, `Renewed ${certName}`)
      case "revoked": {
        const why = d.reason ? `: ${REASON_LABEL[String(d.reason)] ?? d.reason}` : ""
        return said(
          <>
            Revoked {certNode}
            {why}
          </>,
          `Revoked ${certName}${why}`
        )
      }
      case "authority-created":
        return said(<>Created certificate authority {authority ?? ""}</>, `Created certificate authority ${authority ?? ""}`)
      case "authority-changed":
        return said(<>Updated certificate authority {authority ?? ""}</>, `Updated certificate authority ${authority ?? ""}`)
      case "crl-published": {
        const text = `Published revocation list${d.number !== undefined ? ` ${d.number}` : ""}${authority ? ` for ${authority}` : ""}`
        return said(text, text)
      }
      case "endpoint-added":
        return said(<>Started watching <span className="font-mono">{where}</span></>, `Started watching ${where}`)
      case "endpoint-removed":
        return said(<>Stopped watching <span className="font-mono">{where}</span></>, `Stopped watching ${where}`)
      case "served":
        return said(
          <>
            Observed {certNode} served on <span className="font-mono">{where}</span>
          </>,
          `Observed ${certName} served on ${where}`
        )
      case "probe-held":
        return said(<>Probed <span className="font-mono">{where}</span>: {PROBE_RESULT.holds}</>, `Probed ${where}: ${PROBE_RESULT.holds}`)
      case "probe-failed":
        return said(
          <>
            Probed <span className="font-mono">{where}</span>: {PROBE_RESULT.fails}{d.problem ? `, ${String(d.problem)}` : ""}
          </>,
          `Probed ${where}: ${PROBE_RESULT.fails} ${d.problem ?? ""}`
        )
      case "probe-unreachable":
        return said(
          <>
            Probed <span className="font-mono">{where}</span>: {PROBE_RESULT.unreachable}
          </>,
          `Probed ${where}: ${PROBE_RESULT.unreachable}`
        )
      default:
        return said(e.action, e.action)
    }
  })()
  const outcome = e.outcome === "failed" ? FAILED : DONE
  const certified = ["issued", "renewed", "revoked", "served"].includes(e.action) && cert
  return {
    key: `pki:${e.id}`,
    at: e.at,
    record: "Certificate",
    actor: e.actor,
    what: line.node,
    words: `${actorWords(e.actor, ctx)} ${line.words} ${outcome.word} ${e.message ?? ""}`,
    outcome,
    problem: e.outcome === "failed" ? (e.message ?? "Rejected by conflux") : null,
    detail: certified ? `${PROFILE_LABEL[cert.profile]} · ${cert.issuer}` : null,
    from: e.sourceAddr,
  }
}

const CONTROL_WORD: Record<ApiControlEvent["outcome"], string> = { done: "Done", refused: "Refused", failed: "Failed" }

/**
 * One line of the control record: what an operator did to a node through its
 * realm's admin node, its realm named after it, and what it came to (anchor's
 * answer, or its words for a refusal).
 */
export function controlEntry(e: ApiRealmControlEvent, ctx: ActivityContext): ActivityEntry {
  const verb = ACTION[e.action]
  const said = verb.charAt(0).toUpperCase() + verb.slice(1)
  const name = e.nodeId ? ctx.nodeName(e.nodeId) : undefined
  const realm = ctx.realmName(e.realmId)
  const node = e.nodeId && name ? <Opens name={name} label="Open node" onOpen={() => ctx.openNode(e.nodeId!)} /> : null
  const target = e.action === "credential-issued" ? "" : name ? ` ${name}` : e.nodeId ? " a node" : ""
  const outcome: Outcome = { word: CONTROL_WORD[e.outcome], tone: OUTCOME[e.outcome] }
  return {
    key: `control:${e.realmId}:${e.id}`,
    at: e.at,
    record: "Control",
    actor: e.actor,
    what: (
      <>
        {said}
        {node ? <> {node}</> : target} in {realm}
      </>
    ),
    words: `${actorWords(e.actor, ctx)} ${said}${target} in ${realm} ${outcome.word} ${detailOf(e)}`,
    outcome,
    problem: e.outcome === "done" ? null : (e.message ?? null),
    detail: e.outcome === "done" ? detailOf(e) || null : null,
    from: e.sourceAddr,
  }
}

/** Keycloak's word for a refused sign-in, as a person reads it. */
const SIGN_IN_ERROR: Record<string, string> = {
  invalid_user_credentials: "invalid credentials",
  user_temporarily_disabled: "locked out",
  user_disabled: "account disabled",
  user_not_found: "unknown user",
  invalid_authenticator: "invalid one-time code",
}

/** A sign-in, a refusal or a sign-out, as Keycloak recorded it. */
export function signInEntry(s: ApiSignIn): ActivityEntry {
  const refused = s.type.endsWith("_ERROR") || !!s.error
  const what =
    s.type === "LOGIN"
      ? "Signed in"
      : s.type === "LOGOUT"
        ? "Signed out"
        : refused
          ? `Sign-in refused${s.error ? `: ${SIGN_IN_ERROR[s.error] ?? s.error.replaceAll("_", " ")}` : ""}`
          : s.type.toLowerCase().replaceAll("_", " ")
  const outcome: Outcome = refused ? { word: "Refused", tone: "warn" } : DONE
  return {
    key: `sign-in:${s.id}`,
    at: s.at,
    record: "Sign-in",
    actor: s.username,
    what,
    words: `${s.username ?? ""} ${what} ${outcome.word} ${s.ipAddress ?? ""}`,
    outcome,
    from: s.ipAddress,
  }
}

const OPERATION: Record<string, string> = { CREATE: "Created", UPDATE: "Updated", DELETE: "Deleted", ACTION: "Action on" }

/**
 * A change made in Keycloak's own console, around guardian, to this person's
 * account or by them. Those guardian made itself (its service account's) are
 * left out: guardian's own record already says them, in its words.
 */
export function keycloakEntry(c: ApiKeycloakChange, a: Pick<ApiAccount, "id">): ActivityEntry | null {
  if (c.actor?.startsWith("service-account-")) return null
  const theirs = c.resourcePath === `users/${a.id}` || !!c.resourcePath?.startsWith(`users/${a.id}/`)
  const what = `${OPERATION[c.operation] ?? c.operation} ${theirs ? "this account" : (c.resourcePath ?? (c.resourceType ?? "").toLowerCase())} directly in Keycloak`
  return {
    key: `keycloak:${c.id}`,
    at: c.at,
    record: "Keycloak",
    actor: c.actor,
    what,
    words: `${c.actor ?? ""} ${what}`,
    outcome: c.error ? FAILED : DONE,
    problem: c.error,
    from: c.ipAddress,
  }
}

/** The nodes a person commissioned and revoked, from each node's own facts. */
export function machineEntries(
  nodes: (ConfluxNode & { realmName: string })[],
  a: Pick<ApiAccount, "id" | "username">,
  ctx: ActivityContext
): ActivityEntry[] {
  const theirs = (by: string | null) => by === a.id || by === a.username
  return nodes.flatMap((n) => {
    const name = <Opens name={n.name} label="Open node" onOpen={() => ctx.openNode(n.id)} />
    const out: ActivityEntry[] = []
    if (theirs(n.issuedBy))
      out.push({
        key: `commissioned:${n.id}`,
        at: n.issuedAt,
        record: "Node",
        actor: a.username,
        what: (
          <>
            Commissioned {name} in {n.realmName}
          </>
        ),
        words: `Commissioned ${n.name} in ${n.realmName}`,
        outcome: DONE,
        from: null,
      })
    if (n.revokedAt && theirs(n.revokedBy))
      out.push({
        key: `revoked:${n.id}`,
        at: n.revokedAt,
        record: "Node",
        actor: a.username,
        what: <>Revoked {name}</>,
        words: `Revoked ${n.name}`,
        outcome: DONE,
        from: null,
      })
    return out
  })
}

export const newestFirst = (x: ActivityEntry, y: ActivityEntry) => y.at.localeCompare(x.at) || y.key.localeCompare(x.key)

/** How it ended, as the dot and the word: the dot carries the level, the word is the page's colour. */
export function OutcomeMark({ outcome, className }: { outcome: Outcome; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs whitespace-nowrap", className)}>
      <StatusDot tone={outcome.tone} className="size-2" />
      {outcome.word}
    </span>
  )
}

/** Which record a line is from, in a word. */
export function RecordBadge({ record, className }: { record: RecordKind; className?: string }) {
  return (
    <Badge variant="outline" className={cn("shrink-0 font-normal", className)}>
      {record}
    </Badge>
  )
}

/** Why a line failed, under it: the critical mark and the API's words in the page's colour. */
function Problem({ children }: { children: React.ReactNode }) {
  return (
    <span className="mt-0.5 flex items-start gap-1.5 text-xs">
      <StatusDot tone="bad" className="mt-1 size-1.5" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </span>
  )
}

/** When, who and where from, in one quiet line under what was done. */
export function entryMeta(e: ActivityEntry, ctx: ActivityContext, { who = true, when = true }: { who?: boolean; when?: boolean } = {}) {
  const a = e.actor ? ctx.person(e.actor) : undefined
  return [when && `${ftime(e.at)} UTC`, who && (a ? `by ${personName(a)}` : `by ${e.actor ?? "guardian"}`), e.from && `from ${e.from}`]
    .filter(Boolean)
    .join(" · ")
}

/**
 * A run of the record as a phone reads it, newest first: each line's record,
 * what was done with who and when under it, and how it ended.
 */
export function ActivityList({
  entries,
  ctx,
  label,
  self,
  className,
}: {
  entries: ActivityEntry[]
  ctx: ActivityContext
  label: string
  /** The person whose page it is: their own lines leave their name out. */
  self?: string
  className?: string
}) {
  return (
    <ol aria-label={label} className={className}>
      {entries.map((e) => (
        <li key={e.key} className="flex items-start gap-3 border-b px-4 py-2.5 last:border-b-0">
          <RecordBadge record={e.record} className="mt-0.5 max-sm:hidden" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm wrap-anywhere">{e.what}</span>
            {e.problem && <Problem>{e.problem}</Problem>}
            {e.detail && <span className="block text-xs wrap-anywhere text-muted-foreground">{e.detail}</span>}
            <span className="block text-xs text-muted-foreground">
              <span className="sm:hidden">{e.record} · </span>
              {entryMeta(e, ctx, { who: !self || e.actor !== self })}
            </span>
          </span>
          <OutcomeMark outcome={e.outcome} className="mt-0.5 shrink-0" />
        </li>
      ))}
    </ol>
  )
}

/**
 * The record as a table, newest first: when, (who), what with what it came to
 * under it, which record, how it ended, (where from); on a phone, the list.
 * Activity shows who and where from as columns; a person's page under what was
 * done, leaving out their own name.
 */
export function ActivityTable({
  entries,
  ctx,
  label,
  self,
  wide = false,
  animateKey = "rows",
  className,
}: {
  entries: ActivityEntry[]
  ctx: ActivityContext
  label: string
  self?: string
  /** Who and where from as columns of their own: Activity's. */
  wide?: boolean
  /** The operator's own choice that replaced the rows: they fade in. */
  animateKey?: React.Key
  className?: string
}) {
  return (
    <div className={className}>
      <ActivityList entries={entries} ctx={ctx} label={label} self={self} className="md:hidden" />
      <Table aria-label={label} className={cn("max-md:hidden", wide ? "min-w-200" : "min-w-140")}>
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={cn(tableHead, "w-28")}>When (UTC)</TableHead>
            {wide && <TableHead className={cn(tableHead, "w-36")}>Actor</TableHead>}
            <TableHead className={tableHead}>What</TableHead>
            <TableHead className={cn(tableHead, "w-24")}>Record</TableHead>
            <TableHead className={cn(tableHead, "w-28")}>Outcome</TableHead>
            {wide && <TableHead className={cn(tableHead, "w-28")}>Source</TableHead>}
          </TableRow>
        </TableHeader>
        <TableRows animateKey={animateKey}>
          {entries.map((e) => {
            const meta = wide ? null : entryMeta(e, ctx, { when: false, who: !self || e.actor !== self })
            return (
              <TableRow key={e.key} className="hover:bg-muted/50">
                <TableCell className={cn(tableCell, "align-baseline font-mono text-xs text-muted-foreground tabular-nums")}>{ftime(e.at)}</TableCell>
                {wide && (
                  <TableCell className={cn(tableCell, "align-baseline text-sm")}>
                    <Actor username={e.actor} ctx={ctx} />
                  </TableCell>
                )}
                <TableCell className={cn(tableCell, "align-baseline whitespace-normal")}>
                  <span className="block text-sm wrap-anywhere">{e.what}</span>
                  {e.problem && <Problem>{e.problem}</Problem>}
                  {(e.detail || meta) && (
                    <span className="block text-xs wrap-anywhere text-muted-foreground">{[e.detail, meta].filter(Boolean).join(" · ")}</span>
                  )}
                </TableCell>
                <TableCell className={cn(tableCell, "align-baseline text-xs text-foreground/60")}>{e.record}</TableCell>
                <TableCell className={cn(tableCell, "align-baseline")}>
                  <OutcomeMark outcome={e.outcome} />
                </TableCell>
                {wide && (
                  <TableCell className={cn(tableCell, "align-baseline font-mono text-xs tabular-nums", !e.from && "text-muted-foreground")}>
                    {e.from ?? "—"}
                  </TableCell>
                )}
              </TableRow>
            )
          })}
        </TableRows>
      </Table>
    </div>
  )
}
