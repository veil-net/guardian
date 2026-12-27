import { redirectWithQuery, type RedirectSearchParams } from "@/lib/server/redirect"

export default async function ProtectAccessRedirectPage({ searchParams }: { searchParams: RedirectSearchParams }) {
  await redirectWithQuery("/network/access", searchParams)
}
