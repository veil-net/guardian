"use client"

import * as React from "react"
import { DownloadIcon, PlusIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import {
  ByProtocolCard,
  CertificatesCard,
  ChangesCard,
  CoverageCard,
  EndpointsCard,
  GroupsCard,
  ReadinessCard,
  TopExposures,
  TrendCard,
  WhoMustChangeCard,
} from "@/components/console/discover/overview-panels"
import {
  NeedsAuditor,
  PolicyChoice,
  ScopeControls,
  ScopeSheet,
  useRealmName,
  useScopeRealms,
  WindowChoice,
} from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { NothingAssessed } from "@/components/console/inventory/empty"
import { ServiceSheet, type OpenPair } from "@/components/console/inventory/service-sheet"
import { ALL_REALMS, discoverHref, inventoryHref, scopeFrom } from "@/components/console/inventory/vocabulary"
import { stagger, staggerItem } from "@/components/console/motion"
import { Loading, Page, PageHeader } from "@/components/console/primitives"
import { useScopedParams } from "@/components/console/realm-scope"
import { ProductPages } from "@/components/product-pages"
import { useCertificates, useEndpoints } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { allRealmsCbomHref, inventoryExportHref, useScopedInventory } from "@/hooks/use-inventory"
import { EmptyState, ReadError } from "@/components/console/states"

/**
 * Discover's overview: what the fleet's traffic and certificates say about its
 * cryptography, across every realm the role can read or in one, each figure
 * leading to the page that lists it. Auditors and up; a user is told why not.
 */
export function DiscoverView() {
  return (
    <RequireCapability capability="discovery">
      <RequireCredential>
        <Discover />
      </RequireCredential>
    </RequireCapability>
  )
}

function Discover() {
  const g = useConsole()
  const ids = g.realms.map((r) => r.id)
  // Every pair, wherever it was seen: the inventory narrows that. The realm is the scope's.
  const [scope, set] = useScopedParams(
    (sp, realm) => ({ ...scopeFrom(sp, ids, realm), realm, source: "all" as const }),
    (p) => discoverHref("/discover", p)
  )
  const [open, setOpen] = React.useState<OpenPair | null>(null)
  const realmName = useRealmName()

  const filters = { window: scope.window, source: scope.source, policy: scope.policy }
  const inv = useScopedInventory(useScopeRealms(scope.realm), filters, { enabled: g.can.discover, poll: g.live })
  const certificates = useCertificates({ enabled: g.can.manage, poll: false })
  const endpoints = useEndpoints({ enabled: g.can.manage, poll: false })
  const cbom =
    scope.realm === ALL_REALMS
      ? g.can.discoverGlobal
        ? allRealmsCbomHref(filters)
        : g.realms.length === 1
          ? inventoryExportHref(g.realms[0].id, "cbom", filters)
          : null
      : inventoryExportHref(scope.realm, "cbom", filters)

  const observerRealm = g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id))
  const header = (
    <PageHeader
      title="Discover"
      description={
        g.can.discoverGlobal
          ? "Cryptographic posture of the fleet's traffic, certificates and TLS endpoints."
          : "Cryptographic posture of your allocated sub-realms' observed traffic."
      }
      scope={g.can.discover && <ScopeSheet scope={scope} set={set} />}
    >
      {g.can.discover && (
        <>
          {/* On a phone the scope sheet holds these. */}
          <ScopeControls className="max-md:hidden">
            <PolicyChoice value={scope.policy} onChange={(policy) => set({ policy })} />
            <WindowChoice value={scope.window} onChange={(window) => set({ window })} />
          </ScopeControls>
          {g.can.commission && observerRealm && (
            <Button
              variant="outline"
              onClick={() => g.openModal({ kind: "commission-observer", realmId: observerRealm.id })}
            >
              <PlusIcon data-icon="inline-start" />
              Commission observer
            </Button>
          )}
          {/* A link: the browser saves the CycloneDX file the API names. */}
          {cbom && (
            <a href={cbom} download className={cn(buttonVariants())}>
              <DownloadIcon data-icon="inline-start" />
              Export CBOM
            </a>
          )}
        </>
      )}
    </PageHeader>
  )

  if (!g.can.discover)
    return (
      <NeedsAuditor
        header={header}
        title="Auditor or Manager role required"
        text="Discover is available to the Auditor, Manager and Admin roles."
      />
    )

  const certList = Object.values(certificates.data ?? {})
  const endpointList = Object.values(endpoints.data ?? {}).sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port)
  const held = g.can.manage ? (
    <section aria-label="Certificates and endpoints" className="grid items-stretch gap-4 md:grid-cols-2">
      <CertificatesCard certs={certList} pending={certificates.isPending} error={certificates.error} />
      <EndpointsCard endpoints={endpointList} pending={endpoints.isPending} error={endpoints.error} />
    </section>
  ) : null

  const body = (() => {
    if (g.realms.length === 0)
      return (
        <>
          <EmptyState title="No realms allocated" className="bg-card ring-1 ring-foreground/10">
            No active sub-realms are currently allocated to your account.
          </EmptyState>
          {held}
        </>
      )
    const data = inv.data
    if (inv.pending) return <Loading label="Loading inventory…" shape="figures" lines={4} className="bg-card ring-1 ring-foreground/10" />
    if (inv.error || !data)
      return <ReadError title="The inventory could not be loaded" error={inv.error} retry={inv} className="bg-card ring-1 ring-foreground/10" />
    if (data.summary.pairs === 0)
      return (
        <>
          <NothingAssessed observers={inventoryHref({ realm: scope.realm, window: scope.window, tab: "observers" })} realm={scope.realm} />
          {held}
        </>
      )
    return (
      <>
        <motion.section aria-label="Readiness" {...stagger} className="grid items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[
            <ReadinessCard key="readiness" inv={data} scope={scope} />,
            <TrendCard key="trend" inv={data} />,
            <CoverageCard key="coverage" inv={data} scope={scope} />,
          ].map((card) => (
            <motion.div key={card.key} {...staggerItem} className="flex">
              {card}
            </motion.div>
          ))}
        </motion.section>
        <section aria-label="Risk breakdown" className="grid items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
          <WhoMustChangeCard inv={data} scope={scope} />
          <ByProtocolCard inv={data} scope={scope} />
          <GroupsCard inv={data} scope={scope} />
        </section>
        <TopExposures inv={data} scope={scope} realmName={realmName} onOpen={(s) => setOpen({ realmId: s.realmId, id: s.id })} />
        <section
          aria-label={g.can.manage ? "Changes, certificates and endpoints" : "Changes"}
          className={cn("grid items-stretch gap-4", g.can.manage ? "md:grid-cols-2 xl:grid-cols-3" : "grid-cols-1")}
        >
          <ChangesCard inv={data} />
          {g.can.manage && (
            <>
              <CertificatesCard certs={certList} pending={certificates.isPending} error={certificates.error} />
              <EndpointsCard endpoints={endpointList} pending={endpoints.isPending} error={endpoints.error} />
            </>
          )}
        </section>
      </>
    )
  })()

  return (
    <Page>
      {header}
      <ProductPages product="discover" />
      {body}
      <ServiceSheet
        open={open}
        window={scope.window}
        policy={scope.policy}
        scope={scope.realm}
        onClose={() => setOpen(null)}
      />
    </Page>
  )
}
