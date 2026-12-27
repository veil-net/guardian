import Link from "next/link"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { agentHref } from "@/components/console/agent/params"

/** The Agent page's Setup, open at the plan and report's task. */
export const planTaskSetup = () => agentHref({ tab: "setup", task: "quantum-safety" }, "pqc")

/**
 * A way to set the agent up where it would add something: a title, one line
 * and "Set up the agent", as a card of its own or a row inside a panel
 * (`inset`). Discover's plan and reports send an admin to the plan's task
 * (the default); Protect's overview to Setup, as its one action (`primary`).
 */
export function AgentSetupCard({
  title,
  text,
  href,
  primary = false,
  inset = false,
  heading = inset ? "h3" : "h2",
}: {
  title: string
  text: string
  href?: string
  primary?: boolean
  inset?: boolean
  heading?: "h2" | "h3"
}) {
  const Heading = heading
  const body = (
    <>
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
        <Heading className="text-sm font-semibold">{title}</Heading>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      <Link href={href ?? planTaskSetup()} className={cn(buttonVariants({ variant: primary ? "default" : "outline" }), "max-sm:w-full")}>
        Set up the agent
      </Link>
    </>
  )
  const row = "flex-row flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3"
  return inset ? <div className={cn("flex border-t", row)}>{body}</div> : <Card className={row}>{body}</Card>
}
