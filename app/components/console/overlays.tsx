"use client"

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
import { ControlCredentialDialog } from "@/components/console/control-credential"
import { CommissionDialog } from "@/components/console/commission-dialog"
import { CommissionObserverDialog } from "@/components/console/commission-observer-dialog"
import { DeleteNodeDialog } from "@/components/console/delete-node-dialog"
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

/** Every sheet and dialog the console opens, mounted once and driven by the store. */
export function ConsoleOverlays() {
  return (
    <>
      <NodeSheet />
      <CommissionDialog />
      <CommissionObserverDialog />
      <ManifestDialog />
      <NewRealmDialog />
      <ArchiveRealmDialog />
      <RevokeDialog />
      <DeleteNodeDialog />
      <BlockDialog />
      <UnblockDialog />
      <ControlCredentialDialog />
      <NewAccountDialog />
      <ProvisionMemberDialog />
      <TemporaryPasswordDialog />
      <EnableAccountDialog />
      <ResetPasswordDialog />
      <DeleteAccountDialog />
      <CertificateSheet />
      <IssueCertificateDialog />
      <RenewCertificateDialog />
      <RevokeCertificateDialog />
      <NewAuthorityDialog />
      <WatchEndpointDialog />
      <EvidencePackDialog />
      <RotateKeysDialog />
      <StartReviewDialog />
      <NewAuditDialog />
      <ServiceAccountSheet />
      <NewServiceAccountDialog />
      <ToggleServiceAccountDialog />
      <RotateServiceAccountDialog />
      <DeleteServiceAccountDialog />
      <ServiceAccountSecretDialog />
      <TurnOnAgentDialog />
      <RotateAgentSecretDialog />
      <UnlinkClientDialog />
    </>
  )
}
