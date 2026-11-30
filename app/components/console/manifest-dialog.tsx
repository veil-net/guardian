"use client"

import * as React from "react"
import { KeyRoundIcon } from "lucide-react"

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
import { defaultBuild, GetConflux, installLines } from "@/components/console/conflux"
import { ManifestFile } from "@/components/console/manifest-file"
import { Eyebrow } from "@/components/console/primitives"
import { useConflux } from "@/hooks/use-conflux"
import { useLatest } from "@/hooks/use-latest"
import { useNodeManifest } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import type { ConfluxNode } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

type ManifestOverlay = Extract<Overlay, { kind: "manifest" }>

export function ManifestDialog() {
  const g = useConsole()
  const modal = g.state.modal
  // Kept while it animates closed, then forgotten: the manifest is the node's
  // identity seed, and nothing holds it once the dialog has gone.
  const [shown, forget] = useLatest(modal?.kind === "manifest" ? modal : null)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return (
    <Dialog
      open={modal?.kind === "manifest"}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <DialogContent className="max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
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
  const file = (
    <ManifestFile blob={blob} file={`${n.name}.b64`} pending={fetched.isError ? fetched.error.message : "Loading manifest…"} />
  )
  const realm = g.realmById(n.realm)
  const genesis = realm?.depth === 0
  const phone = n.kind === "phone"

  return (
    <>
      <DialogHeader>
        <DialogTitle>{overlay.reissue ? `Manifest for ${n.name}` : `${n.name} commissioned`}</DialogTitle>
        <DialogDescription>
          {overlay.reissue
            ? `The manifest it was commissioned with, for ${phone ? "sharing with the phone again" : "rebuilding the node"}. Every download is logged.`
            : `Signed from the ${genesis ? "guardian realm" : `${realm?.name} sub-realm`} root · valid ${g.credDays} ${g.credDays === 1 ? "day" : "days"}.`}
        </DialogDescription>
      </DialogHeader>

      <div className="-mx-4 flex flex-col gap-4 overflow-y-auto px-4">
        {phone ? (
          <PhoneSteps n={n} reissue={overlay.reissue} file={file} />
        ) : (
          <ComputerSteps n={n} reissue={overlay.reissue} file={file} renewalUrl={renewalUrlOf(blob) ?? `${g.deployment.apiUrl}/nodes/${n.id}/credential`} />
        )}
      </div>

      <DialogFooter className="items-center">
        {!overlay.reissue && (
          <span className="text-xs text-muted-foreground sm:mr-auto">
            Download or copy the manifest before closing.
          </span>
        )}
        <Button variant="outline" onClick={g.closeModal}>
          Done
        </Button>
      </DialogFooter>
    </>
  )
}

/** What the manifest is, before it is taken away. A manager can download it again from the node's details, on the record: so "shown once" here, not "never again". */
function SeedNote({ reissue }: { reissue: boolean }) {
  return (
    <div role="note" className="flex gap-2.5 bg-destructive/10 px-3 py-2.5 text-sm/relaxed dark:bg-destructive/13">
      <KeyRoundIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p>
        <b className="font-semibold">{reissue ? "Store it securely." : "Shown once."}</b> It holds the node&apos;s identity
        seed and renewal token: whoever has it can act as this node. Store it like an SSH host key. A manager can
        download it again from the node&apos;s details, and every download is logged.
      </p>
    </div>
  )
}

/** A computer's three steps: the conflux build for its platform, the manifest, and the commands that install both. */
function ComputerSteps({ n, reissue, file, renewalUrl }: { n: ConfluxNode; reissue: boolean; file: React.ReactNode; renewalUrl: string }) {
  // The conflux this guardian serves, for the node's platform: the commands follow the build picked.
  const conflux = useConflux()
  const [picked, setPicked] = React.useState<string | null>(null)
  const build = defaultBuild(conflux.data, picked)

  return (
    <>
      <GetConflux conflux={conflux.data} pending={conflux.isPending} platform={build} onPlatform={setPicked} />

      <section aria-label="Store the manifest" className="flex flex-col gap-2">
        <Eyebrow>2 · Store the manifest</Eyebrow>
        <SeedNote reissue={reissue} />
        {file}
      </section>

      <section className="flex flex-col gap-2">
        <Eyebrow>3 · Install on the node</Eyebrow>
        {/* Flow records and the PQC inventory come from conflux's observer, which runs only when asked. */}
        <CodeBlock prompt lines={installLines(build, `${n.name}.b64`, n.flows)} />
        <p className="text-xs text-muted-foreground">
          The node starts, renews automatically against this guardian, and keeps {n.address ?? "its overlay address"} across reboots.
        </p>
        <div className="flex gap-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">renewalUrl</span>
          <span className="min-w-0 font-mono wrap-anywhere">{renewalUrl}</span>
        </div>
      </section>
    </>
  )
}

/**
 * A phone's two steps. It runs KyberSpace, so there is no conflux build to
 * pick and nothing to install: its manager shares the file with it, and the
 * app loads it. Guardian hands a phone its manifest no other way.
 */
function PhoneSteps({ n, reissue, file }: { n: ConfluxNode; reissue: boolean; file: React.ReactNode }) {
  return (
    <>
      <section aria-label="Share the manifest" className="flex flex-col gap-2">
        <Eyebrow>1 · Share the manifest with the phone</Eyebrow>
        <SeedNote reissue={reissue} />
        {file}
        <p className="text-xs text-muted-foreground">
          Send the file to the phone by a channel you would trust with a credential, and delete the copies it leaves on
          the way.
        </p>
      </section>

      <section aria-label="Load it in KyberSpace" className="flex flex-col gap-2">
        <Eyebrow>2 · Load it in KyberSpace</Eyebrow>
        <p className="text-sm">On the phone, open KyberSpace, go to Kyber Veil › Your servers, and load the file.</p>
        <p className="text-xs text-muted-foreground">
          The phone then starts, renews automatically against this guardian, and keeps {n.address ?? "its overlay address"}.
        </p>
      </section>
    </>
  )
}
