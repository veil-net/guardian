"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ClassMark } from "@/components/console/class-mark"
import { CertificateListItem } from "@/components/console/certificates/certificates-tab"
import { CertExpiry, CertStatusMark, PROFILE_LABEL } from "@/components/console/certificates/vocabulary"
import { DataPager, usePager } from "@/components/console/data-pager"
import { DataToolbar, NoMatch, TableRefresh, TableSearch } from "@/components/console/data-toolbar"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import {
  accountEntry,
  ActivityList,
  keycloakEntry,
  machineEntries,
  newestFirst,
  pkiEntry,
  signInEntry,
  useActivityContext,
} from "@/components/console/manage/activity"
import { EnableButton, Lockout, RoleEdit, useSignOutEverywhere } from "@/components/console/manage/person-controls"
import {
  changeable,
  commissionedBy,
  Initials,
  issuedBy,
  lastSignInTime,
  NO_ROLE,
  ownedBy,
  pendingWord,
  personName,
  personState,
  PersonStateMark,
  ROLE_WHAT,
  roleWord,
  type Changeable,
} from "@/components/console/manage/vocabulary"
import { NodeListItem } from "@/components/console/node-list"
import {
  dataPanel,
  dataPanelBody,
  FactFlow,
  linkText,
  Loading,
  Note,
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
import { CredentialMeter, machinesHref, machineState, StateMark } from "@/components/console/protect/vocabulary"
import { useAccountEvents, useAccounts } from "@/hooks/use-accounts"
import { useKeycloakChanges, useSignIns } from "@/hooks/use-audit"
import { useCertificates, usePkiEvents, useRefreshCertificates } from "@/hooks/use-certificates"
import { useConsole, useRefreshFleet, type NodeView } from "@/hooks/use-console"
import type { ApiAccount, ApiCertificate } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"

/** Rows a person's table shows before it pages, with a search and a refresh above it. */
const PAGE = 10

/** A phrase as a value reads: its first letter capitalised. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const head = tableHead
const cell = tableCell

/**
 * One person: who they are and every change an admin may make to them, in
 * place; the nodes they own and those they commissioned, a manager
 * handing one on from here; the certificates they issued; and their recent
 * sign-ins and what was done by them or to their account. Auditor and up.
 */
export function PersonView({ id }: { id: string }) {
  const g = useConsole()
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={<PageHeader title="Person" />}
        title="Auditor role required"
        text="People and their activity are available to the Auditor, Manager and Admin roles. To manage your own account, open Keycloak account from the account menu."
      />
    )
  return <Person id={id} />
}

function Person({ id }: { id: string }) {
  const g = useConsole()
  const router = useRouter()
  const accounts = useAccounts(g.can.audit)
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
        <Loading label="Loading account…" lines={6} />
      </Page>
    )
  if (!a)
    return (
      <Page>
        <PageHeader
          title="Person not found"
          description={accounts.error ? accounts.error.message : "No account has this ID. It may have been deleted."}
        />
        <Link href="/manage/people" className={linkText}>
          All people
        </Link>
      </Page>
    )
  return <PersonPage a={a} />
}

function PersonPage({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const may = changeable(a, g.can.realm, brokered)
  const state = personState(a)

  return (
    <Page>
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <Initials a={a} size="lg" />
            <span className="min-w-0 wrap-anywhere">{personName(a)}</span>
          </span>
        }
        description={
          <>
            <span className="font-mono">{a.username}</span>
            {a.email ? ` · ${a.email}` : ""}
          </>
        }
      >
        <span className="flex items-center gap-3 max-sm:justify-between">
          <PersonStateMark state={state} className="text-sm" />
          {may.enabled && <EnableButton account={a} size="default" />}
        </span>
      </PageHeader>

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <Profile a={a} may={may} />
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <Machines a={a} />
          <Certificates a={a} />
          <Activity a={a} />
        </div>
      </div>
    </Page>
  )
}

/** Who they are, as Keycloak holds them, with every change an admin may make beside its value. */
function Profile({ a, may }: { a: ApiAccount; may: Changeable }) {
  const g = useConsole()
  const events = useAccountEvents(g.can.audit)
  const signOut = useSignOutEverywhere(a)
  const created = (events.data ?? []).find((e) => e.action === "created" && e.target === a.username)
  const role = a.role ?? NO_ROLE

  return (
    <Card role="region" aria-label="Profile" className="min-w-0 gap-0 py-0">
      <PanelHeader title="Profile" />
      <FactFlow
        stack
        className="p-4"
        facts={[
          {
            key: "role",
            k: "Role",
            v: (
              <span className="flex flex-wrap items-center gap-1.5">
                <RoleEdit account={a} editable={may.role} />
                <InfoTip label={role === NO_ROLE ? "About having no role" : `About the ${roleWord(role)} role`}>
                  {ROLE_WHAT[role]} Each role includes the permissions of the roles below it.
                </InfoTip>
              </span>
            ),
          },
          {
            key: "account",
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
          {
            key: "sign-in",
            k: "Authentication",
            v: a.federated ? "Agency identity provider" : "Password and one-time code",
          },
          {
            key: "pending",
            k: "Required at next sign-in",
            v: a.pending.length ? (
              sentence(a.pending.map(pendingWord).join(", "))
            ) : (
              <span className="text-muted-foreground">None</span>
            ),
            tone: a.pending.length && a.enabled ? "warn" : "default",
          },
          {
            key: "last",
            k: "Last sign-in",
            v: lastSignInTime(a) ?? <span className="text-muted-foreground">{a.lockedOut === null ? "Unknown" : "None recorded"}</span>,
            mono: !!a.lastSignInAt,
          },
          {
            key: "lockout",
            k: "Lockout",
            v: a.lockedOut ? (
              <Lockout account={a} canUnlock={may.unlock} />
            ) : (
              <span className="text-muted-foreground">{a.lockedOut === null ? "Unknown" : "Not locked out"}</span>
            ),
          },
          {
            key: "created",
            k: "Created",
            v: a.createdAt ? `${fdate(a.createdAt)}${created ? ` by ${created.actor}` : ""}` : "—",
          },
          ...(a.externalAuditor
            ? [{ key: "external", k: "External auditor", v: "Access to the audits they are a member of" }]
            : []),
        ]}
      />
      {(may.reset || may.signOut || may.remove) && (
        <div className="flex flex-wrap gap-2 border-t px-4 py-3">
          {may.reset && (
            <Button variant="outline" size="sm" onClick={() => g.openModal({ kind: "account-reset", accountId: a.id })}>
              Reset password…
            </Button>
          )}
          {may.signOut && (
            <Button variant="outline" size="sm" disabled={signOut.pending} onClick={signOut.run}>
              Sign out everywhere
            </Button>
          )}
          {may.remove && (
            <Button variant="destructive" size="sm" className="ml-auto" onClick={() => g.openModal({ kind: "account-delete", accountId: a.id })}>
              Delete account…
            </Button>
          )}
        </div>
      )}
    </Card>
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
              A person owns the nodes they commission until a manager reassigns them. Ownership grants no access.
            </InfoTip>
          </span>
        }
        meta={`${owned.length} owned · ${made.length} commissioned`}
        action={
          <Link href={machinesHref({ owner: a.id })} className={linkText}>
            Open in Protect
          </Link>
        }
      />
      {paged && (
        <DataToolbar>
          <TableSearch value={query} onChange={setQuery} placeholder="Name, address or realm" label="Search nodes" />
          <TableRefresh refresh={refresh} label="Refresh nodes" />
        </DataToolbar>
      )}
      {all.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">No nodes owned or commissioned.</p>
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
                  <TableHead className={cn(head, "w-32")}>Status</TableHead>
                  <TableHead className={cn(head, "w-36")}>Credential</TableHead>
                  <TableHead className={cn(head, "w-44")}>Owner</TableHead>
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

/** The certificates they issued, soonest to end first; one for a node names it. */
function Certificates({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const certs = useCertificates({ enabled: g.can.audit, poll: false })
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

  return (
    <Card role="region" aria-label="Certificates" className={cn("min-w-0 gap-0 py-0", paged && dataPanel)}>
      <PanelHeader
        title="Certificates"
        meta={certs.isPending ? "Loading…" : `${all.length} issued`}
        action={
          <Link href="/manage/certificates" className={linkText}>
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
        <Loading label="Loading certificates…" lines={3} className="p-4" />
      ) : certs.error ? (
        <Note>{certs.error.message}</Note>
      ) : all.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">No certificates issued.</p>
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
                  <TableHead className={cn(head, "w-40")}>Key</TableHead>
                  <TableHead className={cn(head, "w-32")}>Node</TableHead>
                  <TableHead className={cn(head, "w-36")}>Expires</TableHead>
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
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <span className="font-mono">{c.keyAlgorithm}</span>
                          <ClassMark cls={c.keyClass} />
                        </span>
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
                      <TableCell className={cell}>{live(c) || c.status === "expired" ? <CertExpiry c={c} /> : <CertStatusMark c={c} />}</TableCell>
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
 * done to their account, from the latest page of each record: the accounts',
 * the certificates', Keycloak's sign-ins and changes, and each machine's own
 * commissioning and revocation.
 */
function Activity({ a }: { a: ApiAccount }) {
  const g = useConsole()
  const ctx = useActivityContext()
  const accountEvents = useAccountEvents(g.can.audit)
  const pkiEvents = usePkiEvents(g.can.audit)
  const signIns = useSignIns({}, g.can.audit)
  const changes = useKeycloakChanges({}, g.can.audit)
  const nodes = g.nodes.map(g.nodeView)

  const entries = [
    ...(accountEvents.data ?? []).filter((e) => e.actor === a.username || e.target === a.username).map((e) => accountEntry(e, ctx)),
    ...(pkiEvents.data ?? []).filter((e) => e.actor === a.username).map((e) => pkiEntry(e, ctx)),
    ...(signIns.data ?? []).filter((s) => s.userId === a.id || s.username === a.username).map(signInEntry),
    ...(changes.data ?? [])
      .filter((c) => c.actorId === a.id || c.resourcePath === `users/${a.id}` || !!c.resourcePath?.startsWith(`users/${a.id}/`))
      .flatMap((c) => keycloakEntry(c, a) ?? []),
    ...machineEntries(nodes, a, ctx),
  ].sort(newestFirst)
  const pending = accountEvents.isPending || pkiEvents.isPending

  return (
    <Card role="region" aria-label="Activity" className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Activity"
        meta="Actions by and on this account"
        action={
          <Link href="/manage/activity" className={linkText}>
            All activity
          </Link>
        }
      />
      {pending ? (
        <Loading label="Loading activity…" lines={4} className="p-4" />
      ) : entries.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">No activity recorded.</p>
      ) : (
        <ActivityList entries={entries.slice(0, ACTIVITY_SHOWN)} ctx={ctx} label="Latest activity" self={a.username} />
      )}
    </Card>
  )
}
