import type { Metadata } from "next"

import { AuditsView } from "@/components/console/views/audits"

export const metadata: Metadata = { title: "Audits" }

/** The audits outside auditors work in: the console's, and an outside auditor's whole console. */
export default function AuditsPage() {
  return <AuditsView />
}
