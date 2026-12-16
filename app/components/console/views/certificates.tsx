"use client"

import { DownloadIcon, FileBadgeIcon } from "lucide-react"

import { buttonVariants } from "@/components/ui/button"
import { IssueCertificateButton, NewAuthorityButton, useCertBlock } from "@/components/console/certificates/actions"
import { CertificateTable, certificatesSummary } from "@/components/console/certificates/certificates-tab"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { Loading, Page, PageHeader, StatusDot } from "@/components/console/primitives"
import { certificatesCsvHref, useAuthorities, useCertificates, useEndpoints } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { emptyCard, EmptyState, ReadError, retryAll } from "@/components/console/states"
import { Card } from "@/components/ui/card"

/**
 * The post-quantum certificates this guardian's authorities issue, made and
 * checked by conflux cert in the API: issued by a manager, renewed by a
 * manager, revoked by an admin. The authorities are their own page, and the
 * TLS endpoints Discover's. Auditors and up read it; a user is told it is not
 * theirs.
 */
export function CertificatesView() {
  const g = useConsole()
  if (!g.can.manage)
    return (
      <NeedsAuditor
        header={<CertificatesHeader />}
        title="Auditor or Manager role required"
        text="Certificates and the endpoints that serve them are available to the Auditor, Manager (all realms) and Admin roles."
      />
    )
  return <Certificates />
}

/** The page's title and its line: how many certificates, from how many authorities, and what ends; Export CSV and Issue certificate. */
function CertificatesHeader({ summary }: { summary?: string }) {
  const g = useConsole()
  return (
    <PageHeader
      title="Certificates"
      description={summary ?? "Certificates issued by this guardian, soonest expiry first."}
      info={{
        label: "About certificates",
        text: "Generated, signed and verified by conflux cert in FIPS 140-3 mode. ML-DSA is used from root to leaf unless another algorithm is chosen.",
      }}
    >
      {g.can.manage && (
        <a href={certificatesCsvHref} download className={buttonVariants({ variant: "outline" })}>
          <DownloadIcon data-icon="inline-start" />
          Export CSV
        </a>
      )}
      {g.can.pkiManage && <IssueCertificateButton />}
    </PageHeader>
  )
}

function Certificates() {
  const g = useConsole()
  const block = useCertBlock()
  const authorities = useAuthorities({ enabled: g.can.manage, poll: g.live })
  const certs = useCertificates({ enabled: g.can.manage, poll: g.live })
  const endpoints = useEndpoints({ enabled: g.can.manage, poll: g.live })

  const authorityList = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const certList = Object.values(certs.data ?? {}).sort((a, b) => a.notAfter.localeCompare(b.notAfter))
  const endpointList = Object.values(endpoints.data ?? {})
  const pending = authorities.isPending || certs.isPending
  const error = authorities.error ?? certs.error

  const body = (() => {
    if (pending) return <Loading label="Loading certificates…" shape="rows" lines={6} className="bg-card ring-1 ring-foreground/10" />
    if (error)
      return (
        <Card className="gap-0 py-0">
          <ReadError title="Certificates could not be loaded" error={error} retry={retryAll([authorities, certs])} />
        </Card>
      )
    if (authorityList.length === 0)
      return (
        <EmptyState icon={<FileBadgeIcon />} title="No certificate authority" action={<NewAuthorityButton />} className={emptyCard}>
          {g.can.pkiManage
            ? "Create one to issue certificates: a root CA and an issuing CA beneath it."
            : "An admin or a manager must create a certificate authority before certificates can be issued."}
        </EmptyState>
      )
    return <CertificateTable certs={certList} authorities={authorityList} endpoints={endpointList} />
  })()

  return (
    <Page className="flex-1">
      <CertificatesHeader summary={pending || error ? undefined : certificatesSummary(certList, authorityList.length)} />
      {block.unavailable && <Unavailable why={block.unavailable} />}
      {body}
    </Page>
  )
}

/** conflux here makes no certificate: said at the top, as a blocking state is, on the critical tint. */
export function Unavailable({ why }: { why: string }) {
  return (
    <div role="alert" className="flex gap-2.5 bg-destructive/12 px-3 py-2.5 text-sm dark:bg-destructive/26">
      <StatusDot tone="bad" className="mt-1.5 size-2" />
      <span>{why}. Certificates cannot be issued or revoked until this is resolved.</span>
    </div>
  )
}
