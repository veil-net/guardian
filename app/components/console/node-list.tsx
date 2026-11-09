"use client"

import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Meter, StatusDot } from "@/components/console/primitives"
import { credShort, machineState } from "@/components/console/protect/vocabulary"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { meterTone, toneText } from "@/lib/guardian/tone"

/** One node on a phone: the whole row opens it, and it carries its state and what needs attention. */
export function NodeListItem({ n, onOpen }: { n: NodeView; onOpen: () => void }) {
  const g = useConsole()
  const state = machineState(n, g.telemetryOf(n))
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none active:bg-muted focus-visible:bg-muted",
        n.revoked && "text-muted-foreground"
      )}
    >
      <StatusDot tone={state.tone} className="size-2" />
      <span className="min-w-0 flex-1">
        {/* Its name is what it shows, "Open" first: a label that left the rest out would not match what a voice user reads. */}
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="sr-only">Open </span>
          <span className="truncate font-mono font-medium">{n.name}</span>
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {state.word} · {n.realmName} · <span className="font-mono">{n.addrShown ?? "—"}</span>
        </span>
      </span>
      <span className="flex w-14 shrink-0 flex-col gap-1">
        <span className={cn("text-right font-mono text-xs font-medium", toneText[n.credTone])}>{credShort(n)}</span>
        <Meter value={n.pct} tone={meterTone(n.credTone)} label={`${n.name} credential remaining`} />
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
