import type { Metadata } from "next"

import { AuditEvidenceView } from "@/components/console/views/audit-evidence"

export const metadata: Metadata = { title: "Evidence" }

/** The period, the realm, the kind and the framework are the address's (`?from=2026-01-01&to=2026-06-30&realm=office`), read by the view. */
export default function EvidencePage() {
  return <AuditEvidenceView />
}
