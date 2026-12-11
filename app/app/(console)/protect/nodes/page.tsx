import type { Metadata } from "next"

import { NodesView } from "@/components/console/views/nodes"

export const metadata: Metadata = { title: "Nodes" }

/** The filter, the realm and the owner are the address's (`?filter=expiring&owner=…`), read by the view. */
export default function MachinesPage() {
  return <NodesView />
}
