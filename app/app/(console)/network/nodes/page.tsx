import type { Metadata } from "next"

import { NodesView } from "@/components/console/views/nodes"

export const metadata: Metadata = { title: "Nodes" }

export default function NodesPage() {
  return <NodesView />
}
