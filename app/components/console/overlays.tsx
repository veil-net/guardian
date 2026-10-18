"use client"

import {
  DeleteAccountDialog,
  EnableAccountDialog,
  NewAccountDialog,
  ResetPasswordDialog,
  TemporaryPasswordDialog,
} from "@/components/console/account-dialogs"
import { BlockDialog, UnblockDialog } from "@/components/console/block-dialogs"
import { ControlCredentialDialog } from "@/components/console/control-credential"
import { CommissionDialog } from "@/components/console/commission-dialog"
import { ManifestDialog } from "@/components/console/manifest-dialog"
import { NodeSheet } from "@/components/console/node-sheet"
import { ArchiveRealmDialog, NewRealmDialog } from "@/components/console/realm-dialogs"
import { RevokeDialog } from "@/components/console/revoke-dialog"

/** Every sheet and dialog the console opens, mounted once and driven by the store. */
export function ConsoleOverlays() {
  return (
    <>
      <NodeSheet />
      <CommissionDialog />
      <ManifestDialog />
      <NewRealmDialog />
      <ArchiveRealmDialog />
      <RevokeDialog />
      <BlockDialog />
      <UnblockDialog />
      <ControlCredentialDialog />
      <NewAccountDialog />
      <TemporaryPasswordDialog />
      <EnableAccountDialog />
      <ResetPasswordDialog />
      <DeleteAccountDialog />
    </>
  )
}
