import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { AgentView } from "@/components/console/views/agent"
import { consoleProducts } from "@/lib/server/console"

export const metadata: Metadata = { title: "Agent" }

/** The Agent page comes to Discover only when the console shows no Protect, where it otherwise is. */
export default async function DiscoverAgentPage() {
  if ((await consoleProducts()).protect) notFound()
  return <AgentView inDiscover />
}
