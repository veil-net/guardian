"use client"

import Link from "next/link"
import { ChevronRightIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { observeCommand } from "@/components/console/inventory/vocabulary"
import { linkText, StatusDot } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import type { ApiInventory } from "@/lib/guardian/api-types"
import { ago } from "@/lib/guardian/format"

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
    <Card className="items-center gap-4 px-5 py-14 text-center">
      <span className="flex size-10 items-center justify-center bg-muted">
        <ShieldCheckIcon aria-hidden className="size-5 text-muted-foreground" />
      </span>
      <div className="flex max-w-md flex-col items-center gap-2">
        <h2 className="text-base font-semibold">No traffic assessed yet</h2>
        <p className="text-sm text-muted-foreground">
          The inventory is built from traffic that nodes observe in transit. Enable the observer; the first records
          arrive within a minute.
        </p>
      </div>
      <div className="dark flex w-full max-w-md items-center gap-2 bg-background pr-1.5 text-left text-foreground">
        <CodeBlock prompt lines={[command]} className="flex-1" />
        <CopyButton value={command} label="Copy command" />
      </div>
      <Link href={observers} className={cn(linkText, "inline-flex items-center gap-1 font-medium")}>
        View observers
        <ChevronRightIcon aria-hidden className="size-3.5" />
      </Link>
      <p className="text-xs text-muted-foreground">
        For new nodes, select <span className="text-foreground">Observe traffic</span> when commissioning.
      </p>
    </Card>
  )
}
