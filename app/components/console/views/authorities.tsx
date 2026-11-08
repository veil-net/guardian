"use client"

import type * as React from "react"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { NewAuthorityButton, useCertBlock } from "@/components/console/certificates/actions"
import { AuthorityCards } from "@/components/console/certificates/authorities-tab"
import { certificatesHref } from "@/components/console/certificates/certificates-tab"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { FigureStrip, Loading, Note, Page, PageHeader, type StripFigure } from "@/components/console/primitives"
import { plural } from "@/components/console/protect/vocabulary"
import { Unavailable } from "@/components/console/views/certificates"
import { useAuthorities } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { daysLeft, fdate } from "@/lib/guardian/format"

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
      description="The authorities that sign the certificates issued here, and their lists."
      info={{
        label: "About authorities",
        text: "Each authority's keys are sealed in guardian's database, as a realm's root is, and never leave it.",
      }}
    >
      {g.can.audit && <NewAuthorityButton />}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Authorities need guardian-auditor"
        text="What signs this guardian's certificates is an auditor's record to read."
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
    { key: "authorities", label: "Authorities", value: list.length, note: `${pqc} post-quantum throughout` },
    { key: "issued", label: "Issued", value: sum("issued"), note: `${sum("valid")} still valid`, href: "/manage/certificates" },
    {
      key: "revoked",
      label: "Revoked",
      value: sum("revoked"),
      note: `${plural(sum("expired"), "expired", "expired")} besides`,
      href: certificatesHref({ status: "revoked" }),
    },
    {
      key: "lists",
      label: "Lists next due",
      value: next ? fdate(next) : "—",
      note: next ? `in ${plural(Math.max(0, daysLeft(next)), "day")}` : "nothing published yet",
    },
  ]

  const body = (() => {
    if (authorities.isPending) return <Loading label="Reading the authorities…" lines={6} />
    if (authorities.error) return <Note>{authorities.error.message}</Note>
    if (list.length === 0)
      return (
        <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyTitle className="font-semibold">No authority yet</EmptyTitle>
            <EmptyDescription>
              {g.can.realm
                ? "Make one to issue from: a root, and an issuing CA beneath it."
                : "An admin makes the authority certificates are issued from."}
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
