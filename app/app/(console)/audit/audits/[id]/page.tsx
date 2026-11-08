import type { Metadata } from "next"

import { AuditView } from "@/components/console/views/audits"
import { decodeSegment } from "@/lib/guardian/format"

export const metadata: Metadata = { title: "Audit" }

/** One audit, by its id: what the API answers an audit its reader may read, and not found for any other. */
export default async function AuditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <AuditView id={decodeSegment(id)} />
}
