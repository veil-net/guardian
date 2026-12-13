"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { stagger, staggerItem } from "@/components/console/motion"
import { InfoTip } from "@/components/console/info-tip"
import { Loading, MixBar, StatusDot } from "@/components/console/primitives"
import type { Tone } from "@/lib/guardian/tone"

/**
 * The figure tile, the same anatomy on every overview: its area and label
 * with a link or a toggle at the end; one figure in the page's colour with its
 * context; a 6 px bar in severity order; and its counts, each with its mark.
 * A strip of tiles is one card ruled apart, one grid whose tiles each span its
 * four rows (`grid-template-rows: subgrid`), so the labels, figures, bars and
 * counts of a strip sit on shared lines even when one tile's line wraps.
 */

export interface TileCount {
  key: string
  /** Its level's mark; none for a plain figure ("69 relay circuits"). */
  tone?: Tone
  n: React.ReactNode
  /** What it counts, after the number: "expired", "expire within 7 days". */
  word: string
}

/** The tile's control at its top end: a link to what it sums, or a toggle that narrows the page beneath. */
export type TileAction =
  | {
      href: string
      label: string
      /** Said after the label for a screen reader: "Open" → "Open Protect". */
      name?: string
      /** A file the browser saves (a document of the evidence), not a page: a plain link that downloads. */
      download?: boolean
    }
  | { onClick: () => void; label: string; pressed: boolean; name?: string }

export interface Tile {
  key: string
  /** The product or the part of the page it belongs to: "Discover", "Remediation". Alone, with no `label`, it is the tile's name ("SOC 2"). */
  area?: string
  /** What it counts, muted after the area: "People". */
  label?: string
  /** The why behind the label, its mark beside it. */
  info?: { label: string; text: React.ReactNode }
  figure: React.ReactNode
  /** After the figure, muted: "of 17 nodes reporting". */
  context?: React.ReactNode
  /** The bar, worst level first; `label` is its words for a screen reader. */
  bar?: { label: string; parts: { key: string; value: number; tone: Tone }[] }
  /** In the bar's place, where a line says more than a bar: a sparkline. */
  picture?: React.ReactNode
  counts?: TileCount[]
  action?: TileAction
  /** A fifth line under the counts, muted: "Coverage · 8 full · 5 partial". A strip with one gives every tile the row. */
  foot?: React.ReactNode
  /** A tile whose read is in flight, or failed, keeps its place and its name. */
  state?: "ready" | "loading" | { error: string }
}

/** A tile's name for a screen reader: its area and its label, or the one it has. */
const tileName = (t: Tile) => [t.area, t.label].filter(Boolean).join(" · ")

/** Whether the tile leads to a page: on a phone the whole tile is then that link. */
const leads = (t: Tile) => !!t.action && "href" in t.action && !t.action.download

/**
 * Tiles side by side in one ruled card, as wide as the page allows (each at
 * least 15rem, or 12.5rem when `narrow`), arriving one after another. On a phone they stack, and a tile
 * that leads somewhere is a whole-row link with a chevron.
 */
export function TileStrip({
  tiles,
  label,
  narrow = false,
  min,
  className,
}: {
  tiles: Tile[]
  label: string
  /** Five tiles to a row on a wide screen: each at least 12.5rem rather than 15rem. */
  narrow?: boolean
  /** Each tile's least width from `md` up, for a strip of more (six frameworks: "11rem"); a phone keeps 15rem. */
  min?: string
  className?: string
}) {
  // Every tile spans the strip's rows, a fifth when any tile has a foot, so the lines sit level across it.
  const rows = tiles.some((t) => t.foot) ? "row-span-5" : "row-span-4"
  return (
    <section aria-label={label} className={cn("overflow-hidden bg-card ring-1 ring-foreground/10", className)}>
      {/* Each tile rules its right and bottom; the card clips the last of each. */}
      <motion.div
        {...stagger}
        style={min ? ({ "--tile-min": min } as React.CSSProperties) : undefined}
        className={cn(
          "-mr-px -mb-px grid",
          narrow ? "grid-cols-[repeat(auto-fit,minmax(12.5rem,1fr))]" : "grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]",
          min && "md:grid-cols-[repeat(auto-fit,minmax(var(--tile-min),1fr))]"
        )}
      >
        {tiles.map((t) => (
          <motion.div
            key={t.key}
            {...staggerItem}
            role="group"
            aria-label={tileName(t)}
            className={cn(
              // A stacking level of its own: what a tile lifts over its own link stays under the page's pinned header.
              "group/tile relative isolate grid grid-rows-subgrid items-center gap-y-2.5 border-r border-b px-5 pt-4 pb-4.5 max-md:px-4",
              rows,
              leads(t) && "max-md:pr-10 max-md:has-[a:focus-visible]:bg-muted max-md:active:bg-muted"
            )}
          >
            <TileHead t={t} />
            {t.state === "loading" ? (
              <Loading label={`Loading ${tileName(t)}`} lines={3} className={cn("self-start", rows === "row-span-5" ? "row-span-4" : "row-span-3")} />
            ) : t.state && t.state !== "ready" ? (
              <p className={cn("self-start text-sm text-muted-foreground", rows === "row-span-5" ? "row-span-4" : "row-span-3")}>{t.state.error}</p>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-3xl font-semibold tracking-tight tabular-nums max-md:text-2xl">{t.figure}</span>
                  {t.context && <span className="text-sm text-muted-foreground max-md:text-xs">{t.context}</span>}
                </div>
                {t.bar ? <MixBar label={t.bar.label} parts={t.bar.parts} /> : t.picture ? <div className="min-w-0">{t.picture}</div> : <span aria-hidden />}
                {t.counts?.length ? <TileCounts counts={t.counts} /> : <span aria-hidden />}
                {rows === "row-span-5" && (t.foot ? <div className="self-end text-xs text-muted-foreground tabular-nums">{t.foot}</div> : <span aria-hidden />)}
              </>
            )}
            {leads(t) && (
              <ChevronRightIcon aria-hidden className="absolute top-1/2 right-4 size-4 -translate-y-1/2 text-muted-foreground md:hidden" />
            )}
          </motion.div>
        ))}
      </motion.div>
    </section>
  )
}

function TileHead({ t }: { t: Tile }) {
  const a = t.action
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      {t.area && <span className="font-medium text-foreground/60">{t.area}</span>}
      {t.area && t.label && (
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
      )}
      {t.label && (
        <span className="min-w-0 truncate text-muted-foreground" title={t.label}>
          {t.label}
        </span>
      )}
      {t.info && (
        // Over a phone's tile-wide link, a 24 px mark: a smaller one beside a target is too small to tap.
        <InfoTip label={t.info.label} className={cn("relative z-20", a && "href" in a && !a.download && "max-md:size-6")}>
          {t.info.text}
        </InfoTip>
      )}
      {a &&
        ("href" in a && a.download ? (
          <a
            href={a.href}
            download
            className="relative z-20 ml-auto shrink-0 font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
          >
            {a.label}
            {a.name && <span className="sr-only"> {a.name}</span>}
          </a>
        ) : "href" in a ? (
          // On a phone the link is the whole tile, its word folded into the chevron.
          <Link
            href={a.href}
            className="ml-auto shrink-0 font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline max-md:absolute max-md:inset-0 max-md:z-10 dark:text-sidebar-primary"
          >
            <span className="max-md:sr-only">{a.label}</span>
            {a.name && <span className="sr-only"> {a.name}</span>}
          </Link>
        ) : (
          <button
            type="button"
            aria-pressed={a.pressed}
            onClick={a.onClick}
            className="ml-auto shrink-0 cursor-pointer font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
          >
            {a.label}
            {a.name && <span className="sr-only"> {a.name}</span>}
          </button>
        ))}
    </div>
  )
}

/** A tile's counts: each its mark, its number and its word. */
export function TileCounts({ counts, className }: { counts: TileCount[]; className?: string }) {
  return (
    <ul className={cn("flex flex-wrap gap-x-3.5 gap-y-1 self-start text-xs", className)}>
      {counts.map((c) => (
        <li key={c.key} className="inline-flex items-center gap-1.5">
          {c.tone && <StatusDot tone={c.tone} className="size-2" />}
          <b className="font-semibold tabular-nums">{c.n}</b>
          <span className="text-muted-foreground">{c.word}</span>
        </li>
      ))}
    </ul>
  )
}
