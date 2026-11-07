"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { LockIcon, PlusIcon, TriangleAlertIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AuthorityCards } from "@/components/console/certificates/authorities-tab"
import { CertificateStats, CertificateTable } from "@/components/console/certificates/certificates-tab"
import { EndpointTable } from "@/components/console/certificates/endpoints-tab"
import { Loading, Note, Page, PageHeader, Segmented } from "@/components/console/primitives"
import { useAuthorities, useCertificates, useCertToolkit, useEndpoints } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"

type Tab = "certificates" | "authorities" | "endpoints"
const TABS: Tab[] = ["certificates", "authorities", "endpoints"]

const href = (tab: Tab, filter?: string) =>
  `/manage/certificates${tab === "certificates" ? "" : `?tab=${tab}`}${filter ? `${tab === "certificates" ? "?" : "&"}filter=${filter}` : ""}`

/**
 * Certificate management: the post-quantum certificates this guardian's
 * authorities issue, the authorities themselves, and the TLS endpoints it
 * probes. All of it made and checked by conflux cert in the API. Auditors and
 * up read it; a user is told it is not theirs.
 */
export function CertificatesView() {
  const g = useConsole()
  const sp = useSearchParams()
  const asked = sp.get("tab")
  const tab: Tab = TABS.includes(asked as Tab) ? (asked as Tab) : "certificates"
  const failing = sp.get("filter") === "failing"
  const set = (next: Tab) => window.history.replaceState(null, "", href(next))

  const toolkit = useCertToolkit({ enabled: g.can.audit })
  const authorities = useAuthorities({ enabled: g.can.audit, poll: g.live })
  const certs = useCertificates({ enabled: g.can.audit, poll: g.live })
  const endpoints = useEndpoints({ enabled: g.can.audit, poll: g.live })

  const authorityList = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const certList = Object.values(certs.data ?? {}).sort((a, b) => a.notAfter.localeCompare(b.notAfter))
  const endpointList = Object.values(endpoints.data ?? {}).sort(
    (a, b) => a.host.localeCompare(b.host) || a.port - b.port
  )
  const unavailable = toolkit.data && !toolkit.data.available ? (toolkit.data.reason ?? "This guardian's conflux makes no certificate.") : null
  const noAuthority = authorities.data !== undefined && authorityList.length === 0

  const action = (() => {
    const blocked = (button: React.ReactElement, why: string | null) =>
      why ? (
        <Tooltip>
          <TooltipTrigger render={<span tabIndex={0} className="inline-flex" />}>{button}</TooltipTrigger>
          <TooltipContent>{why}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )
    if (tab === "certificates" && g.can.commission) {
      const why = unavailable ?? (noAuthority ? "No authority here issues yet." : null)
      return blocked(
        <Button disabled={!!why} onClick={() => g.openModal({ kind: "issue-certificate" })}>
          <PlusIcon data-icon="inline-start" />
          Issue certificate
        </Button>,
        why
      )
    }
    if (tab === "authorities" && g.can.realm) {
      return blocked(
        <Button disabled={!!unavailable} onClick={() => g.openModal({ kind: "new-authority" })}>
          <PlusIcon data-icon="inline-start" />
          New authority
        </Button>,
        unavailable
      )
    }
    if (tab === "endpoints" && g.can.commission) {
      return blocked(
        <Button disabled={!!unavailable} onClick={() => g.openModal({ kind: "watch-endpoint" })}>
          <PlusIcon data-icon="inline-start" />
          Watch an endpoint
        </Button>,
        unavailable
      )
    }
    return null
  })()

  const header = (
    <PageHeader
      title="Certificates"
      description="Post-quantum certificates this guardian issues, and the TLS endpoints that serve them."
      info={{
        label: "About certificates",
        text: "Made, signed and checked by conflux cert in FIPS 140-3 mode: ML-DSA from the root to the leaf unless you choose otherwise.",
      }}
    >
      {g.can.audit && (
        <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
          <Segmented
            label="View"
            listClassName="max-sm:w-full"
            value={tab}
            onValueChange={set}
            items={[
              { value: "certificates", label: "Certificates" },
              { value: "authorities", label: "Authorities" },
              { value: "endpoints", label: "Endpoints" },
            ]}
          />
          {action}
        </div>
      )}
    </PageHeader>
  )

  if (!g.can.audit) {
    return (
      <Page className="flex-1">
        {header}
        <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
          <EmptyHeader className="max-w-md">
            <EmptyMedia>
              <LockIcon className="size-5 text-muted-foreground" />
            </EmptyMedia>
            <EmptyTitle className="font-semibold">Certificates need guardian-auditor</EmptyTitle>
            <EmptyDescription>What this guardian certified, and where it is served, is an auditor&apos;s record to read.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Page>
    )
  }

  const pending = authorities.isPending || certs.isPending || endpoints.isPending
  const error = authorities.error ?? certs.error ?? endpoints.error

  const body = (() => {
    if (pending) return <Loading label="Reading the certificates…" lines={6} />
    if (error) return <Note>{error.message}</Note>
    if (noAuthority && tab !== "endpoints") {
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
          {g.can.realm && tab === "certificates" && (
            <Button disabled={!!unavailable} onClick={() => g.openModal({ kind: "new-authority" })}>
              <PlusIcon data-icon="inline-start" />
              New authority
            </Button>
          )}
        </Empty>
      )
    }
    if (tab === "authorities") return <AuthorityCards authorities={authorityList} />
    if (tab === "endpoints") return <EndpointTable key={failing ? "failing" : "all"} endpoints={endpointList} initial={failing ? "failing" : "all"} />
    return (
      <>
        <CertificateStats certs={certList} authorities={authorityList} endpoints={endpointList} onEndpoints={href("endpoints", "failing")} />
        <CertificateTable certs={certList} authorities={authorityList} />
      </>
    )
  })()

  return (
    <Page>
      {header}
      {unavailable && (
        <Note role="alert" className="flex gap-2 text-foreground">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
          {unavailable}. Nothing can be issued, revoked or probed until it can.
        </Note>
      )}
      {body}
    </Page>
  )
}
