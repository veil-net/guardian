import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Reports" }

export default function ReportsPage() {
  return <LaterView href="/discover/reports" />
}
