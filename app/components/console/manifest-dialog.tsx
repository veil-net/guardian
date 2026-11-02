"use client"

import { KeyRoundIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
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
import { ManifestFile } from "@/components/console/manifest-file"
import { Eyebrow } from "@/components/console/primitives"
import { useLatest } from "@/hooks/use-latest"
import { useNodeManifest } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import type { ConfluxNode } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

type ManifestOverlay = Extract<Overlay, { kind: "manifest" }>

export function ManifestDialog() {
  const g = useConsole()
  const modal = g.state.modal
  // Kept while it animates closed, then forgotten: the manifest is the machine's
  // identity seed, and nothing holds it once the dialog has gone.
  const [shown, forget] = useLatest(modal?.kind === "manifest" ? modal : null)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return (
    <Dialog
      open={modal?.kind === "manifest"}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <DialogContent className="max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg">
        {shown && node && <ManifestBody overlay={shown} n={node} />}
      </DialogContent>
    </Dialog>
  )
}

/** The renewalUrl the API wrote into the manifest: the document is the authority, not this console's settings. */
function renewalUrlOf(blob: string): string | null {
  try {
    return (JSON.parse(atob(blob)) as { renewalUrl?: string }).renewalUrl ?? null
  } catch {
    return null
  }
}

function ManifestBody({ overlay, n }: { overlay: ManifestOverlay; n: ConfluxNode }) {
  const g = useConsole()
  // Straight after commissioning the manifest came back with the node; later it is fetched once.
  const fetched = useNodeManifest(n, overlay.manifest === undefined)
  const blob = overlay.manifest ?? fetched.data ?? ""

  const renewalUrl = renewalUrlOf(blob) ?? `${g.deployment.apiUrl}/nodes/${n.id}/credential`
  const file = `${n.name}.b64`
  const realm = g.realmById(n.realm)
  const genesis = realm?.depth === 0

  return (
    <>
      <DialogHeader>
        <DialogTitle>{overlay.reissue ? `Manifest for ${n.name}` : `${n.name} is commissioned`}</DialogTitle>
        <DialogDescription>
          {overlay.reissue
            ? "The same document it was commissioned with, for a machine being rebuilt. Every fetch is logged."
            : `Signed from the ${genesis ? "guardian realm" : `${realm?.name} sub-realm`} root · valid ${g.credDays} ${g.credDays === 1 ? "day" : "days"}.`}
        </DialogDescription>
      </DialogHeader>

      <div className="-mx-4 flex flex-col gap-4 overflow-y-auto px-4">
        <Alert className="bg-muted">
          <KeyRoundIcon className="text-destructive" />
          <AlertDescription className="text-foreground">
            <b className="font-semibold">Shown once.</b> It carries the identity seed and the renewal bearer — anyone
            holding it is this anchor and can keep it current. Treat it the way you would an SSH host key.
          </AlertDescription>
        </Alert>

        <ManifestFile
          blob={blob}
          file={file}
          pending={fetched.isError ? fetched.error.message : "Fetching the manifest…"}
        />

        <section className="flex flex-col gap-2">
          <Eyebrow>Then, on the machine</Eyebrow>
          <CodeBlock
            prompt
            lines={[
              "sudo install -m 0755 conflux /usr/local/bin/conflux",
              `sudo conflux enrol --manifest ${file}`,
              // Flow records come from conflux's observer, which runs only when asked.
              n.flows ? "sudo conflux up --observe" : "sudo conflux up",
            ]}
          />
          <p className="text-xs text-muted-foreground">
            It comes up, renews itself against this guardian on a timer, and returns to {n.address ?? "its overlay address"} after a reboot.
          </p>
          <div className="flex gap-2.5 text-xs">
            <span className="shrink-0 text-muted-foreground">renewalUrl</span>
            <span className="min-w-0 font-mono wrap-anywhere">{renewalUrl}</span>
          </div>
        </section>
      </div>

      <DialogFooter>
        <Button onClick={g.closeModal}>I have stored it</Button>
      </DialogFooter>
    </>
  )
}
