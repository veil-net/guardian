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

/** "Showing 1–10 of 18", a page-size picker and the page buttons. */
export function DataPager({ pager, className }: { pager: Pager; className?: string }) {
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
      <nav aria-label="Pagination" className="flex gap-1">
        <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page === 0} onClick={() => go(page - 1)}>
          <ChevronLeftIcon />
        </Button>
        {Array.from({ length: pages }, (_, i) => (
          <Button
            key={i}
            variant="outline"
            size="icon-sm"
            aria-current={i === page ? "page" : undefined}
            className={cn("font-mono text-xs", i === page && "border-ring bg-muted font-semibold")}
            onClick={() => go(i)}
          >
            {i + 1}
          </Button>
        ))}
        <Button variant="outline" size="icon-sm" aria-label="Next page" disabled={page >= pages - 1} onClick={() => go(page + 1)}>
          <ChevronRightIcon />
        </Button>
      </nav>
    </div>
  )
}
