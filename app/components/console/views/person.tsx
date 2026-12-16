"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronLeftIcon, ChevronRightIcon, UserIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { AttentionList, type AttentionItem, type AttentionLevel } from "@/components/console/attention-list"
import { Algorithm } from "@/components/console/class-mark"
import { CertificateListItem } from "@/components/console/certificates/certificates-tab"
import { CertExpiry, CertStatusMark, PROFILE_LABEL } from "@/components/console/certificates/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { EndSection, type EndItem } from "@/components/console/end-section"
import { InfoTip } from "@/components/console/info-tip"
import {
  accountEntry,
  ActivityTable,
  keycloakEntry,
  machineEntries,
  newestFirst,
  pkiEntry,
  signInEntry,
  useActivityContext,
} from "@/components/console/manage/activity"
import { EnableButton, Lockout, RealmScopeEdit, RoleEdit, useSignOutEverywhere } from "@/components/console/manage/person-controls"
import {
  accountState,
  changeable,
  commissionedBy,
  Initials,
  issuedBy,
  lastSignInTime,
  ownedBy,
  pendingWord,
  personName,
  personState,
  PersonStateMark,
  roleWord,
  type Changeable,
} from "@/components/console/manage/vocabulary"
import { NodeListItem } from "@/components/console/node-list"
import {
  dataPanel,
  dataPanelBody,
  FactList,
  linkText,
  Loading,
  LoadOlder,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  tableCell,
  tableHead,
  tableHeadRow,
  TableRows,
} from "@/components/console/primitives"
import { OwnerEdit } from "@/components/console/protect/owner"
import { careOf, CredentialMeter, machinesHref, machineState, StateMark } from "@/components/console/protect/vocabulary"
import { useAccountEvents, useAccounts, useUnlockAccount } from "@/hooks/use-accounts"
import { useKeycloakChanges, useSignIns } from "@/hooks/use-audit"
import { useCertificates, usePkiEvents, useRefreshCertificates } from "@/hooks/use-certificates"
import { useConsole, useRefreshFleet, type NodeView } from "@/hooks/use-console"
import type { ApiAccount, ApiCertificate, ApiSignIn } from "@/lib/guardian/api-types"
import { daysLeft, fdate, ftime, plural } from "@/lib/guardian/format"
import { timeLeftTone, type Tone } from "@/lib/guardian/tone"
import { mergedRecord } from "@/lib/query"
import { emptyCard, EmptyState, ReadError, retryAll } from "@/components/console/states"

/** Rows a person's table shows before it pages, with a search and a refresh above it. */
const PAGE = 10

/** A phrase as a value reads: its first letter capitalised. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const head = tableHead
const cell = tableCell

/**
 * One person: their state and last sign-in at the top; what needs someone on
 * their account, their certificates and their nodes; who they are, how they
 * sign in, with every change an admin may make in place; what may be done to
 * the account, last of its column; the nodes they own and those they
 * commissioned, a manager handing one on from here; the certificates they
 * issued; and their recent record. Auditor and up.
 */
export function PersonView({ id }: { id: string }) {
  const g = useConsole()
  if (!g.can.manage)
    return (
      <NeedsAuditor
        header={<PageHeader title="Person" />}
        title="Auditor or Manager role required"
        text="People and their activity are available to the Auditor, Manager (all realms) and Admin roles."
      />
    )
  return <Person id={id} />
}

function Person({ id }: { id: string }) {
  const g = useConsole()
  const router = useRouter()
  const accounts = useAccounts(g.can.manage)
  const a = accounts.data?.[id]

  // Deleted from here: back to the people, where the toast says so.
  const seen = React.useRef(false)
  React.useEffect(() => {
    if (a) seen.current = true
    else if (seen.current) router.replace("/manage/people")
  }, [a, router])

  if (accounts.isPending)
    return (
      <Page>
        <PageHeader title="Person" />
        <Loading label="Loading account…" shape="facts" lines={6} className="bg-card p-4 ring-1 ring-foreground/10" />
      </Page>
    )
  if (!a)
    return (
      <Page>
        <PageHeader title="Person not found" />
        {accounts.error ? (
          <Card className="gap-0 py-0">
            <ReadError title="The account could not be loaded" error={accounts.error} retry={accounts} />
          </Card>
        ) : (
          <EmptyState
            icon={<UserIcon />}
            title="No account has this ID"
            className={emptyCard}
            action={
              <Link href="/manage/people" className={buttonVariants({ variant: "outline" })}>
                <ChevronLeftIcon data-icon="inline-start" />
                All people
              </Link>
            }
          >
            It may have been deleted.
          </EmptyState>
        )}
      </Page>
    )
  return <PersonPage a={a} />
}

/**
 * Their sign-ins, newest first, from their own record as Keycloak keeps it,
 * read a page at a time as the log is, and the refused ones among them.
 * `more` says their record goes back past what has been read.
 */
function useTheirSignIns(a: ApiAccount) {
  const g = useConsole()
  const signIns = useSignIns({ user: a.id }, g.can.manage)
  const theirs = signIns.data ?? []
  const refused = theirs.filter((s) => s.type.endsWith("_ERROR") || !!s.error)
  return { theirs, refused, more: signIns.hasNextPage, pending: signIns.isPending, read: signIns }
}

/** Where a refused sign-in came from and when: "29 Oct 07:42 UTC from 10.4.0.31". */
const whenFrom = (s: ApiSignIn) => `${ftime(s.at)} UTC${s.ipAddress ? ` from ${s.ipAddress}` : ""}`

function PersonPage({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const may = changeable(a, g.can.people, brokered, g.isAdmin)
  const state = personState(a)
  const last = lastSignInTime(a)

  return (
    <Page>
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3.5">
            <Initials a={a} size="lg" />
            <span className="min-w-0 wrap-anywhere">{personName(a)}</span>
          </span>
        }
        description={
          <>
            <span className="font-mono">{a.username}</span>
            {a.email ? ` · ${a.email}` : ""} · {roleWord(a.role)}
          </>
        }
      >
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 max-sm:justify-between">
          <PersonStateMark state={state} className="text-sm font-medium" />
          <span className="text-xs text-muted-foreground">
            Last sign-in{" "}
            <span className={cn("text-foreground", last && "font-mono tabular-nums")}>
              {last ?? (a.lockedOut === null ? "Unknown" : "None recorded")}
            </span>
          </span>
        </span>
      </PageHeader>

      <NeedsAttention a={a} may={may} />

      {/* Two columns from lg up; on a phone one, the account's actions last of all. */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="contents lg:flex lg:w-104 lg:shrink-0 lg:flex-col lg:gap-4">
          <Profile a={a} may={may} />
          <SignIn a={a} may={may} />
          <AccountActions a={a} may={may} className="max-lg:order-last" />
        </div>
        <div className="contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:gap-4">
          <Machines a={a} />
          <Certificates a={a} />
          {g.can.manage && <Activity a={a} />}
        </div>
      </div>
    </Page>
  )
}

/** A tone as the attention list's level: a credential's or a certificate's time left, a node's care. */
const LEVEL: Record<Tone, AttentionLevel> = { bad: "critical", warn: "high", default: "medium", muted: "low", ok: "low" }

/**
 * What needs someone about this person, by severity: their lockout (Unlock
 * for an admin who may) or setup still to finish, the certificates they issued
 * that have lapsed or end within 30 days (Renew for a manager), and the nodes
 * they own that need attention. Nothing at all, and the section is not drawn.
 */
function NeedsAttention({ a, may }: { a: ApiAccount; may: Changeable }) {
  const g = useConsole()
  const certs = useCertificates({ enabled: g.can.manage, poll: false })
  const unlock = useUnlockAccount()
  const { refused } = useTheirSignIns(a)
  const items: AttentionItem[] = []
  const state = accountState(a)

  if (state === "locked")
    items.push({
      key: "lockout",
      level: "high",
      area: "Manage",
      title: (
        <>
          <span className="font-mono font-medium">{a.username}</span>: locked out
        </>
      ),
      sub: `Keycloak brute-force detection${refused[0] ? ` · last refused sign-in ${whenFrom(refused[0])}` : ""}`,
      ...(may.unlock
        ? {
            action: "Unlock",
            name: a.username,
            onOpen: () =>
              unlock.mutate(a.id, {
                onSuccess: () => g.flash(`${a.username} unlocked. Failed sign-in attempts cleared.`),
                onError: (err) => g.flash(err.message),
              }),
          }
        : {}),
    })
  if (state === "pending")
    items.push({
      key: "pending",
      level: "medium",
      area: "Manage",
      title: (
        <>
          <span className="font-mono font-medium">{a.username}</span>: pending setup
        </>
      ),
      sub: `Required at next sign-in: ${a.pending.map(pendingWord).join(", ")}.`,
    })

  for (const c of issuedBy(Object.values(certs.data ?? {}), a)) {
    if (c.status !== "expired" && c.status !== "expiring") continue
    const d = daysLeft(c.notAfter)
    items.push({
      key: c.serial,
      level: LEVEL[timeLeftTone(d)],
      area: "Manage",
      title: (
        <>
          <span className="font-mono font-medium">{c.commonName}</span>:{" "}
          {d < 0 ? `certificate expired ${plural(-d, "day")} ago` : `certificate expires in ${plural(d, "day")}`}
        </>
      ),
      sub: `${PROFILE_LABEL[c.profile]} · ${c.issuer} · ${d < 0 ? "ended" : "ends"} ${fdate(c.notAfter)}`,
      due: d < 0 ? "Expired" : `${d} d`,
      open: { onOpen: () => g.openCertificate(c.serial) },
      ...(g.can.pkiManage && c.mayChange
        ? { action: "Renew", name: c.commonName, onOpen: () => g.openModal({ kind: "renew-certificate", serial: c.serial }) }
        : { action: "Open certificate", name: c.commonName, onOpen: () => g.openCertificate(c.serial) }),
    })
  }

  for (const n of ownedBy(g.active.map(g.nodeView), a)) {
    const care = careOf({ n, t: g.telemetryOf(n) })
    if (!care) continue
    items.push({
      key: n.id,
      level: LEVEL[care.tone],
      area: "Protect",
      title: (
        <>
          <span className="font-mono font-medium">{n.name}</span>: {care.why.charAt(0).toLowerCase() + care.why.slice(1)}
        </>
      ),
      sub: [n.realmName, n.addrShown].filter(Boolean).join(" · "),
      due: n.days <= 7 ? (n.days < 0 ? "Expired" : `${n.days} d`) : undefined,
      action: "Open node",
      name: n.name,
      onOpen: () => g.openNode(n.id),
    })
  }

  if (!items.length) return null
  return <AttentionList title="Needs attention" items={items} />
}

/** Who they are, as Keycloak holds them, with the role's change beside it. */
function Profile({ a, may }: { a: ApiAccount; may: Changeable }) {
  const g = useConsole()
  const events = useAccountEvents(g.can.manage)
  const accounts = useAccounts(g.can.manage)
  const created = (events.data ?? []).find((e) => e.action === "created" && e.target === a.username)
  const by = created ? Object.values(accounts.data ?? {}).find((p) => p.username === created.actor) : undefined

  return (
    <Card role="region" aria-label="Profile" className="min-w-0 gap-0 py-0">
      <PanelHeader title="Profile" meta={a.federated ? "Held by the agency identity provider" : "Held in Keycloak"} />
      <FactList
        sans
        wrap
        keyClassName="w-26"
        className="gap-3.5 p-4"
        facts={[
          { k: "Role", v: <RoleEdit account={a} editable={may.role} explain /> },
          ...(a.role === "guardian-manager"
            ? [{ k: "Realm scope", v: <RealmScopeEdit account={a} editable={may.realmScope} /> }]
            : []),
          {
            k: "Account",
            v: (
              <span className="flex flex-wrap items-center gap-1.5">
                {a.federated ? "Federated (agency identity provider)" : "Local (Keycloak)"}
                {a.protected && (
                  <>
                    <Badge variant="outline">Keycloak only</Badge>
                    <InfoTip label={`Why ${a.username} is protected`}>
                      {a.username} {a.protected}. It can be changed only in Keycloak.
                    </InfoTip>
                  </>
                )}
              </span>
            ),
          },
          { k: "Email", v: a.email ?? <span className="text-muted-foreground">None</span> },
          {
            k: "Created",
            v: a.createdAt ? `${fdate(a.createdAt)}${created ? ` by ${by ? personName(by) : created.actor}` : ""}` : "—",
          },
          ...(a.externalAuditor ? [{ k: "External auditor", v: "Access to the audits they are a member of" }] : []),
        ]}
      />
    </Card>
  )
}

/** How they sign in, as Keycloak's records say: what it still asks, when they last did, a lockout, and refusals. */
function SignIn({ a, may }: { a: ApiAccount; may: Changeable }) {
  const g = useConsole()
  const { theirs, refused, more, pending, read } = useTheirSignIns(a)
  const last = lastSignInTime(a)
  // Said of what was read: their whole record, or its newest page when it goes back further.
  const within = more ? `their newest ${theirs.length} sign-ins` : "their record"
  return (
    <Card role="region" aria-label="Sign-in" className="min-w-0 gap-0 py-0">
      <PanelHeader title="Sign-in" meta="From Keycloak" />
      <FactList
        sans
        wrap
        keyClassName="w-26"
        className="gap-3.5 p-4"
        facts={[
          { k: "Authentication", v: a.federated ? "Agency identity provider" : "Password and one-time code" },
          {
            k: "Required at next sign-in",
            v: a.pending.length ? sentence(a.pending.map(pendingWord).join(", ")) : <span className="text-muted-foreground">None</span>,
          },
          {
            k: "Last sign-in",
            v: last ? (
              <span className="font-mono text-xs tabular-nums">{last}</span>
            ) : (
              <span className="text-muted-foreground">{a.lockedOut === null ? "Unknown" : "None recorded"}</span>
            ),
          },
          {
            k: "Lockout",
            v: a.lockedOut ? (
              <span className="flex flex-col gap-1">
                <Lockout account={a} canUnlock={may.unlock} />
                <span className="text-xs text-foreground/60">Keycloak brute-force detection. Unlocking clears the failed attempts.</span>
              </span>
            ) : (
              <span className="text-muted-foreground">{a.lockedOut === null ? "Unknown" : "Not locked out"}</span>
            ),
          },
          ...(g.can.manage
            ? [
                {
                  k: "Refused sign-ins",
                  v: pending ? (
                    <span className="inline-flex items-center">
                      <Skeleton className="h-3.5 w-24" />
                      <span className="sr-only">Loading sign-ins…</span>
                    </span>
                  ) : read.error ? (
                    <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                      Could not be loaded
                      <Button variant="outline" size="xs" onClick={() => void read.refetch()}>
                        Retry
                      </Button>
                    </span>
                  ) : refused.length ? (
                    <span className="text-xs">
                      {refused.length}
                      {more ? ` in ${within}` : ""} · last {whenFrom(refused[0])}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">None in {within}</span>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Card>
  )
}

/**
 * What an admin may do to the account as a whole, last of its column: sign it
 * out everywhere, reset its password, then what cuts it off (disable or enable,
 * delete), each its consequence in a line and the button named for it.
 */
function AccountActions({ a, may, className }: { a: ApiAccount; may: Changeable; className?: string }) {
  const g = useConsole()
  const signOut = useSignOutEverywhere(a)
  const items: EndItem[] = [
    ...(may.signOut
      ? [
          {
            key: "sign-out",
            text: "Ends every session now. Sign-in stays allowed.",
            control: (
              <Button
                variant="outline"
                size="sm"
                disabled={signOut.pending}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={signOut.run}
              >
                {signOut.pending && <Spinner data-icon="inline-start" aria-hidden />}
                {signOut.pending ? "Signing out…" : "Sign out everywhere"}
              </Button>
            ),
          },
        ]
      : []),
    ...(may.reset
      ? [
          {
            key: "reset",
            text: "The current password stops working. A temporary one is shown once.",
            control: (
              <Button variant="outline" size="sm" onClick={() => g.openModal({ kind: "account-reset", accountId: a.id })}>
                Reset password…
              </Button>
            ),
          },
        ]
      : []),
    ...(may.enabled
      ? [
          {
            key: "enabled",
            destructive: true,
            text: a.enabled
              ? "Ends all sessions and blocks sign-in until enabled. Nothing is deleted."
              : "Sign-in is allowed again with the existing password and one-time code.",
            control: <EnableButton account={a} />,
          },
        ]
      : []),
    ...(may.remove
      ? [
          {
            key: "delete",
            destructive: true,
            text: "Removed from Keycloak permanently. Its activity stays in the record.",
            control: (
              <Button variant="destructive" size="sm" onClick={() => g.openModal({ kind: "account-delete", accountId: a.id })}>
                Delete account…
              </Button>
            ),
          },
        ]
      : []),
  ]
  if (!items.length) return null
  return (
    <div className={className}>
      <EndSection title="Account actions" meta="Admin" items={items} />
    </div>
  )
}

/**
 * The nodes in service they own, then those they commissioned that someone
 * else now owns. A revoked one is Protect's to list, and its revocation is in
 * their activity.
 */
function Machines({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const refresh = useRefreshFleet()
  const [query, setQuery] = React.useState("")
  const views = g.active.map(g.nodeView)
  const owned = ownedBy(views, a)
  const made = commissionedBy(views, a)
  const madeIds = new Set(made.map((n) => n.id))
  const byName = (x: NodeView, y: NodeView) => x.name.localeCompare(y.name)
  const all = [...owned.sort(byName), ...made.filter((n) => !owned.includes(n)).sort(byName)]
  const q = query.trim().toLowerCase()
  const rows = all.filter((n) => !q || `${n.name} ${n.address ?? ""} ${n.realmName}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, PAGE, q)
  const paged = all.length > PAGE

  return (
    <Card role="region" aria-label="Nodes" className={cn("min-w-0 gap-0 py-0", paged && dataPanel)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Nodes
            <InfoTip label="About node ownership">
              A person owns the nodes they commission until a manager reassigns them. Standard users see only the nodes they own.
            </InfoTip>
          </span>
        }
        meta={all.length ? `${owned.length} owned · ${made.length} commissioned` : "None owned or commissioned"}
        action={
          g.can.protect ? (
            <Link href={machinesHref({ owner: a.id })} className={cn(linkText, "text-xs font-medium")}>
              Open in Protect
            </Link>
          ) : undefined
        }
      />
      {paged && (
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Name, address or realm" label="Search nodes" />
          <TableRefresh refresh={refresh} label="Refresh nodes" />
        </DataToolbar>
      )}
      {all.length === 0 ? (
        <NoMatch className="py-6">No nodes owned or commissioned.</NoMatch>
      ) : (
        <>
          <div className={cn(paged && dataPanelBody)}>
            <ul aria-label="Nodes" className="divide-y md:hidden">
              {pageRows.map((n) => (
                <li key={n.id}>
                  <NodeListItem n={n} onOpen={() => g.openNode(n.id)} />
                </li>
              ))}
            </ul>
            <Table className="min-w-160 max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={head}>Node</TableHead>
                  <TableHead className={cn(head, "w-28")}>Status</TableHead>
                  <TableHead className={cn(head, "w-34")}>Credential</TableHead>
                  <TableHead className={cn(head, "w-40")}>Owner</TableHead>
                  <TableHead className={cn(head, "w-8")}>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${pager.page}|${pager.size}`}>
                {pageRows.map((n) => {
                  const openIt = () => g.openNode(n.id)
                  const open = rowOpenProps(openIt)
                  return (
                    <TableRow key={n.id} {...open}>
                      <TableCell className={cell}>
                        <RowOpenButton name={n.name} onOpen={openIt} className="block font-mono font-medium">
                          {n.name}
                        </RowOpenButton>
                        <div className="truncate text-xs text-muted-foreground">
                          {n.realmName} · <span className="font-mono">{n.addrShown ?? "—"}</span>
                          {madeIds.has(n.id) ? ` · commissioned ${fdate(n.issuedAt)}` : ""}
                        </div>
                      </TableCell>
                      <TableCell className={cn(cell, "text-xs")}>
                        <StateMark state={machineState(n, g.telemetryOf(n))} />
                      </TableCell>
                      <TableCell className={cell}>
                        <CredentialMeter n={n} />
                      </TableCell>
                      <TableCell className={cn(cell, "text-xs")}>
                        <OwnerEdit n={n} />
                      </TableCell>
                      <TableCell className={cell}>
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3.5 text-muted-foreground transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground"
                        />
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>
            {rows.length === 0 && <NoMatch onClear={() => setQuery("")}>No node matches.</NoMatch>}
          </div>
          {paged && <DataPager pager={pager} />}
        </>
      )}
    </Card>
  )
}

/** The certificates they issued, soonest to end first; one for a node names it, and one within 30 days a manager renews from here. */
function Certificates({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const certs = useCertificates({ enabled: g.can.manage, poll: false })
  const refresh = useRefreshCertificates()
  const [query, setQuery] = React.useState("")
  const machineByName = new Map(g.nodes.filter((n) => n.status === "active").map((n) => [n.name, n]))
  const live = (c: ApiCertificate) => c.status === "valid" || c.status === "expiring"
  const all = issuedBy(Object.values(certs.data ?? {}), a).sort(
    (x, y) => Number(live(y)) - Number(live(x)) || x.notAfter.localeCompare(y.notAfter)
  )
  const q = query.trim().toLowerCase()
  const rows = all.filter((c) => !q || `${c.commonName} ${c.names.join(" ")} ${c.issuer}`.toLowerCase().includes(q))
  const { pageRows, pager } = usePager(rows, PAGE, q)
  const paged = all.length > PAGE
  const renews = (c: ApiCertificate) => g.can.pkiManage && c.mayChange && c.status !== "revoked" && daysLeft(c.notAfter) <= 30

  return (
    <Card role="region" aria-label="Certificates" className={cn("min-w-0 gap-0 py-0", paged && dataPanel)}>
      <PanelHeader
        title="Certificates"
        meta={certs.isPending ? "Loading…" : all.length ? `${all.length} issued` : "None issued"}
        action={
          <Link href="/manage/certificates" className={cn(linkText, "text-xs font-medium")}>
            All certificates
          </Link>
        }
      />
      {paged && (
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Name, address or authority" label="Search certificates" />
          <TableRefresh refresh={refresh} label="Refresh certificates" />
        </DataToolbar>
      )}
      {certs.isPending ? (
        <Loading label="Loading certificates…" shape="rows" lines={3} />
      ) : certs.error ? (
        <ReadError title="Certificates could not be loaded" error={certs.error} retry={certs} />
      ) : all.length === 0 ? (
        <NoMatch className="py-6">No certificates issued.</NoMatch>
      ) : (
        <>
          <div className={cn(paged && dataPanelBody)}>
            <ul aria-label="Certificates" className="divide-y md:hidden">
              {pageRows.map((c) => (
                <li key={c.serial}>
                  <CertificateListItem c={c} onOpen={() => g.openCertificate(c.serial)} />
                </li>
              ))}
            </ul>
            <Table className="min-w-160 max-md:hidden">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={head}>Certificate</TableHead>
                  <TableHead className={cn(head, "w-30")}>Key</TableHead>
                  <TableHead className={cn(head, "w-24")}>Node</TableHead>
                  <TableHead className={cn(head, "w-36")}>Expires</TableHead>
                  {g.can.pkiManage && (
                    <TableHead className={cn(head, "w-20")}>
                      <span className="sr-only">Action</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableRows animateKey={`${pager.page}|${pager.size}`}>
                {pageRows.map((c) => {
                  const openIt = () => g.openCertificate(c.serial)
                  const open = rowOpenProps(openIt)
                  const machine = c.profile !== "server" ? machineByName.get(c.commonName) : undefined
                  return (
                    <TableRow key={c.serial} {...open} className={cn(open.className, !live(c) && "text-muted-foreground")}>
                      <TableCell className={cell}>
                        <RowOpenButton name={c.commonName} onOpen={openIt} className="block font-mono font-medium">
                          {c.commonName}
                        </RowOpenButton>
                        <div className="truncate text-xs text-muted-foreground">
                          {PROFILE_LABEL[c.profile]} · {c.issuer}
                        </div>
                      </TableCell>
                      <TableCell className={cell}>
                        <Algorithm name={c.keyAlgorithm} cls={c.keyClass} stack />
                      </TableCell>
                      <TableCell className={cn(cell, "text-xs")}>
                        {machine ? (
                          <button
                            type="button"
                            aria-label={`Open node ${machine.name}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              g.openNode(machine.id)
                            }}
                            className={cn(linkText, "font-mono text-xs")}
                          >
                            {machine.name}
                          </button>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className={cell}>{c.status === "revoked" ? <CertStatusMark c={c} /> : <CertExpiry c={c} />}</TableCell>
                      {g.can.pkiManage && (
                        <TableCell className={cn(cell, "text-right")}>
                          {renews(c) && (
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Renew ${c.commonName}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                g.openModal({ kind: "renew-certificate", serial: c.serial })
                              }}
                            >
                              Renew
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableRows>
            </Table>
            {rows.length === 0 && <NoMatch onClear={() => setQuery("")}>No certificate matches.</NoMatch>}
          </div>
          {paged && <DataPager pager={pager} />}
        </>
      )}
    </Card>
  )
}

/** How many lines of their record the page shows: the newest; the rest are Activity's. */
const ACTIVITY_SHOWN = 12

/**
 * Their recent sign-ins as Keycloak keeps them, what they did and what was
 * done to their account: their own sign-ins, the accounts', the certificates'
 * and Keycloak's changes, each read a page at a time and merged as far as
 * every one is read, and each node's own commissioning and revocation. Until
 * each log is read to its end, none of it says there is nothing, or nothing
 * more: Load older reads on. A log that could not be read says so, and none of
 * the rest is shown as the whole record.
 */
function Activity({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const ctx = useActivityContext()
  const accountEvents = useAccountEvents(g.can.manage)
  const pkiEvents = usePkiEvents(g.can.manage)
  const { theirs, read: signIns } = useTheirSignIns(a)
  const changes = useKeycloakChanges({}, g.can.manage)
  const nodes = g.nodes.map(g.nodeView)
  const logs = [accountEvents, pkiEvents, signIns, changes]
  const record = mergedRecord(logs)

  const entries = [
    ...(accountEvents.data ?? []).filter((e) => e.actor === a.username || e.target === a.username).map((e) => accountEntry(e, ctx)),
    ...(pkiEvents.data ?? []).filter((e) => e.actor === a.username).map((e) => pkiEntry(e, ctx)),
    ...theirs.map(signInEntry),
    ...(changes.data ?? [])
      .filter((c) => c.actorId === a.id || c.resourcePath === `users/${a.id}` || !!c.resourcePath?.startsWith(`users/${a.id}/`))
      .flatMap((c) => keycloakEntry(c, a) ?? []),
    ...machineEntries(nodes, a, ctx),
  ]
    .filter((e) => e.at >= record.cutoff)
    .sort(newestFirst)
  const shown = entries.slice(0, ACTIVITY_SHOWN)

  return (
    <Card role="region" aria-label="Activity" className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Activity"
        meta="By and on this account · newest first"
        action={
          <Link href="/manage/activity" className={cn(linkText, "text-xs font-medium")}>
            All activity
          </Link>
        }
      />
      {record.pending ? (
        <Loading label="Loading activity…" shape="rows" lines={4} />
      ) : record.error ? (
        <ReadError title="Activity could not be loaded" error={record.error} retry={retryAll(logs)} />
      ) : entries.length === 0 && !record.more ? (
        <NoMatch className="py-6">No activity recorded.</NoMatch>
      ) : (
        <>
          {entries.length > 0 && <ActivityTable entries={shown} ctx={ctx} label="Latest activity" self={a.username} />}
          {entries.length > ACTIVITY_SHOWN ? (
            <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
              The newest {ACTIVITY_SHOWN} entries. Activity has the full record.
            </p>
          ) : record.more ? (
            <LoadOlder framed reading={record.reading} onLoad={record.readOlder} />
          ) : (
            <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">Every entry recorded for this account.</p>
          )}
        </>
      )}
    </Card>
  )
}
