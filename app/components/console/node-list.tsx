"use client"

import { ChevronRightIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Meter, StatusDot } from "@/components/console/primitives"
import { credShort, machineState, observerOf, type MachineState } from "@/components/console/protect/vocabulary"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { meterTone, toneBadge } from "@/lib/guardian/tone"

type ObserverWord = NonNullable<ReturnType<typeof observerOf>>

/** What its observer says, in a phone row's words. */
const OBSERVER_SAID = { Observing: "Observing", "Not reporting": "Observer not reporting", Off: "Observer off" } as const

/**
 * One node on a phone: the whole row opens it. Its name and its credential's
 * days, its state as the dot and the word with its realm and the credential's
 * meter, then its observer and its address.
 */
export function NodeListItem({
  n,
  onOpen,
  observed,
}: {
  n: NodeView
  onOpen: () => void
  /**
   * On the Observers page, its state is what its flow records say (an observer
   * alone sends no in-band telemetry), as the wide table's Status reads it.
   */
  observed?: ObserverWord | null
}) {
  const g = useConsole()
  const t = g.telemetryOf(n)
  const state: MachineState =
    observed === undefined || observed === null
      ? machineState(n, t)
      : { tone: observed === "Observing" ? "ok" : "muted", word: observed }
  const observer = observed === undefined ? observerOf(n, t) : null
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex w-full items-center gap-3 py-3 pr-2 pl-4 text-left outline-none active:bg-muted focus-visible:bg-muted",
        n.revoked && "text-muted-foreground"
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        {/* Its name is what it shows, "Open" first: a label that left the rest out would not match what a voice user reads. */}
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono font-medium">
            <span className="sr-only">Open </span>
            {n.name}
          </span>
          <span className="shrink-0 font-mono text-xs tabular-nums">
            <span className="sr-only">Credential </span>
            {credShort(n)}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <span className="flex shrink-0 items-center gap-2">
            <StatusDot tone={state.tone} className="size-2" />
            {state.word}
          </span>
          {/* Revoked outranks blocked in the word; a block still in force is said beside it. */}
          {n.revoked && n.block && (
            <Badge variant="outline" className={toneBadge.bad}>
              Blocked
            </Badge>
          )}
          <span className="min-w-0 truncate text-xs text-muted-foreground">· {n.realmName}</span>
          <span aria-hidden className="ml-auto w-14 shrink-0">
            <Meter value={n.pct} tone={meterTone(n.credTone)} />
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {observer && (
            <>
              <StatusDot tone={observer === "Observing" ? "ok" : "muted"} />
              <span className="shrink-0">{OBSERVER_SAID[observer]}</span>
              <span aria-hidden>·</span>
            </>
          )}
          <span className="min-w-0 truncate font-mono">{n.addrShown ?? "—"}</span>
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
