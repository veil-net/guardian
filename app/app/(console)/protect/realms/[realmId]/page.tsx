import type { Metadata } from "next"

import { RealmView } from "@/components/console/views/realm"
import { decodeSegment } from "@/lib/guardian/format"

export const metadata: Metadata = { title: "Realm" }

export default async function RealmPage({ params }: { params: Promise<{ realmId: string }> }) {
  const { realmId } = await params
  return <RealmView realmId={decodeSegment(realmId)} />
}
