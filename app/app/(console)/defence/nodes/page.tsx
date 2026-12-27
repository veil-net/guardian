import type { Metadata } from "next"

import { DefenceNodesView } from "@/components/console/views/defence"

export const metadata: Metadata = { title: "Defence nodes" }

export default function DefenceNodesPage() {
  return <DefenceNodesView />
}
