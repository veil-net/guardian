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
import { CodeBlock } from "@/components/console/code-block"
import { ConsequenceList } from "@/components/console/consequence-list"
import { CopyButton } from "@/components/console/copy-button"
import { ProblemText } from "@/components/console/form-field"
import { useConsole } from "@/hooks/use-console"
import { useDeleteDataFreeze } from "@/hooks/use-data"
import type { ApiDataFreeze } from "@/lib/guardian/data"
import { short } from "@/lib/guardian/format"
import type { OverlayRealm } from "@/lib/guardian/types"

/** Code block with a non-overlapping copy button rail for Data views. */
export function CopyCodeBlock({
  lines,
  label,
  prompt = false,
}: {
  lines: string[]
  label: string
  prompt?: boolean
}) {
  return (
    <div className="dark flex items-start bg-popover text-popover-foreground">
      <div className="min-w-0 flex-1">
        <CodeBlock prompt={prompt} lines={lines} />
      </div>
      <div className="shrink-0 p-1.5">
        <CopyButton value={lines.join("\n")} label={label} className="text-foreground/70" />
      </div>
    </div>
  )
}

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
}: {
  freeze: ApiDataFreeze
  onClose: () => void
}) {
  const g = useConsole()
  const lift = useDeleteDataFreeze(freeze.realmId)
  const target = freeze.bucket || "all buckets"
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Lift freeze on {target}?</DialogTitle>
          <DialogDescription>
            {freeze.suspect
              ? `Removes containment for caller ${short(freeze.suspect)} across storage nodes.`
              : `Removes the whole-bucket WORM lock on ${target}.`}
          </DialogDescription>
        </DialogHeader>
        <ConsequenceList
          items={
            freeze.suspect
              ? [
                  {
                    key: "now",
                    when: "Now",
                    what: `Authorizes ${short(freeze.suspect)} to write again according to ACL policies${freeze.decoyBucket ? ` and stops redirecting reads to ${freeze.decoyBucket}` : ""}.`,
                  },
                  {
                    key: "undo",
                    when: "Undo",
                    what: "A new freeze can be applied from Data at any time.",
                  },
                ]
              : [
                  {
                    key: "now",
                    when: "Now",
                    what: `Authorized put, delete, and key-rotation ops resume on ${target}.`,
                  },
                  {
                    key: "kept",
                    when: "Kept",
                    what: "Existing objects and audit history remain intact.",
                  },
                ]
          }
        />
        {lift.error && <ProblemText>{lift.error.message}</ProblemText>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={lift.isPending}
            onClick={() => {
              lift.mutate(freeze.id, {
                onSuccess: () => {
                  g.flash("Freeze lifted")
                  onClose()
                },
              })
            }}
          >
            {lift.isPending ? "Lifting…" : "Lift freeze"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
