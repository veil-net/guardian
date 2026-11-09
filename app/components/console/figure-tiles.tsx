"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { stagger, staggerItem } from "@/components/console/motion"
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
  | { href: string; label: string; /** Said after the label for a screen reader: "Open" → "Open Protect". */ name?: string }
  | { onClick: () => void; label: string; pressed: boolean; name?: string }

export interface Tile {
  key: string
  /** The product or the part of the page it belongs to: "Discover", "Remediation". */
  area?: string
  label: string
  figure: React.ReactNode
  /** After the figure, muted: "of 17 nodes reporting". */
  context?: React.ReactNode
  /** The bar, worst level first; `label` is its words for a screen reader. */
  bar?: { label: string; parts: { key: string; value: number; tone: Tone }[] }
  /** In the bar's place, where a line says more than a bar: a sparkline. */
  picture?: React.ReactNode
  counts?: TileCount[]
  action?: TileAction
  /** A tile whose read is in flight, or failed, keeps its place and its name. */
  state?: "ready" | "loading" | { error: string }
}

/**
 * Tiles side by side in one ruled card, as wide as the page allows (each at
 * least 15rem, or 12.5rem when `narrow`), arriving one after another. On a phone they stack, and a tile
 * that leads somewhere is a whole-row link with a chevron.
 */
export function TileStrip({
  tiles,
  label,
  narrow = false,
  className,
}: {
  tiles: Tile[]
  label: string
  /** Five tiles to a row on a wide screen: each at least 12.5rem rather than 15rem. */
  narrow?: boolean
  className?: string
}) {
  return (
    <section aria-label={label} className={cn("overflow-hidden bg-card ring-1 ring-foreground/10", className)}>
      {/* Each tile rules its right and bottom; the card clips the last of each. */}
      <motion.div
        {...stagger}
        className={cn("-mr-px -mb-px grid", narrow ? "grid-cols-[repeat(auto-fit,minmax(12.5rem,1fr))]" : "grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]")}
      >
        {tiles.map((t) => (
          <motion.div
            key={t.key}
            {...staggerItem}
            role="group"
            aria-label={t.area ? `${t.area} · ${t.label}` : t.label}
            className={cn(
              "group/tile relative row-span-4 grid grid-rows-subgrid items-center gap-y-2.5 border-r border-b px-5 pt-4 pb-4.5 max-md:px-4",
              "href" in (t.action ?? {}) && "max-md:pr-10 max-md:has-[a:focus-visible]:bg-muted max-md:active:bg-muted"
            )}
          >
            <TileHead t={t} />
            {t.state === "loading" ? (
              <Loading label={`Loading ${t.area ?? t.label}`} lines={3} className="row-span-3 self-start" />
            ) : t.state && t.state !== "ready" ? (
              <p className="row-span-3 self-start text-sm text-muted-foreground">{t.state.error}</p>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-3xl font-semibold tracking-tight tabular-nums max-md:text-2xl">{t.figure}</span>
                  {t.context && <span className="text-sm text-muted-foreground">{t.context}</span>}
                </div>
                {t.bar ? <MixBar label={t.bar.label} parts={t.bar.parts} /> : t.picture ? <div className="min-w-0">{t.picture}</div> : <span aria-hidden />}
                {t.counts?.length ? <TileCounts counts={t.counts} /> : <span aria-hidden />}
              </>
            )}
            {"href" in (t.action ?? {}) && (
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
      {t.area && (
        <>
          <span className="font-medium text-foreground/60">{t.area}</span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
        </>
      )}
      <span className="min-w-0 truncate text-muted-foreground">{t.label}</span>
      {a &&
        ("href" in a ? (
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
