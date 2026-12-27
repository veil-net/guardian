import type { Metadata } from "next"

import { DiscoverAgentView } from "@/components/console/views/agent"

export const metadata: Metadata = { title: "PQC Agent" }

export default function DiscoverAgentPage() {
  return <DiscoverAgentView />
}
