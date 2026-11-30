"use client"

/**
 * A phone's manifest, handed over as a QR code: a one-time link the API
 * issues, which the phone scans and is answered with its manifest, once,
 * within ten minutes. The link is the way to the node's identity seed, so it
 * is treated as one: drawn as the code and nowhere as text, never logged, in
 * no address and no store, and held only while its dialog is open.
 */
import * as React from "react"
import dynamic from "next/dynamic"
import { QrCodeIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { ProblemText } from "@/components/console/form-field"
import { StatusDot } from "@/components/console/primitives"
import { useIssueManifestLink, useManifestLinkStatus } from "@/hooks/use-nodes"
import type { ApiManifestLink } from "@/lib/guardian/api-types"
import { ftime, getNow, ms, p2 } from "@/lib/guardian/format"
import type { ConfluxNode } from "@/lib/guardian/types"

/** The code's side in pixels: some sixty modules with its margin, each wide enough for a phone's camera off a screen. */
const SIZE = 224

/** Drawn by qrcode.react, a chunk of its own that only this panel fetches, once a code is asked for. */
const QRCodeSVG = dynamic(() => import("qrcode.react").then((m) => m.QRCodeSVG), {
  ssr: false,
  loading: () => <Skeleton aria-hidden style={{ width: SIZE, height: SIZE }} />,
})

/** The console's clock, read again every second: the fixtures' stands still, so a fixture's link keeps its ten minutes. */
function useClock() {
  const [now, setNow] = React.useState(() => getNow())
  React.useEffect(() => {
    const t = setInterval(() => setNow(getNow()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

/** "9:41": minutes and seconds left. */
function clock(left: number) {
  const s = Math.max(0, Math.ceil(left / 1000))
  return `${Math.floor(s / 60)}:${p2(s % 60)}`
}

/**
 * Show QR code, then the code with its time left and what became of it:
 * waiting for the phone, collected (when, and from which address), or expired
 * with the way to a new one. `link` is the dialog's to hold (`useOnce`), so an
 * answer that lands after its dialog closed is dropped and one shown is
 * forgotten with it.
 */
export function ManifestLink({
  n,
  link,
  onLink,
}: {
  n: Pick<ConfluxNode, "id" | "realm" | "name">
  /** The link issued for this opening of the dialog, if one was. */
  link: ApiManifestLink | null
  onLink: (link: ApiManifestLink) => void
}) {
  const issue = useIssueManifestLink()
  // Asked again every few seconds while it is pending, by this panel alone: it starts from the issue's own answer.
  const read = useManifestLinkStatus(n, link?.id)
  const now = useClock()
  const [error, setError] = React.useState("")

  async function show() {
    setError("")
    try {
      onLink(await issue.mutateAsync(n))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const status = read.data ?? link
  // Its ten minutes up by this clock is expired here too, a moment before the API's next answer says so.
  const state = status && status.state === "pending" && ms(status.expiresAt) <= now ? "expired" : status?.state
  // Outline: the dialog's one primary is the file's Download, as on every manifest.
  const asking = (label: string) => (
    <Button
      type="button"
      variant="outline"
      onClick={() => void show()}
      disabled={issue.isPending}
      focusableWhenDisabled
      className="self-start data-disabled:opacity-50"
    >
      {issue.isPending ? <Spinner data-icon="inline-start" aria-hidden /> : <QrCodeIcon data-icon="inline-start" />}
      {issue.isPending ? "Issuing…" : label}
    </Button>
  )

  return (
    <div className="flex flex-col gap-2.5">
      {!link || !status ? (
        asking("Show QR code")
      ) : (
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2.5">
          {state === "pending" && (
            <div data-sensitive className="shrink-0 ring-1 ring-foreground/10">
              {/* Black on white in both themes, not a theme colour: a camera reads a code only dark on light. */}
              <QRCodeSVG
                value={link.url}
                size={SIZE}
                level="M"
                marginSize={4}
                bgColor="#ffffff"
                fgColor="#000000"
                title={`QR code for ${n.name}'s manifest link`}
                className="block h-auto max-w-full"
              />
            </div>
          )}
          <div className="flex min-w-0 flex-1 basis-44 flex-col gap-2 text-sm">
            <p role="status" className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {state === "collected" ? (
                <>
                  <StatusDot tone="ok" className="size-2" />
                  <b className="font-medium">Collected</b>
                  <span className="text-xs text-muted-foreground">
                    {status.usedAt ? ftime(status.usedAt) : ""}
                    {status.usedFrom && (
                      <>
                        {" "}
                        from <span className="font-mono">{status.usedFrom}</span>
                      </>
                    )}
                  </span>
                </>
              ) : state === "expired" ? (
                <>
                  <StatusDot tone="muted" className="size-2" />
                  <b className="font-medium">Expired</b>
                  <span className="text-xs text-muted-foreground">The phone did not collect it.</span>
                </>
              ) : (
                <>
                  <Spinner aria-hidden className="size-3.5 text-muted-foreground" />
                  <b className="font-medium">Waiting for the phone</b>
                </>
              )}
            </p>
            {state === "pending" && (
              <p className="text-xs text-muted-foreground">
                Expires in <span className="font-mono text-foreground tabular-nums">{clock(ms(status.expiresAt) - now)}</span>
              </p>
            )}
            {state === "expired" && asking("New code")}
            {read.error && <ProblemText>The code&apos;s status could not be read: {read.error.message}</ProblemText>}
          </div>
        </div>
      )}
      {error && <ProblemText>{error}</ProblemText>}
      <p className="text-xs text-muted-foreground">
        The code works once, for ten minutes. If it reads Collected before your phone scanned it, revoke the node.
      </p>
    </div>
  )
}
