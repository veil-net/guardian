"use client"

import type * as React from "react"

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { NewAuthorityButton, useCertBlock } from "@/components/console/certificates/actions"
import { AuthorityCards } from "@/components/console/certificates/authority-card"
import { NeedsAuditor } from "@/components/console/discover/scope"
import { Loading, Note, Page, PageHeader } from "@/components/console/primitives"
import { Unavailable } from "@/components/console/views/certificates"
import { useAuthorities } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuthority } from "@/lib/guardian/api-types"
import { plural } from "@/lib/guardian/format"

/** The page's line: how many authorities, and whether they are post-quantum throughout. */
function authoritiesSummary(list: ApiAuthority[]) {
  const pqc = list.filter((a) => a.pqcThroughout).length
  const n = plural(list.length, "certificate authority", "certificate authorities")
  if (pqc === list.length) return `${n}, ${list.length === 1 ? "" : list.length === 2 ? "both " : "all "}post-quantum from root to leaf.`
  if (pqc === 0) return `${n}, each with a classical key in its chain.`
  return `${n}; ${pqc} post-quantum from root to leaf, ${list.length - pqc} with a classical key.`
}

/**
 * The authorities that sign what this guardian issues, a card each: what it is
 * for and its lifetimes, its hierarchy down to what it issued, and its
 * revocation list. An admin makes one in steps, writes what it is for, sets its
 * lifetimes and publishes its lists again. Auditors and up read it.
 */
export function AuthoritiesView() {
  const g = useConsole()
  const authorities = useAuthorities({ enabled: g.can.audit, poll: g.live })
  const list = Object.values(authorities.data ?? {}).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const header = (
    <PageHeader
      title="Authorities"
      description={
        list.length ? authoritiesSummary(list) : "Certificate authorities that sign the certificates issued here, and their revocation lists."
      }
      info={{
        label: "About certificate authorities",
        text: "CA private keys are sealed in guardian's database, like a realm's root key, and are never exported. Keys are generated, and certificates signed and verified, by conflux cert in FIPS 140-3 mode.",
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
  return <Authorities header={header} list={list} pending={authorities.isPending} error={authorities.error} />
}

function Authorities({ header, list, pending, error }: { header: React.ReactNode; list: ApiAuthority[]; pending: boolean; error: Error | null }) {
  const g = useConsole()
  const block = useCertBlock()

  const body = (() => {
    if (pending) return <Loading label="Loading certificate authorities…" lines={6} />
    if (error) return <Note>{error.message}</Note>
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
    return <AuthorityCards authorities={list} />
  })()

  return (
    <Page>
      {header}
      {block.unavailable && <Unavailable why={block.unavailable} />}
      {body}
    </Page>
  )
}
