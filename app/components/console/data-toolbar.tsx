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
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Refresh } from "@/hooks/use-refresh"

export function DataToolbar({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center gap-2 border-b px-4 py-3", className)} {...props} />
}

export function TableSearch({
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  value: string
  onChange: (value: string) => void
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
 * What a table says when a search or filter leaves nothing, with the way back.
 * Under the table rather than in it, so a phone's list and a wide screen's
 * table share the one message.
 */
export function NoMatch({ onClear, children }: { onClear?: () => void; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-9 text-center text-sm text-muted-foreground">
      <p>{children}</p>
      {onClear && (
        <Button variant="outline" size="sm" onClick={onClear}>
          Clear filters
        </Button>
      )}
    </div>
  )
}
