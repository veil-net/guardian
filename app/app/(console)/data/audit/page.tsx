import type { Metadata } from "next"

import { DataAuditView } from "@/components/console/views/data-audit"

export const metadata: Metadata = { title: "Activity" }

export default function DataAuditPage() {
  return <DataAuditView />
}
