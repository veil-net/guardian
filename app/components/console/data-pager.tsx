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

/**
 * The pages a pager offers by number: the first, the last and the ones beside
 * the current, with a gap (null) wherever pages are skipped. A gap of one page
 * is that page instead, so a gap always stands for two or more.
 */
export function pageSlots(page: number, pages: number): (number | null)[] {
  const kept = [...new Set([0, page - 1, page, page + 1, pages - 1])].filter((p) => p >= 0 && p < pages).sort((a, b) => a - b)
  return kept.flatMap((p, i) => {
    const gap = i ? p - kept[i - 1] : 1
    return gap === 2 ? [p - 1, p] : gap > 2 ? [null, p] : [p]
  })
}

/**
 * "Showing 1–10 of 18", what else the table would say of its count (`note`), a
 * page-size picker and the pages: on a wide screen the first, the last and
 * those around the current one; on a phone the page in words, between two
 * buttons a thumb can find.
 */
export function DataPager({ pager, note, className }: { pager: Pager; note?: React.ReactNode; className?: string }) {
  const { page, pages, size, total, from, to, go, setSize } = pager
  return (
    <div className={cn("flex flex-wrap items-center gap-3 border-t px-4 py-2.5 text-xs text-muted-foreground", className)}>
      <span>
        Showing{" "}
        <b className="font-mono font-medium text-foreground">
          {from}–{to}
        </b>{" "}
        of {total}
      </span>
      {note && <span>{note}</span>}
      <label className="ml-auto flex items-center gap-2">
        Rows
        <NativeSelect size="sm" value={String(size)} onChange={(e) => setSize(Number(e.target.value))}>
          {SIZES.map((s) => (
            <NativeSelectOption key={s} value={s}>
              {s}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <nav aria-label="Pagination" className="flex items-center gap-1 max-sm:w-full">
        <Button variant="outline" size="icon-sm" className="max-sm:size-11" aria-label="Previous page" disabled={page === 0} onClick={() => go(page - 1)}>
          <ChevronLeftIcon />
        </Button>
        {pageSlots(page, pages).map((p, i) =>
          p === null ? (
            <span key={`gap-${i}`} aria-hidden className="inline-flex size-7 items-end justify-center pb-1 max-sm:hidden">
              …
            </span>
          ) : (
            <Button
              key={p}
              variant="outline"
              size="icon-sm"
              aria-label={`Page ${p + 1}`}
              aria-current={p === page ? "page" : undefined}
              className={cn("w-auto min-w-7 px-1 font-mono text-xs max-sm:hidden", p === page && "border-ring bg-muted font-semibold")}
              onClick={() => go(p)}
            >
              {p + 1}
            </Button>
          )
        )}
        <span className="flex-1 text-center text-sm text-foreground sm:hidden">
          Page <span className="font-mono">{page + 1}</span> of <span className="font-mono">{pages}</span>
        </span>
        <Button variant="outline" size="icon-sm" className="max-sm:size-11" aria-label="Next page" disabled={page >= pages - 1} onClick={() => go(page + 1)}>
          <ChevronRightIcon />
        </Button>
      </nav>
    </div>
  )
}
