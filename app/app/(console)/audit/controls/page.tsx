import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Controls" }

export default function ControlsPage() {
  return <LaterView href="/audit/controls" />
}
