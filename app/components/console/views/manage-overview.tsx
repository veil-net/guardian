"use client"

import type * as React from "react"
import Link from "next/link"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ClassMark } from "@/components/console/class-mark"
import { IssueCertificateButton } from "@/components/console/certificates/actions"
import { CertificateListItem, certificatesHref } from "@/components/console/certificates/certificates-tab"
import { CertExpiry, PROFILE_LABEL } from "@/components/console/certificates/vocabulary"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { accountEntry, ActivityList, newestFirst, pkiEntry, useActivityContext } from "@/components/console/manage/activity"
import {
  Initials,
  issuedBy,
  NO_ROLE,
  ownedBy,
  pendingWord,
  peopleHref,
  personHref,
  personName,
  ROLE_ORDER,
  roleWord,
} from "@/components/console/manage/vocabulary"
import {
  BarList,
  FactFlow,
  FigureStrip,
  linkText,
  Loading,
  Meter,
  MixBar,
  MixLegend,
  Note,
  Page,
  PageHeader,
  PanelHeader,
  RowOpenButton,
  rowOpenProps,
  softBadge,
  type StripFigure,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { careOf, machinesHref } from "@/components/console/protect/vocabulary"
import { ProductPages } from "@/components/product-pages"
import { useAccountEvents, useAccounts } from "@/hooks/use-accounts"
import { useAuthorities, useCertificates, usePkiEvents } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAccount, ApiAuthority, ApiCertificate } from "@/lib/guardian/api-types"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
import { toneText, type Tone } from "@/lib/guardian/tone"

/** How many rows an overview's card lists before it leads to its page. */
const LISTED = 6

/**
 * Manage's overview: the people who may sign in and what each looks after,
 * the roles they hold and how they sign in, the certificates to renew, the
 * authorities, and the latest of what was done. Every figure is a read the
 * console already makes. Auditor and up.
 */
export function ManageOverviewView() {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const creates = g.can.realm && !brokered
  const header = (
    <PageHeader title="Manage" description="Accounts, roles, node ownership and certificates.">
      {g.can.audit && <IssueCertificateButton variant={creates ? "outline" : "default"} />}
      {g.can.audit && creates && (
        <Button onClick={() => g.openModal({ kind: "new-account" })}>
          <PlusIcon data-icon="inline-start" />
          Create account
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Accounts and certificates are available to the Auditor, Manager and Admin roles."
      />
    )
  return <ManageOverview header={header} />
}

function ManageOverview({ header }: { header: React.ReactNode }) {
  const g = useConsole()
  const accounts = useAccounts(g.can.audit)
  const certs = useCertificates({ enabled: g.can.audit, poll: g.live })
  const authorities = useAuthorities({ enabled: g.can.audit, poll: g.live })

  const people = Object.values(accounts.data ?? {})
  const certList = Object.values(certs.data ?? {})
  const authorityList = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  const pending = people.filter((a) => a.enabled && a.pending.length > 0)
  const canSignIn = people.filter((a) => a.enabled && !a.lockedOut).length
  const admins = people.filter((a) => a.role === "guardian-admin")
  const keycloakOnly = admins.filter((a) => a.protected).length
  const toSet = [...new Set(pending.flatMap((a) => a.pending))].map(pendingWord).join(", ")
  const live = certList.filter((c) => c.status === "valid" || c.status === "expiring")
  const revoked = certList.filter((c) => c.status === "revoked").length
  const expiring = certList.filter((c) => c.status === "expiring").sort((a, b) => a.notAfter.localeCompare(b.notAfter))
  const nextList = authorityList.map((a) => a.crl.nextUpdate).sort()[0]

  const figures: StripFigure[] = [
    {
      key: "people",
      label: "People",
      value: accounts.isPending ? "—" : people.length,
      note: `${canSignIn} can sign in`,
      href: "/manage/people",
    },
    {
      key: "pending",
      label: "Pending setup",
      value: pending.length,
      tone: pending.length ? "warn" : "default",
      note: pending.length ? `${toSet.charAt(0).toUpperCase()}${toSet.slice(1)}` : "None",
      href: peopleHref({ filter: "pending" }),
    },
    {
      key: "admins",
      label: "Admins",
      value: admins.length,
      note: keycloakOnly ? `${keycloakOnly} managed in Keycloak only` : "All managed here",
      href: peopleHref({ role: "guardian-admin" }),
    },
    {
      key: "certificates",
      label: "Certificates",
      value: certs.isPending ? "—" : certList.length,
      note: `${live.length} valid, ${revoked} revoked`,
      href: "/manage/certificates",
    },
    {
      key: "expiring",
      label: "Expiring in 30 days",
      value: expiring.length,
      tone: expiring.length ? "warn" : "default",
      note: expiring.length ? `Soonest in ${plural(Math.max(0, daysLeft(expiring[0].notAfter)), "day")}` : "None",
      href: certificatesHref({ status: "expiring" }),
    },
    {
      key: "authorities",
      label: "Authorities",
      value: authorities.isPending ? "—" : authorityList.length,
      note: nextList ? `Next CRL update ${fdate(nextList)}` : "None",
      href: "/manage/authorities",
    },
  ]

  return (
    <Page>
      {header}
      <ProductPages product="manage" />
      <FigureStrip label="At a glance" figures={figures} className="xl:grid-cols-6" />

      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        <WhoCard className="lg:col-span-2" people={people} certs={certList} pending={accounts.isPending} error={accounts.error?.message} />
        <RolesCard people={people} pending={accounts.isPending} />
      </div>

      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        <RenewCard className="lg:col-span-2" certs={certList} pending={certs.isPending} error={certs.error?.message} />
        <AuthoritiesCard authorities={authorityList} pending={authorities.isPending} error={authorities.error?.message} />
      </div>

      <ActivityCard />
    </Page>
  )
}

const head = tableHead
const cell = tableCell

/** Who owns which nodes, how many of those need attention, and what each issued. */
function WhoCard({
  people,
  certs,
  pending,
  error,
  className,
}: {
  people: ApiAccount[]
  certs: ApiCertificate[]
  pending: boolean
  error?: string
  className?: string
}) {
  const g = useConsole()
  const nodes = g.active.map(g.nodeView)
  const rows = people
    .map((a) => {
      const owned = ownedBy(nodes, a)
      return {
        a,
        machines: owned.length,
        care: owned.filter((n) => careOf({ n, t: g.telemetryOf(n) }) !== null).length,
        certificates: issuedBy(certs, a).length,
      }
    })
    .sort((x, y) => y.machines - x.machines || y.certificates - x.certificates || personName(x.a).localeCompare(personName(y.a)))
    .slice(0, LISTED)

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Ownership"
        meta="Nodes owned and certificates issued, by person"
        action={
          <Link href="/manage/people" className={linkText}>
            People
          </Link>
        }
      />
      {pending ? (
        <Loading label="Loading accounts…" lines={4} className="p-4" />
      ) : error ? (
        <Note>{error}</Note>
      ) : (
        <>
          <ul aria-label="Ownership" className="divide-y md:hidden">
            {rows.map(({ a, machines, care, certificates }) => (
              <li key={a.id}>
                <Link
                  href={personHref(a.id)}
                  className="flex min-h-14 items-center gap-3 px-4 py-2.5 outline-none active:bg-muted focus-visible:bg-muted"
                >
                  <Initials a={a} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      <span className="sr-only">Open </span>
                      {personName(a)}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {roleWord(a.role)} · {plural(machines, "node")}
                      {care > 0 && <span className={toneText.bad}> · {care} need{care === 1 ? "s" : ""} attention</span>} ·{" "}
                      {plural(certificates, "certificate")}
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
          <Table className="max-md:hidden">
            <TableHeader>
              <TableRow className={tableHeadRow}>
                <TableHead className={head}>Person</TableHead>
                <TableHead className={cn(head, "w-48")}>Nodes</TableHead>
                <TableHead className={cn(head, "w-32 text-right")}>Needs attention</TableHead>
                <TableHead className={cn(head, "w-24 text-right")}>Certificates</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ a, machines, care, certificates }) => (
                <TableRow key={a.id} className="hover:bg-muted/50">
                  <TableCell className={cell}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Initials a={a} />
                      <span className="min-w-0">
                        <Link href={personHref(a.id)} className={cn(linkText, "block truncate")}>
                          {personName(a)}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {roleWord(a.role)}
                          {a.self ? " · you" : ""}
                          {!a.enabled ? " · disabled" : ""}
                        </span>
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className={cell}>
                    {machines ? (
                      <span className="flex items-center gap-2">
                        <Meter value={nodes.length ? (machines / nodes.length) * 100 : 0} tone="ok" label={`${personName(a)}'s share of nodes`} />
                        <span className="w-8 shrink-0 text-right font-mono text-xs">{machines}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">None</span>
                    )}
                  </TableCell>
                  <TableCell className={cn(cell, "text-right font-mono text-xs")}>
                    {care ? (
                      <Link href={machinesHref({ owner: a.id })} className={cn("underline-offset-4 hover:underline", toneText.bad)}>
                        {care}
                        <span className="sr-only">
                          {" "}
                          of {personName(a)}&apos;s nodes need{care === 1 ? "s" : ""} attention
                        </span>
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">{machines ? 0 : "—"}</span>
                    )}
                  </TableCell>
                  <TableCell className={cn(cell, "text-right font-mono text-xs", !certificates && "text-muted-foreground")}>{certificates}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </Card>
  )
}

/** The roles held, each including those below it, and how people sign in here. */
function RolesCard({ people, pending }: { people: ApiAccount[]; pending: boolean }) {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const counts = [...ROLE_ORDER, NO_ROLE].map((r) => ({ r, n: people.filter((a) => (a.role ?? NO_ROLE) === r).length }))
  const locked = people.filter((a) => a.lockedOut)
  const unread = people.length > 0 && people.every((a) => a.lockedOut === null)
  const idle = Math.round(g.session.idleSeconds / 60)

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader title="Roles" meta="Each role includes the roles below it" />
      {pending ? (
        <Loading label="Loading accounts…" lines={4} className="p-4" />
      ) : (
        <div className="flex flex-col gap-4 p-4">
          <BarList
            label="People by role"
            labelClassName="w-20"
            bars={counts
              .filter(({ r, n }) => r !== NO_ROLE || n > 0)
              .map(({ r, n }) => ({
                key: r,
                name: roleWord(r),
                label: (
                  <Link href={peopleHref({ role: r })} className="underline-offset-4 hover:underline">
                    {roleWord(r)}
                  </Link>
                ),
                value: n,
                of: people.length,
              }))}
          />
          <FactFlow
            className="border-t pt-4"
            facts={[
              { key: "held", k: "Account source", v: brokered ? "Agency identity provider" : "Keycloak" },
              { key: "with", k: "Authentication", v: brokered ? "Agency single sign-on" : "Password and one-time code" },
              { key: "idle", k: "Idle sign-out", v: `${idle} min, with a 1 min warning` },
              {
                key: "locked",
                k: "Locked out",
                v: unread ? "Unknown" : locked.length ? locked.map(personName).join(", ") : "None",
                tone: locked.length ? "bad" : "default",
              },
            ]}
          />
        </div>
      )}
    </Card>
  )
}

/** Live certificates by the time they have left: what is past, what is close, and the rest. */
function timeLeft(certs: ApiCertificate[]): { key: string; label: string; value: number; tone: Tone }[] {
  const unrevoked = certs.filter((c) => c.status !== "revoked")
  return [
    { key: "expired", label: "Expired", value: unrevoked.filter((c) => c.status === "expired").length, tone: "bad" },
    { key: "30", label: "30 days or less", value: unrevoked.filter((c) => c.status === "expiring").length, tone: "warn" },
    { key: "later", label: "Over 30 days", value: unrevoked.filter((c) => c.status === "valid").length, tone: "ok" },
  ]
}

/** What to renew first: anything ending within 30 days, or on a classical key. */
function RenewCard({ certs, pending, error, className }: { certs: ApiCertificate[]; pending: boolean; error?: string; className?: string }) {
  const g = useConsole()
  const parts = timeLeft(certs)
  const rows = certs
    .filter((c) => c.status !== "revoked" && (c.status === "expiring" || c.status === "expired" || c.keyClass === "classical"))
    .sort((a, b) => a.notAfter.localeCompare(b.notAfter))
  const shown = rows.slice(0, 5)

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title="Certificates to renew"
        meta="Expiring within 30 days, or using a classical key"
        action={
          <Link href="/manage/certificates" className={linkText}>
            All certificates
          </Link>
        }
      />
      {pending ? (
        <Loading label="Loading certificates…" lines={4} className="p-4" />
      ) : error ? (
        <Note>{error}</Note>
      ) : (
        <>
          <div className="flex flex-col gap-2 border-b px-4 py-3">
            <MixBar
              parts={parts}
              label={`Certificates by time left: ${parts.map((p) => `${p.label} ${p.value}`).join(", ")}`}
            />
            <MixLegend parts={parts} />
          </div>
          {shown.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              No certificates to renew. All valid certificates have over 30 days left and use quantum-safe keys.
            </p>
          ) : (
            <>
              <ul aria-label="Certificates to renew" className="divide-y md:hidden">
                {shown.map((c) => (
                  <li key={c.serial}>
                    <CertificateListItem c={c} onOpen={() => g.openCertificate(c.serial)} />
                  </li>
                ))}
              </ul>
              <Table className="max-md:hidden">
                <TableHeader>
                  <TableRow className={tableHeadRow}>
                    <TableHead className={head}>Certificate</TableHead>
                    <TableHead className={cn(head, "w-44")}>Key</TableHead>
                    <TableHead className={cn(head, "w-36")}>Expires</TableHead>
                    {g.can.commission && (
                      <TableHead className={cn(head, "w-20")}>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((c) => {
                    const openIt = () => g.openCertificate(c.serial)
                    const open = rowOpenProps(openIt)
                    return (
                      <TableRow key={c.serial} {...open}>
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
                        <TableCell className={cell}>
                          <CertExpiry c={c} />
                        </TableCell>
                        {g.can.commission && (
                          <TableCell className={cn(cell, "text-right")}>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Renew ${c.commonName}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                g.openModal({ kind: "renew-certificate", serial: c.serial })
                              }}
                            >
                              Renew
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
              {rows.length > shown.length && (
                <p className="border-t px-4 py-2.5">
                  <Link href="/manage/certificates" className={linkText}>
                    {rows.length - shown.length} more
                  </Link>
                </p>
              )}
            </>
          )}
        </>
      )}
    </Card>
  )
}

/** The tiers' keys, root first: "ML-DSA-87 root, ML-DSA-65 issuing". */
const tiersText = (a: ApiAuthority) => a.tiers.map((t) => `${t.algorithm} ${t.role}`).join(", ")

/** Each authority, its keys and how much it issued, and when the lists are next published. */
function AuthoritiesCard({ authorities, pending, error }: { authorities: ApiAuthority[]; pending: boolean; error?: string }) {
  const next = authorities.map((a) => a.crl.nextUpdate).sort()[0]
  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Authorities"
        action={
          <Link href="/manage/authorities" className={linkText}>
            All authorities
          </Link>
        }
      />
      {pending ? (
        <Loading label="Loading certificate authorities…" lines={3} className="p-4" />
      ) : error ? (
        <Note>{error}</Note>
      ) : authorities.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">No certificate authority. An admin must create one to issue certificates.</p>
      ) : (
        <ul aria-label="Authorities">
          {authorities.map((a) => (
            <li key={a.id} className="flex items-start gap-3 border-b px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{a.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {tiersText(a)} · {plural(a.counts.issued, "issued", "issued")}
                </span>
              </span>
              {a.pqcThroughout && (
                <Badge variant="secondary" className={cn("shrink-0", softBadge)}>
                  PQC
                </Badge>
              )}
            </li>
          ))}
          {next && (
            <li className="px-4 py-3 text-xs text-muted-foreground">
              Revocation lists are reissued daily. Next update {fdate(next)}.
            </li>
          )}
        </ul>
      )}
    </Card>
  )
}

/**
 * The latest of what people did, across both records, newest first. What
 * guardian did itself -- a probe, a certificate first seen served -- is
 * Activity's to show.
 */
function ActivityCard() {
  const g = useConsole()
  const ctx = useActivityContext()
  const accountEvents = useAccountEvents(g.can.audit)
  const pkiEvents = usePkiEvents(g.can.audit)
  const entries = [
    ...(accountEvents.data ?? []).slice(0, LISTED).map((e) => accountEntry(e, ctx)),
    ...(pkiEvents.data ?? [])
      .filter((e) => e.actor !== null)
      .slice(0, LISTED)
      .map((e) => pkiEntry(e, ctx)),
  ]
    .sort(newestFirst)
    .slice(0, LISTED)
  const error = accountEvents.error ?? pkiEvents.error

  return (
    <Card className="min-w-0 gap-0 py-0">
      <PanelHeader
        title="Activity"
        meta="Recent account and certificate changes"
        action={
          <Link href="/manage/activity" className={linkText}>
            All activity
          </Link>
        }
      />
      {accountEvents.isPending || pkiEvents.isPending ? (
        <Loading label="Loading activity…" lines={4} className="p-4" />
      ) : error ? (
        <Note>{error.message}</Note>
      ) : entries.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">No activity recorded.</p>
      ) : (
        <ActivityList entries={entries} ctx={ctx} label="Latest activity" />
      )}
    </Card>
  )
}
