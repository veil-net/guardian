"use client"

/**
 * The two ways in to making something here, as every Manage page offers them:
 * Issue certificate (a manager's) and New authority (an admin's). A role that
 * may not is shown neither; a state that forbids it -- this guardian's conflux
 * makes no certificate, no authority issues yet -- disables it, with the
 * reason in its tooltip.
 */
import * as React from "react"
import { PlusIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useAuthorities, useCertToolkit } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"

/** Why nothing can be made here just now, or null: conflux cannot, or (to issue) no authority exists yet. */
export function useCertBlock() {
  const g = useConsole()
  const toolkit = useCertToolkit({ enabled: g.can.audit })
  const authorities = useAuthorities({ enabled: g.can.audit, poll: false })
  const unavailable = toolkit.data && !toolkit.data.available ? (toolkit.data.reason ?? "This guardian's conflux makes no certificate.") : null
  const noAuthority = authorities.data !== undefined && Object.keys(authorities.data).length === 0
  return { unavailable, issue: unavailable ?? (noAuthority ? "No authority here issues yet." : null) }
}

/** A disabled button's reason, on a wrapper that takes focus, as a disabled button takes no pointer. */
function Blocked({ why, children }: { why: string | null; children: React.ReactElement }) {
  if (!why) return children
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="inline-flex" />}>{children}</TooltipTrigger>
      <TooltipContent>{why}</TooltipContent>
    </Tooltip>
  )
}

export function IssueCertificateButton({ variant = "default" }: { variant?: "default" | "outline" }) {
  const g = useConsole()
  const block = useCertBlock()
  if (!g.can.commission) return null
  return (
    <Blocked why={block.issue}>
      <Button variant={variant} disabled={!!block.issue} onClick={() => g.openModal({ kind: "issue-certificate" })}>
        <PlusIcon data-icon="inline-start" />
        Issue certificate
      </Button>
    </Blocked>
  )
}

export function NewAuthorityButton({ variant = "default" }: { variant?: "default" | "outline" }) {
  const g = useConsole()
  const block = useCertBlock()
  if (!g.can.realm) return null
  return (
    <Blocked why={block.unavailable}>
      <Button variant={variant} disabled={!!block.unavailable} onClick={() => g.openModal({ kind: "new-authority" })}>
        <PlusIcon data-icon="inline-start" />
        New authority
      </Button>
    </Blocked>
  )
}
