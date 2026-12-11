import type { Metadata } from "next"

import { AuditTestsView } from "@/components/console/views/audit-tests"

export const metadata: Metadata = { title: "Tests" }

/** The status, the framework and the open test are the address's (`?status=failing&framework=soc2&test=…`), read by the view. */
export default function AuditTestsPage() {
  return <AuditTestsView />
}
