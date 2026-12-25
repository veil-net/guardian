"use client"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useConsole } from "@/hooks/use-console"
import { useDeleteDataFreeze } from "@/hooks/use-data"
import type { ApiDataFreeze } from "@/lib/guardian/data"
import { short } from "@/lib/guardian/format"
import type { OverlayRealm } from "@/lib/guardian/types"

/** Display label for a realm ID in Data views, falling back to the raw ID. */
export function dataRealmLabel(
  realms: readonly OverlayRealm[],
  labelOf: (realm: OverlayRealm) => string,
  id: string
): string {
  const r = realms.find((x) => x.id === id)
  return r ? labelOf(r) : id
}

/** Confirmation dialog to lift a whole-bucket WORM hold or suspect-caller freeze. */
export function LiftFreezeDialog({
  freeze,
  onClose,
  onDone,
}: {
  freeze: ApiDataFreeze
  onClose: () => void
  onDone?: () => void
}) {
  const g = useConsole()
  const lift = useDeleteDataFreeze(freeze.realmId)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Lift freeze on {freeze.bucket || "all buckets"}?</DialogTitle>
          <DialogDescription>
            {freeze.suspect
              ? `Removes the freeze on suspect caller ${short(freeze.suspect)}${freeze.decoyBucket ? ` and stops redirecting reads to ${freeze.decoyBucket}` : ""}.`
              : "Removes the whole-bucket WORM lock and allows authorized writes, deletes, and key admin operations again."}
          </DialogDescription>
        </DialogHeader>
        {lift.error && <p role="alert" className="text-destructive text-sm">{lift.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={lift.isPending}
            onClick={() => {
              lift.mutate(freeze.id, {
                onSuccess: () => {
                  g.flash("Freeze lifted")
                  onDone?.()
                  onClose()
                },
              })
            }}
          >
            Lift freeze
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
