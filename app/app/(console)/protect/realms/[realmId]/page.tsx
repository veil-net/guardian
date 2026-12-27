import { redirectWithQuery, type RedirectSearchParams } from "@/lib/server/redirect"

export default async function ProtectRealmRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ realmId: string }>
  searchParams: RedirectSearchParams
}) {
  const { realmId } = await params
  await redirectWithQuery(`/network/realms/${encodeURIComponent(realmId)}`, searchParams)
}
