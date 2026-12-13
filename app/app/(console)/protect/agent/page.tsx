import type { Metadata } from "next"

import { AgentView } from "@/components/console/views/agent"

export const metadata: Metadata = { title: "Agent" }

export default function AgentPage() {
  return <AgentView />
}
