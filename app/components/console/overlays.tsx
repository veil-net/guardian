"use client"

import * as React from "react"
import { useShallow } from "zustand/react/shallow"

import {
  DeleteAccountDialog,
  EnableAccountDialog,
  NewAccountDialog,
  ResetPasswordDialog,
  TemporaryPasswordDialog,
} from "@/components/console/account-dialogs"
import { RotateAgentSecretDialog, TurnOnAgentDialog, UnlinkClientDialog } from "@/components/console/agent/agent-dialogs"
import { EvidencePackDialog, RotateKeysDialog } from "@/components/console/audit/pack-dialog"
import { StartReviewDialog } from "@/components/console/audit/review-controls"
import { NewAuditDialog } from "@/components/console/audit/workspace"
import { BlockDialog, UnblockDialog } from "@/components/console/block-dialogs"
import { CertificateSheet } from "@/components/console/certificates/certificate-sheet"
import {
  IssueCertificateDialog,
  NewAuthorityDialog,
  RenewCertificateDialog,
  RevokeCertificateDialog,
  WatchEndpointDialog,
} from "@/components/console/certificates/dialogs"
import { CommissionDataNodeDialog } from "@/components/console/commission-data-dialog"
import { CommissionDefenceDialog } from "@/components/console/commission-defence-dialog"
import { CommissionDialog } from "@/components/console/commission-dialog"
import { CommissionObserverDialog } from "@/components/console/commission-observer-dialog"
import { ControlCredentialDialog } from "@/components/console/control-credential"
import { DeleteNodeDialog } from "@/components/console/delete-node-dialog"
import {
  KillFlowsDialog,
  QuarantineDialog,
  RekeyDialog,
  SnapshotDialog,
  UnquarantineDialog,
} from "@/components/console/incident-dialogs"
import { ManifestDialog } from "@/components/console/manifest-dialog"
import { NodeSheet } from "@/components/console/node-sheet"
import { ArchiveRealmDialog, NewRealmDialog } from "@/components/console/realm-dialogs"
import { ProvisionMemberDialog } from "@/components/console/realm-members"
import { RevokeDialog } from "@/components/console/revoke-dialog"
import {
  DeleteServiceAccountDialog,
  NewServiceAccountDialog,
  RotateServiceAccountDialog,
  ServiceAccountSecretDialog,
  ToggleServiceAccountDialog,
} from "@/components/console/service-account-dialogs"
import { ServiceAccountSheet } from "@/components/console/service-account-sheet"
import { useUiStore, type Overlay } from "@/stores/ui"

const CLOSE_MS = 300

const MODAL_COMPONENTS: Record<Overlay["kind"], React.ComponentType> = {
  commission: CommissionDialog,
  "commission-defence": CommissionDefenceDialog,
  "commission-data": CommissionDataNodeDialog,
  "commission-observer": CommissionObserverDialog,
  manifest: ManifestDialog,
  "new-realm": NewRealmDialog,
  "archive-realm": ArchiveRealmDialog,
  revoke: RevokeDialog,
  "delete-node": DeleteNodeDialog,
  block: BlockDialog,
  unblock: UnblockDialog,
  quarantine: QuarantineDialog,
  unquarantine: UnquarantineDialog,
  "kill-flows": KillFlowsDialog,
  rekey: RekeyDialog,
  snapshot: SnapshotDialog,
  "control-credential": ControlCredentialDialog,
  "new-account": NewAccountDialog,
  "provision-member": ProvisionMemberDialog,
  "account-password": TemporaryPasswordDialog,
  "account-enable": EnableAccountDialog,
  "account-reset": ResetPasswordDialog,
  "account-delete": DeleteAccountDialog,
  "issue-certificate": IssueCertificateDialog,
  "renew-certificate": RenewCertificateDialog,
  "revoke-certificate": RevokeCertificateDialog,
  "new-authority": NewAuthorityDialog,
  "watch-endpoint": WatchEndpointDialog,
  "evidence-pack": EvidencePackDialog,
  "rotate-keys": RotateKeysDialog,
  "start-review": StartReviewDialog,
  "new-audit": NewAuditDialog,
  "new-service-account": NewServiceAccountDialog,
  "toggle-service-account": ToggleServiceAccountDialog,
  "rotate-service-account": RotateServiceAccountDialog,
  "delete-service-account": DeleteServiceAccountDialog,
  "service-account-secret": ServiceAccountSecretDialog,
  "agent-turn-on": TurnOnAgentDialog,
  "agent-rotate": RotateAgentSecretDialog,
  "agent-unlink": UnlinkClientDialog,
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
 * Every sheet and dialog the console opens, mounted only when opened by the
 * store so idle pages do not maintain 30+ `useConsole()` hook subscriptions,
 * while opening synchronously with zero chunk-fetch delay.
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
