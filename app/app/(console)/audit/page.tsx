import type { Metadata } from "next"

import { AuditOverviewView } from "@/components/console/views/audit-overview"

export const metadata: Metadata = { title: "Audit" }

export default function AuditPage() {
  return <AuditOverviewView />
}
