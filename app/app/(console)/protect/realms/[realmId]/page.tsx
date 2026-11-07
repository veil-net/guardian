import type { Metadata } from "next"

import { RealmView } from "@/components/console/views/realm"

export const metadata: Metadata = { title: "Overlay realm" }

/** Next hands the segment over percent-encoded; a malformed one is left as it came and shows as not found. */
function decodeSegment(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export default async function RealmPage({ params }: { params: Promise<{ realmId: string }> }) {
  const { realmId } = await params
  return <RealmView realmId={decodeSegment(realmId)} />
}
