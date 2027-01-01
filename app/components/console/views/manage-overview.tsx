"use client"

import type * as React from "react"
import Link from "next/link"
import { ArrowRightIcon, ChevronRightIcon, PlusIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { AttentionList, type AttentionItem } from "@/components/console/attention-list"
import { Algorithm } from "@/components/console/class-mark"
import { IssueCertificateButton } from "@/components/console/certificates/actions"
import { certificatesHref } from "@/components/console/certificates/certificates-tab"
import { CertExpiry, PROFILE_LABEL } from "@/components/console/certificates/vocabulary"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import {
  accountNeed,
  accountState,
  changeable,
  Initials,
  issuedBy,
  lastSignInDate,
  NO_ROLE,
  ownedBy,
  peopleHref,
  personHref,
  personName,
  ROLE_ORDER,
  roleWord,
} from "@/components/console/manage/vocabulary"
import { BarList, FactFlow, linkText, Loading, Note, Page, PageHeader, PanelHeader, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { careOf, machinesHref } from "@/components/console/protect/vocabulary"
import { ProductPages } from "@/components/product-pages"
import { useAccounts, useUnlockAccount } from "@/hooks/use-accounts"
import { useAuthorities, useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { useIdpStatus } from "@/hooks/use-idp"
import type { ApiAccount, ApiAuthority, ApiCertificate } from "@/lib/guardian/api-types"
import { fday, listWords, plural } from "@/lib/guardian/format"
import { ReadError } from "@/components/console/states"

/**
 * Manage's overview: the accounts, the certificates' time left and keys and
 * the authorities' lists as figure tiles; the accounts needing attention by
 * severity, each with the one thing that deals with it, beside the roles and
 * how people sign in; then the certificates to renew beside who owns what.
 * Every figure is a read the console already makes. Auditor and up.
 */
export function ManageOverviewView() {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const creates = g.can.people && !brokered
  const header = (
    <PageHeader title="Manage" description="Accounts, roles, node ownership and certificates.">
      {g.can.pkiManage && <IssueCertificateButton variant={creates ? "outline" : "default"} />}
      {g.can.manage && creates && (
        <Button onClick={() => g.openModal({ kind: "new-account" })}>
          <PlusIcon data-icon="inline-start" />
          {g.isAdmin ? "Create account" : "Create user"}
        </Button>
      )}
    </PageHeader>
  )
  if (!g.can.manage)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor or Manager role required"
        text="Accounts and certificates are available to the Auditor, Manager (all realms) and Admin roles."
      />
    )
  return <ManageOverview header={header} />
}

function ManageOverview({ header }: { header: React.ReactNode }) {
  const g = useConsole()
  const accounts = useAccounts(g.can.manage)
  const certs = useCertificates({ enabled: g.can.manage, poll: g.live })
  const authorities = useAuthorities({ enabled: g.can.manage, poll: g.live })

  const people = Object.values(accounts.data ?? {}).sort((a, b) => personName(a).localeCompare(personName(b)))
  const certList = Object.values(certs.data ?? {})
  const authorityList = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  return (
    <Page>
      {header}
      <ProductPages product="manage" />
      <TileStrip
        label="At a glance"
        tiles={tiles({
          people,
          certs: certList,
          authorities: authorityList,
          state: { people: readState(accounts), certs: readState(certs), authorities: readState(authorities) },
        })}
      />

      <div className="flex flex-wrap items-start gap-4">
        <AccountsNeedingAttention people={people} pending={accounts.isPending} error={accounts.error?.message} className="min-w-0 grow-999 basis-140" />
        <RolesCard people={people} pending={accounts.isPending} className="min-w-0 grow basis-80" />
      </div>

      <div className="flex flex-wrap items-start gap-4">
        <CertificatesToRenew certs={certList} pending={certs.isPending} error={certs.error?.message} className="min-w-0 grow-999 basis-140" />
        <OwnershipCard people={people} certs={certList} pending={accounts.isPending} error={accounts.error?.message} className="min-w-0 grow basis-80" />
      </div>

      {g.can.idpRead && <IdpSummaryCard />}
    </Page>
  )
}

function IdpSummaryCard() {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const status = useIdpStatus(g.can.idpRead)
  return (
    <Card className="gap-0 py-0">
      <PanelHeader
        title="Identity provider & integrations"
        meta={brokered ? "Brokered enterprise SSO" : "Local Keycloak directory"}
        action={
          <Link href="/manage/integrations" className={cn(linkText, "inline-flex items-center gap-1 text-xs font-medium")}>
            Open Integrations
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        }
      />
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <ShieldCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary dark:text-sidebar-primary" />
            <div className="space-y-0.5">
              <p className="text-sm font-medium">
                {brokered ? "External IdP federation active" : "Manage IdP connectors, SCIM/group mapping, and SIEM export"}
              </p>
              <p className="text-xs text-muted-foreground">
                Configure Entra ID, Okta, or Keycloak group mappings, posture enforcement, and outbound SIEM connectors directly under Manage.
              </p>
            </div>
          </div>
          {g.can.idpWrite && (
            <Link href="/manage/integrations" className={cn(linkText, "shrink-0 text-xs font-medium")}>
              Configure IdP
            </Link>
          )}
        </div>

        {status.isPending ? (
          <Loading label="Loading IdP connector status…" lines={1} className="p-0" />
        ) : status.error ? (
          <ReadError title="IdP status could not be loaded" error={status.error} retry={status} />
        ) : !status.data.enabled ? (
          <div className="border border-border bg-muted/40 px-3 py-2 text-xs text-foreground/60">
            IdP connectors disabled (set <code className="font-mono">GUARDIAN_IDP_CONNECTORS=on</code> or Helm{" "}
            <code className="font-mono">overlay.idpConnectors=true</code>)
          </div>
        ) : (
          <FactFlow
            className="border-t pt-3"
            facts={[
              { key: "connectors", k: "Connectors", v: status.data.connectorCount },
              { key: "links", k: "Identity links", v: status.data.activeLinks },
              { key: "mappings", k: "Active mappings", v: status.data.activeMappings },
            ]}
          />
        )}
      </div>
    </Card>
  )
}

/** A tile's read: in flight, failed, or in. */
const readState = (q: { isPending: boolean; error: Error | null }): Tile["state"] =>
  q.isPending ? "loading" : q.error ? { error: q.error.message } : "ready"

/**
 * The four tiles: who may sign in and what stops the rest, the certificates'
 * time left, the keys they rest on, and the authorities' lists.
 */
function tiles({
  people,
  certs,
  authorities,
  state,
}: {
  people: ApiAccount[]
  certs: ApiCertificate[]
  authorities: ApiAuthority[]
  state: Record<"people" | "certs" | "authorities", Tile["state"]>
}): Tile[] {
  const count = (s: ReturnType<typeof accountState>) => people.filter((a) => accountState(a) === s).length
  const locked = count("locked")
  const pending = count("pending")
  const disabled = count("disabled")
  const active = count("active")
  const canSignIn = people.filter((a) => a.enabled && !a.lockedOut).length

  const live = certs.filter((c) => c.status === "valid" || c.status === "expiring")
  const expired = certs.filter((c) => c.status === "expired").length
  const expiring = certs.filter((c) => c.status === "expiring").length
  const revoked = certs.filter((c) => c.status === "revoked").length
  const classical = live.filter((c) => c.keyClass === "classical").length
  const pqc = live.length - classical

  const throughout = authorities.filter((a) => a.pqcThroughout).length
  const next = authorities.map((a) => a.crl.nextUpdate).sort()[0]

  return [
    {
      key: "people",
      area: "Accounts",
      label: "People",
      action: { href: "/manage/people", label: "Open", name: "People" },
      state: state.people,
      figure: people.length,
      context: `${canSignIn} can sign in`,
      bar: {
        label: `${locked} locked out, ${pending} pending setup, ${active} active, ${disabled} disabled`,
        parts: [
          { key: "locked", value: locked, tone: "warn" },
          { key: "pending", value: pending, tone: "default" },
          { key: "active", value: active, tone: "ok" },
          { key: "disabled", value: disabled, tone: "muted" },
        ],
      },
      counts: [
        ...(locked ? [{ key: "locked", tone: "warn" as const, n: locked, word: "locked out" }] : []),
        { key: "pending", tone: "default", n: pending, word: "pending setup" },
        { key: "disabled", tone: "muted", n: disabled, word: "disabled" },
      ],
    },
    {
      key: "time",
      area: "Certificates",
      label: "Time left",
      action: { href: "/manage/certificates", label: "Open", name: "Certificates" },
      state: state.certs,
      figure: certs.length,
      context: `issued · ${live.length} valid`,
      bar: {
        label: `${expired} expired, ${expiring} within 30 days, ${live.length - expiring} later, ${revoked} revoked`,
        parts: [
          { key: "expired", value: expired, tone: "bad" },
          { key: "expiring", value: expiring, tone: "default" },
          { key: "later", value: live.length - expiring, tone: "ok" },
          { key: "revoked", value: revoked, tone: "muted" },
        ],
      },
      counts: [
        { key: "expired", tone: "bad", n: expired, word: "expired" },
        { key: "expiring", tone: "default", n: expiring, word: "within 30 days" },
        { key: "revoked", tone: "muted", n: revoked, word: "revoked" },
      ],
    },
    {
      key: "keys",
      area: "Certificates",
      label: "Keys",
      action: { href: certificatesHref({ key: "classical" }), label: "Open", name: "Certificates on classical keys" },
      state: state.certs,
      figure: pqc,
      context: `of ${live.length} valid on ML-DSA keys`,
      bar: {
        label: `${classical} classical, ${pqc} post-quantum`,
        parts: [
          { key: "classical", value: classical, tone: "warn" },
          { key: "pqc", value: pqc, tone: "ok" },
        ],
      },
      counts: [
        { key: "classical", tone: "warn", n: classical, word: "classical" },
        { key: "pqc", tone: "ok", n: pqc, word: "post-quantum" },
      ],
    },
    {
      key: "revocation",
      area: "Authorities",
      label: "Revocation",
      action: { href: "/manage/authorities", label: "Open", name: "Authorities" },
      state: state.authorities,
      figure: authorities.length,
      context: `${authorities.length === 1 ? "authority" : "authorities"}${next ? ` · next CRL ${fday(next)}` : ""}`,
      bar: {
        label: `${throughout} post-quantum throughout, ${authorities.length - throughout} with a classical key`,
        parts: [
          { key: "pqc", value: throughout, tone: "ok" },
          { key: "classical", value: authorities.length - throughout, tone: "warn" },
        ],
      },
      counts: [
        { key: "pqc", tone: "ok", n: throughout, word: "post-quantum throughout" },
        ...(authorities.length > throughout
          ? [{ key: "classical", tone: "warn" as const, n: authorities.length - throughout, word: "with a classical key" }]
          : []),
      ],
    },
  ]
}

/**
 * The accounts that need someone, by severity: one locked out is High, with
 * Unlock for an admin who may; setup still to finish is Medium; a disabled
 * account still holding a role is Low. Each opens the person.
 */
function AccountsNeedingAttention({
  people,
  pending,
  error,
  className,
}: {
  people: ApiAccount[]
  pending: boolean
  error?: string
  className?: string
}) {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const unlock = useUnlockAccount()
  if (pending) return <PanelLoading title="Accounts needing attention" className={className} />
  if (error) return <PanelNote title="Accounts needing attention" note={error} className={className} />

  /** When and by whom an account was disabled, as the API reads it from the record of the disable; one disabled in Keycloak's own console says neither. */
  const disabledBy = (a: ApiAccount) => {
    if (!a.disabledAt || !a.disabledBy) return "Disabled"
    const by = people.find((p) => p.username === a.disabledBy || p.id === a.disabledBy)
    return `Disabled ${fday(a.disabledAt)} by ${by ? personName(by) : a.disabledBy}`
  }
  const cells = (a: ApiAccount) => [
    <span key="role" className="text-foreground/60">
      {roleWord(a.role)}
    </span>,
    <span key="seen" className={cn("text-xs text-foreground/60", a.lastSignInAt && "font-mono")}>
      {lastSignInDate(a) ?? (a.lockedOut === null ? "Unknown" : "None recorded")}
    </span>,
  ]
  const item = (a: ApiAccount, level: AttentionItem["level"], said: string, why: string): AttentionItem => ({
    key: a.id,
    level,
    area: "Manage",
    title: (
      <>
        <span className="font-medium">{personName(a)}</span>: {said}
      </>
    ),
    sub: (
      <>
        <span className="font-mono">{a.username}</span> · {why}
      </>
    ),
    cells: cells(a),
    open: { href: personHref(a.id) },
    action: "Open account",
    name: personName(a),
    href: personHref(a.id),
  })
  const items: AttentionItem[] = people.flatMap((a): AttentionItem[] => {
    const need = accountNeed(a)
    if (!need) return []
    if (need.level === "high") {
      const may = changeable(a, g.can.people, brokered, g.isAdmin)
      return [
        {
          ...item(a, need.level, need.said, need.why),
          ...(may.unlock
            ? {
                action: "Unlock",
                name: a.username,
                href: undefined,
                onOpen: () =>
                  unlock.mutate(a.id, {
                    onSuccess: () => g.flash(`${a.username} unlocked. Failed sign-in attempts cleared.`),
                    onError: (err) => g.flash(err.message),
                  }),
              }
            : {}),
        },
      ]
    }
    return [item(a, need.level, need.said, need.level === "low" ? disabledBy(a) : need.why)]
  })

  return (
    <AttentionList
      className={className}
      title="Accounts needing attention"
      noun="account"
      items={items}
      empty="No account needs attention."
      columns={[
        { key: "role", label: "Role", width: "6rem" },
        { key: "seen", label: "Last sign-in", width: "7.5rem" },
      ]}
    />
  )
}

/** A panel whose read is in flight, keeping its title. */
function PanelLoading({ title, className }: { title: string; className?: string }) {
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader title={title} />
      <Loading label={`Loading ${title.toLowerCase()}…`} shape="rows" lines={4} />
    </Card>
  )
}

/** A panel whose read failed, saying what and why under its title. */
function PanelNote({ title, note, className }: { title: string; note: string; className?: string }) {
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader title={title} />
      <ReadError title={`${title} could not be loaded`} error={note} />
    </Card>
  )
}

/** The roles held, each including those below it, and how people sign in here. */
function RolesCard({ people, pending, className }: { people: ApiAccount[]; pending: boolean; className?: string }) {
  const g = useConsole()
  const brokered = g.deployment.identityMode === "brokered"
  const counts = [...ROLE_ORDER, NO_ROLE].map((r) => ({ r, n: people.filter((a) => (a.role ?? NO_ROLE) === r).length }))
  const kept = people.filter((a) => a.protected)
  const idle = Math.round(g.session.idleSeconds / 60)

  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader title="Roles" meta="Admin includes Manager and Auditor; Manager includes User" />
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
                key: "kept",
                k: "Keycloak only",
                v: kept.length ? (
                  <span className="flex flex-col gap-0.5">
                    {kept.map((a) => (
                      <span key={a.id}>
                        <Link href={personHref(a.id)} className={cn(linkText, "text-xs")}>
                          {personName(a)}
                        </Link>{" "}
                        · {roleWord(a.role)}, <span className="font-mono">{a.username}</span>
                      </span>
                    ))}
                  </span>
                ) : (
                  "None"
                ),
              },
            ]}
          />
        </div>
      )}
    </Card>
  )
}

/** Why a certificate is to be renewed: it has lapsed, it ends within 30 days, or it rests on a classical key. */
const RENEW_BANDS = [
  { key: "expired", word: "Expired", tone: "bad" as const },
  { key: "expiring", word: "Within 30 days", tone: "default" as const },
  { key: "classical", word: "Classical key", tone: "warn" as const },
]

/**
 * What to renew, grouped by why: expired, within 30 days, or on a classical
 * key, soonest to end first in each. A manager renews from the row; anyone
 * opens the certificate from its name.
 */
function CertificatesToRenew({ certs, pending, error, className }: { certs: ApiCertificate[]; pending: boolean; error?: string; className?: string }) {
  const g = useConsole()
  const accounts = useAccounts(g.can.manage)
  const people = Object.values(accounts.data ?? {})
  if (pending) return <PanelLoading title="Certificates to renew" className={className} />
  if (error) return <PanelNote title="Certificates to renew" note={error} className={className} />

  const issuer = (c: ApiCertificate) => {
    const a = people.find((p) => p.username === c.issuedBy || p.id === c.issuedBy)
    return a ? personName(a) : c.issuedBy
  }
  const band = (c: ApiCertificate) =>
    c.status === "expired" ? "expired" : c.status === "expiring" ? "expiring" : c.keyClass === "classical" ? "classical" : null
  const items: AttentionItem[] = certs
    .filter((c) => c.status !== "revoked" && band(c))
    .sort((a, b) => a.notAfter.localeCompare(b.notAfter))
    .map((c) => ({
      key: c.serial,
      level: c.status === "expired" ? "critical" : c.keyClass === "classical" ? "high" : "medium",
      band: band(c)!,
      area: "Manage",
      title: <span className="font-mono font-medium">{c.commonName}</span>,
      sub: `${PROFILE_LABEL[c.profile]} · ${c.issuer}`,
      cells: [
        <Algorithm key="key" name={c.keyAlgorithm} cls={c.keyClass} stack />,
        <CertExpiry key="left" c={c} date />,
        <span key="by" className="block truncate text-xs text-foreground/60">
          {issuer(c)}
        </span>,
      ],
      open: { onOpen: () => g.openCertificate(c.serial) },
      ...(g.can.pkiManage && c.mayChange
        ? { action: "Renew", name: c.commonName, onOpen: () => g.openModal({ kind: "renew-certificate", serial: c.serial }) }
        : {}),
    }))

  return (
    <AttentionList
      className={className}
      title="Certificates to renew"
      noun="certificate"
      meta="Expired, within 30 days, or on a classical key"
      badges={false}
      actionWidth="4.5rem"
      bands={RENEW_BANDS}
      items={items}
      empty="No certificate to renew. Every valid certificate has over 30 days left on a post-quantum key."
      columns={[
        { key: "key", label: "Key", width: "8.5rem" },
        { key: "left", label: "Expires", width: "9.25rem" },
        { key: "by", label: "Issued by", width: "6.75rem" },
      ]}
      action={
        <Link href="/manage/certificates" className={cn(linkText, "text-xs font-medium")}>
          All certificates
        </Link>
      }
    />
  )
}

/**
 * Who owns which nodes, how many of those need attention, and how many
 * certificates each issued: the people who own or issued anything, the rest
 * named once under the table.
 */
function OwnershipCard({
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
        nodes: owned.length,
        care: owned.filter((n) => careOf({ n, t: g.telemetryOf(n) }) !== null).length,
        certificates: issuedBy(certs, a).length,
      }
    })
    .sort((x, y) => y.nodes - x.nodes || y.certificates - x.certificates || personName(x.a).localeCompare(personName(y.a)))
  const holding = rows.filter((r) => r.nodes || r.certificates)
  const none = rows.filter((r) => !r.nodes && !r.certificates).map((r) => personName(r.a))
  const careLink = (a: ApiAccount, care: number) =>
    care > 0 &&
    (g.can.protect ? (
      <Link href={machinesHref({ owner: a.id })} className={cn(linkText, "block text-xs")}>
        {plural(care, "node")} need{care === 1 ? "s" : ""} attention
      </Link>
    ) : (
      <span className="block text-xs text-muted-foreground">
        {plural(care, "node")} need{care === 1 ? "s" : ""} attention
      </span>
    ))

  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader
        title="Ownership"
        meta={`${plural(nodes.length, "node")} · ${plural(certs.length, "certificate")}`}
        action={
          <Link href="/manage/people" className={cn(linkText, "text-xs font-medium")}>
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
          <ul aria-label="Ownership" className="divide-y border-b md:hidden">
            {holding.map(({ a, nodes: n, care, certificates }) => (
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
                      {roleWord(a.role)} · {plural(n, "node")}
                      {care > 0 && ` · ${care} need${care === 1 ? "s" : ""} attention`} · {plural(certificates, "certificate")}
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
                <TableHead className={tableHead}>Person</TableHead>
                <TableHead className={cn(tableHead, "w-12 text-right")}>Nodes</TableHead>
                <TableHead className={cn(tableHead, "w-22 text-right")}>Certificates</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {holding.map(({ a, nodes: n, care, certificates }) => (
                <TableRow key={a.id} className="hover:bg-muted/50">
                  {/* A narrow card: the person's lines wrap rather than push the figures out of it. */}
                  <TableCell className={cn(tableCell, "whitespace-normal")}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Initials a={a} />
                      <span className="min-w-0">
                        <Link href={personHref(a.id)} className={cn(linkText, "block truncate font-medium text-foreground dark:text-foreground")}>
                          {personName(a)}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {roleWord(a.role)}
                          {a.self ? " · you" : ""}
                        </span>
                        {careLink(a, care)}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className={cn(tableCell, "text-right tabular-nums")}>{n}</TableCell>
                  <TableCell className={cn(tableCell, "text-right tabular-nums")}>{certificates}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {none.length > 0 && (
            <p className="px-4 py-3 text-xs/relaxed text-muted-foreground">
              {listWords(none)} {none.length === 1 ? "owns no nodes and has" : "own no nodes and have"} issued no certificates.
            </p>
          )}
        </>
      )}
    </Card>
  )
}
