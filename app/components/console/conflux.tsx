"use client"

import * as React from "react"
import { DownloadIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import {
  Blocked,
  Eyebrow,
  linkText,
  Loading,
  Note,
  PanelHeader,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
} from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { confluxDownloadHref, useCheckConflux, useConflux } from "@/hooks/use-conflux"
import { useMountedRef } from "@/hooks/use-latest"
import type { ApiConflux, ApiConfluxBuild } from "@/lib/guardian/api-types"
import { ago, fdate, ftime, short } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"
import { NoMatch } from "@/components/console/data-toolbar"
import { ReadError } from "@/components/console/states"

/**
 * conflux as this guardian serves it: the build for each platform of the
 * release it runs, with its digest, for a node to install. The Deployment
 * page lists them; the manifest dialog offers the one a node needs.
 */

const OS: Record<string, string> = { linux: "Linux", darwin: "macOS", windows: "Windows", freebsd: "FreeBSD", openbsd: "OpenBSD" }

/** "Linux amd64" */
export const platformName = (b: ApiConfluxBuild) => `${OS[b.os] ?? b.os} ${b.arch}`

/** The build this API runs itself, so the one most nodes are: what the manifest dialog offers first. */
export const HOST_BUILD = "conflux-linux-amd64"

const SUMS = "SHA256SUMS"
const shortSum = (sha: string) => `${sha.slice(0, 8)}…${sha.slice(-8)}`
const commit = (c: string | null) => (c ? c.slice(0, 7) : "—")
const COUNT = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]

/** What a release is called here: its commit and when it was published. */
const releaseOf = (c: Pick<ApiConflux, "commit" | "publishedAt">) =>
  [commit(c.commit), c.publishedAt ? fdate(c.publishedAt) : null].filter(Boolean).join(" · ")

const download = buttonVariants({ variant: "ghost", size: "sm" })

/** The Deployment page's conflux panel: channel, release, pin, the updater's last word, and every build. */
export function ConfluxPanel() {
  const g = useConsole()
  const q = useConflux()
  const check = useCheckConflux()
  const mounted = useMountedRef()
  const checkInFlightRef = React.useRef(false)
  const c = q.data

  const checkNow = async () => {
    if (check.isPending || checkInFlightRef.current) return
    checkInFlightRef.current = true
    try {
      const done = await check.mutateAsync()
      if (mounted.current) {
        g.flash(done.changed ? "A newer conflux release is now served." : "Up to date: this is the latest conflux release on the channel.")
      }
    } catch (e) {
      if (mounted.current) g.flash(e instanceof Error ? e.message : String(e))
    } finally {
      checkInFlightRef.current = false
    }
  }
  const offCheck = c && !c.status.updates

  return (
    <Card id="conflux" className="scroll-mt-20 gap-0 py-0">
      <PanelHeader
        title="conflux"
        meta={<span className="max-sm:hidden">The release this stack runs and serves to its nodes</span>}
        action={
          g.can.realm &&
          c &&
          (offCheck ? (
            <Blocked
              reason={
                c.status.source === "local"
                  ? "This stack runs a conflux build installed with setup.sh, and follows no channel."
                  : "Updates are disabled (GUARDIAN_CONFLUX_UPDATES in secrets/.env)."
              }
            >
              <Button variant="outline" size="sm" disabled>
                <RefreshCwIcon data-icon="inline-start" />
                Check now
              </Button>
            </Blocked>
          ) : (
            <PendingButton
              variant="outline"
              size="sm"
              pending={check.isPending}
              pendingLabel="Checking…"
              onClick={() => void checkNow()}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Check now
            </PendingButton>
          ))
        }
      />
      {q.isPending ? (
        <Loading label="Loading conflux release…" shape="rows" lines={4} />
      ) : q.error || !c ? (
        <ReadError title="The conflux release could not be loaded" error={q.error ?? "The conflux release could not be loaded."} retry={q} />
      ) : (
        <div className="flex flex-col xl:flex-row xl:items-start">
          <div className="flex flex-col gap-3.5 border-b p-4 xl:w-90 xl:shrink-0 xl:border-b-0">
            <dl className="flex flex-col gap-2.5 text-xs">
              <Fact k="Channel">
                {c.channel ?? "local"}{" "}
                <span className="text-muted-foreground">
                  · {c.channel === "latest" ? "production release" : c.channel === "dev-latest" ? "dev release" : "installed with setup.sh"}
                </span>
              </Fact>
              <Fact k="Release">{c.commit ? releaseOf(c) : "None"}</Fact>
              <Fact k="Genesis pin">
                {c.pin ? (
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="truncate" title={c.pin}>
                      {short(c.pin)}
                    </span>
                    <CopyButton value={c.pin} label="Copy genesis pin" />
                  </span>
                ) : (
                  <span className="font-sans text-muted-foreground">Not yet verified</span>
                )}
              </Fact>
              <Fact k="Checked">
                {c.status.checkedAt ? (
                  <>
                    <span className="max-md:hidden">{ftime(c.status.checkedAt)} · </span>
                    {ago(c.status.checkedAt)}
                  </>
                ) : (
                  "Never"
                )}{" "}
                <span className="text-muted-foreground">· {c.status.updates ? "hourly" : "updates off"}</span>
              </Fact>
            </dl>
            {c.status.refused && (
              <p className="flex items-start gap-2 bg-foreground/24 px-3 py-2.5 text-xs dark:bg-foreground/16">
                <StatusDot tone="default" className="mt-1.5" />
                <span className="flex-1">
                  <b className="font-semibold">
                    Release <span className="font-mono">{commit(c.status.refused.commit)}</span> refused
                  </b>{" "}
                  · {c.status.refused.reason}. Still serving <span className="font-mono">{commit(c.commit)}</span>.
                </span>
              </p>
            )}
            {c.status.lastError && (
              <p className="flex items-start gap-2 bg-destructive/12 px-3 py-2.5 text-xs dark:bg-destructive/26">
                <StatusDot tone="bad" className="mt-1.5" />
                <span className="flex-1 wrap-anywhere">
                  <b className="font-semibold">Last check failed</b> · {c.status.lastError}
                </span>
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              A build is served only if it matches SHA256SUMS and the GitHub digest, and is pinned to this tree&apos;s
              genesis.
            </p>
          </div>
          <div className="min-w-0 flex-1 xl:border-l">
            {c.binaries.length === 0 ? (
              <NoMatch className="py-6">No conflux builds are served yet.</NoMatch>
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
                      <CopyButton value={b.sha256} label={`Copy SHA-256 for ${platformName(b)}`} size="icon-lg" />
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
                            <CopyButton value={b.sha256} label={`Copy SHA-256 for ${platformName(b)}`} />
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
                <a href={confluxDownloadHref(SUMS)} download={SUMS} className={cn(linkText, "font-mono text-xs font-medium")}>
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
      <dt className="w-24 shrink-0 text-muted-foreground">{k}</dt>
      <dd className="min-w-0 flex-1 font-mono">{children}</dd>
    </div>
  )
}

/** What kind of node `installLines` prints a start command for. */
export interface InstallShape {
  genesis?: boolean
  gateway?: boolean
  exit?: boolean
  /** An observer: `conflux observe`, with no anchor. */
  observer?: boolean
  /** A PQC RAID data node: dedicated `conflux datanode` or co-located `--data`. */
  dataNode?: boolean
}

/** The lines a node runs, for the build picked: check it, install it, enrol, and come up. */
export function installLines(
  build: ApiConfluxBuild | undefined,
  manifest: string,
  observe: boolean,
  shape?: InstallShape
): string[] {
  // conflux's observer records flows and the PQC inventory, and runs only when asked.
  const obs = observe ? " --observe" : ""
  const data = shape?.dataNode ? " --data" : ""
  // An observer runs no anchor, so it is never "up"; --yes because enrol leaves the
  // machine marked as one that would run an anchor, and observe asks before stopping one.
  const start = shape?.observer
    ? "observe --yes"
    : shape?.genesis
      ? `seed${data}${obs}`
      : shape?.gateway && shape?.exit
        ? `up --serve-exit --gateway${data}${obs}`
        : shape?.gateway
          ? `up --gateway --subnet SUBNET${data}${obs}`
          : shape?.dataNode
            ? `datanode${obs}`
            : `up${obs}`
  if (!build) return ["sudo install -m 0755 conflux /usr/local/bin/conflux", `sudo conflux enrol --manifest ${manifest}`, `sudo conflux ${start}`]
  // Windows, in PowerShell as Administrator: conflux copies itself where its service runs it.
  if (build.os === "windows") return [`Get-FileHash ${build.name}`, `.\\${build.name} enrol --manifest ${manifest}`, `.\\${build.name} ${start}`]
  const sum = build.os === "darwin" ? "shasum -a 256" : build.os === "openbsd" ? "sha256" : "sha256sum"
  return [
    `${sum} ${build.name}`,
    `sudo install -m 0755 ${build.name} /usr/local/bin/conflux`,
    `sudo conflux enrol --manifest ${manifest}`,
    `sudo conflux ${start}`,
  ]
}

/** The manifest dialog's first step: the build for the node's platform, its digest, and the sums. */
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
          Served by this guardian from its current release. Verify the SHA-256 before installing.
        </InfoTip>
      </span>
      {pending ? (
        <Loading label="Loading conflux release…" lines={2} />
      ) : !conflux || !platform ? (
        <Note>This guardian does not serve a conflux build yet. Install conflux from the release on its channel.</Note>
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
                <CopyButton value={platform.sha256} label="Copy SHA-256" className="-mt-1 text-foreground/60" />
              </dd>
            </div>
            <div className="flex items-baseline gap-2.5">
              <dt className="w-18 shrink-0 text-foreground/60">Release</dt>
              <dd className="flex min-w-0 flex-1 items-baseline gap-2.5">
                <span className="min-w-0 flex-1 font-mono">
                  {commit(conflux.commit)}
                  {conflux.channel ? ` · ${conflux.channel}` : ""}
                </span>
                <a href={confluxDownloadHref(SUMS)} download={SUMS} className={cn(linkText, "font-mono text-xs font-medium")}>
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

/** The release with only the builds that can observe: anchor captures on Linux, macOS and Windows, not on the BSDs. */
export function observingBuilds(conflux: ApiConflux | undefined): ApiConflux | undefined {
  return conflux && { ...conflux, binaries: conflux.binaries.filter((b) => b.os !== "freebsd" && b.os !== "openbsd") }
}

/** The build to offer first: the one this API runs, or the first there is. */
export function defaultBuild(conflux: ApiConflux | undefined, picked: string | null) {
  const builds = conflux?.binaries ?? []
  return builds.find((b) => b.name === picked) ?? builds.find((b) => b.name === HOST_BUILD) ?? builds[0]
}
