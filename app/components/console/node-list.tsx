"use client"

import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { StatusDot } from "@/components/console/primitives"
import type { NodeView } from "@/hooks/use-console"
import { toneText } from "@/lib/guardian/tone"

/** One node on a phone: the whole row opens it, and it carries what needs attention. */
export function NodeListItem({ n, onOpen }: { n: NodeView; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted",
        n.revoked && "text-muted-foreground"
      )}
    >
      <StatusDot tone={n.dotTone} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {/* Its name is what it shows, "Open" first: a label that left the rest out would not match what a voice user reads. */}
          <span className="sr-only">Open </span>
          <span className="truncate font-medium">{n.name}</span>
          {n.block && <Badge variant="destructive">blocked</Badge>}
        </span>
        <span className="block truncate font-mono text-xs text-muted-foreground">
          {n.realmName} · {n.addrShown ?? "—"}
        </span>
      </span>
      <span className={cn("shrink-0 text-xs font-medium", toneText[n.credTone])}>{n.credLabel}</span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
