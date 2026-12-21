"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { useShallow } from "zustand/react/shallow"

import { useUiStore, type Overlay } from "@/stores/ui"

const CLOSE_MS = 300

const NodeSheet = dynamic(() => import("@/components/console/node-sheet").then((m) => m.NodeSheet), { ssr: false })
const CertificateSheet = dynamic(
  () => import("@/components/console/certificates/certificate-sheet").then((m) => m.CertificateSheet),
  { ssr: false }
)
const ServiceAccountSheet = dynamic(
  () => import("@/components/console/service-account-sheet").then((m) => m.ServiceAccountSheet),
  { ssr: false }
)

const MODAL_COMPONENTS: Record<Overlay["kind"], React.ComponentType> = {
  commission: dynamic(() => import("@/components/console/commission-dialog").then((m) => m.CommissionDialog), {
    ssr: false,
  }),
  "commission-observer": dynamic(
    () => import("@/components/console/commission-observer-dialog").then((m) => m.CommissionObserverDialog),
    { ssr: false }
  ),
  manifest: dynamic(() => import("@/components/console/manifest-dialog").then((m) => m.ManifestDialog), { ssr: false }),
  "new-realm": dynamic(() => import("@/components/console/realm-dialogs").then((m) => m.NewRealmDialog), {
    ssr: false,
  }),
  "archive-realm": dynamic(() => import("@/components/console/realm-dialogs").then((m) => m.ArchiveRealmDialog), {
    ssr: false,
  }),
  revoke: dynamic(() => import("@/components/console/revoke-dialog").then((m) => m.RevokeDialog), { ssr: false }),
  "delete-node": dynamic(() => import("@/components/console/delete-node-dialog").then((m) => m.DeleteNodeDialog), {
    ssr: false,
  }),
  block: dynamic(() => import("@/components/console/block-dialogs").then((m) => m.BlockDialog), { ssr: false }),
  unblock: dynamic(() => import("@/components/console/block-dialogs").then((m) => m.UnblockDialog), { ssr: false }),
  "control-credential": dynamic(
    () => import("@/components/console/control-credential").then((m) => m.ControlCredentialDialog),
    { ssr: false }
  ),
  "new-account": dynamic(() => import("@/components/console/account-dialogs").then((m) => m.NewAccountDialog), {
    ssr: false,
  }),
  "provision-member": dynamic(
    () => import("@/components/console/realm-members").then((m) => m.ProvisionMemberDialog),
    { ssr: false }
  ),
  "account-password": dynamic(
    () => import("@/components/console/account-dialogs").then((m) => m.TemporaryPasswordDialog),
    { ssr: false }
  ),
  "account-enable": dynamic(() => import("@/components/console/account-dialogs").then((m) => m.EnableAccountDialog), {
    ssr: false,
  }),
  "account-reset": dynamic(() => import("@/components/console/account-dialogs").then((m) => m.ResetPasswordDialog), {
    ssr: false,
  }),
  "account-delete": dynamic(() => import("@/components/console/account-dialogs").then((m) => m.DeleteAccountDialog), {
    ssr: false,
  }),
  "issue-certificate": dynamic(
    () => import("@/components/console/certificates/dialogs").then((m) => m.IssueCertificateDialog),
    { ssr: false }
  ),
  "renew-certificate": dynamic(
    () => import("@/components/console/certificates/dialogs").then((m) => m.RenewCertificateDialog),
    { ssr: false }
  ),
  "revoke-certificate": dynamic(
    () => import("@/components/console/certificates/dialogs").then((m) => m.RevokeCertificateDialog),
    { ssr: false }
  ),
  "new-authority": dynamic(
    () => import("@/components/console/certificates/dialogs").then((m) => m.NewAuthorityDialog),
    { ssr: false }
  ),
  "watch-endpoint": dynamic(
    () => import("@/components/console/certificates/dialogs").then((m) => m.WatchEndpointDialog),
    { ssr: false }
  ),
  "evidence-pack": dynamic(
    () => import("@/components/console/audit/pack-dialog").then((m) => m.EvidencePackDialog),
    { ssr: false }
  ),
  "rotate-keys": dynamic(() => import("@/components/console/audit/pack-dialog").then((m) => m.RotateKeysDialog), {
    ssr: false,
  }),
  "start-review": dynamic(
    () => import("@/components/console/audit/review-controls").then((m) => m.StartReviewDialog),
    { ssr: false }
  ),
  "new-audit": dynamic(() => import("@/components/console/audit/workspace").then((m) => m.NewAuditDialog), {
    ssr: false,
  }),
  "new-service-account": dynamic(
    () => import("@/components/console/service-account-dialogs").then((m) => m.NewServiceAccountDialog),
    { ssr: false }
  ),
  "toggle-service-account": dynamic(
    () => import("@/components/console/service-account-dialogs").then((m) => m.ToggleServiceAccountDialog),
    { ssr: false }
  ),
  "rotate-service-account": dynamic(
    () => import("@/components/console/service-account-dialogs").then((m) => m.RotateServiceAccountDialog),
    { ssr: false }
  ),
  "delete-service-account": dynamic(
    () => import("@/components/console/service-account-dialogs").then((m) => m.DeleteServiceAccountDialog),
    { ssr: false }
  ),
  "service-account-secret": dynamic(
    () => import("@/components/console/service-account-dialogs").then((m) => m.ServiceAccountSecretDialog),
    { ssr: false }
  ),
  "agent-turn-on": dynamic(
    () => import("@/components/console/agent/agent-dialogs").then((m) => m.TurnOnAgentDialog),
    { ssr: false }
  ),
  "agent-rotate": dynamic(
    () => import("@/components/console/agent/agent-dialogs").then((m) => m.RotateAgentSecretDialog),
    { ssr: false }
  ),
  "agent-unlink": dynamic(
    () => import("@/components/console/agent/agent-dialogs").then((m) => m.UnlinkClientDialog),
    { ssr: false }
  ),
}

/**
 * Keeps the last non-null value briefly after it clears so Base UI's close
 * animation can finish before the overlay unmounts and releases its hooks.
 */
function useSettled<T>(value: T | null): T | null {
  const [kept, setKept] = React.useState<T | null>(value)
  if (value !== null && kept !== value) {
    setKept(value)
  }
  React.useEffect(() => {
    if (value !== null || kept === null) return
    const timer = setTimeout(() => setKept(null), CLOSE_MS)
    return () => clearTimeout(timer)
  }, [value, kept])
  return value ?? kept
}

/**
 * Every sheet and dialog the console opens, loaded and mounted only when opened
 * by the store so idle pages pay neither bundle weight nor 30+ `useConsole()`
 * hook subscriptions.
 */
export function ConsoleOverlays() {
  const { drawer, certificate, serviceAccount, modalKind } = useUiStore(
    useShallow((s) => ({
      drawer: s.drawer !== null ? true : null,
      certificate: s.certificate !== null ? true : null,
      serviceAccount: s.serviceAccount !== null ? true : null,
      modalKind: s.modal?.kind ?? null,
    }))
  )

  const showNode = useSettled(drawer)
  const showCert = useSettled(certificate)
  const showSa = useSettled(serviceAccount)
  const activeKind = useSettled(modalKind)
  const ActiveModal = activeKind ? MODAL_COMPONENTS[activeKind] : null

  return (
    <>
      {showNode && <NodeSheet />}
      {showCert && <CertificateSheet />}
      {showSa && <ServiceAccountSheet />}
      {ActiveModal && <ActiveModal />}
    </>
  )
}
