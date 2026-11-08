"use client"

import type * as React from "react"
import { TriangleAlertIcon } from "lucide-react"

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { IssueCertificateButton, NewAuthorityButton, useCertBlock } from "@/components/console/certificates/actions"
import { CertificateStats, CertificateTable } from "@/components/console/certificates/certificates-tab"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { Loading, Note, Page, PageHeader } from "@/components/console/primitives"
import { useAuthorities, useCertificates, useEndpoints } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"

/**
 * The post-quantum certificates this guardian's authorities issue, made and
 * checked by conflux cert in the API: issued by a manager, renewed by a
 * manager, revoked by an admin. The authorities are their own page, and the
 * TLS endpoints Discover's. Auditors and up read it; a user is told it is not
 * theirs.
 */
export function CertificatesView() {
  const g = useConsole()
  const header = (
    <PageHeader
      title="Certificates"
      description="Post-quantum certificates this guardian issues, soonest to end first."
      info={{
        label: "About certificates",
        text: "Made, signed and checked by conflux cert in FIPS 140-3 mode: ML-DSA from the root to the leaf unless you choose otherwise.",
      }}
    >
      {g.can.audit && <IssueCertificateButton />}
    </PageHeader>
  )
  if (!g.can.audit)
    return (
      <NeedsAuditor
        header={header}
        title="Certificates need guardian-auditor"
        text="What this guardian certified, and where it is served, is an auditor's record to read."
      />
    )
  return <Certificates header={header} />
}

function Certificates({ header }: { header: React.ReactNode }) {
  const g = useConsole()
  const block = useCertBlock()
  const authorities = useAuthorities({ enabled: g.can.audit, poll: g.live })
  const certs = useCertificates({ enabled: g.can.audit, poll: g.live })
  const endpoints = useEndpoints({ enabled: g.can.audit, poll: g.live })

  const authorityList = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const certList = Object.values(certs.data ?? {}).sort((a, b) => a.notAfter.localeCompare(b.notAfter))
  const endpointList = Object.values(endpoints.data ?? {}).sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port)
  const pending = authorities.isPending || certs.isPending || endpoints.isPending
  const error = authorities.error ?? certs.error ?? endpoints.error

  const body = (() => {
    if (pending) return <Loading label="Reading the certificates…" lines={6} />
    if (error) return <Note>{error.message}</Note>
    if (authorityList.length === 0)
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
          <NewAuthorityButton />
        </Empty>
      )
    return (
      <>
        <CertificateStats certs={certList} authorities={authorityList} endpoints={endpointList} onEndpoints="/discover/endpoints?filter=failing" />
        <CertificateTable certs={certList} authorities={authorityList} />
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

/** conflux here makes no certificate: said at the top, as a blocking state is. */
export function Unavailable({ why }: { why: string }) {
  return (
    <Note role="alert" className="flex gap-2 text-foreground">
      <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
      {why}. Nothing can be issued or revoked until it can.
    </Note>
  )
}
