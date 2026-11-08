"use client"

import * as React from "react"
import { DownloadIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useConsole } from "@/hooks/use-console"

/**
 * A conflux manifest as an operator takes it away: a masked preview (evidence
 * screenshots blank `data-sensitive`), the file `conflux enrol` reads, and the
 * clipboard. A node's and an operator's control manifest alike.
 */
export function ManifestFile({ blob, file, pending }: { blob: string; file: string; pending?: string }) {
  const g = useConsole()
  const [copied, setCopied] = React.useState(false)

  function download() {
    const url = URL.createObjectURL(new Blob([blob], { type: "text/plain" }))
    const a = document.createElement("a")
    a.href = url
    a.download = file
    a.click()
    URL.revokeObjectURL(url)
    g.flash(`${file} downloaded.`)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(blob)
      setCopied(true)
    } catch {
      g.flash("Clipboard access was denied. Download the file instead.")
    }
  }

  return (
    <>
      <div
        aria-label="Manifest preview"
        data-sensitive
        className="max-h-20 overflow-hidden bg-muted px-3 py-2.5 font-mono text-xs/relaxed break-all text-foreground/60 mask-b-from-50%"
      >
        {blob ? blob.slice(0, 520) : pending}
      </div>

      <div className="flex gap-2">
        <Button onClick={download} disabled={!blob}>
          <DownloadIcon data-icon="inline-start" />
          Download {file}
        </Button>
        <Button variant="outline" onClick={copy} disabled={!blob}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </>
  )
}
