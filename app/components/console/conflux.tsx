"use client"

import * as React from "react"
import { DownloadIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { Eyebrow, Loading, Note, PanelHeader, StatusDot, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { confluxDownloadHref, useCheckConflux, useConflux } from "@/hooks/use-conflux"
import type { ApiConflux, ApiConfluxBuild } from "@/lib/guardian/api-types"
import { ago, fdate, ftime, short } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"

/**
 * conflux as this guardian serves it: the build for each platform of the
 * release it runs, with its digest, for a machine to install. The Deployment
 * page lists them; the manifest dialog offers the one a machine needs.
 */

const OS: Record<string, string> = { linux: "Linux", darwin: "macOS", windows: "Windows", freebsd: "FreeBSD", openbsd: "OpenBSD" }

/** "Linux amd64" */
export const platformName = (b: ApiConfluxBuild) => `${OS[b.os] ?? b.os} ${b.arch}`

/** The build this API runs itself, so the one most machines are: what the manifest dialog offers first. */
export const HOST_BUILD = "conflux-linux-amd64"

const SUMS = "SHA256SUMS"
const shortSum = (sha: string) => `${sha.slice(0, 8)}…${sha.slice(-8)}`
const commit = (c: string | null) => (c ? c.slice(0, 7) : "—")
const COUNT = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]

/** What a release is called here: its commit and when it was published. */
const releaseOf = (c: Pick<ApiConflux, "commit" | "publishedAt">) =>
  [commit(c.commit), c.publishedAt ? fdate(c.publishedAt) : null].filter(Boolean).join(" · ")

const download = buttonVariants({ variant: "ghost", size: "sm" })
const linkText = "font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"

/** The Deployment page's conflux panel: channel, release, pin, the updater's last word, and every build. */
export function ConfluxPanel() {
  const g = useConsole()
  const q = useConflux()
  const check = useCheckConflux()
  const c = q.data

  const checkNow = async () => {
    try {
      const done = await check.mutateAsync()
      g.flash(done.changed ? "A newer conflux went live." : "Checked: this is the newest conflux the channel has.")
    } catch (e) {
      g.flash(e instanceof Error ? e.message : String(e))
    }
  }
  const offCheck = c && !c.status.updates

  return (
    <Card id="conflux" className="scroll-mt-20 gap-0 py-0">
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            conflux
            <InfoTip label="About conflux builds">
              Guardian checks the channel every hour. It serves a build only when it matches SHA256SUMS and the
              GitHub digest and is pinned to this tree&apos;s genesis.
            </InfoTip>
          </span>
        }
        meta={<span className="max-sm:hidden">the release this stack runs and serves to its machines</span>}
        action={
          g.can.realm &&
          c &&
          (offCheck ? (
            <Tooltip>
              <TooltipTrigger render={<span tabIndex={0} className="outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />}>
                <Button variant="outline" size="sm" disabled>
                  <RefreshCwIcon data-icon="inline-start" />
                  Check now
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {c.status.source === "local"
                  ? "This stack runs a conflux handed over with setup.sh, so it follows no channel."
                  : "Updates are off: GUARDIAN_CONFLUX_UPDATES in secrets/.env."}
              </TooltipContent>
            </Tooltip>
          ) : (
            <Button variant="outline" size="sm" onClick={() => void checkNow()} disabled={check.isPending}>
              {check.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
              {check.isPending ? "Checking…" : "Check now"}
            </Button>
          ))
        }
      />
      {q.isPending ? (
        <Loading label="Reading the conflux release…" className="p-4" />
      ) : q.error || !c ? (
        <Note className="m-4">{q.error?.message ?? "The conflux release could not be read."}</Note>
      ) : (
        <div className="flex flex-col xl:flex-row xl:items-start">
          <div className="flex flex-col gap-3 border-b px-4 py-3.5 xl:w-100 xl:shrink-0 xl:border-b-0">
            <dl className="flex flex-col gap-2 text-xs">
              <Fact k="Channel">
                {c.channel ?? "local"}{" "}
                <span className="text-muted-foreground">
                  · {c.channel === "latest" ? "follows main" : c.channel === "dev-latest" ? "follows dev" : "handed over with setup.sh"}
                </span>
              </Fact>
              <Fact k="Release">{c.commit ? releaseOf(c) : "none"}</Fact>
              <Fact k="Genesis pin">
                {c.pin ? (
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="truncate" title={c.pin}>
                      {short(c.pin)}
                    </span>
                    <CopyButton value={c.pin} label="Copy the genesis pin" />
                  </span>
                ) : (
                  <span className="text-muted-foreground">not proven yet</span>
                )}
              </Fact>
              <Fact k="Checked">
                {c.status.checkedAt ? (
                  <>
                    <span className="max-md:hidden">{ftime(c.status.checkedAt)} · </span>
                    {ago(c.status.checkedAt)}
                  </>
                ) : (
                  "never"
                )}{" "}
                <span className="text-muted-foreground">· {c.status.updates ? "hourly" : "updates off"}</span>
              </Fact>
            </dl>
            {c.status.refused && (
              <p className="flex items-start gap-2 bg-muted px-3 py-2.5 text-xs">
                <StatusDot tone="warn" className="mt-1.5" />
                <span className="flex-1">
                  <b className="font-semibold">Refused</b>{" "}
                  <span className="font-mono">{commit(c.status.refused.commit)}</span> · {c.status.refused.reason}. Still
                  serving <span className="font-mono">{commit(c.commit)}</span>.
                </span>
              </p>
            )}
            {c.status.lastError && (
              <p className="flex items-start gap-2 bg-muted px-3 py-2.5 text-xs">
                <StatusDot tone="bad" className="mt-1.5" />
                <span className="flex-1">
                  <b className="font-semibold">The last check failed</b> · {c.status.lastError}
                </span>
              </p>
            )}
          </div>
          <div className="min-w-0 flex-1 xl:border-l">
            {c.binaries.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">No conflux is served here yet.</p>
            ) : (
              <>
                <ul aria-label="conflux builds" className="divide-y md:hidden">
                  {c.binaries.map((b) => (
                    <li key={b.name} className="flex items-center gap-1 py-1.5 pr-2 pl-4">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="font-medium">{platformName(b)}</span>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {bytes(b.bytes)} · {shortSum(b.sha256)}
                        </span>
                      </span>
                      <CopyButton value={b.sha256} label={`Copy the SHA-256 for ${platformName(b)}`} size="icon-lg" />
                      <a
                        href={confluxDownloadHref(b.name)}
                        download={b.name}
                        aria-label={`Download ${platformName(b)}`}
                        className={buttonVariants({ variant: "ghost", size: "icon-lg" })}
                      >
                        <DownloadIcon aria-hidden />
                      </a>
                    </li>
                  ))}
                </ul>
                <Table className="max-md:hidden">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Platform</TableHead>
                      <TableHead className={cn(tableHead, "w-24 text-right")}>Size</TableHead>
                      <TableHead className={cn(tableHead, "w-56")}>SHA-256</TableHead>
                      <TableHead className={cn(tableHead, "w-32")}>
                        <span className="sr-only">Download</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {c.binaries.map((b) => (
                      <TableRow key={b.name} className="hover:bg-transparent">
                        <TableCell className={tableCell}>
                          <span className="block font-medium">{platformName(b)}</span>
                          <span className="font-mono text-xs text-muted-foreground">{b.name}</span>
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right font-mono text-xs")}>{bytes(b.bytes)}</TableCell>
                        <TableCell className={tableCell}>
                          <span className="flex items-center gap-1">
                            <span className="font-mono text-xs" title={b.sha256}>
                              {shortSum(b.sha256)}
                            </span>
                            <CopyButton value={b.sha256} label={`Copy the SHA-256 for ${platformName(b)}`} />
                          </span>
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right")}>
                          <a
                            href={confluxDownloadHref(b.name)}
                            download={b.name}
                            aria-label={`Download ${platformName(b)}`}
                            className={download}
                          >
                            <DownloadIcon data-icon="inline-start" aria-hidden />
                            Download
                          </a>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </>
            )}
            {c.binaries.length > 0 && (
              <div className="flex items-center gap-2 border-t px-4 py-2.5 text-xs">
                <a href={confluxDownloadHref(SUMS)} download={SUMS} className={cn(linkText, "font-mono")}>
                  {SUMS}
                </a>
                <span className="text-muted-foreground">
                  for {c.binaries.length === 1 ? "the one build" : `all ${COUNT[c.binaries.length] ?? c.binaries.length} builds`}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-26 shrink-0 text-muted-foreground">{k}</dt>
      <dd className="min-w-0 flex-1 font-mono">{children}</dd>
    </div>
  )
}

/** The lines a machine runs, for the build picked: check it, install it, enrol, and come up. */
export function installLines(build: ApiConfluxBuild | undefined, manifest: string, observe: boolean): string[] {
  // conflux's observer records flows and the PQC inventory, and runs only when asked.
  const up = observe ? "up --observe" : "up"
  if (!build) return ["sudo install -m 0755 conflux /usr/local/bin/conflux", `sudo conflux enrol --manifest ${manifest}`, `sudo conflux ${up}`]
  // Windows, in PowerShell as Administrator: conflux copies itself where its service runs it.
  if (build.os === "windows") return [`Get-FileHash ${build.name}`, `.\\${build.name} enrol --manifest ${manifest}`, `.\\${build.name} ${up}`]
  const sum = build.os === "darwin" ? "shasum -a 256" : build.os === "openbsd" ? "sha256" : "sha256sum"
  return [
    `${sum} ${build.name}`,
    `sudo install -m 0755 ${build.name} /usr/local/bin/conflux`,
    `sudo conflux enrol --manifest ${manifest}`,
    `sudo conflux ${up}`,
  ]
}

/** The manifest dialog's first step: the build for the machine's platform, its digest, and the sums. */
export function GetConflux({
  conflux,
  pending,
  platform,
  onPlatform,
}: {
  conflux: ApiConflux | undefined
  pending: boolean
  platform: ApiConfluxBuild | undefined
  onPlatform: (name: string) => void
}) {
  return (
    <section aria-label="Get conflux" className="flex flex-col gap-2">
      <span className="flex items-center gap-1.5">
        <Eyebrow>1 · Get conflux</Eyebrow>
        <InfoTip label="About getting conflux">
          Served by this guardian from the release it runs. Compare the SHA-256 before you install.
        </InfoTip>
      </span>
      {pending ? (
        <Loading label="Reading the conflux release…" lines={2} />
      ) : !conflux || !platform ? (
        <Note>This guardian serves no conflux build yet. Install it from the conflux release its channel names.</Note>
      ) : (
        <>
          <div className="flex items-center gap-2">
            {/* A phone needs the width for the build's name and size; the select keeps its label. */}
            <label htmlFor="m-platform" className="shrink-0 text-sm font-medium max-sm:sr-only">
              Platform
            </label>
            <NativeSelect id="m-platform" className="w-full" value={platform.name} onChange={(e) => onPlatform(e.target.value)}>
              {conflux.binaries.map((b) => (
                <NativeSelectOption key={b.name} value={b.name}>
                  {platformName(b)} · {bytes(b.bytes)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <a
              href={confluxDownloadHref(platform.name)}
              download={platform.name}
              className={cn(buttonVariants({ variant: "outline" }), "shrink-0")}
            >
              <DownloadIcon data-icon="inline-start" aria-hidden />
              Download
            </a>
          </div>
          <dl className="flex flex-col gap-2 bg-muted p-3 text-xs">
            <div className="flex items-start gap-2.5">
              <dt className="w-18 shrink-0 text-foreground/60">SHA-256</dt>
              <dd className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="min-w-0 flex-1 font-mono wrap-anywhere">{platform.sha256}</span>
                <CopyButton value={platform.sha256} label="Copy the SHA-256" className="-mt-1 text-foreground/60" />
              </dd>
            </div>
            <div className="flex items-baseline gap-2.5">
              <dt className="w-18 shrink-0 text-foreground/60">Release</dt>
              <dd className="flex min-w-0 flex-1 items-baseline gap-2.5">
                <span className="min-w-0 flex-1 font-mono">
                  {commit(conflux.commit)}
                  {conflux.channel ? ` · ${conflux.channel}` : ""}
                </span>
                <a href={confluxDownloadHref(SUMS)} download={SUMS} className={cn(linkText, "font-mono")}>
                  {SUMS}
                </a>
              </dd>
            </div>
          </dl>
        </>
      )}
    </section>
  )
}

/** The build to offer first: the one this API runs, or the first there is. */
export function defaultBuild(conflux: ApiConflux | undefined, picked: string | null) {
  const builds = conflux?.binaries ?? []
  return builds.find((b) => b.name === picked) ?? builds.find((b) => b.name === HOST_BUILD) ?? builds[0]
}
