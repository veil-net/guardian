import { ScopedRealmDetailView } from "@/components/console/views/scoped-realm"
import { decodeSegment } from "@/lib/guardian/format"

export default async function ScopedRealmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ScopedRealmDetailView realmId={decodeSegment(id)} />
}
