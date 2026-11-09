"use client"

import * as React from "react"
import { DownloadIcon } from "lucide-react"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Loading, PanelHeader } from "@/components/console/primitives"
import { ReadError } from "@/components/console/states"

/**
 * One matrix for what a page hands over: what each file is and holds, once,
 * over a row per scope (every realm, then each realm) with its figures and a
 * column per file, so every download sits under its format. A file is a link
 * the browser saves, never a fetch; the row the page is scoped to stands out,
 * its first file the primary one. A row with nothing to export says so once,
 * across its files. On a phone each row is an item with its files under it.
 */

export interface ExportFormat {
  key: string
  icon: React.ReactNode
  title: string
  /** "CycloneDX 1.6 · JSON · every realm or one". */
  format: string
  /** What the file holds, in a sentence. */
  text: string
}

export interface ExportFile {
  href: string
  /** The button's words: "CBOM". */
  label: string
  /** Its name for a screen reader and a test: "Download office CBOM". */
  name: string
  /** The file the browser saves it as, in its tooltip. */
  file?: string
}

export interface ExportRow {
  key: string
  name: React.ReactNode
  meta?: React.ReactNode
  /** The row the page is scoped to. */
  current?: boolean
  /** By the figures' keys. */
  figures: Record<string, React.ReactNode>
  /** By the downloads' keys: a file, or why there is none ("Per realm, below"). Absent from every key: nothing to export. */
  files: Record<string, ExportFile | string>
}

export function ExportMatrix({
  title,
  meta,
  formats,
  figures,
  downloads,
  rows,
  pending,
  error,
  note,
  className,
}: {
  title: string
  meta?: React.ReactNode
  formats: ExportFormat[]
  /** The figures each row shows before its files: "Service pairs", "Quantum-safe". */
  figures: { key: string; label: string; className?: string }[]
  /** The files, in the order of `formats`. */
  downloads: { key: string; label: string }[]
  rows: ExportRow[]
  pending?: boolean
  error?: Error | null
  /** Under the matrix: what every file is read against (its coverage). */
  note?: React.ReactNode
  className?: string
}) {
  const id = React.useId()
  const cols = {
    gridTemplateColumns: `minmax(13rem,1fr) ${figures.map((f) => (f.className ? "auto" : "minmax(6rem,auto)")).join(" ")} ${downloads.map(() => "8.5rem").join(" ")}`,
  }
  return (
    <section aria-labelledby={id} className={className}>
      <Card className="gap-0 py-0">
        <PanelHeader title={<span id={id}>{title}</span>} meta={meta} />
        <ul className="grid border-b sm:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))]">
          {formats.map((f) => (
            <li key={f.key} className="-mr-px flex gap-3 border-r px-4 py-3.5 max-sm:border-b max-sm:last:border-b-0">
              <span aria-hidden className="flex size-8 shrink-0 items-center justify-center bg-muted text-foreground/60 [&_svg]:size-4">
                {f.icon}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <b className="font-semibold">{f.title}</b>
                  <span className="text-xs text-muted-foreground">{f.format}</span>
                </span>
                <span className="text-xs text-foreground/60">{f.text}</span>
              </span>
            </li>
          ))}
        </ul>
        {pending ? (
          <Loading label="Loading exports…" lines={4} className="p-4" />
        ) : error ? (
          <ReadError title="Exports could not be loaded" error={error} />
        ) : (
          <>
            {/* Wide: a table, each file under its format's column. */}
            <div role="table" aria-label={title} className="max-md:hidden">
              <div role="row" className="grid h-9 items-center gap-4 border-b px-4 text-xs font-medium text-muted-foreground" style={cols}>
                <span role="columnheader">Realm</span>
                {figures.map((f) => (
                  <span key={f.key} role="columnheader" className={f.className}>
                    {f.label}
                  </span>
                ))}
                {downloads.map((d) => (
                  <span key={d.key} role="columnheader">
                    {d.label}
                  </span>
                ))}
              </div>
              {rows.map((r) => (
                <div
                  key={r.key}
                  role="row"
                  className={cn("grid min-h-14 items-center gap-4 border-b px-4 py-2 last:border-b-0", r.current && "bg-muted/50")}
                  style={cols}
                >
                  <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                    <span className={cn(r.current ? "font-semibold" : "font-medium")}>{r.name}</span>
                    {r.meta && <span className="truncate text-xs text-muted-foreground">{r.meta}</span>}
                  </span>
                  {figures.map((f) => (
                    <span key={f.key} role="cell" className={f.className}>
                      {r.figures[f.key]}
                    </span>
                  ))}
                  <Files r={r} downloads={downloads} />
                </div>
              ))}
            </div>
            {/* A phone: each row an item, its figures in a line and its files under it. */}
            <ul aria-label={title} className="divide-y md:hidden">
              {rows.map((r) => (
                <li key={r.key} className={cn("flex flex-col gap-2 px-4 py-3", r.current && "bg-muted/50")}>
                  <span className="flex flex-col gap-0.5">
                    <span className={cn("text-sm", r.current ? "font-semibold" : "font-medium")}>{r.name}</span>
                    {r.meta && <span className="text-xs text-muted-foreground">{r.meta}</span>}
                  </span>
                  <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                    {figures.map((f) => (
                      <span key={f.key} className="flex min-w-24 items-center gap-1.5">
                        <span className="text-muted-foreground">{f.label}</span> {r.figures[f.key]}
                      </span>
                    ))}
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <Files r={r} downloads={downloads} phone />
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {note && <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2.5 text-xs">{note}</div>}
      </Card>
    </section>
  )
}

/** A row's files, each under its column; nothing to export, once, across them all. */
function Files({ r, downloads, phone = false }: { r: ExportRow; downloads: { key: string; label: string }[]; phone?: boolean }) {
  const none = downloads.every((d) => r.files[d.key] === undefined)
  if (none)
    return (
      <span role={phone ? undefined : "cell"} className="text-xs text-muted-foreground" style={phone ? undefined : { gridColumn: `span ${downloads.length}` }}>
        Nothing to export
      </span>
    )
  return downloads.map((d, i) => {
    const f = r.files[d.key]
    const cell = phone ? undefined : "cell"
    if (f === undefined || typeof f === "string")
      return phone ? null : (
        <span key={d.key} role={cell} className="text-xs text-muted-foreground">
          {f ?? "—"}
        </span>
      )
    return (
      <span key={d.key} role={cell}>
        <a
          href={f.href}
          download
          title={f.file}
          aria-label={f.name}
          className={cn(buttonVariants({ variant: r.current && i === 0 ? "default" : "outline", size: "sm" }))}
        >
          <DownloadIcon data-icon="inline-start" />
          {f.label}
        </a>
      </span>
    )
  })
}
