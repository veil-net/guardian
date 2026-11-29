import type { Metadata } from "next"

import { ReadinessReportView } from "@/components/console/views/readiness-report"

export const metadata: Metadata = { title: "Readiness report" }

export default function ReadinessReportPage() {
  return <ReadinessReportView />
}
