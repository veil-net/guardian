"use client"

/**
 * The bar over every big table, the same on each page: a search that names
 * what it searches, the filters, and a refresh that says when the rows last
 * came in. `DataPager` goes under the table.
 */
import * as React from "react"
import { RefreshCwIcon, SearchIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { dataPanel } from "@/components/console/primitives"
import type { Refresh } from "@/hooks/use-refresh"

export function DataPanel({ className, ...props }: React.ComponentProps<typeof Card>) {
  return <Card className={cn("min-h-70 flex-1 gap-0 py-0", dataPanel, className)} {...props} />
}

export function DataToolbar({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center gap-2 border-b px-4 py-3", className)} {...props} />
}

export function SearchRefreshToolbar({
  searchValue,
  onSearchChange,
  onSearchKeyDown,
  searchPlaceholder,
  searchLabel,
  hasFilters,
  onClearFilters,
  refresh,
  refreshLabel = "Refresh",
  children,
  className,
}: {
  searchValue: string
  onSearchChange: (value: string) => void
  onSearchKeyDown?: React.KeyboardEventHandler<HTMLInputElement>
  searchPlaceholder: string
  searchLabel: string
  hasFilters: boolean
  onClearFilters: () => void
  refresh: Refresh
  refreshLabel?: string
  children?: React.ReactNode
  className?: string
}) {
  return (
    <DataToolbar className={className}>
      <TableSearch
        value={searchValue}
        onChange={onSearchChange}
        onKeyDown={onSearchKeyDown}
        placeholder={searchPlaceholder}
        label={searchLabel}
      />
      {children}
      {hasFilters && (
        <Button variant="ghost" size="sm" onClick={onClearFilters}>
          Clear filters
        </Button>
      )}
      <TableRefresh refresh={refresh} label={refreshLabel} />
    </DataToolbar>
  )
}

export function TableSearch({
  value,
  onChange,
  onKeyDown,
  placeholder,
  label,
  className,
}: {
  value: string
  onChange: (value: string) => void
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>
  /** What it searches, in a few words: "Name, address or AnchorID". */
  placeholder: string
  label: string
  className?: string
}) {
  return (
    <InputGroup className={cn("w-full sm:w-64", className)}>
      <InputGroupAddon>
        <SearchIcon className="size-3.5" />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={label}
      />
    </InputGroup>
  )
}

/** "just now", or the minutes or hours since, without seconds that would tick. */
function since(at: number, now: number) {
  const m = Math.floor((now - at) / 60_000)
  if (m < 1) return "just now"
  if (m < 60) return `${m}m ago`
  return `${Math.floor(m / 60)}h ago`
}

/** When the rows last came in, and the button that asks again now. */
export function TableRefresh({ refresh, label = "Refresh", className }: { refresh: Refresh; label?: string; className?: string }) {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const at = refresh.lastUpdated()

  return (
    <div className={cn("ml-auto flex items-center gap-1 text-xs text-muted-foreground", className)}>
      {at > 0 && <span>Updated {since(at, Math.max(now, at))}</span>}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              disabled={refresh.pending}
              onClick={async () => {
                await refresh.refresh()
                setNow(Date.now())
              }}
            />
          }
        >
          {refresh.pending ? <Spinner aria-hidden /> : <RefreshCwIcon />}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </div>
  )
}

/**
 * What a table says when a search or filter leaves nothing, with the way back:
 * the page's own sentence, what narrowed it (`detail`: the search and the
 * filters, muted), and Clear filters. Under the table rather than in it, so a
 * phone's list and a wide screen's table share the one message. With nothing
 * narrowed, the same place says the list is empty.
 */
export function NoMatch({
  onClear,
  detail,
  className,
  children,
}: {
  onClear?: () => void
  detail?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <div role="status" className={cn("flex flex-col items-center gap-2 px-4 py-9 text-center text-sm", className)}>
      {/* What a search or filter left empty is said in the page's colour; a list with nothing in it yet, quietly. */}
      <p className={onClear || detail ? "font-medium text-foreground" : "text-muted-foreground"}>{children}</p>
      {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      {onClear && (
        <Button variant="outline" size="sm" className="mt-1" onClick={onClear}>
          Clear filters
        </Button>
      )}
    </div>
  )
}

/** What narrowed a table, for `NoMatch`'s detail: the search in quotes, then each filter's words. */
export function narrowedBy(query: string, filters: (string | false | null | undefined)[]) {
  return [query.trim() && `“${query.trim()}”`, ...filters].filter(Boolean).join(" · ") || undefined
}
