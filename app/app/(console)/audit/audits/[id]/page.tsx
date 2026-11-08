import type { Metadata } from "next"

import { AuditView } from "@/components/console/views/audits"

export const metadata: Metadata = { title: "Audit" }

/** Next hands the segment over percent-encoded; a malformed one is left as it came and shows as not found. */
function decodeSegment(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** One audit, by its id: what the API answers an audit its reader may read, and not found for any other. */
export default async function AuditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <AuditView id={decodeSegment(id)} />
}
