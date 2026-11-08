import type { Metadata } from "next"

import { AuditControlsView } from "@/components/console/views/audit-controls"

export const metadata: Metadata = { title: "Controls" }

/** The framework, the status and the open requirement are the address's (`?framework=iso27001&control=8.24`), read by the view. */
export default function ControlsPage() {
  return <AuditControlsView />
}
