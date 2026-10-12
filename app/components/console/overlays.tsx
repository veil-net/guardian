"use client"

import {
  ChangeRoleDialog,
  DeleteAccountDialog,
  EnableAccountDialog,
  NewAccountDialog,
  ResetPasswordDialog,
  TemporaryPasswordDialog,
} from "@/components/console/account-dialogs"
import { BlockDialog, UnblockDialog } from "@/components/console/block-dialogs"
import { CompartmentsDialog, NetworksDialog } from "@/components/console/node-control-dialogs"
import { CommissionDialog } from "@/components/console/commission-dialog"
import { ManifestDialog } from "@/components/console/manifest-dialog"
import { NodeSheet } from "@/components/console/node-sheet"
import { ArchiveRealmDialog, NewRealmDialog, RenameRealmDialog } from "@/components/console/realm-dialogs"
import { RevokeDialog } from "@/components/console/revoke-dialog"

/** Every sheet and dialog the console opens, mounted once and driven by the store. */
export function ConsoleOverlays() {
  return (
    <>
      <NodeSheet />
      <CommissionDialog />
      <ManifestDialog />
      <NewRealmDialog />
      <RenameRealmDialog />
      <ArchiveRealmDialog />
      <RevokeDialog />
      <BlockDialog />
      <UnblockDialog />
      <CompartmentsDialog />
      <NetworksDialog />
      <NewAccountDialog />
      <TemporaryPasswordDialog />
      <ChangeRoleDialog />
      <EnableAccountDialog />
      <ResetPasswordDialog />
      <DeleteAccountDialog />
    </>
  )
}
