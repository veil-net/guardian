"use client"

import type * as React from "react"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { NewAuthorityButton, useCertBlock } from "@/components/console/certificates/actions"
import { AuthorityCards } from "@/components/console/certificates/authorities-tab"
import { certificatesHref } from "@/components/console/certificates/certificates-tab"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { FigureStrip, Loading, Note, Page, PageHeader, type StripFigure } from "@/components/console/primitives"
import { Unavailable } from "@/components/console/views/certificates"
import { useAuthorities } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"

/**
 * The authorities that sign what this guardian issues: each one's tiers and
 * keys, what it issued, and its revocation lists. An admin makes one in steps,
 * writes what it is for, sets its lifetimes and publishes its lists again.
 * Auditors and up read it.
 */
export function AuthoritiesView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Authorities"
      description="Certificate authorities that sign the certificates issued here, and their revocation lists."
      info={{
        label: "About certificate authorities",
        text: "CA private keys are sealed in guardian's database, like a realm's root key, and are never exported.",
      }}
    >
      {g.can.audit && <NewAuthorityButton />}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor role required"
        text="Certificate authorities are available to the Auditor, Manager and Admin roles."
      />
    )
  return <Authorities header={header} />
}

function Authorities({ header }: { header: React.ReactNode }) {
  const g = useConsole()
  const block = useCertBlock()
  const authorities = useAuthorities({ enabled: g.can.audit, poll: g.live })
  const list = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const sum = (k: "issued" | "valid" | "revoked" | "expired") => list.reduce((n, a) => n + a.counts[k], 0)
  const next = list.map((a) => a.crl.nextUpdate).sort()[0]
  const pqc = list.filter((a) => a.pqcThroughout).length

  const figures: StripFigure[] = [
    { key: "authorities", label: "Authorities", value: list.length, note: `${pqc} fully post-quantum` },
    { key: "issued", label: "Issued", value: sum("issued"), note: `${sum("valid")} valid`, href: "/manage/certificates" },
    {
      key: "revoked",
      label: "Revoked",
      value: sum("revoked"),
      note: `${plural(sum("expired"), "expired", "expired")}`,
      href: certificatesHref({ status: "revoked" }),
    },
    {
      key: "lists",
      label: "Next CRL update",
      value: next ? fdate(next) : "—",
      note: next ? `In ${plural(Math.max(0, daysLeft(next)), "day")}` : "None published",
    },
  ]

  const body = (() => {
    if (authorities.isPending) return <Loading label="Loading certificate authorities…" lines={6} />
    if (authorities.error) return <Note>{authorities.error.message}</Note>
    if (list.length === 0)
      return (
        <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyTitle className="font-semibold">No certificate authority</EmptyTitle>
            <EmptyDescription>
              {g.can.realm
                ? "Create one to issue certificates: a root CA and an issuing CA beneath it."
                : "An admin must create a certificate authority before certificates can be issued."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )
    return (
      <>
        <FigureStrip label="At a glance" figures={figures} className="sm:grid-cols-2 lg:grid-cols-4" />
        <AuthorityCards authorities={list} />
      </>
    )
  })()

  return (
    <Page>
      {header}
      {block.unavailable && <Unavailable why={block.unavailable} />}
      {body}
    </Page>
  )
}
