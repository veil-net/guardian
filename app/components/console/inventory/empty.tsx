"use client"

import Link from "next/link"
import { ChevronRightIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { observeCommand } from "@/components/console/inventory/vocabulary"
import { linkText, StatusDot } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import type { ApiInventory } from "@/lib/guardian/api-types"
import { ago } from "@/lib/guardian/format"
import { emptyCard, EmptyState } from "@/components/console/states"

/** "4 of 6 nodes reporting · Last record 2m ago": so no figure beside it is read without it. */
export function CoverageLine({ coverage, className }: { coverage: ApiInventory["coverage"]; className?: string }) {
  const { machines, reporting, lastRecordAt } = coverage
  return (
    <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground", className)}>
      <StatusDot tone={reporting ? "ok" : "muted"} />
      <span className="text-foreground">
        <b className="font-mono font-semibold">{reporting}</b> of <b className="font-mono font-semibold">{machines}</b>{" "}
        {machines === 1 ? "node" : "nodes"} reporting
      </span>
      <span aria-hidden>·</span>
      <span>{lastRecordAt ? <>Last record <span className="font-mono text-foreground">{ago(lastRecordAt)}</span></> : "No records yet"}</span>
      <InfoTip label="About coverage">
        Covers traffic observed in transit by nodes with the observer enabled. Data at rest is out of scope.
      </InfoTip>
    </p>
  )
}

/**
 * Nothing observed yet: how to turn the observer on, and never a "0 at risk".
 * The coverage beside it says how many nodes could.
 */
export function NothingAssessed({ observers }: { observers: string }) {
  const command = observeCommand(useConsole().deployment.otlpEndpoint)
  return (
    <EmptyState
      icon={<ShieldCheckIcon />}
      title="No traffic assessed yet"
      heading={2}
      className={emptyCard}
      action={
        <>
          <div className="dark flex w-full items-center gap-2 bg-background pr-1.5 text-left text-foreground">
            <CodeBlock prompt lines={[command]} className="flex-1" />
            <CopyButton value={command} label="Copy command" />
          </div>
          <Link href={observers} className={cn(linkText, "inline-flex items-center gap-1 font-medium")}>
            View observers
            <ChevronRightIcon aria-hidden className="size-3.5" />
          </Link>
        </>
      }
      note={
        <>
          For new nodes, select <span className="text-foreground">Observe traffic</span> when commissioning.
        </>
      }
    >
      The inventory is built from traffic that nodes observe in transit. Enable the observer; the first records arrive
      within a minute.
    </EmptyState>
  )
}
