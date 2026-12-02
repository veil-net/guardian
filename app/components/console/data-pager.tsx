"use client"

import * as React from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"

const SIZES = [10, 20, 50]

/**
 * Pages `rows` client-side. The page returns to the first whenever `resetKey`
 * changes — a new filter or search — and is clamped if the rows shrink.
 */
export function usePager<T>(rows: T[], initialSize = 10, resetKey: unknown = null) {
  const [size, setSize] = React.useState(initialSize)
  const [at, setAt] = React.useState({ key: resetKey, page: 0 })
  if (at.key !== resetKey) setAt({ key: resetKey, page: 0 })

  const total = rows.length
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(at.key === resetKey ? at.page : 0, pages - 1)
  const go = (p: number) => setAt({ key: resetKey, page: Math.max(0, Math.min(pages - 1, p)) })

  return {
    pageRows: rows.slice(page * size, (page + 1) * size),
    pager: {
      page,
      pages,
      size,
      total,
      from: total ? page * size + 1 : 0,
      to: Math.min(total, (page + 1) * size),
      go,
      setSize: (s: number) => {
        setSize(s)
        setAt({ key: resetKey, page: 0 })
      },
    },
  }
}

export type Pager = ReturnType<typeof usePager>["pager"]

/** How many places a long pager holds between Previous and Next: page numbers and the gaps between them. */
const SLOTS = 7

/** A place's least width by the digits of the last page's number, so every place is as wide as the widest. */
const SLOT_WIDTH = ["min-w-7", "min-w-7", "min-w-8", "min-w-10"]

/**
 * The pages a pager offers by number, a gap (null) wherever pages are skipped:
 * the first, the last and the ones beside the current. Past `SLOTS` pages it
 * is always `SLOTS` places, so no place moves as the page turns and Previous
 * and Next stay under the pointer: five in a row at either end
 * (`1 2 3 4 5 … 100`), and the current between its neighbours in the middle
 * (`1 … 60 61 62 … 100`). A gap always stands for two pages or more.
 */
function pageSlots(page: number, pages: number): (number | null)[] {
  if (pages <= SLOTS) return Array.from({ length: pages }, (_, p) => p)
  const run = (from: number) => Array.from({ length: SLOTS - 2 }, (_, i) => from + i)
  if (page < SLOTS - 3) return [...run(0), null, pages - 1]
  if (page > pages - 1 - (SLOTS - 3)) return [0, null, ...run(pages - (SLOTS - 2))]
  return [0, null, page - 1, page, page + 1, null, pages - 1]
}

/**
 * "Showing 1–10 of 18", what else the table would say of its count (`note`), a
 * page-size picker and the pages: from `md` up the first, the last and those
 * around the current one, each in a place that holds still; on a phone the
 * page in words, between two buttons a thumb can find.
 */
export function DataPager({ pager, note, className }: { pager: Pager; note?: React.ReactNode; className?: string }) {
  const { page, pages, size, total, from, to, go, setSize } = pager
  const slot = SLOT_WIDTH[String(pages).length - 1] ?? "min-w-12"
  return (
    // What will not fit goes on to a line of its own, at the right: the page size, then the pages. A bar too narrow
    // for the pages lets them wrap in turn rather than cut them off.
    <div className={cn("flex flex-wrap items-center justify-end gap-3 border-t px-4 py-2.5 text-xs text-muted-foreground", className)}>
      <div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          Showing{" "}
          <b className="font-mono font-medium text-foreground">
            {from}–{to}
          </b>{" "}
          of {total}
        </span>
        {note && <span>{note}</span>}
      </div>
      <label className="flex items-center gap-2">
        Rows
        <NativeSelect size="sm" value={String(size)} onChange={(e) => setSize(Number(e.target.value))}>
          {SIZES.map((s) => (
            <NativeSelectOption key={s} value={s}>
              {s}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      {/* On a phone the pages take a row of their own. */}
      <nav aria-label="Pagination" className="flex max-w-full flex-wrap items-center justify-end gap-1 max-md:w-full">
        <Button variant="outline" size="icon-sm" className="max-md:size-11" aria-label="Previous page" disabled={page === 0} onClick={() => go(page - 1)}>
          <ChevronLeftIcon />
        </Button>
        {pageSlots(page, pages).map((p, i) =>
          p === null ? (
            <span key={`gap-${i}`} aria-hidden className={cn("inline-flex h-7 items-end justify-center pb-1 max-md:hidden", slot)}>
              …
            </span>
          ) : (
            <Button
              key={p}
              variant="outline"
              size="icon-sm"
              aria-label={`Page ${p + 1}`}
              aria-current={p === page ? "page" : undefined}
              className={cn("w-auto px-1 font-mono text-xs max-md:hidden", slot, p === page && "border-ring bg-muted font-semibold")}
              onClick={() => go(p)}
            >
              {p + 1}
            </Button>
          )
        )}
        {/* Said whole as it changes: on a phone no button carries the page. */}
        <span aria-live="polite" aria-atomic className="flex-1 text-center text-sm text-foreground md:hidden">
          Page <span className="font-mono">{page + 1}</span> of <span className="font-mono">{pages}</span>
        </span>
        <Button variant="outline" size="icon-sm" className="max-md:size-11" aria-label="Next page" disabled={page >= pages - 1} onClick={() => go(page + 1)}>
          <ChevronRightIcon />
        </Button>
      </nav>
    </div>
  )
}
