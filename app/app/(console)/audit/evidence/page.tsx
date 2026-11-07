import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Evidence" }

export default function EvidencePage() {
  return <LaterView href="/audit/evidence" />
}
