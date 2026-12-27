import type { Metadata } from "next"

import { DefenceAgentView } from "@/components/console/views/agent"

export const metadata: Metadata = { title: "Intrusion Agent" }

export default function DefenceAgentPage() {
  return <DefenceAgentView />
}
