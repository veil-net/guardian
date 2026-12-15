import type { Metadata } from "next"

import { ObserversView } from "@/components/console/views/observers"

export const metadata: Metadata = { title: "Observers" }

export default function ObserversPage() {
  return <ObserversView />
}
