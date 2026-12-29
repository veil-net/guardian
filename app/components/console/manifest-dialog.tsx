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
import { defaultBuild, GetConflux, installLines, observingBuilds } from "@/components/console/conflux"
import { ManifestFile } from "@/components/console/manifest-file"
import { Eyebrow } from "@/components/console/primitives"
import { useConflux } from "@/hooks/use-conflux"
import { useLatest } from "@/hooks/use-latest"
import { useNodeManifest } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { shQuote } from "@/lib/guardian/data"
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

  const renewalUrl = renewalUrlOf(blob) ?? `${g.deployment.apiUrl}/nodes/${n.id}/credential`
  const file = `${n.name}.b64`
  const realm = g.realmById(n.realm)
  const genesis = realm?.depth === 0
  // The conflux this guardian serves, for the node's platform: the commands follow the build picked.
  const conflux = useConflux()
  // An observer alone runs where anchor can capture: no BSD build is offered for one.
  const offered = n.observer ? observingBuilds(conflux.data) : conflux.data
  const [picked, setPicked] = React.useState<string | null>(null)
  const build = defaultBuild(offered, picked)

  return (
    <>
      <DialogHeader>
        <DialogTitle>{overlay.reissue ? `Manifest for ${n.name}` : `${n.name} commissioned`}</DialogTitle>
        <DialogDescription>
          {overlay.reissue
            ? "The manifest it was commissioned with, for rebuilding the node. Every download is logged."
            : `Signed from the ${genesis ? "guardian realm" : `${realm?.name} sub-realm`} root · valid ${g.credDays} ${g.credDays === 1 ? "day" : "days"}.`}
        </DialogDescription>
      </DialogHeader>

      <div className="-mx-4 flex flex-col gap-4 overflow-y-auto px-4">
        <GetConflux conflux={offered} pending={conflux.isPending} platform={build} onPlatform={setPicked} />

        <section aria-label="Store the manifest" className="flex flex-col gap-2">
          <Eyebrow>2 · Store the manifest</Eyebrow>
          {/* A manager can download it again from the node's details, on the record: so "shown once" here, not "never again". */}
          <div role="note" className="flex gap-2.5 bg-destructive/10 px-3 py-2.5 text-sm/relaxed dark:bg-destructive/13">
            <KeyRoundIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <p>
              <b className="font-semibold">{overlay.reissue ? "Store it securely." : "Shown once."}</b> It holds the
              node&apos;s identity seed and renewal token: whoever has it can act as this node. Store it like an SSH host
              key. A manager can download it again from the node&apos;s details, and every download is logged.
            </p>
          </div>

          <ManifestFile
            blob={blob}
            file={file}
            pending={fetched.isError ? fetched.error.message : "Loading manifest…"}
          />
        </section>

        <section className="flex flex-col gap-2">
          <Eyebrow>3 · Install on the node</Eyebrow>
          {/* Flow records and the PQC inventory come from conflux's observer, which runs only when asked. */}
          <CodeBlock prompt lines={installLines(build, file, n.flows, { genesis, gateway: n.gateway, exit: n.exit, observer: n.observer, dataNode: n.dataNode })} />
          <p className="text-xs text-muted-foreground">
            {n.observer
              ? "The machine observes its own traffic with no anchor and no overlay address, from every boot, and renews automatically against this guardian."
              : genesis
                ? n.dataNode
                  ? "The node starts in seed mode with the PQC RAID data node co-located, relays for sub-realms, and renews automatically against this guardian."
                  : "The node starts in seed mode, relays for sub-realms, and renews automatically against this guardian."
                : n.gateway
                  ? n.exit
                    ? `The node starts in forward-only gateway mode offering internet exit${n.dataNode ? " with the PQC RAID data node co-located" : ""}, and renews automatically against this guardian.`
                    : `Replace SUBNET with the CIDR or interface to forward. The node starts in forward-only gateway mode${n.dataNode ? " with the PQC RAID data node co-located" : ""} and renews automatically against this guardian.`
                  : n.dataNode
                    ? "The node runs as a dedicated userspace PQC RAID data node (pass --tun if it needs a host TUN interface) and renews automatically against this guardian."
                    : `The node starts, renews automatically against this guardian, and keeps ${n.address ?? "its overlay address"} across reboots.`}
            {n.dataNode && (n.dataZone || n.dataS3Endpoint || n.dataMaxSize) && (
              <>
                {" "}
                Configure host flags when starting:{" "}
                {[
                  n.dataZone ? `--data-zone ${shQuote(n.dataZone)}` : null,
                  n.dataMaxSize ? `--data-max-size ${shQuote(n.dataMaxSize)}` : null,
                  n.dataS3Endpoint ? `--s3-listen ${shQuote(n.dataS3Endpoint)}` : "--s3-listen overlay:9000",
                ]
                  .filter(Boolean)
                  .join(" ")}
                . Dual-stack <span className="font-mono">overlay:9000</span> exposes both IPv6 and overlay IPv4 automatically. Export persistent SigV4 credentials with{" "}
                <span className="font-mono">sudo conflux s3 export /var/lib/conflux-s3/s3.ini</span>. Keep the exported file outside /var/lib/.conflux, /tmp, and /home.
              </>
            )}
          </p>
          <div className="flex gap-2.5 text-xs">
            <span className="shrink-0 text-muted-foreground">renewalUrl</span>
            <span className="min-w-0 font-mono wrap-anywhere">{renewalUrl}</span>
          </div>
        </section>
      </div>

      <DialogFooter className="items-center">
        {!overlay.reissue && <span className="text-xs text-muted-foreground sm:mr-auto">Download or copy the manifest before closing.</span>}
        <Button variant="outline" onClick={g.closeModal}>
          Done
        </Button>
      </DialogFooter>
    </>
  )
}
