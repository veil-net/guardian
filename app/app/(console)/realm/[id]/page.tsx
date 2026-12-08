import { ScopedRealmDetailView } from "@/components/console/views/scoped-realm"

export default async function ScopedRealmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ScopedRealmDetailView realmId={decodeURIComponent(id)} />
}
