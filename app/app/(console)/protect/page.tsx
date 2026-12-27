import { redirectWithQuery, type RedirectSearchParams } from "@/lib/server/redirect"

export default async function ProtectRedirectPage({ searchParams }: { searchParams: RedirectSearchParams }) {
  await redirectWithQuery("/network", searchParams)
}
