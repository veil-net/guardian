import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Tests" }

export default function AuditTestsPage() {
  return <LaterView href="/audit/tests" />
}
