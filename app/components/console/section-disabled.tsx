"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowLeftIcon, CheckIcon, LockIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { VeilnetMark } from "@/components/veilnet-mark"
import { useConsole } from "@/hooks/use-console"
import { useRenewGuardian } from "@/hooks/use-guardian"
import { sectionCapEnabled } from "@/lib/guardian/map"
import type { SectionCapability } from "@/lib/guardian/types"

interface SectionMeta {
  title: string
  summary: string
  unlocks: string[]
}

const SECTION_META: Record<SectionCapability, SectionMeta> = {
  discovery: {
    title: "Discovery",
    summary:
      "Cryptographic inventory, post-quantum migration planning, TLS endpoint monitoring, observers, and the PQC Migration Agent are not included in your current plan.",
    unlocks: [
      "Commission observer nodes and stream flow inventory",
      "Generate CycloneDX CBOMs and readiness reports",
      "Deploy the PQC Migration Agent",
    ],
  },
  defense: {
    title: "Defence",
    summary:
      "Active deception, TTL-bounded protections, canary traps, defence sensors, and the AI Intrusion Detection Agent are not included in your current plan.",
    unlocks: [
      "Deploy tarpit, mirage, freeze-egress, redirect, and canary traps",
      "Commission Defence sensor nodes with host-defence guidance",
      "Run the Intrusion Detection Agent and review findings",
    ],
  },
  network: {
    title: "Network",
    summary:
      "Overlay topology, node commissioning, sub-realms, access policies, temporary access grants, and telemetry are not included in your current plan.",
    unlocks: [
      "Commission genesis, member, and gateway overlay nodes",
      "Inspect the live 3D overlay topology and telemetry",
      "Manage network policies, compartments, and JIT access",
    ],
  },
  data: {
    title: "Data",
    summary:
      "Encrypted PQC RAID storage nodes, bucket ACLs, WORM holds, decoy redirects, and data-operation auditing are not included in your current plan.",
    unlocks: [
      "Commission dedicated or co-located PQC RAID storage nodes",
      "Manage bucket ACL policies and WORM/decoy freezes",
      "Audit storage operations and canary alerts",
    ],
  },
}

/**
 * Rendered inside any capability-gated section when the current guardian
 * credential does not enable it. Uses the oversized animated VeilNet global
 * mark as its calm background encircling the card.
 */
export function SectionDisabled({ capability }: { capability: SectionCapability }) {
  const g = useConsole()
  const renew = useRenewGuardian()
  const meta = SECTION_META[capability]
  const canRefresh = g.can.realm && !g.upstreamOffline

  async function refresh() {
    try {
      const next = await renew.mutateAsync()
      const nowHas = sectionCapEnabled(next.powers, capability)
      g.flash(
        nowHas
          ? `${meta.title} is now enabled from your updated credential.`
          : `Credentials refreshed. ${meta.title} is still not included in your subscription.`
      )
    } catch (err) {
      g.flash(err instanceof Error ? err.message : "Could not acquire new credentials.")
    }
  }

  return (
    <section
      aria-label={`${meta.title} not enabled`}
      className="relative flex min-h-160 flex-1 flex-col items-center justify-center overflow-hidden border bg-card px-4 py-12 sm:min-h-176 sm:px-8"
    >
      {/* Animated global mark background — oversized so the rotating sphere encircles the card cleanly. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-80 dark:opacity-90"
      >
        <VeilnetMark nodeCount={112} innerCount={36} speed={0.22} glow={1.4} className="size-224 shrink-0 sm:size-256" />
      </div>

      {/* Foreground surface with strong AA contrast over the rotating mark. */}
      <div className="relative z-10 flex w-full max-w-md flex-col items-center gap-5 border bg-card/80 p-6 text-center sm:p-8">
        <Badge variant="outline" className="gap-1.5 border-border bg-muted/60 text-muted-foreground">
          <LockIcon aria-hidden className="size-3" />
          Not included · {meta.title}
        </Badge>

        <div className="space-y-2">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            {meta.title} is not enabled on this guardian
          </h1>
          <p className="text-sm/relaxed text-muted-foreground">{meta.summary}</p>
        </div>

        <ul className="w-full space-y-2 border-y py-4 text-left text-xs text-foreground/80">
          {meta.unlocks.map((item) => (
            <li key={item} className="flex items-start gap-2">
              <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary dark:text-sidebar-primary" />
              <span>{item}</span>
            </li>
          ))}
        </ul>

        <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
          {canRefresh ? (
            <>
              <Button onClick={() => void refresh()} disabled={renew.isPending} className="max-sm:w-full">
                {renew.isPending ? (
                  <Spinner data-icon="inline-start" aria-hidden />
                ) : (
                  <RefreshCwIcon data-icon="inline-start" />
                )}
                {renew.isPending ? "Acquiring…" : "Acquire new credentials"}
              </Button>
              <Link href="/overview" className={cn(buttonVariants({ variant: "outline" }), "max-sm:w-full")}>
                <ArrowLeftIcon data-icon="inline-start" />
                Open Overview
              </Link>
            </>
          ) : (
            <Link href="/overview" className={cn(buttonVariants(), "max-sm:w-full")}>
              <ArrowLeftIcon data-icon="inline-start" />
              Return to Overview
            </Link>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          {g.upstreamOffline
            ? "Offline deployment: replace secrets/guardian_credential and restart the API to update your plan."
            : "Update your subscription in Traveller, then refresh credentials."}
        </p>
      </div>
    </section>
  )
}

/** Guards a section page against missing credential capabilities without hiding navigation. */
export function RequireCapability({
  capability,
  children,
}: {
  capability: SectionCapability
  children: React.ReactNode
}) {
  const g = useConsole()
  if (g.adopted && g.deployment.powers !== null && !g.caps[capability]) {
    return <SectionDisabled capability={capability} />
  }
  return <>{children}</>
}
